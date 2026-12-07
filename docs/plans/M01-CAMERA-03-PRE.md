# M01-CAMERA-03-PRE · 运动模型设计冻结

**模式**：DESIGN_ONLY / READ_ONLY。本文只做调查、数学推导、方案设计与文件级规划。
本轮**没有**修改任何生产代码、默认参数或测试断言。

- 基线：`b4b587e37c52d26cb64d7cff6a7004b9fcc79c10`（分支 `fix/m01-camera-follow`）
- 本文所在分支：`fix/m01-camera-03-pre`
- 状态：见 `docs/reports/M01-CAMERA-03-PRE.md`

**R1 修订（本轮）**：本文是 `93455f1` 那稿的修订版，改动集中在四处——
§2 的变量/单位/依赖表与「五项速度分解」、§2.3 与 §4.2 的**点态**可行性、
§2.5 的 42 腿实测巡航窗口、§7.1 的 P4 重新设计。
修订依据是一次**只读基线普查**：用产品自己的 `traceLeg` 把 42 条有向航段各跑一遍
（60 fps、`speedShaping=0`），不写断言、不落证据目录、不建测试文件。
它不是 RED 套件的运行，RED 仍是 **0 组已运行**。逐条修订说明见报告 §9。

---

## 0. 本轮不做什么

| 禁止项 | 本轮的实际做法 |
| --- | --- |
| 提前实现生产算法 | 只给公式、契约、文件与依赖顺序；`src/**` 零改动 |
| 修改正式默认参数 | `CAMERA_TUNING` 一个数都没动；新增参数的**取值**留空待决 |
| 降低测试断言 | 逐条核对既有阈值，只**新增**判据，不改旧阈值 |
| 伪造运动现场与证据 | 未生成任何新录像、截图或指标文件；普查数据只出现在本文与矩阵的表格里 |
| 直接运行旧 Canary | 只读源码与 `playwright.config.ts`，未执行 `scripts/m01fc-canary.mjs` |
| 删改历史失败证据 | `docs/evidence/**` 零改动 |
| 改 main / 合并 / 进 M02 | `main` 仍 `e7193fc`；未合并、未建 PR |


---

## 1. 调用链调查

### 1.1 五个阶段

摄像机行为在代码里分五层，**每层的输入都来自上一层**。这一节先建立层与层的边界，
后面的缺陷定位都落在这张图上。

```text
① 规划（一次）        createOrbitPlan(anchors, tuning, options)
                       └─ curve（centripetal Catmull-Rom，arcLengthDivisions=320）
                       └─ totalLength
                       └─ stances{ id → (u, position, lookAt, tangent) }
                       └─ segments[n-1]、overview、entry

② 航段（每次 travelTo） resolveTravelDecision(plan, fromU, toId, pose, endLookAt)
                       └─ arrive | rail | entry | settle-entry
                       createOrbitLeg / createOrbitLegFromU / createEntryLeg / createSettleEntryLeg
                       └─ { kind, uFrom, uTo, arcLength, backward, duration }

③ 起飞（一次）         CameraMotion.travelOrbit(leg, endLookAt)
                       └─ finalPosition = sampler.arrivalFrame(leg).position
                       └─ endQuaternion = lookRotation(finalPosition, endLookAt − finalPosition)
                       └─ deviation = 当前位姿 − sampler.sample(leg, 0).position
                       └─ speedProfile = buildSpeedProfile(...)        （gain = speedShaping）
                       └─ resolveWindows(...) → introEnd / outroStart / duration / adjustment

④ 逐帧（每帧）         StarfieldStage.handleFrame(delta)
                       └─ CameraMotion.update(delta)
                            s(t)      = positionProgress(profile, elapsed/duration)
                            P         = sampler.sample(leg, s).position + deviation·残差
                            railU     = sampler.sample(...).u
                            look      = resolveLookAhead(P, railU, speed)
                            q         = CameraOrientationSolver.solve(...)
                       └─ CameraRig.apply(frame)           （呼吸 / 指针视差，只读不回写）
                       └─ 渲染 + frameAngularSpeed

⑤ 量测（仅测试/证据）   traceLegs(plan, legs, {fps, speedShaping, startPose})
                       └─ 复用 ②③④ 的同一套对象，逐帧 push
                       buildComparisonReport → 四变体对照
                       浏览器：getCameraSnapshot() 的 rAF 采样 → metrics 注解 → evidence 脚本
```

**关键结构事实**：④ 与 ⑤ 用的不是「另写一遍」，而是同一个 `OrbitSampler` +
`CameraMotion` 实例。所以量测与产品同源**在结构上是成立的**；下面 §2.4 列出的是
这条链上**今天已经分叉的三处**，它们都不是「另写一遍」，而是在同一条链上取了
不同的时间基准或不同的参数来源。

### 1.2 文件职责与状态所有权

| 文件 | 拥有什么 | 不拥有什么 |
| --- | --- | --- |
| `orbit/OrbitPlan.ts` | 曲线、`stances`、`segments`、`overview`、`entry`、`resolveDuration`、`MIN_LEG_LENGTH=0.35`、`splitLegAtNodes` | 时间推进、朝向、参数热更新 |
| `orbit/OrbitSampler.ts` | 伴轨偏移（`sample(leg, s)` → `position / rail / tangent / u / offset`）、`arrivalFrame` 缓存、`tangentAt` 零分配切向、`maxOffset` | 缓动、时长、朝向 |
| `camera/CameraConfig.ts` | `CAMERA_TUNING`（默认值）、`CAMERA_TUNING_BOUNDS`（可调范围 + `rebuild` 语义）、`withTuningNumber` | 生效时机 |
| `camera/CameraMotion.ts` | `elapsed / duration / progress / leg / paused / speed / railU`、`speedProfile`、`introEnd / outroStart`、`adjustment`、`arrivalSnap`、`deviation` | 几何（只从采样器取）、绝对朝向（交给求解器） |
| `camera/CameraLookAhead.ts` | 前视距离（速度增益 + `[min,max]`）、弦角限幅、不越段、直线段前视 | 时长、时间 |
| `camera/CameraOrientation.ts` | 平行传输标架、两段融合权重、阻尼、`stepTowards` 限速、末帧对齐 | 时长（只消费 `introEnd/outroStart/raw/delta`） |
| `camera/CameraRotation.ts` | 最小弧、显式上方向建基、帧率无关阻尼、单步限速 | 任何状态 |
| `camera/CameraTelemetry.ts` | 读数口径：`angleToTarget / headingError / angularSpeed / signedYawRate / createRollProbe` | 任何决策 |
| `camera/CameraSpeedProfile.ts` | 时间密度 `w(s)`、`warpProgress`、`positionProgress`、`peakSpeedOf`、`meanWeight` | 几何、时长上限 |
| `camera/CameraLegTrace.ts`（量测） | `traceLeg/traceLegs`、`sampleLegGeometry`、`endLookAtFor`、`arrivalPoseAt`、`LOOK_ERROR_BUDGET_DEG=40` | 产品行为（只读消费） |
| `camera/CameraComparison.ts`（量测） | 四变体对照、`VariantMetrics`、折角几何、B 的位置代价 | 同上 |
| `starfield/StarfieldStage.ts` | 阶段机、`arrivalWindow`、`labLoop`、`lastTravel`、`arrivedNode`、`getCameraSnapshot`、快照口径 | 曲线、时长算法 |
| `orbit/leg-resolution.ts` | 四档决策与双判据 `STANCE_POSITION_EPS=1e-3` / `STANCE_ANGLE_EPS=0.02` | 位姿推进 |

