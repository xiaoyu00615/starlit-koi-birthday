# CAMERA-MOTION · 星轨摄像机运动

本文记录 M01 的镜头系统：它由哪些部件组成、凭什么保证「连续」、暂停为什么是冻结而不是减速，以及五次被数值测试打回的设计。

**M01-R1.1 起结构有实质变化**：可见星轨与摄像机参考系合并成同一条曲线。旧版 `CameraPath.ts`（`buildRouteCurve` 画轨、`buildTravelCurve` 另造飞行曲线）已整体删除——那是「镜头不沿可见星轨飞」的根因。

**M01-R1.2 追加三件事**：抵达阶段被拆成「飞行 / 点亮 / 已揭晓」三段并各自有冻结语义（`ArrivalWindow`）；`railOffset` 从恒为 0 的占位值改成真实测距；首页入场段不再是一条零长度假轨段，而是一段**被画出来**的引导线。

**M01-CAMERA-01 换掉了朝向的来源**：镜头不再插值「起点姿态 → 终点姿态」，而是每帧看向**路的前方**（动态前视 + 平行传输标架 + 有界角速度 + 帧率无关阻尼）。第 4.4 / 4.5 两节记录的是**旧方案**被数值打回的过程，结论仍然有效（它们解释了为什么最终没有走「视线 slerp」那条路），但现行实现见 **第 9 节**与 `docs/engine/CAMERA-ORIENTATION.md`。

**现行正式默认（M01 收尾，2026-12-29）**：摄影机路径默认是 **G7 独立电影式路径**，
不是下文历史章节里的 G2 伴轨。可见金色星轨（A）、摄影机路径（B）、观察方向（C）
三系统分离：G7 是单段三次 Bézier，不采样星轨几何（只借星轨中点决定弯曲侧），
抵达侧冲突时在直达 / 左绕 / 右绕三条曲线中打分选优；时长按自身弧长 + 转向预算
（24°/s）建议，绝对上限 `min(12, max(4.5, 建议时长×1.9))`，曲率自适应降速增益 4.5；
观察方向为前视弦 + 目标星渐进吸引 + 方向场低通。单一事实源：
`DEFAULT_PATH_CANDIDATE_ID` 与 `candidateMotionAssembly`
（`src/engine/camera/CameraPathCandidates.ts`），正式路径与 Camera Lab 共用；
G2/G4/G5 保留为 Lab 对照，入场段无组装、走生产口径。
全量 42 航段交付模拟：切向总转角 ≤101.2°、弧弦比 ≤1.09、峰值速度 ≤28.1u/s、
42/42 抵达、瞬移 0。主观舒适度未经真机验证。

**计划层 `INFEASIBLE` 的读法**：可行性标签来自历史转身预算，其中 `steepest`
（单步转角 × 步数）是历史量测口径、会虚高需求时长；标签为 `INFEASIBLE` 只表示
「纸面预算装不下」，不等于实际交付超限——交付是否达标以独立量测的峰值速度 /
角速度 / 抵达状态为准。修正 steepest 口径会改变计划时长，属行为变更，未实施。

代码位置：

| 文件 | 职责 |
| --- | --- |
| `src/engine/orbit/OrbitPlan.ts` | **唯一**轨道曲线 + 每颗星的停靠位 + 逐段轨段几何 + 入场引导线 |
| `src/engine/orbit/OrbitSampler.ts` | 轨道取位：`轨道点 + 伴轨偏移`（偏移量可测、有上界） |
| `src/engine/orbit/OrbitRenderer.ts` | 把同一条曲线画成可见星轨，并高亮当前激活轨段 / 入场引导线 |
| `src/engine/camera/CameraConfig.ts` | 全部可调参数（`CAMERA_TUNING`、可调范围 `CAMERA_TUNING_BOUNDS`） |
| `src/engine/camera/CameraMotion.ts` | 时间驱动的位姿控制器（唯一会改变镜头位置的地方） |
| `src/engine/camera/CameraPathCandidates.ts` | 路径候选 G2/G4/G5/G7/G8/G9/G10/G11（G11 少弯折闭环轨道实验，G10/G9/G8 对照）、正式默认与组装口径单一事实源 |
| `src/engine/camera/CameraMotionPlan.ts` | 航段计划：时长预算、融合窗口、可行性判定 |
| `src/engine/camera/MotionPathSource.ts` | 候选路径 / 观察方向场适配到计划层 |
| `src/engine/camera/CameraLookAhead.ts` | 动态前视：决定「这一刻该看向哪里」（纯几何） |
| `src/engine/camera/CameraOrientation.ts` | 朝向求解：平行传输标架 + 两段融合 + 阻尼 + 限速 |
| `src/engine/camera/CameraRotation.ts` | 旋转数学：最小弧、显式上方向建基、帧率无关阻尼、单步限速 |
| `src/engine/camera/CameraTelemetry.ts` | 读数口径：视线夹角、航向夹角、角速度、滚转探针 |
| `src/engine/camera/CameraRig.ts` | 把位姿写进 `PerspectiveCamera`，并叠加呼吸 / 视差 |
| `src/engine/camera/CameraLab.ts` | 开发模式参数工作台的序列化 / 校验（不进生产包） |
| `src/engine/starfield/ArrivalWindow.ts` | **抵达窗口的可冻结时钟**（点亮 / 揭晓倒计时 / 呼吸缓动的唯一时间源） |
| `src/engine/starfield/StarfieldStage.ts` | 门面：把「飞行冻结」与「抵达窗口冻结」合成一个 `isPaused()`，并对外报 `phase` / `getCameraSnapshot()` |
| `src/app/stage/JourneyStage.tsx` | 装配点：旅程状态 → `travelTo / pauseTravel / resumeTravel / snapTo` |

---

## 1. 为什么单独拆一个控制器

三条硬约束决定了它不能写在组件里：

