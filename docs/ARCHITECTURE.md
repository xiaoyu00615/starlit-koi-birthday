# ARCHITECTURE · 工程架构

## 1. 总览

MEMORIA 采用「按职责分层 + 按领域切分」的结构。核心约束只有一条：

> **依赖只能向下，页面之间互不引用。**

```text
                    ┌──────────────────────────────┐
                    │  app/   装配层                │
                    │  路由表 / Provider / 布局      │
                    └───────────────┬──────────────┘
                                    │ 组合
        ┌───────────────────────────┼────────────────────────────┐
        ▼                           ▼                            ▼
┌───────────────┐          ┌────────────────┐          ┌──────────────────┐
│  pages/       │          │  components/   │          │  features/       │
│  页面编排      │─────────▶│  通用视图       │◀─────────│  业务能力         │
└───────┬───────┘          └────────────────┘          └────────┬─────────┘
        │                                                       │
        ▼                                                       ▼
┌───────────────┐          ┌────────────────┐          ┌──────────────────┐
│  engine/      │          │  shared/       │          │ （services/ 预留）│
│  渲染与动画    │─────────▶│  样式/hooks/工具 │◀─────────│  外部数据访问      │
└───────────────┘          └────────────────┘          └──────────────────┘
```

允许的引用方向：

| 层 | 可以依赖 | 不允许依赖 |
| --- | --- | --- |
| `app/` | 所有层 | —— |
| `pages/` | `components` `features` `engine` `shared` `app/router/paths` | 其他 `pages` |
| `features/` | `components` `shared` `app/router/paths` | `pages` `engine` `app`（除 `router/paths`） |
| `engine/` | `shared` | `app` `pages` `features` `components` |
| `components/` | `shared` | `pages` `features` `engine` |
| `shared/` | 无 | 其他任何层 |

> M01 把「谁把引擎接进业务」这件事钉死：`features/` **不得** import `engine/`，
> 三维场景只由 `app/stage/JourneyStage.tsx` 这一个装配点接线（它是 `app/` 层，天然可以同时依赖 `features` 与 `engine`）。
> 这条在 M01 期间被违反过（`features/journey/stage/` 直接 import 了 `StarfieldStage`），已按矩阵归位而不是放宽矩阵。

> `app/router/paths.ts` 是全站路径的唯一来源，任何页面跳转都通过它，禁止手写 `'/login'` 这类字面量。

### 1.1 边界的执行方式

矩阵不是口号，有三层实际约束：

1. **代码形状**：`engine/` 内的组件只接收属性，不调用 `useContext`、不读 `useMotionPreference()`、不感知路由。例：`StarfieldLayer({ reducedMotion })`，偏好由 `app/layouts/RootLayout` 读取后传入。
2. **ESLint 守门**（`eslint.config.js`，仅对 `src/engine/**/*.{ts,tsx}`）：
   - `no-restricted-imports` 拦静态 `import` 与 `export … from`，覆盖 `@/app`、`@/pages`、`@/features`、`@/components` 四种别名，以及任意层级的相对路径穿越（`../../app/**`、`../../../features/**` …）。
   - `no-restricted-syntax` 拦动态 `import()`（core 的 `no-restricted-imports` 不管动态导入），同样是别名 + 相对穿越两种写法。
   - 允许：`react` 等第三方包、`@/shared/**`、引擎内部相对路径。
3. **测试形状**：`MotionPreferenceContext` 默认值是 `undefined`，`useMotionPreference()` 缺 Provider 直接抛错。于是 `StarfieldLayer.test.tsx` **不套 `AppProviders`** 却能渲染成功，才真正证明它没有读取 app/ 的 Context。

**判别力实测**（M00-R1.2）：把 `StarfieldLayer` 改成读 `useMotionPreference()` 后重跑其 4 个用例 —— 旧默认值（`{ reducedMotion: false }`）下 **1 failed / 3 passed**（只有断言 `static` 的那条碰巧抓住）；默认值改为 `undefined` 后 **4 failed / 0 passed**，每条都被 `useMotionPreference 必须位于 <MotionPreferenceProvider> 内` 打红。

M00-R1 曾出现 `StarfieldLayer` 直接 import `@/app/providers/useMotionPreference` 的越界，M00-R1.1 修正代码形状，M00-R1.2 补齐 import / export / 动态导入的守门与 Context 测试判别力。

