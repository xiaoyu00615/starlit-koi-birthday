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
| `features/` | `components` `shared` | `pages` `engine` |
| `engine/` | `shared` | `app` `pages` `features` `components` |
| `components/` | `shared` | `pages` `features` `engine` |
| `shared/` | 无 | 其他任何层 |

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
├── engine/
│   └── starfield/                   generateStars（纯函数）+ StarfieldLayer（DOM 星层）
├── features/
│   ├── gift/cardCode.ts             NFC 卡码解析（纯函数，M08 复用）
│   └── auth/AuthPreviewPanel.tsx    M04 能力预告面板
└── shared/
    ├── styles/                      tokens.css / reset.css / global.css
    ├── hooks/useDocumentTitle.ts
    └── utils/cx.ts
```

**刻意没有创建的目录**：`engine/orbit`、`engine/camera`、`engine/particles`、`engine/transitions`、`services/*`、`features/memories`、`features/permissions`、`features/onboarding`。它们在对应阶段产生真实代码时再建，避免空壳目录误导后来者。`features/auth` 已存在，因为登录 / 注册页确实需要一个共用的能力说明面板。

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

## 4. 渲染与动画的后续接入路径

M01 起，`engine/` 会扩展为：

```text
engine/
├── starfield/   静态星层（已存在）→ 动态星层（Three.js Points）
├── orbit/       星轨曲线、采样、速度曲线（纯函数 + 渲染分离）
├── camera/      相机路径与缓动
├── particles/   粒子材质与生命周期
└── transitions/ 场景切换时间轴（GSAP）
```

约束：

1. Three.js 的 `Scene` / `Renderer` 只在 `engine/` 内出现，React 组件只拿到「场景句柄」。
2. 任何动画都必须响应「减少动效」：偏好由装配层（`app/layouts/RootLayout`）用 `useMotionPreference()` 读取，再以 `reducedMotion` 属性传给引擎组件，降级为静态画面。**引擎层不得自行调用该 hook**（见 §1.1）。
3. 性能预算：首页首次渲染到可交互 < 2s（本地），持续帧率 ≥ 50fps（1440×900）。超出预算时优先减粒子数，不降字体与对比度。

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
| 纯函数 | Vitest | 卡码解析、星点生成 | 与被测文件同目录 `*.test.ts` |
| 组件 / 路由 | Vitest + jsdom + Testing Library | 全部路由渲染、404、深层参数、前进后退、`document.title` | `tests/*.test.tsx` |
| 浏览器 | Playwright（Chromium） | 真实直达、刷新、导航历史、4 个断点无横向滚动 | `tests/e2e/` |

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

- 路由目前全部静态导入，单一 JS 包（gzip ≈ 107 kB）。等 M01 引入 three.js 后再按路由做 `lazy` 拆包，现在拆反而增加测试复杂度。
- `engine/starfield` 是 DOM 星层，不是 WebGL；这是 M00 的有意选择（见 D4）。
- 没有错误上报、没有 i18n、没有 PWA。这些都不在 M00 范围内。
