# PERFORMANCE · 星域渲染的性能预算与实测

## 1. 结论先行（M01-R1.3 实测）

| 指标 | 实测 | 目标 | 结论 |
| --- | --- | --- | --- |
| 桌面 1440×900 首页帧率 | **60–61 fps** | ≥ 50 fps | 达标 |
| 手机模拟 390×844 帧率 | **60 fps** | ≥ 30 fps | 达标 |
| 手机渲染分辨率 | 585×1266（css 390×844，DPR 封顶 1.5） | DPR ≤ 1.5 | 达标 |
| 初始 JS（路由首页可执行） | **361.38 kB / gzip 115.85 kB** | 不含 three.js | 达标 |
| 场景包（懒加载） | **585.25 kB / gzip 147.78 kB** | 路由级拆包 | 达标 |
| 初始 CSS | 37.27 kB / gzip 7.69 kB | —— | —— |
| 首页纵向溢出 | `scrollHeight === innerHeight` | 无滚动 | 达标 |
| 320×700 横向溢出 | `scrollWidth === innerWidth` | 无溢出 | 达标 |
| 控制台错误 | 0 | 0 | 达标 |
| 反复进出旅程 10 次后的 canvas 数 | **1** | 不累积 | 达标 |
| 反复进出旅程 10 次后的 rAF 增量 | **≤ 基线 + 30** | 不重复创建循环 | 达标 |
| 飞行 / 抵达每帧新建 `Vector3` | **0**（§3.3.1） | 0 | 达标 |
| 朝向求解每帧新建对象（M01-CAMERA-01 四层） | **0**（§3.3.3） | 0 | 达标 |
| 抵达窗口每帧分配 | **0**（§3.3.2） | 0 | 达标 |

环境：本地 `vite preview`（生产构建），Chrome（Playwright `channel: 'chrome'`），Windows。
帧率用页面内 `requestAnimationFrame` 连续采样 2 秒统计，不是估算。

> M01-R1.1 新增的两条（canvas 数 / rAF 增量）由 `tests/e2e/journey-controls.spec.ts` 的
> 「反复进出不累积画布」「不重复创建动画循环」守住，属于**生命周期**指标而非性能预算。
>
> M01-R1.2 把「每帧分配」从口头纪律变成可对照的断言（§3.3.1 / §3.3.2），包体数字按本轮构建更新。

---

## 1.1 暂停不增加任何每帧开销

暂停不是一个「新状态」在渲染循环里被特殊处理，而是让 `CameraMotion.update()` 在冻结分支里提前返回：

```ts
if (this.paused) { this.speed = 0; return this.emit(false); }
```

- rAF 循环照常跑（画面仍要重绘星点闪烁），但**不做位置采样、不做四元数插值、不查弧长表**。
- 不重建曲线、不重新分配对象：`OrbitSampler` 与 `CameraMotion` 都复用内部向量，暂停前后每帧分配量相同（`OrbitSampler.test.ts` 有一条用例锁住「同一实例反复采样返回同一个结果对象」）。
- 因此暂停时的帧率与飞行时一致，不存在「暂停反而更卡」的情况。

R1.2 起暂停还覆盖**抵达窗口**（镜头已停稳、星体正在点亮的那 0.52 秒）：`ArrivalWindow.advance(delta, frozen)` 在冻结时直接返回，时钟都不推进，因此点亮缓动、揭晓倒计时、`CameraRig` 呼吸与星点闪烁全部停在同一帧——同样不新增分支对象，只多一次布尔判断。

> 反过来也有一条纪律：**不许用销毁场景实现暂停**。那会让 `Canvas`、WebGL 上下文、纹理、rAF 全部重建，
> 恢复时镜头必然回到初始位姿——这正是 M01-R1.1 要修掉的行为。

---

## 2. 包体：three.js 为什么只在场景包里

`src/app/layouts/RootLayout.tsx` 用 `lazy()` 加载 `@/app/stage/JourneyStage`：

