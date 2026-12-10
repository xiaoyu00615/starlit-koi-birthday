import { Quaternion, Vector3 } from 'three';
import { describe, expect, it } from 'vitest';

import {
  CAMERA_TUNING,
  CAMERA_TUNING_BOUNDS,
  readTuningNumber,
  withTuningNumber,
} from '../../src/engine/camera/CameraConfig';
import {
  CAMERA_LAB_STORAGE_KEY,
  changedKeys,
  parseLabTuning,
  reloadRequiredKeys,
  resetLabTuning,
  serializeLabTuning,
} from '../../src/engine/camera/CameraLab';
import { CameraMotion } from '../../src/engine/camera/CameraMotion';
import { arrivalPoseAt, endLookAtFor } from '../../src/engine/camera/CameraLegTrace';
import { OrbitSampler } from '../../src/engine/orbit/OrbitSampler';
import {
  createOrbitLeg,
  createOrbitLegFromU,
  resolveArrivalFrame,
} from '../../src/engine/orbit/OrbitPlan';
import {
  isAtArrivalFrame,
  isAtNodeArrival,
  resolveTravelDecision,
} from '../../src/engine/orbit/leg-resolution';
import { lookRotation } from '../../src/engine/math/vector';

import { buildLegs, plan, type LegSpec } from './red-harness';

/**
 * R-06 / Camera Lab 的**状态所有权**（RED 阶段，维度 C）。
 *
 * ## 这一层要证明什么
 *
 * 工作台是唯一能把生产参数改坏的入口，也是唯一能在「真实旅程之外」驱动
 * 同一台摄像机的入口。因此它必须满足三条所有权边界：
 *
 * 1. **它不能改生产默认值**（`CAMERA_TUNING` 是单一事实源）；
 * 2. **它的调试状态不能写进旅程存档**（两个 localStorage 键必须分开）；
 * 3. **它的循环 / 重播 / 停止不能伪造「已抵达」**，而「已抵达」的判据是
 *    **正反两侧都试**——只试正向会让反向抵达被当成「没到」，于是重放一次揭晓。
 *
 * ## 覆盖分工（必须与浏览器证据一起读）
 *
 * | 场景 | 本文件（单元） | 浏览器（`camera-red-poses.spec.ts`） |
 * | --- | --- | --- |
 * | 正常旅程 | 相邻段决策 + 位姿 | 真实页面 |
 * | 循环 / 重播 / 关闭 | 决策层可证的约束 | `setLabLoop` / `replayTravel` / `stopLabPlayback` |
 * | 停止 / 暂停 / 恢复 | `CameraMotion` 直接可证 | 改写道的连续性 |
 * | 连续改道 | `resolveTravelDecision` 逐次重算 | 暂停后改道（D-01） |
 *
 * 循环与重播只能靠真实舞台验证：它们在 `StarfieldStage` 里，构造需要 WebGL。
 * 这一条在报告 §12.3 里写明，不当作已覆盖。
 */

const TUNING = CAMERA_TUNING;
const LOOK_OFFSET = CAMERA_TUNING.desktopLookOffset;

/** 某个节点的抵达视线落点（与舞台 `lookAtFor` 同源：轨道点 + 构图偏移）。 */
function lookAtFor(nodeId: string): Vector3 {
  const stance = plan().stances.get(nodeId)!;
  return stance.lookAt.clone().add(new Vector3(LOOK_OFFSET[0], LOOK_OFFSET[1], LOOK_OFFSET[2]));
}

/** 把镜头放到某个抵达帧上，并按「看向该星」给出朝向。 */
function poseAtArrival(nodeId: string, backward: boolean): { position: Vector3; quaternion: Quaternion } {
  const frame = resolveArrivalFrame(plan(), nodeId, backward, TUNING);
  if (!frame) throw new Error(`拿不到 ${nodeId} 的${backward ? '反向' : '正向'}抵达帧`);

  const lookAt = lookAtFor(nodeId);
  const direction = lookAt.clone().sub(frame.position).normalize();
  return { position: frame.position.clone(), quaternion: lookRotation(frame.position, direction) };
}