## 2. 目录职责（当前实际内容）

```text
src/
├── app/
│   ├── App.tsx                      Provider → Router 的装配点
│   ├── router/
│   │   ├── paths.ts                 路径常量 + giftPath()
│   │   ├── route-meta.ts            RouteMeta 类型与类型守卫
│   │   ├── routes.tsx               唯一的路由表（含页面元信息）
│   │   └── router.ts                createBrowserRouter 实例
│   ├── layouts/RootLayout.tsx       星空底层 / 顶栏 / main / 页脚
│   └── providers/                   动效偏好上下文（AppProviders 组合）
├── pages/                           9 个页面，每页一个目录
│   ├── StarIntro/                   首页 + 标题辉光与轨道
│   ├── StarJourney/                 星轨页 + OrbitPreview 示意图
│   ├── GalaxyEntry/                 入口分岔 + EntryCard
│   ├── Login/ Register/             认证骨架（复用 features/auth）
│   ├── Dashboard/                   大厅骨架（复用 feedback/EmptyState）
│   ├── Explore/                     探索页 + ConstellationCard
│   ├── Gift/                        礼物页 + useGiftCard
│   └── NotFound/                    404
├── components/
│   ├── common/                      Button / Panel / PageFrame / PageIntro / StageBadge
│   ├── navigation/                  TopBar / BrandMark
│   └── feedback/                    EmptyState / RouteError
├── app/
│   └── stage/JourneyStage.tsx       三维舞台装配点（M01）：旅程状态 → 引擎，唯一 import engine 的业务侧代码
├── engine/
│   ├── math/                        easing（缓动）/ vector（方向、球面插值、lookRotation）
│   ├── camera/                      CameraConfig（参数 + 可调范围）/ CameraMotion（位姿与时长的唯一控制器）
│   │                                / CameraLookAhead（动态前视）/ CameraOrientation（标架 + 融合 + 限速）
│   │                                / CameraRotation（旋转数学）/ CameraTelemetry（量测口径）/ CameraRig
│   │                                / CameraLab（参数校验，不进生产包）/ CameraDebugGeometry（调试叠加几何）
│   │                                / CameraPathCandidates（G2/G4/G5/G7/G8/G9/G10/G11 候选与默认组装（G11 实验））/ CameraMotionPlan（计划）
│   │                                / CameraMotionDemand（需求积分）/ CameraMotionExecution（执行确认）/ MotionPathSource
│   ├── orbit/                       OrbitPlan（唯一轨道曲线 + 停靠位）/ OrbitSampler（伴轨偏移）/ OrbitRenderer（可见星轨）
│   ├── nodes/                       StarNodeConfig（视觉参数）/ StarNodeInteraction（投影+命中）/ StarNodeRenderer
│   ├── particles/                   近景微粒（ParticleConfig / ParticleField / StarPointMaterial）
│   ├── scene/                       TextureFactory（程序化贴图）/ SceneObjects（星云、星轨、星点云）
│   └── starfield/                   StarfieldConfig（预算+画质判定）/ QualityGovernor / StarfieldLifecycle（rAF）
│                                    / StarfieldRenderer / StarfieldScene / StarfieldStage（门面）
├── features/
│   ├── journey/
│   │   ├── data/                    七颗星数据、祝福模板注册表、路线生成、祝福抽取（全部纯函数）
│   │   ├── state/                   reducer + 选择器（进度的唯一来源是 visited）/ sessionStorage 存档 / 种子 / Context + Provider
│   │   ├── audio/                   AmbientAudioController + useAmbientAudio
│   │   └── components/              JourneyHud / NodeReveal / CompletionPanel / JourneySkipped / AudioToggle / SpeedVeil / CameraLabPanel（仅开发模式挂载）
│   ├── gift/cardCode.ts             NFC 卡码解析（纯函数，M08 复用）
│   └── auth/AuthPreviewPanel.tsx    M04 能力预告面板
└── shared/
    ├── styles/                      tokens.css / reset.css / global.css
    ├── hooks/useDocumentTitle.ts
    ├── types/geometry.ts            Vec3Tuple（引擎与业务数据共用）
    └── utils/                       cx / random（hashSeed、mulberry32、shuffle、normalizeSeed）
```

**刻意没有创建的目录**：`engine/transitions`、`services/*`、`features/memories`、`features/permissions`、`features/onboarding`。它们在对应阶段产生真实代码时再建，避免空壳目录误导后来者。`features/auth` 已存在，因为登录 / 注册页确实需要一个共用的能力说明面板。

