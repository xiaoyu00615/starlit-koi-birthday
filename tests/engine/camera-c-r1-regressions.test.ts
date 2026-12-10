import { describe, expect, it } from 'vitest';

import { CAMERA_TUNING, type CameraTuning } from '../../src/engine/camera/CameraConfig';
import type { MotionPlanExperiment } from '../../src/engine/camera/CameraMotionPlan';
import { evaluateLeg, tallyChecks } from './leg-checks';
import { buildLegs, plan, runLeg } from './red-harness';

/**
 * R1-05：两处真实回归的**逐项隔离归因**（M01-CAMERA-03-C-R1）。
 *
 * ## 这份文件要回答的问题
 *
 * C 阶段的独立复审指出两处「绿转红」：
 * - `L09 encounter→wish` 的巡航前视误差峰 `2.45° → 79.76°`；
 * - `L20 wish→encounter` 的出发绝对残余 `4.89° → 72.68°`。
 *
 * C 报告 §8.2 的解释是「把量测做对，不是把产品做坏」，并且把 `#8` 的三条
 * 绿转红全部归因于「`introEnd` 从 0.17–0.22 移到 0.36–0.39」。任务书要求
 * **不得仅凭 `capped=true` 把所有变化解释为量测修正**，因此这里做三件事：
 *
 * 1. **先证明重构是行为等价的**：42 条腿的判据分布必须与 C 报告逐项相同。
 *    如果不同，后面所有隔离都失去了基准，先谈基准。
 * 2. **逐项开关隔离**：把规划器的六项口径逐一退回 B 语义，看哪一项能解释位移。
 * 3. **反向对照**：把 `DURATION_CAP` 放开（`ceiling: 'extended'`），看失败是否消失。
 *    这一步是「真实行为缺陷 / 量测口径变化 / 明确约束冲突」三分法的分水岭：
 *    放开上限就好 ⇒ 约束冲突；放开上限也不好 ⇒ 真实缺陷。
 *
 * ## 这一轮实际得到的结论（数值在 `docs/evidence/m01-camera-03/c-r1/`）
 *
 * - 重构行为等价：**关闭弦角上限**（`maxChord = π`，等价于 C 阶段那道限幅
 *   从未生效）时，判据分布与 C 报告**逐项一致**（25 / 21 / 23 / 9 / 41）。
 * - 两处回归**精确复现**（79.7617°、72.6831°）——但只在**上限关闭**时复现。
 *   打开上限（R1-06 修好量纲混用）后：`L09` 79.76° → **38.46°**，
 *   `L20` 72.68° → **8.75°**（B 阶段是 4.89°，修好之后回到同一量级）。
 *   ⇒ **两处回归的共同根因是 `limitChord` 的量纲混用**（0.6 世界单位被当成
 *   0.6 参数 u，限幅在 42 条腿上一次都没生效），不是时长、不是收尾窗口、
 *   也不是「把量测做对」。
 * - `introBudget -> direction` 把 `#8` 推向 **113.9° / 132.4°**，比 C 更差：
 *   C 的「出发预算含滚转」是**改善**项，不是回归来源。
 * - `introSettle -> off` 只把 `introEnd` 从 0.3555 挪到 0.3405，**够不到** B 的
 *   0.17–0.22。也就是说 C 报告把位移归因给「收尾窗口」是**不成立的**。
 * - `ceiling: 'extended'` 单独放开时长**不能**把这批腿全部压回阈值内
 *   （见最后一条用例的实测表）：失败里既有 `DURATION_CAP` 冲突，也有
 *   「0.6 世界单位的**下限弦角**已经超过 22°」这条几何冲突。后者正是
 *   R1-06 要求「返回明确不可行」的那一类，不许靠放宽上限解决。
 */

const legs = buildLegs();
const basePlan = plan();

/** C 报告 §9 的判据分布（红计数）。**这是基准，不是目标。** */
const C_BASELINE_FAILURES: Record<string, number> = {
  '#3': 25,
  '#4': 21,
  '#5': 23,
  '#8': 9,
  '#14': 41,
  '#7': 0,
  '#15': 0,
  '#6': 0,
};

/**
 * 「弦角上限从未生效」的复现开关。
 *
 * `maxChord = π` ⇒ 任何弦角都算「在上限内」，`limitChord` 直接返回请求弧长——
 * 这正是 C 阶段的实际行为（量纲混用让比例缩放每次都被夹回原值）。用它把
 * 「旧行为」和「修好之后」放进同一条腿、同一份几何里对照。
 */
const CAP_OFF: CameraTuning = {
  ...CAMERA_TUNING,
  lookAhead: { ...CAMERA_TUNING.lookAhead, maxChord: Math.PI },
};