describe('R-06 Camera Lab 状态所有权', () => {
  it('C-01 正反向抵达守卫：两侧都认（M-08 的目标用例）', () => {
    const nodeId = 'wish';
    const lookAt = lookAtFor(nodeId);
    const forward = poseAtArrival(nodeId, false);
    const backward = poseAtArrival(nodeId, true);

    // 两侧必须**都被认成抵达**。
    expect(isAtNodeArrival(plan(), nodeId, lookAt, forward)).toBe(true);
    expect(isAtNodeArrival(plan(), nodeId, lookAt, backward)).toBe(true);

    // 两侧位置相距 ∼2×arrivalDistance，确实是两个不同的落点。
    expect(forward.position.distanceTo(backward.position)).toBeGreaterThan(10);

    // 判别力自检：把守卫退化成「只试正向」，反向位姿必须被判成「没到」。
    // 这一段**不是**多余——没有它，上面两条断言无法区分「两侧都对」与「恒为真」。
    const forwardOnly = (pose: { position: Vector3; quaternion: Quaternion }): boolean => {
      const frame = resolveArrivalFrame(plan(), nodeId, false, TUNING);
      return frame !== null && isAtArrivalFrame(frame, lookAt, pose);
    };
    expect(forwardOnly(forward)).toBe(true);
    expect(forwardOnly(backward)).toBe(false);

    console.log(
      '[M01C3-LAB]' +
        JSON.stringify({
          case: 'C-01',
          nodeId,
          separation: Number(forward.position.distanceTo(backward.position).toFixed(4)),
          bothDirections: [
            isAtNodeArrival(plan(), nodeId, lookAt, forward),
            isAtNodeArrival(plan(), nodeId, lookAt, backward),
          ],
          forwardOnlyDegradation: [forwardOnly(forward), forwardOnly(backward)],
        }),
    );
  });

  it('C-02 抵达守卫的负例：位置偏 1 u 或朝向歪 90° 都不算抵达', () => {
    const nodeId = 'wish';
    const lookAt = lookAtFor(nodeId);
    const forward = poseAtArrival(nodeId, false);

    const shifted = {
      position: forward.position.clone().add(new Vector3(1, 0, 0)),
      quaternion: forward.quaternion.clone(),
    };
    expect(isAtNodeArrival(plan(), nodeId, lookAt, shifted)).toBe(false);

    const yaw90 = new Quaternion().setFromAxisAngle(new Vector3(0, 1, 0), Math.PI / 2);
    const turned = {
      position: forward.position.clone(),
      quaternion: forward.quaternion.clone().multiply(yaw90),
    };
    expect(isAtNodeArrival(plan(), nodeId, lookAt, turned)).toBe(false);

    console.log(
      '[M01C3-LAB]' +
        JSON.stringify({
          case: 'C-02',
          shiftedAccepted: isAtNodeArrival(plan(), nodeId, lookAt, shifted),
          turnedAccepted: isAtNodeArrival(plan(), nodeId, lookAt, turned),
        }),
    );
  });

  it('C-03 连续改道：每次都以当前 u 重算，不复用上一段的计划', () => {
    const target = plan();
    // 目标取轨道末端（`guardian`），于是三个起点都在它之前：剩余弧长必须递减。
    const targetNode = 'guardian';
    const lookAt = lookAtFor(targetNode);

    // 同一条轨道上换三次起点，每次都用「当前 u」重新规划。
    const fromUs = [0.42, 0.61, 0.78];
    const decisions = fromUs.map((fromU) => {
      const stance = target.stances.get(targetNode)!;
      const pose = {
        position: target.curve.getPointAt(fromU, new Vector3()),
        quaternion: new Quaternion(),
      };
      const decision = resolveTravelDecision(target, fromU, targetNode, pose, lookAt, TUNING);
      return { fromU, behind: stance.u < fromU, decision };
    });

    for (const row of decisions) {
      expect(row.decision).not.toBeNull();
      expect(row.decision!.kind).toBe('travel');
      if (row.decision!.kind !== 'travel') continue;
      const leg = row.decision!.leg;
      // 起点必须接在当前 u 上，不能回到节点。
      expect(leg.kind).toBe('rail');
      if (leg.kind !== 'rail') continue;
      expect(Math.abs(leg.uFrom - row.fromU)).toBeLessThan(1e-9);
      // 方向由「目标在哪一侧」决定。
      expect(leg.backward).toBe(row.behind);
    }

    // 单调递进的 fromU 应当给出单调缩短的剩余弧长（每次都重算，不累积）。
    const lengths = decisions.map((row) =>
      row.decision && row.decision.kind === 'travel' ? row.decision.leg.arcLength : Number.NaN,
    );
    expect(lengths[0]!).toBeGreaterThan(lengths[1]!);
    expect(lengths[1]!).toBeGreaterThan(lengths[2]!);

    console.log('[M01C3-LAB]' + JSON.stringify({ case: 'C-03', lengths }));
  });

  it('C-04 不在停靠位时改道，决策不许给出 arrive（避免伪造抵达）', () => {
    const target = plan();
    const lookAt = lookAtFor('wish');

    // 全景机位（不在主轨道上）→ 只能给入场/收尾段。
    const pose = {
      position: target.overview.position.clone(),
      quaternion: new Quaternion(),
    };
    const decision = resolveTravelDecision(target, null, 'wish', pose, lookAt, TUNING);
    expect(decision).not.toBeNull();
    expect(decision!.kind).toBe('travel');

    // 停在别处的位姿去点「已经到过」的星：从 u 上看已经重合，但位姿不在抵达位上，
    // 因此必须给 settle 段而不是 arrive。
    const stance = target.stances.get('wish')!;
    const offPose = {
      position: stance.position.clone().add(new Vector3(3, 0, 0)),
      quaternion: new Quaternion(),
    };
    const near = resolveTravelDecision(target, stance.u, 'wish', offPose, lookAt, TUNING);
    expect(near === null || near.kind !== 'arrive').toBe(true);

    console.log(
      '[M01C3-LAB]' +
        JSON.stringify({
          case: 'C-04',
          overviewDecision: decision!.kind,
          nearStanceKind: near === null ? null : near.kind,
        }),
    );
  });

  it('C-05 改道后首帧连续：位移不超过一帧步长，朝向不超过一帧转向上限', () => {
    const target = plan();
    const spec: LegSpec = buildLegs().find((row) => row.pair === 'departure→guardian')!;
    const sampler = new OrbitSampler(target, TUNING);
    const motion = new CameraMotion({ sampler, tuning: TUNING });
    const start = arrivalPoseAt(target, spec.fromId, TUNING)!;

    motion.setPose(start.position, start.quaternion, spec.leg.kind === 'rail' ? spec.leg.uFrom : null);
    const arrival = sampler.arrivalFrame(spec.leg);
    const endRail = arrival ? arrival.railPoint : sampler.sample(spec.leg, 1).rail;
    motion.travelOrbit(spec.leg, endLookAtFor(endRail, TUNING));

    for (let index = 0; index < 240; index += 1) motion.update(1 / 60);

    const beforeStop = motion.getPosition();
    const stopQuaternion = motion.getQuaternion();
    const stopU = motion.currentRailU;

    // 改道 = 停表（位姿不动）+ 用当前 u 重新规划。
    motion.stop();
    expect(motion.getPosition().distanceTo(beforeStop)).toBe(0);
    // 逐分量比，不比 `angleTo`：单位四元数自己和自己做 `angleTo` 会得到
    // 2·acos(1 − 1e-16) ≈ 9e-8 —— 那是浮点噪声，不是姿态变了。
    // 本仓库在 `camera-param-freeze` 的 B-04 里已经踩过同一个坑。
    const stopNow = motion.getQuaternion();
    expect(Math.abs(stopNow.x - stopQuaternion.x)).toBe(0);
    expect(Math.abs(stopNow.y - stopQuaternion.y)).toBe(0);
    expect(Math.abs(stopNow.z - stopQuaternion.z)).toBe(0);
    expect(Math.abs(stopNow.w - stopQuaternion.w)).toBe(0);

    const redirect = createOrbitLegFromU(target, stopU!, 'eternity', TUNING);
    expect(redirect).not.toBeNull();

    const redirectArrival = sampler.arrivalFrame(redirect!);
    const redirectRail = redirectArrival ? redirectArrival.railPoint : sampler.sample(redirect!, 1).rail;
    motion.travelOrbit(redirect!, endLookAtFor(redirectRail, TUNING));

    const frame = motion.update(1 / 60);
    const jump = frame.position.distanceTo(beforeStop);
    const turn = frame.quaternion.angleTo(stopQuaternion);
    const budget = TUNING.orientation.maxTurnRate * (1 / 60) * 1.00001;

    console.log(
      '[M01C3-LAB]' +
        JSON.stringify({
          case: 'C-05',
          jump: Number(jump.toFixed(6)),
          turnRad: turn,
          turnBudgetRad: budget,
          redirectedU: { from: redirect!.kind === 'rail' ? redirect!.uFrom : null },
        }),
    );

    // 方向上的硬约束：一帧之内不能跳过一帧能走的距离，也不能转过一帧的上限。
    expect(turn).toBeLessThanOrEqual(budget);
    // 位移的上界取「本帧速度 × dt」再加一点余量给偏离补偿。
    expect(jump).toBeLessThanOrEqual(Math.max(0.5, frame.speed / 60) * 1.25 + 1e-6);
  });

  it('C-06 Lab 的存档键与旅程存档键分离，导出物只含可调参数', () => {
    expect(CAMERA_LAB_STORAGE_KEY).not.toBe('memoria.journey.v1');
    expect(CAMERA_LAB_STORAGE_KEY).toContain('camera-lab');

    const exported = JSON.parse(serializeLabTuning()) as Record<string, number>;
    const allowed = new Set(CAMERA_TUNING_BOUNDS.map((bound) => bound.key));

    for (const key of Object.keys(exported)) {
      expect(allowed.has(key), `导出物里出现了不可调字段 ${key}`).toBe(true);
    }
    // 不可调的字段一个都不许出现（它们是后门）。
    for (const forbidden of ['desktopLookOffset', 'portraitLookOffset', 'near', 'far', 'arcLengthDivisions']) {
      expect(Object.keys(exported)).not.toContain(forbidden);
    }

    console.log(
      '[M01C3-LAB]' +
        JSON.stringify({ case: 'C-06', storageField: CAMERA_LAB_STORAGE_KEY, fields: Object.keys(exported).length }),
    );
  });

  it('C-07 Lab 的 pending 视图只报 segment 键（改参数要重播才看见）', () => {
    const tuning = withTuningNumber(
      withTuningNumber(CAMERA_TUNING, 'cruiseSpeed', 20),
      'fov',
      70,
    );
    const changed = changedKeys(tuning);
    const pending = reloadRequiredKeys(tuning);

    expect(changed).toContain('cruiseSpeed');
    expect(changed).toContain('fov');
    expect(pending).toEqual(['cruiseSpeed']);
    for (const key of pending) {
      expect(CAMERA_TUNING_BOUNDS.find((bound) => bound.key === key)!.rebuild).toBe('segment');
    }

    console.log('[M01C3-LAB]' + JSON.stringify({ case: 'C-07', changed, pending }));
  });

  it('C-08 恢复默认不写坏生产常量：withTuningNumber 不就地改', () => {
    const snapshot = JSON.stringify(CAMERA_TUNING);
    const reset = resetLabTuning();

    // 值相同，且（如实记录）返回的是**同一个对象**。
    expect(JSON.stringify(reset)).toBe(snapshot);
    expect(reset).toBe(CAMERA_TUNING);

    // 真正的保护在这里：唯一写入口 `withTuningNumber` 返回新对象，不动入参。
    const modified = withTuningNumber(CAMERA_TUNING, 'fov', 70);
    expect(modified).not.toBe(CAMERA_TUNING);
    expect(modified.fov).toBe(70);
    expect(JSON.stringify(CAMERA_TUNING)).toBe(snapshot);
    expect(readTuningNumber(CAMERA_TUNING, 'fov')).toBe(55);

    console.log(
      '[M01C3-LAB]' +
        JSON.stringify({ case: 'C-08', aliased: reset === CAMERA_TUNING, productionFov: readTuningNumber(CAMERA_TUNING, 'fov') }),
    );
  });

  it('C-09 导入不静默：未知字段与越界值都进 rejected', () => {
    const result = parseLabTuning('{"fov": 60, "nope": 1, "cruiseSpeed": 999}');

    expect(result.applied).toEqual(['fov']);
    const rejectedFields = result.rejected.map((row) => row.field).sort();
    expect(rejectedFields).toEqual(['cruiseSpeed', 'nope']);
    for (const row of result.rejected) {
      expect(row.reason.length).toBeGreaterThan(0);
    }

    console.log(
      '[M01C3-LAB]' +
        JSON.stringify({ case: 'C-09', applied: result.applied, rejected: result.rejected.map((row) => row.field) }),
    );
  });

  it('C-10 正常旅程：相邻段按顺序可飞，且每段起点接上一段终点', () => {
    const target = plan();
    const pairs = [
      ['departure', 'encounter'],
      ['encounter', 'eternity'],
      ['eternity', 'wish'],
    ] as const;

    let expectedStart: Vector3 | null = null;
    for (const [from, to] of pairs) {
      const leg = createOrbitLeg(target, from, to, TUNING);
      expect(leg).not.toBeNull();

      const sampler = new OrbitSampler(target, TUNING);
      const sample = sampler.sample(leg!, 0);
      if (expectedStart) {
        // 上一段的终点轨道点 = 本段起点轨道点（同一颗星）。
        expect(sample.rail.distanceTo(expectedStart)).toBeLessThan(1e-6);
      }
      const end = sampler.sample(leg!, 1);
      expectedStart = end.rail.clone();
    }

    console.log('[M01C3-LAB]' + JSON.stringify({ case: 'C-10', pairs: pairs.length }));
  });
});
