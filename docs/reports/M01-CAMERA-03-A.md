# M01-CAMERA-03-A · 统一路径求值、时间基准与量测基础建设

**模式**：IMPLEMENTATION / FOUNDATION。本阶段**不修相机运动缺陷**，只做
「同一份路径求值 + 真实量测基础 + 测试契约治理 + 遗留缺口补齐」。

- 仓库：`xiaoyu00615/starlit-koi-birthday`
- 分支：`fix/m01-camera-03-a-path-evaluation`（从 `b656430` 起）
- 父基线：`fix/m01-camera-03-red` @ `b656430bcd69115953577883d75a0c1cb8422f5a`
- `main`：`e7193fc2c90cdd343f7911723cf5e3f55c428998`（**未动**）
- 状态：**`CAMERA_03_A_READY_FOR_INDEPENDENT_REVIEW`**（见 §10）

> 本阶段**没有**进入 CAMERA-03-B/C/D/E/F，也**没有**进入 M02。
> 产品行为逐位未变（§4 的 44 例位姿指纹 + §6 的 378 格历史对账）。

---

## 1. 执行前核验

在动任何文件之前先核验（命令与输出见 `docs/evidence/m01-camera-03/a/manifest.json`）：

| 项 | 期望 | 实测 | 结论 |
| --- | --- | --- | --- |
| 当前 HEAD | `b656430…` | `b656430bcd69115953577883d75a0c1cb8422f5a` | ✅ |
| 远端父分支 | 与本地同 SHA | `b656430…`（`git ls-remote`） | ✅ |
| 工作区 | 干净 | `git status --porcelain` 为空 | ✅ |
| `main` | `e7193fc…` | `e7193fc2c90cdd343f7911723cf5e3f55c428998` | ✅ 未动 |
| RED 证据 160 文件 | 逐文件 SHA-256 不变 | `hashes-all.txt` 复核 **0 处不符** | ✅ |
| 新分支 | 不存在 | `git ls-remote` 无 `fix/m01-camera-03-a-path-evaluation` | ✅ 新建 |

`git ls-remote origin main` 当时被本地代理拦断（`schannel: server closed abruptly`），
与 RED-R1 记录的推送故障同源。此项用本地 `git rev-parse main` + 「本阶段全程未碰 main」
两条事实交叉证明，**不**宣称远端 main 已被核对。

---

## 2. 文件级架构设计与实际变更

### 2.1 新增（2 个生产模块 + 2 个脚本 + 1 份夹具 + 4 个套件）

| 文件 | 职责 | 依赖 |
| --- | --- | --- |
| `src/engine/camera/CameraPathEvaluation.ts` | **统一路径求值**：`P(q) = R(q) + O(q) + D(q)` 的唯一实现；另给 `uAtProgress` / `progressAtU` / `pathFingerprint` | `OrbitSampler`、`math/easing` |
| `src/engine/camera/CameraTuningState.ts` | **配置读取契约**：`desired / pending / effective` 三档 + `WeakMap<CameraTuning, revision>` 版本登记 | `CameraConfig` |
| `scripts/m01c3a-red-baseline.mjs` | 从 RED 历史证据**自动**抽出基线夹具（不手抄） | 只读 `docs/evidence/…/red/` |
| `scripts/m01c3a-evidence.mjs` | A 阶段证据采集：16 套件 + 5 道门禁 + 指纹 + 哈希 | `vitest` / `git` |
| `tests/fixtures/m01-camera-03-red-baseline.json` | 42 腿 × 15 判据分布 + 锚点数值 + 4 条跳变 + 45 条种子红名单 | 由上一条生成 |
| `tests/engine/camera-history-baseline.test.ts` | 历史基线负对照（H-01…H-05） | 夹具 + `leg-checks` |
| `tests/engine/camera-time-base.test.ts` | 时间基准（T-01…T-05，A04） | `CameraLegTrace` |
| `tests/engine/camera-speed-shaping.test.ts` | 速度映射（T-01…T-03b…T-05，A05） | `CameraSpeedProfile` |
| `tests/engine/camera-tuning-state.test.ts` | 配置契约（U-01…U-06，A09） | `CameraTuningState` |
| `tests/engine/historical-baseline.ts` | 基线读取 / 分类 / 声明表（非测试文件） | 夹具 |

### 2.2 修改（12 个文件）

