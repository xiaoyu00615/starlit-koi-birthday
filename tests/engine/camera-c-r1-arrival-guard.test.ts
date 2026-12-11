import { describe, expect, it } from 'vitest';

import { CAMERA_TUNING } from '../../src/engine/camera/CameraConfig';
import { EPS_SNAP_RAD } from '../../src/engine/camera/CameraMotion';
import { canSnapToEnd, failedConstraints } from '../../src/engine/camera/CameraMotionPlan';
import { quaternionAngleStable } from '../../src/engine/camera/CameraRotation';
import { buildLegs, runLeg } from './red-harness';

/**
 * R1-04：末帧硬转的**条件守卫**与其负对照（M01-CAMERA-03-C-R1）。
 *
 * ## 旧行为
 *
 * `CameraMotion.update` 走到 `raw ≥ 1` 时无条件 `quaternion.copy(endQuaternion)`。
 * C04 之前实测最大一次 **101.99°**（`encounter→wish`），一帧内完成——
 * 既超过限速器预算，也让「抵达」业务事件在姿态还没到的时候触发。
 *
 * ## 现在的行为
 *
 * 只在**合法剩余角度预算**内才精确抵达：
 * `residualRad ≤ maxTurnRate · Δt + EPS_SNAP_RAD`。不满足就保留限速后的姿态，
 * 报 `arrivalReached = false` / `didRefuseArrivalSnap() = true`，并且**不置抵达**。
 *
 * ## 为什么必须有负对照
 *
 * C04 的「42/42 残差为 0」在**无条件复制**下也会成立——那个数字证明不了守卫存在。
 * 所以必须构造一个**故意不可行**的短时长，验证四件事：
 * 1. 不超预算强行抵达；
 * 2. 不伪造收敛（残差如实留下）；
 * 3. 明确报未完成（`arrivalReached === false`）；
 * 4. 不触发抵达业务事件。
 *
 * ## 第一版负对照为什么失败（保留记录）
 *
 * 第一版用 `new CameraMotion` + 默认初始姿态 + `baseDuration: 0.2` 驱动 `L09`，
 * 结果 `arrivalReached = true`、残差 `0`。原因不是守卫失效，而是**起手姿态不对**：
 * 控制器的初始四元数与这条腿的终点构图近乎重合，需要转的角度本来就接近零，
 * 于是「预算不够」这个前提根本没建立。改用**产品同源的起手姿态**（`runLeg` 解析
 * 出的停靠位）与**需要大幅转身的反向腿**之后，短时长才真的不可行。
 * 这条弯路本身说明：负对照必须先把「不可行」证明出来，再谈守卫。
 */

const legs = buildLegs();

/** 反向腿（`guardian→departure`），转身需求最大的一类。 */
const HARD_ID = 'L37';
/** 短时长：`baseDuration: 0.1` ⇒ 上限 `2.5 × 0.1 = 0.25 s`。 */
const SHORT_BASE = 0.1;

const rate = CAMERA_TUNING.orientation.maxTurnRate;

function asQuaternion(row: readonly [number, number, number, number]) {
  return { x: row[0], y: row[1], z: row[2], w: row[3] } as never;
}

