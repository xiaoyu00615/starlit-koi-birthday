# M01-CAMERA-03-C-R2｜运动规划收口与独立镜头路径原型

- 仓库：`xiaoyu00615/starlit-koi-birthday`
- 父提交：`eb90023fc63ddc7fa62333a963bd03d7acaa588f`（分支 `fix/m01-camera-03-c-r2-visual-motion`）
- `main`：`e7193fc2c90cdd343f7911723cf5e3f55c428998`（**未合并、未触碰**）
- 阶段结论：**`CAMERA_03_C_R2_VISUAL_PROTOTYPE_READY`**（附 §7.4 未完成项清单）
- 本轮**不是** M01 最终验收通过：正式默认策略、正式伴轨参数、正式速度预算均未改。

---

## 0 阶段决定与一句话结论

C-R1 的「只剩产品参数决策」**不成立**，本轮把它推翻了三次：

1. **41 条 `#14` 红不是加速度超标，也不是 0.29 半径的折角**——是 three 的**弧长查找表插值**。
   `‖dR/du‖` 在 320 格下摆动 **+107.4%**，加密到 32768 格收敛到 **`totalLength` = 148.92956**（残差 0.072%）。
   可见星轨本身是**光滑的**：一阶导连续、无尖点（`fortune` 有一个曲率近奇点，见 §5-①）。
2. **残余红是判据自身的采样误差**，不是运动缺陷：高分辨率下 42 条腿的 `Δv` 都随 `Δt` 等比缩小、
   `a` 收敛（240→960 fps 差 1.5%）。`#14` 是「最大值统计量在 4 档帧率上的收敛性」，
   对任何有尖峰的平滑轨迹都不可能 ≤10%——**它不能当发散检测器用**，但它照原样保留。
3. **镜头路径可以独立重画，不必动星辰**：G4 / G5 在可见星轨一个点都不改的前提下，
   把路径的步长抖动从 G2 的 **17–63×** 压到 **1.002–1.013×**，并消除了 G2 沿 `q` 的**驻留点**。

四项工程缺陷（E01–E04）已修，且各有行为断言与负对照。

另外两处**自我更正**（都是本报告初稿写错、后来量出来的）：

- **本轮零回归**：父提交与本轮在四个失败套件上是**同样 44 条、逐字节相同的消息**（§5.4）。
  初稿写的「新增 L42 回归」已撤回。
- **`F39`–`F42` 没有仓库内定义**：按任务内容落位到 E01–E04 四个结论，四枚全部 `KILLED`（§7.3）。
  若外部清单指的不是这四件事，这份落位要重做。

---

## 1 固定基线

| 项 | 值 |
| --- | --- |
| 父 SHA | `eb90023fc63ddc7fa62333a963bd03d7acaa588f` |
| 工作分支 | `fix/m01-camera-03-c-r2-visual-motion` |
| `main` | `e7193fc2c90cdd343f7911723cf5e3f55c428998`（未合并） |
| 基准种子 | `20260421`（`BASELINE_SEED`） |
| 航线 | 7 节点 42 条有向航段，可见星轨总长 148.92956 u |
| 证据目录 | `docs/evidence/m01-camera-03/c-r2/` |

历史证据目录（`docs/evidence/m01-camera-03/` 下 C / C-R1 子目录）**只读**：本轮未删除、未重采。

---

## 2 参数实验（研发授权，非产品配置）

### 2.1 新增真正独立的 `maxDuration`（§2-B）

`MotionPlanExperiment` 新增 `maxDurationSeconds?: number`：

```ts
const absoluteCeiling = typeof experiment.maxDurationSeconds === 'number' && experiment.maxDurationSeconds > 0
  ? experiment.maxDurationSeconds : null;
const ceiling = absoluteCeiling ?? (experiment.ceiling === 'extended' ? Math.min(base * 12, 40) : durationCeiling(base));
```

它与 `baseDuration` 是**两个自由度**：`baseDuration` 改几何基线并把 `2.5×base` 一起抬高，
`maxDurationSeconds` **只封顶、不乘 base**。C-R1 用 `baseDuration` 顶替绝对上限的做法在这里不成立。

### 2.2 弧长分辨率（§2-A 的隐藏前置条件）

`arcLengthDivisions` 是既有 tuning 参数（默认 320）。本轮的量测说明它不是「画质参数」而是
**运动学参数**：它决定 `‖dR/du‖` 是否均匀。默认值**未改**（改它会让全部历史基线漂移），
但新增 `src/engine/orbit/ArcTable.ts` 作为独立高分辨率取点器，供候选与诊断使用。

### 2.3 本轮**未做**的实验（如实列出）

- 22° / 30° / 40° 弦角隔离实验：未做。
- 速度预算 50（首选）/ 40 / 60 / 80：未做——原型阶段没有接速度预算（候选只提供几何）。
- 曲率自适应前视下限、连续方向场：未做（G5 的前视弦是它的**替代验证**，不是同一件东西）。