| 文件 | 改什么 | **不改**什么 |
| --- | --- | --- |
| `src/engine/camera/CameraPathEvaluation.ts`（新） | 位置求值的唯一实现 | 不新增偏移形态，不动 `companion.*` 任何数值 |
| `src/engine/camera/CameraMotion.ts` | ① 位置改走 `evaluatePathInto`；② 导出 `MAX_MOTION_STEP` / `TURN_DURATION_FACTOR` / `MAX_TURN_DURATION` / `durationCeiling` / `DEVIATION_JOIN_WINDOW`；③ 新增 `pathState` / `planSnapshot`（起飞时的 tuning 引用 + 只增代数） | 限速、末帧对齐、时长三层改写的**行为**；`maxTurnRate = 1.66` 等数值 |
| `src/engine/camera/CameraLegTrace.ts` | ① 需求角速度改「本段 `raw` + 本段**实际**时长 + 本段 profile + 中心差分」；② 引擎时间按**实际步长**累加（`t` 保留名义值，新增 `tActual`/`localT`）；③ 帧预算按引擎步长算；④ 新增 `legRuns` 账本与 `offset/deviation/pathLength` 等量测；⑤ 四元数夹角换稳定式 | 所有既有字段口径（除已声明的量测修正） |
| `src/engine/camera/CameraRotation.ts` | 新增 `quaternionAngleStable`（半角 `atan2`，4 倍） | `angleBetweenQuaternions`、`stepTowards`、`minimalArcRotation` 一个字节没动 |
| `src/engine/starfield/StarfieldStage.ts` | ① 配置读取改 `TuningTracker`（desired/pending/effective）；② `getOrbitSnapshot().tuning` 报真值而非常量（V-03 的**报告**部分）；③ 新增 `frameIndex` 帧序号 | 阶段机、`labLoop`、`arrivalWindow`、渲染、快照其余字段 |
| `tests/engine/camera-arrival-adjudication.test.ts` | A-01/A-02/A-03/A-05 的历史断言（固定失败数、非零残差、旧分支计数）搬走，留下不变量 | 阈值 `EPS_SNAP_RAD = 1e-6 rad` |
| `tests/engine/camera-seed-sweep.test.ts` | S-01/S-02 的「每种子必须至少一条红」搬走，改判选法可复现 | 种子集合、`#10` 跳过理由 |
| `tests/engine/camera-node-jump.test.ts` | J-02/J-03 的「未切段必须明显更差」搬走，保留「切段后必须过判据」 | 判据阈值 8、J-01 本身（它判的是产品契约） |
| `tests/engine/camera-plan-limits.test.ts` | L-01 增加**计划时长**判据；新增 L-05（帧量化）/ L-06（非固定帧率与大时间步）/ L-07（天花板解析式） | `min(2.5×base, 8)` 契约 |
| `tests/engine/camera-precision.test.ts` | 只打印的两个用例改为**真断言**；新增 P-03…P-09 | 首次实验的数值（P-01 上确界仍是 `7.975588e-6`） |
| `tests/e2e/camera-poses.spec.ts` | 采样增加 `frameIndex`；配置改存 `getTuningState()` 三档 | 五个镜头、`video: 'off'`、1280×720 |
| `scripts/m01c3-browser-poses.mjs` | 拆 `collectionStatus` / `behaviorStatus` / `findings`；加采样‑引擎同步检查；退出码 2=采集不完整 | 判据口径（8 倍只作 60fps 夹具回归） |
| `scripts/m01c3-mutation-probes.mjs` | M-01 换目标套件；M-09 重写；新增 M-09b / M-22 / M-23 | 七类状态口径 |

### 2.3 为什么新增的两个模块不是「多余抽象」

`CameraPathEvaluation` 的存在理由不是分层好看，而是**「谁拼的」曾经有三份**：

| 消费者 | 改之前怎么拼位置 | 后果 |
| --- | --- | --- |
| `CameraMotion.update` | `sample.position + deviation·残差` | 产品行为 |
| `CameraSpeedProfile.peakSpeedOf` | `sampler.sample(...).position`（**漏掉 deviation**） | M-10 探针的 `NO_OP` 归因 |
| `CameraLegTrace`（量测） | 复用 `CameraMotion`，但时间基准自成一套 | F10 |

三处都调同一个采样器，但**组合方式各写一遍**。只要有一处漏项，量测就不再是产品的量。
现在组合方式只有一处（`evaluatePathInto`），其余全部调用它。

`CameraTuningState` 的存在理由同理：`desired / pending / effective` 曾经是**一个字段**
（`this.tuning`），而它在三处被当成三个不同的东西读（本段计划、下一帧求值、面板显示）。

---

## 3. 新旧路径求值调用链对照

### 3.1 改之前

```text
CameraMotion.update(dt)
  elapsed = min(elapsed + dt, duration)
  raw = elapsed / duration
  eased = positionProgress(profile, raw)
  sample = sampler.sample(leg, eased)            ← ① 共享缓冲区
  join = smoothstep(0, 0.45, eased); r = 1 - join
  position = sample.position + deviation * r      ← ② 在这里「手拼」
  railU = sample.u
  railOffset = position.distanceTo(sample.rail)
  look = resolveLookAhead(position, railU, speed) ← ③ 位置已经定了才算朝向
  q = orientation.solve({ position, look, raw, introEnd, outroStart, dt })
  speed = |position - previousPosition| / dt
```

```text
CameraLegTrace.requiredRateAt(sampler, leg, tuning, base、全局 t, 1/240, profile)
  raw = t / base                                  ← ④ 全局时间 ÷ 基础时长（两个错位）
  idealLookDirection(...) 内部再拼一次 sampler.sample + resolveLookAhead
```

