import baseline from '../fixtures/m01-camera-03-red-baseline.json';

/**
 * 历史基线的**读取与分类**（CAMERA-03-A / A01）。
 *
 * ## 这份夹具是什么
 *
 * 它是 RED 阶段**观测到**的 42 条航段结果（判据分布 + 若干个锚点数值），
 * 由 `scripts/m01c3a-red-baseline.mjs` 从 `docs/evidence/m01-camera-03/red/`
 * 里的原始产物自动抽出。它不是手抄表，因此每一格都能追到「哪一次运行」。
 *
 * ## 它**不是**什么
 *
 * 它不是「未来实现必须继续失败」的要求。RED 阶段的断言里有一批是
 * **历史缺陷的复现**（固定失败数、非零残差、旧求解分支、旧算法必然跳变），
 * 那类断言一旦被当成产品契约，正确的实现反而永远过不了。
 *
 * 所以规则是：
 *
 * | 变化 | 处置 |
 * | --- | --- |
 * | 判据从 `fail` 转 `pass`（或 `record`…） | **允许**，记为 `improved` |
 * | 判据从 `pass` 转 `fail` | **失败**，除非在 `DECLARED_CHANGES` 里声明 |
 * | 锚点数值变好（更小 / 更接近目标） | **允许** |
 * | 锚点数值变差超过容差 | **失败**，除非声明 |
 * | 结构性事实（`degenerateFinalFrames` 等）变化 | 记为 `changed`，不判红 |
 *
 * `DECLARED_CHANGES` 是唯一的例外通道：每条必须带**原因**与**授权阶段**，
 * 而且必须**真的发生**（声明了却没变化 ⇒ 判红，防止「声明一次、永久豁免」）。
 */

export type BaselineOutcome = 'pass' | 'fail' | 'record' | 'pending' | 'deferred';

export type BaselineLeg = {
  id: string;
  pair: string;
  backward: boolean;
  checks: Record<string, BaselineOutcome>;
  values: Record<string, number | null>;
};

export type BaselineJump = {
  case: string;
  pair: string;
  segments: number | null;
  unsplit: { frames: number; median: number; max: number; ratio: number } | null;
  split: { frames: number; median: number; max: number; ratio: number } | null;
  stats: { frames: number; median: number; max: number; ratio: number } | null;
  limit: number | null;
};

export type RedBaseline = {
  stage: string;
  note: string;
  capturedSha: string;
  capturedBranch: string;
  capturedAt: string;
  sources: Record<string, string>;
  aggregates: {
    suites: number;
    total: number;
    passed: number;
    failed: number;
    suiteFailures: { suite: string; exitCode: number; numFailedTests: number | null; numTotalTests: number | null }[];
    tally: Record<string, number> | null;
    adjudication: {
      legs: number | null;
      degenerateFinalFrames: number | null;
      solverSnapFinalFrames: number | null;
      motionSnapFinalFrames: number | null;
      buckets: { numeric: number; withinBudget: number; hardTurn: number } | null;
      minResidualDeg: number | null;
      epsRad: number | null;
    };
  };
  legs: BaselineLeg[];
  jumps: BaselineJump[];
  seedReds: { kind: string; seed: number; pair: string; red: string[] }[];
};

export const RED_BASELINE = baseline as unknown as RedBaseline;

/**
 * 已声明的变更。A 阶段**必须为空**：本阶段不改产品行为，历史基线应当逐格复现。
 *
 * 结构故意做成「声明 → 必须观测到」：
 * - 声明了但没发生 ⇒ 判红（防止一次声明永久豁免）；
 * - 发生了但没声明 ⇒ 判红（防止悄悄改坏）。
 */
export type DeclaredChange = {
  /** `L09` 或 `*`。 */
  leg: string;
  /** 判据 id（`#7`）或锚点字段名（`preSnapResidualDeg`）。 */
  key: string;
  /** `outcome` 表示判据分布；`value` 表示锚点数值。 */
  kind: 'outcome' | 'value';
  /** 期望的**新**状态（`pass` / 具体数值区间由 `value` 判据自证）。 */
  to?: BaselineOutcome;
  /** 为什么允许它变。 */
  reason: string;
  /** 由哪个阶段授权。 */
  authorization: string;
};