---

## 3 四项工程缺陷（E01–E04）

| 编号 | 根因 | 修法 | 证据 |
| --- | --- | --- | --- |
| **E01** | `buildPlannedMapping` 把 `w = max(1/vMax, (dθ/ds)/ω)`（单位 **s/m**）按 `Σ w·(1/count)` 累积，等于把「每米要多久」当成「每步要多久」：量纲错、分布错、口径错（只吃方向角不吃四元数） | `integrateFramesDetailed` 在**同一循环**里同时产出积分与逐区间秒数；`buildPlannedMapping(analysis)` 只对 `intervals.seconds` 做累积归一化 | 解析夹具 `P(q)=(100q²,0,0)`：`progressAt(0.5)=0.7071`（`√0.5`），旧口径给 0.5；`meanDensity` 与 `demand.requiredSeconds` 同源同值 |
| **E02** | `POINTWISE_RELATIVE_CAP` 用 `v·(dθ/ds)/ω`，**逐字等于** `dθ/dt/ω`，即角速度判据 ÷ ω，两条判据永远同结论 | 改成 `v(本站)/v_ref(同一弧长比例站位)`；`SpeedReference{match:'arc-fraction', arc, speed}` + 二分插值 | 负对照：角速度 `satisfied=true`、相对速度 `2×` 不满足——**两判据给出不同结论**；无参考时标 `applicable=false` 且**不参与裁决** |
| **E03** | ⑥ 守卫量的是 ⑤ 之后的 `out` 与终点夹角 ⇒ ⑤ 已转过 `ω·Δt`，⑥ 必放行 ⇒ 一帧总转角 `2×ω·Δt` | ⑥ 与抵达分支都改用量**帧前姿态**：`neededFromFrameStart = quaternionAngleStable(beforeLimit, endQuaternion)`；`settling/exhausted` 由 `ARRIVAL_TAIL_MAX_SECONDS = 0.5` 推进 | 42 腿逐帧 `maxBudgetOverrunRad = 0`；`L37 + baseDuration 0.1` 实测残差 68.90° 每帧降 1.585°（=一帧预算 1.66/60），第 44 帧 `exhausted`，`completeArrival()` 可收尾，**不触发抵达事件** |
| **E04** | 几何层用前视方向差分就自称 `VERIFIED_FEASIBLE` | 三层：`geometry`（最多 `ESTIMATED`）/ `controller`（`confirmControllerExecution` 真跑控制器，`planSignature` 比对计划自身配置）/ `browser`（永不升级可行性） | 篡改计划 ⇒ `reproducible=false`；短时长不可行 ⇒ 不报已验证；`planSignature(V2) ≠ planSignature(V4)` |

`EPS_SNAP_RAD = 1e-6 rad`、`maxTurnRate = 1.66 rad/s` **均保留未改**。

---

## 4 独立镜头路径候选（G2 / G4 / G5）

模块：`src/engine/camera/CameraPathCandidates.ts`（纯空间函数，不含速度、不读时钟）。

| 候选 | 路径 | 前视 | 可见星轨 |
| --- | --- | --- | --- |
| G2（对照） | 金轨 + 伴轨偏移（现状） | 瞬时切向 | 不变 |
| **G4** | 在 G2 采样点上重建**等弧长 centripetal 样条**（控制点 6 u） | 样条切向 | **不变** |
| **G5** | 路径同 G4 | **前视弦**（看向前方 7.5 u，偏离上限 25°） | **不变** |

契约（`tests/engine/camera-c-r2-candidates.test.ts`，7 条全绿）：

- `q=0` / `q=1` 与出发真实位姿、抵达构图的误差 **0**（42 腿 × 3 候选，实测 `worstStart = worstEnd = 0`）；
- `railAt(q)` 三个候选逐点相同（1e-12）——**可见星轨一点没动**；构建候选不修改 `plan`（总长 / 锚点 / 曲线引用全不变）；
- 内部节点不停靠：G4/G5 沿 `q` 的最小步长 ≥ 中位步长的 5%；
- G4 的前视与路径切向夹角 ≤ 0.013°（它就是切向），G5 为 25.2°–25.3°（确实是另一个场）。

### 4.1 实测对比（§6 代表航线）

步长抖动（`max/min`，只在有效步长上取，1.0 = 完美等弧长）：

| 航段 | G2 | G4 | G5 |
| --- | --- | --- | --- |
| departure→encounter | 62.96 | 1.0045 | 1.0045 |
| encounter→departure | 42.42 | 1.0055 | 1.0055 |
| encounter→wish | 41.09 | 1.0031 | 1.0031 |
| wish→encounter | 17.18 | 1.0106 | 1.0106 |
| guardian→wish | 19.25 | 1.0133 | 1.0133 |
| departure→guardian（最长） | 31.86 | 1.0018 | 1.0018 |