### 3.2 改之后

```text
CameraMotion.update(dt)
  dt = clamp(dt, 0, MAX_MOTION_STEP)
  elapsed = min(elapsed + dt, duration); raw = elapsed / duration
  eased = positionProgress(profile, raw)
  path = evaluatePathInto(pathState, sampler, leg, eased, deviation, DEVIATION_JOIN_WINDOW)
         ├─ rail   = sampler.sample(leg, q).rail        （R）
         ├─ offset = sample.position - rail             （O，由定义给出）
         ├─ deviation = deviation * (1 - smoothstep(0, w, q))   （D）
         └─ position = sample.position + deviation      （P = R + O + D）
  position = path.position; railU = path.u; railOffset = |P - R|
  look = resolveLookAhead(P, path.u, speed)          ← 仍然「位置先定、朝向后算」
  q = orientation.solve(...)
```

```text
CameraLegTrace.requiredRateAt(sampler, leg, tuning, run.plannedDuration, frame.raw, 1/240, run.profile)
  halfRaw = (1/240 * 0.5) / plannedDuration
  before/after = idealLookDirection(raw ∓ halfRaw)   ← 同一段、本段自己的 raw 与映射
  rate = angle(before, after) / ((afterRaw - beforeRaw) * plannedDuration)
```

**三处结构性差异**（也是本阶段的全部收益）：

1. **`R / O / D / P` 有名字了。** 改之前它们只存在于表达式里，量测想报「这一帧偏移走了多少」
   只能自己再算一遍；现在 `pathState` 一次给全，`CameraLegTrace` 直接读。
2. **时间基准只有一条。** 改之前 `requiredRateAt` 用「全局秒数 ÷ 基础时长」，第 2 段起
   `raw > 1` 被夹到 1（整段读成末值）；现在入参就是本段的 `raw`，没有地方可以「算错」。
3. **`q` 与 `u` 的换算只有一处。** 改之前 `easedOf` 与 `CameraPathEvaluation.progressAtU`
   各写一遍，且 `easedOf` 对反向段的处理靠 `leg.backward` 分支——现在只剩 `progressAtU`。

### 3.3 接口归属：哪些是「真实运动路径」

| 接口 | 归属 | 说明 |
| --- | --- | --- |
| `evaluatePathInto` / `evaluatePath` | **真实运动路径** | 产品每帧都走它 |
| `OrbitSampler.sample` / `tangentAt` / `arrivalFrame` | **真实运动路径** | 几何来源 |
| `CameraMotion.update` / `speedProfile` / `durationAdjustment` | **真实运动路径** | 时间与位移 |
| `CameraOrientationSolver.solve` | **真实运动路径** | 朝向 |
| `resolveLookAhead` | **真实运动路径** | 前视点（也是需求角速度的输入） |
| `CameraLegTrace.*` / `CameraComparison.*` | 仅量测 | 不被 `src/app` 引用 |
| `buildSpeedProfile` / `peakSpeedOf` | 规划（估算） | `peakSpeedOf` 只在时长循环里用 |
| `measureTurnBudget` | 规划（估算） | 只在 `resolveWindows` 里用 |
| `pathFingerprint` | 诊断 | 只用于「两次求值是不是同一份配置」 |

---

## 4. 量测一致性证据

### 4.1 位姿序列逐位相同（44 例）

`tests/engine/camera-measurement-parity.test.ts`：42 条航段 + 帧数一致 + 确定性，
全部 **44/44 通过**。指纹覆盖每帧的 `t / raw / position / lookTarget`，
量化到 `toExponential(17)`（1 ulp 的漂移就会换指纹）。

结论：**换求值路径没有改变产品行为**——这是 §2 那些改动唯一被允许的形态。

### 4.2 求值函数与产品逐帧一致（T-01 / T-02 / T-05）

`camera-time-base` 用**契约层重算**（`evaluatePathInto` + `resolveLookAhead` +
`positionProgress`，不 import 生产 `requiredRateAt`）对齐每一帧的需求角速度：

| 用例 | 场景 | 最大相对偏差 |
| --- | --- | --- |
| T-01 | 单段 `guardian→wish`（481 帧，计划 8.000 s） | **0** |
| T-02 | 6 段连飞（1083 帧，`departure→guardian`） | **0** |
| T-04 | `speedShaping=1`（profile 生效，`meanWeight 1.234`） | **0**（用 null profile 重算则偏 **71.89**） |
| T-05 | 中途改道（从 `u:0.4200` 起飞，242 帧） | **0** |

偏差是**逐位 0**，不是「小于容差」：说明量测与产品用的是同一份求值。

### 4.3 时间基准：局部 vs 全局

| 观测 | 数值 |
| --- | --- |
| 单段 `localT / planned − raw` 最大偏差 | `2.887e-15` |
| 6 段连飞：全局名义时间跨度 | 17.995 s |
| 6 段连飞：每段 `localT` 上界 | ≤ 本段计划时长 + 一帧 |
| 第 2 段起首帧 `localT` | 恰好 `1/60 s`（不是前几段之和） |