## 3. 关键决策

### D1 · 路由表集中声明，页面不知道自己的 URL

`app/router/routes.tsx` 是唯一的路由声明处，每条路由带 `handle`：

```ts
handle: { title: '银河入口', navLabel: '银河入口', stage: 'M00' } satisfies RouteMeta
```

`RootLayout` 通过 `useMatches()` 向下查找最近一个 `RouteMeta`，用于 `document.title` 与页脚阶段标记。页面组件因此不需要 `usePageTitle`，也不需要在多处重复维护标题。

**代价**：`handle` 在 React Router 中是 `unknown`，因此有 `isRouteMeta()` 类型守卫，而不是类型断言。

### D2 · 页面不写视觉原语

每个页面只用 5 个通用组件：`PageFrame`（视口 / 安全区 / 最大宽度）、`PageIntro`（eyebrow → h1 → lede → 操作）、`Panel`（面板）、`Button`（唯一按钮）、`StageBadge`（阶段标记）。

CSS Modules 只写「这一页独有的东西」。以 `StarJourney` 为例，页面样式文件只有两栏布局与三条注释，没有重复的排版基线。

**代价**：通用组件需要克制地演进；如果某个页面需要特殊布局，优先在页面侧写局部样式，而不是给通用组件加开关。

### D3 · 设计变量唯一来源

`shared/styles/tokens.css` 定义颜色、字体、字号、间距、圆角、动效与层级。组件 CSS 中不出现色值字面量（SVG 的装饰性 `rgba()` 除外，且必须低透明度、与变量同色系）。

断点因为 CSS 变量不能用于 `@media`，统一登记在 `tokens.css` 顶部注释：480 / 768 / 1024 / 1440。

### D4 · 引擎层与 React 解耦

`engine/starfield/generateStars.ts` 是不依赖 React 的纯函数（mulberry32 伪随机 → 确定性星点），因此可以被 Vitest 直接测；`StarfieldLayer.tsx` 只负责把数据渲染成 DOM。

后续 `three.js` 的接入沿用同一形状：**可测的纯计算放 `.ts`，渲染与生命周期放 `.tsx`**。GSAP 时间轴同理，先构建数据（关键帧表），再由组件驱动。

### D5 · 不做假认证

M00 登录 / 注册页**不渲染任何可提交表单**。原因是：一个视觉完整、实际无效的登录框，会让验收者和后续开发者误判能力边界。取而代之的是 `AuthPreviewPanel`，明确列出 M04 要交付的三种方式，并写明「页面不接收、不存储任何凭据」。

### D6 · 状态管理暂不引入库

当前唯一的跨组件状态是「系统是否要求减少动效」，用 Context 足够。等出现服务端数据（M04 之后）再评估查询层方案，不在 M00 预先选型。

### D7 · TypeScript 停在 5.9

`typescript-eslint@8.74` 的 peer 范围是 `>=4.8.4 <6.1.0`，而 npm 上的 `typescript` 已到 7.x（Go 版编译器）。为了保住「lint 必须通过」这条门禁，本项目**显式锁定 `~5.9.3`**。等 typescript-eslint 支持 TS 7 后再统一升级，升级时同步改本节。

### D8 · 旅程状态与镜头运动分离

`features/journey/state` 的 reducer 只回答「该去哪颗星」，`engine/camera` 只回答「怎么飞过去」。
两者之间没有回调链，只有一个方向的状态映射：

```text
phase === 'traveling' → stage.travelTo(focusId)
phase === 'traveling' && paused → stage.pauseTravel() / stage.resumeTravel()
phase === 'arrived'   → stage.snapTo(focusId)      （仅初始化/恢复时）
引擎 onArrive(nodeId)  → dispatch({ type: 'arrive' })
```

好处是：旅程状态机可以在没有 WebGL 的 jsdom 里被完整测试（28 个用例），镜头连续性可以用纯数学断言（19 个用例）。
代价是「抵达」有两条路径（引擎回调 / 无引擎兜底节拍），后者是 M01 后期补的降级修正。