前视转向密度（rad / 世界单位）与离星轨最大偏离（u）：

| 航段 | G2 密度 / 偏离 | G4 密度 / 偏离 | G5 密度 / 偏离 |
| --- | --- | --- | --- |
| departure→encounter | 0.65 / 7.53 | 1.55 / 7.21 | 1.57 / 7.21 |
| encounter→departure | 0.33 / 7.38 | 12.59 / 7.38 | 14.24 / 7.38 |
| encounter→wish | 2.95 / 9.87 | 1.88 / 7.89 | 1.90 / 7.89 |
| wish→encounter | 2.95 / 7.80 | 6.15 / 7.29 | 6.93 / 7.29 |
| guardian→wish | 3.02 / 7.43 | 3.22 / 7.48 | 3.51 / 7.48 |
| departure→guardian | 1.84 / 13.81 | 0.78 / 8.87 | 0.80 / 8.87 |

### 4.2 三个必须写清楚的结论

1. **G2 的「转向密度低」是假象**：G2 的前视取自**金轨切向**（`sample.tangent`），不是它自己那条抖动路径的切向。
   它的路径抖动被记在步长抖动上（17–63×），没有记在转向密度上。G4 把前视改成「路径切向」，
   于是同一段路径的抖动**暴露**在转向密度里（encounter→departure 由 0.33 → 12.59）。
   这不是 G4 变差，是**两个统计量换了口径**——C-R1 报告把它读成「候选更差」是错的。
2. **G5 不比 G4 更平**：G5 的路径与 G4 完全相同，差别只在前视方向场。G4 的切向场本来就是 C1，
   再加一个 25° 锥内的前视弦，峰值转向密度反而高 1%–13%。G5 真正改变的是**转向发生的时刻**
   （提前进弯）与**偏离上限**，这两点在数值上都没有「更平滑」的证据——**不包装成优点**。
   它是观感候选，交用户体验后决定。
3. **最短的 L07 两候选都保留发夹弯**：14.2 u 弧 / 20.4 u 路径，控制点只有 4 个。想压掉它就得
   继续放粗控制点，而 11 u 间距实测会让 centripetal Catmull-Rom **折回去**（切向在 0.076 u 内反转 108°）。
   所以 G5 的路径间距与 G4 一致，第二个自由度放在前视场上。

---

## 5 加速度根因：七类来源分离

诊断：`tests/engine/camera-c-r2-accel-rootcause.test.ts`（8 条，全绿）。
它**不替换**任何门禁：`camera-leg-matrix` 的 `#14` 与 `camera-c-r1-acceleration.test.ts` 原样保留。
它新增的是一条**空间诊断**：固定 `Δu = 3e-5`，问「这段弧实际走了多远」，而不是问「第 n 帧的差是多少」。

| # | 来源 | 结论 | 实测 |
| --- | --- | --- | --- |
| ① | 轨道曲线拼接 | **排除**（`fortune` 除外） | 5 个锚点左右极限 `‖dR/du‖` 比 0.999988–1.000091，切向夹角 ≤ 0.0559° |
| ② | 弧长查找表插值 | **主因** | 摆动 320 格 **+107.4%** → 8192 格 +17.1% → 32768 格 **+0.072%**；总长 148.92075 → 148.92956 |
| ③ | 切向计算 | ② 的二阶效应 | 同段同 `Δu`：粗表步长 `[143.3, 152.1, 179.1, 123.9, 132.7]`（摆动 1.446），高分辨率表 `[148.845 … 148.824]`（1.0006） |
| ④ | 伴轨偏移 | **排除** | 跳变帧 `offsetDelta` 逐帧摆幅 1.0537（<10%），量级 1e-5 |
| ⑤ | 接轨补偿 | **排除** | 跳变帧 `deviationDelta` 恒为 0 |
| ⑥ | 时间映射分段插值 | **排除** | 跳变帧 `eased` 增量相对差 0.00162（<1%） |
| ⑦ | 有限差分量测误差 | **残余 37 条红的唯一来源** | 32768 格下 42 腿 `Δv∝Δt`（240→960 比值 0.254–0.313），`a` 收敛（L01 1.015、L09 1.016、L41 1.11） |

### 5.1 跳变帧就在 LUT 格点上

`L37 guardian→departure`（960 fps）最大 `Δv = 14.2249`，出现在 `u = 0.446920`；
最近的弧长格点 `k = 106` 在 `u = 0.446804`，相距 **1.157e-4**，小于一帧的 `Δu = 3.626e-4`。
同一位置上，粗表给出 `143.3 → 179.1 → 123.9`（摆动 1.446），高分辨率表给出 `148.85 → 148.77`（1.0006）。