### 1.3 物理量清单：单位、定义域、时间轴、所有权

这张表是本轮最重要的产出之一：**「同一个量在两处被定义成不同的东西」正是 F10 / F12 的根因**。

| 量 | 单位 | 定义域 | 时间轴 | 所有权 | 备注 |
| --- | --- | --- | --- | --- | --- |
| `u` | 无量纲 | `[0,1]`，等弧长 | 无（纯几何） | `OrbitPlan.curve` | `getPointAt` 走的是弧长查找表 |
| `s`（位置进度） | 无量纲 | `[0,1]` | `profile ? warp(profile, ease(raw)) : ease(raw)` | `CameraMotion` | 端点严格等于停靠位；**未开降速时也不是 `raw`**（§2.1） |
| `raw`（时间进度） | 无量纲 | `[0,1]` | `elapsed / duration` | `CameraMotion` | 对外 `progress` 报这个 |
| `P`（镜头位置） | 世界单位 | 三维 | 每帧 | `OrbitSampler`（几何）+ `CameraMotion`（叠加 deviation） | `= rail + offset + deviation·残差` |
| 伴轨偏移 `o` | 世界单位 | 三维向量 | 每帧（`s` 的函数） | `OrbitSampler` | 端点 = `−T·7.2 + UP·0.85`；中段 `(−T·2.2 + UP·0.5 + N_h·2.6)` |
| `N_h`（横向法向） | 单位向量 | 水平面 | 每帧重算 | `horizontalPerpendicular(travel)` | **每帧由切向重新定义**，见 F03 |
| `lookTarget` | 世界单位 | 三维 | 每帧 | `CameraLookAhead` | `= rail点(u+Δ) + 当前 offset` |
| `forward` | 单位向量 | 球面 | 每帧 | `CameraOrientation` | 经阻尼 + 限速，**不保证**等于理想方向 |
| `angularSpeed` | 度/秒 | `[0, ∞)` | `dt` 上的一阶差分 | `StarfieldStage.frameAngularSpeed` | 暂停时为 `null`（不是 0） |
| `duration` | 秒 | `> 0` | 每段常量 | `resolveDuration` → 被 `resolveWindows` 改写 | 见 §5 |
| `introEnd / outroStart` | 无量纲**时间**进度 | `[0.02,0.60]` / `[0.40,0.98]` | 每段常量 | `CameraMotion` | 验收用它切巡航窗口；**作用在 `raw` 上，不在 `s` 上** |
| `κ`（曲率） | 1/世界单位 | `[0, ∞)` | 无（纯几何） | 轨道几何 | 伴轨偏移的导数由它主导（§2.2） |
| `deviation`（接轨偏差） | 世界单位 | 三维 | `1−join(s)` 衰减 | `CameraMotion` | 只在接轨 / 改道的头一段非零（§2.2 第 ⑤ 项） |
| `speedProfile` | 映射 `s↔t` | 每段 | 每段常量 | `CameraSpeedProfile` | 只在 `speedShaping > 0` 时存在 |
| `arrivalSnapAngle` | 弧度 | `[0, π]` | 末帧一次 | `CameraMotion` | 判「有没有靠末帧硬转」 |
| `maxOffset` | 世界单位 | `> 0` | 每段 | `OrbitSampler.maxOffset` | `= endpointOffset + edge·totalLength` |

**时间轴有两套，必须分清**：几何量（`u`、`totalLength`、`stances`）**没有时间轴**，
它们在规划阶段就固定了；运动量（`raw`、`s`、`P`、`forward`）**每帧重算**；
预算量（`duration`、`introEnd`、`outroStart`、`profile`）**每段算一次**。
`F10` 就是「把预算量的时间轴当成了运动量的时间轴」。

### 1.4 三条「同源」链与它们今天的分叉点

| 链 | 结构上是否同源 | 今天实际分叉在哪 |
| --- | --- | --- |
| 可见星轨 ↔ 摄像机参考系 | 是（同一个 `plan.curve`） | 无分叉（M01-R1.1 已消除） |
| 产品运动 ↔ 量测运动 | 是（同一个 `CameraMotion`） | **时间基准**：`traceLegs` 的多段累计时间 `t` 与每段 `activeLeg.duration` 混用（F10） |
| 计划几何 ↔ 运行时参数 | 否 | `plan.stances` 用**创建时**的 tuning 烘焙；`resolveArrivalFrame` 用**实时** tuning；`isAtNodeArrival` 用**默认** `CAMERA_TUNING`（F07，三份几何并存） |
| 证据 ↔ 提交 | 否 | 证据 JSON 不记 SHA / 分支 / 有效参数指纹（F14） |

---

## 2. 统一路径求值契约

CAMERA-03 的地基是一句话：**镜头位置必须能被写成一个显式函数，而不是一段过程**。

### 2.1 记号、单位与数据依赖（R1 修订：一张表说清）

上一稿在这里只写了四个式子，变量含义靠上下文猜，其中一处还是错的
（写了「未启用降速时 `warp` 是恒等」——实际是 `easeInOutCubic`）。这一稿把
**每个符号的单位、定义域、由谁写、被谁读**全部钉死，后面的所有公式只允许用这张表里的量。

| 符号 | 含义 | 单位 | 定义域 | 定义式（唯一来源） | 写者 | 读者 |
| --- | --- | --- | --- | --- | --- | --- |
| `t` | 本段引擎时间 | s | `[0, dur]` | `elapsed = min(elapsed+dt, dur)` | `CameraMotion` | 位置、朝向 |
| `dur` | 本段时长 | s | `[1.5, 8]` | §4.1 的三层改写 | `CameraMotion.resolveWindows` | 全部 |
| `raw` | **时间进度** | 无量纲 | `[0,1]` | `t / dur` | `CameraMotion` | 对外 `progress`、融合窗口 |
| `ease` | 缓动 | 无量纲 | `[0,1]→[0,1]` | `easeInOutCubic`；**导数峰值 3**（半程处 `12·0.5²`） | `math/easing` | `s`、速度 |
| `s` | **位置进度** | 无量纲 | `[0,1]` | `profile ? warp(profile, ease(raw)) : ease(raw)` | `CameraSpeedProfile` | 采样器 |
| `u` | 轨道**弧长**参数 | 无量纲 | `[uFrom, uTo]` | `uFrom + Δu·s` | `OrbitLeg` | `curve.getPointAt`、曲率、量测 |
| `Δu` | 带的符号跨度 | 无量纲 | 反向为负 | `uTo − uFrom` | `OrbitLeg` | 弧长、映射 |
| `κ` | 曲率 | 1/u | `≥ 0` | `‖dT/ds‖` | 轨道几何 | 包络、预算 |
| `ṡ` | 位置进度速率 | 1/s | `[0, 3/dur]` | `ds/dt` | 由上两行导出 | 速度预算 |
| `o` | 伴轨偏移 | 世界单位 | 三维 | `−p·T + r·UP + l·N_h`（`p,r,l` 各带 `edgeWeight`） | `OrbitSampler` | 位置、量测 |
| `deviation` | 接轨偏差 | 世界单位 | 三维 | 首帧 `起点 − 计划位`，`1−join(s)` 衰减到 0 | `CameraMotion` | 位置 |
| `P` | 镜头位置 | 世界单位 | 三维 | `Rail(u) + o(u) + deviation·(1−join(s))` | `CameraMotion` | 渲染、量测 |

三处**必须写清、上一稿写错或没写**的依赖：

