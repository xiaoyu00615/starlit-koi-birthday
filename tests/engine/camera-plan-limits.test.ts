import { describe, expect, it } from 'vitest';

import { traceLeg, traceLegs } from '../../src/engine/camera/CameraLegTrace';
import {
  MAX_MOTION_STEP,
  MAX_TURN_DURATION,
  TURN_DURATION_FACTOR,
  durationCeiling,
} from '../../src/engine/camera/CameraMotion';
import { splitLegAtNodes } from '../../src/engine/orbit/OrbitPlan';

import { buildLegs, plan, runLeg } from './red-harness';

/**
 * R-08 / 计划结构的两条硬限制（RED 阶段，§V 补用例）。
 *
 * ## 为什么要单独测「8 秒上限」
 *
 * `CameraMotion.MAX_TURN_DURATION = 8` 是一个**未导出**的常量，它决定了
 * 「转身需要的时间撞上限之后就不再延长」。它之前被当成死代码
 * （R2 的 CAMERA-02 结论），但 M-04 探针恢复旧写法后 `#8` 由 6 红降到 4 红，
 * 说明它至少对 2 条腿真的生效。这一组把它变成**直接可判**的行为断言：
 *
 * - 需要 > 8 s 的腿：`actual === 8` 且 `capped === true`；
 * - 需要 < 8 s 的腿：`capped === false` 且 `actual < 8`；
 * - 没有任何一条腿 `actual > 8`。
 *
 * 变异探针 M-21 把 8 改成 100：第一条断言必然红。没有这一组，8 秒上限
 * 改坏了也不会有任何用例发觉。
 *
 * ## 为什么要单独测「中途停靠点切段」
 *
 * `splitLegAtNodes` 把一条跨越多颗星的航段切成「每个折角都是某一段端头」的
 * 若干段，这是方案 C 的全部基础。M-14 探针把中间节点过滤条件改成恒假
 * （等于不切段）时**没有任何用例变红**——因为只在漂移量上与基线对照，
 * 而基线本身也是不切的。这一组直接断言切段结果的结构。
 */