### 5.2 类型 B 的条数随分辨率崩塌

| 弧长分辨率 | 判为「导数发散」的腿数（42 条中） |
| --- | --- |
| 320（现状） | **31** |
| 8192 | 4 |
| 32768 | **1**（L19，`dv` 比值 1.03，属边界） |

### 5.3 `fortune` 的曲率近奇点（**真实缺陷，不掩盖**）

`u = 0.769864`（`fortune` 停靠参数）处左右极限 `‖dR/du‖` 为 138.65 / 130.01（比 0.9377），
而同一位置用 131072 格表也只到 130.0——**这不是表的问题**。参数空间实测
`|dP/dt|` 在 `t = 0.666667`（控制点）出现尖锐局部极小（32.9，邻域 47.3），
即 centripetal Catmull-Rom 在 157° 折角处造出了一个曲率半径远小于 0.29 的转点，
均匀弧长表无法分辨（该特征弧长 ~1.9e-4，32768 格的格子长 4.5e-3）。
**这就是 G4/G5 存在的理由**：不动星辰，只重画镜头自己的路径，绕开这个转点。

### 5.4 回归账：**本轮零回归**（并撤回本报告早先的一个错误说法）

本报告初稿写过「父提交 41 红 → 本轮 42 红，新增 `L42`」。**这条是错的**，已实测推翻：

用 `git worktree add /tmp/wt-parent eb90023` 在同一台机器上跑同样四个套件，得到

| 套件 | 父提交失败 | 本轮失败 |
| --- | --- | --- |
| `tests/engine/camera-leg-matrix.test.ts` | 41 | 41 |
| `tests/engine/camera-lookahead-continuity.test.ts` | 1 | 1 |
| `src/engine/camera/CameraComparison.test.ts` | 1 | 1 |
| `src/engine/camera/CameraOrientation.test.ts` | 1 | 1 |
| **合计** | **44** | **44** |

而且不只是条数相同：**44 条失败消息逐条逐字节相同**（`identical = 44`，`differing = 0`）。
证据：`docs/evidence/m01-camera-03/c-r2/gates/full-vitest-compare.json` + 两份原始日志
（`parent-4suites.log` / `full-vitest-current.log`，附 SHA-256）。

`L42 guardian→courage（反向）` 在父提交上**已经红**，消息也完全一样
（`#3 39.17° / #4 36.10° / #8 39.17°`）。它本轮仍然红，但它**不是** E03 造成的。

为什么会写错：E03 确实改变了出发 / 抵达窗口的转身预算，叙事上「所以回归变多」很顺，
但**顺的叙事不等于量过的事实**。C-R1 报告 §12.1 本来就登记过这 44 条
（`camera-leg-matrix` / `camera-lookahead-continuity` / `CameraOrientation` 预期红，
`CameraComparison` 基线红），本轮只是**原样继承**。修正后的说法：

- E01–E04 的修复**没有**让任何一条既有判据变红，也**没有**让任何一条变绿；
- 因此本轮不能拿「回归可控」当交付理由，交付理由只有 §3 的四项缺陷修复与 §6 的原型。

---

## 6 原型入口（可观看、可切换）

```text
docs/evidence/m01-camera-03/c-r2/camera-path-lab.html   ← 双击打开（JSON 已内联，不依赖网络）
docs/evidence/m01-camera-03/c-r2/paths.json             ← 同一份数据的机器可读版
docs/evidence/m01-camera-03/c-r2/lab-template.html      ← 模板（生成器替换 __PAYLOAD__）
```

生成器：`tests/node/camera-c-r2-prototype.test.ts`（走产品自己的 `createOrbitPlan` → `createOrbitLeg`
→ `createPathCandidate`，固定 `sourceSha` / 种子 / 生成时间）。重跑即重出，**且逐字节一致**：
`sourceSha` 与 `generatedAt` 都是常量（可用 `M01C3_PROTOTYPE_SHA` / `M01C3_PROTOTYPE_AT` 覆盖），
第一版取「HEAD + 当前时间」，结果每跑一次测试就改写已入库证据、报告里的哈希随即失效——已修。

功能：8 类代表航线 × G2/G4/G5 切换；播放 / 暂停 / 拖动 `q`；实时显示进度、时间、
瞬时速度（`|dP/dq|·ease'(raw)/T`，缓动反解而非近似）、前视转向率、离星轨距离；
右侧几何指标表 + 沿 `q` 的前视转向密度曲线。

真实浏览器验证：Playwright（chromium）打开 `file://`，`pageerror` / `console.error` 均为空；
截图 `01-lab-default.png`（G4 · departure→encounter）、`02-lab-g5-l20.png`（G5 · wish→encounter）、
`03-lab-g2-l20.png`（G2 · 同一段对照）。

**它不是产品入口**：没有挂进 `JourneyStage`，不进生产打包，不改变任何正式策略。