**降级模式的兜底时钟**（M01-R1.3）：没有引擎时「抵达」由 `features/journey/state/fallback-arrival.ts` 的 `FallbackArrivalClock` 推进。它**只认两个开关**——上层确认「旅程 UI 已就绪且未暂停」才 `arm / resume`，否则 `pause`；`now` 由调用方传入，所以「冻结期间一秒都不掉」是纯函数可测的（11 个用例）。就绪信号来自 `journey-ui-ready.ts` 单例，唯一产出点是 `JourneyHud` 的 `useLayoutEffect`（暂停按钮真实挂载、`isConnected`、未 `disabled`），消费方用 `useSyncExternalStore` 订阅。

**禁止**再把「状态进入 traveling」当计时起点：点「开始探索」到 `/journey` 首帧之间有 460ms 淡出，那段用户什么都点不到，早期实现因此烧掉了首跳预算的一半（实测按钮出现后只剩 699 / 725ms，预算 1200ms）。

### D9 · 舞台挂在布局上，不在页面里

`JourneyStage` 由 `RootLayout` 渲染并 `lazy` 加载，`/` 与 `/journey` 共享同一个 `StarfieldStage` 实例。

这是「点开始探索后镜头不重置」的前提：如果场景挂在 `StarJourneyPage` 里，`/` → `/journey` 会销毁再创建，镜头必然回到开机位。
代价是沉浸页要在 CSS 里把 `main` 设为 `pointer-events: none`，把交互让给底层 canvas（按钮与面板再各自恢复）。

### D10 · 引擎只暴露门面，不暴露 three 对象

业务侧只看到 `StarfieldStage` 的门面方法：`start / stop / showOverview / travelTo / pauseTravel / resumeTravel / isPaused / getRemainingSeconds / snapTo / setVisited / setHovered / setPointer / getScreenNodes / resize / dispose`
（以及一个只读的 `StageStatus` 回调）。`Scene`、`Renderer`、`Camera` 都不出现在 `engine/` 之外。

命中测试因此也走数据而不是射线：`getScreenNodes()` 返回投影后的屏幕坐标，`features` 侧不需要 three 的 `Raycaster`，
`pickNodeAt` 是纯函数，可以在 jsdom 里断言边界与重叠。

### D11 · 随机必须是可复现的

`shared/utils/random.ts` 提供 `hashSeed`（FNV-1a）+ `createRandom`（mulberry32）。
路线顺序、祝福文案、星点位置、节点相位全部经由显式 seed。**禁止在组件里直接调 `Math.random`**。

种子来源优先级：`VITE_JOURNEY_SEED`（仅测试/截图）> `sessionStorage` 已有种子 > 新生成。
存档在 `sessionStorage['memoria.journey.v1']`，刷新保留、开新标签页换一条路线。

### D12 · 旅程进度只有一个来源：已访问集合

`JourneyState` **没有** `progress` 字段。进度就是 `visited.length`，`visited` 按「首次访问顺序」去重。

```text
selectNextNodeId  = 路线里第一个未访问的节点（不是「当前下标 + 1」）
selectCanComplete = visited.length === order.length（七颗全亮才允许完成）
```

**为什么改**：M01-R1 用 `progress = max(progress, 访问下标)`，再用 `progress + 1` 决定下一颗星。随机探索时「最大下标」不等于「访问过的颗数」——访问启程星后直接从星图跳到第七颗，界面会显示 `07 / 07` 并允许完成，实际只点亮了两颗。这个缺陷无法靠 UI 层修补，只能换数据模型。

**暂停与跳过**：`phase` 增加 `'skipped'`，`state` 增加 `paused`。两者语义不同——
`paused` 只是冻结时钟，位姿与进度全部保留；`skip` 直接把旅程标记为已跳过，**不伪造任何访问记录**，因此不会出现「七星全亮但其实没走过」。

`paused` 不跨会话：存档解析时恒为 `false`。刷新页面后回到「已抵达某颗星」的状态继续，而不是回到一个谁都没在飞的暂停态。

**暂停不冻结事实**（M01-R1.2）：`settleArrival` 曾经在 `paused` 时直接返回 `null`，于是「暂停中点亮的星」永远进不了 `visited`。现在抵达事件无条件落地，同时把 `paused` 归位为 `false`——暂停冻结的是时钟，不是已经发生的事。这条契约由 `journey-progress.test.ts` 的「暂停中抵达仍然落地」与负对照「暂停中收到别的节点的抵达仍然被忽略」一起守住。

### D13 · 测试报告与证据不得携带进程环境（M01-FINAL-CLOSURE / S01）