1. **必须能脱离 WebGL 测试**。「镜头没有瞬移」是可以用数字证明的，前提是运动逻辑是纯数学。
2. **必须时间驱动**。用帧数累加会让 120Hz 屏和 30Hz 手机走出两种速度。
3. **必须与页面解耦**。首页 `/` 和旅程 `/journey` 共用同一个舞台实例，镜头才不会被路由切换重置。

因此 `CameraMotion` 只认识 `Vector3 / Quaternion / 轨段`，不知道 React、不知道路由、不知道节点文案。

---

## 2. 统一轨道（M01-R1.1 的核心改动；历史口径）

> 注：本节描述可见金色星轨 A 与 G2 历史路径的统一轨道。现行默认 G7 的摄影机
> 路径 B 已独立于星轨（见文首）；§2.4 入场段、§2.5 收尾段仍适用于入场/收尾。

### 2.1 一条曲线，两个用途

```text
createOrbitPlan(nodes)
        │
        ├── Curve（centripetal Catmull–Rom，一条）
        │        ├── OrbitRenderer  → 屏幕上那条金色星轨
        │        └── OrbitSampler   → 摄像机取位的参考系
        │
        └── Stances（每颗星的停靠位）
                 position = curve.getPointAt(u) − tangent·arrivalDistance + UP·arrivalRise
                 lookAt   = 该点的轨道点
```

「镜头贴着可见星轨飞」因此不是靠调参调出来的，而是**结构上只有一条曲线可用**：渲染和采样拿的是同一个 `plan.curve`，没有第二条可以被悄悄构造出来的飞行曲线。

### 2.2 伴轨偏移（companion offset）

摄像机不落在轨道线上（否则星轨会穿镜头近平面），而是落在一条**有明确定义的伴轨曲线**上：

```text
position = rail + (−tangent · pullBack) + (UP · rise) + (水平法向 · lateral)
```

| 位置 | pullBack | rise | lateral | 偏移模长 |
| --- | --- | --- | --- | --- |
| 段首 / 段尾（`s = 0 / 1`） | 7.2 | 0.85 | 0 | 7.12 – 7.82 |
| 中段 | 2.2 | 0.5 | 2.6 | 3.44 |

- 端点值与 `OrbitStance` **完全重合**：抵达构图就是停靠位，不存在第二套机位定义。
- 端点偏移的精确式是 `√(d² + r² − 2·d·r·T.y)`；切向水平时退化成 `√(7.2²+0.85²) ≈ 7.25`，而真实航线里切向竖直分量最低到 −0.6，实测 **7.81**。
- 因为 `|T.y| ≤ 1`，解析上确界是 `d + r = 8.05`，`COMPANION.maxOffset` 取这个值作为验收上界（早期版本写成 7.25，漏掉了 `T.y` 项，属于上界算错而不是放宽阈值）。

### 2.3 等弧长参数 `u`

`progress` 是时间进度，星轨渲染和可见轨段定位要的是**弧长**参数。两者通过 `getLengths(640)` 的累计弧长表换算，所以：

- `sample(u)` 沿轨道匀速取点（视觉上轨段匀速点亮）；
- `progress` 仍是线性时间（`progress = elapsed / duration`），便于断言单调。

### 2.4 入场段（M01-R1.2）

首页机位不在轨道上。旧实现把入场段写成 `uFrom === uTo`、`arcLength === 0` 的「假轨段」：画面上的位移全部来自偏差补偿与伴轨偏移的收拢，而遥测里这一段没有任何轨道参考——镜头和可见轨迹是脱节的。

现在入场段是一等公民：

```ts
type OrbitEntryLeg = {
  kind: 'entry';
  from: Vector3;        // 首页全景机位
  to: Vector3;          // 轨道起点（第一颗星的抵达侧）
  arrivalU: 0;          // 接到主轨的哪个弧长参数上
  arcLength: number;    // = from.distanceTo(to)，真实长度
  duration: number;
};
```

- `OrbitRenderer` 用 64 个采样点把 `from → to` 画成一条**可见引导线**，飞行时抬亮（`setEntryActive(true)`），抵达后淡回常态。
- 采样时 `railU = null`、`railOffset = null`：这一段本来就**没有**主轨道参考位置，用 `null` 表达「无参考」比用 `0` 表达「正好贴着」诚实。
- 到引导线的距离实测 ≤ 3.6e-15（单测 `< 1e-6`），也就是说镜头确实走在这条被画出来的线上，不再靠偏差补偿硬掰。
- 入场段仍然保留偏差衰减窗口，但只用于吸收「首页机位被指针视差轻微带偏」的残差。

#### 2.4.1 入场段可改道（M01-R1.3）

首次入场走到一半时，用户可以在星图里改选别的星。旧实现的入场段把 `plan.entry.to`（第一颗星）写死，而 `CameraMotion` 收尾时又用 `stanceOf(toId)` 重算终点——两者在改道时不一致，最后一帧只能靠**位置瞬移**把镜头掰到新目标上。

现在入场段的两个端点都是**参数**：

```ts
createEntryLeg(plan, toId, tuning = CAMERA_TUNING, from: Vector3 = plan.entry.from)
  // origin = from.clone()            ← 调用方传入的摄像机真实位置
  // target = stance.position.clone() ← 所选节点的停靠位
  // fromId = 'camera'                ← 不冒充 overview
```

四条契约（`OrbitEntryRetarget.test.ts`，11 例）：

| 契约 | 断言 |
| --- | --- |
| `sample(0)` 是真实起点 | 与传入 `from` 距离 `0`；连续改三次目标时从不回到全景机位 |
| `sample(1)` 是目标停靠位 | 与 `stance.position` 距离 `0`，七颗星逐一验证 |
| 最后一帧不瞬移 | 终点帧位移 `< 1e-9`；改道瞬间 `distanceTo(改道前位置) === 0` |
| 引导线与实际路径逐点一致 | 渲染顶点 vs 采样器逐点 `< 2e-5`（顶点是 Float32，天然差一个 ulp） |

渲染侧同步改：`OrbitRenderer.setEntry(from, to)` 在**固定 65 个顶点**上逐点 `setXYZ` + `needsUpdate`，不重建 `BufferGeometry`——所以反复改道不可能残留旧线，顶点数恒为 65。`resetEntry()` 在 `showOverview()` / `snapTo()` 时复原默认线。

