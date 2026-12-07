# M01-CAMERA-03-PRE · 运动模型设计冻结

**模式**：DESIGN_ONLY / READ_ONLY。本文只做调查、数学推导、方案设计与文件级规划。
本轮**没有**修改任何生产代码、默认参数或测试断言。

- 基线：`b4b587e37c52d26cb64d7cff6a7004b9fcc79c10`（分支 `fix/m01-camera-follow`）
- 本文所在分支：`fix/m01-camera-03-pre`
- 状态：见 `docs/reports/M01-CAMERA-03-PRE.md`

---

## 0. 本轮不做什么

| 禁止项 | 本轮的实际做法 |
| --- | --- |
| 提前实现生产算法 | 只给公式、契约、文件与依赖顺序；`src/**` 零改动 |
| 修改正式默认参数 | `CAMERA_TUNING` 一个数都没动；新增参数的**取值**留空待决 |
| 降低测试断言 | 逐条核对既有阈值，只**新增**判据，不改旧阈值 |
| 伪造运动现场与证据 | 未生成任何新录像、截图或指标文件 |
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
| `s`（位置进度） | 无量纲 | `[0,1]` | 由 `raw` 经 `positionProgress` 映射 | `CameraMotion` | 端点严格等于停靠位 |
| `raw`（时间进度） | 无量纲 | `[0,1]` | `elapsed / duration` | `CameraMotion` | 对外 `progress` 报这个 |
| `P`（镜头位置） | 世界单位 | 三维 | 每帧 | `OrbitSampler`（几何）+ `CameraMotion`（叠加 deviation） | `= rail + offset + deviation·残差` |
| 伴轨偏移 `o` | 世界单位 | 三维向量 | 每帧（`s` 的函数） | `OrbitSampler` | 端点 = `−T·7.2 + UP·0.85`；中段 `(−T·2.2 + UP·0.5 + N_h·2.6)` |
| `N_h`（横向法向） | 单位向量 | 水平面 | 每帧重算 | `horizontalPerpendicular(travel)` | **每帧由切向重新定义**，见 F03 |
| `lookTarget` | 世界单位 | 三维 | 每帧 | `CameraLookAhead` | `= rail点(u+Δ) + 当前 offset` |
| `forward` | 单位向量 | 球面 | 每帧 | `CameraOrientation` | 经阻尼 + 限速，**不保证**等于理想方向 |
| `angularSpeed` | 度/秒 | `[0, ∞)` | `dt` 上的一阶差分 | `StarfieldStage.frameAngularSpeed` | 暂停时为 `null`（不是 0） |
| `duration` | 秒 | `> 0` | 每段常量 | `resolveDuration` → 被 `resolveWindows` 改写 | 见 §5 |
| `introEnd / outroStart` | 无量纲进度 | `[0.02,0.98]` | 每段常量 | `CameraMotion` | 验收用它切巡航窗口 |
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

### 2.1 定义

```text
P(t) = Rail( u( s(t) ) ) + Offset( u( s(t) ), v(t) )
s(t) = warp( ease( clamp(t / duration, 0, 1 ) ) )
u(s) = uFrom + (uTo − uFrom)·s            （backward 时 uFrom > uTo）
v(t) = |dP/dt|                           （由同一式反解，不另取差分）
```

- `Rail`：`plan.curve.getPointAt(u)`，等弧长；
- `Offset`：伴轨偏移，**必须只依赖 `(u, s, v)`**，不得依赖帧号、上一帧状态或时间；
- `warp`：`positionProgress(profile, ·)`；未启用降速时是恒等。

### 2.2 偏移的导数 —— 本轮的核心公式

把 `Offset` 写成轨道标架上的分量：

```text
o(u) = −p(u)·T(u) + r(u)·UP + l(u)·N_h(u)
```

对弧长求导（`dT/ds = κ·N`，`dN_h/ds ≈ −κ·T`，`INVALID` 处见 §2.3）：

```text
|do/ds| ≈ κ(u) · √( p(u)² + l(u)² )        （p、r、l 缓变时的一阶近似）
```

于是**「镜头自己走的路」的速度**是：

```text
v_offset(u) = κ(u) · √( p² + l² ) · v_rail(t)          … (★)
```

这条式子解释了 M01-CAMERA-02 §10.4 记下的现象，并且给出它的**解析上界**：