事故：`playwright.config.ts` 的 `webServer.env` 曾写成 `{...process.env, VITE_JOURNEY_SEED}`。Playwright 的 JSON reporter 会把**解析后的整份 config** 序列化进报告，于是整机环境变量（含 `DASHSCOPE_API_KEY` 这类凭据）随 `docs/evidence/**/*.json` 落盘并被 CI artifact 上传，最终被 GitHub Push Protection 拦下。

两条必须记住的事实：

1. **展开是冗余的**。Playwright 启动 webServer 时自己做 `{...DEFAULT_ENVIRONMENT_VARIABLES, ...process.env, ...webServer.env}`，子进程本来就继承整份环境。
2. **报告会回显配置**。配置里写了什么，报告里就有什么。

所以现在的规则是「白名单式写入 + 入库前扫描」：

- `webServer.env` 只写必须覆盖的变量（当前只有 `VITE_JOURNEY_SEED`）。
- `scripts/lib/report-safety.mjs` 提供字段白名单式清洗（`CONFIG_ALLOW` / `SUITE_ALLOW` / `SPEC_ALLOW` / …）与逐字符串脱敏（密钥形态 5 类 + 凭据键名后缀判定）。
- `npm run evidence:check` 是**入库门禁**，CI 的 quality job 与 e2e artifact 上传前各跑一次；它只输出路径 / 行号 / 规则名，**不回显命中的值**。
- `tests/security/report-safety.test.ts` 用虚构 canary 密钥做红绿对照：旧路径（展开 `process.env`）必须被扫出，新路径必须干净。真实 Playwright 进程的对照结果在 `docs/evidence/m01-final-closure/canary.json`。

> 判定「整份环境」用条目阈值（`ENV_BULK_THRESHOLD = 8`）而不是「看见 `env: {` 就报」：显式白名单通常 1–3 个变量，全量复制是几十上百个。凭据则按键名后缀判（`apikey` / `key` / `token` / `secret` / `password` / `passwd` / `credential`），因为真实泄露的形态是 `DASHSCOPE_API_KEY=...`，不是抽象的「token」。

### D14 · 降级时钟按八时刻记账，不拿墙钟冒充预算误差（M01-FINAL-CLOSURE / E01）

无 WebGL 时抵达靠一个 1200ms 的兜底时钟。R1.3 的验收只报三个数（按钮挂载 / 按下 / 恢复后多久抵达），再拿「恢复后墙钟耗时 − 1200ms」当预算误差——这把那四件事混成了一个数：定时器调度延迟、React 提交与 DOM 更新延迟、预算真正被消耗的量、暂停期间流逝的墙钟。

现在 `src/features/journey/state/fallback-timeline.ts` 记八个时刻（DOM 就绪 / 时钟启动 / 暂停点击 / 时钟冻结 / 恢复点击 / 时钟恢复 / 实际到期 / 揭晓渲染），全部用 `performance.now()` 单调时钟，`summarizeFallbackMarks()` 折成五项**互不重叠**的统计：

```text
暂停前消耗 + 恢复后消耗 = 预算（守恒）
恢复后消耗 + 定时器延迟 = 恢复后的墙钟（互斥）
渲染延迟 = 揭晓渲染 − 到期（独立一项）
暂停期间 = 恢复点击 − 暂停点击（与时钟有没有跑过无关）
```

三条实现细节值得记住：

- 消耗量必须**裁到剩余刻度上**（`budgetedWall()`），否则调度延迟会被重复计成预算消耗——旧口径的「误差」正是这么来的。
- 汇总必须走「时钟运行区段」状态机，不能按 kind 各取第一次：StrictMode 会留下 `clock-start → clock-freeze → clock-start`，各取第一次会把 1ms 的记账噪声当成用户按下的暂停，读数变成「暂停前只消耗 1ms」。
- 拆分暂停/恢复的点按**用户意图**（暂停点击 / 恢复点击）定，不按时钟自己的标注：慢加载时时钟首次启动打的是 `clock-start`，用它当分界会让「恢复后消耗」变 `null`，而那正是最该观测的路径。

真实浏览器读数见 `docs/evidence/m01-final-closure/fallback-clock.json`；四个变异探针见 `e01-mutation-probes.json`。

### D15 · 镜头朝向来自路径，不来自两端姿态（M01-CAMERA-01）