真实浏览器实测（`docs/evidence/m01-r13/`，种子 `20260421`）：入场 40.1% 暂停后改选相遇星，引导线起点与暂停位置距离 `3.7e-7`、终点位移 `14.68`（默认目标 → 相遇星）、切换帧位移 `0.000000`、飞行段最大脱线 `0.000000`、最大速度 `74.11` 单位/秒、与启程星最近距离 `2.856`（没有「先飞到第一颗再瞬移」）。

### 2.5 收尾段：短距离不等于已抵达（M01-FINAL-CLOSURE / F01）

`createOrbitLegFromU()` 在弧长 `< MIN_LEG_LENGTH`（0.35）时返回 `null`。R1.3 及之前的 `travelTo()` 把 `null` 直接读成「已经到了」，立刻 `completeArrival()`。这个等式只在一种情况下成立——摄像机真的停在目标停靠位上。

**为什么不能用「轨道参数接近」代替「位姿抵达」**：摄像机从来不在金轨上，而是带伴轨偏移（§2.2）。偏移在端点收拢、中段张开到 `midPullBack 2.2 / midRise 0.5 / midLateral 2.6`，实测能把机位甩出 7 个世界单位。所以 `uFrom ≈ uTo` 时，镜头可能正挂在偏离停靠位好几个单位的位置上，朝向也可能还朝着上一段的前进方向。

现在决策被抽成纯函数 `resolveTravelDecision()`（`src/engine/orbit/leg-resolution.ts`），输出四档而不是两档：

| 决策 | 条件 | 行为 |
| --- | --- | --- |
| `travel: 'rail'` | 能造出主轨航段 | 走主轨（原逻辑） |
| `travel: 'entry'` | 没有主轨参考（从全景机位出发 / 首次入场） | 走可见引导线 |
| `travel: 'settle-entry'` | 主轨航段退化为 `null`，但位姿**未**停在停靠位 | 用一条短引导线从**当前真实位置**直线收尾到停靠位 |
| `arrive: 'at-stance'` | 位置与朝向双判据同时满足 | 才允许直接完成抵达 |

抵达双判据（不是单看位置）：

```ts
STANCE_POSITION_EPS = 1e-3   // 世界单位
STANCE_ANGLE_EPS    = 0.02   // 弧度，约 1.15°
```

三条硬约束：

1. **不允许用 `snapTo()` 掩盖连续性**。收尾段是 `kind: 'entry'` 的直线段，`OrbitRenderer` 会把它画成可见引导线，逐帧位移受 `maxMeanSpeed` 约束（单测断言不超过瞬时上界 126 单位/秒）。
2. **改道必须取消旧任务的抵达资格**。`travelTo()` 现在先 `motion.stop()`、清 `arrivedNode`、`arrivalWindow.reset()`，再解析决策——否则上一段任务的 `onArrive` 仍会把揭晓排进窗口。
3. **收尾段长度 = 真实剩余距离**。`createSettleEntryLeg()` 的 `arcLength` 就是 `from.distanceTo(stance.position)`，时长按 `cruiseSpeed` 折算并夹在 `[0.25s, 1.2s]`，短距离不会被拉成一段夸张的长镜头。

`leg-resolution.test.ts`（10 例）全部走**生产路径**构造夹具：用 `CameraMotion` + `travelOrbit` 把镜头推进到缺陷窗口再 `pause()`，不手搓位姿——手搓的位姿落在金轨上，恰好绕开了伴轨偏移这个真正的坑。

`travelTo()` 同时加了重复选择守卫：目标就是 `arrivedNode`、阶段 `settled`、没有在飞、且 `isAtStance()` 成立时，只更新焦点，不重播揭晓。变异探针证明这条守卫是有效的（去掉后真实浏览器用例报出 `["igniting"×7, "settled"×8]`）。

**可达性如实记录**：交互层目前被状态机短路（`focus` 同一颗星在 `arrived` 阶段直接返回原状态），所以这条缺陷分支现在只在**引擎 API 层**可达；零长度实例（同一颗星被揭晓两遍）由真实浏览器用例守住。

---

## 3. 时间、进度与暂停

```ts
elapsed = min(elapsed + dt, duration)
raw     = elapsed / duration
eased   = easeInOutCubic(raw)
sample  = sampler.sample(leg, eased)
position = sample.position + deviation × (1 − smoothstep(0, 0.45, eased))
```

- `dt` 夹到 `[0, 0.1]`：一次长卡顿不会让镜头一帧飞完全程。
- 时长 `clamp(length / cruiseSpeed, 1.5, 3.4)`，再用 `length / maxMeanSpeed` 兜底（见 3.1）。
- `progress` 上报 `raw`（线性时间），不是 `eased`。

### 3.1 `maxMeanSpeed` 约束的是平均速度，不是瞬时峰值（M01-R1.2）

```ts
resolveDuration(length, tuning) = clamp(
  max(length / cruiseSpeed, length / maxMeanSpeed),
  minDuration,
  maxDuration,
)
```

这个式子只保证 `arcLength / duration ≤ maxMeanSpeed`，也就是**平均**速度有上限。位置走 `easeInOutCubic`，它的导数峰值是 **3**，所以瞬时速度可以到平均值的 3 倍：

| 量 | 定义 | 值 |
| --- | --- | --- |
| `maxMeanSpeed` | 平均速度上限（`resolveDuration` 真正约束的量） | 42 |
| `EASE_IN_OUT_CUBIC_PEAK_RATE` | `easeInOutCubic` 导数峰值 | 3 |
| `instantaneousSpeedLimit()` | 瞬时速度上界 = `maxMeanSpeed × 3` | **126** |
| `legMeanSpeed(leg)` | `arcLength / duration`，用于事后核对 | 逐段 |