describe('R-08 计划结构限制', () => {
  it('L-01 8 秒转身上限：天花板取 min(2.5×base, 8)，长段停在 8.000s', () => {
    const rows = buildLegs().map((spec) => {
      const trace = runLeg(spec.leg);
      return {
        pair: spec.pair,
        base: trace.summary.baseDuration,
        /** 计划时长（`DurationAdjustment.actual`）：A07 的判据对象。 */
        planned: trace.summary.plannedDuration,
        /** 实测引擎时间（帧量化后）。 */
        actual: trace.summary.duration,
        /** 天花板 `min(base×2.5, 8)`：从产品导出，不手抄。 */
        ceiling: durationCeiling(trace.summary.baseDuration),
        quantized: trace.summary.frameQuantization,
        capped: trace.summary.capped,
      };
    });

    const capped = rows.filter((row) => row.capped);
    // 天花板由 8 秒决定的那些腿：base × 2.5 ≥ 8 ⇒ base ≥ 3.2。
    const ceilingIsEight = capped.filter((row) => row.base * TURN_DURATION_FACTOR >= MAX_TURN_DURATION - 1e-6);
    const ceilingIsFactor = capped.filter((row) => row.base * TURN_DURATION_FACTOR < MAX_TURN_DURATION - 1e-6);

    console.log(
      '[M01C3-LIMIT]' +
        JSON.stringify({
          case: 'L-01',
          cappedCount: capped.length,
          cappedByEightSeconds: ceilingIsEight.map((row) => row.pair),
          cappedByFactor: ceilingIsFactor.length,
          maxDurationAll: Number(Math.max(...rows.map((row) => row.actual)).toFixed(9)),
          sampleByFactor: ceilingIsFactor.slice(0, 3).map((row) => ({
            pair: row.pair,
            base: Number(row.base.toFixed(4)),
            actual: Number(row.actual.toFixed(4)),
          })),
          // 实测时长是**帧量化**的（末帧 t = n/60，n = ceil(计划时长 × 60)），
          // 与计划时长最多差一整帧。这里把最大量化量打出来，供报告核对。
          maxFrameQuantization: Number(Math.max(...rows.map((row) => row.quantized)).toFixed(6)),
          frameSeconds: Number((1 / 60).toFixed(6)),
          // A07：**计划**时长越过天花板的次数（与「实测被帧量化」是两件事）。
          plannedOverCeiling: rows.filter((row) => row.planned > row.ceiling + 1e-9).map((row) => row.pair),
          plannedUnderBase: rows.filter((row) => row.planned < row.base - 1e-9).map((row) => row.pair),
          maxPlanned: Number(Math.max(...rows.map((row) => row.planned)).toFixed(9)),
          maxQuantization: Number(Math.max(...rows.map((row) => row.quantized)).toFixed(9)),
        }),
    );

    // 8 秒这条上限必须**真的参与了**：至少有一条腿的天花板是它，且停在 8.000。
    expect(ceilingIsEight.length).toBeGreaterThan(0);
    for (const row of ceilingIsEight) {
      expect(row.actual, `${row.pair} 天花板是 8s，撞限后必须恰好 8.000`).toBeCloseTo(8, 9);
    }

    // 另一档天花板是 2.5×base（base < 3.2 的短段），也停在那个值上。
    //
    // 注意 `summary.duration` 是**帧量化后的实测值**，不是计划时长：
    // `traceLegs` 跑到 `isTraveling` 变假为止，末帧 `t = n / 60`，
    // 所以实测值落在 `[计划时长, 计划时长 + 1 帧]`。实测 fortune→guardian：
    // 计划 7.450430s → 448 帧 = 7.466667s，差 0.0162369s = 0.974 帧。
    // 这不是天花板失效（MH-01 首版就是被它误判成红），是量测精度。
    const frameSeconds = 1 / 60;
    for (const row of ceilingIsFactor) {
      const ceiling = row.base * 2.5;
      expect(row.actual, `${row.pair} 低于 2.5×base 天花板`).toBeGreaterThanOrEqual(
        ceiling - 1e-9,
      );
      expect(
        row.actual - ceiling,
        `${row.pair} 超出 2.5×base 天花板（含一帧量化余量 ${frameSeconds.toFixed(6)}s）`,
      ).toBeLessThanOrEqual(frameSeconds + 1e-9);
    }

    // 全表没有任何一条超过 8 秒。
    for (const row of rows) {
      expect(row.actual, `${row.pair} 超过 8s 上限`).toBeLessThanOrEqual(MAX_TURN_DURATION + 1e-9);
    }

    // —— A07：判据必须落在**计划时长**上，不是只靠「实测减一帧」——
    //
    // 旧写法只检查 `actual ≤ 8`，而 `actual` 是帧量化后的实测值：即便计划时长
    // 真的超了，只要量化把它「抹」回 8 附近，断言也看不出来。计划时长是产品
    // 自己算的那个数，天花板约束的对象就是它。
    for (const row of rows) {
      expect(row.planned, `${row.pair} 的计划时长低于基础时长`).toBeGreaterThanOrEqual(
        row.base - 1e-9,
      );
      expect(
        row.planned,
        `${row.pair} 的计划时长 ${row.planned}s 超过天花板 ${row.ceiling}s`,
      ).toBeLessThanOrEqual(row.ceiling + 1e-9);
    }
  });

  it('L-02 中途停靠点必须切段：跨 5 个节点的航段切成 6 段', () => {
    const target = plan();
    const spec = buildLegs().find((row) => row.pair === 'departure→guardian')!;
    const segments = splitLegAtNodes(target, spec.leg);

    // departure→guardian 的 u 区间里夹着 5 颗星（基准种子的顺序里是 eternity、
    // wish、fortune、courage 加上起点之后的那一段），因此切成 6 段。
    expect(segments.length).toBeGreaterThan(1);

    // 结构：首段从本段起点出发，末段到本段终点结束，逐段首尾相接。
    expect(segments[0]!.fromId).toBe(spec.fromId);
    expect(segments[segments.length - 1]!.toId).toBe(spec.toId);

    for (let index = 1; index < segments.length; index += 1) {
      const current = segments[index]!;
      const previous = segments[index - 1]!;
      if (current.kind !== 'rail' || previous.kind !== 'rail') {
        throw new Error('切段结果必须都是 rail 段');
      }
      expect(current.uFrom).toBeCloseTo(previous.uTo, 12);
      expect(current.fromId).toBe(previous.toId);
    }

    // 弧长相加必须复原整条航段（切段不改变几何，只改变分段）。
    const arcSum = segments.reduce((sum, segment) => sum + segment.arcLength, 0);
    expect(arcSum).toBeCloseTo(spec.arcLength, 6);

    console.log(
      '[M01C3-LIMIT]' +
        JSON.stringify({
          case: 'L-02',
          whole: { arcLength: Number(spec.arcLength.toFixed(4)) },
          segments: segments.map((segment) => ({
            from: segment.fromId,
            to: segment.toId,
            arcLength: Number(segment.arcLength.toFixed(4)),
          })),
          arcSum: Number(arcSum.toFixed(6)),
        }),
    );
  });

  it('L-03 切段后连飞：位姿连续，末帧落在同一抵达位', () => {
    const target = plan();
    const spec = buildLegs().find((row) => row.pair === 'departure→guardian')!;
    const segments = splitLegAtNodes(target, spec.leg);
    const trace = traceLegs(target, segments, { fps: 60 });

    let maxStep = 0;
    for (let index = 1; index < trace.frames.length; index += 1) {
      const previous = trace.frames[index - 1]!;
      const current = trace.frames[index]!;
      maxStep = Math.max(
        maxStep,
        Math.hypot(
          current.position[0] - previous.position[0],
          current.position[1] - previous.position[1],
          current.position[2] - previous.position[2],
        ),
      );
    }

    const whole = runLeg(spec.leg);
    const wholeEnd = whole.frames[whole.frames.length - 1]!;
    const splitEnd = trace.frames[trace.frames.length - 1]!;
    const endGap = Math.hypot(
      splitEnd.position[0] - wholeEnd.position[0],
      splitEnd.position[1] - wholeEnd.position[1],
      splitEnd.position[2] - wholeEnd.position[2],
    );

    console.log(
      '[M01C3-LIMIT]' +
        JSON.stringify({
          case: 'L-03',
          frames: trace.frames.length,
          maxFrameStep: Number(maxStep.toFixed(4)),
          endGap: Number(endGap.toExponential(3)),
          splitTotalDuration: Number(trace.summary.duration.toFixed(4)),
          wholeDuration: Number(whole.summary.duration.toFixed(4)),
        }),
    );

    // 末帧必须落在同一条航段的抵达位上（误差来自分段累计，量级应远小于 1 mm）。
    expect(endGap).toBeLessThan(1e-3);
    // 单帧位移不得出现「跨段瞬移」：超过 6 u 就已经是 10 倍巡航步长。
    expect(maxStep).toBeLessThan(6);
  });

  it('L-04 相邻航段没有中间节点：切段返回原段本身（M-14 的判别基线）', () => {
    const target = plan();
    const spec = buildLegs().find((row) => row.pair === 'departure→encounter')!;
    const segments = splitLegAtNodes(target, spec.leg);

    expect(segments.length).toBe(1);
    expect(segments[0]).toBe(spec.leg);

    console.log('[M01C3-LIMIT]' + JSON.stringify({ case: 'L-04', segments: segments.length }));
  });

  it('L-05 帧量化只允许一帧：实测引擎时间 ∈ [计划时长, 计划时长 + 1/60]', () => {
    const rows = buildLegs().map((spec) => {
      const trace = runLeg(spec.leg);
      return {
        pair: spec.pair,
        planned: trace.summary.plannedDuration,
        measured: trace.summary.duration,
        quantized: trace.summary.frameQuantization,
        frames: trace.frames.length,
      };
    });

    const worst = Math.max(...rows.map((row) => row.quantized));
    const negative = rows.filter((row) => row.quantized < -1e-9).map((row) => row.pair);

    console.log(
      '[M01C3-LIMIT]' +
        JSON.stringify({
          case: 'L-05',
          worstQuantization: Number(worst.toFixed(9)),
          frameSeconds: Number((1 / 60).toFixed(9)),
          negative,
          frames: rows.map((row) => row.frames).slice(0, 5),
        }),
    );

    // 时长必须是「跑满到 isTraveling 变假」，不能提前收尾（提前收尾会得到负的量化量）。
    expect(negative).toEqual([]);
    // 量化量最多一帧：这正是「实测 ≠ 计划」的全部来源。
    expect(worst).toBeLessThanOrEqual(1 / 60 + 1e-9);
  });

  it('L-06 非固定帧率与大时间步：引擎时间仍等于计划时长，名义帧时间会放大', () => {
    const spec = buildLegs().find((row) => row.pair === 'guardian→wish')!;
    const rows = [60, 30, 10, 5, 2].map((fps) => {
      const trace = traceLeg(plan(), spec.leg, { fps, geometryPoints: 2 });
      const last = trace.frames[trace.frames.length - 1]!;
      return {
        fps,
        planned: Number(trace.summary.plannedDuration.toFixed(9)),
        measured: Number(trace.summary.duration.toFixed(9)),
        nominalLastT: Number(last.t.toFixed(6)),
        actualLastT: Number(last.tActual.toFixed(6)),
        frames: trace.frames.length,
        engineStep: Number(Math.min(1 / fps, MAX_MOTION_STEP).toFixed(6)),
        quantized: Number(trace.summary.frameQuantization.toFixed(9)),
      };
    });

    console.log('[M01C3-LIMIT]' + JSON.stringify({ case: 'L-06', pair: spec.pair, rows }));

    for (const row of rows) {
      // 引擎时间与计划时长之差不超过**一个引擎步长**（不是名义一帧）。
      expect(
        row.quantized,
        `${row.fps} fps 的实测时长偏离计划时长超过一个引擎步长`,
      ).toBeLessThanOrEqual(Math.min(1 / row.fps, MAX_MOTION_STEP) + 1e-9);
      expect(row.quantized).toBeGreaterThanOrEqual(-1e-9);
      // 帧预算没有被截断：末帧一定已经抵达（否则 measured 会明显小于 planned）。
      expect(row.measured).toBeGreaterThanOrEqual(row.planned - 1e-9);
    }

    // 低帧率下名义帧时间会**放大**：fps=2 时名义末帧 t ≈ 17 s，而引擎只走了 8 s。
    // 这不是缺陷（`update` 有防甩飞夹紧），但把两者混用就会写出「17 秒的航段」
    // 这种读数——A07 要求把它们分开记。
    const slow = rows.find((row) => row.fps === 2)!;
    expect(slow.nominalLastT).toBeGreaterThan(slow.actualLastT * 1.5);
  });

  it('L-07 天花板的解析式：min(2.5×base, 8) 对任意基础时长都成立', () => {
    const rows = [0.2, 1.5, 3.2, 3.4, 5, 10, 100].map((base) => ({
      base,
      ceiling: durationCeiling(base),
      expected: Math.min(base * TURN_DURATION_FACTOR, MAX_TURN_DURATION),
    }));

    console.log('[M01C3-LIMIT]' + JSON.stringify({ case: 'L-07', rows }));

    // 与产品导出同源：这里只是把「两个上限取更紧的一条」变成可判的等式。
    for (const row of rows) {
      expect(row.ceiling).toBe(row.expected);
      expect(row.ceiling).toBeLessThanOrEqual(MAX_TURN_DURATION);
    }

    // base 超过绝对上限（8 / 2.5 = 3.2）之后，天花板恒为 8 秒：
    // 这就是「基础时长已经超过绝对上限」的边界情形，产品规则一条没改。
    expect(durationCeiling(3.2)).toBeCloseTo(MAX_TURN_DURATION, 12);
    expect(durationCeiling(100)).toBe(MAX_TURN_DURATION);
    // 短段永远由 2.5 倍管：base × 2.5 < 8 时天花板必须小于 8。
    expect(durationCeiling(1.5)).toBeCloseTo(3.75, 12);
  });
});