一段飞行的朝向由**每帧的动态前视目标**决定：先算「这一刻该看向路前方的哪一点」（`CameraLookAhead`），
再用最小弧搬运上方向建出路径标架（`CameraOrientation`），最后叠两段融合、阻尼与硬限速。

被替换的做法是「起点姿态 → 终点姿态」的整段球面插值。它的问题不是参数没调好，而是**信息不足**：
输入端只有两个姿态，路径中段怎么拐根本不在输入里。真实航线上相邻节点方向差 43°–151°，
于是观感是「一直保持一个视角，偶尔到站才转一下」——这正是本阶段要消除的现象。

代价与约束（都是硬的）：

1. **航段时长会被转角改写**。转身需要时间，短航段上「位置几乎不动却要转 90°」只能延长时长，
   延长量与原因记在 `DurationAdjustment`（`base` / `actual` / 三段转角 / `capped`）。实测 10 段里
   3 段撞到上限（`capped: true`），最长从 3.40s 延长到 8.50s。
2. **融合窗口由时长算出**，不是写死的进度百分比。验收要用 `blendWindows` 切巡航段，
   否则会把「出发时正在回头」算成「方向跟不住」。
3. **角速度有硬上界 95°/s**，折角上会饱和滞后（见 §8）。这是可观测、可解释的已知限制，
   不允许用放宽阈值的方式消化。

`CameraRotation.test.ts` / `CameraLookAhead.test.ts` / `CameraOrientation.test.ts` /
`CameraContinuity.test.ts` / `CameraRouteAcceptance.test.ts` 五套 73 例守住它；
四项变异探针（退回 slerp / 漏反向符号 / 查世界向上 / 门禁假绿）都在
`docs/evidence/m01-camera-01/mutation-probes.md` 里留了首次失败原文。

## 4. 渲染引擎（M01 实际形态）

```text
StarfieldStage（门面：唯一对外的引擎对象）
├── StarfieldRenderer    WebGLRenderer 创建 / 能力探测 / 色彩空间
├── StarfieldScene       图层顺序：星云 → 远景星 → 亮点星 → 中景星 → 星轨 → 节点 → 近景微粒
│   ├── SceneObjects     星点云（Points）/ 星云（Plane）/ 星轨（Line）
│   ├── StarNodeRenderer 每节点 3 个 Sprite：halo / core / ring
│   └── ParticleField    近景尘埃
├── OrbitPlan            唯一一条轨道曲线 + 七颗星的停靠位 + 入场引导线（可见星轨与摄像机共用）
├── OrbitSampler         轨道取位：轨道点 + 伴轨偏移（偏移量可测、有上界）
├── CameraMotion         时间驱动的位姿控制器（纯数学，可脱离 WebGL 测试）
├── CameraPathCandidates 摄影机路径候选 G2/G4/G5/G7/G8/G9/G10/G11（G11 少弯折轨道实验，G10 对照）；正式默认 G7（单一事实源）
├── CameraMotionPlan     航段计划：时长 / 融合窗口 / 可行性判定
├── MotionPathSource     候选路径与观察方向场到计划层的适配
├── CameraLookAhead      动态前视：这一刻该看向路前方的哪一点（纯几何）
├── CameraOrientation    朝向求解：平行传输标架 → 两段融合 → 阻尼 + 硬限速
├── CameraRotation       旋转数学底座：最小弧 / 显式上方向建基 / 帧率无关阻尼 / 单步限速
├── CameraTelemetry      量测口径：视线夹角 / 航向夹角 / 角速度 / 滚转探针
├── CameraRig            把位姿写进 PerspectiveCamera + 呼吸 / 指针视差
├── ArrivalWindow        抵达窗口的可冻结时钟（点亮 / 揭晓倒计时 / 呼吸缓动的唯一时间源）
└── StarfieldLifecycle   rAF 循环、delta 夹紧、可见性暂停、画质调度
```

**摄影机三系统分离**（M01 收尾）：可见金色星轨（A）、摄影机运动路径（B）、
观察方向（C）是三个独立系统，可互相参考但不要求重合。正式默认 B 是 G7 独立
Bézier 路径（`DEFAULT_PATH_CANDIDATE_ID = 'G7'`，`src/engine/camera/CameraPathCandidates.ts`），
正式路径与 Camera Lab 共用 `candidateMotionAssembly` 组装（建议时长、时长上限、
曲率降速增益 4.5），禁止只改枚举、正式路径跑未验证参数。G2/G4/G5 仅作 Lab 对照。
入场段（entry）无候选组装，走生产口径。

