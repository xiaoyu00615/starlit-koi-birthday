import { describe, expect, it } from 'vitest';

import { CAMERA_TUNING } from '../../src/engine/camera/CameraConfig';
import {
  createOrbitPlan,
  segmentsCovering,
  type OrbitPlan,
} from '../../src/engine/orbit/OrbitPlan';
import { getStarNode } from '../../src/features/journey/data/nodes';

import { evaluateLeg, tallyChecks } from './leg-checks';
import {
  BASELINE_SEED,
  buildLegs,
  buildRouteLegs,
  planForSeed,
  runLeg,
  type LegSpec,
} from './red-harness';
import { anchorsForSeed, orderForSeed } from '../fixtures/journey-orbit';

/**
 * R-02 / 多种固定种子（RED 阶段，维度 A）。
 *
 * ## 为什么不能只跑一个种子
 *
 * 种子只改**访问顺序**，不改坐标；但 `createOrbitPlan` 的锚点排列就是访问顺序，
 * 于是顺序改了曲线也改了——同一个有向对在不同种子下折角位置、`u`、弧长都不同。
 * 拿基准种子的结论去代表别的种子，等于假设「几何与顺序无关」，而这个假设是错的。
 *
 * ## 为什么不是 42 × 5 = 210
 *
 * 同一种子里，同一个有向对的几何与「它是不是相邻」无关，R-01 已把 42 对的
 * 全几何跑完。这里只补**换种子之后几何变了**这一个自由度：
 *
 * - S-01：每种子 6 条**旅程实际会飞**的相邻段（5×6 = 30）；
 * - S-02：每种子 3 条最难跨段（按跨越的内部折角数排序，5×3 = 15）；
 * - S-03：同一种子建两次计划，`totalLength` 与每个 `stances.u` 逐位相等；
 * - S-04：种子只改顺序不改坐标（与 `nodes.ts` 常量逐位相等）。
 *
 * 后人在改这个文件之前请先读这一段：**不要把它扩成 210 条**。那不会增加
 * 任何判别力，只会把「换种子」这件事埋进 5 倍的日志里。
 */

/** 矩阵 §3 指定的种子集合：基准 + `route.test.ts` 已用的洗牌样例。 */
const SEEDS = [BASELINE_SEED, 1, 7, 131, 7717] as const;

/** 判据 #10 用基准种子的 `maxOffset` 当上界，换种子后几何变了 ⇒ 跳过（见 leg-checks 注释）。 */
const SKIP_GEOMETRY = ['#10'] as const;

/** 一条 rail 航段内部跨过多少个折角（= 覆盖的轨段数 − 1）。 */
function interiorCorners(spec: LegSpec, target: OrbitPlan): number {
  if (spec.leg.kind !== 'rail') {
    return 0;
  }
  return Math.max(0, segmentsCovering(target, spec.leg.uFrom, spec.leg.uTo).length - 1);
}

/**
 * 该种子下「最难」的 3 条跨段。
 *
 * 排序口径：先按内部跨过的折角数降序（跨得越多越难），再按弧长降序
 * （同样多的折角里，路越长、误差累积越久），最后用 `pair` 名字升序保证
 * 同分时的顺序**完全确定**——否则每次运行取到的三条可能不同，结论就不可复现。
 */
function hardestCrossLegs(seed: number, count = 3): LegSpec[] {
  const target = planForSeed(seed);
  const order = orderForSeed(seed).map((id) => String(id));
  const adjacent = new Set<string>();
  for (let index = 0; index + 1 < order.length; index += 1) {
    adjacent.add(`${order[index]}→${order[index + 1]}`);
    adjacent.add(`${order[index + 1]}→${order[index]}`);
  }

  const all = buildLegs(target, seed).filter((spec) => !adjacent.has(spec.pair));

  return all
    .slice()
    .sort((a, b) => {
      const corners = interiorCorners(b, target) - interiorCorners(a, target);
      if (corners !== 0) return corners;
      const arc = b.arcLength - a.arcLength;
      if (Math.abs(arc) > 1e-9) return arc;
      return a.pair < b.pair ? -1 : a.pair > b.pair ? 1 : 0;
    })
    .slice(0, count);
}

const seedTally: Record<string, Record<string, number>> = {};
const seedReport: Array<{
  seed: number;
  order: string[];
  adjacent: Array<{ pair: string; red: string[] }>;
  hardest: Array<{ pair: string; corners: number; red: string[] }>;
}> = [];

