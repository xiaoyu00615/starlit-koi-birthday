import { Quaternion } from 'three';
import { describe, expect, it } from 'vitest';

import { CAMERA_TUNING } from '../../src/engine/camera/CameraConfig';
import {
  DEG_PER_RAD,
  EPS_FLOAT,
  EPS_SNAP_RAD,
  OMEGA_DEG,
  buildLegs,
  runLeg,
} from './red-harness';

/**
 * B：**抵达硬转的量测契约**。
 *
 * 这一组不判「产品好不好」，先判「量得对不对」。四条必须成立：
 *
 * 1. 四个量互不冒充：`lastFrameAngle` / `preSnapResidual` /
 *    `snapCorrectionAngle` / `actualAngularRate`；
 * 2. `preSnapResidual` 读的是**限速之后**的姿态，不是上一帧 `this.output`；
 * 3. 末帧对齐的**真实**残差由求解器直接报，不允许用「末帧整步转角减一个限速步长」推；
 * 4. 帧率一致性比较的是「同一物理时刻的转角 / 步长」，不是相同帧号。
 *
 * 报告 §4 的 F15/F16 就是这一组的结论。
 */

const specs = buildLegs();

describe('B 抵达四量的量测契约', () => {
  it('每一帧的量测快照都属于本帧（没有沿用上一帧）', () => {
    const stale = specs
      .map((spec) => {
        const trace = runLeg(spec.leg);
        // 末帧的 `raw` 由抵达分支写成精确的 1，而求解器收到的是
        // `elapsed / duration`（可能是 0.9999999999999999）——同一个时刻的两种
        // 浮点写法，不是「沿用上一帧」。所以按 1e-9 比，不按 `!==` 比。
        const bad = trace.frames.filter((frame) => Math.abs(frame.probeRaw - frame.raw) > 1e-9);
        return { id: spec.id, bad: bad.length };
      })
      .filter((row) => row.bad > 0);

    // 早退帧曾经整帧不写快照，导致末两帧读到上一帧的数（RED 阶段实测）。
    expect(stale).toEqual([]);
  }, 300_000);

  it('末帧的整步转角 = ⑤ 步长 + ⑥ 对齐量（恒等式，不是近似）', () => {
    const rows = specs.map((spec) => {
      const trace = runLeg(spec.leg);
      const last = trace.frames[trace.frames.length - 1]!;
      const lhs = trace.summary.lastFrameAngleDeg;
      const rhs = last.limitedStepDeg + trace.summary.snapCorrectionDeg;
      return { id: spec.id, gap: Math.abs(lhs - rhs) };
    });

    const worst = rows.reduce((best, row) => (row.gap > best.gap ? row : best), rows[0]!);
    expect(worst.gap).toBeLessThan(1e-6);
  }, 300_000);

  it('arrivalSnapAngle 与 preSnapResidual 的关系取决于末帧走哪条路径', () => {
    // 这是 R2 结论的修正：`arrivalSnapAngle` **不是**结构性恒 0。
    // 它恒 0 的前提是 solve 的 ⑥ 真的执行了；而 60 fps 下所有航段的末帧
    // 都走「目标与镜头重合」的早退路径，⑥ 不执行，对齐改由 CameraMotion
    // 的抵达分支完成——于是这个字段读到的正是**真实残差**。
    const rows = specs.map((spec) => {
      const trace = runLeg(spec.leg);
      const last = trace.frames[trace.frames.length - 1]!;
      return {
        id: spec.id,
        stepped: last.stepped,
        legacyDeg: trace.summary.arrivalSnapDeg,
        residualDeg: trace.summary.preSnapResidualDeg,
      };
    });

    const degenerate = rows.filter((row) => !row.stepped).length;

    console.log(
      '[M01C3-ARRIVAL]' +
        JSON.stringify({
          legs: rows.length,
          degenerateLastFrame: degenerate,
          maxLegacyDeg: Math.max(...rows.map((row) => row.legacyDeg)),
        }),
    );

    // 早退帧上两个量必须相等：⑥ 没跑，CameraMotion 的量就是残差本身。
    const mismatched = rows
      .filter((row) => !row.stepped)
      .filter((row) => Math.abs(row.legacyDeg - row.residualDeg) > 1e-9)
      .map((row) => row.id);

    expect(mismatched).toEqual([]);
  }, 300_000);

  it('preSnapResidual 不超过「末帧整步转角」——残差不能大于它要解释的动作', () => {
    const violations = specs
      .map((spec) => {
        const trace = runLeg(spec.leg);
        return {
          id: spec.id,
          ok: trace.summary.preSnapResidualDeg <= trace.summary.lastFrameAngleDeg + 1e-9,
        };
      })
      .filter((row) => !row.ok)
      .map((row) => row.id);

    expect(violations).toEqual([]);
  }, 300_000);

  it('帧率一致性：同一 raw 区间的**累计转角 / 时长**在 30/60/120/240 fps 下一致', () => {
    // 为什么不是「同一帧号的转角」：那会把**区间平均角速度**与**瞬时角速度**
    // 拿来比。RED 阶段实测过一次：raw≈0.31 处 60 fps 读 24.67°/s、240 fps 读
    // 21.87°/s，差 13%，看着像帧率依赖，其实是那 1/60 秒里角速度本身掉了 11%
    // （融合窗口边界）。这正是任务 C 第 9 项说的「不能直接比相同帧号」。
    //
    // 正确的可比量：在**同一 raw 区间**上把逐帧转角累加，除以该区间实际耗时。
    // 两边覆盖同一段物理时间，累计量必须一致；差异只应来自 O(dt²) 的离散误差。
    const spec = specs[0]!;
    const from = 0.30;
    const to = 0.50;
    const rows: { fps: number; span: number; rate: number }[] = [];

    for (const fps of [30, 60, 120, 240]) {
      const trace = runLeg(spec.leg, { fps });
      let angle = 0;
      let span = 0;

      for (let index = 1; index < trace.frames.length; index += 1) {
        const previous = trace.frames[index - 1]!;
        const current = trace.frames[index]!;
        if (!(current.raw >= from && current.raw <= to)) continue;
        angle += current.angularSpeedDeg * (current.t - previous.t);
        span += current.t - previous.t;
      }

      rows.push({ fps, span, rate: span > 0 ? angle / span : Number.NaN });
    }

    const reference = rows[1]!.rate;
    const worst = rows.reduce(
      (best, row) => Math.max(best, Math.abs(row.rate - reference) / Math.max(1e-9, reference)),
      0,
    );

    console.log(
      '[M01C3-FPS]' +
        JSON.stringify({
          window: [from, to],
          rates: rows.map((row) => `${row.fps}fps=${row.rate.toFixed(3)}°/s`),
          worstRelative: worst,
        }),
    );

    expect(
      worst,
      `同 raw 区间 [${from}, ${to}] 的累计角速度跨帧率差 ${(worst * 100).toFixed(1)}%（允许 5%）：` +
        rows.map((row) => `${row.fps}fps=${row.rate.toFixed(2)}°/s`).join(' '),
    ).toBeLessThanOrEqual(0.05);
  }, 300_000);

  it('限速上界是 effectiveTuning × dt，不是硬编码的 95', () => {
    const omega = CAMERA_TUNING.orientation.maxTurnRate;
    expect(OMEGA_DEG).toBeCloseTo((omega * 180) / Math.PI, 12);
    // 1.66 rad/s → 95.110993992…°/s，不是 95
    expect(OMEGA_DEG).toBeGreaterThan(95.11);
    expect(OMEGA_DEG).toBeLessThan(95.12);
    // 60 fps 下一帧最多 1.585°，与「95°/s」的差就是 0.11%，不是容差
    expect(OMEGA_DEG / 60).toBeCloseTo(1.5851832332, 9);
  });

  it('冻结的残差阈值 1e-6 rad 在四元数量测的分辨率之内', () => {
    // 见 camera-precision：1e-6 rad 处夹角公式的相对误差约 4e-5，
    // 也就是说这个阈值**可测**（不是噪声底），但已接近分辨率。
    const quaternion = new Quaternion();
    const identity = new Quaternion();
    quaternion.setFromAxisAngle({ x: 1, y: 0.3, z: -0.2 } as never, EPS_SNAP_RAD);
    const measured = identity.angleTo(quaternion);
    expect(Math.abs(measured - EPS_SNAP_RAD) / EPS_SNAP_RAD).toBeLessThan(1e-3);
    // 而实际残差比它大三个数量级（0.02° ≈ 3.5e-4 rad）：判红是行为，不是噪声。
    expect(EPS_SNAP_RAD * DEG_PER_RAD).toBeLessThan(1e-4);
    expect(EPS_FLOAT).toBeGreaterThan(1e-10);
  });
});