| 位置 | κ = 1/r | √(p²+l²)（中段） | 巡航 v=11.5 | 峰值 v≈3×=34.5 |
| --- | --- | --- | --- | --- |
| `eternity`（r=0.34） | 2.941 | 3.406 | **115 u/s** | **345 u/s** |
| `fortune`（r=0.40） | 2.500 | 3.406 | 98 u/s | 294 u/s |
| `courage`（r=1.58） | 0.633 | 3.406 | 24.8 u/s | 74 u/s |
| `departure`（r=15.68） | 0.0638 | 3.406 | 2.5 u/s | 7.5 u/s |
| 直线段（κ→0，如 `encounter→eternity` 的中段） | 0 | 3.406 | 0 | 0 |

对账实测（`docs/evidence/m01-camera-02/data/variant-comparison.json` 的 `maxSpeed`）：
30→480 fps 依次 146.7 / 207.1 / 240.1 / 246.7 / 273.0。按 (★)，480 fps 的窗口是
2.08 ms、峰值速度下穿过 0.63 单位的折角只要 18.3 ms——**只采到 8.8 个点**，
所以读数仍在向 345 逼近而尚未到达。这解释了「不收敛」：**它不是数值噪声，
是尖峰没被采到**。

> 这条推论的判别力由 RED 矩阵 R-10 负责：把 `v` 固定成常量再量，序列必须收敛到 (★)。

### 2.3 三个可判定的必要条件

任何候选方案必须同时满足下面三条，否则不接受（三条都是**对 (★) 的直接推论**）：

1. **偏移可微**：`dN_h/ds` 必须处处存在且有界。
   今天 `horizontalPerpendicular` 在 `|T.y| → 1` 时退回固定 `(1,0,0)`
   （`math/vector.ts:35-44`），`dN_h/ds` 在那里是冲激。当前航线 `T.y` 最低到 −0.6，
   还没触发；但它是一条**潜在**的不连续，F03 的一半在这里。
2. **速度预算**：`v_offset(u) + v_rail(u) ≤ V_max`。
   取 `V_max = 50 u/s`（与既有七段判据同量级），在 `κ=2.941` 处等价于
   `√(p²+l²) ≤ 50 / (2.941·v_rail)`。巡航速度下这是 **≤ 1.48**，峰值速度下 **≤ 0.49**。
   ——**今天的 3.406 差 2.3～7 倍。这就是缺陷的准确坐标。**
3. **同一份 `Offset` 服务所有消费者**：渲染、量测、Camera Lab 叠加层读同一函数，
   不允许任何一处「为了指标好看」在本地重算偏移。

### 2.4 三个消费者今天各自取的时间基准

| 消费者 | 用的时间 | 用的参数来源 | 结论 |
| --- | --- | --- | --- |
| `CameraMotion.update` | `elapsed/duration`（本段） | `this.tuning`（实时） | 正确 |
| `CameraLegTrace.requiredRateAt` | 传入 `t`（多段时是**全局累计**）+ `activeLeg.duration`（本段） | 同一 tuning | **错位**：第 2 段起 `raw = t/duration > 1` 被夹到 1 |
| `CameraLabPanel` 采样 | 独立 rAF（10 Hz） | 读快照 | 与渲染帧不同步，只作观察用 |
| E2E 采样 | 独立 rAF（每帧）+ `performance.now()` | 读 `getCameraSnapshot` | 与 `handleFrame` **同队列不同顺序**，见 F13 |

---

## 3. 运动模型候选

约束（任务书给定，本轮不得违反）：保留星辰世界坐标；保留**统一可见星轨**；
真实连续穿越（不许逐站停靠）；不许靠放大前视容差规避。

### 3.1 候选 A —— 曲率自适应伴轨偏移

把 (★) 里的 `√(p²+l²)` 乘一个随曲率下降的系数：

```text
λ(u) = clamp( √(p²+l²)_target / √(p²+l²)_nominal , λ_min, 1 )
     = clamp( V_budget / ( κ(u)·v_ref·√(p₀²+l₀²) ) , λ_min, 1 )
```

或等价的启发式（不用 `v_ref`，只按半径比）：

```text
λ(u) = smoothstep( R_c , R_c/4 , r(u) )      r = 1/κ，R_c 为「开始收拢」的半径
```

- **改什么**：`Offset` 的横向与后撤分量（中段值），端点仍由 `edgeWeight` 收拢到
  `arrivalDistance`，所以停靠构图**逐位不变**。
- **不改什么**：`plan.curve`（星轨）、`stances.lookAt`、`duration`、朝向算法。
- **解析收益**：`v_offset` 直接乘 `λ`。取目标 `V_budget = 50`、`v_rail` 按实测 11.5：
  `κ=2.941` 时 `λ = 50/115 = 0.43`；若同时允许峰值，`λ = 0.145`。
- **风险**：折角处镜头贴轨更近，构图变化；`λ_min` 是纯观感参数。
- **需要用户决定**：`R_c` 或 `V_budget` 的**取值**（本文只给区间与代价）。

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