---

## 7 证据与门禁真实状态

### 7.1 本轮实际跑过的

| 项 | 结果 |
| --- | --- |
| `npm run typecheck`（app + node 两份） | **通过** |
| `tests/engine/camera-c-r2-defects.test.ts` | 18/18 通过 |
| `tests/engine/camera-c-r2-accel-rootcause.test.ts` | 8/8 通过 |
| `tests/engine/camera-c-r2-candidates.test.ts` | 7/7 通过 |
| `tests/engine/camera-motion-plan.test.ts` | 12/12 通过 |
| `tests/engine/camera-c-r1-arrival-guard.test.ts` | 5/5 通过 |
| `tests/node/camera-c-r2-prototype.test.ts` | 1/1 通过（并产出原型） |
| `npx vitest run`（全量） | 4 文件 / 44 条红 / 935 通过 / 979（§7.2） |
| 父提交同四套件对照（`worktree @ eb90023`） | 4 文件 / 44 条红，**消息逐字节相同**（§5.4、`gates/`） |
| `scripts/m01c3-mutation-probes.mjs`（47 枚，含 F39–F42） | 生产变异 37 枚咬住 36 / 未咬住 1（§7.3） |
| `npm run build`（= `typecheck` + `vite build`） | **通过**（163 模块，`dist` 产出正常） |
| `npm run lint`（eslint .） | **通过，0 告警** |
| `npm run evidence:check`（证据安全检查，CI 同款） | **通过**（扫描 1573 个文本文件，跳过 87 个二进制/超大文件） |
| `npm run test:e2e`（Playwright chromium） | **101 passed / 27 skipped / 0 failed**（5.2 min） |
| 真实浏览器位姿（`camera-poses.spec.ts` → `m01c3-browser-poses.mjs`） | `verdict = PASS`：6 张样本全部采到、`samplingSync` 全覆盖、`behaviorStatus.failures = []`、`findings = []` |
| Playwright 真实浏览器打开实验台 | 无 JS 错误，3 张截图 |

### 7.2 仍然是红的（**4 个文件 / 44 条**，与父提交**逐条相同**）

全量 `npx vitest run`：`Test Files 4 failed | 76 passed (80)`、`Tests 44 failed | 935 passed (979)`。

| 文件 | 条数 | 判据 | 与父提交 |
| --- | --- | --- | --- |
| `tests/engine/camera-leg-matrix.test.ts` | **41** | `#3 / #4 / #5 / #8 / #14`（`L22` 通过） | 同条、同消息 |
| `tests/engine/camera-lookahead-continuity.test.ts` | **1** | `L04 departure→fortune q=0.576`：目标方向一步 15.13° ⇒ 需 1.44 u/s（下限 1.5），差 0.06 u/s | 同条、同消息 |
| `src/engine/camera/CameraComparison.test.ts` | **1** | 「分段穿越（C）」`maxLookErrorCruiseDeg = 39.2°`（门槛 30°）——**C-R1 登记过的基线红** | 同条、同消息 |
| `src/engine/camera/CameraOrientation.test.ts` | **1** | 「连续弯道」`turnRatio = 0.64957`（门槛 0.65，**差 5.7e-4**） | 同条、同消息 |

三条必须说清的：

1. **它们本轮一条都没修，也一条都没变坏**（§5.4 的逐字节对照）。所以它们既不支持
   「本轮通过」，也不构成「本轮回归」。
2. `#14` 的 41 条按 §5 的结论是**判据自身的采样误差**，但那**不是**放行理由：
   判据原样保留、原样红着。它的口径问题要由独立决策处理，不能由本轮自行改写。
3. `turnRatio` 差 5.7e-4 与 `#14` 的 41 条一样，都指向同一件产品参数问题：
   **出发 / 抵达窗口的转身预算不够**。本轮只把「一帧花两次」的假预算拆掉，
   没有加预算——加预算属于 §2 的参数决策，本轮不做。

**没有把任何一条标成「预期 RED」来宣称验收完成。**

### 7.3 47 枚探针（43 枚重跑 + 4 枚新增）与 F39–F42

`M01C3_PROBE_OUT=docs/evidence/m01-camera-03/c-r2/probes node scripts/m01c3-mutation-probes.mjs`
（C-R1 的 43 枚**本轮全部重跑**，结果累加写进本轮目录，历史目录 `docs/evidence/m01-camera-03/c-r1/probes/`
与 `red/probes/` 一个字节都没动）：

