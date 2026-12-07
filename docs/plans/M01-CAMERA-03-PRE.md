# M01-CAMERA-03-PRE · 运动模型设计冻结

**模式**：DESIGN_ONLY / READ_ONLY。本文只做调查、数学推导、方案设计与文件级规划。
本轮**没有**修改任何生产代码、默认参数或测试断言。

- 基线：`b4b587e37c52d26cb64d7cff6a7004b9fcc79c10`（分支 `fix/m01-camera-follow`）
- 本文所在分支：`fix/m01-camera-03-pre-r2`（从 `1f8df31` 起）
- 状态：见 `docs/reports/M01-CAMERA-03-PRE.md`

**R2 修订（本轮，DESIGN_CORRECTION_ONLY）**：本轮是**契约收口**，不扩理论、不新增架构、
不动生产代码、不启动 RED。A–H 八项任务的落点：

| 任务 | 落点 |
| --- | --- |
| A 角速度判据校准 | §5.2 N4、§4.2 (2) |
| B 抵达硬转量测契约 | §5.2 N6/N6′、§5.4（新增四个量的定义与调用顺序核验） |
| C 五项速度分解（单位、向量导数、链式求导、W 复核） | §2.1、§2.2、§3.4 |
| D 完整点态速度约束（绝对 / 相对 / 全航段 / 空间对齐） | §2.3、§4.2 |
| E 出发姿态诊断（辅助量降级） | §5.2 N5/N5′ |
| F 普查证据口径 | §2.5 注、§10（报告）、RED §2.1 注 |
| G CAMERA-03-PROTOTYPE 阶段 | §8（新增整节） |
| H 历史安全事项 | §9、§6.2 |

