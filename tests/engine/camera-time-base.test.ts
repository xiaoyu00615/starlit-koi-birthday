import { describe, expect, it } from 'vitest';

import { Vector3 } from 'three';

import type { CameraTuning } from '../../src/engine/camera/CameraConfig';
import { CAMERA_TUNING } from '../../src/engine/camera/CameraConfig';
import type { LegTrace, LegTraceFrame } from '../../src/engine/camera/CameraLegTrace';
import { traceLeg, traceLegs } from '../../src/engine/camera/CameraLegTrace';
import {
  createPathState,
  evaluatePathInto,
} from '../../src/engine/camera/CameraPathEvaluation';
import {
  buildSpeedProfile,
  positionProgress,
  type SpeedProfile,
} from '../../src/engine/camera/CameraSpeedProfile';
import { resolveLookAhead } from '../../src/engine/camera/CameraLookAhead';
import { angleBetweenDirections } from '../../src/engine/camera/CameraTelemetry';
import { DEVIATION_JOIN_WINDOW } from '../../src/engine/camera/CameraMotion';
import { clamp } from '../../src/engine/math/easing';
import type { OrbitLeg } from '../../src/engine/orbit/OrbitPlan';
import { createOrbitLegFromU, splitLegAtNodes } from '../../src/engine/orbit/OrbitPlan';
import { OrbitSampler } from '../../src/engine/orbit/OrbitSampler';

import { buildLegs, plan } from './red-harness';

/**
 * R-09 / `requiredRateAt` 的**时间基准**（CAMERA-03-A / A04，遗留 F10 + M-09）。
 *
 * ## 被修掉的两个错位
 *
 * 旧实现 `requiredRateAt(…, duration, t, …)` 里：
 *
 * 1. `t` 是**多段全局累计秒数**。第 2 段起 `raw = t / duration > 1`，被
 *    `clamp` 到 1 ⇒ 整段需求角速度读成「末帧的那个值」，是一条水平线。
 * 2. `duration` 传的是 `leg.duration`（**几何基础时长**），不是
 *    `DurationAdjustment.actual`（延长之后的实际时长）。单段时后者通常更大，
 *    于是 `raw` 又被系统性放大，量到的不是这一帧在曲线上的位置。
 *
 * 两处都只影响量测，不影响产品行为——但量测错了，「控制器跟不跟得上」就没有分母。
 *
 * ## 判据怎么定（不靠「raw 被夹紧」这种同义反复）
 *
 * 这里用**契约层重算**：按本文与 `M01-CAMERA-03-A §A04` 写死的时间基准
 * （本段 `raw` + 本段**实际**时长 + 本段自己的时间映射 + 中心差分），
 * 用公开的纯函数重算一遍，再与 `frame.requiredRateDeg` 逐帧对账。
 *
 * 它与实现**不是同一份代码**：重算用的是 `evaluatePathInto` 与
 * `resolveLookAhead` 这两个公开原语，而不是实现里的 `requiredRateAt`。
 * 因此「把时长换成 base」「把 raw 换成全局时间」「换掉时间映射」都会被抓到。
 */

const DEMAND_STEP = 1 / 240;
const RELATIVE_TOLERANCE = 1e-6;

const pathState = createPathState();
const probeState = createPathState();

/** 契约层重算：某个 `raw` 处理想轨迹的视线方向。 */
function idealDirection(
  sampler: OrbitSampler,
  leg: OrbitLeg,
  tuning: CameraTuning,
  duration: number,
  raw: number,
  profile: SpeedProfile | null,
  deviation: Vector3 | null,
): Vector3 | null {
  const position = evaluatePathInto(
    pathState,
    sampler,
    leg,
    positionProgress(profile, raw),
    deviation,
    DEVIATION_JOIN_WINDOW,
  ).position.clone();

  const probeRaw = clamp(raw + 1e-3, 0, 1);
  const probe = evaluatePathInto(
    probeState,
    sampler,
    leg,
    positionProgress(profile, probeRaw),
    deviation,
    DEVIATION_JOIN_WINDOW,
  );
  const seconds = Math.max(1e-6, (probeRaw - raw) * duration);
  const speed = position.distanceTo(probe.position) / seconds;
  const u = evaluatePathInto(pathState, sampler, leg, positionProgress(profile, raw), deviation, DEVIATION_JOIN_WINDOW).u;
  const look = resolveLookAhead(sampler, leg, position, u, speed, tuning);
  const direction = new Vector3().subVectors(look.target, position);

  return direction.lengthSq() < 1e-12 ? null : direction.normalize();
}