1. **`s ≠ raw`，而且 `s` 即使不开降速也不是 `raw`。** `positionProgress(null, raw)`
   返回的是 `easeInOutCubic(raw)`（`CameraSpeedProfile.ts:214-220`）。于是
   **`s` 与 `raw` 的映射是非线性的，且导数峰值是 3**——这既是 126 u/s 的来源，
   也是「融合窗口按 `raw` 记、几何按 `s` 记」这条最容易搞错的地方。
2. **`introEnd / outroStart` 是 `raw` 空间的阈值，不是 `s` 空间的。**
   `CameraOrientation.ts:122-123` 是 `smoothstep(0, introEnd, input.raw)`，
   `CameraLegTrace.ts:341` 也是 `raw > introEnd`。所以把窗口换到弧长上必须过
   `ease`：`u_win = uFrom + Δu·ease(raw_win)`。上一稿直接把 `(0.2,0.65)` 当弧长比例用，
   是错的（实测换算后窗口宽得多，见 §2.5）。
3. **`u` 是等弧长的，`s` 是等时间的（经缓动）。** 任何「每单位 `u` 的导数」都要乘
   `|Δu|` 才是「每单位 `s` 的导数」，再乘 `ṡ` 才是每秒。


### 2.2 镜头速度的五项分解（R1 修订：从「一个公式」改成「五个可分别界定的项」）

上一稿只写了 `‖do/ds‖ ≈ κ·√(p²+l²)` 一项，把它当成了镜头速度的全部。
按源码复核，`OrbitSampler.sample` 里的偏移其实是**三段融合**：

```text
o_mid(s)  = −travel·pullBack(w) + UP·rise(w) + N_h·(midLateral·(1−w))     w = edgeWeight(s, 0.18)
o(s)      = lerp( lerp( o_mid(s), stance − rail, startW(s) ),  endOffset, endW(s) )
startW(s) = 1 − smoothstep(0, 0.18, s)        endW(s) = 1 − smoothstep(0, 0.18, 1−s)
```

于是 `dP/ds` 至少有五项，任何一项漏掉都会低估速度：

| 项 | 表达式 | 上界来源 | 实测/代入 | 今天是否被算进「峰速」 |
| --- | --- | --- | --- | --- |
| ① 轨道前进 | `arc · ṡ` | `ṡ ≤ 3/dur`，`arc/dur ≤ 42` ⇒ **≤ 126** | `departure→guardian` 峰值 55.8 | 是 |
| ② 折角转动 | `arc · σ(u) · κ·√(p²+l²) · ṡ` | `κ ≤ 1/0.29`（实测最小半径） | 实测 `‖do/darc‖` 峰值 **15.51** ⇒ 巡航 11.5 时 178 u/s | 部分（`peakSpeedOf` 采 96 点，见下） |
| ③ 包络导数 | `‖σ′(u)‖ · √(p²+l²) · ṡ` | `σ′` 只在新引入的包络上非零 | 若 `σ` 在 0.6 单位内从 1 收到 0.3 ⇒ `σ′≈1.17`，`√≈3.4` ⇒ 4 u/s | **否**（今天没有 `σ`） |
| ④ 边缘融合 | `‖w′(s)‖ · ‖o₀‖ · ṡ` | `smoothstep` 导数峰 `1.5/0.18 = 8.33`；`‖o₀‖` 从停靠 7.2 收到中段 2.2 | 系数上限 `8.33×5.6 = 46.7`（单位：u 每单位 s），**乘 `ṡ` 后才是 u/s** | **否** |
| ⑤ 接轨偏差 | `‖join′(s)‖ · ‖deviation‖ · ṡ` | `1.5/0.45 = 3.33` | 系数上限 `3.33×‖deviation‖`，改道时 `‖deviation‖` 可达十几 u | **否** |

`arc = |Δu|·totalLength`，`ṡ = ds/dt`（峰值 `3/dur`）。所以完整的点态上界是：

```text
v_cam(s) ≤ ṡ(s) · [ arc·(1 + σ·κ·√(p²+l²)) + ‖σ′‖·√(p²+l²) + ‖w′‖·‖o₀‖ + ‖join′‖·‖deviation‖ ]
```

**④⑤ 不能「把系数乘满」当上界**：它们只在 `s → 0`（或 `s → 1`）的窄区间非零，
而那里 `ṡ` 极小（`ease′` 在两端趋 0）。所以这两项的上界是**乘积在某点取的极值**，
不是两个峰值的乘积——这恰恰是「必须逐点算」（§2.3 第 2 条）的直接理由。
实测旁证：`departure→encounter` 的 ① 项只有 15.8 u/s，而逐帧实测峰是 **39.4 u/s**，
差的 23.6 u/s 全部来自 ②④⑤。

**三项诚实说明**（都是这一轮实测推翻上一稿的地方）：


1. **`κ·√(p²+l²)` 只能当下界。** 代入 `eternity` 的 `κ=2.941`、`√=3.406` 得 10.0，
   而实测 `‖do/darc‖` 峰值是 **15.51**（`encounter→guardian` / `guardian→encounter`），
   高 55%。原因：`(a)` 实测最小半径是 0.29 而不是 0.34（曲率在折角中心更尖）；
   `(b)` `p`、`l` 在端点附近被 ④ 放大。设计必须用**实测值**，不能只代公式。
2. **「峰速」这个词在上一稿被用混了。** `CameraSpeedProfile.peakSpeedOf` 只采 96 点
   （`peakSpeedOf(..., samples = 96)`），对一条 148.9 单位的腿等于每 1.55 单位一个点，
   而折角宽度只有 0.6 单位——**采不到尖峰**。实测同一段、同一映射只改采样点数：

   | 航段 | 96 点 | 401 点 | 逐帧实测 | 96 点低估 |
   | --- | --- | --- | --- | --- |
   | `departure→fortune` | 100.2 | 209.8 | **282.9** | 2.8× |
   | `courage→departure` | 80.0 | 247.1 | **243.8** | 3.0× |
   | `encounter→guardian` | 85.3 | 279.7 | **292.0** | 3.4× |

3. **④⑤ 今天靠 `lerp` 顺带产生，从未被单独界定。** 它们不是「小量」：
   ④ 在每段两端各出现一次，系数上限 46.7 u/单位 s，实测在
   `departure→encounter` 上与 ②⑤ 合计贡献 23.6 u/s；⑤ 只在接轨 / 改道那一段出现，
   但 `‖deviation‖` 可以比伴轨偏移还大。上一稿的 `v_offset` 完全漏掉了这两项。

> 判别力归属：② 由 RED 矩阵 R-10 的 Q-04 用固定 `v` 量化；③④⑤ 由 R-10 的 Q-07（新增）
> 在「回放已记录的位姿序列」上逐项拟合，任何一项对不上就说明分解不完整。


### 2.3 三个必要条件（R1 修订：第 2 条从「全局峰值」改成「逐空间位置」）

任何候选方案必须同时满足下面三条，否则不接受。

1. **偏移可微**：`dN_h/ds` 必须处处存在且有界。
   今天 `horizontalPerpendicular` 在 `|T.y| → 1` 时退回固定 `(1,0,0)`
   （`math/vector.ts:35-44`），`dN_h/ds` 在那里是冲激。当前航线 `T.y` 最低到 −0.6，
   还没触发；但它是一条**潜在**的不连续，F03 的一半在这里。