旧实现下第 2 段的 `raw` 会 ≥ 1 并被夹到 1，整段需求角速度变成水平线；
现在每段的 `raw` 都从 `0` 走到 `1`（`rawMin ≤ 0.02`、`rawMax ≥ 0.98`），
且每段的需求极差为 90.9 / 142.0 / 199.1 / 125.6 / 459.3 / 212.3 °/s（不是常数）。

### 4.4 速度分解：轨道长度 ≠ 镜头路径长度

`LegTraceSummary` 新增 `pathLength` / `railPathLength` / `offsetPeakSpeed` /
`deviationPeakSpeed` / `maxStep`。以 `guardian→wish` 为例（60 fps，单段）：

| 航段 | `arcLength`（轨道） | `railPathLength` | `pathLength`（镜头） | 镜头 / 轨道 |
| --- | --- | --- | --- | --- |
| `guardian→wish` | 67.953 | 67.936 | **77.087** | **1.134×** |
| `departure→encounter` | 14.170 | 14.114 | **21.913** | **1.547×** |
| `courage→guardian` | 17.516 | 17.517 | **22.198** | **1.267×** |
| `u:0.4200→wish`（中途改道） | 18.421 | 18.421 | **31.705** | **1.721×** |

速度峰（同一批航段，60 fps）：

| 航段 | `railPeakSpeed` | `cameraPeakSpeed` | 比 | `offsetPeakSpeed` | `deviationPeakSpeed` |
| --- | --- | --- | --- | --- | --- |
| `guardian→wish` | 25.38 | **207.06** | **8.16×** | 190.79 | 0（起点就在轨道上） |
| `departure→encounter` | 15.75 | 39.39 | 2.50× | 33.49 | 0 |
| `courage→guardian` | 32.91 | 54.19 | 1.65× | 44.27 | 0 |
| `u:0.4200→wish` | — | 92.76 | — | 96.75 | **11.61** |

**结论（两条，都是本阶段要钉死的事实）**：

1. **原始星轨长度 ≠ 镜头路径长度**：`guardian→wish` 上镜头比轨道多走 13.4%，
   中途改道那条多走 **72.1%**。把 `arcLength` 当镜头路径用，会系统性低估。
2. **轨道参考速度 ≠ 镜头速度**：同一段上两者差 **8.16 倍**。`3·arc/dur ≈ 25.5`
   是**轨道点**的速度上界，把它当镜头速度上界（或反之）都是量纲错误。

`deviationPeakSpeed` 只在「起点不在计划位上」时非零（改道那条 11.61 u/s），
而停靠位起步的四条恒为 0 —— 字段能自证「这一段有没有接轨动作」。

### 4.5 四元数量测：稳定式与旧式的差

| 输入角度 | `2·acos\|dot\|` 相对误差 | `quaternionAngleStable` 相对误差 |
| --- | --- | --- |
| 1e-10 rad | 1（量成 0） | 2.6e-16 |
| 1e-8 rad | 1（量成 0） | 1.7e-16 |
| 1e-7 rad | 1.2e-2 | 1.3e-16 |
| 1e-6 rad | 4.4e-5 | 4.2e-16 |
| π rad | 0 | 0 |

判据 `preSnapResidual ≤ 1e-6 rad` 落在旧式的**不稳定区**：`1e-7` 与 `0` 读出来是同一个数。
新式在整个区间都是机器精度，且只用于量测（生产侧仍用旧式，位姿逐位不变）。

---

## 5. 变异探针：26 枚，生产变异 17/17 全部咬住

`docs/evidence/m01-camera-03/a/probes/summary.json`（26 枚，**全部 `restored = true`**）：

| 状态 | 数量 | 说明 |
| --- | --- | --- |
| `KILLED` | **17** | 注入后至少一条用例变红 / 判据分布变化 |
| `SURVIVED` | **0** | RED 阶段遗留的两枚已补上（M-01 / M-09） |
| `CONFIG_EXPERIMENT` | 2 | M-01b / M-01c：只改测试配置，**不计入**生产变异 |
| `NOT_APPLICABLE` | 3 | M-02 / M-06 / M-12：被变异的符号在当前代码里不存在或没有观测点 |
| `NO_OP` | 2 | M-10 / M-15：所谓「变异」与现状等价（附 grep 为证） |
| `POLICY_PENDING` | 1 | M-16：`MIN_CHORD_ARC` 属 P4 未授权决策 |
| `DEFERRED_TO_GREEN` | 1 | M-13：S01-B 凭据隔离属独立安全任务 |
| `PATCH_MISS` | **0** | 补丁全部命中（RED 阶段 M-04 一度因目标搬家而 miss，已重定位） |

**生产变异 17 枚、咬住 17 枚、未咬住 0 枚。** 逐枚结果：