```tsx
const JourneyStage = lazy(() => import('@/app/stage/JourneyStage'));
```

构建产物因此分成两块：

| 产物 | 大小 | gzip | 何时下载 |
| --- | --- | --- | --- |
| `index-*.js` | 360.94 kB | 115.67 kB | 首屏（React、Router、页面骨架） |
| `JourneyStage-*.js` | 583.10 kB | 147.22 kB | 只有进入 `/` 或 `/journey` |

`/login`、`/register`、`/entry`、`/explore`、`/gift/:code` 的初始包里**不含 three.js**。

场景包 575 kB 中绝大部分是 three.js 本体。它是单个懒加载块，再拆细只会增加请求数、不减少首屏字节，因此 `vite.config.ts` 把 `chunkSizeWarningLimit` 设为 620 kB：

> 这不是「关掉告警」，而是把阈值放在这个块的真实大小之上，让后续真正的新增膨胀还能被看见。

---

## 3. 渲染预算

### 3.1 画质档位

`QUALITY_BUDGETS`（`src/engine/starfield/StarfieldConfig.ts`）按「一次绘制多少点」给预算，不按机型猜：

| 项 | high | medium | low |
| --- | --- | --- | --- |
| 远景星 | 6400 | 3800 | 2200 |
| 中景星 | 1600 | 900 | 520 |
| 亮点星 | 44 | 30 | 18 |
| 近景微粒 | 900 | 480 | 0 |
| 星云 | 6 | 4 | 3 |
| DPR 上限 | 2 | 1.5 | 1 |
| 闪烁 | 开 | 开 | 关 |
| 微粒漂移 | 开 | 开 | 关 |
| 星云模糊 | 开 | 关 | 关 |

低配档**保留远景星空**（它是氛围主体）与星云，只砍粒子、闪烁与模糊。

### 3.2 初始档位与运行时调节

- 初始：`detectQuality({ devicePixelRatio, hardwareConcurrency, coarsePointer, reducedMotion, minViewportSide })`。
  粗指针或短边 < 768 一律给 `medium`，不冒险给 `high`。
- 运行时：`QualityGovernor` 每 1.5s 汇总一次实测帧时间，**连续 2 个窗口超预算才降级、连续 3 个窗口富余才升级**，避免在阈值附近来回跳导致画面亮度变化。

### 3.3 分帧开销纪律

- 所有星点用 **`BufferGeometry` + `Points`** 批量绘制，微粒同源；节点光晕 / 核心 / 访问环用 `Sprite`（每节点 3 个，共 21 个）；星轨是一条 `Line`。
  没有任何「用 DOM 元素模拟粒子」的写法。
- 每帧不创建几何体、不创建材质、不新建 `Vector3`（控制器内用预分配的 scratch 向量）。
- 贴图全部由 canvas 程序化生成一次并缓存（`TextureFactory`），不加载位图。
- 卸载走 `StarfieldStage.dispose()`：停 rAF、摘监听、`scene.traverse` 释放 geometry / material / texture、`renderer.dispose()`，并主动移除 canvas。

### 3.3.1 零分配（M01-R1.2 收紧）

「不新建 `Vector3`」原先有一处漏网：`horizontalPerpendicular(direction)` 即使调用方传了 `target`，内部仍会 `new Vector3()`，每帧一次。现在两条热路径都是严格零分配：

```ts
// 横向法向：直接写进调用方的 target，退化时才 set(1,0,0)
export function horizontalPerpendicular(direction, target = new Vector3()) {
  target.crossVectors(WORLD_UP, direction);
  const lengthSq = target.lengthSq();
  if (lengthSq < 1e-8) return target.set(1, 0, 0);
  return target.divideScalar(Math.sqrt(lengthSq));
}

// 切向：中间量 tangentA / tangentB 是常驻 scratch
tangentAt(u, out = new Vector3()) { … }
```

