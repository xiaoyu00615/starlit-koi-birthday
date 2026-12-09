import { describe, expect, it } from 'vitest';
import { Quaternion, Vector3 } from 'three';

import { CAMERA_TUNING } from '../../src/engine/camera/CameraConfig';
import { CameraMotion, MAX_MOTION_STEP } from '../../src/engine/camera/CameraMotion';
import { endLookAtFor, arrivalPoseAt } from '../../src/engine/camera/CameraLegTrace';
import { angleBetweenDirections } from '../../src/engine/camera/CameraTelemetry';
import { quaternionAngleStable } from '../../src/engine/camera/CameraRotation';
import { OrbitSampler } from '../../src/engine/orbit/OrbitSampler';
import { buildLegs, plan, EPS_SNAP_RAD } from './red-harness';

/**
 * **不规则步长**下的完整航段（CAMERA-03-C / C05）。
 *
 * ## 为什么必须是完整航段
 *
 * RED 阶段的不规则步长验收只跑了起步的 24 帧——那一段既没有内部节点，
 * 也没有抵达收尾。而「帧步长变化会把什么弄坏」恰恰发生在**节点穿越**与
 * **抵达**：前者是偏移方向换向的地方，后者是融合完成的地方。
 *
 * 这里跑完整段（穿过内部节点，直到 `arrived`），步长按固定序列在
 * `[1/240, 1/30]` 之间变化，并额外插一次 `0.25 s` 的卡顿（会被
 * `MAX_MOTION_STEP = 0.1` 夹住——那是产品行为，量测必须用同一个数）。
 *
 * ## 判据
 *
 * 1. **必须抵达**：末帧 `arrived === true`，且位置严格等于终点；
 * 2. **单帧位移不超过「速度上限 × 本帧真实步长」**：不允许因为步长乱而甩出去；
 * 3. **末帧残差 ≤ 1e-6 rad**：不规则步长不许把收尾的精确性弄丢；
 * 4. **视线落点从不与镜头重合**：C04 的机制在乱步长下同样成立。
 */
const DELTAS = [1 / 60, 1 / 30, 1 / 240, 1 / 45, 1 / 90, 1 / 60, 0.25, 1 / 120];