改名（`maxSpeed → maxMeanSpeed`）而不是改数学，是因为「按瞬时峰值反解时长」会把最短航段拖成最长航段：`length / 126` 再乘 3 倍峰值，短段的平均速度会被压到巡航速度的十分之一，观感变成「慢慢挪」。所以保留原约束、把名字和注释写准，另外用一个显式的 `instantaneousSpeedLimit()` 给测试当上界。

`OrbitPlan.test.ts` 用三段锁住语义：最短航段（卡 `minDuration`，平均不超 `maxMeanSpeed`，实测峰值 `> maxMeanSpeed` 且 `≤ instantaneousSpeedLimit()`）、最长航段（平均被压）、入口段（`arcLength ≈ plan.entry.length`，峰值 `< maxMeanSpeed`——短段还没加速就结束了）。

### 3.2 暂停是冻结，不是减速

```ts
pause():  paused = true;   // elapsed / leg / 目标 / duration 全部不动
update(): if (paused) { speed = 0; return emit(false); }
```

冻结的是**渲染时钟对 journey 时钟的消费**，不是场景：不销毁、不重建曲线、不回起点。暂停期间以下全部逐位不变（由 `CameraMotion.test.ts` 与浏览器实测双重确认）：

| 冻结项 | 单元测试 | 浏览器实测（`evidence.json`） |
| --- | --- | --- |
| 位置 | `distanceTo === 0` | `positionDelta = 0` |
| 朝向 | 四元数四分量逐位相等 | `quaternionDelta = 0` |
| 进度 | `toBeCloseTo(progress, 6)` | `progressDelta = 0` |
| 剩余飞行时间 | `toBeCloseTo(remaining, 6)` | `remainingDelta = 0` |
| 轨道参数 `u` | `currentRailU` 不变 | `railUDelta = 0` |

> 为什么朝向断言从「夹角为 0」改成四分量逐位相等：四元数只要不是严格单位长度，`angleTo` 就会把 1e-15 的浮点误差放大成 5e-8 弧度的假读数。逐位相等是更强的断言，也正好对应「冻结」的语义。

`CameraMotion` 暴露 `remainingSeconds`，但暂停时**不递减**——这是「恢复后还剩多久」的唯一来源，也是 UI 进度条在暂停时不动的原因。

### 3.3 `railOffset`：真实距离，且允许「没有参考」（M01-R1.2）

`railOffset` 报的是**镜头到当前轨道参考点的实际距离**，不是「设计偏移量」：

```ts
this.railU = sample.u;
this.railOffset = sample.u === null ? null : this.position.distanceTo(sample.rail);
```

- 抵达帧不再是 `0`：停靠位在轨道点后方 `arrivalDistance`、上方 `arrivalRise`，所以抵达时测出来是 **7.09 – 7.21**（解析上界 `√(7.2² + 0.85² + 2·7.2·0.85·|T.y|) ≤ 8.05`）。
- 飞行中段伴轨偏移收拢到 `lateral 2.6 / pullBack 2.2`，实测 **3.38**。
- 入场段 `u === null` ⇒ `railOffset === null`：这一段没有主轨道参考位置。**不要用 0 代替**——0 会被读成「正好贴在金轨上」，与事实相反。
- `getPoseSnapshot()` 同时给两个量：`railOffset`（真实渲染摄像机，含 `CameraRig` 呼吸与指针视差）与 `railOffsetMotion`（控制器的理想位姿）。两者相差约 0.01–0.03，正是 `CameraRig` 的贡献。

测试用「不变量 + 解析上界」两条一起盯：最近点距离必须 `≤ railOffset`（两者定义不同，不能要求相等——实测尾段能差到 4.2，因为伴轨偏移的切向后撤远大于中段收拢），偏心量在切向的投影必须 `≈ 0`、横向分量必须 `≤ hypot(midLateral, arrivalRise)`。

### 3.4 抵达窗口：三个阶段各自冻结（M01-R1.2）

镜头「停下」不等于「抵达完成」。从停稳到祝福出现之间还有一段点亮动画，这段时间被单独建模：

```ts
type StagePhase = 'idle' | 'flying' | 'igniting' | 'settled';

getStagePhase() {
  const arrival = this.arrivalWindow.phase;   // 'idle' | 'igniting' | 'settled'
  if (arrival !== 'idle') return arrival;     // 抵达窗口有话说时以它为准
  return this.motion.isTraveling ? 'flying' : 'idle';
}
```

`ArrivalWindow` 是一个**自带时钟**的小状态机（纯 TS，不依赖 three / DOM）：

| 方法 | 语义 |
| --- | --- |
| `arm(node, holdSeconds)` | 镜头停稳：记下目标、把揭晓时刻定在 `now + hold` |
| `advance(delta, frozen)` | 冻结时**连时钟都不推进**；到点返回目标 id，且只返回一次 |
| `pause()` / `resume()` | 只切换 `paused`，时钟停在原地 |
| `markSettled(node)` | 刷新恢复 / `snapTo`：直接进入「已揭晓」，不再触发事件 |
| `remainingSeconds()` | 揭晓倒计时剩余 |

冻结必须发生在**推进任何时钟之前**，否则「冻住点亮效果、冻住倒计时」只是看起来对：

```ts
const frozen = this.isPaused();                 // motion.isPaused || arrivalWindow.isPaused
const announce = this.arrivalWindow.advance(delta, frozen);
const frame = this.motion.update(delta);         // 内部自己判 paused
this.rig.apply(frame, { delta: frozen ? 0 : delta, elapsed: this.arrivalWindow.now });
this.scene.update(this.arrivalWindow.now, frozen ? 0 : delta, this.camera.position);
```

`StarfieldStage.pauseTravel()` 因此不能只看 `motion.isTraveling`：

```ts
pauseTravel() { this.motion.isTraveling ? this.motion.pause() : this.arrivalWindow.pause(); }
```

旧写法在点亮阶段直接 return，而 HUD 的暂停按钮此时仍然可点——点下去「表面暂停、实际没冻结」，恢复时又因为状态里 `paused=true` 而被拒绝，用户就卡在「显示暂停、镜头其实停住了、祝福永远不来」。