2. **速度预算是点态约束，不是全局峰值比较**：

   ```text
   ∀ s ∈ [s_win0, s_win1] :  v_cam(s) ≤ V_max
   v_cam 必须由 §2.2 的同一个求值函数给出，不许在规划器里另写一份近似
   ```

   三条理由，都有本轮实测支撑：

   - **(a) 全局峰值没有稳定取值。** 同一段、同一映射，只改采样点数：
     `peakSpeedOf(samples=96) = 100.2`、`401 = 209.8`、逐帧 = **282.9**
     （`departure→fortune`）。今天 `resolveWindows` 的比较
     `shapedPeak ≤ referencePeak` 两边用同一个 96 点采样器，所以它**只能证明「没有比不开降速更差」（相对），
     不能证明「没有超过绝对上限」**——F02 的实质就是这两件事被混成了一件。
   - **(b) 全局峰值不告诉你在哪里超。** 「轨道 55.8 + 折角 265」与「轨道 80 + 折角 240」
     的全局峰值几乎相同，但前者只要压折角、后者还要压轨道。只有点态约束能定位到 `u`。
   - **(c) `V_max` 有量纲，不能全域一个数。** `arc/dur ≤ 42` 只保证均值，
     长腿的合法峰值是 126；把它当全域上界会误伤最长那条腿（§5.2）。
3. **同一份 `Offset` 服务所有消费者**：渲染、量测、Camera Lab 叠加层读同一函数，
   不允许任何一处「为了指标好看」在本地重算偏移。


### 2.4 三个消费者今天各自取的时间基准

| 消费者 | 用的时间 | 用的参数来源 | 结论 |
| --- | --- | --- | --- |
| `CameraMotion.update` | `elapsed/duration`（本段） | `this.tuning`（实时） | 正确 |
| `CameraLegTrace.requiredRateAt` | 传入 `t`（多段时是**全局累计**）+ `activeLeg.duration`（本段） | 同一 tuning | **错位**：第 2 段起 `raw = t/duration > 1` 被夹到 1 |
| `CameraLabPanel` 采样 | 独立 rAF（10 Hz） | 读快照 | 与渲染帧不同步，只作观察用 |
| E2E 采样 | 独立 rAF（每帧）+ `performance.now()` | 读 `getCameraSnapshot` | 与 `handleFrame` **同队列不同顺序**，见 F13 |

### 2.5 实测巡航窗口（42 腿普查，R1 新增）

上一稿把「途经」定义成「节点严格落在 `(uFrom, uTo)` 之间」，等于假设窗口是整个航段。
按 §2.1 第 2 条（窗口是 `raw` 空间、要过 `ease`）换算后，实测完全不同：

```text
窗口（raw）  introEnd ∈ [0.035, 0.600]   outroStart ∈ [0.400, 0.891]
窗口（弧长） u ∈ [uFrom + Δu·ease(introEnd),  uFrom + Δu·ease(outroStart)]
```

`ease(0.18) = 0.0233`、`ease(0.72) = 0.9122`——一条**看起来只占 54% 宽**的窗口，
在弧长上实际占 **89% 宽**。所以「窗口」比直觉宽得多，但**两端各有一小段被融合吃掉**，
而折角往往正好落在被吃掉的那一端。

三条由实测得到、上一稿说错的结论：

1. **折角分两档。** `eternity`（折角 98.4°、最小半径 0.29–0.34）、`fortune`（90.2°/0.39–0.40）、
   `courage`（34.0°/1.58）是**锐角档**；`encounter`（6.0°/5.81–12.7）与 `wish`（9.9°）
   是**缓角档**。分界用 `minRadius < 2.0`，可判定。
2. **红点的判据是「窗口 ∩ 锐角档 ≠ ∅」，不是「节点在航段内」。**
   按这条规则数出 **23 条**，实测 24 条，差的那一条是下面第 3 点的 `L-24`
   （唯一例外）——**名单还换了 4 条**：
   `L-03 departure→wish`（窗口在 `eternity` 之前就结束，实测 11.7°，绿）与
   `L-08 encounter→wish`（实测 2.4°，绿）**不在**红名单里；
   `L-20 fortune→guardian`（窗口含 `courage`，实测 51.9°）与
   `L-41 guardian→fortune`（实测 54.6°）**必须加进**红名单。
   上一稿的 24 条计数对、成员错，属于「用错的判据得到对的数」。
3. **还有一条红不来自折角，而来自出发残余泄漏。**
   `L-19 wish→departure` 的窗口里只有缓角 `encounter`，实测巡航误差却是 **99.6°**：
   它的出发窗口残余在 `introEnd` 处已达 **99.59°**，整个巡航段都在追这 100°。
   这是上一稿完全没有识别的第三类缺陷，单列进 §5.2 的「出发残余」指标。

> 42 条的逐条数据（时长、窗口、窗口内的星、实测巡航误差峰、判定）在
> `M01-CAMERA-03-RED-MATRIX.md §2.1`。本节的职责是给出**规则**，那一节给**明细**。


---

## 3. 运动模型候选

约束（任务书给定，本轮不得违反）：保留星辰世界坐标；保留**统一可见星轨**；
真实连续穿越（不许逐站停靠）；不许靠放大前视容差规避。

### 3.1 候选 A —— 曲率自适应伴轨偏移

把 §2.2 第 ② 项里的 `√(p²+l²)` 乘一个随曲率下降的系数：

```text
λ(u) = clamp( √(p²+l²)_target / √(p²+l²)_nominal , λ_min, 1 )
     = clamp( V_max / ( κ(u)·v_ref·√(p₀²+l₀²) ) , λ_min, 1 )
```

或等价的启发式（不用 `v_ref`，只按半径比）：

```text
λ(u) = smoothstep( R_c , R_c/4 , r(u) )      r = 1/κ，R_c 为「开始收拢」的半径
```

- **改什么**：`Offset` 的横向与后撤分量（中段值），端点仍由 `edgeWeight` 收拢到
  `arrivalDistance`，所以停靠构图**逐位不变**。
- **不改什么**：`plan.curve`（星轨）、`stances.lookAt`、`duration`、朝向算法。
- **解析收益**：② 项直接乘 `λ`。取目标 `V_max = 50`、按实测 `‖do/darc‖ = 15.51`：
  `λ = 50/(15.51×11.5) = 0.28`；若按峰值速率（`ṡ` 取 `3/dur` 的最大值）则 `λ = 0.09`。
- **但 A 只压 ②，不压 ④⑤**：边缘融合项与接轨偏差项与 `λ` 无关，
  实测在 `departure→encounter` 上 ②④⑤ 合计 23.6 u/s。
  单独改 `λ` 无法满足 §2.3 的点态预算。**这是 A 与 D 的分工，也是 D 存在的理由。**
- **风险**：折角处镜头贴轨更近，构图变化；`λ_min` 是纯观感参数。
- **需要用户决定**：`R_c` 或 `V_max` 的**取值**（本文只给区间与代价）。


### 3.2 候选 B —— 连续稳定伴轨标架

把 `N_h(u) = horizontalPerpendicular(travel)` 换成沿轨道**平行传输**的横向标架：

```text
N(u₀) = 归一化( UP × T(u₀) )                 （起点与今天同一个方向，构图不变）
N(u)  = minimalArcRotation 把 N 沿 u 连续搬运   （与 CameraRotation.minimalArcRotation 同一套数学）
```

- **改什么**：`N_h` 的来源，从「每帧按水平面重算」改成「沿弧长传输」。
- **收益**：
  1. `dN/ds` 由 `−κ_geo·T` 给出，**处处有界**，满足 §2.3 条件 1；
  2. 近竖直切向不再退化成固定 `(1,0,0)`；
  3. 它是候选 A/D 的**前置条件**——偏移场要先可微，包络的解析上界才成立。