改完必须证明「数学结果没变」，所以 `OrbitSampler.test.ts` 加了一条对账用例：对 `u ∈ {0, 0.013, 0.25, 0.5, 0.6667, 0.9, 0.999, 1}` 把零分配实现与 `curve.getTangentAt(u)` 逐位比较，差 `< 1e-12`；另有两条锁住「返回的就是传进去的 target」「越界夹紧后不残留上一次的值」。

> `@types/three` 把 `getUtoTmapping` 的第二个参数标成必填（实现里是 `if (distance) … else u * total`，传 falsy 会走 u 分支），所以调用处传 `Number.NaN` 并写了注释——否则要么类型报错，要么被迫绕回会分配中间数组的 `getTangentAt`。

### 3.3.2 抵达窗口的每帧开销

`ArrivalWindow` 只做整数/浮点累加与一次比较，没有对象分配、没有 `Vector3` 操作：

```ts
advance(delta, frozen) {
  if (frozen) return null;                       // 冻结时连时钟都不加
  this.clock += finiteNonNegative(delta);
  if (this.node === null || this.announced || this.clock < this.deadline) return null;
  this.announced = true;
  return this.node;
}
```

冻结时 `StarfieldStage.handleFrame` 传给 `CameraRig.apply` 与 `scene.update` 的 delta 都是 0，所以点亮缓动、呼吸、星点闪烁、微粒漂移一起停住——**不需要为「暂停」新增任何分支或状态对象**。

---

## 3.3.3 朝向求解的每帧开销（M01-CAMERA-01）

朝向从「一次 `slerpQuaternions`」变成四层结构之后，每帧多做了这些事：

| 步骤 | 每帧成本 | 分配 |
| --- | --- | --- |
| 前视距离（一次乘法 + 两次 clamp） | 常数 | 0 |
| 弦角限幅 | 直线航段一次夹角比较即返回；超限时二分 **6 次** `railPointAt` | 0（scratch 复用） |
| 平行传输 + 显式上方向建基 | 1 次最小弧 + 1 次正交化 + 1 次 `setFromRotationMatrix` | 0（矩阵/四元数常驻） |
| 阻尼 | 1 次 `slerp` | 0 |
| 融合 | 至多 2 次 `slerp` | 0 |
| 硬限速 | 1 次 `angleTo` + 至多 1 次 `slerp` | 0 |

所有工作向量与四元数都是模块级或实例级 scratch，`solve()` 的输出默认写进调用方传进来的
`this.quaternion`。**唯一会分配的分支**是超限时进入二分循环，而那里面也只调
`OrbitSampler.railPointAt(u, out)`（零分配实现，见 §3.3.1）。

**没有为这一层单独测耗时**，如实记在这里：它每帧只做几次四元数运算与至多 6 次曲线取点，
量级远低于一次 draw call；把它单独计时得到的抖动比信号本身大，写进门禁只会制造噪声。
能证明的是**分配为 0**——这一点由代码结构保证（scratch 复用 + `out` 参数），
不需要靠计时去发现回归。

> 真正值得记的是**帧时间会被渲染与录制压到 20fps**，而 `CameraMotion.update()` 第一行把
> `delta` 夹在 `[0, 0.1]`（防的是一次卡顿把镜头甩出去）。帧时长超过 100ms 时，动画在墙钟上
> 被同比拉长：引擎时间 8.5 秒的一段飞行，在 6 实例并行的 Playwright 里能跑成 30 秒以上。
> 因此所有「等它飞完」的预算都必须按**引擎时间**折算，不能拍一个墙钟秒数——
> 详见 `docs/evidence/m01-camera-01/e2e-load-vs-race.txt`。

---

## 4. 降级路径