> 状态层配套改了一处：`journey-machine.settleArrival` 不再因为 `paused` 丢弃抵达事件。暂停只冻结**时钟**，不冻结**已经发生的事实**；丢事件会让进度永远差一颗。


---

## 4. 五次被数值测试打回的设计（重要）

这一节是本轮最有价值的部分：**五个看起来都对的写法，都被逐帧数值断言否掉了。**

### 4.1 前视弦向量 → 解析切线（M01-R1）

初版朝向取「当前位置 → 前视点」的弦，前视窗口固定 5.5% 弧长。镜头因缓动慢下来时前视点仍在曲线上匀速滑动，于是朝向角速度与位移脱钩，实测单帧转角 10.5°。

### 4.2 三段串联朝向 → 去掉「切线航点」（M01-R1）

`出发视线 → 前进切线 → 终点视线` 两段权重串联，看起来最「跟路走」，实际是错的：抵达机位都在节点后方，终点视线几乎总是指向航线纵深；而反向行程的切线恰好反向。把切线当中间航点，镜头必须先转 180° 再转回来。实测最差单帧 96°，改成球面插值反而 165°（错的是「中间航点」这个设计，不是插值方式）。

### 4.3 双曲线 → 单曲线（M01-R1.1）

旧结构里 `buildRouteCurve` 和 `buildTravelCurve` 各自独立生成曲线，两者之间没有任何契约，于是"镜头看着在飞，但不在那条金线上"。**这个问题无法靠调参修好**，只能删掉一条：现在渲染与采样共用 `plan.curve`。

### 4.4 视线球面插值 + 世界向上建基 → 四元数插值（M01-R1.1）

把朝向写成 `lookRotation(position, slerpDirection(startDir, finalDir, w))`。真实航线上有 120°–140° 的回头段，插值路径会掠过接近天底的方向（实测俯仰 −79°）。此时「世界向上」在视轴上的投影只剩 0.19，机位基向量绕视轴的自转速度发散，**单帧转角尖峰 29.8°（约 1700°/s）**，肉眼就是镜头猛地一扭。

改成直接插值四元数后，角速度只由两端夹角与权重曲线决定，同一段从 12.93°/帧降到 2.60°/帧。

### 4.5 转角权重用 `eased` → 用 `raw`（M01-R1.1）

即使换成四元数插值，仍剩 8.58°/帧。根因是**两个缓动峰值相乘**：`easeInOutCubic` 的导数峰值是 3.0，`smoothstep` 的峰值是 1.5/0.80 ≈ 1.88，两者都落在中点，于是中段角速度被放大到约 4.5 倍。

权重改用线性时间 `smoothstep(0.05, 0.95, raw)` 后只剩一个峰，转身均匀铺满整段：

| 设计 | 最差单帧转角（@60fps） | 峰值角速度 |
| --- | --- | --- |
| 视线 slerp + 世界向上（权重按 eased） | 12.93° | 约 780°/s |
| 四元数 slerp（权重按 eased） | 8.58° | 约 520°/s |
| 四元数 slerp（权重按 raw） | **2.60°** | **约 160°/s** |

---

## 5. 测试怎么证明「连续」

`src/engine/camera/CameraMotion.test.ts`（33 例）分四层：

**第一层 · 合成航线**（三个刻意不均匀的节点）

| 断言 | 阈值 | 想抓住什么 |
| --- | --- | --- |
| 单帧位移 / 全程 | ≤ 6% | 瞬移（会是 100%） |
| `progress` | 单调不减 | 镜头回头 |
| 60/30/144fps 终态 | 差 < 1e-6 | 帧率依赖 |
| `NaN` / 负 delta / `update(60)` | 位置有界 | 脏数据污染状态 |
| 单帧转角 | < 4.5°（@60fps） | 突然转头 |
| 单段总转角 | < 90° | 大回环 |
| 到可见轨段的距离 | ≤ `COMPANION.maxOffset` | 「不贴轨飞」 |
| 起点 / 终点 | 严格等于停靠位 | 构图漂移 |

**第二层 · 真实航线**（七颗星的坐标快照，按固定种子航线的顺序）

合成节点的航向太"顺"，旧实现照样能过 4.5°/帧。真实航线是三维里绕来绕去的一条折线，有 120°–140° 的回头段——用它跑一遍，4.4 与 4.5 两个缺陷立刻暴露。用例同时断言「最差总转角 > 120°」，否则航线被顺化后这条回归就失去判别力。

反向重飞（`guardian → departure`）也用同一阈值，不放宽。

**第三层 · 暂停语义**（3 例）

冻结、恢复后从原处继续、连续点击暂停/恢复幂等。

**第四层 · R1.2 追加**

| 用例组 | 例数 | 想抓住什么 |
| --- | --- | --- |
| `ArrivalWindow.test.ts` | 9 | 点亮时钟可冻结 / 只揭晓一次 / `markSettled` 不再发事件 / 脏 delta 不推坏时钟 |
| `railOffset` 真实距离 | 5 | 停靠位 7.09、入场段 `null`、飞行中 3.38、抵达帧不写 0、暂停冻结 |
| 偏心量不变量 | 2 | 横向 + 抬升是全部偏心，切向投影 ≈ 0（防止「靠沿轨滑动掩盖偏移错误」） |
| 入场段 | 3 | `railU / railOffset` 皆 `null`、位置贴引导线 `< 1e-6`、不靠偏差补偿 |
| 速度语义 | 3 | 最短 / 最长 / 入口段分别对 `maxMeanSpeed` 与 `instantaneousSpeedLimit()` 断言 |
| 零分配 | 5 | `tangentAt` 与 three `getTangentAt` 逐位一致（1e-12）、`horizontalPerpendicular` 复用 target |

**第五层 · R1.3 追加：入场段可改道**（`OrbitEntryRetarget.test.ts`，11 例）

