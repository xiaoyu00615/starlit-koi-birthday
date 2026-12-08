import { describe, expect, it } from 'vitest';

import { evaluateLeg, type Outcome } from './leg-checks';
import {
  DECLARED_CHANGES,
  RED_BASELINE,
  VALUE_DIRECTION,
  diffOutcomes,
  diffValues,
  isDeclared,
  type BaselineOutcome,
} from './historical-baseline';
import { buildLegs, plan, runLeg } from './red-harness';

/**
 * R-13 / 历史 RED 基线的**负对照**（CAMERA-03-A / A01）。
 *
 * ## 这个文件解决什么问题
 *
 * RED 阶段的测试里混着三类断言，它们的目的完全不同：
 *
 * | 类别 | 例子 | 未来正确的实现 |
 * | --- | --- | --- |
 * | **历史缺陷复现** | 「42 条末帧全部走早退分支」「每种子至少一条红」 | 会**改变**，不能当契约 |
 * | **产品行为判据** | 「巡航误差 ≤ 30°」「末帧整步 ≤ ω·dt」 | 必须仍然成立 |
 * | **诊断数据采集** | 「需求角速度记为 record」 | 只记录，不判 |
 *
 * 第一类如果继续留在产品判据里，修复之后反而会红——这正是 A01 要拆开的东西。
 * 拆法不是删断言，而是**换参照物**：
 *
 * - 产品判据继续跑在**当前实现**上（它们该绿就绿、该红就红）；
 * - 历史事实改为跑在**固定历史基线**上，规则是「不许无故变差 / 不许未声明地变」。
 *
 * ## 为什么这样仍然有判别力
 *
 * 如果一条腿真的退化了（判据从 pass 转 fail、残差变大），这里会红。
 * 如果一条腿修好了（fail 转 pass），这里**不**红，但要能被看见（记为 improved）。
 * 如果有人想「顺手调宽阈值让红变绿」，判据分布会变、数值会变，这里会要求声明。
 */

const legs = buildLegs();
const basePlan = plan();

/** 当前实现对每条腿的判据分布（只跑一次：三个用例共用同一份）。 */
let outcomesCache: ReturnType<typeof computeOutcomes> | null = null;

function currentOutcomes(): ReturnType<typeof computeOutcomes> {
  outcomesCache ??= computeOutcomes();
  return outcomesCache;
}

function computeOutcomes() {
  const map = new Map<string, Record<string, BaselineOutcome>>();
  const details = new Map<string, Record<string, number | null>>();

  for (const spec of legs) {
    const trace = runLeg(spec.leg);
    const checks = evaluateLeg(basePlan, spec, trace);
    const outcomes: Record<string, BaselineOutcome> = {};
    for (const check of checks) {
      outcomes[check.id] = check.outcome as Outcome;
    }
    map.set(spec.id, outcomes);
    details.set(spec.id, {
      preSnapResidualDeg: trace.summary.preSnapResidualDeg,
      lastFrameAngleDeg: trace.summary.lastFrameAngleDeg,
      introResidualDeg: trace.summary.introResidualDeg,
      maxAngularSpeedDeg: trace.summary.maxAngularSpeedDeg,
      maxLookErrorCruiseDeg: trace.summary.maxLookErrorCruiseDeg,
      minRadius: trace.summary.minRadius,
      duration: trace.summary.duration,
      cameraPeakSpeed: trace.summary.cameraPeakSpeed,
      railPeakSpeed: trace.summary.railPeakSpeed,
    });
  }

  return { map, details };
}