| 场景 | 行为 |
| --- | --- |
| WebGL 不支持 | `StarfieldStage.create()` 返回 `null`，舞台渲染降级提示；**旅程仍可完成**（`app/stage/JourneyStage.tsx` 的兜底节拍推进进度）。节拍由 `FallbackArrivalClock` 承载，**起点是「暂停按钮真实挂载且可交互」**（`useJourneyUiReady()`），不是「状态进入 traveling」——后者会把首页 460ms 淡出算进用户预算（M01-R1.3） |
| 上下文丢失 | `webglcontextlost` → `preventDefault()` + 停循环 + 状态置 `context-lost`，界面给「重新尝试」按钮（`attempt` 自增重建舞台） |
| 音乐播放失败 / 无素材 | 状态进入 `failed` / `unconfigured`，视觉与交互完全不受影响；无素材时音乐按钮整块不渲染 |
| 手机低性能 | 初始 `medium`，运行时按实测帧时间继续降到 `low` |
| `prefers-reduced-motion` | 摄像机切 `instant`（瞬时落位、无穿梭），呼吸与视差关闭，CSS 动画压到 1ms |
| 页面隐藏 | `visibilitychange` 取消 rAF 并暂停音频；恢复时重置 `lastTime`，不补一大段 delta |
| 路由切换 | 舞台挂在 `RootLayout` 上，`/` ↔ `/journey` 复用同一场景实例，镜头不重置 |

---

## 5. DPR 策略

`resolvePixelRatio(devicePixelRatio, quality, budget)`：

```text
min(max(devicePixelRatio, 1), budget.maxPixelRatio, quality === 'low' ? 1 : 2)
```

- 桌面封顶 2 倍，移动封顶 1.5 倍，低画质 1 倍。
- 实测手机模拟（DPR 3）渲染为 585×1266，即 390×1.5 — 封顶生效。
- 不用全屏后处理（无 Bloom / SSAO）。所有光晕由 `AdditiveBlending` 的 Sprite 与 shader 片元衰减完成。

---

## 6. 复现方式

```bash
npm run build
npm run preview -- --host 127.0.0.1 --port 4173

# 帧率 / 截图（脚本在仓库外，思路见下）
# 1) page.evaluate 里用 requestAnimationFrame 连续采样 2s 计帧
# 2) 同页读取 canvas.width/height 校验 DPR 封顶
# 3) 390×844 / 320×700 读 scrollWidth/scrollHeight 校验溢出
```

**运动与旅程证据（可再生）**：

```bash
# 1) 生产构建，打开舞台暴露开关（仅取证用，默认不设）
VITE_JOURNEY_SEED=20260421 VITE_EXPOSE_STAGE=1 npm run build
npx vite preview --host 127.0.0.1 --port 4173 --strictPort

# 2) 采集 9 张截图 + 两段浏览器录制（主流程 / 点亮暂停）+ 逐帧位姿
node scripts/m01r12-evidence.mjs

# 3) 由逐帧位姿算出连续性、贴轨距离、入场段与点亮冻结指标
node scripts/m01r12-metrics.mjs
```

> **种子不能漏**：`VITE_JOURNEY_SEED` 决定路线顺序，漏了它第二颗星就不是 `encounter`，
> 证据脚本会在断言里直接报出真实 id；`VITE_EXPOSE_STAGE` 只影响调试入口是否挂到 `window`。

**镜头朝向证据（M01-CAMERA-01 / 阶段 E，可再生）**：

```bash
# 1) 两份构建：当前树与「退回旧朝向」的对照组（后者用 legacy-camera.patch 打上再构建）
VITE_JOURNEY_SEED=20260421 VITE_EXPOSE_STAGE=1 npm run build   # → 当前实现
VITE_JOURNEY_SEED=20260421 npm run build                       # → 体验版（不含 Camera Lab）

# 2) 每个镜头一段录像：--mode technical 带 Camera Lab 与调试叠加，--mode experience 是纯体验版
node scripts/m01camera-footage.mjs --dist artifacts/footage/dist-new --port 4181 \
  --out docs/evidence/m01-camera-01/videos/new/experience --mode experience

# 3) 逐帧快照 → 每镜头可比较指标（时长 / 前视峰 / 航向峰 / 角速度峰 / 末帧对齐）
node scripts/m01camera-acceptance.mjs --results test-results/playwright-results.json \
  --label new --out docs/evidence/m01-camera-01/data/new-real-route.json
```