| 用例组 | 例数 | 想抓住什么 |
| --- | --- | --- |
| 七个目标节点都能构造正确终点 | 3 | 终点严格等于 `stance.position`、`arrivalU` 一致、`arcLength` 等于直线距离 |
| `sample(0)` / `sample(1)` | 2 | 起点是传入的真实位置、终点是目标停靠位 |
| 最后一帧不许瞬移 | 2 | 终点帧位移 `< 1e-9`；改道瞬间位移 `=== 0` |
| 连续改三次目标 | 1 | 每帧位移在上界内、从不回到全景机位、离起点单调变远 |
| 引导线与实际路径一致 | 3 | 渲染顶点逐点 `< 2e-5`、整段脱线 `< 1e-6`、反复改道顶点数恒为 65 |

---

## 6. 真实浏览器实测

### 6.1 M01-R1.1（`docs/evidence/m01-r11/`）

`scripts/m01r11-evidence.mjs` 用 Playwright 驱动生产构建，每帧记录 `StarfieldStage.getPoseSnapshot()`（读的是真正的 `PerspectiveCamera`，含 CameraRig 呼吸与指针视差），再由 `scripts/m01r11-metrics.mjs` 计算指标。

**时间步长必须用 `progress` 反推，不能拿采样间隔**：采样是独立的 rAF 循环，headless 录制时帧间隔会抖到 11–171ms，用它归一化位移会把"渲染卡了一帧"误读成"镜头瞬移"。

| 指标 | 实测 |
| --- | --- |
| 采样 / 时长 | 1000 帧 / 33.5s / 8 段 |
| 引擎步长 p50 / p95 / max | 16.7 / 33.4 / 100 ms |
| 折算 60fps 单帧转角 max | **3.01°**（阈值 4.5°） |
| 峰值角速度 | **180.7°/s** |
| 峰值速度 | 71.0 单位/秒（入场接轨段），其余航段 ≤ 57.8 |
| 到可见轨段距离（接轨窗口之后） | **7.82 ≤ 8.05** |
| 到可见轨段距离（含入场接轨） | 27.13 → 衰减至 7 以内（45% 进度内归零） |
| 暂停段 | 12 段，最大位移 **0** |

入场接轨段的 27.13 不是缺陷而是设计：首页全景机位不在轨道上，`travelTo` 会记录「当前位置 − 计划起点」的差值并在 45% 进度内衰减到 0，所以既不回起点也不瞬移。这一段是全流程唯一的"大位移补偿"，峰值 71 单位/秒。

### 6.2 M01-R1.2（`docs/evidence/m01-r12/`）

脚本换成 `scripts/m01r12-evidence.mjs` / `m01r12-metrics.mjs`。采集时必须带 `VITE_JOURNEY_SEED=20260421`——没有种子时路线顺序会变，第二颗星就不是 `encounter`（脚本会在断言里把真实 id 打出来）。

| 指标 | R1.1 | R1.2 |
| --- | --- | --- |
| 入场段峰值速度 | 71.0（靠偏差补偿硬掰） | **33.52**（沿可见引导线） |
| 入场段到可见轨迹距离 | 27.13 → 0（补偿衰减） | **0**（`≤ 3.6e-15`） |
| 其余航段峰值速度 | ≤ 57.8 | **42.69** |
| 折算 60fps 单帧转角 max | 3.01° | **0.42°** |
| 抵达帧 `railOffset` | 0（硬写） | **7.09 / 7.20** |
| 飞行中 `railOffset` | 0（硬写） | **3.38** |
| 入场段 `railOffset` | 0（伪造） | **`null`** |
| 点亮中暂停 1.5s | 祝福提前出现 / 恢复后被拒 | `remainingDelta = 0`、`progressDelta = 0`、`positionDelta = 0`、揭晓计数 0 |

峰值 42.69 与 `maxMeanSpeed = 42` 只差 1.6%：这个数是用「progress 反推的帧步长」除出来的，本身有半个帧的量化误差，方向上也正好说明「上限约束的是平均速度」——真要撞上瞬时上界，读数应该在 120 附近。

---

## 7. 参数表

| 参数 | 值 | 说明 |
| --- | --- | --- |
| `fov` | 55 | 略窄于 60，纵深更强 |
| `near` / `far` | 0.1 / 2400 | 远景星在 far 之内 |
| `arrivalDistance` | 7.2 | 停留机位沿切线后退的距离 |
| `arrivalRise` | 0.85 | 竖直抬升 |
| `cruiseSpeed` | 11.5 | 决定时长 |
| `maxMeanSpeed` | 42 | **平均**速度上限（原 `maxSpeed`，语义见 3.1） |
| `EASE_IN_OUT_CUBIC_PEAK_RATE` | 3 | `easeInOutCubic` 导数峰值 |
| `instantaneousSpeedLimit()` | 126 | = `maxMeanSpeed × 3`，测试用的瞬时上界 |
| `minDuration` / `maxDuration` | 1.5 / 3.4 | 太短会晕，太长会腻 |
| `arcLengthDivisions` | 320 | 弧长查找表密度（`getLengths(640)` 换算） |
| `COMPANION.edge` | 0.18 | 端点偏移的收拢区 |
| `COMPANION.maxOffset` | 8.05 | = `arrivalDistance + arrivalRise`，解析上确界 |
| `JOIN_WINDOW` | 0.45 | 接轨偏差衰减窗口 |
| `ENTRY_SAMPLES` | 64 | 入场引导线的绘制采样点数 |
| 点亮保持 | `IGNITION_SECONDS × 0.55` ≈ 0.52s | 从「镜头停稳」到「祝福揭晓」 |
| 朝向权重窗口 | `smoothstep(0.05, 0.95, raw)` | 端点多留白，中段不叠峰 |
| 单帧转角上限 | 4.5°（@60fps） | 测试阈值，当前实测 0.42° |

调整任何一项都应重跑 `CameraMotion.test.ts` / `OrbitPlan.test.ts` / `OrbitSampler.test.ts` / `ArrivalWindow.test.ts`，并重拍 `docs/evidence/m01-r12/` 下的构图截图。

---

## 8. 唯一的瞬移入口

`StarfieldStage.snapTo(nodeId)` 是全局唯一允许「不飞行直接落位」的入口，只在这两种情况调用：