**舞台阶段机**（M01-R1.2）：`getStagePhase()` 返回 `idle | flying | igniting | settled`，抵达窗口有话说时以它为准，否则按 `motion.isTraveling` 兜底。这是「摄像机飞行中 / 已抵达正在点亮 / 祝福已揭晓」三段的唯一权威，UI 与测试都读它，**不允许**用 `motion.isTraveling` 一个布尔量代表全部阶段。

**暂停接口**：`pauseTravel()` 按阶段分流（飞行中冻 `CameraMotion`，点亮中冻 `ArrivalWindow`），`isPaused()` 是两者的或。门面只对外暴露这两个方法，装配层不需要知道当前处于哪个阶段。

**入场段可改道**（M01-R1.3）：入场段不是主轨道的一段，它的起点是「入场那一刻摄像机在哪」、终点是「所选节点的停靠位」。所以 `createEntryLeg(plan, toId, tuning, from)` 的两个端点都是**拷贝**（`from.clone()` / `stance.position.clone()`），`fromId` 记作 `'camera'` 而不是冒充 `overview`。改道时 `CameraMotion` 对 entry 段取 `leg.to` 作为最终位姿（而不是再查一次 `stanceOf(toId)`），`OrbitRenderer.setEntry(from, to)` 在**固定 65 个顶点上原地改写**可见引导线——几何不重建，反复改道不可能残留旧线，`resetEntry()` 复原默认线。

契约：`sample(0)` = 真实起点、`sample(1)` = 目标停靠位、最后一帧不靠位置瞬移修正目标、入场段 `railU` 全程为 `null`。逐帧实测（`docs/evidence/m01-r13/`）：飞行段最大脱线 `0.000000`、最大速度 `74.11` 单位/秒（解析瞬时上界 126）。

约束：

1. Three.js 的 `Scene` / `Renderer` / `Camera` 只在 `engine/` 内出现（见 D10）。
2. 任何动画都必须响应「减少动效」：偏好由 `app/layouts/RootLayout` 读取后以 `reducedMotion` 属性传入 `JourneyStage`，再传给舞台。**引擎层不得自行调用 `useMotionPreference()`**（见 §1.1）。
3. 性能预算与实测见 `docs/engine/PERFORMANCE.md`；镜头参数与连续性论证见 `docs/engine/CAMERA-MOTION.md`；
   朝向四层结构（前视 / 标架 / 融合 / 限速）的取舍与数值证明见 `docs/engine/CAMERA-ORIENTATION.md`；
   开发模式调参面板见 `docs/dev/CAMERA-LAB.md`；视觉方向见 `docs/design/M01-VISUAL-SPEC.md`。
4. 遥测字典义必须诚实（M01-R1.2）：`railOffset` 报的是镜头到轨道参考点的**实测距离**（抵达 7.09–7.21、中段 3.38），入场段没有主轨道参考位置时为 `null` 而不是 `0`；速度上限叫 `maxMeanSpeed`（平均），瞬时上界是 `instantaneousSpeedLimit() = 3 × maxMeanSpeed`。名字和数值对不上，验收就会在错误的量上签字。

> `engine/starfield/StarfieldLayer.tsx`（M00 的 DOM 星层）仍然保留，作为不支持 WebGL 时的静态底。

### 4.1 环境音乐

音乐是一个独立控制器，与星空渲染完全无关：

- `features/journey/audio/AudioController.ts`：模块级单例 `ambientAudio`，状态机 `unconfigured / idle / playing / paused / muted / failed`。
- 只在真实用户手势里 `unlock()`（首页「开始探索」的点击回调），**不做自动播放**。
- 页面隐藏时暂停，回前台续播；路由切换不重建播放器。
- 素材地址来自构建期变量 `VITE_AMBIENT_AUDIO_SRC`。**未配置时按钮整块不渲染**，不做一个点了没反应的按钮。

放置素材：

```bash
# 1. 把自有版权或明确授权的音频放到 public/ 下，例如
public/audio/ambient.mp3

# 2. 在 .env.local（不要提交）或部署平台环境变量里指定
VITE_AMBIENT_AUDIO_SRC=/audio/ambient.mp3
```

构建期未设置该变量时，应用进入 `unconfigured`，视觉与交互完全不受影响。
本仓库**不包含任何音频文件**，也不下载版权不明的音乐。

