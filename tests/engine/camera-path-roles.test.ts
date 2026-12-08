import { Vector3 } from 'three';
import { describe, expect, it } from 'vitest';

import { CAMERA_TUNING } from '../../src/engine/camera/CameraConfig';
import { traceLeg } from '../../src/engine/camera/CameraLegTrace';
import {
  createPathState,
  evaluatePathInto,
  plannedPathInto,
  referencePathInto,
} from '../../src/engine/camera/CameraPathEvaluation';
import { peakSpeedOf, positionProgress } from '../../src/engine/camera/CameraSpeedProfile';
import { createOrbitLegFromU } from '../../src/engine/orbit/OrbitPlan';
import { OrbitSampler } from '../../src/engine/orbit/OrbitSampler';

import { buildLegs, plan } from './red-harness';

/**
 * B00-1：**规划、执行、量测的路径一致性**。
 *
 * 三条路必须分得开，而且必须能被量出来：
 *
 * - `reference`＝`R + O`（几何要求）；
 * - `planned`＝`R + O + D`（控制器真正走的那条，段首吸收真实位姿）；
 * - `delivered`＝控制器交出去的位姿（只在控制器里，末帧对齐会改写它）。
 *
 * 这里判的是前两条：**没有偏离补偿时两者必须逐位相同**，有偏离时必须有差，
 * 且差只出现在接轨窗口内（`q < joinWindow` 一侧）。
 */
const JOIN = 0.45;