1. 舞台首次创建，按存档恢复「已抵达某颗星」；
2. `reducedMotion` 打开时的即时模式（`CameraMotion({ instant: true })`）。

页面上的任何交互都必须走 `travelTo`。这条纪律由 `JourneyStage` 的状态接线保证：`phase === 'arrived'` 才 `snapTo`，`phase === 'traveling'` 一律 `travelTo`。

暂停 / 恢复不在这张名单里——它们不改变位姿，只冻结时钟。

---

## 9. M01-CAMERA-01：朝向来自「路的前方」，不是两端插值

### 9.1 被换掉的是什么

M01 到 M01-FINAL-CLOSURE 为止，一段飞行的朝向是**整段起终点四元数球面插值**：

```ts
this.quaternion.slerpQuaternions(this.startQuaternion, this.endQuaternion, smoothstep(0.05, 0.95, raw));
```

它满足 4.4 / 4.5 那两次打回留下的全部约束（角速度只由两端夹角决定、没有世界向上、
没有双缓动叠峰），但它对**路径中段的曲率一无所知**。真实路线上相邻节点方向差
43°–151°，一段飞行只转「起点朝向 → 终点朝向」这一个角，于是观感是
「一直保持一个视角，偶尔到站才转一下」——这正是 M01-CAMERA-01 要消除的现象。

量化对照（固定种子 20260421，同一份采集脚本，`docs/evidence/m01-camera-01/data/comparison.txt`）：

| 指标 | 旧（起终点插值） | 新（动态前视） |
| --- | --- | --- |
| 正向航段巡航前视峰 | 12°–65° | 0.7°–18.4° |
| 镜头偏航 / 路径偏航（跟随比） | 0.11–1.67 | 0.53–1.11 |
| 角速度峰 | 156 / 180 °/s（**越过 95 上限**） | 95.1 °/s（恒不越界） |
| 抵达构图误差 | 0.4–0.6° | 0.4–0.6°（没动） |

旧版跟随比大于 1 的那几段（1.59 / 1.67）就是**过度转向**：转得比路还多。
断点出现在 3.4 秒的固定时长上——它必须在那点时间里转完两端夹角，只好冲过头。

### 9.2 新的四层结构

```
位置（不变）      OrbitSampler：轨道点 + 伴轨偏移
   ↓
① 前视目标        CameraLookAhead.resolveLookAhead()
                  看「路前方 distance 处的点」，反向取 -切向，弦角超 22° 就收回
   ↓
② 路径标架        CameraOrientation.solve()
                  最小弧搬运上方向（不查世界向上）→ 显式上方向建基
   ↓
③ 两段融合        出发：当前真实视角 → 标架（introEnd）
                  抵达：标架 → 目标构图（outroStart）
   ↓
④ 阻尼 + 限速     dampingWeight(λ, dt) 指数收敛 + stepTowards 单帧步长上限
```

四层各自的取舍与数值证明在 `docs/engine/CAMERA-ORIENTATION.md`，本文只记三件
与 `CameraMotion` 直接相关的事：

**（a）时长会被「转身需要多少度」改写。** 干净的几何时长（弧长 / 巡航速度，
夹在 1.5–3.4 秒）只是下界。出发融合、巡航累计、抵达融合三处的转角各按
95°/s 折算成秒，加起来超过几何时长就延长，上限是 2.5 倍或 8 秒。
结果记在 `DurationAdjustment` 里（`base` / `actual` / 三段转角 / `capped`），
**`capped: true` 是「这一段拐不过来」的如实记录，不是异常**。

**（b）融合窗口由时长算出，不是写死百分比。** `blendWindows = { introEnd, outroStart }`
随段长变化（实测 0.03–0.36 与 0.46–0.86）。验收要用它切「巡航段」——
写死 0.18–0.82 会把反向航段的 180° 转身算进方向跟随里，于是「跟不住」其实是
「正在回头」。

**（c）末帧对齐是量出来的，不是转出来的。** 抵达时把姿态对齐到精确解，
对齐的幅度记进 `arrivalSnapAngle`；判据是它必须小于一帧的限速步长
（60fps 下 1.58°）。实测各段 ≤ 0.18°。

### 9.3 折角处的饱和滞后（M01-CAMERA-02 已给出解法，默认未启用）

固定种子路线在 `eternity` / `fortune` / `courage` 有 151.5° / 146.4° / 104.8° 三个折角。
**沿实际曲线量**，这三处的最小曲率半径是 0.34 / 0.40 / 1.58 —— 也就是
「151° 要在一米内转完」。一段 8 秒的反向飞行要连续拐过它们，需求角速度
5558°/s，而上限是 95°/s。于是镜头贴着上限滞后，最长 1.07 秒偏离航线 40° 以上。

M01-CAMERA-01 当时记的结论是「不能靠调参消除，把时长上限放到 50 秒仍有 52° 滞后」。
那句话对**等速缓动**成立，但它诊断错了层面：问题不是时长不够，是**时间不在急弯上**。
`easeInOutCubic` 把慢速区放在两端、快速区放在中间，而折角恰好在中段。

M01-CAMERA-02 的「曲率自适应速度」（§10）把时间按**需求角速度**重新分配，
同一条路、同一个 8 秒上限：

| | 巡航峰 | 均值 | 超 40° 持续 | 末帧对齐 |
| --- | --- | --- | --- | --- |
| 等速缓动 | 131.7° | 50.1° | 1.07 s | 0.01° |
| 曲率自适应（增益 4.5） | 25.4° | 13.8° | 0 s | 0.01° |

浏览器里（08 guardian → wish）是 123.4° → 22.9°。判据、原始数据与三种方案的
完整对照见 `docs/reports/M01-CAMERA-02.md`。

**tuning 默认仍是关的**（`CAMERA_TUNING.speedShaping = 0`），但 G7 组装时注入增益 4.5 启用（见文首现行默认）；切回 G2/G4/G5 或入场段恢复 tuning 值。历史未默认启用的原因在报告 §7：打开后直道不加速 ⇒
整段变长，七个正向航段里有两条会越过既有的峰速判据（50 u/s），
而 1.5 秒的短段被时长上限挡着装不下。这是观感取舍，需要单独决策。