| 探针 | 注入 | 新失败 | 判据变化 |
| --- | --- | --- | --- |
| M-01 | 删掉时间映射（`buildSpeedProfile → null`） | **3** | 0 |
| M-03 | 端点权值恒 0（收拢失效） | 1 | 0 |
| M-04 | 天花板退回死代码写法 | 2 | 2 |
| M-05 | `arrivalSnapDeg` 硬写 0 | 1 | 0 |
| M-07 | `endOffset` 用烘焙几何 | 0 | 2 |
| M-08 | `isAtNodeArrival` 只试正向 | 1 | 0 |
| M-09 | 需求角速度用**基础时长**替代实际计划时长 | **4** | 0 |
| M-09b | 航段局部时间不重置（等价于全局累计） | 1 | 0 |
| M-11 | 采样引入 `performance.now()` | 43 | 0 |
| M-14 | `splitLegAtNodes` 不切段 | 3 | 0 |
| M-17 | `snapCorrectionDeg` 只读 `aligned` | 1 | 0 |
| M-18 | 角速度阈值写回 95 | 0 | 2 |
| M-19 | `introExcessDeg` 顶替绝对残余 | 1 | 19 |
| M-20 | 8 秒上限抬到 100 | 2 | 2 |
| M-21 | 【负对照】伪造 `solverSnapExecuted = true` | 1 | 0 |
| M-22 | `positionProgress` 忽略 profile | **3** | 0 |
| M-23 | 【负对照】账本谎报「本段启用了映射」 | 1 | 0 |

三枚新增/重写探针的判别点：

- **M-01 → 3 条新红**：`camera-speed-shaping` 的 T-01（映射必须被构造）、
  T-02（`eased` 必须偏离纯缓动）、T-04（账本 `shaped` 标志）同时变红。
  RED 阶段它 `SURVIVED` 的唯一原因是「默认 `speedShaping = 0`，映射根本不构造」。
- **M-09 → 4 条新红**：`camera-time-base` 的 T-01/T-02/T-04/T-05 全部变红。
  这四条的判据是「与契约层重算逐帧对账（偏差 = 0）」，因此任何时间基准错位都会露。
- **M-22 / M-23 是两条负对照**：一条注入「映射存在但从不参与求值」，一条注入
  「账本谎报启用了映射」。它们证明 §5.1 的四层判据不是同一个观测点的四种写法。

**M-11 的 43 条新红值得单独说**：它把 `pose-signature` 的哈希掺进
`performance.now()`，等于破坏「同一段跑两次逐位相同」。43 条新红说明
位姿指纹确实是**判别量**，不是摆设。

## 6. 历史 RED 与当前行为差异表

### 6.1 逐格对账：**零变化**

`camera-history-baseline` 把 RED 观测到的 42 腿 × 15 判据 + 9 个锚点数值
逐格与当前实现比较：

| 项 | 数量 | 结果 |
| --- | --- | --- |
| 判据分布（42 × 15 = 630 格） | 全部 | `improved = 0`、`degraded = 0` |
| 锚点数值（378 格） | 全部 | `better = 0`、`worse = 0`、未声明变化 = 0 |
| 多节点跳变（4 条） | 全部 | 未变差（`47.15 / 26.51 / 22.89 / 6.66` 原样） |

结论：**A 阶段没有改变产品行为，也没有顺手修 B-03 / J-01。**

### 6.2 历史断言 → 产品契约的重分类

| 原断言 | 类别 | 现在在哪 |
| --- | --- | --- |
| A-01「42 条末帧全部早退 / ⑥ 一次没跑」 | 历史缺陷复现 | 基线 `aggregates.adjudication`（只记录） |
| A-02「`numeric` 档必须为 0」 | 历史缺陷复现 | 基线 `buckets`（只记录） |
| A-03「101.99° 必须落在 100–103」 | 历史缺陷复现 | 基线 `legs[L09].preSnapResidualDeg` |
| A-05「最小残差必须远大于 1e-6 rad」 | 历史缺陷复现 | 基线 `minResidualDeg` |
| S-01「每种子至少一条红」 | 历史缺陷复现 | 基线 `seedReds`（45 条） |
| S-02「每条最难跨段必须有失败判据」 | 历史缺陷复现 | 同上 |
| J-02「未切段必须比切段差 2 倍」 | 历史缺陷复现 | 基线 `jumps`（只记录） |
| J-03「未切段必须红」 | 历史缺陷复现 | 同上 |
| A-01「末帧必须被**某条**路径对齐」 | **产品契约** | 留在 `camera-arrival-adjudication` |
| A-01「早退帧上 `arrivalSnapDeg = preSnapResidualDeg`」 | **产品契约** | 留在原地（M-05 的判别力来源） |
| A-02「三类互斥且覆盖全部」 | **产品契约** | 留在原地 |
| A-05「`EPS_SNAP_RAD` 仍是 1e-6」 | **产品契约** | 留在原地 |
| J-01「未切段不许单帧瞬移」 | **产品契约**（本题的唯一真缺陷） | 留在原地，**仍然红** |
| J-02 / J-03「切段后必须过判据」 | **产品契约** | 留在原地 |

