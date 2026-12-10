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
  /**
   * `kind: 'value'` 时允许的**变差幅度上界**（相对值，0.07 = 7%）。
   *
   * 为什么必须带上界：只声明「这个数可以变坏」等于永久豁免；一次锚定窗口
   * 调整就可能把 5% 变成 50%，而声明表看不出来。判据要求
   * 「声明了 **且** 幅度在界内」，两个条件缺一不可。
   */
  maxRelative?: number;
};

export const DECLARED_CHANGES: DeclaredChange[] = [
  // —— B03 的 6 条声明在 C03 之后**不再复现**（已移出声明表） ——
  //
  // 规则是「声明了必须真的发生」。C03 改变时间预算之后，下面这些条目相对
  // RED 基线的差值与方向都变了，原声明不再对应任何观测：
  //
  // `L13:maxLookErrorCruiseDeg`、`L27:maxLookErrorCruiseDeg`、
  // `L30:maxLookErrorCruiseDeg`、`L31:introResidualDeg`、
  // `L31:maxLookErrorCruiseDeg`、`L39:introResidualDeg`
  //
  // 它们记录的 B03 代价仍留在 `docs/reports/M01-CAMERA-03-B.md` §5 里；
  // 这里移出是为了不留下「永久豁免」的死条目。

  // —— B03：内部节点锚定的**已声明代价**（CAMERA-03-B） ——
  //
  // 伴轨偏移在节点附近收敛到停靠几何，于是镜头不再"紧贴瞬时切向"。
  // 代价是少数航段的巡航视线误差与出发残余小幅上升（最坏 +12.2%，绝对值 +0.89°）。
  // 这不是缺陷，是连续性修复的必要代价：同一批航段上单帧位移比从 47× 降到 6×。
  //
  // 每一条都带上界；`camera-history-baseline` 的 H-03 同时判
  // 「已声明」与「未超界」与「确实发生」。
  // —— B03 的三条 value 声明在 R1-06 之后**不再复现**（已移出声明表） ——
  //
  // `L03:maxLookErrorCruiseDeg`、`L13:maxAngularSpeedDeg`、`L41:introResidualDeg`。
  // 22° 弦角上限第一次真正生效之后，这三处都**变好**了（实测：L03 77.84°→11.00°、
  // L13 78.11°→67.57°、L41 出发残余 11.58°→1.09°），于是「变差」这条观测消失，
  // 按「声明了必须真的发生」的规则移出。B03 的代价记录仍留在
  // `docs/reports/M01-CAMERA-03-B.md` §5。

  // —— C03：**时间预算**改动的已声明代价（CAMERA-03-C） ——
  //
  // 出发预算按四元数（含滚转）、抵达预算从融合起点的空间位置量起、两端各加收尾
  // 窗口——三条一起改掉了每一条航段的融合窗口与时长。代价是若干锚点变差，
  // 以及 8 条判据由 pass 转 fail。逐条列在这里，报告 §11.3 给出解释强度：
  //
  // - 绝大多数是「量测点跟着窗口移动」+「该段本就 `capped`」；
  // - **2 条未解释**（`L09 maxLookErrorCruiseDeg`、`L20 introResidualDeg`），
  //   已写入报告 §12.1 的未关闭项，并作为 `CAMERA_03_C_BLOCKED` 的理由之一。
  //
  // `maxRelative` 一律取实测相对涨幅（向上取整到 1%），不做「永久豁免」。
  { leg: 'L02', key: 'maxAngularSpeedDeg', kind: 'value', reason: '时长延长后角速度贴顶（限速器持续饱和）', authorization: 'M01-CAMERA-03-C §11.3', maxRelative: 0.17 },
  { leg: 'L07', key: 'maxAngularSpeedDeg', kind: 'value', reason: '同上', authorization: 'M01-CAMERA-03-C §11.3', maxRelative: 0.04 },
  { leg: 'L08', key: 'maxAngularSpeedDeg', kind: 'value', reason: '同上', authorization: 'M01-CAMERA-03-C §11.3', maxRelative: 0.1 },
  { leg: 'L16', key: 'maxAngularSpeedDeg', kind: 'value', reason: '同上', authorization: 'M01-CAMERA-03-C §11.3', maxRelative: 0.04 },
  { leg: 'L21', key: 'maxAngularSpeedDeg', kind: 'value', reason: '同上', authorization: 'M01-CAMERA-03-C §11.3', maxRelative: 0.02 },
  { leg: 'L22', key: 'maxAngularSpeedDeg', kind: 'value', reason: '同上', authorization: 'M01-CAMERA-03-C §11.3', maxRelative: 0.1 },
  { leg: 'L35', key: 'maxAngularSpeedDeg', kind: 'value', reason: '同上', authorization: 'M01-CAMERA-03-C §11.3', maxRelative: 0.09 },
  { leg: 'L09', key: 'maxLookErrorCruiseDeg', kind: 'value', reason: '【未解释】该段巡航窗口从 0.07–0.40 扩到 0.04–0.62，新纳入区间误差 79.76°；成因未定，见报告 §12.1', authorization: 'M01-CAMERA-03-C §11.3（BLOCKED 依据）', maxRelative: 32 },
  { leg: 'L20', key: 'introResidualDeg', kind: 'value', reason: '【未解释】出发残余 4.89°→72.68°；成因未定，见报告 §12.1', authorization: 'M01-CAMERA-03-C §11.3（BLOCKED 依据）', maxRelative: 14 },
  // `L27:introResidualDeg` 与 `L33:introResidualDeg` 同样在 R1-06 之后**变好**并移出：
  // 实测 L27 0.591°→0.333°、L33 12.678°→0.288°（弦角限幅把出发帧的前视收近，
  // 出发残余反而降下来）。
  { leg: 'L37', key: 'introResidualDeg', kind: 'value', reason: '出发残余 75.66°→149.54°（该段 capped，出发预算被 introMax 截断）；R1-06 弦角限幅后升到 158.45°（+109.41%）', authorization: 'M01-CAMERA-03-C §11.3 → C-R1 §7', maxRelative: 1.10 },
  { leg: 'L38', key: 'introResidualDeg', kind: 'value', reason: '同上：58.80°→148.52°', authorization: 'M01-CAMERA-03-C §11.3', maxRelative: 1.53 },
  { leg: 'L40', key: 'introResidualDeg', kind: 'value', reason: '同上：9.55°→36.27°', authorization: 'M01-CAMERA-03-C §11.3', maxRelative: 2.8 },
  { leg: 'L42', key: 'introResidualDeg', kind: 'value', reason: '同上：15.54°→39.17°', authorization: 'M01-CAMERA-03-C §11.3', maxRelative: 1.53 },
  { leg: 'L42', key: 'maxLookErrorCruiseDeg', kind: 'value', reason: '同上：15.54°→39.17°', authorization: 'M01-CAMERA-03-C §11.3', maxRelative: 1.53 },
  // —— C03 的 3 条 outcome 声明在 R1-06 之后**不再复现**（已移出声明表） ——
  //
  // 规则是「声明了必须真的发生」。R1-06 修掉 `limitChord` 的量纲混用之后，
  // 22° 弦角上限第一次真的生效，这三条观测都消失了：
  //
  // - `L03:#3`（C03 窗口变化后峰值 52.11°）：弦角限幅后该段峰值为 **11.00°**，判据转 pass；
  // - `L09:#5`（超预算持续时长）：限幅后归零，判据转 pass；
  // - `L20:#8`（出发残余 72.68°）：限幅后 **8.75°**，判据转 pass
  //   ——这正是 R1-05 要求解释的那处回归，修好后它连「例外」都不需要了。
  //
  // 它们记录的 C 阶段代价仍留在 `docs/reports/M01-CAMERA-03-C.md` §12.1；
  // 移出声明表是为了不留下「永久豁免」的死条目。

  { leg: 'L09', key: '#3', kind: 'outcome', to: 'fail', reason: '弦角限幅后仍为 38.46°（C 阶段是 79.76°，R1-06 修掉量纲混用后减半但仍超 30°）', authorization: 'M01-CAMERA-03-C §11.3 → C-R1 §5' },
  { leg: 'L40', key: '#8', kind: 'outcome', to: 'fail', reason: '出发残余 36.27°（该段 capped）', authorization: 'M01-CAMERA-03-C §11.3' },
  { leg: 'L42', key: '#3', kind: 'outcome', to: 'fail', reason: '该段 capped，峰值 39.17°', authorization: 'M01-CAMERA-03-C §11.3' },
  { leg: 'L42', key: '#4', kind: 'outcome', to: 'fail', reason: '同上（均值 36.10°）', authorization: 'M01-CAMERA-03-C §11.3' },
  { leg: 'L42', key: '#8', kind: 'outcome', to: 'fail', reason: '同上（出发残余 39.17°）', authorization: 'M01-CAMERA-03-C §11.3' },
  // —— R1-06：22° 弦角上限**首次真正生效**的实测代价（CAMERA-03-C-R1） ——
  //
  // `limitChord` 的量纲混用让这道上限在 42 条航段上一次都没生效（见报告 §5）。
  // 修好之后，急弯段的前视被压到「弦角 = 22°」处，视线的稳态偏差变小、
  // 但**跟得上**的难度变大：目标更近 ⇒ 方向随位置变化更快 ⇒ 阻尼滞后的
  // 视线误差峰值反而上升。
  //
  // 归因证据（同一批轨迹、只切 `maxChord` 一个开关）：
  // 关闭上限时 L04 128.39° / L17 71.96° / L19 74.63° / L23 71.74°，
  // 打开上限后 143.82° / 115.76° / 119.45° / 114.32°；
  // 同一开关下 L03 77.84°→11.00°、L09 79.76°→38.46°、L20 出发残余
  // 72.68°→8.75°（两处回归由此修好）。**一换一，不是净改善。**
  //
  // 每条的 `maxRelative` 都是实测涨幅向上取整到 1%，不做永久豁免。
  // 这 31 条不是「已批准的产品取舍」，而是「本阶段没权限裁决、先如实记账」，
  // 见报告 §POLICY 的待裁决事项。
  { leg: 'L04', key: 'maxLookErrorCruiseDeg', kind: 'value', reason: '22° 弦角上限首次真正生效（R1-06 修掉量纲混用）后前视缩短，该锚点变差 7.87%', authorization: 'M01-CAMERA-03-C-R1 §7（上限生效的实测代价）', maxRelative: 0.08 },
  { leg: 'L05', key: 'maxLookErrorCruiseDeg', kind: 'value', reason: '22° 弦角上限首次真正生效（R1-06 修掉量纲混用）后前视缩短，该锚点变差 5.67%', authorization: 'M01-CAMERA-03-C-R1 §7（上限生效的实测代价）', maxRelative: 0.06 },
  { leg: 'L06', key: 'maxLookErrorCruiseDeg', kind: 'value', reason: '22° 弦角上限首次真正生效（R1-06 修掉量纲混用）后前视缩短，该锚点变差 4.76%', authorization: 'M01-CAMERA-03-C-R1 §7（上限生效的实测代价）', maxRelative: 0.05 },
  { leg: 'L10', key: 'maxLookErrorCruiseDeg', kind: 'value', reason: '22° 弦角上限首次真正生效（R1-06 修掉量纲混用）后前视缩短，该锚点变差 9.09%', authorization: 'M01-CAMERA-03-C-R1 §7（上限生效的实测代价）', maxRelative: 0.10 },
  { leg: 'L11', key: 'maxLookErrorCruiseDeg', kind: 'value', reason: '22° 弦角上限首次真正生效（R1-06 修掉量纲混用）后前视缩短，该锚点变差 6.58%', authorization: 'M01-CAMERA-03-C-R1 §7（上限生效的实测代价）', maxRelative: 0.07 },
  { leg: 'L12', key: 'maxLookErrorCruiseDeg', kind: 'value', reason: '22° 弦角上限首次真正生效（R1-06 修掉量纲混用）后前视缩短，该锚点变差 5.91%', authorization: 'M01-CAMERA-03-C-R1 §7（上限生效的实测代价）', maxRelative: 0.06 },
  { leg: 'L16', key: 'introResidualDeg', kind: 'value', reason: '22° 弦角上限首次真正生效（R1-06 修掉量纲混用）后前视缩短，该锚点变差 103.51%', authorization: 'M01-CAMERA-03-C-R1 §7（上限生效的实测代价）', maxRelative: 1.04 },
  { leg: 'L17', key: 'introResidualDeg', kind: 'value', reason: '22° 弦角上限首次真正生效（R1-06 修掉量纲混用）后前视缩短，该锚点变差 52.39%', authorization: 'M01-CAMERA-03-C-R1 §7（上限生效的实测代价）', maxRelative: 0.53 },
  { leg: 'L17', key: 'maxLookErrorCruiseDeg', kind: 'value', reason: '22° 弦角上限首次真正生效（R1-06 修掉量纲混用）后前视缩短，该锚点变差 8.41%', authorization: 'M01-CAMERA-03-C-R1 §7（上限生效的实测代价）', maxRelative: 0.09 },
  { leg: 'L18', key: 'introResidualDeg', kind: 'value', reason: '22° 弦角上限首次真正生效（R1-06 修掉量纲混用）后前视缩短，该锚点变差 43.64%', authorization: 'M01-CAMERA-03-C-R1 §7（上限生效的实测代价）', maxRelative: 0.44 },
  { leg: 'L19', key: 'introResidualDeg', kind: 'value', reason: '22° 弦角上限首次真正生效（R1-06 修掉量纲混用）后前视缩短，该锚点变差 10.40%', authorization: 'M01-CAMERA-03-C-R1 §7（上限生效的实测代价）', maxRelative: 0.11 },
  { leg: 'L19', key: 'maxLookErrorCruiseDeg', kind: 'value', reason: '22° 弦角上限首次真正生效（R1-06 修掉量纲混用）后前视缩短，该锚点变差 19.93%', authorization: 'M01-CAMERA-03-C-R1 §7（上限生效的实测代价）', maxRelative: 0.20 },
  { leg: 'L20', key: 'maxLookErrorCruiseDeg', kind: 'value', reason: '22° 弦角上限首次真正生效（R1-06 修掉量纲混用）后前视缩短，该锚点变差 8.55%', authorization: 'M01-CAMERA-03-C-R1 §7（上限生效的实测代价）', maxRelative: 0.09 },
  { leg: 'L23', key: 'maxLookErrorCruiseDeg', kind: 'value', reason: '22° 弦角上限首次真正生效（R1-06 修掉量纲混用）后前视缩短，该锚点变差 9.94%', authorization: 'M01-CAMERA-03-C-R1 §7（上限生效的实测代价）', maxRelative: 0.10 },
  { leg: 'L24', key: 'maxLookErrorCruiseDeg', kind: 'value', reason: '22° 弦角上限首次真正生效（R1-06 修掉量纲混用）后前视缩短，该锚点变差 6.38%', authorization: 'M01-CAMERA-03-C-R1 §7（上限生效的实测代价）', maxRelative: 0.07 },
  { leg: 'L25', key: 'maxLookErrorCruiseDeg', kind: 'value', reason: '22° 弦角上限首次真正生效（R1-06 修掉量纲混用）后前视缩短，该锚点变差 3.45%', authorization: 'M01-CAMERA-03-C-R1 §7（上限生效的实测代价）', maxRelative: 0.04 },
  { leg: 'L26', key: 'maxLookErrorCruiseDeg', kind: 'value', reason: '22° 弦角上限首次真正生效（R1-06 修掉量纲混用）后前视缩短，该锚点变差 4.48%', authorization: 'M01-CAMERA-03-C-R1 §7（上限生效的实测代价）', maxRelative: 0.05 },
  { leg: 'L27', key: 'maxLookErrorCruiseDeg', kind: 'value', reason: '22° 弦角上限首次真正生效（R1-06 修掉量纲混用）后前视缩短，该锚点变差 9.07%', authorization: 'M01-CAMERA-03-C-R1 §7（上限生效的实测代价）', maxRelative: 0.10 },
  { leg: 'L30', key: 'introResidualDeg', kind: 'value', reason: '22° 弦角上限首次真正生效（R1-06 修掉量纲混用）后前视缩短，该锚点变差 122.42%', authorization: 'M01-CAMERA-03-C-R1 §7（上限生效的实测代价）', maxRelative: 1.23 },
  { leg: 'L30', key: 'maxLookErrorCruiseDeg', kind: 'value', reason: '22° 弦角上限首次真正生效（R1-06 修掉量纲混用）后前视缩短，该锚点变差 7.11%', authorization: 'M01-CAMERA-03-C-R1 §7（上限生效的实测代价）', maxRelative: 0.08 },
  { leg: 'L31', key: 'introResidualDeg', kind: 'value', reason: '22° 弦角上限首次真正生效（R1-06 修掉量纲混用）后前视缩短，该锚点变差 0.36%', authorization: 'M01-CAMERA-03-C-R1 §7（上限生效的实测代价）', maxRelative: 0.01 },
  { leg: 'L31', key: 'maxLookErrorCruiseDeg', kind: 'value', reason: '22° 弦角上限首次真正生效（R1-06 修掉量纲混用）后前视缩短，该锚点变差 3.09%', authorization: 'M01-CAMERA-03-C-R1 §7（上限生效的实测代价）', maxRelative: 0.04 },
  { leg: 'L32', key: 'maxLookErrorCruiseDeg', kind: 'value', reason: '22° 弦角上限首次真正生效（R1-06 修掉量纲混用）后前视缩短，该锚点变差 2.91%', authorization: 'M01-CAMERA-03-C-R1 §7（上限生效的实测代价）', maxRelative: 0.03 },
  { leg: 'L33', key: 'maxLookErrorCruiseDeg', kind: 'value', reason: '22° 弦角上限首次真正生效（R1-06 修掉量纲混用）后前视缩短，该锚点变差 9.12%', authorization: 'M01-CAMERA-03-C-R1 §7（上限生效的实测代价）', maxRelative: 0.10 },
  { leg: 'L34', key: 'maxLookErrorCruiseDeg', kind: 'value', reason: '22° 弦角上限首次真正生效（R1-06 修掉量纲混用）后前视缩短，该锚点变差 8.18%', authorization: 'M01-CAMERA-03-C-R1 §7（上限生效的实测代价）', maxRelative: 0.09 },
  { leg: 'L37', key: 'maxLookErrorCruiseDeg', kind: 'value', reason: '22° 弦角上限首次真正生效（R1-06 修掉量纲混用）后前视缩短，该锚点变差 1.02%', authorization: 'M01-CAMERA-03-C-R1 §7（上限生效的实测代价）', maxRelative: 0.02 },
  { leg: 'L38', key: 'maxLookErrorCruiseDeg', kind: 'value', reason: '22° 弦角上限首次真正生效（R1-06 修掉量纲混用）后前视缩短，该锚点变差 2.64%', authorization: 'M01-CAMERA-03-C-R1 §7（上限生效的实测代价）', maxRelative: 0.03 },
  { leg: 'L39', key: 'introResidualDeg', kind: 'value', reason: '22° 弦角上限首次真正生效（R1-06 修掉量纲混用）后前视缩短，该锚点变差 12.44%', authorization: 'M01-CAMERA-03-C-R1 §7（上限生效的实测代价）', maxRelative: 0.13 },
  { leg: 'L39', key: 'maxLookErrorCruiseDeg', kind: 'value', reason: '22° 弦角上限首次真正生效（R1-06 修掉量纲混用）后前视缩短，该锚点变差 4.35%', authorization: 'M01-CAMERA-03-C-R1 §7（上限生效的实测代价）', maxRelative: 0.05 },
  { leg: 'L40', key: 'maxLookErrorCruiseDeg', kind: 'value', reason: '22° 弦角上限首次真正生效（R1-06 修掉量纲混用）后前视缩短，该锚点变差 4.18%', authorization: 'M01-CAMERA-03-C-R1 §7（上限生效的实测代价）', maxRelative: 0.05 },
  { leg: 'L41', key: 'maxLookErrorCruiseDeg', kind: 'value', reason: '22° 弦角上限首次真正生效（R1-06 修掉量纲混用）后前视缩短，该锚点变差 4.15%', authorization: 'M01-CAMERA-03-C-R1 §7（上限生效的实测代价）', maxRelative: 0.05 },

];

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