- **诚实结论**：**B 单独不改任何今天的可测指标**（当前航线没触发退化）。
  它的价值是把「潜在不连续」变成「不会发生」，并且让 A/D 的界可证。
  这一点必须写进报告，不能包装成「B 也解决了问题」。

### 3.3 候选 C —— A + B

按依赖顺序：B 提供可微标架 → A 在可微标架上做包络。收益与 A 相同，条件 1 同时满足。

### 3.4 候选 D —— 速度预算偏移包络（推荐，R1 重写）

上一稿把 D 定义成 `σ(u) = clamp(V_budget / (κ·v̂·√(p₀²+l₀²)), σ_min, 1)`，
**只压了 §2.2 的第 ② 项**，等于假设 ③④⑤ 可以忽略。实测不是这样（④ 单独就有 ≈47 u/s）。
D 的定义必须改成**按项分账的预算**：

```text
输入：V_max [u/s]（镜头实际位置的绝对上界，不是轨道速度）
      其余四项由 §2.2 的同一个求值函数在规划期逐点算出

① 轨道项   r₁(s) = arc·ṡ(s)                        ← 由时长决定，包络动不了
④ 融合项   r₄(s) = ‖w′(s)‖·‖o₀‖·ṡ(s)               ← 由 companion.edge 决定
⑤ 接轨项   r₅(s) = ‖join′(s)‖·‖deviation‖·ṡ(s)      ← 只在接轨 / 改道那一段非零
③ 包络项   r₃(s) = ‖σ′(u)‖·√(p²+l²)·ṡ(s)          ← 自己产生、必须计入自己的预算
② 折角项   r₂(s) = arc·σ(u)·κ·√(p²+l²)·ṡ(s)

求 σ(u) 使  r₁ + r₂ + r₃ + r₄ + r₅ ≤ V_max   逐点成立
```

- **③ 是这一稿新增的、也是最容易漏的**：把 `σ` 收得越急，`σ′` 越大 ⇒ ③ 越大。
  `σ` 在折角两壁的过渡宽度 `W` 上从 1 收到 `σ_min`，则 `σ′ ≈ (1−σ_min)/W`，
  ③ ≈ `(1−σ_min)/W · √(p²+l²) · ṡ`。取 `W = 0.6`（折角宽度）、`σ_min = 0.3`、
  `√=3.4`、`ṡ = 0.375`（8 s 腿的峰值速率）⇒ ③ ≈ **1.5 u/s**，可忽略；
  但若把 `W` 收到 0.1，③ 就变成 9 u/s，**再收窄反而更慢**。
  所以 D 有一个**最优过渡宽度**，不是一个越陡越好的开关。这是上一稿没有的结论。
- **④ 不是 `σ` 的职责**：它由 `companion.edge=0.18` 决定，唯一改法是改这个参数——
  那会改端点收拢速度（构图）。所以 D 的默认档必须把 ④ **显式记账**：
  `V_eff(u) = V_max − r₄(u) − r₅(u)`，剩下的才是给 ②③ 的额度。
  这一条把「包络够不够」变成了可算的减法，而不是试参数。
- **⑤ 触发 L3 之外的第四种处置**：改道时 `‖deviation‖` 由「距离当前位置多远」决定，
  规划期不可预知。所以 D 对 ⑤ 只能**事后核账**（把实测值写进 `DurationAdjustment`），
  不能事前压住——这一点必须如实写，不能假装包络能兜住改道。
- **为什么它比 A 好**：`λ_min`/`R_c` 是观感系数，判不出「收得够不够」；
  `V_max` 直接就是量测口径，**能不能过是可算的**。
- **为什么它比「提高 `speedShaping`」好**：降速把整段变长（M01-CAMERA-02 §7 的两条
  峰速超限就是它带来的），而包络只改镜头离轨的距离，不改时长。两者正交，可分开决策。
- **代价（必须报给用户）**：折角处镜头几乎贴着金轨。按 `V_max=50`、`ṡ` 取巡航折算值：
  `κ=2.941` 处 `√(p²+l²)` 从 3.406 降到 ~1.35 —— 相当于 `lateral 2.6 → ~1.0`。
  折角处「金轨从侧前方掠过」的构图会变成「金轨从正下方掠过」。
- **风险（保留上一稿结论）**：`σ` 若随 `v̂` 变化（`v̂` 由 `s(t)` 决定，而 `s` 又依赖
  `profile`），会形成弱耦合。必须用**巡航速度常量**做 `v̂`，让 `σ` 只依赖 `u`，
  否则偏移场不再是 `u` 的纯函数，§2.1 的函数式契约就破了。

> **本轮不做的事**：不选 `V_max` 的值。默认 `V_max = ∞`（即 `σ ≡ 1`、`r₃ = 0`），
> 行为与今天逐位相同。这样才能满足「不改默认行为」。

### 3.5 四方案对照

| | 改几何 | 改时长 | 改构图 | 能压住哪几项 | 单独可过点态预算 | 需用户定 |
| --- | --- | --- | --- | --- | --- | --- |
| A 曲率自适应偏移 | 否（只改偏移） | 否 | 折角处是 | 只压 ② | **否**（④⑤ 与 `λ` 无关，实测已占 23.6 u/s） | `R_c` / `λ_min` |
| B 稳定标架 | 否 | 否 | 否 | 只保证 ② 可微 | 否（单独） | 无 |
| C = A+B | 否 | 否 | 折角处是 | ②（可证） | 否（同 A） | 同 A |
| **D 按项分账包络** | 否 | 否 | 折角处是 | **②③，且给 ④⑤ 显式扣账** | **接近（⑤ 只能事后核账）** | **`V_max`** |

**为什么不选「删节点 / 逐站停靠 / 放大 `maxChord`」**：
前者改世界坐标（禁止）；中者把穿越变成停靠（产品语义变了，M01-CAMERA-02 §3 已量到
`arrivalSnap 13°` 的代价）；后者是「看着墙上」（CAMERA-MOTION §10.5 已记录）。


---

## 4. 速度规划与时长可行性

### 4.1 三个下界

`duration` 现在是三次改写的结果，顺序不能乱：

```text
d₀ = max( clamp(arc / cruiseSpeed, 1.5, 3.4), arc / maxMeanSpeed )      geometry
d₁ = max( d₀ , intro + outro + max(minCruise, cruiseTurn/ω) )          turning
d₂ = min( ceiling , max( d₁ , d₀ · ∫w ds ) )                          curve-speed
ceiling = min( 2.5·d₀ , 8 )
```

### 4.2 最终可行性确认（F02 的解法，R1 修订：改成点态）

今天 `resolveWindows` 的最后一步是：

```ts
actual = shaped;                     // shaped 可能已经被 ceiling 夹住
this.shapingSkipped = false;
```

它**没有**再确认任何绝对约束；唯一的把关是循环里的
`shapedPeak <= referencePeak`（`CameraMotion.ts:672-676`），而：

- 它比较的是**相对**值（开降速 vs 不开降速），不是绝对上限；
- 两边都用 `peakSpeedOf(..., samples = 96)`。实测同一段只改采样点数：
  100.2 / 209.8 / 282.9 —— **两边一起漏掉同一个尖峰**，比值照样是 1.0，
  于是「没有变差」通过了，「没有超限」从来没被检查；
- 夹在 `ceiling` 上时循环最多跑 2 次就退出，`actual` 停在 `ceiling`，
  函数**静默返回一个仍然超速的映射**。