| 状态 | 枚数 | 说明 |
| --- | --- | --- |
| `KILLED` | **36** | 注入后至少一条用例变红 / 判据分布变化 |
| `SURVIVED` | **1** | `C-06`，见下方 |
| `NO_OP` | 2 | 变异与现写法等价，无从注入（附 grep 为证） |
| `NOT_APPLICABLE` | 3 | 被变异的符号已不存在（附 grep 为证） |
| `EQUIVALENT_MUTANT` | 1 | `M-17`，触发条件已被结构性删除 |
| `POLICY_PENDING` / `DEFERRED_TO_GREEN` | 1 / 1 | 依赖未冻结策略 / 依赖未实施任务 |
| `CONFIG_EXPERIMENT` | 2 | 只改测试配置，**不计入**判别力 |
| **生产变异** | **37** | 咬住 **36** / 未咬住 **1**，还原哈希全部一致 |

重跑本身抓到**四个真实问题**（都已修，不是记成「历史结论仍然有效」就完事）：

1. **`C-02` / `C-03` / `R1-NC2` / `R1-NC5` 首次全部 `PATCH_MISS`**：E01（积分改成逐区间秒数）、
   E02（返回值加了 `reference`）、E04（可行性分层拆两支）、§2-B（`planned` 表达式改写）
   把这四枚的 `from` 锚点挪走了。`PATCH_MISS` 是**执行错误**，不是「变异被杀死」——
   留在台账里等于用假结论掩盖探针失效。四枚已按新落点重定位，重跑后全部 `KILLED`
   （分别咬住 10 / 2 / 4 / 1 条用例）。
2. **`C-06` 从 `KILLED` 变成 `SURVIVED`**，且是**结构性补偿**而非判据失效：
   手动打补丁 `outroEnd = 1` 后 `camera-arrival-settle` 仍 4/4 全绿——`raw = 1` 那一帧的融合
   参数本来就到 1，⑤ 的输出已经是终点构图，残差恒 0。E03 之后这个变异**不再制造违例**。
   台账保留 `SURVIVED`，不把判据改成能咬住它，也不删这一枚。
   同类缺陷（预算外补转）的判别力现在由 `F41` 提供。
3. **`summary.json` 的 `statusCounts` 在分批执行时只统计本批**：补跑 4 枚后台账写成
   「47 枚里 KILLED=4」。已修为按**合并后**的台账计数，并加 `productionMutants` 字段。
4. `_run.stdout.txt` 保留整批原始控制台输出（含每枚的「新增失败 / 判据变化 / 还原」三列）。

**编号口径先声明**：任务书写「补充针对 F39—F42 的有效负对照」，但 `F39`–`F42` 在本仓库
**没有任何编号定义**——`git grep -nE "F3[9]|F4[0-2]" -- docs scripts src tests` 只命中本报告与本次新增
的探针定义，历史探针是 `M-xx` / `C-xx` / `R1-NCx` 三套，没有 `F` 前缀。所以按任务的**内容**
（「有效负对照」）落位到本轮真正要证明的四个结论上，一位一枚：E01 映射口径、E02 相对速度站位、
E03 末帧预算、E04 可行性分层。**若外部清单里 F39–F42 指的不是这四件事，这份落位需要重做**，
报告里据实写明而不是假装对齐。

四枚都注入**真实生产代码**、只改一处、跑一次、**原样还原并校验哈希**（`restored.ok = true`）：

| 探针 | 注入的错误 | 状态 | 咬住的用例 |
| --- | --- | --- | --- |
| `F39` | 把每步都算作同一份时间（映射退回「等 q 分配」，需求积分仍是对的） | **`KILLED`**（2 条） | `E01` 的「半程时间落在弧长中点」+「映射与需求积分同源」 |
| `F40` | `POINTWISE_RELATIVE_CAP` 取值退回 `v·(dθ/ds)/ω`（与角速度判据逐字相等） | **`KILLED`**（2 条） | `E02` 的「参考×2 ⇒ 比值 0.5」+「角速度合格而相对速度超限」 |
| `F41` | 抵达守卫改回量 ⑤ 之后的姿态（一帧预算可花两次） | **`KILLED`**（1 条） | `camera-c-r1-arrival-guard` 的 `R104-INFEASIBLE` 负对照 |
| `F42` | 几何层直接自称 `VERIFIED_FEASIBLE`（回到 R1 口径） | **`KILLED`**（1 条） | `E04` 的「几何确认最多给 ESTIMATED」 |

**必须如实说的一条**：`F41` 咬住的是**抵达守卫自己的负对照**，不是 `camera-c-r2-defects` 里
「42 条腿逐帧转角不越预算」那条断言——后者对这次注入 `newFailures = 0`、`tallyChanges = 0`。
原因不是判据缺口：E03 修好之后，42 条生产腿上抵达都落在合法预算内、`snap.allowed` 恒真，
于是「量帧前姿态」与「量 ⑤ 之后姿态」给出**同一个结果**——该注入在生产腿上**等价**，
只在「拒绝抵达」的场景可观测。判别力由 `R104-INFEASIBLE` 提供，这一点不夸大。