### 3.4 候选 D —— 速度预算偏移包络（推荐）

把 A 的参数从「观感系数」换成**一个有单位的物理量**：

```text
V_budget  [u/s]              镜头「自己走的那部分」允许的最大速度
σ(u)    = clamp( V_budget / ( κ(u)·v̂(u)·√(p₀²+l₀²) ) , σ_min , 1 )
o(u)    = σ(u)·( −p₀·T + l₀·N ) + r·UP        （端点由 edgeWeight 拉回，σ(s=0,1)=1）
```

- **为什么它比 A 好**：`λ_min`/`R_c` 无法判断「收得够不够」；`V_budget` 直接就是
  (★) 的左边，**能不能过判据是可算的**，不需要试参数。
- **为什么它比「提高 `speedShaping`」好**：降速把整段变长（M01-CAMERA-02 §7 的
  两条峰速超限就是它带来的），而包络**只改镜头离轨的距离**，不改时长。
  两者是正交的两个自由度，可以分开决策。
- **代价（必须报给用户）**：折角处镜头几乎贴着金轨。按 `V_budget=50`、巡航速度：
  `κ=2.941` 处 `√(p²+l²)` 从 3.406 降到 1.48 —— 相当于 `lateral 2.6 → ~1.1`。
  折角处「金轨从侧前方掠过」的构图会变成「金轨从正下方掠过」。
- **风险**：`σ` 若随 `v̂` 变化（`v̂` 由 `s(t)` 决定，而 `s` 又依赖 `profile`），
  会形成一层弱耦合。设计上必须用**巡航速度常量**做 `v̂`（`σ` 只依赖 `u`），
  否则偏移场不再是 `u` 的纯函数，§2.1 的函数式契约就破了。

> **本轮不做的事**：不选 `V_budget` 的值。默认 `V_budget = ∞`（即 `σ ≡ 1`），
> 行为与今天逐位相同。这样才能满足「不改默认行为」。

### 3.5 四方案对照

| | 改几何 | 改时长 | 改构图 | 解析收益 | 单独可过判据 | 需用户定 |
| --- | --- | --- | --- | --- | --- | --- |
| A 曲率自适应偏移 | 否（只改偏移） | 否 | 折角处是 | 中（靠 `λ` 的形状） | 取决于 `R_c` | `R_c` / `λ_min` |
| B 稳定标架 | 否 | 否 | 否 | 今天为 0 | 否（单独） | 无 |
| C = A+B | 否 | 否 | 折角处是 | 同 A + 可证 | 同 A | 同 A |
| **D 速度预算包络** | 否 | 否 | 折角处是 | **强（可直接算）** | **是（有界可证）** | **`V_budget`** |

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

### 4.2 最终可行性确认（F02 的解法）

今天 `resolveWindows` 的最后一步是：

```ts
actual = shaped;                     // shaped 可能已经被 ceiling 夹住
this.shapingSkipped = false;
```

**没有**再确认 `peakSpeedOf(profile, actual) ≤ peakSpeedOf(null, actual)` 是否成立。
夹在 `ceiling` 上时迭代被截断，函数**静默返回一个仍然超速的映射**。

设计（CAMERA-03 实现，本轮只写契约）：

```text
confirm(tuning, leg, profile, actual) → { ok, peakSpeed, peakRate, reason }

判定三条，全部用与量测同一口径的求值函数：
  (1) peakSpeed  ≤ max( referencePeak, analyticLimit )      不加速任何一处
  (2) peakRate   ≤ ω_max · (1 + ε)                          角速度不越界
  (3) maxOffset  ≤ OrbitSampler.maxOffset                   偏移不越界
不 ok → 进入 §4.3 的降级阶梯，并把 reason 记入 DurationAdjustment。
```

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

### 4.4 「2.5×」和「8 s」谁在管

用 `2.5·d₀` 与 `8` 取更紧的一条（CAMERA-02 的修复）。实测含义：

| 航段 | d₀ | ceiling | 谁起作用 |
| --- | --- | --- | --- |
| 08 `guardian→wish`（arc≈73） | 3.4（撞 maxDuration） | min(8.5, 8) = **8** | 8 s |
| 短段 `courage→fortune`（arc≈17.5） | 1.5（撞 minDuration） | min(3.75, 8) = **3.75** | 2.5× |
| 09 改道后（arc≈68） | 3.4 | **8** | 8 s |

结论：**短段永远由 2.5× 管**，而短段的 `d₀` 被 `minDuration=1.5` 顶住，
所以「极短航段装不下转身」是结构性的（F06）。可选解法只有两个，
都要用户定：抬高短段的 `2.5×`，或允许短段用到 8 s 绝对值。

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

### 5.2 新增