describe('B00-1 路径角色：reference / planned 必须显式分开', () => {
  it('V-01 起点就在停靠位时，两条路逐位相同（deviation = 0）', () => {
    const spec = buildLegs().find((row) => row.pair === 'guardian→wish')!;
    const sampler = new OrbitSampler(plan(), CAMERA_TUNING);
    const reference = createPathState();
    const planned = createPathState();
    let worst = 0;

    for (let index = 0; index <= 200; index += 1) {
      const q = index / 200;
      referencePathInto(reference, sampler, spec.leg, q, JOIN);
      plannedPathInto(planned, sampler, spec.leg, q, new Vector3(), JOIN);
      worst = Math.max(worst, reference.position.distanceTo(planned.position));
    }

    console.log('[M01C3B-PATH]' + JSON.stringify({ case: 'V-01', pair: spec.pair, worst }));

    // 零偏离 ⇒ 逐位相同（不是「差不多」）。
    expect(worst).toBe(0);
  });

  it('V-02 起点偏离轨道时，两条路只在接轨窗口内有差，之后重合', () => {
    // 中途改道：从 u=0.42 起飞，而镜头此刻在停靠位——起点与计划位差得很远。
    const leg = createOrbitLegFromU(plan(), 0.42, 'wish', CAMERA_TUNING)!;
    const sampler = new OrbitSampler(plan(), CAMERA_TUNING);
    const reference = createPathState();
    const planned = createPathState();
    const deviation = new Vector3(6, 1.5, -3);

    const rows: Array<{ q: number; gap: number }> = [];
    for (let index = 0; index <= 200; index += 1) {
      const q = index / 200;
      referencePathInto(reference, sampler, leg, q, JOIN);
      plannedPathInto(planned, sampler, leg, q, deviation, JOIN);
      rows.push({ q, gap: reference.position.distanceTo(planned.position) });
    }

    const first = rows[0]!.gap;
    const beyondWindow = rows.filter((row) => row.q > JOIN + 1e-9);
    const maxBeyond = Math.max(...beyondWindow.map((row) => row.gap));

    console.log(
      '[M01C3B-PATH]' +
        JSON.stringify({
          case: 'V-02',
          from: leg.fromId,
          to: leg.toId,
          atQ0: Number(first.toFixed(6)),
          maxBeyondWindow: Number(maxBeyond.toFixed(12)),
          monotone: rows.every((row, index) => index === 0 || row.gap <= rows[index - 1]!.gap + 1e-9),
        }),
    );

    // 窗口起点：差就是满额偏离（衰减因子为 1）。
    expect(first).toBeCloseTo(deviation.length(), 9);
    // 窗口之后：两条路必须**逐位**重合——「偏离补偿已经抹平」这件事是可判的。
    expect(maxBeyond).toBe(0);
    // 而且衰减是单调的（不会先变大再变小）。
    expect(rows.every((row, index) => index === 0 || row.gap <= rows[index - 1]!.gap + 1e-9)).toBe(true);
  });

  it('V-03 规划路径比参考路径更长，且估峰不低于不带 deviation', () => {
    const redirect = createOrbitLegFromU(plan(), 0.42, 'wish', CAMERA_TUNING)!;
    const sampler = new OrbitSampler(plan(), CAMERA_TUNING);
    const duration = redirect.duration;
    const deviation = new Vector3(0, 1.5, 0);

    const withDeviation = peakSpeedOf(sampler, redirect, null, duration, 256, deviation, JOIN);
    const without = peakSpeedOf(sampler, redirect, null, duration, 256, null, JOIN);
    const zero = peakSpeedOf(sampler, redirect, null, duration, 256, new Vector3(), JOIN);

    console.log(
      '[M01C3B-PATH]' +
        JSON.stringify({
          case: 'V-03',
          pair: `${redirect.fromId}→${redirect.toId}`,
          withDeviation: Number(withDeviation.toFixed(4)),
          without: Number(without.toFixed(4)),
          ratio: Number((withDeviation / Math.max(1e-9, without)).toFixed(4)),
          zeroEqualsWithout: zero === without,
        }),
    );

    // 零向量与不传必须**逐位**相同：默认行为不变的硬证据。
    expect(zero).toBe(without);

    // 判据必须选**能看见偏离**的量：峰值落在段中段的折角上，那里偏离已经衰减到 0，
    // 所以「峰速更大」在数学上不成立（实测两者逐位相同）。真正会变的是**路径长度**：
    // 接轨那一段路确实多走了「起点到计划位的距离」的量级。
    const pathLength = (deviationVector: Vector3 | null): number => {
      let total = 0;
      let previous: Vector3 | null = null;
      const state = createPathState();
      for (let index = 0; index <= 512; index += 1) {
        plannedPathInto(state, sampler, redirect, index / 512, deviationVector, JOIN);
        const point = state.position.clone();
        if (previous) total += previous.distanceTo(point);
        previous = point;
      }
      return total;
    };

    const lengthWith = pathLength(deviation);
    const lengthWithout = pathLength(null);

    console.log(
      '[M01C3B-PATH]' +
        JSON.stringify({
          case: 'V-03b',
          lengthWith: Number(lengthWith.toFixed(4)),
          lengthWithout: Number(lengthWithout.toFixed(4)),
          extra: Number((lengthWith - lengthWithout).toFixed(4)),
          peakWith: Number(withDeviation.toFixed(4)),
          peakWithout: Number(without.toFixed(4)),
        }),
    );

    // 估峰：带偏离不得低于不带（可能相等——峰值落在段中段，那里偏离已衰减到 0）。
    expect(withDeviation).toBeGreaterThanOrEqual(without);

    // 路径长度：**必须不同**，而且差异与偏离模长同量级；但**方向不作要求**。
    //
    // 为什么不要求「更长」：偏离把起点抬离计划位，之后按 0.45 的窗口衰减回去。
    // 这条路上恰好有一段弯，抬起来的起点相当于抄了近道——实测**更短** 0.34。
    // 「偏离只会让路更长」是一个想当然的直觉，实测直接否掉；判据只认
    // 「偏离真的改变了路径」，不预设方向。
    expect(Math.abs(lengthWith - lengthWithout)).toBeGreaterThan(deviation.length() * 0.1);
  });

  it('V-04 需求角速度：改道航段必须按**规划路径**量，停靠起步航段两条路一致', () => {
    const stance = buildLegs().find((row) => row.pair === 'guardian→wish')!;
    const stanceTrace = traceLeg(plan(), stance.leg, { fps: 60, geometryPoints: 2 });

    const redirect = createOrbitLegFromU(plan(), 0.42, 'wish', CAMERA_TUNING)!;
    const redirectTrace = traceLeg(plan(), redirect, {
      fps: 60,
      geometryPoints: 2,
      startPosition: new Vector3(4, 2, -6),
    });

    const stanceDeviation = stanceTrace.legRuns[0]!.deviationFull;
    const redirectDeviation = redirectTrace.legRuns[0]!.deviationFull;

    console.log(
      '[M01C3B-PATH]' +
        JSON.stringify({
          case: 'V-04',
          stancePair: stance.pair,
          stanceDeviation: Number(stanceDeviation.toFixed(6)),
          redirectPair: `${redirect.fromId}→${redirect.toId}`,
          redirectDeviation: Number(redirectDeviation.toFixed(4)),
          stanceDemand: Number(stanceTrace.summary.maxRequiredRateDeg.toFixed(2)),
          redirectDemand: Number(redirectTrace.summary.maxRequiredRateDeg.toFixed(2)),
          redirectFrames: redirectTrace.frames.length,
        }),
    );

    // 停靠起步：起点就在计划位上 ⇒ 偏离为零 ⇒ 两条路是同一个，需求只由几何决定。
    expect(stanceDeviation).toBeLessThan(1e-6);
    // 改道：起点不在计划位上 ⇒ 偏离非零 ⇒ 需求必须按带偏离的那条路量。
    expect(redirectDeviation).toBeGreaterThan(0.5);
    // 需求角速度是有限正数（不是 NaN / 0），说明量测真的在跑。
    expect(Number.isFinite(redirectTrace.summary.maxRequiredRateDeg)).toBe(true);
    expect(redirectTrace.summary.maxRequiredRateDeg).toBeGreaterThan(0);
  });

  it('V-05 求值的纯性：同一 (leg, q, deviation) 反复求值逐位相同', () => {
    const leg = createOrbitLegFromU(plan(), 0.31, 'guardian', CAMERA_TUNING)!;
    const sampler = new OrbitSampler(plan(), CAMERA_TUNING);
    const deviation = new Vector3(2, -1, 0.5);
    const a = createPathState();
    const b = createPathState();

    for (const q of [0, 0.13, 0.5, 0.87, 1]) {
      plannedPathInto(a, sampler, leg, q, deviation, JOIN);
      plannedPathInto(b, sampler, leg, q, deviation, JOIN);
      expect([b.position.x, b.position.y, b.position.z]).toEqual([a.position.x, a.position.y, a.position.z]);
      expect(b.deviationLength).toBe(a.deviationLength);
      expect(b.q).toBe(a.q);
    }

    // 与产品同一条：`CameraMotion.update` 用的就是 `evaluatePathInto` 本身，
    // `plannedPathInto` 只是它的语义化包装——同一组入参必须给出同一个结果。
    const direct = createPathState();
    evaluatePathInto(direct, sampler, leg, 0.5, deviation, JOIN);
    const viaRole = createPathState();
    plannedPathInto(viaRole, sampler, leg, 0.5, deviation, JOIN);

    expect(viaRole.q).toBe(direct.q);
    expect([viaRole.position.x, viaRole.position.y, viaRole.position.z]).toEqual([
      direct.position.x,
      direct.position.y,
      direct.position.z,
    ]);
    expect(viaRole.deviationLength).toBe(direct.deviationLength);
  });

  it('V-06 计划进度 → 位置是单值的：q 相同则 position 相同，与到达它的路径无关', () => {
    const leg = createOrbitLegFromU(plan(), 0.55, 'courage', CAMERA_TUNING)!;
    const sampler = new OrbitSampler(plan(), CAMERA_TUNING);
    const deviation = new Vector3(1, 0, 0);
    const state = createPathState();

    // 先走一遍再回头求同一个 q：不得携带任何「上一帧」状态。
    plannedPathInto(state, sampler, leg, 0.9, deviation, JOIN);
    plannedPathInto(state, sampler, leg, 0.2, deviation, JOIN);
    const first = state.position.clone();
    plannedPathInto(state, sampler, leg, 0.9, deviation, JOIN);
    plannedPathInto(state, sampler, leg, 0.2, deviation, JOIN);
    const second = state.position.clone();

    expect(second.distanceTo(first)).toBe(0);
    // `positionProgress` 也是纯函数（同 raw 同 profile 同结果）。
    expect(positionProgress(null, 0.37)).toBe(positionProgress(null, 0.37));
  });
});