原始记录：`docs/evidence/m01-camera-03/c-r2/probes/F39.json` … `F42.json`（含补丁、命令、退出码、
失败用例名、还原哈希）。

### 7.4 未完成项（交付的完整性要求它被写出来）

1. **完整 42 腿 × 多种子回归未跑**：候选只在 §6 的 8 条代表航线上做了对照。
2. **速度预算 50/40/60/80 对照未做**（§2-D）——原型阶段候选只提供几何，不接速度预算。
3. **22° / 30° / 40° 弦角隔离与曲率自适应前视下限未做**（§2.3）。
4. **`maxDurationSeconds` 只加了自由度、没跑 8/10/12 s 的对照**（§2-B）。
5. **`arcLengthDivisions` 默认值未改**：它是运动学参数，改了会让全部历史基线漂移，
   应作为独立决策（建议值 32768，代价是每份计划多 32k 次 `getPoint` ≈ 6 ms、262 KB 表）。
6. **`#14` 与 `turnRatio` 的口径问题未裁决**：本轮只证明它们量的是什么，不改写它们。

### 7.5 证据清单

```text
docs/evidence/m01-camera-03/c-r2/
  paths.json                 1,273,796 B，8 段 × 3 候选 × 241 采样点（全精度）
  camera-path-lab.html       598,787 B，自包含实验台（内联同一份数据的紧凑版）
  lab-template.html          模板
  01-lab-default.png         G4 · departure→encounter
  02-lab-g5-l20.png          G5 · wish→encounter（反向）
  03-lab-g2-l20.png          G2 · 同一段对照
  gates/full-vitest-current.log     本轮全量 vitest 原始输出（44 红 / 935 通过）
  gates/parent-4suites.log          父提交 eb90023 同四套件原始输出（44 红，逐条相同）
  gates/full-vitest-compare.json    逐条对照（identical=44 / differing=0）+ 两份日志 SHA-256
  browser/playwright-results.json   真实浏览器位姿采样的 Playwright JSON 报告（482,559 B）
  browser/poses/*.json              展开后的逐帧原始位姿（6 张样本）
  browser/browser-pose-report.json  位姿判据结论（verdict = PASS）
  04-lab-regenerated.png    重生成原型后的真实浏览器截图（key→slug 之后）
  probes/summary.json               47 枚探针总表（含 `statusCounts` / `productionMutants`）
  probes/table.md                   人读对照表
  probes/<ID>.json                  单枚完整记录（补丁 / 退出码 / 失败用例 / 还原哈希）
  probes/_baseline.*.report.json    探针基线（判「新增失败」用）
  probes/_run.stdout.txt            整批探针的原始控制台输出
  README.md                  目录说明与复算命令
```

### 7.7 CI（GitHub Actions）的真实记录

第一次推送（`e2424349`）**CI 就是红的**，失败在 `证据安全检查`（`npm run evidence:check`）：

```text
证据安全检查失败：8 处命中（只列位置，不显示原文）
  docs/evidence/m01-camera-03/c-r2/paths.json#$.legs[0].key:-  credential-field
  ...（8 条腿各一处）
```

根因是**字段名**，不是内容：原型载荷里每条腿有一个字段就叫 `key`（值是 `"-"` 之类的短标识），
扫描器按「凭据字段」拦下。处理：字段改名 `key` → `slug`（生成器与载荷同改，模板不读这个字段），
重新生成原型后本地复扫通过。**没有把这条规则加白名单、也没有用脱敏版顶替原文件**——
扫描器是对的，命名该改。

复验：重生成后 Playwright 打开 `file://` 仍是 8 条航段、三条候选全部渲染、`pageerror` / `console.error`
均为空（截图 `04-lab-regenerated.png`）。

第二次推送（`859c796`）的 `Run #50` 逐步骤结论（GitHub API 直读）：

| 步骤 | 结论 |
| --- | --- |
| 安装依赖 / 类型检查 / ESLint | success |
| **证据安全检查** | **success**（修复生效） |
| **Vitest** | **failure** |
| 生产构建 / Playwright | skipped（被 Vitest 挡住） |

**Vitest 这一步是「继承来的红」，不是本轮引入的**：C-R1 的收尾运行（`Run #48`，`eb90023`）
同样在 `Vitest` 这一步失败，而它的 `证据安全检查` 是 success——也就是说本仓库的 CI
一直在 `npm run test` 上红着，因为 §7.2 那 44 条从来没有被修、也**没有**在 CI 里加白名单。
本轮不打算把它变绿：能让它变绿的两种做法（改判据口径 / 加预期红白名单）都被任务书禁止。

