import { describe, expect, it } from 'vitest';

import { quaternionAngleStable } from '../../src/engine/camera/CameraRotation';
import { Quaternion } from 'three';
import { EPS_SNAP_RAD, OMEGA_DEG, runLeg } from './red-harness';
import { buildLegs, plan } from './red-harness';

/**
 * 抵达收尾（CAMERA-03-C / C04）。
 *
 * ## 这条链旧的样子
 *
 * 1. `q → 1` 时前视目标与镜头位置**严格重合**（`RAIL_AHEAD === RAIL_HERE`，
 *    偏移又正好等于抵达偏移）；
 * 2. `CameraOrientationSolver.solve` 因此走「目标与镜头重合」早退，⑤/⑥ 都不执行；
 * 3. `CameraMotion` 的抵达分支把姿态硬拷成 `endQuaternion`——实测最大一次
 *    **101.99°**（`encounter→wish`），一帧内。
 *
 * 修法是让「前视目标 → 构图点 → 终点姿态」在段尾成为同一个几何事实：
 * 前视在抵达融合窗口内混向构图点，融合在 `outroSettleEnd < 1` 就完成，
 * 之后是收尾窗口——限速器在那里收敛，末帧对齐退化成**验证**。
 *
 * ## 判据为什么按「机制」而不是「结果」
 *
 * 结果（残差 ≤ 1e-6 rad）在 `camera-leg-matrix` 的 `#7` 里已经量过。
 * 这里量的是**机制本身**：退化帧数、收尾窗口是否存在、末帧目标离镜头多远。
 * 机制坏了，结果迟早会坏；机制在，换一条航线也不会重新退化。
 */
describe('C04 抵达收尾', () => {
  const target = plan();
  const legs = buildLegs(target);
  const epsDeg = (EPS_SNAP_RAD * 180) / Math.PI;

  it('42 条航段：没有任何一帧的视线落点与镜头重合', () => {
    let degenerate = 0;
    let worstDistance = Number.POSITIVE_INFINITY;
    let worstId = '';
    for (const spec of legs) {
      const trace = runLeg(spec.leg);
      for (const frame of trace.frames) {
        const distance = Math.hypot(
          frame.lookTarget[0] - frame.position[0],
          frame.lookTarget[1] - frame.position[1],
          frame.lookTarget[2] - frame.position[2],
        );
        if (distance < 1e-6) degenerate += 1;
        if (distance < worstDistance) {
          worstDistance = distance;
          worstId = `${spec.id}@${frame.index}`;
        }
        expect(frame.degenerateLookTarget, `${spec.id} 第 ${frame.index} 帧走了解算器早退`).toBe(false);
      }
    }
    console.log(
      `[M01C3]${JSON.stringify({ kind: 'arrival-degeneracy', degenerate, worstDistance: Number(worstDistance.toFixed(4)), worstId })}`,
    );
    expect(degenerate).toBe(0);
    expect(worstDistance).toBeGreaterThan(0.05);
  }, 900_000);

  it('抵达融合在末帧之前就完成（outroSettleEnd < 1，且有非零收尾时长）', () => {
    let worstSettleEnd = 0;
    for (const spec of legs) {
      const trace = runLeg(spec.leg);
      // 融合必须在最后一帧之前结束；否则「末帧对齐」就只能靠补转。
      expect(trace.summary.outroSettleEnd, `${spec.id} outroSettleEnd`).toBeLessThan(1);
      expect(trace.summary.outroSettleEnd, `${spec.id} outroSettleEnd`).toBeGreaterThan(
        trace.summary.outroStart,
      );
      // 收尾窗口必须真的存在（有限时长），否则等于没留收敛时间。
      expect(trace.summary.arrivalSettleSeconds, `${spec.id} 收尾时长`).toBeGreaterThan(0);
      worstSettleEnd = Math.max(worstSettleEnd, trace.summary.outroSettleEnd);
    }
    expect(worstSettleEnd).toBeLessThan(1);
  }, 900_000);

  it('末帧残差 ≤ 1e-6 rad，且末帧整步转角不超过一帧的限速步长', () => {
    const dt = 1 / 60;
    const budget = OMEGA_DEG * dt * (1 + 1e-5);
    for (const spec of legs) {
      const trace = runLeg(spec.leg);
      expect(trace.summary.preSnapResidualDeg, `${spec.id} 末帧残差`).toBeLessThanOrEqual(epsDeg);
      expect(trace.summary.lastFrameAngleDeg, `${spec.id} 末帧整步`).toBeLessThanOrEqual(budget);
    }
  }, 900_000);

  it('收尾段的目标方向 = 终点构图方向（前视与构图同源）', () => {
    for (const spec of legs.slice(0, 12)) {
      const trace = runLeg(spec.leg);
      const last = trace.frames[trace.frames.length - 1]!;
      const lastLimited = new Quaternion(
        last.limitedQuaternion[0],
        last.limitedQuaternion[1],
        last.limitedQuaternion[2],
        last.limitedQuaternion[3],
      );
      const aligned = new Quaternion(
        last.alignedQuaternion[0],
        last.alignedQuaternion[1],
        last.alignedQuaternion[2],
        last.alignedQuaternion[3],
      );
      // 末帧的 ⑥ 只是把 `limited` 抄成 `aligned`；两者差就是「强制补转」的量。
      expect((quaternionAngleStable(lastLimited, aligned) * 180) / Math.PI).toBeLessThanOrEqual(
        epsDeg,
      );
    }
  }, 900_000);
});