/** 契约层重算：`raw` 处的需求角速度（度 / 秒）。 */
function referenceDemand(
  sampler: OrbitSampler,
  leg: OrbitLeg,
  duration: number,
  raw: number,
  profile: SpeedProfile | null,
  deviation: Vector3 | null,
  tuning: CameraTuning = CAMERA_TUNING,
): number {
  const safe = Math.max(1e-6, duration);
  const half = (DEMAND_STEP * 0.5) / safe;
  const low = clamp(raw - half, 0, 1);
  const high = clamp(raw + half, 0, 1);
  const seconds = (high - low) * safe;

  if (!(seconds > 1e-9)) {
    return 0;
  }

  const before = idealDirection(sampler, leg, tuning, safe, low, profile, deviation);
  const after = idealDirection(sampler, leg, tuning, safe, high, profile, deviation);

  if (before === null || after === null) {
    return 0;
  }

  return (angleBetweenDirections(before, after) * 180) / Math.PI / seconds;
}

/** 把一段的逐帧需求与参考值对账，返回最大相对偏差。 */
function worstDemandGap(
  trace: LegTrace,
  legs: readonly OrbitLeg[],
  sampler: OrbitSampler,
  profile: SpeedProfile | null,
  plannedDurations: readonly number[],
): { worst: number; frames: number; worstDetail: Record<string, unknown> | null } {
  const deviationOf = (legIndex: number): Vector3 | null => {
    const run = trace.legRuns[legIndex];
    if (!run || run.deviationFull <= 0) return null;
    return new Vector3(run.deviation[0], run.deviation[1], run.deviation[2]);
  };
  let worst = 0;
  let frames = 0;
  let worstDetail: Record<string, unknown> | null = null;

  for (const frame of trace.frames) {
    const leg = legs[frame.legIndex];
    const duration = plannedDurations[frame.legIndex] ?? 0;
    if (!leg || !(duration > 0)) continue;
    // B00-1：需求角速度按**规划路径**量（含本段的起点偏离补偿），
    // 所以契约层重算也必须带上同一份偏离，否则比的是两条不同的路。
    const expected = referenceDemand(sampler, leg, duration, frame.raw, profile, deviationOf(frame.legIndex));
    // 两端退化帧（视线落点与镜头重合）上「视线方向」没有定义，重算会给 0，
    // 实现给一个 1e-3 量级的残渣。判据不比这种点，但要求**两边都小**才放过。
    if (Math.abs(expected) < 0.01 && Math.abs(frame.requiredRateDeg) < 0.01) {
      frames += 1;
      continue;
    }

    const scale = Math.max(Math.abs(expected), Math.abs(frame.requiredRateDeg));
    const gap = Math.abs(frame.requiredRateDeg - expected) / scale;
    if (gap > worst) {
      worst = gap;
      worstDetail = {
        index: frame.index,
        legIndex: frame.legIndex,
        raw: Number(frame.raw.toFixed(6)),
        actual: Number(frame.requiredRateDeg.toFixed(4)),
        expected: Number(expected.toFixed(4)),
        duration: Number(duration.toFixed(6)),
      };
    }
    frames += 1;
  }

  return { worst, frames, worstDetail };
}

/** 一段的逐帧 raw 是否严格覆盖 0→1（而不是被夹成常数）。 */
function rawSpread(frames: readonly LegTraceFrame[]): { min: number; max: number; spread: number } {
  const values = frames.map((frame) => frame.raw);
  const min = Math.min(...values);
  const max = Math.max(...values);
  return { min, max, spread: max - min };
}

const legs = buildLegs();
const single = legs.find((spec) => spec.pair === 'guardian→wish')!;
const chainSpec = legs.find((spec) => spec.pair === 'departure→guardian')!;

