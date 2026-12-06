# CAMERA-MOTION · 星轨摄像机运动

本文记录 M01 的镜头系统：它由哪些部件组成、凭什么保证「连续」、暂停为什么是冻结而不是减速，以及五次被数值测试打回的设计。

**M01-R1.1 起结构有实质变化**：可见星轨与摄像机参考系合并成同一条曲线。旧版 `CameraPath.ts`（`buildRouteCurve` 画轨、`buildTravelCurve` 另造飞行曲线）已整体删除——那是「镜头不沿可见星轨飞」的根因。

代码位置：

| 文件 | 职责 |
| --- | --- |
| `src/engine/orbit/OrbitPlan.ts` | **唯一**轨道曲线 + 每颗星的停靠位 + 逐段轨段几何 |
| `src/engine/orbit/OrbitSampler.ts` | 轨道取位：`轨道点 + 伴轨偏移`（偏移量可测、有上界） |
| `src/engine/orbit/OrbitRenderer.ts` | 把同一条曲线画成可见星轨，并高亮当前激活轨段 |
| `src/engine/camera/CameraConfig.ts` | 全部可调参数（`CAMERA_TUNING`、`COMPANION` 的输入） |
| `src/engine/camera/CameraMotion.ts` | 时间驱动的位姿控制器（唯一会改变镜头位置的地方） |
| `src/engine/camera/CameraRig.ts` | 把位姿写进 `PerspectiveCamera`，并叠加呼吸 / 视差 |
| `src/app/stage/JourneyStage.tsx` | 装配点：旅程状态 → `travelTo / pauseTravel / resumeTravel / snapTo` |

---

## 1. 为什么单独拆一个控制器

三条硬约束决定了它不能写在组件里：

1. **必须能脱离 WebGL 测试**。「镜头没有瞬移」是可以用数字证明的，前提是运动逻辑是纯数学。
2. **必须时间驱动**。用帧数累加会让 120Hz 屏和 30Hz 手机走出两种速度。
3. **必须与页面解耦**。首页 `/` 和旅程 `/journey` 共用同一个舞台实例，镜头才不会被路由切换重置。

因此 `CameraMotion` 只认识 `Vector3 / Quaternion / 轨段`，不知道 React、不知道路由、不知道节点文案。

---

## 2. 统一轨道（M01-R1.1 的核心改动）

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
- 时长 `clamp(length / cruiseSpeed, 1.5, 3.4)` 后再用 `length / maxSpeed` 兜底，避免长段超速。
- `progress` 上报 `raw`（线性时间），不是 `eased`。

### 3.1 暂停是冻结，不是减速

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

`src/engine/camera/CameraMotion.test.ts`（19 例）分三层：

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

---

## 6. 真实浏览器实测（`docs/evidence/m01-r11/`）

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

---

## 7. 参数表

| 参数 | 值 | 说明 |
| --- | --- | --- |
| `fov` | 55 | 略窄于 60，纵深更强 |
| `near` / `far` | 0.1 / 2400 | 远景星在 far 之内 |
| `arrivalDistance` | 7.2 | 停留机位沿切线后退的距离 |
| `arrivalRise` | 0.85 | 竖直抬升 |
| `cruiseSpeed` | 11.5 | 决定时长 |
| `maxSpeed` | 42 | 长段兜底，防止超速 |
| `minDuration` / `maxDuration` | 1.5 / 3.4 | 太短会晕，太长会腻 |
| `arcLengthDivisions` | 320 | 弧长查找表密度（`getLengths(640)` 换算） |
| `COMPANION.edge` | 0.18 | 端点偏移的收拢区 |
| `COMPANION.maxOffset` | 8.05 | = `arrivalDistance + arrivalRise`，解析上确界 |
| `JOIN_WINDOW` | 0.45 | 接轨偏差衰减窗口 |
| 朝向权重窗口 | `smoothstep(0.05, 0.95, raw)` | 端点多留白，中段不叠峰 |
| 单帧转角上限 | 4.5°（@60fps） | 测试阈值，当前实测 3.01° |

调整任何一项都应重跑 `CameraMotion.test.ts` / `OrbitPlan.test.ts` / `OrbitSampler.test.ts`，并重拍 `docs/evidence/m01-r11/` 下的构图截图。

---

## 8. 唯一的瞬移入口

`StarfieldStage.snapTo(nodeId)` 是全局唯一允许「不飞行直接落位」的入口，只在这两种情况调用：

1. 舞台首次创建，按存档恢复「已抵达某颗星」；
2. `reducedMotion` 打开时的即时模式（`CameraMotion({ instant: true })`）。

页面上的任何交互都必须走 `travelTo`。这条纪律由 `JourneyStage` 的状态接线保证：`phase === 'arrived'` 才 `snapTo`，`phase === 'traveling'` 一律 `travelTo`。

暂停 / 恢复不在这张名单里——它们不改变位姿，只冻结时钟。