`DECLARED_CHANGES` 是本阶段唯一的例外通道，**当前为空**，且用例会反查
「声明了但没发生」（防止一次声明永久豁免）。

---

## 7. 测试与门禁结果

### 7.1 汇总（`docs/evidence/m01-camera-03/a/manifest.json`）

| 项 | 值 |
| --- | --- |
| 套件 | **16**（RED 的 12 + A 新增的 4） |
| 用例 | **187**（RED 155 + A 新增 32） |
| 通过 / 失败 | **143 / 44** |
| 预期红套件 | `camera-leg-matrix`（42）、`camera-param-freeze`（1，B-03）、`camera-node-jump`（1，J-01） |
| 非预期红 | **0** |
| 全量 `vitest run` | 58 文件，766 用例，**722 通过 / 44 失败**（失败集合与上表一致） |

### 7.2 门禁

| 门禁 | 命令 | 退出码 |
| --- | --- | --- |
| 应用侧类型检查 | `tsc -p tsconfig.json --noEmit` | **0** |
| 测试侧类型检查 | `tsc -p tsconfig.node.json --noEmit` | **0** |
| ESLint | `eslint .` | **0** |
| 证据安全检查 | `npm run evidence:check` | **0** |
| 生产构建 | `npm run build` | **0** |
| 空白检查 | `git diff --check` | **0** |

### 7.3 变异探针

26 枚 / 生产变异 17 枚全部 `KILLED` / 0 枚 `SURVIVED` / 0 枚 `PATCH_MISS`，
逐枚表与判别点见 §5。全部 `restored = true`（每枚都校验了文件还原哈希）。

### 7.4 真实浏览器位姿（`docs/evidence/m01-camera-03/a/browser/`）

| 项 | 结果 |
| --- | --- |
| 采集完整性（`collectionStatus`） | **ok**：6/6 原始样本到齐、全部被分析、采样与引擎**同步** |
| 采样覆盖 | 每个镜头 `coverage = 1.0000`（0 重复、0 漏帧、`maxGap = 0`） |
| 行为状态（`behaviorStatus.ok`） | **true**（无失败项） |
| 发现（`findings`） | 1 条：P-01 单帧位移 `6.171958 u` = 中位步长 `0.634294` 的 **9.7 倍**（多节点未切段，与 J-01 同一缺陷） |
| 总判定 | **PASS** |

**不再把「采集成功」表述成「五组运镜全部通过」**：现在 `verdict` 由
`collectionStatus` 与 `behaviorStatus` 两个独立字段推出，采集不完整一律报
`INCOMPLETE` 并以退出码 `2` 结束（证据不可用），行为失败才是 `1`。

逐镜头关键量（同一轮采集）：

| 镜头 | 帧数 | `maxBudgetRatio` | 备注 |
| --- | --- | --- | --- |
| P-01 反向 08 | 101（引擎帧 101） | 1.00 | 单帧位移 9.7 倍 → 发现项 |
| P-02 暂停后改道 | 122 | 1.00 | 冻结 15 帧：位置/姿态漂移 0、两个 delta 全 0；恢复首帧 jump `6.4e-4` |
| P-03 生命周期 | 32 | — | `atStop = later = 12`，重开从 1 帧起 |
| P-04 直飞 vs 改道 | 37 / 127 | 1.00 | 起点同源 `8.0e-5 u` / `2.1e-4°`；抵达残差 `2.128°` vs `0.361°` |
| P-05 顺路直飞 | 56 | 1.00 | 未触发限速（`7.81° < 9.51°`） |

`maxBudgetRatio = 1.00` 表示逐帧转角**恰好压在** `ω·motionDelta` 上——这是限速器
正常工作的形态，不是超限。

8 倍单帧位移判据本轮**仍只作 60 fps 固定夹具**（`camera-node-jump`）的回归判据：
浏览器这一轮的 `medianDelta` 是 0.1 s（10 fps），拿它套 8 倍会把「帧率低」读成「轨迹断」。

---

## 8. 首次失败与修复记录

本阶段的失败分两类：**产品缺陷**（保留）与**我自己的实现/量测缺陷**（修掉）。
下表只记后者——产品缺陷一条都没修（§6.1 已证明）。

