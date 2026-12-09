/**
 * B03 的**已声明几何变更**清单。
 *
 * ## 这份文件的用途
 *
 * 连续性修复会改变**飞越中间节点**的那些航段的镜头路径。这是设计内的改变，
 * 但「设计内」不能只写在报告里：它必须是一条可判的边界——
 *
 * 1. **没有内部节点的航段，一个 ulp 都不许变**（改动是局部的，不是全局重算）；
 * 2. 有内部节点的航段，**必须**真的变了（否则修复没生效，只是被断言放过了）；
 * 3. 变了的幅度必须在伴轨几何的包络内（不是随便漂）。
 *
 * 这三条同时成立，才叫「局部修复」。只做第 2 条会漏掉「顺手把别的航段也改了」；
 * 只做第 1 条会把「修复根本没接上」读成通过。
 *
 * ## 数字从哪来
 *
 * 实测（`docs/reports/M01-CAMERA-03-B.md` §5，60 fps，完整位姿指纹对照
 * `tests/fixtures/m01-camera-03b-pose-baseline.json`）：
 * 42 条航段里 **30 条改变、12 条逐位相同**；改变的 30 条**全部**有 ≥1 个内部节点，
 * 没有一条「无内部节点却改变」。最大位置偏差 6.211 世界单位（`guardian→guardian`
 * 之外最长的 `eternity→guardian`）。
 *
 * 包络取 6.5：比实测最大值高 5%。它不是产品阈值，而是「这次改动没有失控」的
 * 上界；若未来把锚定窗口调大，这个数必须跟着重测，不许直接放宽。
 */

/**
 * **没有内部节点**的 12 条航段：B03 之后必须与父基线逐位相同。
 *
 * 相邻对之间没有中间星，伴轨锚定无从发生——这些航段是「改动局部性」的对照组。
 */
export const GEOMETRY_NEUTRAL_PAIRS: readonly string[] = [
  'departure→encounter',
  'encounter→departure',
  'encounter→eternity',
  'eternity→encounter',
  'eternity→wish',
  'wish→eternity',
  'wish→fortune',
  'fortune→wish',
  'fortune→courage',
  'courage→fortune',
  'courage→guardian',
  'guardian→courage',
];

/** 改变的 30 条航段（都带 ≥1 个内部节点）。 */
export const GEOMETRY_CHANGED_PAIRS: readonly string[] = [
  'departure→eternity',
  'departure→wish',
  'departure→fortune',
  'departure→courage',
  'departure→guardian',
  'encounter→wish',
  'encounter→fortune',
  'encounter→courage',
  'encounter→guardian',
  'eternity→departure',
  'eternity→fortune',
  'eternity→courage',
  'eternity→guardian',
  'wish→departure',
  'wish→encounter',
  'wish→courage',
  'wish→guardian',
  'fortune→departure',
  'fortune→encounter',
  'fortune→eternity',
  'fortune→guardian',
  'courage→departure',
  'courage→encounter',
  'courage→eternity',
  'courage→wish',
  'guardian→departure',
  'guardian→encounter',
  'guardian→eternity',
  'guardian→wish',
  'guardian→fortune',
];

/** 位置偏差包络（世界单位）：实测最大 6.211，向上取 6.5。 */
export const GEOMETRY_CHANGE_ENVELOPE = 6.5;

/**
 * ## CAMERA-03-C：**时间预算**变更（与 B03 的几何变更不同的一类）
 *
 * C03 把出发预算改成按四元数（含滚转）、把抵达预算改成从**融合起点的空间
 * 位置**量起、并给两端各加了收尾窗口。这三条一起改变了**每一条**航段的
 * 融合窗口与时长——包括 B03 里那 12 条「没有内部节点」的对照组。
 *
 * 于是 B03 的分法（「无内部节点 ⇒ 逐位相同」）在 C 之后不再成立：约束变成了
 * **「相对 B 基线，42 条全部改变，且全部必须真的改变」**。这不是放宽，
 * 而是把「局部性」换成了 C 阶段真正该守的东西：
 *
 * 1. 没有一条腿是「没变却声称已声明」（`not.toBe` 逐条验证）；
 * 2. 改变幅度（位置）在包络内（见 `C_TIMING_ENVELOPE`）；
 * 3. B03 的几何判据（`C-*` 探针里 M-25）继续钉住节点锚定本身。
 *
 * 逐条原因写在 `docs/reports/M01-CAMERA-03-C.md` §11.3。
 */
export const C_TIMING_DECLARED_PAIRS: readonly string[] = [
  ...GEOMETRY_NEUTRAL_PAIRS,
  ...GEOMETRY_CHANGED_PAIRS,
];

/**
 * C 阶段位置偏差包络（世界单位）。
 *
 * 实测结论：**C03 的改动是纯时间的**。按同一空间进度 `eased` 匹配帧之后，
 * 42 条腿相对 B 父基线的最大位置偏移仍是 **6.211 u**——与 B03 的几何偏移
 * 完全相同，即 C 没有引入新的几何偏差（见 `camera-pose-completeness` 的
 * `[M01C3B-POSE] maxShift`）。因此包络沿用 6.5。
 *
 * 注意口径：**不能按帧号比**。C03 改了时长，第 N 帧落在完全不同的位置，
 * 按帧号比会得到 41.6 u 的假偏移——那是把「时间差」读成「几何差」。
 */
export const C_TIMING_ENVELOPE = 6.5;

/** C03 之后，「时间预算不变」的对照组为空（每一条腿的窗口与时长都变了）。 */
export function isTimingNeutral(pair: string): boolean {
  // C03 之后没有「时间预算不变」的对照航段：每一条的窗口与时长都变了。
  // 参数保留是为了让调用方按同一签名判，不因为「永远 false」而写死分支。
  return pair.length < 0;
}

/** 是否在 C 的时间预算变更声明里。 */
export function isDeclaredTimingChange(pair: string): boolean {
  return C_TIMING_DECLARED_PAIRS.includes(pair);
}

/** 某条航段是否属于「必须不变」的对照组。 */
export function isGeometryNeutral(pair: string): boolean {
  return GEOMETRY_NEUTRAL_PAIRS.includes(pair);
}

/** 某条航段是否在已声明变更清单里。 */
export function isDeclaredGeometryChange(pair: string): boolean {
  return GEOMETRY_CHANGED_PAIRS.includes(pair);
}