describe('R1-04 末帧条件守卫', () => {
  it('`canSnapToEnd` 只在合法预算内放行（含 `EPS_SNAP_RAD` 内的浮点余量）', () => {
    const spin = (theta: number) =>
      ({
        x: 0,
        y: Math.sin(theta / 2),
        z: 0,
        w: Math.cos(theta / 2),
      }) as never;
    const identity = { x: 0, y: 0, z: 0, w: 1 } as never;

    const inside = canSnapToEnd(spin(0.4), identity, 1, 0.5, EPS_SNAP_RAD);
    expect(inside.allowed).toBe(true);
    expect(inside.residualRad).toBeCloseTo(0.4, 6);
    expect(inside.budgetRad).toBeCloseTo(0.5 + EPS_SNAP_RAD, 12);

    const outside = canSnapToEnd(spin(0.6), identity, 1, 0.5, EPS_SNAP_RAD);
    expect(outside.allowed).toBe(false);

    // 边界：正好等于预算 → 放行；刚好超出 EPS → 拒绝。
    expect(canSnapToEnd(spin(0.5), identity, 1, 0.5, EPS_SNAP_RAD).allowed).toBe(true);
    expect(
      canSnapToEnd(spin(0.5 + EPS_SNAP_RAD * 10), identity, 1, 0.5, EPS_SNAP_RAD).allowed,
    ).toBe(false);
    // 零步长：残余必须严格为 0 才放行（只剩 EPS 的余量）。
    expect(canSnapToEnd(spin(1e-3), identity, 1, 0, EPS_SNAP_RAD).allowed).toBe(false);
    expect(canSnapToEnd(identity, identity, 1, 0, EPS_SNAP_RAD).allowed).toBe(true);
    // 零速率不得放大预算。
    expect(canSnapToEnd(spin(0.5), identity, 0, 10, EPS_SNAP_RAD).allowed).toBe(false);
  });

  it('负对照：故意不可行的短时长不制造抵达，残差如实留下', () => {
    const spec = legs.find((item) => item.id === HARD_ID)!;
    const short = runLeg(spec.leg, { motionExperiment: { baseDuration: SHORT_BASE } });
    const plan = short.plan!;
    const last = short.frames[short.frames.length - 1]!;
    const refusedFrames = short.frames.filter((frame) => frame.arrivalRefused).length;
    const reachedFrames = short.frames.filter((frame) => frame.arrivalReached).length;
    const snapFrames = short.frames.filter((frame) => frame.motionSnapExecuted).length;

    console.log(
      '[R104-INFEASIBLE]' +
        JSON.stringify({
          leg: HARD_ID,
          base: SHORT_BASE,
          planned: Number(plan.duration.planned.toFixed(4)),
          ceiling: Number(plan.duration.ceiling.toFixed(4)),
          capped: plan.duration.capped,
          limiting: plan.duration.limiting,
          feasibility: plan.feasibility,
          failed: failedConstraints(plan.constraints),
          preSnapDeg: Number(short.summary.preSnapResidualDeg.toFixed(4)),
          refusedFrames,
          reachedFrames,
          snapFrames,
          lastReached: last.arrivalReached,
          lastRefused: last.arrivalRefused,
        }),
    );

    // 1. 前提成立：上限真的把时长压住了，并且计划自己承认不可行。
    expect(plan.duration.planned).toBeLessThanOrEqual(0.25 + 1e-9);
    expect(plan.duration.capped).toBe(true);
    expect(plan.feasibility).not.toBe('VERIFIED_FEASIBLE');
    // 2. 不超预算强行抵达：没有任何一帧执行了对齐。
    expect(snapFrames).toBe(0);
    // 3. 残差如实留下，远大于 `EPS_SNAP_RAD`。
    expect(short.summary.preSnapResidualDeg).toBeGreaterThan(1);
    expect(last.arrivalReached).toBe(false);
    // 4. 明确报未完成，并且每一帧都在报「拒绝」而不是「已抵达」。
    expect(last.arrivalRefused).toBe(true);
    expect(reachedFrames).toBe(0);
    expect(refusedFrames).toBeGreaterThan(0);
    // 5. 两条对齐路径在预算外都**不许**自称「执行过」：
    //    求解器的 ⑥ 与执行器的抵达分支是两把锁，任一把谎报都会让
    //    「末帧一定被对齐过」这条契约（A-01）失去意义。
    expect(last.solverSnapExecuted).toBe(false);
    expect(last.motionSnapExecuted).toBe(false);
    // 6. 抵达残差必须被**如实量到**：`arrivalSnapDeg` 就是抵达分支量到的
    //    未消除残差。硬写 0 会让「拒绝」变成一条没有读数的空话（M-05 的形状）。
    //
    //    R2 / E03 起它的起点是**帧前真实姿态**（不是 ⑤ 之后的姿态）：
    //    于是 `arrivalSnapDeg = preSnapResidualDeg + 本帧 ⑤ 的限速步进`。
    //    这个恒等式同时证明了两件事——预算没有按「已经转过一次」的姿态算，
    //    而且这一帧真的只走了一个限速步。
    expect(short.summary.arrivalSnapDeg).toBeGreaterThan(1);
    expect(short.summary.arrivalSnapDeg - short.summary.preSnapResidualDeg).toBeCloseTo(
      last.limitedStepDeg,
      6,
    );
    expect(last.limitedStepDeg).toBeLessThanOrEqual((rate / 60) * (180 / Math.PI) + 1e-6);
  }, 120_000);

  it('负对照不是「没飞到」：时间轴走完之后仍然拒绝（不许伪造收敛）', () => {
    const spec = legs.find((item) => item.id === HARD_ID)!;
    const short = runLeg(spec.leg, { motionExperiment: { baseDuration: SHORT_BASE } });
    const last = short.frames[short.frames.length - 1]!;
    // 时间轴真的走完了（`raw` 到达 1），否则「拒绝」只是「中途」的另一种说法。
    expect(last.raw).toBeGreaterThanOrEqual(1 - 1e-9);
    // 位置确实被交付到抵达位（那是位置的事），姿态却**没有**被改写成终点：
    // `arrivalSnapDeg` 就是抵达分支量到的、**没有**被消除的残差。
    expect(short.summary.arrivalSnapDeg).toBeGreaterThan(1);
    const endAngle = quaternionAngleStable(
      asQuaternion(last.outputQuaternion),
      short.plan!.end.quaternion as never,
    );
    console.log(
      '[R104-ENCORE]' +
        JSON.stringify({
          lastRaw: Number(last.raw.toFixed(6)),
          endAngleDeg: Number(((endAngle * 180) / Math.PI).toFixed(4)),
          budgetDeg: Number(((rate * last.probeDelta * 180) / Math.PI).toFixed(4)),
        }),
    );
    expect((endAngle * 180) / Math.PI).toBeGreaterThan(1);
    // 差距必须真的超出预算（否则守卫没有理由拒绝）。
    expect(endAngle).toBeGreaterThan(rate * Math.max(1e-9, last.probeDelta) + EPS_SNAP_RAD);
  }, 120_000);

  it('正对照：可行时长下精确抵达且不再有强制修正（C04 的 42/42 保持）', () => {
    const spec = legs.find((item) => item.id === HARD_ID)!;
    const normal = runLeg(spec.leg);
    const last = normal.frames[normal.frames.length - 1]!;
    const endAngle = quaternionAngleStable(
      asQuaternion(last.outputQuaternion),
      normal.plan!.end.quaternion as never,
    );
    console.log(
      '[R104-FEASIBLE]' +
        JSON.stringify({
          planned: Number(normal.plan!.duration.planned.toFixed(4)),
          capped: normal.plan!.duration.capped,
          lastReached: last.arrivalReached,
          lastRefused: last.arrivalRefused,
          endAngleDeg: Number(((endAngle * 180) / Math.PI).toFixed(6)),
          preSnapDeg: Number(normal.summary.preSnapResidualDeg.toFixed(6)),
        }),
    );
    expect(last.arrivalReached).toBe(true);
    expect(last.arrivalRefused).toBe(false);
    expect(endAngle).toBeLessThanOrEqual(EPS_SNAP_RAD);
    // 末帧对齐退化成「验证」：末帧之前残差已经是 0。
    expect(normal.summary.preSnapResidualDeg).toBeLessThanOrEqual(1e-6);
  }, 120_000);

  it('42 条腿在正式参数下全部抵达，且没有任何一条触发拒绝（保留 C04 的 42/42）', () => {
    const rejected: string[] = [];
    const missed: string[] = [];
    for (const spec of legs) {
      const trace = runLeg(spec.leg);
      const last = trace.frames[trace.frames.length - 1]!;
      if (last.arrivalRefused) rejected.push(spec.id);
      if (!last.arrivalReached) missed.push(spec.id);
    }
    console.log('[R104-ALL]' + JSON.stringify({ rejected, missed, legs: legs.length }));
    expect(rejected).toEqual([]);
    expect(missed).toEqual([]);
  }, 900_000);
});