describe('R-13 历史 RED 基线负对照（A01）', () => {
  it('H-01 夹具完整性：42 腿、编号唯一、聚合计数自洽', () => {
    const ids = RED_BASELINE.legs.map((leg) => leg.id);
    const pairs = RED_BASELINE.legs.map((leg) => leg.pair);

    expect(ids).toHaveLength(42);
    expect(new Set(ids).size).toBe(42);
    expect(new Set(pairs).size).toBe(42);
    expect(ids[0]).toBe('L01');
    expect(ids[41]).toBe('L42');

    // 证据里的「42 条红」= 42 条腿各自**至少有一条**失败判据。
    const anyFail = RED_BASELINE.legs.filter((leg) =>
      Object.values(leg.checks).some((outcome) => outcome === 'fail'),
    );
    expect(anyFail).toHaveLength(42);

    // 聚合失败数必须等于各套件失败数之和（证据账本自洽）。
    const suiteFailed = RED_BASELINE.aggregates.suiteFailures.reduce(
      (sum, row) => sum + (row.numFailedTests ?? 0),
      0,
    );
    expect(RED_BASELINE.aggregates.failed).toBe(suiteFailed);

    // 夹具必须能追到「哪一次运行」。
    expect(RED_BASELINE.capturedSha).toMatch(/^[0-9a-f]{40}$/);
    expect(Object.keys(RED_BASELINE.sources).length).toBeGreaterThanOrEqual(4);

    console.log(
      '[M01C3A-BASELINE]' +
        JSON.stringify({
          case: 'H-01',
          capturedSha: RED_BASELINE.capturedSha.slice(0, 7),
          capturedBranch: RED_BASELINE.capturedBranch,
          suites: RED_BASELINE.aggregates.suites,
          total: RED_BASELINE.aggregates.total,
          passed: RED_BASELINE.aggregates.passed,
          failed: RED_BASELINE.aggregates.failed,
          legsWithFail: anyFail.length,
        }),
    );
  });

  it('H-02 判据分布：允许由红转绿，不允许未声明地由绿转红', { timeout: 180_000 }, () => {
    const { map } = currentOutcomes();
    const undeclared: string[] = [];
    const improved: string[] = [];
    const declaredHits = new Set<string>();

    for (const leg of RED_BASELINE.legs) {
      const current = map.get(leg.id);
      expect(current, `当前实现缺少 ${leg.id}`).toBeDefined();

      for (const diff of diffOutcomes(leg, current!)) {
        const declared = isDeclared({ leg: diff.leg, check: diff.check });
        if (declared) declaredHits.add(`${diff.leg}:${diff.check}`);

        if (diff.classification === 'improved') {
          improved.push(`${diff.leg}${diff.check} ${diff.from}→${diff.to}`);
          continue;
        }

        if (!declared) {
          undeclared.push(`${diff.leg} ${diff.check} ${diff.from}→${diff.to}（未声明）`);
        }
      }
    }

    console.log(
      '[M01C3A-BASELINE]' +
        JSON.stringify({
          case: 'H-02',
          improvedCount: improved.length,
          improved: improved.slice(0, 12),
          undeclared,
          declared: DECLARED_CHANGES.map((change) => `${change.leg}:${change.key}`),
        }),
    );

    expect(undeclared).toEqual([]);

    // 声明表不许有「声明了但没发生」的条目：否则一次声明会永久豁免。
    const stale = DECLARED_CHANGES.filter(
      (change) => change.kind === 'outcome' && !declaredHits.has(`${change.leg}:${change.key}`),
    ).map((change) => `${change.leg}:${change.key}`);

    expect(stale, '声明表里有未发生的条目').toEqual([]);
  });

  it('H-03 锚点数值：方向明确，只判「变坏」，不要求「等于基线」', { timeout: 180_000 }, () => {
    const { details } = currentOutcomes();
    const worse: string[] = [];
    const better: string[] = [];
    const overBound: string[] = [];
    const declaredHits = new Set<string>();
    let compared = 0;

    for (const leg of RED_BASELINE.legs) {
      const current = details.get(leg.id)!;
      for (const diff of diffValues(leg, current)) {
        compared += 1;
        if (diff.classification === 'better') {
          better.push(`${diff.leg} ${diff.key} ${diff.before}→${diff.after.toFixed(4)}`);
        }
        if (diff.classification !== 'worse-recorded') continue;

        const declared = DECLARED_CHANGES.find(
          (change) =>
            change.kind === 'value' &&
            (change.leg === '*' || change.leg === diff.leg) &&
            change.key === diff.key,
        );

        if (!declared) {
          worse.push(
            `${diff.leg} ${diff.key} ${diff.before}→${diff.after.toFixed(4)}（${(diff.relative * 100).toFixed(2)}%）`,
          );
          continue;
        }

        declaredHits.add(`${diff.leg}:${diff.key}`);
        // 声明了还要看幅度：一次锚定窗口调整就可能把 +5% 变成 +50%，
        // 而「声明过」的条目会一直悄悄豁免。
        const bound = declared.maxRelative ?? 0;
        if (Math.abs(diff.relative) > bound) {
          overBound.push(
            `${diff.leg} ${diff.key} 变差 ${(diff.relative * 100).toFixed(2)}% 超出声明上界 ${(bound * 100).toFixed(0)}%`,
          );
        }
      }
    }

    console.log(
      '[M01C3A-BASELINE]' +
        JSON.stringify({
          case: 'H-03',
          compared,
          betterCount: better.length,
          better: better.slice(0, 8),
          worse,
          overBound,
          declaredValueHits: [...declaredHits],
          directions: VALUE_DIRECTION,
        }),
    );

    // 变坏（按显式方向）且未声明的，一律判红。
    expect(worse).toEqual([]);
    // 声明过的变坏也必须落在声明上界内。
    expect(overBound).toEqual([]);
    // 声明表里的 value 条目必须**真的发生**（与 outcome 条目同一条规则）。
    const staleValues = DECLARED_CHANGES.filter(
      (change) => change.kind === 'value' && !declaredHits.has(`${change.leg}:${change.key}`),
    ).map((change) => `${change.leg}:${change.key}`);
    expect(staleValues, 'value 声明表里有未发生的条目').toEqual([]);
    expect(compared).toBeGreaterThan(300);
  });

  it('H-04 多节点跳变：历史值只作对照，不许变差', () => {
    const rows = RED_BASELINE.jumps.map((entry) => entry);

    // 与 `camera-node-jump.test.ts` 用同一套口径重算，避免两处各写一遍。
    const statsOf = (frames: { position: [number, number, number] }[]) => {
      const steps: number[] = [];
      for (let index = 1; index < frames.length; index += 1) {
        const a = frames[index - 1]!.position;
        const b = frames[index]!.position;
        steps.push(Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]));
      }
      const sorted = [...steps].sort((x, y) => x - y);
      const median = sorted[Math.floor(sorted.length / 2)] ?? 0;
      const max = sorted[sorted.length - 1] ?? 0;
      return { median, max, ratio: median > 1e-9 ? max / median : Number.POSITIVE_INFINITY };
    };

    const live = new Map<string, number>();
    for (const entry of rows) {
      const spec = legs.find((item) => item.pair === entry.pair);
      if (!spec) continue;
      const trace = runLeg(spec.leg);
      live.set(`${entry.case}:${entry.pair}`, statsOf(trace.frames).ratio);
    }

    const regressions: string[] = [];
    // 字段名不能以 `key` 结尾：证据门禁把 `*key` 一律当凭据字段（它分不清
    // 「对账用的行标识」与 API key）。改字段名比放宽门禁正确——这条规则救过
    // 三次，值得为它让一次字段名。
    const observed = rows.map((entry) => {
      const jumpRow = `${entry.case}:${entry.pair}`;
      const before = entry.unsplit?.ratio ?? entry.stats?.ratio ?? null;
      const after = live.get(jumpRow) ?? null;
      if (before !== null && after !== null && after > before * 1.05) {
        regressions.push(`${jumpRow} ${before}→${after.toFixed(2)}`);
      }
      return { jumpRow, before, after: after === null ? null : Number(after.toFixed(2)) };
    });

    console.log(
      '[M01C3A-BASELINE]' + JSON.stringify({ case: 'H-04', observed, regressions }),
    );

    // 跳变比值越小越好：只判「变大超过 5%」。
    expect(regressions).toEqual([]);
    expect(rows.length).toBe(4);
  });

  it('H-05 结构性事实：变化被看见，但不是判据（避免把「旧分支」变成契约）', () => {
    // 这三条是 RED 观测到的**结构性事实**：42 条腿的末帧全部走「视线落点与镜头
    // 重合」的早退分支，所以求解器的 ⑥ 一次都没跑，对齐改由 `CameraMotion` 完成。
    // 未来修好早退路径之后它们**必然会变**——所以这里只记录，不判红。
    const adjudication = RED_BASELINE.aggregates.adjudication;

    console.log(
      '[M01C3A-BASELINE]' +
        JSON.stringify({
          case: 'H-05',
          baseline: {
            degenerateFinalFrames: adjudication.degenerateFinalFrames,
            solverSnapFinalFrames: adjudication.solverSnapFinalFrames,
            motionSnapFinalFrames: adjudication.motionSnapFinalFrames,
            buckets: adjudication.buckets,
            minResidualDeg: adjudication.minResidualDeg,
          },
          note:
            '结构性事实只记录：早退分支修好之后这三个数会变，把它当契约会让正确实现过不了',
        }),
    );

    // 唯一判据：基线里这三个数确实被记下来了（否则「只记录」等于没记录）。
    expect(adjudication.degenerateFinalFrames).toBe(42);
    expect(adjudication.solverSnapFinalFrames).toBe(0);
    expect(adjudication.motionSnapFinalFrames).toBe(42);
    // 而 `numeric` 那一档当时是 0 条：这是 GREEN 要达到的目标，不是要求保持 0。
    expect(adjudication.buckets?.numeric).toBe(0);
  });
});