> 采集必须 `video: 'off'`——Playwright 开着录像会把页面压到约 20fps，
> 采到的角速度与速度全是被录制拖慢之后的数。录像另开一轮，只用来给人看。

> **端口要核**：同时挂着好几个 `vite preview` 时，很容易量到上一次的构建。
> 判断方法是抓一次 `index-*.js` 的 hash 与 `dist` 对账，而不是信任端口号。这一轮就因此量错过一次
> ——旧实现读出了新实现的数（08 段 124.3° vs 123.71°，几乎相同，正是可疑的地方），
> 换成正确端口后才是 156/180°/s 的越界值。过程与结论写在
> `docs/reports/M01-CAMERA-01.md`。

验收截图与实测数字的记录文件：`docs/evidence/m01/`（M01-R1）、`docs/evidence/m01-r11/`（M01-R1.1）与
`docs/evidence/m01-r12/`（M01-R1.2，含 `evidence.json` 原始采样、`metrics.json` 汇总、两段 webm）。

**降级时钟记账（M01-FINAL-CLOSURE / E01）**：

```bash
VITE_JOURNEY_SEED=20260421 VITE_EXPOSE_STAGE=1 npm run build
npx vite preview --host 127.0.0.1 --port 4174 --strictPort
node scripts/m01fc-fallback-clock.mjs   # → docs/evidence/m01-final-closure/fallback-clock.json
```

本机 Chrome 1440×900，两个场景（预算 1200ms）：

| 场景 | 暂停前消耗 | 恢复后消耗 | 暂停期间墙钟 | 定时器延迟 | 渲染延迟 |
| --- | --- | --- | --- | --- | --- |
| 慢加载（就绪延迟 1400ms） | `null`（时钟未启动） | 1200.0 | 2963.9 | 3.1 | 8.7 |
| 正常第二跳 | 386.9 | 813.1 | 1538.6 | 8.3 | 2.7 |

两段消耗之和恰好 1200.0。第二跳从恢复点击到揭晓渲染的墙钟是 `825ms`，而当时只剩 `813.1ms` 预算——旧口径把这 `11.9ms` 差当成「预算误差」；按新口径它是 `定时器延迟 8.3 + 渲染延迟 2.7 + 点击到提交的 0.9`，预算一毫秒都没少。记账本身只在六个状态切换点各推一次数组元素，对帧时间无可测量影响。

---

## 7. 已知限制

- 帧率数据来自单一机器的 Chrome（含软件渲染可能性），不代表低端真机的下限；真实设备需要真机采样才能给结论。
- 星云使用 `PlaneGeometry` + 程序化贴图，数量上限 6；没有做视角相关的 impostor，极端近景会看到平面。
- 场景包 583 kB 未做进一步拆分；若要压首屏之后的传输量，可以把 three.js 单独抽成 vendor 块以便长期缓存，但首屏字节不会因此减少。
- 证据采集时的逐帧采样与渲染是两条独立 rAF 循环，录制环境下步长会抖到 11–171ms；因此指标口径用 `progress` 反推引擎步长，不拿采样间隔归一化（见 `docs/engine/CAMERA-MOTION.md` §6）。
- ~~预热阶段（首帧到镜头开始平稳）的帧率仍受路由懒加载影响……降级模式的兜底抵达节拍（1200ms）因此只保证「不卡死」，不保证「用户一定来得及按暂停」~~ → **已由 M01-R1.3 关闭**：兜底节拍的起点绑到「暂停按钮真实挂载且可交互」，实测首跳恢复后仍走满 `1220ms`（预算 1200ms），因此 e2e 不再需要把降级暂停用例推到第二跳。路由懒加载对**首帧到达时间**的影响仍在（`/journey` 首次进入要下 585 kB 场景包），只是它不再吃掉用户的交互预算。