describe('C05 不规则步长完整航段', () => {
  const target = plan();
  const legs = buildLegs(target);

  it('12 条代表航段（含内部节点 / 反向 / 短段）在不规则步长下仍收敛', () => {
    const picks = ['L01', 'L06', 'L09', 'L13', 'L21', 'L30', 'L36', 'L37', 'L40', 'L42', 'L14', 'L27'];
    const rows: Array<{ id: string; frames: number; arrived: boolean; endGap: number; residualDeg: number; maxStepRatio: number }> = [];

    for (const id of picks) {
      const spec = legs.find((item) => item.id === id);
      if (!spec) continue;
      const sampler = new OrbitSampler(target, CAMERA_TUNING);
      const motion = new CameraMotion({ sampler, tuning: CAMERA_TUNING });
      const start = arrivalPoseAt(target, spec.leg.fromId, CAMERA_TUNING)!;
      motion.setPose(start.position, start.quaternion, spec.leg.kind === 'rail' ? spec.leg.uFrom : null);

      const arrival = sampler.arrivalFrame(spec.leg);
      const endRail = arrival ? arrival.railPoint : sampler.sample(spec.leg, 1).rail;
      const endLookAt = endLookAtFor(endRail, CAMERA_TUNING);
      motion.travelOrbit(spec.leg, endLookAt);

      let guard = 0;
      let arrived = false;
      let maxStepRatio = 0;
      let lastDelta = 0;
      let previous = motion.getPosition();
      while (guard < 20_000) {
        guard += 1;
        const delta = DELTAS[guard % DELTAS.length]!;
        const frame = motion.update(delta);
        lastDelta = motion.lastDelta;
        // 引擎必须**按给定的步长推进**（并只被 `MAX_MOTION_STEP` 夹紧）。
        // 这条把「把步长写成常数」与「取消夹紧」都钉死：前者会让乱步长
        // 表面上仍然连续，后者会让一次卡顿真的把镜头甩出去。
        expect(lastDelta, `第 ${guard} 帧步长被改写`).toBeCloseTo(
          Math.min(delta, MAX_MOTION_STEP),
          12,
        );
        const position = motion.getPosition();
        const moved = position.distanceTo(previous);
        // 位移必须能被「本帧真实推进的步长」解释：0.25 s 的卡顿会被夹到
        // `MAX_MOTION_STEP`，量测若拿名义步长去除，就会把夹紧读成「甩了一帧」。
        if (lastDelta > 1e-9) {
          const nominalCap = 120 * lastDelta; // 120 u/s 的宽松上界（见报告 §9）
          maxStepRatio = Math.max(maxStepRatio, moved / Math.max(1e-9, nominalCap));
        }
        previous = position;
        if (!motion.isTraveling) {
          arrived = frame.arrived || motion.getProgress() >= 1 - 1e-9;
          break;
        }
      }

      const finalPosition = motion.getPosition();
      const expected = arrival ? arrival.position : sampler.sample(spec.leg, 1).position;
      const endGap = finalPosition.distanceTo(expected);
      const residualDeg = (motion.arrivalSnapAngle * 180) / Math.PI;

      rows.push({
        id: spec.id,
        frames: guard,
        arrived,
        endGap,
        residualDeg,
        maxStepRatio,
      });

      expect(arrived, `${id} 未在帧预算内抵达`).toBe(true);
      expect(endGap, `${id} 末帧位置偏离终点 ${endGap.toExponential(3)}`).toBeLessThanOrEqual(1e-9);
      expect(residualDeg, `${id} 末帧残差 ${residualDeg}`).toBeLessThanOrEqual(
        (EPS_SNAP_RAD * 180) / Math.PI,
      );
      expect(maxStepRatio, `${id} 单帧位移超过速度上界`).toBeLessThanOrEqual(1 + 1e-6);
    }

    console.log(
      `[M01C3]${JSON.stringify({
        kind: 'irregular-step',
        maxDelta: MAX_MOTION_STEP,
        rows: rows.map((row) => ({
          id: row.id,
          frames: row.frames,
          endGap: Number(row.endGap.toExponential(2)),
          residualDeg: Number(row.residualDeg.toExponential(2)),
          maxStepRatio: Number(row.maxStepRatio.toFixed(4)),
        })),
      })}`,
    );
  }, 300_000);

  it('视线落点在整段里从不与镜头重合（乱步长不破坏 C04）', () => {
    const spec = legs.find((item) => item.id === 'L06')!;
    const sampler = new OrbitSampler(target, CAMERA_TUNING);
    const motion = new CameraMotion({ sampler, tuning: CAMERA_TUNING });
    const start = arrivalPoseAt(target, spec.leg.fromId, CAMERA_TUNING)!;
    motion.setPose(
      start.position,
      start.quaternion,
      spec.leg.kind === 'rail' ? spec.leg.uFrom : null,
    );

    const arrival = sampler.arrivalFrame(spec.leg);
    const endLookAt = endLookAtFor(arrival ? arrival.railPoint : sampler.sample(spec.leg, 1).rail, CAMERA_TUNING);
    motion.travelOrbit(spec.leg, endLookAt);

    let guard = 0;
    let worst = Number.POSITIVE_INFINITY;
    let worstDegenerate = 0;
    while (guard < 20_000) {
      guard += 1;
      motion.update(DELTAS[guard % DELTAS.length]!);
      const position = motion.getPosition();
      const look = motion.lookAheadTarget.clone();
      const distance = look.distanceTo(position);
      if (distance < 1e-6) worstDegenerate += 1;
      worst = Math.min(worst, distance);
      if (!motion.isTraveling) break;
      // 方向必须始终可定义：与朝向的夹角不能因为退化变成 NaN。
      const forward = new Vector3(0, 0, -1).applyQuaternion(motion.getQuaternion());
      const dir = look.sub(position);
      if (dir.lengthSq() > 1e-12) {
        expect(Number.isFinite(angleBetweenDirections(forward, dir.normalize()))).toBe(true);
      }
    }
    expect(worstDegenerate).toBe(0);
    expect(worst).toBeGreaterThan(0.05);
    void quaternionAngleStable;
    void Quaternion;
  }, 300_000);
});