describe('R-09 需求角速度的时间基准（A04）', () => {
  it('T-01 单段：每帧 localT = raw × 实际计划时长，且需求与契约重算逐帧一致', () => {
    const sampler = new OrbitSampler(plan(), CAMERA_TUNING);
    const trace = traceLeg(plan(), single.leg, { fps: 60, geometryPoints: 2 });
    const planned = trace.summary.plannedDuration;

    // 计划时长必须来自 `DurationAdjustment.actual`，不是几何基础时长。
    expect(planned).toBeGreaterThan(trace.summary.baseDuration - 1e-9);

    let worstLocal = 0;
    for (const frame of trace.frames) {
      worstLocal = Math.max(worstLocal, Math.abs(frame.localT / planned - frame.raw));
    }

    const { worst, frames } = worstDemandGap(trace, [single.leg], sampler, null, [planned]);

    console.log(
      '[M01C3A-TIMEBASE]' +
        JSON.stringify({
          case: 'T-01',
          pair: single.pair,
          baseDuration: Number(trace.summary.baseDuration.toFixed(4)),
          plannedDuration: Number(planned.toFixed(4)),
          frames,
          worstLocalGap: Number(worstLocal.toExponential(3)),
          worstDemandGap: Number(worst.toExponential(3)),
        }),
    );

    expect(worstLocal).toBeLessThan(1e-9);
    expect(worst).toBeLessThan(RELATIVE_TOLERANCE);
  });

  it('T-02 多段连飞：每段的 raw 都从 0 走到 1，需求与契约重算一致', () => {
    const target = plan();
    const segments = splitLegAtNodes(target, chainSpec.leg);
    expect(segments.length).toBeGreaterThan(1);

    const sampler = new OrbitSampler(target, CAMERA_TUNING);
    const trace = traceLegs(target, segments, { fps: 60 });

    // 每段自己的计划时长**从账本取**，不从「多段合计」或 `localT/raw` 反推：
    // 反推会得到实测（帧量化后）的时长，与计划时长差最多一帧，而需求角速度在
    // 短段末端对时长极敏感（实测 4% 的时长差能把 0.35°/s 的读数改变一个量级）。
    const plannedByLeg = trace.legRuns.map((run) => run.plannedDuration);

    const { worst, frames, worstDetail: detail } = worstDemandGap(
      trace,
      segments,
      sampler,
      null,
      plannedByLeg,
    );

    const rows = segments.map((segment, index) => {
      const own = trace.frames.filter((frame) => frame.legIndex === index);
      const spread = rawSpread(own);
      return {
        from: segment.fromId,
        to: segment.toId,
        frames: own.length,
        rawMin: Number(spread.min.toFixed(6)),
        rawMax: Number(spread.max.toFixed(6)),
        planned: Number(plannedByLeg[index]!.toFixed(4)),
        // 该段需求的最大值与最小值：若时间基准错位（raw 被夹到 1），两者会几乎相等。
        demandSpread: Number(
          (Math.max(...own.map((frame) => frame.requiredRateDeg)) -
            Math.min(...own.map((frame) => frame.requiredRateDeg))).toFixed(3),
        ),
      };
    });

    console.log(
      '[M01C3A-TIMEBASE]' +
        JSON.stringify({
          case: 'T-02',
          pair: chainSpec.pair,
          segments: segments.length,
          frames,
          worstDemandGap: Number(worst.toExponential(3)),
          worstDetail: detail,
          rows,
        }),
    );

    // 首段从 0 起、末段到 1 止；中间的段也必须是完整的一段（0→1）。
    for (const row of rows) {
      expect(row.rawMin, `${row.from}→${row.to} 的 raw 没有从 0 开始`).toBeLessThan(0.02);
      expect(row.rawMax, `${row.from}→${row.to} 的 raw 没有走到 1`).toBeGreaterThan(0.98);
    }

    expect(worst).toBeLessThan(RELATIVE_TOLERANCE);

    // 除只有 1–2 帧的极短段外，需求不许是水平线（那是 raw 被夹死的形态）。
    for (const row of rows) {
      if (row.frames > 5) {
        expect(row.demandSpread, `${row.from}→${row.to} 的需求角速度几乎是常数`).toBeGreaterThan(1);
      }
    }
  });

  it('T-03 时间基准是**局部**的：每段的 localT 都从 0 起，不背前面几段的账', () => {
    const target = plan();
    const segments = splitLegAtNodes(target, chainSpec.leg);
    const trace = traceLegs(target, segments, { fps: 60 });

    // 这一条判的正是 F10 的根因：旧实现把**多段累计秒数**当成本段局部时间。
    // 用「累计 vs 局部」的对照来钉它：`t`（名义全局帧时间）必须一路递增，
    // 而 `localT` 每段都要回到 0。
    const rows = segments.map((segment, index) => {
      const own = trace.frames.filter((frame) => frame.legIndex === index);
      const first = own[0]!;
      const last = own[own.length - 1]!;
      const planned = trace.legRuns[index]!.plannedDuration;
      return {
        from: segment.fromId,
        to: segment.toId,
        globalFirst: Number(first.t.toFixed(4)),
        localFirst: Number(first.localT.toFixed(6)),
        // 打印用 6 位小数，判据用未舍入的值。
        localFirstExact: first.localT,
        localLast: Number(last.localT.toFixed(4)),
        planned: Number(planned.toFixed(4)),
        frames: own.length,
      };
    });

    console.log(
      '[M01C3A-TIMEBASE]' +
        JSON.stringify({
          case: 'T-03',
          pair: chainSpec.pair,
          segments: segments.length,
          rows,
          globalSpan: Number(
            (trace.frames[trace.frames.length - 1]!.t - trace.frames[0]!.t).toFixed(4),
          ),
        }),
    );

    // 全局名义时间必须一路累加：末帧的 t 远大于任何单段的计划时长。
    const globalSpan = trace.frames[trace.frames.length - 1]!.t;
    expect(globalSpan).toBeGreaterThan(segments.length * 1.5);

    for (const [index, row] of rows.entries()) {
      // 第 1 段有一帧「起飞前」（localT = 0）；之后的段没有——交接点那一帧
      // 已经算在上一段的末尾（重复推一帧会造出重复帧）。
      // 所以第 2 段起的第一帧 localT **正好是一帧**。判据要看的是它
      // **不累计前面的段**：累计的话这里会是前几段之和（≥ 2 s）。
      const expectedFirst = index === 0 ? 0 : 1 / 60;
      expect(
        Math.abs(row.localFirstExact - expectedFirst),
        `第 ${index + 1} 段的 localT 起点 ${row.localFirstExact}s，应为 ${expectedFirst}s`,
      ).toBeLessThan(1e-9);
      // 每段的 localT 都不许超过「本段计划时长 + 一帧」——超了就是背了别人的账。
      expect(
        row.localLast,
        `第 ${index + 1} 段的 localT ${row.localLast}s 超过本段计划时长 ${row.planned}s`,
      ).toBeLessThanOrEqual(row.planned + 1 / 60 + 1e-9);
      // 而全局时间在每一段开头都已经是「前面所有段的累计」。
      if (index > 0) {
        expect(row.globalFirst).toBeGreaterThan(0.5);
      }
    }
  });

  it('T-04 速度映射启用：需求按**本段自己的** profile 重算，且与不启用时不同', () => {
    const target = plan();
    const shaping = 1;
    const sampler = new OrbitSampler(target, CAMERA_TUNING);
    const shaped = traceLeg(target, single.leg, { fps: 60, geometryPoints: 2, speedShaping: shaping });
    const flat = traceLeg(target, single.leg, { fps: 60, geometryPoints: 2, speedShaping: 0 });

    // 曲率自适应在急弯段一定生效：映射不是恒等。
    const profile = shaped.frames.map((frame) => frame.eased);
    const identity = flat.frames.map((frame) => frame.eased);
    expect(profile.length).toBe(identity.length);
    const mappingDiff = profile.reduce(
      (worst, value, index) => Math.max(worst, Math.abs(value - identity[index]!)),
      0,
    );

    // 用本段的 profile 重算：判据要求「用当前航段实际速度映射」。
    const shapedProfile = buildSpeedProfile(sampler, single.leg, shaping, CAMERA_TUNING);
    expect(shapedProfile, 'speedShaping=1 时必须真的构造出时间映射').not.toBeNull();

    const { worst } = worstDemandGap(shaped, [single.leg], sampler, shapedProfile, [shaped.summary.plannedDuration]);
    const wrongProfile = worstDemandGap(shaped, [single.leg], sampler, null, [shaped.summary.plannedDuration]);

    console.log(
      '[M01C3A-TIMEBASE]' +
        JSON.stringify({
          case: 'T-04',
          pair: single.pair,
          mappingDiff: Number(mappingDiff.toFixed(6)),
          meanWeight: Number(shapedProfile!.meanWeight.toFixed(4)),
          worstWithProfile: Number(worst.toExponential(3)),
          worstWithNullProfile: Number(wrongProfile.worst.toExponential(3)),
        }),
    );

    // 映射确实被用上了（不是恒等）。
    expect(mappingDiff).toBeGreaterThan(1e-3);
    // 用**对的** mapping 重算必须一致；用错的（null）必须对不上 ⇒ 判据有判别力。
    expect(worst).toBeLessThan(RELATIVE_TOLERANCE);
    expect(wrongProfile.worst).toBeGreaterThan(1e-3);
  });

  it('T-05 中途改道（从任意 u 起飞）：时间基准同样只认本段', () => {
    const target = plan();
    const sampler = new OrbitSampler(target, CAMERA_TUNING);
    const abrupt = createOrbitLegFromU(target, 0.42, 'wish', CAMERA_TUNING)!;
    const trace = traceLeg(target, abrupt, { fps: 60, geometryPoints: 2 });
    const { worst } = worstDemandGap(
      trace,
      [abrupt],
      sampler,
      null,
      [trace.summary.plannedDuration],
    );

    console.log(
      '[M01C3A-TIMEBASE]' +
        JSON.stringify({
          case: 'T-05',
          from: abrupt.fromId,
          to: abrupt.toId,
          plannedDuration: Number(trace.summary.plannedDuration.toFixed(4)),
          frames: trace.frames.length,
          worstGap: Number(worst.toExponential(3)),
        }),
    );

    expect(trace.summary.plannedDuration).toBeGreaterThan(0);
    expect(worst).toBeLessThan(RELATIVE_TOLERANCE);
  });
});