设计（CAMERA-03 实现，本轮只写契约）：

```text
confirm(tuning, leg, profile, actual) → {
  ok, violations: [{ u, term, value }], worstU, worstValue, reason
}

四条判定，全部用与量测同一口径的求值函数（§2.2 的五项）：
  (1) 点态预算   ∀ s ∈ [s_win0, s_win1]: v_cam(s) ≤ V_max
                 报告违反点的 (u, 哪一项, 值)，而不是只报一个全局峰
  (2) 角速度     ∀ 帧: ‖Δq‖/Δt ≤ ω_max · (1+ε)
  (3) 偏移       ∀ s: ‖o(s)‖ ≤ OrbitSampler.maxOffset
  (4) 窗口可行   intro·dur ≥ introTurn/ω_max 且 (1−outro)·dur ≥ outroTurn/ω_max
                 即两个融合窗口没有被 clamp 截断（见 §4.5）
不 ok → 进入 §4.3 的降级阶梯，并把 violations 写进 DurationAdjustment。
```

**为什么必须是点态**（三条实测理由已在 §2.3 给出，这里只补一条工程理由）：
`violations` 里的 `(u, term)` 直接告诉修法——落在 ② 就动包络、落在 ④ 就动 `companion.edge`、
落在 ① 就是时长给少了。全局峰值只报一个数，修法只能靠猜。

`capped` 的语义也要改：今天是「转身需求撞上限」，应改成
**「最终确认不通过」**，否则 `capped: true` 既可能是慢动作也可能是超速，读不出来。


### 4.3 不可行降级阶梯（四级，逐级显式）

| 级 | 动作 | 代价 | 允许默认启用 |
| --- | --- | --- | --- |
| L0 | 正常：`d₂` 满足三条 | 无 | 是 |
| L1 | 延长到 `ceiling` | 变慢（≤ 2.5×d₀ 且 ≤ 8 s） | 是（已存在） |
| L2 | 放弃本段降速，记 `shapingSkipped` | 急弯仍滞后 | 是（已存在） |
| L3 | 收小偏移包络（只在本段，`σ` 临时下调） | 构图临时变 | **否**（需用户批准） |
| L4 | 标记 `infeasible`，照常飞但把超限量写进 `DurationAdjustment` | 判据不过，**如实报** | 是（最后一道） |

**L3 与 L4 的区别是本设计的关键**：L3 改观感换指标，L4 什么都不改只承认失败。
默认只允许 L0/L1/L2/L4 —— 也就是**不偷偷用观感换指标**。

### 4.4 「2.5×」和「8 s」谁在管（数字换成实测）

用 `2.5·d₀` 与 `8` 取更紧的一条（CAMERA-02 的修复）。实测含义：

| 航段 | 弧长（实测） | d₀ | ceiling | 谁起作用 | 实测 dur |
| --- | --- | --- | --- | --- | --- |
| `guardian→wish`（08） | 67.95 | 3.4（撞 maxDuration） | min(8.5, 8) = **8** | 8 s | 8.00 |
| `courage→fortune` | 16.76 | 1.5（撞 minDuration） | min(3.75, 8) = **3.75** | 2.5× | 3.75 |
| `courage→guardian` | 17.52 | 1.523 | min(3.81, 8) = 3.81 | 无（不需要延长） | 1.58 |

结论：**短段永远由 2.5× 管**，而短段的 `d₀` 被 `minDuration=1.5` 顶住，
所以「极短航段装不下转身」是结构性的（F06）。可选解法只有两个，
都要用户定：抬高短段的 `2.5×`，或允许短段用到 8 s 绝对值。

### 4.5 融合窗口的硬上限（R1 新增：出发 / 抵达分别记账）

窗口两条夹紧式（`CameraMotion.ts:686-692`）本身就是硬上限：

```text
introEnd  = clamp( introSeconds / dur , 0.02, 0.60 )
outroStart= clamp( 1 − outroSeconds / dur , 0.40, 0.98 )
```

- `introEnd = 0.60` 被撞到 ⇒ 出发融合最多只有总时长的 60%，多出来的转身**必须**在
  更短的时间里完成 ⇒ 出发侧残余。42 腿实测恰好 **3 条**撞上：`encounter→departure`、
  `wish→eternity`、`courage→fortune`，**全部是反向 180° 的短腿**；残余分别 0.66° / 3.24° / 2.80°。
- `outroStart = 0.40` 被撞到 ⇒ 抵达窗口占了 60% 的时长，另一侧的 `intro+minCruise`
  被压到几乎为零。实测只有 1 条：`encounter→wish`，它的抵达残余是 **101.99°**。
- **窗口被截断不等于一定超限**（`encounter→departure` 残余 0.66° 就还能接受），
  所以它是**结构性风险标记**，不是判据本身。真正的判据是 §5.2 的两个残余角，
  而这个标记的作用是：一旦残余超标，能从标记直接读出「是窗口不够，还是限速跟不上」。


---

## 5. 验收口径

判据分「沿用」与「新增」两类。**沿用的一个字不改**；新增的只加不减。

### 5.1 沿用（M01-CAMERA-02 任务书）

| 指标 | 阈值 | 窗口 |
| --- | --- | --- |
| 巡航前视误差峰 | ≤ 30° | `(introEnd, outroStart)` |
| 巡航前视误差均值 | ≤ 15° | 同上 |
| 超 40° 持续偏差 | ≤ 0.2 s | 同上 |
| 末帧对齐 | ≤ 一帧限速步长（60 fps 下 1.58°） | 末帧 |
| 暂停 / 恢复 / 改道连续 | 首帧位移 ≤ 一帧步长 | 接续帧 |

### 5.2 新增（R1 修订：线速度拆两条，残余角拆两条）

| # | 指标 | 口径 | 阈值 | 为什么需要 / 与上一稿的差别 |
| --- | --- | --- | --- | --- |
| N1 | **轨道参考速度** | `arc·ṡ`，即轨道点自己的速度 | ≤ `3·arc/dur ≤ 126` | 只用来判「时长给够没有」。`arc/dur ≤ 42`（`maxMeanSpeed`）⇒ 峰值 ≤ 126 是**恒等式**，不是判据 |
| N2 | **镜头实际速度** | `‖ΔP/Δt‖`，逐帧，P 含 `o` 与 `deviation` | ≤ `V_max`（用户定；未定前记 `unbounded`） | 这才是「会不会冲出去」。**实测基线最高 321.2**（`departure→guardian`），是它自己轨道参考速度 55.8 的 **5.75 倍**。把 126 当镜头指标，等于用 N1 的恒等式去判 N2 |
| N3 | 线速度（相对） | 与基线同段同帧率对比 | 新 ≤ 旧 × 1.00 | 「不加速任何一处」，与 N2 是两条：N2 管绝对、N3 管相对 |
| N4 | 角速度 | `‖Δq‖/Δt`，逐帧 | ≤ `maxTurnRate`（95°/s）+ 1e-6 | 已有，扩到 42 腿 |
| N5 | **出发超额** `introExcessDeg` | `introResidualDeg（窗口结束帧视线误差）− steadyLookCruiseDeg（巡航窗口视线误差中位数）` | ≤ 1.58°（60 fps 一帧步长） | **新增**。不能直接比 0：巡航本身有稳态偏置（中位数 0.86–68.17°）。直接判会标红 26 条，减掉稳态后 **10 条**，最坏 **94.68°**（`wish→departure`） |
| N6 | **抵达硬转** | `arrivalSnapAngle`（已有字段） | ≤ 1.58° | 已有，但上一稿与 N5 混成一条。实测 8 条超标：3.09°–101.99° |
| N7 | 加速度（收敛性） | `‖Δv‖/Δt` 在 30/60/120/240 fps 下的序列 | 相邻两档差 ≤ 10%，且 240 fps 不再单调上升 | 新的、最关键的一条：C² 连续才收敛 |
| N8 | 偏移 | `‖o‖` | ≤ `OrbitSampler.maxOffset` | 已有，扩到 42 腿 |
| N9 | 稳定性 | 同一输入跑两次，逐帧逐位相等 | 严格 | 防「结果依赖调用顺序」 |