| 指标 | 口径 | 阈值 | 为什么需要 |
| --- | --- | --- | --- |
| 线速度（绝对） | `‖ΔP‖/Δt`，逐帧 | ≤ `instantaneousSpeedLimit() = 126` | 42 条腿里有长腿，均值上限 42 ⇒ 峰值合法到 126；**不能用 50 冒充全域上界** |
| 线速度（相对） | 与基线同段同帧率对比 | 新 ≤ 旧 × 1.00 | 「不加速任何一处」 |
| 角速度 | `‖Δq‖/Δt`，逐帧 | ≤ `maxTurnRate`（95°/s）+ 1e-6 | 已有，扩到 42 腿 |
| 加速度（收敛性） | `‖Δv‖/Δt` 在 30/60/120/240 fps 下的序列 | 相邻两档差 ≤ 10%，且 240 fps 不再单调上升 | **这是新的、也是最关键的一条**：C² 连续才收敛；今天的 3114→32458 会被它判红 |
| 偏移 | `‖o‖` | ≤ `OrbitSampler.maxOffset` | 已有，扩到 42 腿 |
| 稳定性 | 同一输入跑两次，逐帧逐位相等 | 严格 | 防「结果依赖调用顺序」 |

**加速度判据为什么必须是「收敛性」而不是「阈值」**：阈值可以靠调参糊过去，
收敛性不能——它直接检验路径是不是 C²。今天折角处的尖峰在任何阈值下都能
「调到刚好不超」，但一换帧率就露馅。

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
| `camera/CameraConfig.ts` | 新增 `companion.offsetBudget`（`V_budget`，默认 `Infinity`）、`offsetEnvelope.minScale` | **`CAMERA_TUNING` 现有 18 个可调量的数值** |
| `camera/CameraLegTrace.ts` | `requiredRateAt` 用**本段相对时间**（F10） | 所有既有指标口径 |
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
| 参数 | `V_budget = Infinity` ⇒ `σ ≡ 1`，逐位回到今天 | 单点 |
| 代码 | 每个文件一个 commit；`git revert <sha>` 单文件回退 | 单文件 |
| 阶段 | RED 全绿才允许改默认参数；改默认参数单独一个 commit | 可回退到「实现但不启用」 |

---

## 7. 必须由用户决定的产品决策

| 编号 | 决策 | 选项 | 各自代价（实测/解析） |
| --- | --- | --- | --- |
| **P1** | 折角处镜头贴轨多近 | ① 不动（`V_budget=∞`，现状 207–273 u/s）② 包络到 50 u/s ③ 包络到 30 u/s | ②`√(p²+l²)≈1.48`（`lateral 2.6→~1.1`）；③≈0.89（几乎贴轨）。三种都可能改折角构图 |
| **P2** | 短腿装不下转身怎么办 | ① 维持 2.5×（现状，末帧 13° 硬转）② 短腿允许到 8 s ③ 允许分两段（逐站停靠） | ②短腿最长 +2.85 s；③产品语义从「穿越」变「停靠」，M01-CAMERA-02 已否 |
| **P3** | `speedShaping` 是否启用 | ① 维持 0 ② 全局 4.5 ③ 按航段类型 | ②两条正向腿越过 50 u/s；③需要先解决 P2 |
| **P4** | `MIN_CHORD_ARC` 是否调整 | ① 维持 0.6（折角处限幅失效）② 调到 1.0–3.0 | ②指标变好，但前视点会落到折角另一侧（「看着墙上」） |
| **P5** | 42 条腿的巡航判据是否全域生效 | ① 只对「旅程实际会飞的 7+ 段」② 对全部 42 段 | ②长腿 `d₀=3.4` 时峰值合法到 126，与「≤30°」可能冲突，需要先测 |

**本轮不改任何一个。** 这五条都写进报告 §5，等用户拍。

---

## 8. 未决与阻断

| 项 | 状态 | 说明 |
| --- | --- | --- |
| 本地未推送提交 `0c5b5a8` | **未决** | 含帧率一致性测试与 `CameraLegTrace` 三处量测假象修复；**不在本轮基线**（基线是 `b4b587e`）。要么另行推送，要么丢弃，需要用户定 |
| `V_budget` 取值 | 待 P1 | 无值就无法实现候选 D 的默认档 |
| 短腿上限 | 待 P2 | 决定 F06 是修还是记 |
| GPU 机器重录 | 待用户 | 本机录像 5 fps，判据靠逐帧采样而非录像 |
| F01–F14 的修复优先级 | 由 RED 矩阵决定 | 先红后修，不猜 |

**阻断项：无。** 本轮设计不依赖任何未确定的外部条件，可以进入独立复审。
