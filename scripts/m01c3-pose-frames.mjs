/**
 * M01-CAMERA-03-C-R1 / R1-08（C00-4a）：**浏览器边界帧分类**。
 *
 * 为什么单独成模块：
 *
 * 1. 边界帧分类原来是 `m01c3-browser-poses.mjs` 里的两行 `continue`
 *    （`if (!prev.traveling || !next.traveling) continue;`），它把**抵达那一帧**
 *    整个丢掉了——而抵达那一帧恰好是转角最大的地方（R1-04 之前实测 101.99° 的一帧硬转）。
 *    这段逻辑要能被单元用例直接打，就必须从「读 Playwright 报告」的脚本里拆出来。
 * 2. 探针 `C-07` 要打在**真实的**分类条件上。打在脚本里、用例又读不到，
 *    探针只能 `SURVIVED`（C 阶段就是这样如实记的缺口）。
 *
 * 分类口径（顺序即优先级）：
 *
 * | role       | 判据                                                     |
 * | ---------- | -------------------------------------------------------- |
 * | `pause`    | `next.paused`：暂停段内部（冻结由 P-02 单独判，不进连续性） |
 * | `redirect` | `prev.paused` 且航段身份变了，或飞行中航段身份变了        |
 * | `resume`   | `prev.paused` 且航段身份没变                              |
 * | `takeoff`  | `!prev.traveling && next.traveling`                       |
 * | `arrival`  | `prev.traveling && !next.traveling`                       |
 * | `rest`     | 两端都不在飞：停靠位上的呼吸/缓动，不进连续性             |
 * | `cruise`   | 其余                                                      |
 *
 * **起飞必须排在「改道」之前。** 停靠时 `leg === null`，起飞那一帧 `leg` 才第一次
 * 出现——若先判航段身份，起飞会被读成「改道」。真实样本实测：
 * 六份 `poses/*.json` 里 `takeoff` 原本一颗都没有，全被算进 `redirect`；改序之后
 * 每份都有 `takeoff`（见 `tests/node/camera-pose-real-samples.test.ts`）。
 *
 * **`traveling` 只用来分类，不用来过滤。** 这是 C00-4a 的唯一实质要求：
 * 抵达帧的 `traveling` 已经翻成 `false`，但它上面发生的旋转必须照常计量。
 */

/** 采样步长的下限（秒）：与浏览器脚本里的 `Math.max(1e-6, delta)` 同源。 */
export const MIN_FRAME_SECONDS = 1e-6;

/** 每个航段的身份串（`fromId→toId→kind`）；`leg` 缺失时返回 `null`。 */
export function legKeyOf(sample) {
  return sample && Array.isArray(sample.leg) ? sample.leg.join('→') : null;
}

/** 两个四元数的夹角（度）。用 `|dot|` 消除双重覆盖。 */
export function quatAngleDeg(a, b) {
  const dot = Math.abs(a[0] * b[0] + a[1] * b[1] + a[2] * b[2] + a[3] * b[3]);
  return (2 * Math.acos(Math.min(1, dot)) * 180) / Math.PI;
}

/** 两点距离。 */
export function dist(a, b) {
  return Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
}

/**
 * 这一帧对属于哪种边界。
 *
 * 纯分类，不做任何过滤——过滤在 `shouldMeasureFramePair`，两件事分开写，
 * 这样探针改坏「过滤」时用例能读出 `role` 本身没变。
 */
export function classifyFramePair(prev, next) {
  const prevPaused = Boolean(prev && prev.paused);
  const nextPaused = Boolean(next && next.paused);
  const prevTraveling = Boolean(prev && prev.traveling);
  const nextTraveling = Boolean(next && next.traveling);
  const legChanged = legKeyOf(prev) !== legKeyOf(next) && legKeyOf(next) !== null;

  // 暂停段内部：一切都应该冻住，连续性不参与（P-02 的冻结断言负责）。
  if (nextPaused) return 'pause';
  // 暂停 → 恢复：航段变了就是「改道恢复」，没变就是「原地恢复」。
  if (prevPaused) return legChanged ? 'redirect' : 'resume';
  // 起飞 / 抵达：`traveling` 的两次翻转，必须排在「航段身份」之前。
  // 停靠时 `leg === null`，起飞那一帧 `leg` 才第一次出现；先判航段会把起飞读成改道。
  if (!prevTraveling && nextTraveling) return 'takeoff';
  if (prevTraveling && !nextTraveling) return 'arrival';
  // 飞行中改道、或停稳后换目标（`leg` 由 `null` 变成实际航段）。
  if (legChanged) return 'redirect';
  if (!prevTraveling && !nextTraveling) return 'rest';
  return 'cruise';
}

/**
 * 这一帧对用于连续性统计的时间步长。
 *
 * 抵达帧上 `motionDelta` 已经被清零（不在飞了），但它**仍然消耗了一帧的时间**，
 * 所以优先用 `frameDelta`。两个都拿不到就给 0——预算 0 意味着任何旋转都超预算，
 * 这比「当作 1/60 秒」更诚实。
 */
export function frameSecondsOf(sample) {
  const motion = Number(sample && sample.motionDelta);
  if (Number.isFinite(motion) && motion > 0) return motion;
  const frame = Number(sample && sample.frameDelta);
  if (Number.isFinite(frame) && frame > 0) return frame;
  return 0;
}

/** 一帧对的全量度量（不含「要不要用」的判断）。 */
export function measureFramePair(prev, next, index, lastIndex, omegaDeg) {
  const deltaSeconds = frameSecondsOf(next);
  const angleDeg = quatAngleDeg(prev.quaternion, next.quaternion);
  const budgetDeg = omegaDeg * Math.max(MIN_FRAME_SECONDS, deltaSeconds);
  return {
    index,
    role: classifyFramePair(prev, next),
    prevTraveling: Boolean(prev.traveling),
    nextTraveling: Boolean(next.traveling),
    prevPaused: Boolean(prev.paused),
    nextPaused: Boolean(next.paused),
    legBefore: legKeyOf(prev),
    legAfter: legKeyOf(next),
    step: dist(prev.position, next.position),
    angleDeg,
    deltaSeconds,
    budgetDeg,
    ratio: budgetDeg > 0 ? angleDeg / budgetDeg : 0,
    last: index === lastIndex,
  };
}

/**
 * 这一帧对是否进入连续性统计。
 *
 * 只排除两类：暂停段内部（应冻结）与停靠位静止（不该有量）。
 *
 * **不许**在这里读 `traveling`：抵达那一帧 `nextTraveling === false`，
 * 而抵达时的旋转正是这个分析器最该看见的东西。
 */
export function shouldMeasureFramePair(pair) {
  if (pair.role === 'pause') return false;
  if (pair.role === 'rest') return false;
  return true;
}

/** 连续量测：把样本序列变成帧对，再筛出参与统计的那些。 */
export function poseFramePairs(samples, omegaDeg) {
  const pairs = [];
  const lastIndex = samples.length - 1;
  for (let index = 1; index < samples.length; index += 1) {
    pairs.push(measureFramePair(samples[index - 1], samples[index], index, lastIndex, omegaDeg));
  }
  return {
    pairs,
    measured: pairs.filter(shouldMeasureFramePair),
    roles: pairs.reduce((acc, pair) => {
      acc[pair.role] = (acc[pair.role] ?? 0) + 1;
      return acc;
    }, {}),
  };
}

export function median(values) {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0 ? (sorted[mid - 1] + sorted[mid]) / 2 : sorted[mid];
}