| # | 症状 | 根因 | 处置 |
| --- | --- | --- | --- |
| 1 | `TS2300: Duplicate identifier 'pathState'` | 私有字段与 getter 同名 | 字段改名 `path`，getter 保留 `pathState` |
| 2 | `TS1361: 'Quaternion' cannot be used as a value` | 沿用 `import type { Quaternion }` 却又 `new Quaternion()` | 改为值导入 |
| 3 | 位姿指纹 **42/42 全红** | 我把 `t` 从「名义帧时间」改成「累计真实时间」，浮点累加 ≠ `index·dt` | 拆成 `t`（名义，保持历史口径）与 `tActual`（真实），后者用于所有速率 |
| 4 | 位姿指纹 **11 条红** | 抵达帧的 `position` 用了路径求值副本，而控制器已对齐到 `finalPosition`（差 1 ulp） | 位置一律取**交付值** `motion.getPosition()`；`R/O/D` 仍取路径求值 |
| 5 | `snapCorrectionDeg` 恰好是 `lastFrameAngleDeg` 的 **0.5 倍** | 稳定式少乘一半：`‖q₁−q₂‖ = 2·sin(θ/4)`，系数应为 **4** 而非 2 | 改正为 `4·atan2`，并在注释里写明这个坑 |
| 6 | 多段需求角速度相对偏差 **579600** | ① 两端退化帧（视线落点与镜头重合）重算得 0、实现得 1e-3 残渣；② 用 `localT/raw` 反推计划时长，得到的是**帧量化后**的值 | ① 两边都 < 0.01 °/s 的退化点不参与相对比较；② 新增 `legRuns` 账本，时长**从账本取** |
| 7 | `T-03` 段首 `localT` 是 `0.0167` 而不是 0 | 段与段之间没有「停顿帧」，交接帧算在上一段末尾 | 断言改为「第 1 段 0、其余段恰好一帧」，并写明理由 |
| 8 | 低帧率量测被**截断**（fps=2 只跑到 30 帧） | 帧预算按名义 `1/fps` 算，而 `update` 把步长夹到 0.1 s | 预算改用 `min(dt, MAX_MOTION_STEP)`；`MAX_MOTION_STEP` 从产品导出，不另抄 |
| 9 | `H-02/H-03` 在整目录运行时超时 | 三个用例各跑一遍 42 腿 × `evaluateLeg`（内部还有 4 档帧率） | 加模块级缓存 + 单用例 `timeout: 180_000` |
| 10 | `H-03` 判出 8 条「变坏 0.2%–1.1%」 | 证据里的数值是 `toFixed(4)` 存的，小量级舍入被当成退化 | 容差改成「相对 2e-3 **或** 绝对 5e-5」两条同时成立 |
| 11 | `collectionStatus` 报缺 `P-04a/P-04b` | 按**行名**判完整性，而 P-04 一行合并了两个样本 | 改按**原始样本名**判，并另判「每个样本都被分析过」 |
| 12 | `M-01` 补丁在新代码上会 `PATCH_MISS` | `requiredRateAt` 签名改了 | 重写 M-09；M-01 的 `from` 仍在，只换目标套件 |

---

## 9. 未解决问题与 CAMERA-03-B 建议

### 9.1 仍未解决（不在本阶段范围）

| 项 | 状态 | 说明 |
| --- | --- | --- |
| **J-01** 多节点航段未切段 ⇒ 节点处单帧瞬移 | **红**（`camera-node-jump`） | 根因是 `plan.curve` 分段拼接只保证 C0 + 伴轨偏移由切向定义。`splitLegAtNodes` 至今仍**只在诊断脚本里**被调用 |
| **B-03** 伴轨参数是 live，会污染在执行中的计划 | **红**（`camera-param-freeze`） | 改参数当帧就换位置，而 `deviation` 只在段首吸收一次 |
| **42 条腿的观感判据** | **红**（`camera-leg-matrix`） | 折角在窗口内 / 出发残余泄漏 / 窗口被截断，三类 |
| `N2/N3` 绝对与相对速度预算 | `POLICY_PENDING` | 需要 `V_max` 与 `ρ` 的产品授权 |
| **【本轮新发现】采样峰 ≠ 逐帧峰** | 记录（`camera-speed-shaping` T-03b） | `resolveWindows` 用 `peakSpeedOf(96)` 采样峰判「不加速任何一处」，逐帧口径实测 `departure→eternity` 超出 **3.5%** ⇒ F02 的 `confirm()` 仍然缺位 |
| **生产构建的 stdout 未入库** | 证据缺口 | `npm run build` 执行过且退出码 0，但采集器的 `gates/` 没有包含它；复审需重跑一次（约 4 s） |
| `W`（包络宽度）/ 最终构图 | 待 PROTOTYPE | 见 PRE §8 |
| **S01-B** 凭据隔离 | **独立安全任务，未关闭** | `.canary-tmp` 未被 `.gitignore` 覆盖；旧 Canary 继续**禁止执行**；凭据轮换仍标 `USER_ACTION_UNCONFIRMED` |
| V-03 的**冻结策略** | 部分完成 | 读取契约（desired/pending/effective）与「面板报真值」已完成；`setTuning` 仍会影响后续帧的 `lookAhead`/`companion` 读值，属 B 阶段 |

### 9.2 给 CAMERA-03-B 的边界建议

1. **B-01：参数冻结。** 把 `CameraMotion` 的 `tuning` 拆成「计划期快照」与「当帧读值」两份，
   飞行中改参数要么排队到下一段、要么显式重算并写入 `DurationAdjustment`。
   `TuningTracker` 已经提供了版本身份，B 不需要再发明一套。