### 9.4 新增 / 变更的参数

| 参数 | 值 | 说明 |
| --- | --- | --- |
| `lookAhead.base` | 6.5 | 基础前视距离（≈ 一个停靠后撤距离） |
| `lookAhead.speedGain` | 0.32 | 速度 × 该系数加到前视距离上（秒） |
| `lookAhead.min` / `max` | 3.5 / 16 | 前视距离硬边界 |
| `lookAhead.maxChord` | 0.384 rad ≈ 22° | 视线与瞬时切向允许的最大提前量 |
| `orientation.maxTurnRate` | 1.66 rad/s ≈ 95°/s | 硬性角速度上限 |
| `orientation.damping` | 7 /s | 指数收敛速度（帧率无关写法） |
| `orientation.introMin` / `introMax` | 0.28 / 3.4 s | 出发融合窗口 |
| `orientation.outroMin` / `outroMax` | 0.32 / 2.6 s | 抵达融合窗口 |
| `orientation.minCruise` | 0.55 s | 两段融合之间至少保留的巡航时间 |
| `speedShaping` | 0（关）/ 4.5（推荐值） | 曲率自适应速度增益（M01-CAMERA-02） |
| `TURN_DURATION_FACTOR` | 2.5 | 因转身延长的时长上限（倍数） |
| `MAX_TURN_DURATION` | 8 s | 因转身延长的绝对上限（与上一条取更紧的） |
| `BLEND_PEAK_RATE` / `BLEND_TURN_MARGIN` | 1.5 / 1.15 | smoothstep 导数峰值 + 余量，把均值口径换成瞬时口径 |
| `MIN_CHORD_ARC` | 0.6 | 弦角限幅二分时的最短弧长（折角处已失效，见 §10.4） |

调整这些之后必须重跑 `CameraRotation` / `CameraLookAhead` / `CameraOrientation` /
`CameraContinuity` / `CameraRouteAcceptance` 五套，并重拍
`docs/evidence/m01-camera-01/videos/` 下的技术版录像。

---

## 10. M01-CAMERA-02：时间也要看路况

### 10.1 为什么「放长时长」不管用

§9.3 已经证明：不论把航段放多长，等速缓动下急弯处的滞后都在 50° 以上。
原因是 `easeInOutCubic` 的形状——慢在两端、快在中段，而折角就在中段。
把整段拉长只是把所有地方等比例拉长，急弯仍然摊不到它需要的那一份时间。

所以第二个自由度不是「多久」，而是「时间花在哪」。

### 10.2 时间密度是物理量

沿轨道以速度 `v` 走，曲率 `κ` 处视线方向的角速度需求是 `v·κ`；
要不超过上限，该处速度必须降到 `ω_max / κ`。于是

```
需求(s) = 前视方向的转角率 × 巡航速度 / ω_max        (无量纲，>1 表示跟不上)
w(s)   = 1 + gain · max(0, 需求(s) − 1)
t(s)   = ∫ w ds / ∫ w ds                             (归一化的累积时间)
s(raw) = t⁻¹(easeInOutCubic(raw))
```

两条容易踩空的细节：

- **需求要用前视方向的转角率，不是 `κ·v`。** 镜头跟的是前视点，不是切线；
  前视距离被弦角限幅之后，方向的转角率比曲率还陡。换回 `κ·v` 之后
  09 的均值从 11.3° 涨到 15.8°。
- **峰速要按实际位置算，不能按轨道弧长求导。** 镜头位置 = 轨道点 + 伴轨偏移，
  折角处偏移会绕着轨道点扫过去（§10.4），那段路才是峰速来源。
  只对弧长求导会低估计一个数量级。

### 10.3 时长与峰速：两条不能同时妥协的约束

「总时长固定 + 弯上降速」等价于「直道加速」。实测 encounter→eternity 的
峰速从 51 涨到 65 u/s，撞穿既有判据（50）。所以方案 A 的时长下限是
`base × ∫w ds`，再量一次峰速迭代放慢——**不加速任何一处**是硬约束。

装不下（`floor > min(2.5·base, 8)`）时**放弃本段降速**并记
`shapingSkipped`：1.5 秒的短段被拉到 9 秒是慢动作，宁可滞后。

### 10.4 一个还没修的量测发现：折角处镜头横移 3.4 个单位

伴轨横向偏移（`companion.midLateral = 2.6`）沿 `horizontalPerpendicular(travel)`
放置。在半径 0.4 的折角上，`travel` 在 0.63 个世界单位内转过 90°，
横向偏移跟着转——**镜头自己走的路比轨道长得多**（半径 ≈ 2.6 + 0.4 的外摆圆弧）。
实测：瞬时速度 207 u/s，相邻两帧位移 3.4 个单位，就在 `fortune` 折角处。

它同时贡献了相当一部分「透视误差」：镜头突然横移，看向任何目标的视线方向都会跳。
方案 A 把它压到 55.9 u/s（因为慢下来了），但没有根治。

可行的修法是「曲率越高、横移越小」，但那会改变折角处的构图——
属于视觉决策，本轮没有擅自改。数字在
`docs/evidence/m01-camera-02/data/variant-comparison.json` 的 `maxSpeed` 字段。

### 10.5 一个失效的限幅：`MIN_CHORD_ARC`

`limitChord` 用二分把前视点往回拉，直到「视线与瞬时切向的夹角 ≤ `maxChord`（22°）」。
二分的下界写死为 `MIN_CHORD_ARC = 0.6`，而在半径 0.34 的折角上，
0.6 的弦对应 101° 的弦角——限幅在这里**根本达不到目标**，只是停在下界。

把它调大（1.0–3.0）能让指标好看很多（08 的峰 25.4° → 23.4°），
但那是「看着墙上」而不是「看着路」：前视点被推到折角另一侧，
方向接近反向。没有采纳，也没有改数值。这一条留作已知边界。