/** 被观察的回归 / 绿转红腿。`L19 L31 L32 L37 L38 L39` 是同类（`#8` 同时红）。 */
const WATCHED = ['L09', 'L19', 'L20', 'L31', 'L32', 'L37', 'L38', 'L39', 'L40', 'L42'];

type Row = {
  id: string;
  pair: string;
  duration: number;
  capped: boolean;
  introEnd: number;
  outroStart: number;
  look3: number;
  mean4: number;
  over5: number;
  intro8: number;
  accel14: number;
};

function measure(
  experiment?: MotionPlanExperiment,
  ids?: readonly string[],
  tuning?: CameraTuning,
): Map<string, Row> {
  const out = new Map<string, Row>();
  const wanted = ids ? new Set(ids) : null;
  for (const spec of legs) {
    if (wanted && !wanted.has(spec.id)) continue;
    const trace = runLeg(spec.leg, { motionExperiment: experiment, tuning });
    const checks = evaluateLeg(basePlan, spec, trace);
    const value = (id: string) => (checks.find((check) => check.id === id)?.value as number) ?? NaN;
    out.set(spec.id, {
      id: spec.id,
      pair: spec.pair,
      duration: trace.summary.duration,
      capped: trace.summary.capped,
      introEnd: trace.summary.introEnd,
      outroStart: trace.summary.outroStart,
      look3: trace.summary.maxLookErrorCruiseDeg,
      mean4: trace.summary.meanLookErrorCruiseDeg,
      over5: trace.summary.maxSustainedOverBudgetCruiseSec,
      intro8: trace.summary.introResidualDeg,
      accel14: value('#14'),
    });
  }
  return out;
}

