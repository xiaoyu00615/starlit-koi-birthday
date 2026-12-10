import { Vector3 } from 'three';
import { describe, expect, it } from 'vitest';

import { CAMERA_TUNING } from '../../src/engine/camera/CameraConfig';
import { resolveLookAhead } from '../../src/engine/camera/CameraLookAhead';
import { evaluateLeg } from './leg-checks';
import { buildLegs, plan, runLeg, sampler as samplerOf } from './red-harness';

/**
 * R1-06：`#14`（体内加速度收敛）失败的**来源分离**（M01-CAMERA-03-C-R1）。
 *
 * ## 判据本来量的是什么
 *
 * `#14` 取 `maxAccelBody = max |v_{n} − v_{n−1}| / Δt`，在 30 / 60 / 120 / 240
 * 四档帧率各算一次，要求相邻档相对差 ≤ 10%。它是**最大值统计量**，不是积分量。
 *
 * ## 为什么「需要降速」不是根因证明
 *
 * 均匀放慢时间（`t → λt`）时 `v → v/λ`、`Δt → λΔt`，所以 `a → a/λ²`：**绝对值**
 * 变，**相邻档的相对差逐位不变**。这里是可判定的：同一批腿在 8 s 与 40 s 下
 * `#14` 的值必须完全相等（本文件第一条断言）。既然时长无关，`#14` 就不可能
 * 靠降速/加时长修好——C 报告 §8.1「要压下去只能降速」的结论在这一步被推翻。
 *
 * ## 真实来源（实测）
 *
 * 用 30→960 六档看 `Δv` 本身的收敛性，41 条红腿分成两类：
 *
 * | 类型 | `Δv` 随 Δt 减半 | `a` | 含义 |
 * | --- | --- | --- | --- |
 * | **A 采样欠分辨** | 每次约减半（`11.9→7.8→4.8→2.5→1.29→0.65`） | **收敛**到有限值（`→623`） | 轨迹是光滑的，只是 30 fps 看不见那个峰 |
 * | **B 导数不连续** | **不衰减**（`6.8→6.2→6.8`、`17.1→18.3`、`11.4→14.2`） | **发散**（`a ∝ 1/Δt`，`→6567 / 17567 / 13656`） | `‖Ṗ‖` 在某一帧真的跳了 |
 *
 * 类型 B 的跳变帧定位在**固定轨道参数** `u ≈ 0.0956` 与 `u ≈ 0.4476`：三条互不
 * 相关的腿（`L03 departure→courage`、`L04 departure→eternity`、`L37 guardian→
 * departure`）都在这两个 `u` 上跳。跳变帧里 `eased` 与 `u` 都是**均匀推进**的
 * （`Δu = 3.6e-4` 恒定），而 `railStep` 在相邻帧间摆动 44%（`0.04814 → 0.04497
 * → 0.06494`）——所以跳变来自 `‖dR/du‖` 本身，即**可见星轨在 `u ≈ 0.0956 /
 * 0.4476` 处的分段接缝**，不是时间映射、不是速度剖面、不是数值差分格式。
 *
 * ## 这一轮不做什么
 *
 * 不修改 `#14` 的阈值、不滤波、不删帧、不扩公差（C05 明令禁止）。类型 B 要修
 * 必须动**可见星轨的构造**（`minRadius ≈ 0.29–0.40` 的折角半径），而任务书禁止
 * 未经授权改星辰/星轨/22° 弦角。因此这里只做归因并如实记录，交决策。
 */

const legs = buildLegs();
const basePlan = plan();
const ladder = [30, 60, 120, 240, 480, 960];

type LadderRow = { fps: number; a: number; dv: number; t: number };

function ladderOf(id: string): LadderRow[] {
  const spec = legs.find((item) => item.id === id)!;
  const rows: LadderRow[] = [];
  for (const fps of ladder) {
    const trace = runLeg(spec.leg, { fps });
    const frames = trace.frames;
    let best: LadderRow = { fps, a: 0, dv: 0, t: 0 };
    for (let index = 1; index < frames.length - 1; index += 1) {
      const previous = frames[index - 1]!;
      const current = frames[index]!;
      const seconds = Math.max(1e-9, current.tActual - previous.tActual);
      const dv = Math.abs(current.speed - previous.speed);
      const a = dv / seconds;
      if (a > best.a) {
        best = { fps, a, dv, t: current.tActual };
      }
    }
    rows.push(best);
  }
  return rows;
}

/** 收敛型：`Δv` 单调衰减，且最细两档的比值远小于 1。 */
function isConvergent(rows: readonly LadderRow[]): boolean {
  const last = rows[rows.length - 1]!;
  const prev = rows[rows.length - 2]!;
  return last.dv / Math.max(1e-12, prev.dv) < 0.7;
}