**N1 与 N2 为什么必须分开**：上一稿的「线速度（绝对）≤ 126」把两个量写进了一格，
于是同一段里「不能用 50 冒充全域上界」和「峰值合法到 126」互相打架。事实是：

- 126 是 N1（轨道点）的上界，且 `arc/dur ≤ 42 ⇒ 3·arc/dur ≤ 126` 是**恒等式**——
  它永远成立，所以它抓不住任何缺陷；
- N2 实测 321.2，是 N1 的 5.75 倍。真正会「冲出去」的是 N2，而它今天**没有任何判据**。

所以正确的写法是：N1 留作**记录量**（写进 `DurationAdjustment`，用来判断「时长给够没有」），
N2 才是**判据**，其阈值等 P1。

**N5 与 N6 为什么必须分开**：它们是两个方向上的失败，修法完全不同。

- **出发侧失败** ⇒ 从第一帧起就落后，误差会**泄漏进整个巡航段**。
  `wish→departure` 的出发残余 99.59°，巡航误差峰 99.6°——它其实**没有任何折角问题**
  （窗口里只有缓角 `encounter`），全靠这一条才红。合成一个「末帧对齐」指标会把它记成绿，
  因为它的末帧确实对齐了。
- **抵达侧失败** ⇒ 最后一帧一次性补完，是**一帧内**的硬转。
  `guardian→courage` 抵达残余 13.00° = `779.8°/s × 1/60`（M01-CAMERA-02 方案 C 的实测值）。

**N7 为什么必须是「收敛性」而不是「阈值」**：阈值可以靠调参糊过去，
收敛性不能——它直接检验路径是不是 C²。今天折角处的尖峰在任何阈值下都能
「调到刚好不超」，但一换帧率就露馅（30→480 fps 依次 146.7 / 207.1 / 240.1 / 246.7 / 273.0）。


### 5.3 性能代价

`measureTurnBudget` 若从 32 点改为等弧长密采样（F04），代价是**每段一次**
（不是每帧）：按 `Δs = 0.05` 计，最长腿 `departure → guardian` 弧长 148.9
（`guardian` 恰在 `u = 1`，等于全程长度）需 ~2980 次 `getPointAt`。
预算上限：单段 ≤ 5 ms（在 60 fps 下不可见）。RED 里要有一条计时用例钉住它。

---

## 6. 文件级任务规划

### 6.1 新增（CAMERA-03 实现阶段，本轮不建）

| 文件 | 职责 | 依赖 |
| --- | --- | --- |
| `src/engine/camera/CompanionOffsetField.ts` | 偏移场的**唯一**定义：`σ(u)`、传输标架 `N(u)`、`offsetAt(u, s)`。纯函数，无状态 | `OrbitSampler.tangentAt`、`CameraRotation.minimalArcRotation` |
| `src/engine/camera/CameraFeasibility.ts` | §4.2 的三条确认 + §4.3 的阶梯决策，输出 `FeasibilityReport` | `CameraSpeedProfile.peakSpeedOf`、`CompanionOffsetField` |
| `src/engine/camera/CameraPathEvaluation.ts` | §2.1 的单一求值：`evaluate(t) → { position, railU, offset, travel, lookTarget }` | 上面两个 + `CameraLookAhead` |
| `tests/fixtures/journey-orbit.ts` | **生产派生**的航线夹具：`createJourneyOrder(seed)` + `STAR_NODES` → `anchors` | `src/features/journey/data/**`（tests/ 不受 engine 边界规则约束） |
| `tests/engine/camera-leg-matrix.test.ts` | 42 有向航段 × 种子 | 上一条 |
| `tests/engine/camera-feasibility.test.ts` | 可行性确认与降级阶梯 | `CameraFeasibility` |
| `tests/engine/camera-acceleration.test.ts` | 加速度收敛性 | `CameraLegTrace` |
| `tests/security/canary-isolation.test.ts` | S01-B 凭据隔离 | `scripts/lib/canary-env.mjs`（新增） |

> `tests/` 下的夹具可以 import `src/features/**`：`eslint.config.js:109` 的 engine
> 边界规则 `files: ['src/engine/**/*.{ts,tsx}']` 不覆盖 `tests/`。
> 这条不是绕过规则，而是**把「种子 → 顺序 → 曲线」的唯一来源留在生产代码里**，
> 避免再出现 `CameraComparison.test.ts` 那样手抄 `ROUTE` 的夹具（见 F14）。

### 6.2 修改

| 文件 | 改什么 | 不动什么 |
| --- | --- | --- |
| `orbit/OrbitSampler.ts` | `sample()` 改为调用 `CompanionOffsetField`；标架换成传输标架 | 端点锚定、`maxOffset` 语义、`tangentAt` 零分配 |
| `camera/CameraMotion.ts` | 用 `CameraPathEvaluation` 求值；`capped` 语义改为「确认不通过」；接 `FeasibilityReport` | 暂停语义、`deviation` 45% 窗口、限速与末帧对齐 |
| `camera/CameraConfig.ts` | 新增 `companion.vMax`（`V_max`，默认 `Infinity`）、`offsetEnvelope.minScale`、`offsetEnvelope.width` | **`CAMERA_TUNING` 现有 18 个可调量的数值** |
| `camera/CameraLegTrace.ts` | `requiredRateAt` 用**本段相对时间**（F10）；新增 `introResidualDeg`、`railPeakSpeed`、`cameraPeakSpeed` 三个字段（N1/N2/N5） | 所有既有指标口径 |
| `camera/CameraLookAhead.ts` | `MIN_CHORD_ARC` 降级为二分容差（P4 选项 ②+④）；返回值加**后置弦角复核**；新增 `chordBudgetViolated` | 「不越段」约束、`maxChord` 数值 |
| `camera/CameraSpeedProfile.ts` | `peakSpeedOf` 改为点态求值 + 可配采样数（默认 ≥ 512）；返回 `(peak, atU)` 而不是单个标量 | `w(s)` 密度公式、`meanWeight` 语义 |
| `camera/CameraComparison.ts` | 09 的四变体用同一改道起点（F11）；新增 `variant D` | 既有四变体的定义 |
| `starfield/StarfieldStage.ts` | `isAtNodeArrival` 用实时 tuning（F07）；`getOrbitSnapshot().tuning` 报实时值（F14） | 阶段机、`labLoop`、快照字段 |
| `scripts/m01camera02-evidence.mjs` → 更名/扩展 | 写 SHA、分支、dirty 标记、有效参数指纹、`playwright.config.ts` 哈希 | 既有 JSON 字段 |
| `scripts/m01fc-canary.mjs` | 最小子进程环境白名单 + `try/finally`（S01-B） | 判定三项 |

### 6.3 禁止修改