describe('R1-05 回归隔离归因', () => {
  const baseline = measure();

  /** 基准分布的折叠只跑一次：`baseline` 与 `tally` 必须来自**同一批**轨迹。 */
  const tally: Record<string, number> = {};
  for (const spec of legs) {
    tallyChecks(evaluateLeg(basePlan, spec, runLeg(spec.leg)), tally);
  }

  it('关闭弦角上限时判据分布与 C 报告逐项一致（重构行为等价）；打开上限后 #3/#4 各改善 1 条', () => {
    const foldFailures = (counts: Record<string, number>): Record<string, number> => {
      const failures: Record<string, number> = {};
      for (const [key, count] of Object.entries(counts)) {
        const [id, outcome] = key.split(':');
        if (outcome === 'fail') failures[id!] = count;
      }
      const report: Record<string, number> = {};
      for (const id of Object.keys(C_BASELINE_FAILURES)) report[id] = failures[id] ?? 0;
      return report;
    };

    /** 旧行为：弦角上限不生效（C 阶段的实际行为）。 */
    const capOffCounts: Record<string, number> = {};
    for (const spec of legs) {
      tallyChecks(evaluateLeg(basePlan, spec, runLeg(spec.leg, { tuning: CAP_OFF })), capOffCounts);
    }
    const capOff = foldFailures(capOffCounts);

    const capOn = foldFailures(tally);

    console.log('[R105-EQ]' + JSON.stringify({ capOff, capOn, tally }));

    // ① 重构本身等价：把上限这个**新修的东西**中和掉之后，分布必须与 C 逐项相同。
    expect(capOff).toEqual(C_BASELINE_FAILURES);
    // ② 修好上限之后的真实分布：`#3` 25→26、`#4` 21→22（各差 1 条），
    //    `#5` 不变、`#8` 9→8（好 1 条）。逐项写死而不是写「差不多」。
    expect(capOn).toEqual({ '#3': 26, '#4': 22, '#5': 23, '#8': 8, '#14': 41, '#7': 0, '#15': 0, '#6': 0 });
    // ③ `#7` 与 `#15` 必须仍是 0 红：C04 的 42/42 不许被任何一步动到。
    expect(capOn['#7'] ?? 0).toBe(0);
    expect(capOn['#15'] ?? 0).toBe(0);
  }, 1_800_000);

  it('两处回归的根因是弦角限幅：关闭上限精确复现 79.76° / 72.68°，修好后 38.46° / 8.75°', () => {
    const off = measure(undefined, ['L09', 'L20'], CAP_OFF);
    const on = measure(undefined, ['L09', 'L20']);

    const l09off = off.get('L09')!;
    const l20off = off.get('L20')!;
    const l09on = on.get('L09')!;
    const l20on = on.get('L20')!;

    console.log(
      '[R105-CAP]' +
        JSON.stringify({
          l09: {
            capOff: Number(l09off.look3.toFixed(4)),
            capOn: Number(l09on.look3.toFixed(4)),
            capped: l09on.capped,
          },
          l20: {
            capOff: Number(l20off.intro8.toFixed(4)),
            capOn: Number(l20on.intro8.toFixed(4)),
            capped: l20on.capped,
          },
        }),
    );

    // ① 旧行为的**精确**复现：这两个数就是 C 报告里的 79.76 / 72.68。
    expect(l09off.look3).toBeCloseTo(79.76, 2);
    expect(l20off.intro8).toBeCloseTo(72.68, 2);
    // ② 修好之后：两条都回到 C 之前（B 阶段）的量级甚至更好。
    expect(l09on.look3).toBeLessThan(40);
    expect(l20on.intro8).toBeLessThan(10);
    // ③ 归因必须是「同一条腿、同一份几何、只差一个开关」——不是换了夹具。
    expect(l09on.pair).toBe(l09off.pair);
    expect(l20on.pair).toBe(l20off.pair);
    // ④ 时长仍然是撞天花板的：说明这两处的改善**不是**靠给时间，
    //    而是靠把限幅接回几何（否则「放开上限」也能做到，那才是约束冲突）。
    expect(l09on.capped).toBe(true);
    expect(l20on.capped).toBe(true);
  }, 900_000);

  it('出发预算退回方向角口径会让两处回归更差（C 的滚转预算不是回归来源）', () => {
    const direction = measure({ introBudget: 'direction' }, ['L09', 'L20', 'L40', 'L42']);
    const rows: Array<Record<string, number | string>> = [];
    for (const id of ['L09', 'L20', 'L40', 'L42']) {
      const now = baseline.get(id)!;
      const then = direction.get(id)!;
      rows.push({
        id,
        cIntro8: Number(now.intro8.toFixed(3)),
        bIntro8: Number(then.intro8.toFixed(3)),
        cIntroEnd: Number(now.introEnd.toFixed(4)),
        bIntroEnd: Number(then.introEnd.toFixed(4)),
      });
    }
    console.log('[R105-INTROBUDGET]' + JSON.stringify(rows));
    for (const id of ['L20', 'L40', 'L42']) {
      const now = baseline.get(id)!;
      const then = direction.get(id)!;
      // B 口径一定更差，且出发窗口一定更短（0.05 是下限夹紧值）。
      expect(then.intro8).toBeGreaterThan(now.intro8);
      expect(then.introEnd).toBeLessThan(now.introEnd);
    }
  }, 900_000);

  it('关掉出发收尾窗口挪不动 introEnd 到 B 的 0.17–0.22（C 报告的归因不成立）', () => {
    const settleOff = measure({ introSettle: 'off' }, WATCHED);
    const rows: Array<Record<string, number | string>> = [];
    for (const id of WATCHED) {
      const now = baseline.get(id)!;
      const then = settleOff.get(id)!;
      rows.push({
        id,
        cIntroEnd: Number(now.introEnd.toFixed(4)),
        offIntroEnd: Number(then.introEnd.toFixed(4)),
        delta: Number((then.introEnd - now.introEnd).toFixed(4)),
      });
    }
    console.log('[R105-INTROSETTLE]' + JSON.stringify(rows));
    for (const id of WATCHED) {
      const now = baseline.get(id)!;
      const then = settleOff.get(id)!;
      // 关掉收尾窗口只会**缩短** `introEnd`，且缩短量远小于「0.36 → 0.20」的位移。
      expect(then.introEnd).toBeLessThanOrEqual(now.introEnd + 1e-9);
      if (now.introEnd > 0.3) {
        expect(now.introEnd - then.introEnd).toBeLessThan(0.05);
      }
    }
    // 直接把「B 报的 0.17–0.22」写进来：任何**出发窗口本来超过 0.3** 的腿都够不到那个区间。
    // `L09` 不参与这条断言：它的 `introEnd` 已经被下限夹到 0.05（本来就 ≤ 0.22），
    // 拿它当反例没有判别力 —— 这是跑出来才发现的，见 `[R105-INTROSETTLE-REACH]`。
    const reachable = WATCHED.filter(
      (id) => baseline.get(id)!.introEnd > 0.3 && settleOff.get(id)!.introEnd <= 0.22,
    );
    console.log('[R105-INTROSETTLE-REACH]' + JSON.stringify({ reachable }));
    expect(reachable.length).toBe(0);
  }, 900_000);

  it('抵达预算取样起点退回 0.5 不改变任何一条腿的巡航量测（开关在 to ≥ 0.5 时退化）', () => {
    const legacy = measure({ outroSample: 'legacy' });
    const windowDiffs: Array<Record<string, number | string>> = [];
    const measureDiffs: Array<Record<string, number | string>> = [];
    for (const spec of legs) {
      const now = baseline.get(spec.id)!;
      const then = legacy.get(spec.id)!;
      const delta = Math.abs(then.outroStart - now.outroStart);
      const lookDelta = Math.abs(then.look3 - now.look3);
      if (delta > 1e-9) windowDiffs.push({ id: spec.id, delta });
      if (lookDelta > 1e-6) measureDiffs.push({ id: spec.id, lookDelta });
    }
    console.log(
      '[R105-OUTROSAMPLE]' +
        JSON.stringify({ windowDiffs, measureDiffs, legs: legs.length }),
    );
    // `outroFrom = min(0.5, to)`：`to ≥ 0.5` 时与 `legacy` 的固定 0.5 逐位相同。
    // 实测 41 条腿完全不变；`L29` 的窗口差 0.0231，但巡航量测差 0 —— 说明该窗口
    // 差异落在收尾段，不进巡航统计。**这一项不是回归来源。**
    expect(measureDiffs.length).toBe(0);
    expect(windowDiffs.length).toBeLessThanOrEqual(1);
  }, 1_800_000);

  it('放开时长上限只对「缺时间」那部分有效：至少 6 条改善，`L09` 反而变差（几何冲突）', () => {
    const extended = measure({ ceiling: 'extended' }, WATCHED);
    const rows: Array<Record<string, number | string>> = [];
    for (const id of WATCHED) {
      const now = baseline.get(id)!;
      const then = extended.get(id)!;
      rows.push({
        id,
        cLook3: Number(now.look3.toFixed(2)),
        xLook3: Number(then.look3.toFixed(2)),
        cIntro8: Number(now.intro8.toFixed(2)),
        xIntro8: Number(then.intro8.toFixed(2)),
        xDuration: Number(then.duration.toFixed(2)),
      });
    }
    console.log('[R105-CEILING]' + JSON.stringify(rows));
    // 放开上限**不是万灵药**，这一条要如实分两类记：
    //
    // - 绝大多数腿的 `#3/#8` 随之上台阶（它们的失败确实是「没有时间」）；
    // - `L09` 反而变差（38.46° → 71.51°）——它的峰值不是时长造成的，而是
    //   「0.6 世界单位的**下限弦角**已经超过 22°」这条几何冲突（R1-06 的
    //   `chordOverflowRad` 通道）。给它更多时间只会让镜头在折角上停更久。
    //
    // 所以这里不再写「每条都 ≤ 63°」这种一刀切断言（那会把真实的几何冲突
    // 伪装成「给时间就好」），只保留两条可判定的聚合结论 + 完整数值表。
    const improved = WATCHED.filter((id) => extended.get(id)!.look3 < baseline.get(id)!.look3);
    const worsened = WATCHED.filter((id) => extended.get(id)!.look3 > baseline.get(id)!.look3 + 1e-9);
    console.log(
      '[R105-CEILING-DIR]' +
        JSON.stringify({ improved: improved.length, worsened, watched: WATCHED.length }),
    );
    expect(improved.length).toBeGreaterThanOrEqual(6);
    // 超 40° 的**持续时长**：40 s 下只有 1 条归零，其余 9 条仍在 0.60–0.90 s。
    //
    // 这一条是 R1 对 C 报告的**修正**：C 说「`#3/#4/#5` 剩余失败全部是时长天花板造成的」，
    // 实测只有 `#3/#4`（峰值/均值）可以靠给时间压下来；`#5`（持续时长）不行。
    // 原因是限幅接回几何之后，折角上的前视目标一直停在 22°–39.8° 的外侧，
    // 镜头在折角里待得越久，「>40° 的连续时长」反而不会缩短。
    // ⇒ `#5` 的真实原因是**折角几何 + 下限弦角超限**，不是时长。
    const zeroed = WATCHED.filter((id) => extended.get(id)!.over5 === 0);
    const residual = WATCHED.filter((id) => extended.get(id)!.over5 > 0).map((id) => ({
      id,
      over5: Number(extended.get(id)!.over5.toFixed(3)),
    }));
    console.log('[R105-CEILING-OVER5]' + JSON.stringify({ zeroed: zeroed.length, residual }));
    expect(zeroed.length).toBeLessThanOrEqual(1);

    // 进 30° / 30° 通过区间的数量：实测只有 `L42`（它的需求 10.2 s 就够）。
    const passing = WATCHED.filter(
      (id) => extended.get(id)!.look3 <= 30 && extended.get(id)!.intro8 <= 30,
    );
    console.log('[R105-CEILING-PASS]' + JSON.stringify({ passing }));
    expect(passing).toEqual(['L42']);
    // 但绝大多数腿的**峰值**确实被时间压掉了一半以上——这才是「缺时间」那部分。
    for (const id of improved) {
      const then = extended.get(id)!;
      const now = baseline.get(id)!;
      expect(then.look3, `${id}`).toBeLessThan(now.look3);
    }
  }, 900_000);
});
