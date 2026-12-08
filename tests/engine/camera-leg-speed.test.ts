import { describe, expect, it } from 'vitest';

import { traceLeg, traceLegs } from '../../src/engine/camera/CameraLegTrace';
import { splitLegAtNodes } from '../../src/engine/orbit/OrbitPlan';

import { buildLegs, plan } from './red-harness';

/**
 * B00-2：**跨段速度量测**。
 *
 * ## 被修的那个 bug
 *
 * `railPeakSpeed` 原来是 `|Δeased| × Σ所有段弧长 / dt` 的最大值。多段连飞时
 * 每一段各有自己的 `eased`（每段从 0 到 1），所以**段切换那一帧**会算出
 * `|1 − 0| × Σarc / dt`——一个与真实速度毫无关系的数（实测能到几百 u/s）。
 *
 * 修法两条，都必须被这里钉住：
 * 1. 速度按**本段**的弧长算，跨段帧不参与；
 * 2. 段切换单独记（`legBoundaries` / `maxLegBoundaryStep`），连续性与速度分开判。
 *
 * ## 为什么还要 `railPeakSpeedPhysical`
 *
 * `eased × 弧长` 是「按弧长参数折算的速度」，它假设 `u` 与弧长严格线性。
 * `‖ΔR‖ / dt` 是轨道点**实际**走多快。两者在等弧长参数化下应当一致；
 * 不一致就说明弧长参数化本身有误差（`arcLengthDivisions` 不够、或曲线折角处
 * 弦长与弧长差得多）。判据要求它们相互印证，而不是各说各话。
 */
const specs = buildLegs();
const specOf = (pair: string) => {
  const found = specs.find((row) => row.pair === pair);
  if (!found) throw new Error(`缺少航段 ${pair}`);
  return found;
};

/** 旧公式（本次要修掉的那个）：拿「所有段弧长之和」当本段弧长。 */
function legacyRailPeak(trace: ReturnType<typeof traceLeg>): number {
  const totalArc = trace.summary.railPathLength / Math.max(1e-9, 1); // 仅用于打印对照
  void totalArc;
  let peak = 0;
  const frames = trace.frames;
  for (let index = 1; index < frames.length; index += 1) {
    const previous = frames[index - 1]!;
    const current = frames[index]!;
    const seconds = Math.max(1e-9, current.tActual - previous.tActual);
    const easedStep = Math.abs(current.eased - previous.eased);
    // 旧实现乘的是 `meta.arcLength` = 所有段弧长之和。
    peak = Math.max(peak, (easedStep * sumArc) / seconds);
  }
  return peak;
}

let sumArc = 0;