| 对象 | 理由 |
| --- | --- |
| `src/features/journey/data/nodes.ts` 的 `position` | 任务书：不许移动星辰 |
| `src/features/journey/data/route.ts` | 路线语义属产品 |
| `docs/evidence/**` 已有文件 | 不许删改历史失败证据 |
| 既有测试的阈值与用例名 | 不许降断言 |
| `main` 分支、`feat/memoria-rebuild` | 任务书禁止 |

### 6.4 依赖顺序

```text
B（传输标架，可微）
   ↓
D（偏移包络，需要可微才可证界）
   ↓
CameraPathEvaluation（单一求值）
   ↓
Feasibility（最终确认）  ← 需要 evaluation 才能与量测同口径
   ↓
F10 / F11 / F07 / F14 的修正（各自独立，可并行，但必须在 evaluation 之后才不返工）
   ↓
RED 矩阵全量 → 浏览器证据 → 报告
```

**为什么 F10/F11 可以并行**：它们是量测与对照的口径问题，不改产品行为。
**为什么要放在 evaluation 之后**：否则新的求值函数一进来，刚修好的口径又要改一次。

### 6.5 回退策略

| 层 | 回退手段 | 影响面 |
| --- | --- | --- |
| 参数 | `V_max = Infinity` ⇒ `σ ≡ 1`、`r₃ = 0`，逐位回到今天 | 单点 |
| 代码 | 每个文件一个 commit；`git revert <sha>` 单文件回退 | 单文件 |
| 阶段 | RED 全绿才允许改默认参数；改默认参数单独一个 commit | 可回退到「实现但不启用」 |

---

## 7. 必须由用户决定的产品决策

| 编号 | 决策 | 选项 | 各自代价（实测/解析） |
| --- | --- | --- | --- |
| **P1** | 镜头实际速度的绝对上界 `V_max` | ① 不设（现状：实测峰 **321.2** u/s）② `V_max = 126`（与轨道参考上界同量级）③ `V_max = 50` ④ 分档：锐角档 126 / 缓角档 50 | ②在 `eternity` 处 `r₁+④` 已占 ~73（8 s 腿），留给 ②③ 的额度只剩 ~53 ⇒ `σ≈0.30`，`√(p²+l²)` 从 3.4 收到 ~1.0（接近贴轨）；③`σ≈0.13`，几乎完全贴轨。三种都改折角构图，**必须由用户定** |
| **P2** | 短腿装不下转身怎么办 | ① 维持 2.5×（现状：`courage→fortune` 用满 3.75 s，`guardian→courage` 抵达残余 13.00°）② 短腿允许到 8 s ③ 允许分两段（逐站停靠） | ②6 条短腿最长 +4.25 s；③产品语义从「穿越」变「停靠」，M01-CAMERA-02 已否 |
| **P3** | `speedShaping` 是否启用 | ① 维持 0 ② 全局 4.5 ③ 按航段类型 | ②M01-CAMERA-02 实测两条正向腿越过 50 u/s；③仍要先解决 P2。**注意：`speedShaping` 只改 ① 的时间分配，对 ②–⑤ 无效**——它不是本轮的解法 |
| **P4** | **最小前视距离与弦角限幅的关系（R1 重新设计）** | 见下方 §7.1 | 见下方 §7.1 |
| **P5** | 42 条腿的巡航判据是否全域生效 | ① 只对「旅程实际会飞的 7 段」② 对全部 42 段 | ②实测：24 红 / 18 绿，红的原因分三类（锐角在窗口、出发残余泄漏、窗口被截断），**判据本身在 42 腿上可判**（见 RED §2），所以建议 ②，但这会把「Lab 任意起终点」也纳入验收 |

**本轮不改任何一个。** 这五条都写进报告 §5，等用户拍。

### 7.1 P4 的重新设计（R1）

上一稿把 P4 写成「`MIN_CHORD_ARC` 调到 1.0–3.0 还是维持 0.6」，**方向是错的**：
0.6 是「前视距离的**下界**」，而 22° 是「弦角的**上界**」，两者方向相反，调大只会更糟。

**几何事实**（圆弧半径 `r`，沿弧长看 `L` 远，弦角 = `L/(2r)`）：

| `r`（实测最小半径） | `L = 0.6` 时的弦角 | 满足 22° 所需的 `L` |
| --- | --- | --- |
| `eternity` 0.29 | **1.034 rad = 59.3°** | `2×0.29×0.384 = 0.223` |
| `fortune` 0.39 | 0.769 rad = 44.1° | 0.300 |
| `courage` 1.58 | 0.190 rad = 10.9° | 1.213 |
| 直线段 | 0 | 上限由 `lookAhead.max=16` 给 |

也就是说：**在最小半径处，「前视 ≥ 0.6 单位」与「弦角 ≤ 22°」不可能同时成立。**
今天源码选的是前视（`CameraLookAhead.ts:148` 用 `MIN_CHORD_ARC/total` 当二分下界，
`:164` 直接返回回拉后的 `lo`，**从不复核弦角**），代价就是折角处实际弦角 44–59°，
与实测巡航误差峰 133–157° 完全对应。

四个选项：

| 选项 | 做法 | 代价 |
| --- | --- | --- |
| ① 维持 | 0.6 当下界、22° 当上限 | 折角处限幅形同虚设（现状） |
| **② 降级为容差（推荐）** | `MIN_CHORD_ARC` 只当**二分数值容差**（1e-3），前视距离由弦角预算决定 | 折角处前视压到 0.22 单位，方向由极小位移决定 ⇒ 需一个 `L_floor = 0.05` 防数值噪声；且短段「不越段」约束会先于弦角生效 |
| ③ 抬 `maxChord` 到 59° | 承认折角处就是斜着看 | 22° 是 M01-CAMERA-02 已验收判据（30°/15°/0.2 s）的**基础前提**，改它等于换判据 |
| ④ 写成显式函数 | `L(u) = clamp(2·r(u)·θ_max, L_floor, max)`，与 ② 等价 | 无额外代价，但必须配一条**后置断言**：返回值反算弦角 ≤ θ_max + tol，否则置 `chordBudgetViolated` |

**推荐 ②+④**，理由：弦角上限是**感知**约束（「斜着看墙」），前视距离是**构图**约束；
在折角处人本来就是看弯心而不是看 0.6 单位外，所以牺牲前视、保住弦角，
比反过来更符合「真实连续穿越」。但**这确实改观感**，所以要用户拍。

无论选哪个，都必须加两件今天没有的东西：
1. **后置断言**（选了就必须复核，而不是回拉了就当满足）；
2. **`chordBudgetViolated` 记入 `LegTraceSummary`**，让「限幅失效」变成可计数的事实，
   而不是靠人肉从 133° 的误差峰去反推。


---

## 8. 未决与阻断

| 项 | 状态 | 说明 |
| --- | --- | --- |
| 本地未推送提交 `0c5b5a8` | **未决** | 含帧率一致性测试与 `CameraLegTrace` 三处量测假象修复；**不在本轮基线**（基线是 `b4b587e`）。要么另行推送，要么丢弃，需要用户定 |
| `V_max` 取值 | 待 P1 | 无值就无法实现候选 D 的默认档（默认 `Infinity`，即不启用） |
| 短腿上限 | 待 P2 | 决定 F06 是修还是记 |
| GPU 机器重录 | 待用户 | 本机录像 5 fps，判据靠逐帧采样而非录像 |
| F01–F14 的修复优先级 | 由 RED 矩阵决定 | 先红后修，不猜 |

**阻断项：无。** 本轮设计不依赖任何未确定的外部条件，可以进入独立复审。