2. **B-02：`splitLegAtNodes` 接进生产路径。** 判据已经现成（J-01 / J-02 / J-03），
   接上之后 J-01 应转绿、J-02 的 `unsplit` 记录会失效（历史基线已为此留好声明通道）。
3. **B-03：接轨偏差的二次吸收。** 伴轨偏移在段首被 `deviation` 吸收一次，中途改参数会击穿它。
4. **不要**在 B 里动 `maxTurnRate` / `maxChord` / `companion.edge` 的数值：它们同时是判据。
5. **B 之前先拍 P1（`V_max`）与 P5（42 腿是否全域生效）**，否则 N2/N3 无法落地。

---

## 10. 交付信息

| 项 | 值 |
| --- | --- |
| 分支 | `fix/m01-camera-03-a-path-evaluation` |
| 父提交 | `b656430bcd69115953577883d75a0c1cb8422f5a` |
| **源码提交** | **`09d6f7da22f0b94725259ef2552b28fa84b48af8`** |
| **证据提交** | **`b19d2c3308062a5fbfd1fea10df8d8dd6204ed91`** |
| 远端分支 | `b19d2c3`（SSH 推送；`git ls-remote` 已核） |
| `main` | `e7193fc2c90cdd343f7911723cf5e3f55c428998`（本地与远端一致，**未动**） |
| 源码差异（`b656430..09d6f7d`） | 23 文件 `+6292 / −249` |
| 证据差异（`09d6f7d..b19d2c3`） | 192 文件 `+98588 / −0`，**全部**在 `docs/evidence/m01-camera-03/a/` |
| RED 历史证据 | `docs/evidence/m01-camera-03/red/` 改动文件数 **0**（采集前逐文件复核过 160 个哈希） |

### 10.1 「证据 → 源码」的对应关系

`manifest.json` 记的是 `testedCommit = 09d6f7d`、`worktreeDirtyAtCapture = true`。
后者**不是**含糊其辞，而是精确的事实：采集时 `docs/evidence/m01-camera-03/a/`
还没有入库，所以工作区是脏的；随后这些文件被原样提交成 `b19d2c3`，两者之差
就是证据本身（192 文件、`+98588`，无一文件在 `docs/evidence/` 之外）。

浏览器位姿样本（`browser/`）是在 `09d6f7d` 之前采集的：那一轮之后 `src/**`
**一个字节都没改**（`git status --porcelain` 在该区间内只显示 `docs/` 与 `scripts/`），
所以样本对应的源码树与 `09d6f7d` 相同。

### 10.2 哈希

| 文件 | 覆盖 |
| --- | --- |
| `docs/evidence/m01-camera-03/a/hashes.txt` | 采集器自己写出的 55 个产物（manifest + 16×3 套件产物 + 5 门禁） |
| `docs/evidence/m01-camera-03/a/hashes-all.txt` | **191** 行：整个 `a/` 目录（192 文件，去掉 `hashes-all.txt` 自身） |

复核方式：`cd docs/evidence/m01-camera-03/a && while read h f; do [ "$(sha256sum "$f"|cut -d' ' -f1)" = "$h" ] || echo MISS $f; done < hashes-all.txt`

### 10.3 GitHub Actions（保留预期红）

| 项 | 值 |
| --- | --- |
| Run | **#39 / `48086158476`**（证据提交 `b19d2c3`） |
| Run | **#40 / `48086776840`**（tip `bb7fcd3`） |
| 结论 | 两次均 **`failure`（预期）** |
| 逐步（两次相同） | 类型检查 `success` / ESLint `success` / 证据安全检查 `success` / **Vitest `failure`** / 生产构建 `skipped` / Playwright `skipped` |

形态与 RED-R1 的 Run #37 **完全一致**：Vitest 红是因为 44 条产品缺陷是**设计内**的，
构建与 Playwright 按既有短路契约跳过。**没有**关断言、跳测试或改 CI 来制造通过。

两次唯一差别是提交内容（#39 是证据提交，#40 是 tip）。此后若仅因文档提交再产生
新的 run，形态与 #40 相同，不再逐个列出——把「文档提交也会红」当成需要解释的
新事实，就是重复记账。

`npm run build` 在交付前本地单独执行，退出码 0；**它的 stdout 不在证据目录里**
——采集器的 `gates/` 只跑了 5 道快检查，构建没有纳入。这是本阶段的一处
**证据缺口**，如实记在 §9.1，不用一份手写的日志冒充采集产物。

## 11. 状态

**`CAMERA_03_A_READY_FOR_INDEPENDENT_REVIEW`**

- 统一路径求值、真实量测基础、测试契约治理、遗留缺口（M-01 / M-09 / A07 / A09）均已完成；
- 产品行为逐位未变（44 例位姿指纹 + 378 格历史对账 + 4 条跳变数值）；
- 44 条红全部是**设计内**的产品缺陷，不是本阶段引入的故障；
- 未进入 CAMERA-03-B / GREEN / M02，等待独立复审。