describe('R1-06 #14 来源分离', () => {
  it('#14 的值与时长无关（均匀放慢是尺度不变的，降速修不了它）', () => {
    const rows: Array<Record<string, number | string>> = [];
    for (const id of ['L09', 'L19', 'L20', 'L37', 'L42']) {
      const spec = legs.find((item) => item.id === id)!;
      const normal = runLeg(spec.leg);
      const slow = runLeg(spec.leg, { motionExperiment: { ceiling: 'extended' } });
      const read = (trace: typeof normal) =>
        (evaluateLeg(basePlan, spec, trace).find((check) => check.id === '#14')?.value as number) ?? NaN;
      const fast14 = read(normal);
      const slow14 = read(slow);
      rows.push({
        id,
        normalDuration: Number(normal.summary.duration.toFixed(3)),
        slowDuration: Number(slow.summary.duration.toFixed(3)),
        fast14: Number(fast14.toFixed(6)),
        slow14: Number(slow14.toFixed(6)),
      });
      // 时长至少放大到 2.5 倍（短段 `L42` 只到 2.67×，长段到 40 s），
      // `#14` 的相对差**逐位不变**。
      expect(slow.summary.duration).toBeGreaterThan(normal.summary.duration * 2);
      expect(slow14, `${id} 延长时长后 #14 必须不变`).toBe(fast14);
    }
    console.log('[R106-DURATION]' + JSON.stringify(rows));
  }, 900_000);

  it('类型 A：`L01` 的 Δv 随 Δt 减半、a 收敛到有限值', () => {
    const rows = ladderOf('L01');
    console.log(
      '[R106-A]' +
        JSON.stringify(
          rows.map((row) => ({ fps: row.fps, a: Number(row.a.toFixed(1)), dv: Number(row.dv.toFixed(4)) })),
        ),
    );
    expect(isConvergent(rows)).toBe(true);
    // `a` 在 240→960 之间只涨 3.8%（600.5 → 623.1），收敛到 ~623 u/s²。
    const a240 = rows.find((row) => row.fps === 240)!.a;
    const a960 = rows.find((row) => row.fps === 960)!.a;
    expect(a960 / a240).toBeLessThan(1.1);
    // 红色来自 30 fps 看不清这个峰（30→60 差 24% > 10%），不是来自发散。
    const a30 = rows.find((row) => row.fps === 30)!.a;
    expect(Math.abs(rows.find((row) => row.fps === 60)!.a - a30) / a30).toBeGreaterThan(0.1);
  }, 600_000);

  it('类型 B：`L03 / L04 / L37` 的 Δv 不衰减、a 按 1/Δt 发散', () => {
    const report: Array<Record<string, unknown>> = [];
    for (const id of ['L03', 'L04', 'L37']) {
      const rows = ladderOf(id);
      const detail = rows.map((row) => ({
        fps: row.fps,
        a: Number(row.a.toFixed(1)),
        dv: Number(row.dv.toFixed(4)),
      }));
      report.push({ id, detail, convergent: isConvergent(rows) });
      expect(isConvergent(rows), `${id} 应被判为发散`).toBe(false);
      // 最细两档 `a` 至少翻 2 倍（1/Δt 发散的签名）。
      const a240 = rows.find((row) => row.fps === 240)!.a;
      const a960 = rows.find((row) => row.fps === 960)!.a;
      expect(a960 / a240, `${id} 240→960 的 a 比值`).toBeGreaterThan(2);
    }
    console.log('[R106-B]' + JSON.stringify(report));
  }, 900_000);

  it('类型 B 的跳变帧：`eased`/`u` 均匀推进，`railStep` 在相邻帧摆动（几何接缝）', () => {
    const spec = legs.find((item) => item.id === 'L37')!;
    const trace = runLeg(spec.leg, { fps: 960 });
    const frames = trace.frames;
    let worst = 0;
    let at = 0;
    for (let index = 1; index < frames.length - 1; index += 1) {
      const dv = Math.abs(frames[index]!.speed - frames[index - 1]!.speed);
      if (dv > worst) {
        worst = dv;
        at = index;
      }
    }
    const around = frames.slice(at - 2, at + 3).map((frame) => ({
      raw: Number(frame.raw.toFixed(6)),
      eased: Number(frame.eased.toFixed(6)),
      u: frame.u === null ? null : Number(frame.u.toFixed(6)),
      railStep: Number(frame.railStep.toFixed(5)),
      offsetDelta: Number(frame.offsetDelta.toFixed(5)),
      deviationDelta: Number(frame.deviationDelta.toFixed(5)),
    }));
    console.log('[R106-JUMP]' + JSON.stringify({ id: 'L37', worstDv: Number(worst.toFixed(4)), around }));

    // 时间映射是均匀的：相邻两帧的 `eased` 增量相对差 < 1%
    // （末位在 0.000362/0.000363 之间抖动是双精度累加，不是时间映射的跳变）。
    const strides = around.slice(1).map((row, index) => row.eased - around[index]!.eased);
    const strideSpread = Math.max(...strides) / Math.min(...strides);
    expect(strideSpread).toBeLessThan(1.01);
    // 偏移项不承担跳变（`offsetDelta` 在 0.0255–0.0269 之间平滑）。
    const offsets = around.map((row) => row.offsetDelta);
    expect(Math.max(...offsets) / Math.min(...offsets)).toBeLessThan(1.1);
    // 偏离补偿为零：这条腿的起点就在计划位上，跳变不可能来自 `D`。
    expect(around.every((row) => row.deviationDelta === 0)).toBe(true);
    // 承担跳变的是 `railStep`：相邻帧摆动超过 40%。
    const railSteps = around.map((row) => row.railStep);
    expect(Math.max(...railSteps) / Math.min(...railSteps)).toBeGreaterThan(1.4);
  }, 300_000);

  it('前视弦角上限**真的生效**：能收到上限内就收进去，收不进去就如实报超出量', () => {
    const s = samplerOf(plan());
    const cap = CAMERA_TUNING.lookAhead.maxChord;
    const capDeg = (cap * 180) / Math.PI;

    /** 在 42 条腿 × 64 个采样点上量「实际弦角」与「溢出通道」。 */
    function scan(maxChord: number) {
      let worst = 0;
      let violations = 0;
      let overflowed = 0;
      let worstOverflow = 0;
      let reportedMismatch = 0;
      let counted = 0;
      for (const spec of buildLegs()) {
        const leg = spec.leg;
        if (leg.kind !== 'rail') continue;
        const low = Math.min(leg.uFrom, leg.uTo);
        const high = Math.max(leg.uFrom, leg.uTo);
        for (let index = 1; index < 64; index += 1) {
          const u = low + ((high - low) * index) / 64;
          const position = s.railPointAt(u, new Vector3());
          const look = resolveLookAhead(
            s,
            leg,
            position,
            u,
            CAMERA_TUNING.cruiseSpeed,
            { ...CAMERA_TUNING, lookAhead: { ...CAMERA_TUNING.lookAhead, maxChord } },
            undefined,
            null,
          );
          // `RESULT` 是复用单例：必须在**下一次调用之前**把需要的量读出来。
          const overflow = look.chordOverflowRad ?? 0;
          const chord = look.target.clone().sub(position);
          if (chord.length() < 0.05) continue;
          counted += 1;
          const angle = chord.normalize().angleTo(
            (() => {
              const tangent = s.tangentAt(u, new Vector3());
              if (leg.backward) tangent.negate();
              return tangent;
            })(),
          );
          worst = Math.max(worst, angle);
          worstOverflow = Math.max(worstOverflow, overflow);
          if (overflow > 0) overflowed += 1;
          else if (angle > maxChord + 1e-6) {
            violations += 1;
            // 溢出通道必须诚实：报 0 就不能真的超限。
            if (Math.abs(angle - overflow - maxChord) > 1e-6) reportedMismatch += 1;
          }
        }
      }
      return {
        counted,
        capDeg: Number(((maxChord * 180) / Math.PI).toFixed(3)),
        worstDeg: Number(((worst * 180) / Math.PI).toFixed(3)),
        violations,
        overflowed,
        worstOverflowDeg: Number(((worstOverflow * 180) / Math.PI).toFixed(3)),
        reportedMismatch,
      };
    }

    const on = scan(cap);
    const off = scan(Math.PI);
    console.log('[R106-CHORD]' + JSON.stringify({ on, off }));

    // 前提：这个夹具真的在限幅区里（不限幅时弦角能到 100° 以上）。
    expect(off.worstDeg).toBeGreaterThan(90);
    // 契约 1：报「没溢出」的采样点必须**真的**在上限内。
    expect(on.violations).toBe(0);
    // 契约 2：确实存在收不进去的点（0.6 世界单位的下限弦角已经超限），
    // 它们必须走溢出通道而不是被静默放过。
    expect(on.overflowed).toBeGreaterThan(0);
    // 契约 3：溢出的读数必须等于「上限 + 超出量」，不许只报个标志。
    expect(on.reportedMismatch).toBe(0);
    // 契约 4：限幅确实把弦角压下来了（不是「改了但没效果」）。
    expect(on.worstDeg).toBeLessThan(off.worstDeg);
    expect(on.worstDeg).toBeLessThan(capDeg + on.worstOverflowDeg + 1e-3);
  }, 300_000);
});