**R1 修订（上一轮，保留记录）**：把「靠公式推断」的四处换成「实测 + 可复算」——
§2 的变量/单位/依赖表与五项分解、§2.3 与 §4.2 的**点态**可行性、
§2.5 的 42 腿实测巡航窗口、§7.1 的 P4 重新设计。
依据是一次**只读基线普查**（用产品自己的 `traceLeg` 跑 42 条有向航段，60 fps、
`speedShaping=0`）。**R2 对这次普查的证据地位做了降级**：脚本未入库，
因此它只能算研发参考，不能宣称已被独立复现（见 §2.5 注与 RED §2.1 注）。
RED 仍是 **0 组已运行**。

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
| 扩理论范围（R2 追加） | 只收口契约：不新引入算法分支、不讨论新的观感指标、不做 PROTOTYPE 的实验 |
| 改生产限速 / 放大物理限制（R2 追加） | `maxTurnRate = 1.66` 一个数没动；角速度判据改用解析式，而不是放宽阈值 |
| 用「事后核账」代替规划（R2 追加） | `deviation` 在 `travelOrbit` 里、`resolveWindows` 之前就已知，`r₅` 进规划期预算 |
| 声称 R1 普查已被独立复现（R2 追加） | 脚本未入库 ⇒ 降级为研发参考，见 §2.5 注 |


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
| `ℓ` | **物理弧长** | 世界单位 | `[0, arc]` | `ℓ = arc·s` | 由 `u` 与 `totalLength` 导出 | 一切「每单位长度」的量 |
| `arc` | 本段物理弧长 | 世界单位 | `> 0` | `arc = |Δu|·totalLength`；`totalLength = plan.totalLength` | `OrbitLeg` + `OrbitPlan` | 速度、时长 |
| `κ` | 曲率 | 1/**世界单位**（`dℓ`，不是 `du`） | `≥ 0` | `κ(ℓ) = ‖dT/dℓ‖` | 轨道几何 | 偏移导数、预算 |
| `ṡ` | 位置进度速率 | 1/s | `[0, ease′max/dur]` | `ds/dt` | 由上两行导出 | 速度预算 |
| `v̂` | 巡航参考速度 | 世界单位/s | `> 0` | 每段常量，取 `cruiseSpeed` 或 `arc/dur` 的巡航折算值 | 规划器 | 包络 `σ` 的分子 |
| `ω` | 角速度上界 | rad/s | `> 0` | `tuning.orientation.maxTurnRate`（默认 `1.66`） | `CameraConfig` | 朝向限速、角速度判据 |
| `dt` | 引擎步长 | s | `> 0` | `1/fps`（量测）或 `delta`（渲染） | 调用方 | 一切「每帧」量 |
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


### 2.2 镜头速度：向量导数、三个量、保守上界（R2 重写）

**R2 先把单位钉死**（任务 C）。所有求导在**物理弧长 `ℓ`** 上做：

```text
ℓ = arc · s            dℓ/dt = arc · ṡ            d/ds = arc · d/dℓ
arc = |Δu| · totalLength                       （本段物理弧长，世界单位）
```

`u` 是无量纲参数、`s` 是无量纲位置进度、`t` 是秒。**任何把 `d/ds` 与 `d/dℓ` 混比的结论都不成立**——
R1 就在这里错了，见本节末尾「R1 的两处量纲错误」。

**实际路径的完整向量导数**（严格按 `OrbitSampler.sample` 的构造顺序分组）：

```text
mid(s) = −p(s)·τ + r(s)·e_z + λ(s)·N(s)          τ = sign(Δu)·T(u)，N = horizontalPerpendicular(τ)
P₁(s)  = (1−α)·(Rail(u) + mid(s)) + α·stance      α = startWeight(s, 0.18)
P(s)   = (1−β)·P₁(s) + β·(Rail(u) + E)            β = endWeight(s, 0.18)
p = lerp(2.2, 7.2, w)   r = lerp(0.5, 0.85, w)   λ = 2.6·(1−w)   w = edgeWeight(s, 0.18)
```

这个分组是关键：`α` / `β` 是把位置**拉向固定点**（`stance`、`Rail + E`），
不是给偏移乘一个系数。所以 `α` 项与沿轨项**部分抵消**，不能各算各的：

```text
dP/dℓ = (1−β)·[ (1−α)·(τ + dmid/dℓ) + (dα/dℓ)·(stance − Rail − mid) ]
        + (dβ/dℓ)·(Rail + E − P₁) + β·τ
dmid/dℓ = −p′/arc·τ − p·dτ/dℓ + r′/arc·e_z + λ′/arc·N + λ·dN/dℓ
```

（`p′`、`λ′`、`α′`、`β′` 都是对 `s` 求导，故除以 `arc` 换成 `per ℓ`。）

**三个必须分开的量**（任务 C 第 1/2/3 项）：

| 编号 | 名称 | 式子 | 性质 |
| --- | --- | --- | --- |
| ① | **分量向量和** | `g = dP/dℓ`（上面整条式子） | **唯一的物理量**：`v_cam = arc·ṡ·‖g‖` |
| ② | **分量模长和（保守上界）** | `‖g‖ ≤ (1−β)(1−α)(1+‖dmid/dℓ‖) + (1−β)·|α′|/arc·‖stance−Rail−mid‖ + |β′|/arc·‖Rail+E−P₁‖ + β` | 三角不等式，**只在各项同向时取等** |
| ③ | **实际速度模长** | `v_cam(s) = arc·ṡ(s)·‖g(s)‖` | 与 ① 同一个东西，只差时间因子 |

**② 与 ③ 不可能「相差 5% 以内」**：`‖a+b‖ ≤ ‖a‖+‖b‖` 取等要求 `a ∥ b`。伴轨偏移在巡航段
几乎**垂直于**切向（`midLateral 2.6`），此时 `‖a+b‖ / (‖a‖+‖b‖) = 1/√2`，差 **29%**。
所以 R1 的 Q-07「保守上界必须与真实速度在 5% 内相等」**在数学上不可满足**。
本轮把它改成 **① 对 ③**（向量合成 vs 实测位移差分），RED §11 Q-07 同步改。

**按项分账**（任务 C 的「五个可分别界定的项」，单位统一为 `per ℓ`，再统一乘 `arc·ṡ`）：

| 项 | 式子（`d/dℓ`） | 系数上界 | 与包络 `σ` 的关系 | 今天在 `peakSpeedOf` 里 |
| --- | --- | --- | --- | --- |
| ① 沿轨 | `τ` | `1` | 不变 | 是 |
| ② 偏移几何转动 | `−p·dτ/dℓ + λ·dN/dℓ` | `p·κ + λ·κ/h`，`h = √(1−τ_y²)`（`N` 的水平退化） | 乘 `σ` | 部分（96 点漏采） |
| ③ 包络导数 | `σ′·o / arc` | `1.5·Δσ/(W·arc)·‖o‖`；`|σ′|max = 1.5·Δσ/W` | **只有 `σ` 才有** | 否（今天没有 `σ`） |
| ④ 两端锚定 | `α′·(stance−Rail−mid)/arc`、`β′·(Rail+E−P₁)/arc` | `(1.5/0.18)·‖·‖/arc` | 乘 `σ`（锚定的是**已收缩**的偏移） | 否 |
| ⑤ 接轨偏差 | `−‖deviation‖·join′/arc` | `‖deviation‖·(1.5/0.45)/arc` | **不乘 `σ`**（它不在偏移场里） | 否 |

由此得到 `confirm()` 用的**点态保守上界**：

```text
v_cam(s) ≤ arc·ṡ(s)·[ 1 + σ(s)·B_geo(s) + |σ′(s)|/arc·‖o(s)‖ + ‖deviation‖·|join′(s)|/arc ]
B_geo(s) = ‖dmid/dℓ‖ + |α′|/arc·‖stance−Rail−mid‖ + |β′|/arc·‖Rail+E−P₁‖
```

**④ 不能「把系数乘满」当上界**：它只在 `s ∈ [0,0.18) ∪ (0.82,1]` 非零，而那里 `ṡ` 极小
（`ease′` 在两端趋 0）。所以 ④ 的上界是**乘积在某点取的极值**，不是两个峰值的乘积——
这正是「必须逐点算」（§2.3）的直接理由。

**R1 的两处量纲错误**（本轮改掉，任务 C 的「统一单位」正是冲这个来的）：

1. **`‖do/ds‖ = 15.51` 与 `κ·√(p²+l²) = 10.0` 不是同一个量。** 前者是「每单位**位置进度**」，
   后者是（`1/ℓ`）×（`ℓ`）= 无量纲、即「每单位**物理弧长**」。两者相差一个 `arc`（实测 14.2–148.9）。
   所以「10.0 低估了 55%」这个结论**不成立**，撤销。
2. **`κ` 的定义写成了 `‖dT/ds‖`。** 源码 `CameraLegTrace.ts:440-460` 是「两切向夹角 / 弧长」，
   量纲是 `1/世界单位`（`rad/ℓ`）。写成 `dT/ds` 会让所有含 `κ` 的式子差一个 `arc`。

**F03 的严重度不依赖这两个数**：`κ·√(p²+l²)` 只是下界，这一点是**解析事实**——
它漏掉了 `λ·dN/dℓ`（在 `|τ_y| → 1` 时发散）、`p′`/`λ′` 与两次锚定 lerp 项。
所以 F03 保留「一阶式不足以下界」的结论，但**撤掉「实测低估 55%」这个数值依据**，
改为「待 RED 阶段在 `ℓ` 口径上重新量测」。

### 2.3 四个必要条件（R2 修订：绝对 / 相对两条预算，覆盖全航段，空间对齐）

任何候选方案必须同时满足下面四条，否则不接受。

1. **偏移可微**：`dN/dℓ` 必须处处存在且有界。
   今天 `horizontalPerpendicular` 在 `|τ.y| → 1` 时退回固定 `(1,0,0)`
   （`math/vector.ts:35-44`），`dN/dℓ` 在那里是冲激。当前航线 `τ.y` 最低到 −0.6，
   还没触发；但它是一条**潜在**的不连续，F03 的一半在这里。
2. **绝对速度预算（点态，覆盖完整航段）**：

   ```text
   ∀ s ∈ [0, 1] :  v_cam(s) ≤ V_max
   v_cam 由 §2.2 的同一个求值函数给出，不许在规划器里另写一份近似
   ```

   **窗口是 `[0,1]`，不是巡航窗口**（R2 改）。理由是任务 D 的「覆盖出发、巡航、抵达及接轨」：
   - 出发段（`s < ease(introEnd)`）有 `α` 锚定项与融和项，正是 ④ 的峰；
   - 抵达段（`s > ease(outroStart)`）有 `β` 收尾项，与 ③ 的 `σ′` 同时作用；
   - 接轨段有 `deviation`，它**不乘 `σ`**，包络压不住它。

   巡航窗口只用来判**观感**（前视误差），不再同时兼任速度判据——这是 R1 把两件事写进
   一个点态约束里留下的混淆。

3. **相对速度预算（同段、同空间位置、同帧率）**：

   ```text
   ∀ s ∈ [0,1] :  v_new(s) ≤ ρ · v_base(s)          ρ = 1.00（「不加速任何一处」）
   ```

   - **必须空间对齐**：`v_new` 与 `v_base` 都在同一组 `s` 上求值（等弧长网格，
     `Δs ≤ 1/1024`，必要时对被比较序列做 `s` 上的线性插值）。**不许比两个全局峰值**——
     那是 R1 的写法（`shapedPeak ≤ referencePeak`），它允许「这处快了 3 倍、那处慢了 3 倍」
     互相抵消，而这恰好是方案 D 最可能犯的错（包络在折角处变慢、在直道上变快）。
   - 同帧率是必要的：`v` 是逐帧差分量，`dt` 一变，读数就变；跨帧率比较只能比
     「同一 `s` 上的解析求值」，不能比采样峰值。
   - `ρ = 1.00` 是「不加速」的严格读法；若要允许小幅放宽，必须用户定（并写进 P1）。

4. **同一份 `Offset` 服务所有消费者**：渲染、量测、Camera Lab 叠加层读同一函数，
   不允许任何一处「为了指标好看」在本地重算偏移。

**三条理由，都有支撑（(a)(b) 的数值来自 R1 普查，已按任务 F 降级为研发参考）**：

- **(a) 全局峰值没有稳定取值。** 同一段、同一映射，只改采样点数：
  `peakSpeedOf(samples=96) = 100.2`、`401 = 209.8`、逐帧 = **282.9**
  （`departure→fortune`）。今天 `resolveWindows` 的比较两边用同一个 96 点采样器，
  所以它**只能证明「没有比不开降速更差」（相对），不能证明「没有超过绝对上限」**。
- **(b) 全局峰值不告诉你在哪里超。** 「轨道 55.8 + 折角 265」与「轨道 80 + 折角 240」
  的全局峰值几乎相同，但前者只要压折角、后者还要压轨道。只有点态约束能定位到 `s`。
- **(c) `V_max` 有量纲，不能全域一个数。** `arc/dur ≤ 42` 只保证**轨道**均值，
  长腿的合法轨道峰值到 126；把它当镜头速度的全域上界会误伤最长那条腿（§5.2）。

**126 u/s 的适用前提（R2 明确，任务 D 末段）**：

`3·arc/dur ≤ 126` 这条解析上界**只在下面三条同时成立时有效**：

```text
(i)  时间映射就是 s = easeInOutCubic(raw)，即 ease′max = 3
(ii) 每段满足 arc/dur ≤ 42（maxMeanSpeed）
(iii) 它描述的是**轨道点**速度 arc·ṡ，不含偏移、不含 deviation
```

任何一条变了都要重算。换成别的时间映射时，上界是 `ease′max·arc/dur`：

| 时间映射 | `ease′max` | `arc/dur ≤ 42` 时的轨道速度上界 |
| --- | --- | --- |
| `easeInOutCubic`（今天） | 3（半程处 `12·0.5²`） | **126** |
| 线性 | 1 | 42 |
| `smoothstep` 三次 | 1.5 | 63 |
| 五次 `smootherstep`（`easeInOutQuint`） | 1.875 | 78.75 |
| 任何 `speedProfile` 启用的映射 | 由 `w(s)` 与 `dur·∫w` 决定，**必须数值取峰** | 待量测 |

所以：**启用新的时间映射（含 `speedShaping > 0`）后，126 必须重新验证**，
不能沿用。RED 矩阵的 #10 因此加一条前条件断言（映射类型 + `ease′max` 记录）。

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
   `L-24 wish→departure`（反向 81.0 u）的窗口里只有缓角 `encounter`，实测巡航误差却是 **99.6°**：
   它的出发窗口残余在 `introEnd` 处已达 **99.59°**，整个巡航段都在追这 100°。
   这是上一稿完全没有识别的第三类缺陷，单列进 §5.2 的出发诊断指标。
   **R2 更正**：R1 在这里把航段 ID 写成了 `L-19`——`L-19` 是 `fortune→courage`（实测 13.2°，绿），
   泄漏的那条是 `L-24`。计数（24）与规则（23+1 例外）不受影响，但这说明「手抄 ID」也会出错，
   所以 RED 里凡是按 ID 列名单的断言，都必须由同一份表**自动生成**，不许手抄。

> 42 条的逐条数据（时长、窗口、窗口内的星、实测巡航误差峰、判定）在
> `M01-CAMERA-03-RED-MATRIX.md §2.1`。本节的职责是给出**规则**，那一节给**明细**。

> **证据地位（R2 降级，任务 F）**：上面这些数来自一次**一次性只读普查**，
> 脚本放在系统临时目录、**未入库**。因此：
> - 它是**研发参考**，可以指导设计与排期，但**不能**被引用为「已独立复现的结论」；
> - 任何人要复核，必须自己重跑一遍，并给出可复现命令、脚本、有效配置、固定 SHA、
>   原始数据、退出码与证据哈希（RED 阶段的硬要求，见 RED §2.1 注与 §16）；
> - 本轮**不删、不覆盖**这些数字，也不把它们升格成判据——判据在 §5.2。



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
- **解析收益**：② 项直接乘 `λ`。按 §2.2 的 `ℓ` 口径，折角处
  `‖do/dℓ‖ ≈ κ·‖o⊥‖ ≈ 10–12`，于是 `v₂ ≈ arc·ṡ·λ·(10…12)`。
  取目标 `V_max = 50`、`arc·ṡ ≈ 11.5`（巡航折算）⇒ `λ ≈ 50/(11.5×11) = 0.40`；
  取峰值速率 `ṡ = 3/dur` ⇒ `λ ≈ 0.13`。**这是一个量级估算，不是取定值**——
  `λ` 的最终取值属 PROTOTYPE（PRE §8）与 P 表之外的观感参数。
  （R2 说明：R1 这里用 `‖do/darc‖ = 15.51` 代入，量纲不对，已换成上面的 `per ℓ` 口径。）
- **但 A 只压 ②，不压 ④⑤**：边缘融合项与接轨偏差项与 `λ` 无关。
  单独改 `λ` 无法满足 §2.3 的点态预算。**这是 A 与 D 的分工，也是 D 存在的理由。**
  （`departure→encounter` 上「②④⑤ 合计 23.6 u/s」是 R1 普查数，按任务 F 只作研发参考。）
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

### 3.4 候选 D —— 速度预算偏移包络（R2 修订：链式求导、W 复核、规划期接轨）

上一稿把 D 定义成 `σ(u) = clamp(V_budget / (κ·v̂·√(p₀²+l₀²)), σ_min, 1)`，
**只压了 §2.2 的第 ② 项**，等于假设 ③④⑤ 可以忽略。实测不是这样（④ 单独就有 ≈47 u/s）。
D 的定义必须改成**按项分账的预算**，而且 `σ` 的导数必须走**同一条链式法则**。

**① `σ` 的作用面与一致的链式求导**（任务 C 第 2 条）：`σ` 只乘在**偏移**上，
不乘在轨道项上。设 `o(s)` 为 §2.2 的**未收缩偏移**、`σ` 为包络，则

```text
P(s) = Rail(u) + σ(s)·o(s) + deviation·(1−join(s))
dP/dℓ = τ + σ·do/dℓ + (σ′/arc)·o − ‖deviation‖·(join′/arc)·n_dev
```

**这就是「一致的链式求导」的全部内容**：`(σ·o)′ = σ′·o + σ·o′`，
两项都必须出现在预算里，而且 `σ′·o` 里的 `o` 是**收缩前**的偏移（不是 `σ·o`）。
R1 的式子把 `σ` 乘进 `κ·√(p²+l²)` 这一项、又把 `‖σ′‖·√(p²+l²)` 单独列出，
**两项的量纲与乘数都不一致**（一项带 `arc`、一项不带），本轮纠正。

按项分账（单位统一为 `u/s`，逐点）：

```text
输入：V_max [u/s]（镜头实际位置的绝对上界，不是轨道速度）
① 轨道项   r₁(s) = arc·ṡ(s)                              ← 由时长决定，包络动不了
② 折角项   r₂(s) = arc·ṡ·σ(s)·‖dmid/dℓ‖                 ← 被 σ 压
③ 包络项   r₃(s) = ṡ(s)·|σ′(s)|·‖o(s)‖                   ← 自己产生、必须计入自己的预算
④ 融合项   r₄(s) = ṡ(s)·(1/arc)·[|α′|‖stance−Rail−mid‖ + |β′|‖Rail+E−P₁‖]
⑤ 接轨项   r₅(s) = ṡ(s)·‖deviation‖·|join′(s)|/arc

求 σ(s) 使  r₁ + r₂ + r₃ + r₄ + r₅ ≤ V_max   逐点成立
```

**② 复核 `W = 0.6`（任务 C 第 3 条）：它不是「最优宽度」，本轮撤回这个说法。**

`σ` 在宽度 `W`（单位：`s`）上从 `1` 收到 `σ_min`，若用 `smoothstep` 过渡，
则 `|σ′|max = 1.5·Δσ/W`，于是

```text
r₃ = ṡ · (1.5·Δσ/W) · ‖o‖        ⇒   r₃ ∝ 1/W      （关于 W 单调递减）
```

代入 `Δσ = 0.7`、`‖o‖ = 3.44`（中段 `√(2.2²+0.5²+2.6²)`）、`ṡ = 0.375`（8 s 腿）：

| `W`（单位 `s`） | `|σ′|max = 1.5·0.7/W` | `r₃`（u/s） |
| --- | --- | --- |
| 0.10 | 10.5 | **13.5** |
| 0.20 | 5.25 | 6.8 |
| 0.40 | 2.63 | 3.4 |
| 0.60 | 1.75 | **2.3** |
| 0.90 | 1.17 | 1.5 |

结论有三条，都要如实写：

1. **`r₃` 随 `W` 单调递减 ⇒ 不存在「内点最优」**。R1 说的「收得越窄反而更慢，所以有一个
   最优过渡宽度」只对了一半：前半句对（`r₃ ∝ 1/W`），后半句**不成立**——它把
   「再窄就变慢」误当成「窄到某点后总预算回升」，而剩余项 `r₁ r₂ r₄ r₅` 与 `W` 无关。
2. `W = 0.6` 只是**一次单点代入**（`r₃ ≈ 2.3 u/s`，R1 写 1.5 是因为它用了 `√=3.4` 而漏了
   `rise 0.5` 与 `Δσ` 的取值），**不是被证明的最优值**。
3. 真正决定 `W` 的不是速度，而是**构图**：`W` 越大，`σ < 1` 的区间越长，折角附近
   「贴轨」的段就越长。所以 `W` 属于 G 阶段（CAMERA-03-PROTOTYPE）里由用户体验拍板的
   参数，本轮只给公式与量级，**不给默认值**。

**③ ④ 不是 `σ` 的职责**：它由 `companion.edge=0.18` 决定，唯一改法是改这个参数——
那会改端点收拢速度（构图）。所以 D 的默认档必须把 ④ **显式记账**：
`V_eff(s) = V_max − r₁(s) − r₄(s) − r₅(s)`，剩下的才是给 ②③ 的额度。

**④ ⑤ 必须在规划期用已经拿到的起点位姿算，不能全推迟**（任务 C 末句，R2 改）：

- **源码顺序证明「规划期已知」**：`CameraMotion.ts:531-539` 里
  `deviation = this.position − sampler.sample(leg, 0).position` 是在
  `travelOrbit()` 里、**在 `resolveWindows()` 之前**赋值的。也就是说
  「这一段的接轨偏差」在算时长与窗口的那一刻**已经在手**。
- 所以 `r₅` 的上界 `ṡ·‖deviation‖·(1.5/0.45)/arc` 是**规划期可算**的量，
  必须进 `V_eff(s)` 的减项，而不是「等飞完再说」。
- R1 那句「D 对 ⑤ 只能事后核账，不能事前压住」**是错的**——它把
  「`deviation` 在计划之前未知」当成了前提，而实际上 `travelOrbit` 拿到的
  就是**当前位姿**，`deviation` 由它定义。
- 仍然保留一条事后核账：把**实测**的 `max ‖deviation‖·(1−join)` 写回
  `DurationAdjustment`，用来校验规划期的估计没有系统性偏低（不是替代它）。

**其余结论保留**：

- **为什么它比 A 好**：`λ_min`/`R_c` 是观感系数，判不出「收得够不够」；
  `V_max` 直接就是量测口径，**能不能过是可算的**。
- **为什么它比「提高 `speedShaping`」好**：降速把整段变长（M01-CAMERA-02 §7 的两条
  峰速超限就是它带来的），而包络只改镜头离轨的距离，不改时长。两者正交，可分开决策。
- **代价（必须报给用户）**：折角处镜头几乎贴着金轨。按 `V_max=50`、`ṡ` 取巡航折算值：
  `κ=2.941` 处 `√(p²+l²)` 从 3.406 降到 ~1.35 —— 相当于 `lateral 2.6 → ~1.0`。
  折角处「金轨从侧前方掠过」的构图会变成「金轨从正下方掠过」。
- **风险**：`σ` 若随 `v̂` 变化（`v̂` 由 `s(t)` 决定，而 `s` 又依赖 `profile`），会形成弱耦合。
  必须用**巡航速度常量**做 `v̂`，让 `σ` 只依赖 `s`，否则偏移场不再是纯函数，§2.1 的契约就破了。
- **D 的地位（任务 G）**：D 是**待验证方案**，不是已证明的最优算法。
  见 §8 的 PROTOTYPE 阶段。

### 3.5 四方案对照

| | 改几何 | 改时长 | 改构图 | 能压住哪几项 | 单独可过点态预算 | 需用户定 |
| --- | --- | --- | --- | --- | --- | --- |
| A 曲率自适应偏移 | 否（只改偏移） | 否 | 折角处是 | 只压 ② | **否**（④⑤ 与 `λ` 无关；R1 普查记它们合计 ~23.6 u/s，该数只作研发参考） | `R_c` / `λ_min` |
| B 稳定标架 | 否 | 否 | 否 | 只保证 ② 可微 | 否（单独） | 无 |
| C = A+B | 否 | 否 | 折角处是 | ②（可证） | 否（同 A） | 同 A |
| **D 按项分账包络** | 否 | 否 | 折角处是 | **②③，且给 ①④⑤ 显式扣账** | **是（五项都进账，五项都在规划期可算）** | **`V_max` / `W`（后者属 PROTOTYPE）** |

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

### 4.2 最终可行性确认（F02 的解法，R2 修订：绝对 + 相对、全航段、精确角速度）

今天 `resolveWindows` 的最后一步是：

```ts
actual = shaped;                     // shaped 可能已经被 ceiling 夹住
this.shapingSkipped = false;
```

它**没有**再确认任何绝对约束；唯一的把关是循环里的
`shapedPeak <= referencePeak`（`CameraMotion.ts:672-676`），而：

- 它比较的是**相对**值（开降速 vs 不开降速），不是绝对上限；
- 两边都用 `peakSpeedOf(..., samples = 96)`。实测同一段只改采样点数：
  100.2 / 209.8 / 282.9（R1 普查，研发参考）—— **两边一起漏掉同一个尖峰**，比值照样是 1.0，
  于是「没有变差」通过了，「没有超限」从来没被检查；
- 夹在 `ceiling` 上时循环最多跑 2 次就退出，`actual` 停在 `ceiling`，
  函数**静默返回一个仍然超速的映射**。

设计（CAMERA-03 实现，本轮只写契约）：

```text
confirm(tuning, leg, profile, actual, base) → {
  ok, violations: [{ u, term, value }], worstU, worstValue, reason
}

六条判定，全部用与量测同一口径的求值函数（§2.2）：
  (1) 绝对点态   ∀ s ∈ [0,1]: v_cam(s) ≤ V_max
  (2) 相对点态   ∀ s ∈ [0,1]: v_cam(s) ≤ ρ·v_base(s)   ← 同一 s，不是同一峰
  (3) 角速度     ∀ 帧 n < N:  ‖Δq_n‖ / dt ≤ ω·(1+ε_float)
                 末帧 N 由 (3′) 单独判，不混进 (3)
  (3′) 强制对齐  preSnapResidual ≤ ε_snap  且  ‖Δq_N‖/dt ≤ ω·(1+ε_float)
  (4) 偏移       ∀ s: ‖o(s)‖ ≤ OrbitSampler.maxOffset
  (5) 窗口可行   intro·dur ≥ introTurn/ω 且 (1−outro)·dur ≥ outroTurn/ω
                 即两个融合窗口没有被 clamp 截断（见 §4.5）
不 ok → 进入 §4.3 的降级阶梯，并把 violations 写进 DurationAdjustment。
```

**为什么 (1)(2) 必须同时存在**：它们回答两个不同的问题——
「会不会冲出去」（绝对，需要 `V_max`）与「有没有为了指标牺牲别处」（相对，需要空间对齐）。
只留 (1)，一个把折角压慢 3 倍、把直道加速 2 倍的方案可以过；只留 (2)，两个峰值互相抵消，
今天就是这个状态（`shapedPeak ≤ referencePeak`）。**两条都必须点态、都必须在同一 `s` 上**（§2.3 第 3 条）。

**为什么 (3) 与 (3′) 必须分开**（任务 A/B）：

- `ω·(1+ε_float)` 里的 `ω = maxTurnRate = 1.66 rad/s`，换成度是
  `1.66 × 180/π = 95.11099399°/s`。**这个数不是 95，也不是「95 + 0.105% 余量」**——
  95 只是 95.111 的四舍五入。R1 把「恰好等于解析上界」误读成「限速器多转了 0.105%」，
  于是加了一个 `2e-3` 的百分比容差。**R2 撤销这个容差**，判据改为
  `‖Δq‖/dt ≤ ω + ε_float`，`ε_float` 只允许是浮点噪声量级（暂定 `1e-9·ω`，
  由 RED 阶段实测最大相对残差校准并记录；见 RED §2.2 #6）。
- 末帧那一帧**必然**会超出 `ω·dt`：`raw = 1` 时 `CameraOrientation.solve` 的 ⑥
  会 `out.copy(endQuaternion)`，把「⑤ 限速之后剩下的残差」一次性补齐。
  所以末帧不能用 (3) 判——它不是「超速」，是**强制对齐**。它由 (3′) 判：
  对齐残差本身必须小到看不见。四个量见 §5.4。

**为什么必须是点态**（三条理由已在 §2.3 给出，这里只补一条工程理由）：
`violations` 里的 `(s, term)` 直接告诉修法——落在 ② 就动包络、落在 ④ 就动 `companion.edge`、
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
| 末帧对齐 | `preSnapResidual ≤ 1e-6 rad` **且** `lastFrameAngle ≤ ω·dt·(1+ε_float)`（60 fps 下 `ω·dt = 1.585°`；口径见 §5.4） | 末帧 |
| 暂停 / 恢复 / 改道连续 | 首帧位移 ≤ 一帧步长 | 接续帧 |

### 5.2 新增与改写（R2：角速度精确化、两端分离、绝对/相对预算、帧率一致性）

判据分「判据」与「诊断」两类，**诊断量不许单独判红**（任务 E）。

| # | 指标 | 口径 | 阈值 | 类别 | 与 R1 的差别 |
| --- | --- | --- | --- | --- | --- |
| N1 | **轨道参考速度** | `arc·ṡ` | `ease′max·arc/dur`（今天 = 126） | **记录量** | 保留，但写成「映射前提成立时才等于 126」（§2.3） |
| N2 | **镜头绝对速度** | `v_cam(s) = arc·ṡ·‖g(s)‖`，逐 `s` | `≤ V_max`（待 P1） | **判据** | 覆盖 `s ∈ [0,1]`，不只巡航窗口 |
| N3 | **镜头相对速度** | `v_new(s) ≤ ρ·v_base(s)`，**同一 `s`** | `ρ = 1.00` | **判据** | R1 是「比全局峰值」→ 改空间对齐 |
| N4 | **逐帧角速度**（第 `1…N−1` 帧） | `‖Δq_n‖/dt` | `≤ ω·(1+ε_float)`，`ω = 1.66 rad/s = 95.11099399°/s` | **判据** | **撤销 `2e-3` 百分比容差** |
| N4′ | **末帧角速度** | `‖Δq_N‖/dt` | 同上 | 判据（与 N5 联合） | 新增：末帧单列 |
| N5 | **抵达强制对齐** | `preSnapResidual`（§5.4） | `≤ ε_snap`（浮点级，暂定 `1e-6 rad`） | **判据** | **新增**：这才是「靠末帧补」的直接量 |
| N6 | **抵达末帧步长** | `lastFrameAngle`（§5.4） | `≤ ω·dt·(1+ε_float)` | **判据** | 替代 R1 的 `arrivalSnapDeg`（口径错，见下） |
| N7 | **出发绝对误差** | `introResidualDeg`（出发窗口末帧的 `lookErrorDeg`） | `≤ 30°`（与巡航峰同口径） | **判据** | **新增**：不再用「减中位数」当判据 |
| N8 | 出发超额（**诊断**） | `introExcessDeg = introResidualDeg − steadyLookCruiseDeg` | 只记录，不判红 | **诊断** | R1 是判据 → 降级 |
| N9 | **目标姿态误差** | 末帧 `forward` 与「目标构图方向」的夹角 `endPoseErrorDeg` | `≤ 0.5°` | **判据** | 新增：姿态层的独立口径 |
| N10 | **窗口可行性** | `intro·dur ≥ introTurn/ω`、`(1−outro)·dur ≥ outroTurn/ω`，且两窗口都没撞 clamp 边界 | 布尔 | **判据** | 新增：与角度判据独立 |
| N11 | 加速度（收敛性） | `‖Δv‖/Δt` 在 30/60/120/240 fps 的序列 | 相邻两档差 ≤ 10%，且 240 fps 不再上升 | 判据 | 保留 |
| N12 | 偏移 | `‖o(s)‖` | `≤ OrbitSampler.maxOffset` | 判据 | 保留 |
| N13 | 稳定性 | 同一输入两跑逐帧逐位相等 | `===` | 判据 | 保留 |
| N14 | **帧率一致性** | 对每档 fps：非末帧 `‖Δq_n‖ ≈ (转角率)·dt`（比值与 fps 无关，容差 1%）；末帧单列见 N6 | 见左 | **判据** | **新增**：R1 用 `arrivalSnap × fps 恒定` 当唯一判据，已废 |

**N4 的阈值必须写成解析式，不能写 95**（任务 A）：

```text
ω_deg = maxTurnRate · 180/π = 1.66 · 180/π = 95.11099399…°/s
判据   ‖Δq_n‖/dt ≤ ω_deg · (1 + ε_float),   ε_float = 1e-9（待校准，见下）
```

- **95.1 不是「限速器多转出来的 0.105%」**。它就是把 `1.66 rad/s` 换成度：
  `1.66 × 180/π = 95.11099399`。R1 写「余量 0.105%（95.1/95）」是把**四舍五入差**
  当成了**控制行为**，于是凭空加了一个 `2e-3` 的百分比容差。
  那个容差会掩盖真实越界（0.2% × 95.11 ≈ 0.19°/s，在 240 fps 下等于 0.0008°/帧，看着小，
  但它把「阈值」变成了一个可以随参数走的软数）。
- **`ε_float` 只允许是浮点噪声**：`‖Δq‖` 由 `angleBetweenQuaternions` 在 double 上算，
  一帧里经过 `slerp` 与一次归一化，相对误差在 `1e-15` 量级；取 `1e-9` 已经是六个数量级的
  安全余量。**RED 阶段必须实测**「42 腿 × 4 档帧率」的最大相对残差，把实测值写进证据，
  若实测 > `1e-9` 就按实测值定，**但不得再回到百分比量级**。
- **禁止**为对齐这一条去改 `maxTurnRate`、忽略抵达帧、或放大物理限制（任务 A 的禁令）。

**N7 / N8 为什么要把 R1 的主判据换掉**（任务 E）：

R1 用 `introExcessDeg ≤ 1.58°` 当**判据**，等于承认「巡航中位数越大，出发越可以差」。
这在数学上就是把失败**减掉**了一个随航段变化的偏置：`L-24` 的中位数 4.91°，
所以 99.59° 的绝对残余被报成 94.68°——数字好看，但**失败还是失败**。

R2 的口径：

```text
判据 N7：introResidualDeg ≤ 30°            （绝对，不许用中位数抵）
诊断 N8：introExcessDeg = 残余 − 中位数      （只回答「其中多少是新账」）
诊断 N8 的用途只有两个：定位（是窗口不够还是限速跟不上）、排序（先修哪条）
```

`introExcessDeg` **不能**单独判红，也**不能**单独判绿：
一条腿「残余 40°、中位数 39°」在 N8 下只有 1°，但在 N7 下仍然是红——
这正是任务 E 要的「较大的巡航误差中位数不得抵消真实的出发失败」。

**N5 / N6 / N9 / N10 是四条互相独立的判据**（任务 E 的「独立验收口径」）：

| 独立口径 | 回答什么问题 | 失败时的形态 |
| --- | --- | --- |
| N7 出发绝对误差 | 出发结束时**看的方向**对不对 | 误差整段泄漏进巡航 |
| N5 抵达强制对齐 | 末帧有没有靠 ⑥ **硬补** | 一帧内的瞬转 |
| N9 目标姿态误差 | 末帧的**构图**对不对（与位置无关） | 停在错的角度上 |
| N10 窗口可行性 | 时长**装不装得下**这次转身 | 结构性：改参数也没用 |
| N4 角速度 | 每一帧**转得多不多** | 观感生硬 |

这五条今天被压成了一个「末帧对齐」，所以 `L-24`（末帧确实对齐、但出发就崩了）
在上一稿里是绿的。R2 把它们分开之后，同一条腿可以同时在 N7 红、N5 绿——
这不是矛盾，是**两个不同的事实**。

### 5.3 性能代价

`measureTurnBudget` 若从 32 点改为等弧长密采样（F04），代价是**每段一次**
（不是每帧）：按 `Δs = 0.05` 计，最长腿 `departure → guardian` 弧长 148.9
（`guardian` 恰在 `u = 1`，等于全程长度）需 ~2980 次 `getPointAt`。
预算上限：单段 ≤ 5 ms（在 60 fps 下不可见）。RED 里要有一条计时用例钉住它。

---

### 5.4 抵达硬转的四个量（R2 新增，任务 B）

`CameraOrientation.solve` 的末段顺序（源码）：

```text
⑤  stepTowards(output, TARGET, ω·dt)          // 硬限速，一步最多 ω·dt
⑥  if (raw >= 1 − 1e-9) out.copy(endQuaternion)   // 末帧强制对齐，**不受限速约束**
```

`CameraMotion.step` 紧接着（`CameraMotion.ts:816-836`）：

```text
arrived = elapsed >= duration − 1e-9
if (arrived) arrivalSnap = angleBetweenQuaternions(quaternion, endQuaternion)  // ← 在 ⑥ 之后
```

**这个字段的语义是混装的**（这是要收口的契约缺口，F15）。
`raw` 由 `elapsed/duration` 得出，而 `elapsed` 被 `Math.min(elapsed+dt, duration)` 夹到恰好
`duration`，所以抵达那一帧 `raw === 1`，⑥ **应当**已经执行。实测两处证据：

| 情形 | `arrivalSnapDeg` | 同一份证据里的 `maxAngularSpeedDeg` |
| --- | --- | --- |
| 单段腿（`08` 基线，`CameraComparison.test.ts` 的 `#28` 证据 JSON） | **0.01°** | 95.1°/s |
| 分段腿（`08` 的 `segmented` 变体） | **13.00°** | **779.8°/s** |

0.01° 与「⑥ 已执行、只剩浮点残渣」一致；13.00° 恰好等于 `779.8/60`，
说明**那一帧读到的是「末帧整步转角」**——要么 ⑥ 没有在该帧执行，要么测量发生在 ⑥ 之前。
两种情形下**同一个字段装的是两个不同的量**，调用方无法分辨。

后果：`CameraContinuity.test.ts:203-213` 那条「末帧对齐幅度在一帧的十分之一以内（< 0.5°）」
在单段腿上是**近乎恒真**的——构造上 ⑥ 会把它清到 0.01° 量级，0.5° 比可达值宽 25 倍以上，
它判不出任何行为差异（F15）。

于是必须定义四个**互不代替**的量：

| 量 | 定义 | 今天的可得性 |
| --- | --- | --- |
| `lastFrameAngle` | `angle(q_{N−1}, q_N)`：末帧**整步**转过的角 | 可由现有逐帧四元数算出（`angularSpeedDeg·dt`） |
| `preSnapResidual` | ⑥ 执行**之前** `output` 与 `endQuaternion` 的夹角 | **今天读不到**（⑥ 在 `solve` 内部覆盖了 `out`；必须在 `solve` 里新增一个出参） |
| `snapCorrectionAngle` | ⑥ 实际补上的角 | 与 `preSnapResidual` 数值相等（⑥ 是精确 `copy`），但**语义不同**：一个是「残差」，一个是「动作」 |
| `actualAngularRate` | `lastFrameAngle / dt` | 可算 |

**四者的关系**（可验证的恒等式，用来做自检）：

```text
lastFrameAngle = (⑤ 这一帧走掉的角) + snapCorrectionAngle
若 ⑤ 走满一步：  preSnapResidual = snapCorrectionAngle = lastFrameAngle − ω·dt
```

所以「末帧整步转角」与「强制对齐残差」差**恰好一个限速步长**。
60 fps 下 `ω·dt = 1.585°`；R1 报的 `L-08 101.99°` 里，**1.585° 是合法的 ⑤ 步长，
100.41° 才是 ⑥ 补的**。R1 把前者算进了后者，属于「用整步转角冒充对齐残差」——
方向不错（101.99° 与 100.41° 都远超一帧），但**数值口径错了**，而且**归因错了**：
那 1.585° 不是缺陷，是控制器正常工作。

**R1 八条记录的重新核对**（任务 B 第 3 句）：

R1 表中「抵达硬转 `arrivalSnapDeg` 3.09°–101.99°」的 8 个数，
与同一份表里「逐帧角速度」的 8 个数**恰好是 ÷60 的关系**
（`L-05 665.4/60 = 11.09`、`L-08 6119.7/60 = 101.99`、`L-42 779.8/60 = 13.00` …），
而这正是上面「分段腿」那一行的读数形态（13.00° 对 779.8°/s）。
所以这 8 个数的真实来源是 **`lastFrameAngle`**，不是 §5.4 表里定义的 `snapCorrectionAngle`。
结论：**R1 的两条断言 #6 与 #7 其实是同一个测量的两种写法**（`×dt` 与 `÷dt`），
不是两条独立判据。R2 把 #7 换成 `preSnapResidual`（今天不可测，必须新增字段），
把 #6 拆成 N4（非末帧）与 N4′（末帧）。

**帧率一致性的正确判据**（任务 B 第 4 句）：

```text
对 fps ∈ {30, 60, 120, 240}：
  (a) ∀ n < N:  ‖Δq_n‖/dt 与 fps 无关（相对差 ≤ 1%）      ← 转角率是时间的函数，不是帧率的
  (b) ∀ n < N:  ‖Δq_n‖ ≤ ω·dt·(1+ε_float)                ← 每帧转角随 dt 线性缩小
  (c) 末帧:     preSnapResidual 随 fps 上升而**下降**，240 fps 时 ≤ ε_snap
  (d) 末帧:     lastFrameAngle ≤ max(ω·dt, preSnapResidual)
```

`(c)` 是这条设计的关键：如果 240 fps 下 `preSnapResidual` 仍然大，说明残余**不是**
离散化误差，而是几何/时长问题（该加时长，或该修窗口），调帧率救不了。
**不再使用**「`arrivalSnap × fps` 是否恒定」当唯一判据——同一个字段在单段腿读 0.01°、
在分段腿读 13.00°（§5.4），乘上 fps 之后既不是同一个量、也不是同一个物理意义。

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
| `camera/CameraMotion.ts` | 用 `CameraPathEvaluation` 求值；`capped` 语义改为「确认不通过」；接 `FeasibilityReport`；**读 `orientation` 的 `preSnapResidual` 并写进 `MotionFrame`**（B） | 暂停语义、`deviation` 45% 窗口、限速与末帧对齐的**行为** |
| `camera/CameraOrientation.ts` | `solve()` 新增出参 `alignmentResidual`（⑥ 执行**之前**量一次）；**不改** ⑤⑥ 的动作本身 | 融合权重、阻尼、`stepTowards` 语义、`maxTurnRate` **数值** |
| `camera/CameraConfig.ts` | 新增 `companion.vMax`（`V_max`，默认 `Infinity`）、`offsetEnvelope.minScale`、`offsetEnvelope.width` | **`CAMERA_TUNING` 现有 18 个可调量的数值** |
| `camera/CameraLegTrace.ts` | `requiredRateAt` 用**本段相对时间**（F10）；新增 `introResidualDeg`、`railPeakSpeed`、`cameraPeakSpeed`、**`preSnapResidualDeg`**、**`lastFrameAngleDeg`**、**`endPoseErrorDeg`**（N1/N2/N7/N5/N6/N9） | 所有既有指标口径 |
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
| `maxTurnRate = 1.66`、`maxChord = 0.384`、`companion.edge = 0.18` 的**数值** | 任务 A：禁止改生产限速值；改这三个数等于换判据 |
| `CameraContinuity.test.ts:203-213` 那条**恒真**的末帧对齐断言 | 不许删、不许改阈值；只能**新增** N5 那条更严格的判据替代它的判别力（F15） |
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
另外两条**不进 P 表**，因为它们不是「今天就要拍」的：
`W`（包络过渡宽度）与「最终视觉构图」属于 §8 的 PROTOTYPE 阶段，由用户体验后确认；
`V_max` 虽然是 P1，但它的默认档 `Infinity` 已经够用（不启用 D 时行为逐位不变）。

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

## 8. CAMERA-03-PROTOTYPE（后续原型实验阶段，本轮不实现）

**目的**：把「设计上更安全」换成「观感上可接受」。§3 的四个候选是**解析推理**的产物，
它们能回答「会不会超速 / 会不会滞后」，但回答不了「折角处贴轨好不好看」。
所以必须有一个**独立于 RED** 的实验阶段，让候选在同一条航线、同一套判据下并排跑。

**候选 D 的地位（任务 G，必须写死）**：**待验证方案**，不是已证明的最优算法。
§3.4 只证明了「它的预算可以逐点算出来」，没有证明「它比 A 更好看」，
也没有证明「`W` 取某值最优」（§3.4 ② 已撤回那个说法）。

### 8.1 五个对照变体

| # | 变体 | 改什么 | 预期收益 | 预期代价 |
| --- | --- | --- | --- | --- |
| V0 | **原始基线** | 什么都不改（`speedShaping=0`、`σ≡1`） | —（对照组） | 折角滞后、末帧硬补 |
| V1 | **自适应降速** | `speedShaping`（几何曲率驱动的时间密度） | 折角处镜头变慢、前视更从容 | 整段变长；M01-CAMERA-02 §7 已实测两条正向腿越过 50 u/s |
| V2 | **连续伴轨偏移** | 传输标架（B）+ 曲率自适应收小（A），不含包络 | ② 变小且可微 | 折角仍可能超速（④⑤ 不受控） |
| V3 | **速度预算包络** | D：`σ(s)` + `V_eff` 五项分账 | 点态预算可算、可判 | 折角处几乎贴轨（构图代价） |
| V4 | **几何与时间联合规划** | 同时改 `dur`（下限/ceiling）与偏移 | 用「少量加时长 + 少量收偏移」换掉单侧的极端取舍 | 需要 P2 的授权（短腿上限） |

V4 是唯一**同时动两个自由度**的变体，也是唯一可能避免「贴轨」的：
把时间从 1.5 s 抬到 2.2 s，折角处需要的 `σ` 就从 0.3 回到 0.6 以上。
它必须排在 V3 之后测，否则分不清收益来自时间还是来自偏移。

### 8.2 每个变体都记什么

| 维度 | 记录项 | 来源 |
| --- | --- | --- |
| 观感判据 | 巡航误差峰/均值/超 40° 持续、两端残余、`preSnapResidual` | §5.1 + §5.2（N7/N5/N6） |
| 速度 | N1 记录、N2 绝对峰、N3 相对峰（空间对齐） | §5.2 |
| 构图（主观） | 折角处「金轨在画面里的位置」截图 + 1–5 分主观分 | 浏览器证据（人工打分，**不自动化**） |
| 时长 | `dur` 相对基线的变化（每段） | `DurationAdjustment` |
| 贴轨程度 | `min ‖o(s)‖ / ‖o₀(s)‖`（折角附近） | 采样器 |
| 可复现性 | SHA、有效参数指纹、`config` 快照、证据哈希 | F14 的修复 |

### 8.3 三条规则

1. **不许自动择优**。禁止把上面几项加权成一个分数自动选变体——那样「贴轨」这种
   观感代价会在加权里消失，而这恰好是 V3 唯一真正的代价。
2. **最终视觉构图与正式默认参数由用户体验后确认**（任务 G 原文）。工程侧只提供
   对照结果与推荐，不替用户拍。
3. **PROTOTYPE 的报告不得覆盖 PRE 文档**。它写在 `docs/reports/` 下的独立文件里，
   保留 V0–V4 的原始数据；PRE 只记录「实验已完成、结论是 X」。

### 8.4 入口与出口

```text
入口：CAMERA-03-RED 的 N1–N14 全绿（或明确记录哪几条红、为什么可以带着进 PROTOTYPE）
出口：用户签字确认「默认参数组合 + fallback 组合」，写进 CAMERA_TUNING
      并单独一个 commit（可 revert 回「实现但不启用」）
```

**本轮不实现上述任何变体。** 本节只回答「以后怎么做」，不回答「哪个更好看」。

---

## 9. 未决与阻断

| 项 | 状态 | 说明 |
| --- | --- | --- |
| 本地未推送提交 `0c5b5a8` | **未决（独立）** | 含帧率一致性测试与 `CameraLegTrace` 三处量测假象修复；**不在本轮基线**（基线是 `b4b587e`）。R2 **未合并、未删除、未 rebase**。要么另行推送，要么丢弃，需要用户定（任务 H） |
| `V_max` 取值 | 待 P1 | 无值就无法实现候选 D 的默认档（默认 `Infinity`，即不启用） |
| 包络过渡宽度 `W` | 待 PROTOTYPE（§8） | §3.4 已撤回「最优宽度」的说法；`W` 属观感参数，由用户体验定 |
| 短腿上限 | 待 P2 | 决定 F06 是修还是记 |
| GPU 机器重录 | 待用户 | 本机录像 5 fps，判据靠逐帧采样而非录像 |
| **S01-B（凭据传播风险）** | **独立安全阻断项（任务 H）** | 详见 §9.1。它**不阻断** CAMERA-03 的设计与 RED，但**阻断任何一次「跑旧 Canary 取证」的尝试** |
| F01–F15 的修复优先级 | 由 RED 矩阵决定 | 先红后修，不猜 |

**阻断项（设计阶段）：无。** 本轮设计不依赖任何未确定的外部条件，可以进入独立复审。

### 9.1 S01-B 的处置（任务 H，本轮不修）

S01-B 是**独立**的安全事项，不与 CAMERA-03 的任何一个 F 编号合并：

| 项 | 现状 | 本轮的做法 |
| --- | --- | --- |
| 旧 Canary 脚本（`scripts/m01fc-canary.mjs`） | 子进程继承完整环境 ⇒ 存在凭据传播风险 | **禁止执行**（本轮也未执行）。取证一律改用只读源码复核 + 已有证据文件 |
| 最小环境隔离 | 未实现 | 实现方案写在 §6.2（环境白名单 + `try/finally`），**排到 RED 之后的独立安全修复**，不塞进 CAMERA-03 |
| 实际失败路径清理 | 未验证 | 需要一次「故意让 Canary 失败」的注入测试，确认清理路径真的跑到 |
| 上传门禁失败注入 | 未验证 | `m01fc-artifact-gate` 在成功时 `allow=false`；失败路径从未被注入过，等于**从未被验证** |

这三件（隔离、失败清理、门禁失败注入）必须留给一次**独立的安全修复轮次**，
因为它们改的是取证链路本身，混进相机行为修复里会让「哪一步导致的失败」不可分辨。