describe('R-02 多种固定种子', () => {
  for (const seed of SEEDS) {
    it(`S-01 种子 ${seed}：旅程实际会飞的 6 条相邻段`, () => {
      const target = planForSeed(seed);
      const legs = buildRouteLegs(seed);
      expect(legs.length).toBe(6);

      const tally = (seedTally[seed] ??= {});
      const entry = {
        seed,
        order: orderForSeed(seed).map((id) => String(id)),
        adjacent: [] as Array<{ pair: string; red: string[] }>,
        hardest: [] as Array<{ pair: string; corners: number; red: string[] }>,
      };

      for (const spec of legs) {
        const trace = runLeg(spec.leg, {}, target);
        const checks = evaluateLeg(target, spec, trace, { skip: SKIP_GEOMETRY });
        tallyChecks(checks, tally);
        const red = checks.filter((check) => check.outcome === 'fail').map((check) => check.id);
        entry.adjacent.push({ pair: spec.pair, red });

        console.log(
          '[M01C3-SEED]' +
            JSON.stringify({
              kind: 'adjacent',
              seed,
              pair: spec.pair,
              arcLength: Number(spec.arcLength.toFixed(3)),
              duration: Number(trace.summary.duration.toFixed(3)),
              minRadius: Number(trace.summary.minRadius.toFixed(3)),
              maxLookErrorCruiseDeg: Number(trace.summary.maxLookErrorCruiseDeg.toFixed(2)),
              meanLookErrorCruiseDeg: Number(trace.summary.meanLookErrorCruiseDeg.toFixed(2)),
              preSnapResidualDeg: Number(trace.summary.preSnapResidualDeg.toFixed(4)),
              introResidualDeg: Number(trace.summary.introResidualDeg.toFixed(2)),
              red,
            }),
        );
      }

      seedReport.push(entry);

      // 预期：每个种子至少一条红（矩阵 §3 的 S-01 判据）。
      // 这里**如实断言**：若某个种子全绿，那说明该种子的相邻段不碰锐角，
      // 是一条需要解释的事实，不能悄悄放过。
      const anyRed = entry.adjacent.some((leg) => leg.red.length > 0);
      expect(anyRed, `种子 ${seed} 的相邻段全部通过，需在报告中解释`).toBe(true);
    }, 120_000);

    it(`S-02 种子 ${seed}：最难 3 条跨段`, () => {
      const target = planForSeed(seed);
      const legs = hardestCrossLegs(seed);
      expect(legs.length).toBe(3);

      const tally = (seedTally[seed] ??= {});
      const entry = seedReport.find((row) => row.seed === seed)!;

      for (const spec of legs) {
        const trace = runLeg(spec.leg, {}, target);
        const checks = evaluateLeg(target, spec, trace, { skip: SKIP_GEOMETRY });
        tallyChecks(checks, tally);
        const red = checks.filter((check) => check.outcome === 'fail').map((check) => check.id);
        entry.hardest.push({ pair: spec.pair, corners: interiorCorners(spec, target), red });

        console.log(
          '[M01C3-SEED]' +
            JSON.stringify({
              kind: 'hardest',
              seed,
              pair: spec.pair,
              corners: interiorCorners(spec, target),
              arcLength: Number(spec.arcLength.toFixed(3)),
              duration: Number(trace.summary.duration.toFixed(3)),
              preSnapResidualDeg: Number(trace.summary.preSnapResidualDeg.toFixed(4)),
              red,
            }),
        );
      }

      // 矩阵预期「全红」。不断言「必须红」——那会把预测写成结论；
      // 但断言**每条都有失败判据**是这一组的用途（难跨段应当暴露缺陷）。
      for (const row of entry.hardest) {
        expect(row.red.length, `${seed} ${row.pair} 没有失败判据，与「最难跨段」的选法矛盾`).toBeGreaterThan(0);
      }
    }, 120_000);
  }

  it('S-03 同一种子建两次计划：totalLength 与 stances.u 逐位相等', () => {
    // 刻意**绕开缓存**：`planForSeed` 有缓存，命中缓存只证明「同一个对象等于自己」。
    for (const seed of SEEDS) {
      const first = createOrbitPlan(anchorsForSeed(seed), CAMERA_TUNING);
      const second = createOrbitPlan(anchorsForSeed(seed), CAMERA_TUNING);

      expect(first).not.toBe(second);
      expect(second.totalLength).toBe(first.totalLength);

      for (const [nodeId, stance] of first.stances) {
        expect(second.stances.get(nodeId)!.u).toBe(stance.u);
      }
    }
  });

  it('S-04 种子只改访问顺序，不改任何一颗星的坐标', () => {
    for (const seed of SEEDS) {
      for (const anchor of anchorsForSeed(seed)) {
        const node = getStarNode(anchor.id as Parameters<typeof getStarNode>[0]);
        expect(anchor.position[0], `${seed} ${anchor.id}.x`).toBe(node.position[0]);
        expect(anchor.position[1], `${seed} ${anchor.id}.y`).toBe(node.position[1]);
        expect(anchor.position[2], `${seed} ${anchor.id}.z`).toBe(node.position[2]);
      }
      // 出发星恒定：种子换不动它。
      expect(orderForSeed(seed)[0]).toBe('departure');
      expect(new Set(orderForSeed(seed)).size).toBe(7);
    }
  });

  it('种子普查汇总（判据分布 + 顺序 + 红名单）', () => {
    console.log(
      '[M01C3-SEED-TALLY]' +
        JSON.stringify({
          seeds: SEEDS.slice(),
          perSeed: seedTally,
          report: seedReport,
        }),
    );
    expect(Object.keys(seedTally).length).toBe(SEEDS.length);
  });
});