## 5. 数据层（尚未实现）

M04 起新增 `services/`：

```text
services/
├── auth/        Supabase Auth 封装（登录、会话、登出）
├── database/    星域 / 记忆 / 礼物的读写
└── storage/     图片与音频上传
```

约束：`services/` 返回领域类型（`shared/types` 或 `features/*/types.ts`），不把 Supabase 的原始响应类型泄漏到页面。页面通过 `features/*` 的 hooks 使用服务，不直接调用 `supabase-js`。

## 6. 测试策略

| 层级 | 工具 | 覆盖内容 | 位置 |
| --- | --- | --- | --- |
| 纯函数 / 引擎数学 | Vitest | 缓动、球面插值、曲线采样、**镜头连续性**、命中测试、画质调节、旅程状态机、种子随机、祝福抽取、音频状态 | 与被测文件同目录 `*.test.ts` |
| 组件 / 路由 | Vitest + jsdom + Testing Library | 全部路由渲染、404、深层参数、前进后退、`document.title` | `tests/*.test.tsx` |
| 浏览器 | Playwright（Chromium） | 真实直达、刷新、导航历史、4 个断点无横向滚动；M01 追加 30 条旅程用例（含 WebGL 降级、减少动效、无音乐、七颗走完、触摸、**暂停 / 继续 / 跳过、任意顺序探索的进度、无悬停点击、反复进出无泄漏**） | `tests/e2e/` |

规模（M01 收尾，2026-12-29）：Vitest **970/1016 通过**（46 失败为历史继承红，见收尾报告分类），Playwright 用例见 `tests/e2e/`（Chromium，桌面与移动视口模拟；真机未执行）。
其中镜头朝向相关 5 个文件 / 73 例；E2E 里 10 颗镜头 × 两种构建形态的证据采集见 `tests/e2e/camera-footage.spec.ts`。

> 引擎层的可测性有一条硬约束：`.tsx` 无法被 `node:test` 风格的纯数学测试 import（无 JSX 变换），
> 所以凡是需要数值断言的逻辑都必须先抽成 `.ts` 纯模块（例：`OrbitPlan.ts` / `OrbitSampler.ts` / `CameraMotion.ts` / `StarNodeInteraction.ts` / `journey-machine.ts`）。

测试入口 `tests/setup.ts` 提供 jsdom 缺失的 `matchMedia` 替身，并在每个用例后 `cleanup()`。

> 组件级测试统一走 `createMemoryRouter(routes)`，复用**真实路由表**，避免「测试里另写一份路由」导致的路由漂移。

## 7. 如何新增一个页面

1. 建 `src/pages/Foo/FooPage.tsx` + `FooPage.module.css` + `index.ts`。
2. 页面根节点使用 `PageFrame`，标题使用 `PageIntro`，容器使用 `Panel`。
3. 在 `paths.ts` 加路径常量。
4. 在 `routes.tsx` 的 children 末尾加一条，并带上 `handle`。
5. 在 `tests/router.test.tsx` 的 `ROUTE_CASES` 与 `tests/e2e/routes.spec.ts` 的 `PAGES` 各加一行。

除了这 5 步，不需要改动任何现有页面。

## 8. 已知限制

- `engine/starfield/StarfieldLayer.tsx`（DOM 星层）与 Three.js 引擎并存：前者是 M00 遗留的静态底，只在 WebGL 不可用时可见。两套星空的观感并不完全一致。
- 场景包 575 kB（gzip 145 kB）未进一步拆分；three.js 占了绝大部分，见 `docs/engine/PERFORMANCE.md` §2。
- 帧率数据来自单机 Chrome，不代表低端真机下限。
- **摄影机残余限制**（M01 收尾）：G7 默认下全量 42 航段几何/运动学乱飞已消除
  （历史折角饱和滞后是 G2 伴轨问题）；残余为 2 条航段峰值角速度贴 95°/s 上限
  （fortune→eternity 抵达融合原地旋转约 1.1s）、计划层 steepest 口径使 27/42
  航段纸面 `INFEASIBLE`（参考标签，非交付超限）、主观舒适度未经真机验证。
  G7 默认只在本实验分支成立，未合并 `main`、线上未生效。
- 没有错误上报、没有 i18n、没有 PWA、没有真实认证与数据库。这些都不在 M01 范围内。