> 口径说明：本环境没有 GitHub token，`actions/jobs/{id}/logs` 需要认证，所以**没有**
> CI 侧的失败条数原文。因此「CI 上红的也是这 44 条」是从「同一份代码 + 同一个步骤 +
> 上一轮同一步失败」推出的判断，不是抄来的数字；本地复现数是 44 / 979，见 §7.2。
> 另：任何只改文档的推送都会重新触发 CI，并因同一个原因继续红。

### 7.8 原始哈希（SHA-256）

| 文件 | 字节 | SHA-256 |
| --- | --- | --- |
| `paths.json` | 1,273,796 | `412ac74cb75106b9b9fe3fe56fee1dbd9cecbf4dc33136e315c065fda3681dfe` |
| `camera-path-lab.html` | 598,787 | `a4223f957f7320fb7a8c90f77f28abf7a045aacdcec0ff874559d5e6a76b755a` |
| `gates/full-vitest-current.log` | 398,008 | `c39481a7c80f392a88d256874a2e2ab13cb3024a92a23c446f814b9a0dc33e48` |
| `gates/parent-4suites.log` | 191,827 | `6c46de608b7f310f122aa55035fec7375314bad58b94db2c00bd7d69ab0104d1` |
| `gates/full-vitest-compare.json` | 1,398 | `dfeb16521382eb4a60620bee502c818678cd9fe6f8bdb1581196a442f6339c0a` |
| `probes/summary.json` | 31,888 | `6adfdede3da867e37602e280aea4074be2084fa4bbf03ea9a1ae3f28e91b3f4b` |
| `browser/browser-pose-report.json` | 18,124 | `a66cc670b18c959d91dc1c63e900ea8f7097ece8b4605afe31b9689bac56db17` |
| `browser/playwright-results.json` | 482,559 | `874af0201d128d21862cc65501e6035f772b91582975ce05d6be060caa63dc81` |

固定量：父 SHA `eb90023fc63ddc7fa62333a963bd03d7acaa588f`、种子 `20260421`、
`maxTurnRate = 1.66 rad/s`、`EPS_SNAP_RAD = 1e-6 rad`、可见星轨总长 `148.92956 u`。
候选身份：`G2`（金轨 + 伴轨偏移，对照）/ `G4`（等弧长 centripetal 样条，控制点 6 u）/
`G5`（同 G4 路径 + 25° 锥内、7.5 u 前视弦）。

**首次失败**（本轮每一处的第一次观测，不是复述）：

| 项 | 首次失败 | 定位 |
| --- | --- | --- |
| E01 | `progressAt(0.5) = 0.5`（应 `0.7071`） | 解析夹具 `P(q)=100q²`，旧口径把「每米要多久」当「每步要多久」 |
| E02 | 角速度判据 `satisfied = true` 而相对速度 `2×` 超标 | 两判据给出**不同**结论，`#13` 才有独立性 |
| E03 | `L37` + `baseDuration 0.1`：残差 68.90°，每帧只降 1.585°（= 1.66/60），第 44 帧 `exhausted` | 一帧预算不再花两次，抵达有界收尾 |
| E04 | 几何层 `feasibility = VERIFIED_FEASIBLE`（只有前视方向差分） | 篡改计划后仍报已验证 ⇒ 三层确认 |
| `#14` 主因 | 全曲线固定 `Δu = 3e-5` 时 `‖dR/du‖` 摆动 **+107.4%**（89.41 / 185.46） | 320 格弧长表插值，不是加速度 |

---

## 8 安全边界

- S01-B 保持**独立未关闭**。
- 未执行旧 Canary；未触碰凭据轮换（仍 `USER_ACTION_UNCONFIRMED`）。
- 未合并 `main`；未修改父分支；未进入 M02；未删除或重采任何已入库历史证据目录。

---

## 9 交付结束条件

**`CAMERA_03_C_R2_VISUAL_PROTOTYPE_READY`**

成立依据：

1. 四项工程缺陷有真实修复证据（§3，每条都有行为断言，并由 `F39`–`F42` 四枚**有效**负对照
   证明这些断言有判别力——四枚全部 `KILLED` 且还原哈希一致，§7.3）；
2. 至少两个**可实际观看、可切换**的候选（G4 / G5，§6 的实验台 + 3 张真实浏览器截图）；
3. 未通过的观感指标与参数冲突已明确记录（§4.2 的 G5 不比 G4 更平、§7.2 的 44 条红、
   §7.4 的六项未完成项）。

**这份交付刻意不包含的东西**：

- 不包含「回归变多」的叙事——§5.4 已用逐字节对照推翻，本轮**零回归**，也零改善；
- 不包含自动加权的「最终方案」——G2/G4/G5 的身份、指标与代价都摊开，选择权在用户；
- 不包含「把红标成预期就通过」——44 条仍然红着，判据一条没改。

**原型就绪 ≠ M01 最终验收通过。** 未经独立复审与用户视觉选择，不修改正式默认策略、
不改正式伴轨参数、不进入 M02、不合并 `main`。