describe('B00-2 跨段速度量测', () => {
  it('S-01 单段：本段弧长与总弧长相等 ⇒ 修前修后逐位相同（回归）', () => {
    const spec = specOf('guardian→wish');
    sumArc = spec.arcLength;
    const trace = traceLeg(plan(), spec.leg, { fps: 60, geometryPoints: 2 });

    // 单段时 `legArcLengths` 只有一个元素，且等于 `arcLength`。
    expect(trace.legRuns).toHaveLength(1);
    expect(trace.legRuns[0]!.arcLength).toBeCloseTo(spec.arcLength, 9);
    expect(trace.summary.legBoundaries).toBe(0);

    const legacy = legacyRailPeak(trace);
    const relative = Math.abs(trace.summary.railPeakSpeed - legacy) / Math.max(1e-9, legacy);

    console.log(
      '[M01C3B-SPEED]' +
        JSON.stringify({
          case: 'S-01',
          pair: spec.pair,
          arc: Number(spec.arcLength.toFixed(3)),
          railPeakSpeed: Number(trace.summary.railPeakSpeed.toFixed(3)),
          legacy,
          relative: Number(relative.toExponential(2)),
          physical: Number(trace.summary.railPeakSpeedPhysical.toFixed(3)),
        }),
    );

    // 单段：新旧口径必须一致（改革的落点是多段，不是把单段也改了）。
    expect(relative).toBeLessThan(1e-9);
    // 两条独立的量必须互相印证：eased×弧长 与 ‖ΔR‖/dt 是同一个物理量。
    expect(
      Math.abs(trace.summary.railPeakSpeed - trace.summary.railPeakSpeedPhysical) /
        Math.max(1e-9, trace.summary.railPeakSpeedPhysical),
    ).toBeLessThan(0.02);
  });

  it('S-02 两段（长度不同）：速度必须按段算，不许出现 Σarc/dt 的假峰', () => {
    // 必须**首尾相接**：`encounter` 是共同端点，否则两段之间本来就不连续，
    // 量到的「跨段速度」会变成一次真实的空间跨越（那不是 bug，是接错段）。
    const first = specOf('departure→encounter'); // 短段
    const second = specOf('encounter→wish'); // 长段
    sumArc = first.arcLength + second.arcLength;

    const chain = traceLegs(plan(), [first.leg, second.leg], { fps: 60, geometryPoints: 2 });
    expect(chain.summary.legs).toBe(2);
    expect(chain.summary.legBoundaries).toBe(1);

    // 各自单飞时的速度峰（按本段弧长算，没有跨段问题）。
    const soloFirst = traceLeg(plan(), first.leg, { fps: 60, geometryPoints: 2 });
    const soloSecond = traceLeg(plan(), second.leg, { fps: 60, geometryPoints: 2 });
    const soloMax = Math.max(soloFirst.summary.railPeakSpeed, soloSecond.summary.railPeakSpeed);

    // 旧口径在同一份轨迹上会给出什么：段切换那一帧 `|Δeased| = 1`。
    const legacyPeak = legacyRailPeak(chain);
    const guardSolo = traceLeg(plan(), specOf('departure→encounter').leg, { fps: 60, geometryPoints: 2 });

    console.log(
      '[M01C3B-SPEED]' +
        JSON.stringify({
          case: 'S-02',
          arcs: [Number(first.arcLength.toFixed(3)), Number(second.arcLength.toFixed(3))],
          sumArc: Number(sumArc.toFixed(3)),
          soloMax: Number(soloMax.toFixed(3)),
          chainRailPeak: Number(chain.summary.railPeakSpeed.toFixed(3)),
          chainPhysical: Number(chain.summary.railPeakSpeedPhysical.toFixed(3)),
          legacyPeak: Number(legacyPeak.toFixed(1)),
          legacyOverSolo: Number((legacyPeak / Math.max(1e-9, soloMax)).toFixed(1)),
          boundaryStep: Number(chain.summary.maxLegBoundaryStep.toFixed(4)),
          guardSoloFrames: guardSolo.frames.length,
        }),
    );

    // 契约 ①：链上的速度峰不得超过「各段单飞时的最大值」（不含跨段假峰）。
    expect(chain.summary.railPeakSpeed).toBeLessThanOrEqual(soloMax * 1.000001);
    // 契约 ②：物理速度与折算速度一致（同一件事的两种量法）。
    expect(
      chain.summary.railPeakSpeedPhysical,
    ).toBeLessThanOrEqual(soloMax * 1.05);
    // 契约 ③：旧口径在同一份轨迹上确实会爆（这就是被修掉的那个数）。
    expect(legacyPeak).toBeGreaterThan(soloMax * 5);
    // 契约 ④：段切换那一帧的位置是连续的（不是跳变）。
    expect(chain.summary.maxLegBoundaryStep).toBeLessThan(chain.summary.maxStep * 1.5 + 1e-9);
  });

  it('S-03 正反向成对：反向段的方向不影响速度量（只影响位置序列）', () => {
    const forward = specOf('departure→encounter');
    const backward = specOf('encounter→departure');
    sumArc = forward.arcLength + backward.arcLength;

    const chain = traceLegs(plan(), [forward.leg, backward.leg], { fps: 60, geometryPoints: 2 });
    const solo = Math.max(
      traceLeg(plan(), forward.leg, { fps: 60, geometryPoints: 2 }).summary.railPeakSpeed,
      traceLeg(plan(), backward.leg, { fps: 60, geometryPoints: 2 }).summary.railPeakSpeed,
    );

    console.log(
      '[M01C3B-SPEED]' +
        JSON.stringify({
          case: 'S-03',
          forwardArc: Number(forward.arcLength.toFixed(3)),
          backwardArc: Number(backward.arcLength.toFixed(3)),
          chainRailPeak: Number(chain.summary.railPeakSpeed.toFixed(3)),
          soloMax: Number(solo.toFixed(3)),
          boundaries: chain.summary.legBoundaries,
        }),
    );

    expect(forward.backward).toBe(false);
    expect(backward.backward).toBe(true);
    expect(chain.summary.legBoundaries).toBe(1);
    expect(chain.summary.railPeakSpeed).toBeLessThanOrEqual(solo * 1.000001);
  });

  it('S-04 六段连续穿越：每段各自计时，段切换位置连续', () => {
    const crossing = specOf('departure→guardian');
    const segments = splitLegAtNodes(plan(), crossing.leg);
    sumArc = segments.reduce((sum, item) => sum + item.arcLength, 0);

    const chain = traceLegs(plan(), segments, { fps: 60, geometryPoints: 2 });
    const soloMax = Math.max(
      ...segments.map((segment) => traceLeg(plan(), segment, { fps: 60, geometryPoints: 2 }).summary.railPeakSpeed),
    );

    const perLeg = chain.legRuns.map((run) => ({
      index: run.legIndex,
      from: run.fromId,
      to: run.toId,
      arc: Number(run.arcLength.toFixed(3)),
      planned: Number(run.plannedDuration.toFixed(3)),
      frames: run.frames,
      deviationFull: Number(run.deviationFull.toFixed(4)),
    }));

    console.log(
      '[M01C3B-SPEED]' +
        JSON.stringify({
          case: 'S-04',
          segments: segments.length,
          boundaries: chain.summary.legBoundaries,
          sumArc: Number(sumArc.toFixed(3)),
          chainRailPeak: Number(chain.summary.railPeakSpeed.toFixed(3)),
          soloMax: Number(soloMax.toFixed(3)),
          legacyPeak: Number(legacyRailPeak(chain).toFixed(1)),
          boundaryStep: Number(chain.summary.maxLegBoundaryStep.toFixed(5)),
          maxStep: Number(chain.summary.maxStep.toFixed(5)),
          perLeg,
        }),
    );

    expect(segments.length).toBe(6);
    expect(chain.summary.legBoundaries).toBe(5);
    // 每段都有自己的弧长与计划时长（不是「一段的账摊给六段」）。
    expect(chain.legRuns).toHaveLength(6);
    for (const run of chain.legRuns) {
      expect(run.plannedDuration).toBeGreaterThan(0);
      expect(run.arcLength).toBeGreaterThan(0);
    }
    expect(chain.summary.railPeakSpeed).toBeLessThanOrEqual(soloMax * 1.000001);
    // 段切换帧不得比段内最大单帧位移还大（位置连续，不是跳变）。
    expect(chain.summary.maxLegBoundaryStep).toBeLessThanOrEqual(chain.summary.maxStep + 1e-9);
  });
});