export const DECLARED_CHANGES: DeclaredChange[] = [];

/** 判据结果的「好坏序」：pass 最好，fail 最差，中间三档只记录不判。 */
const OUTCOME_RANK: Record<BaselineOutcome, number> = {
  pass: 2,
  record: 1,
  pending: 1,
  deferred: 1,
  fail: 0,
};

export type OutcomeDiff = {
  leg: string;
  check: string;
  from: BaselineOutcome;
  to: BaselineOutcome;
  classification: 'improved' | 'degraded';
};

/** 比较一条腿的判据分布，返回所有变化（未做声明过滤）。 */
export function diffOutcomes(
  leg: BaselineLeg,
  current: Record<string, BaselineOutcome>,
): OutcomeDiff[] {
  const diffs: OutcomeDiff[] = [];

  for (const [check, before] of Object.entries(leg.checks)) {
    const after = current[check];
    if (!after || after === before) continue;
    diffs.push({
      leg: leg.id,
      check,
      from: before,
      to: after,
      classification:
        OUTCOME_RANK[after] > OUTCOME_RANK[before] ? 'improved' : 'degraded',
    });
  }

  return diffs;
}

/**
 * 锚点数值的**方向**：`-1` 表示越小越好，`0` 表示只记录，`+1` 表示越大越好。
 *
 * 这张表是「历史数值 ≠ 未来要求」的唯一落点：方向在这里显式写明，
 * 而不是靠「必须等于基线」这种隐式假设。
 */
export const VALUE_DIRECTION: Record<string, -1 | 0 | 1> = {
  preSnapResidualDeg: -1,
  lastFrameAngleDeg: -1,
  introResidualDeg: -1,
  maxAngularSpeedDeg: -1,
  maxLookErrorCruiseDeg: -1,
  minRadius: 0,
  duration: 0,
  cameraPeakSpeed: 0,
  railPeakSpeed: 0,
};

/** 单个锚点数值的比较结果。 */
export type ValueDiff = {
  leg: string;
  key: string;
  before: number;
  after: number;
  /** 相对基线的变化率（`NaN` 表示基线是 0）。 */
  relative: number;
  classification: 'same' | 'better' | 'worse-recorded' | 'changed-recorded';
};

/** 数值判定的相对容差。 */
export const VALUE_TOLERANCE = 2e-3;

/**
 * 绝对容差下限：证据里的数值是 `toFixed(4)` / `toFixed(6)` 存下来的，
 * 所以「0.0087 → 0.00873」这种 3e-5 的差**不是行为变化，是打印舍入**。
 * 容差必须同时有相对与绝对两条，否则小量级的舍入会被判成退化。
 */
export const VALUE_ABS_TOLERANCE = 5e-5;

export function diffValues(
  leg: BaselineLeg,
  current: Record<string, number | null>,
): ValueDiff[] {
  const diffs: ValueDiff[] = [];

  for (const [key, before] of Object.entries(leg.values)) {
    if (typeof before !== 'number') continue;
    const after = current[key];
    if (typeof after !== 'number' || !Number.isFinite(after)) continue;

    const scale = Math.max(Math.abs(before), 1e-9);
    const relative = (after - before) / scale;
    const direction = VALUE_DIRECTION[key] ?? 0;
    const tolerance = Math.max(VALUE_ABS_TOLERANCE, Math.abs(before) * VALUE_TOLERANCE);

    let classification: ValueDiff['classification'];
    if (Math.abs(after - before) <= tolerance) {
      classification = 'same';
    } else if (direction < 0 && after < before) {
      classification = 'better';
    } else if (direction > 0 && after > before) {
      classification = 'better';
    } else if (direction === 0) {
      classification = 'changed-recorded';
    } else {
      classification = 'worse-recorded';
    }

    diffs.push({ leg: leg.id, key, before, after, relative, classification });
  }

  return diffs;
}

/** 某条变化是否已在声明表里登记（`leg` 支持 `*`）。 */
export function isDeclared(diff: { leg: string; check?: string; key?: string }, changes: readonly DeclaredChange[] = DECLARED_CHANGES): boolean {
  const id = diff.check ?? diff.key ?? '';
  return changes.some(
    (change) => (change.leg === '*' || change.leg === diff.leg) && change.key === id,
  );
}
