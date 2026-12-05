# DEVELOPMENT · 本机开发

## 环境要求

| 项 | 版本 | 说明 |
| --- | --- | --- |
| Node.js | ≥ 22.12 | Vite 8 的引擎要求；本机验证版本 22.22.2 (LTS) |
| npm | ≥ 10 | 仓库使用 npm，保留 `package-lock.json` |
| Git | ≥ 2.40 | 本机验证版本 2.55 |

不要求全局安装任何 CLI。Playwright 浏览器首次使用需下载。

## 首次安装

```bash
git clone https://github.com/xiaoyu00615/starlit-koi-birthday.git memoria-web
cd memoria-web
git switch feat/memoria-rebuild
npm ci
npx playwright install chromium   # 仅在需要跑 e2e 时
```

## 命令

| 命令 | 作用 | 备注 |
| --- | --- | --- |
| `npm run dev` | 开发服务器 | 默认 `http://localhost:5173`，HMR |
| `npm run typecheck` | 类型检查 | 应用 `tsconfig.json` + 配置 `tsconfig.node.json` 各跑一次 |
| `npm run lint` | ESLint | 扁平配置，`eslint.config.js` |
| `npm run test` | 单元 / 组件测试 | Vitest + jsdom，一次性运行 |
| `npm run test:watch` | 测试监听 | 开发时使用 |
| `npm run test:e2e` | 浏览器测试 | Playwright 自动拉起 dev server（端口 4173） |
| `npm run build` | 生产构建 | 先 typecheck，再 `vite build` → `dist/` |
| `npm run preview` | 预览产物 | 验证 SPA 深层路由刷新 |

## 依赖与 lockfile

- `package-lock.json` 中的 `resolved` 统一指向官方源 `https://registry.npmjs.org/`，保证 Vercel / GitHub Actions 等境外环境可以直接 `npm ci`。
- 本机即使配置了国内镜像（`npm config get registry`），`npm ci` 仍按 lock 中的地址取包；需要走镜像时可临时 `npm install --registry=...`，但不要把改写过的 lock 提交回去。
- 升级依赖后请执行 `npm install` 并提交新的 `package-lock.json`；不要手改版本号。

## 门禁清单（提交前必须全绿）

```bash
npm run typecheck
npm run lint
npm run test
npm run build
```

涉及布局或路由的改动，额外跑：

```bash
npm run test:e2e
```

## 测试说明

- `tests/setup.ts` 注入 jsdom 缺失的 `window.matchMedia` 替身，并在每个用例后清理渲染树。
- 组件 / 路由测试统一使用 `createMemoryRouter(routes)`，**复用真实路由表**；不要在测试里另写路由。
- Playwright 使用 `npm run dev` 启动服务，端口 `4173`（`strictPort`）。若本机该端口已占用，先关掉占用进程，避免测试打到旧服务。
- 响应式用例断言 `document.documentElement.scrollWidth <= clientWidth + 1`，允许 1px 取整误差。
- `tests/e2e/home-viewport.spec.ts` 单独断言 `/` 在 1440×900 / 1280×800 / 390×844 / 320×700 下 `documentElement.scrollHeight <= window.innerHeight`，并真实调用一次 `scrollTo` 确认 `scrollY` 仍为 0。其他内容页允许滚动。
- `eslint.config.js` 对 `src/engine/**` 启用两条边界规则：`no-restricted-imports` 管静态 import 与 `export … from`，`no-restricted-syntax` 管动态 `import()`。两者都覆盖 `@/app` / `@/pages` / `@/features` / `@/components` 别名与任意层级相对穿越；`react` 等第三方包与 `@/shared/**` 不受影响。
- `MotionPreferenceContext` 默认值为 `undefined`，`useMotionPreference()` 缺 Provider 会抛错（`tests/motion-preference.test.tsx` 覆盖）。这不是严格性偏好：默认值给 `false` 时，「组件不套 Provider 也能渲染」证明不了它没读 Context。

## 编码约定

1. **路径**：只用 `@/app/router/paths.ts` 里的常量；跳转到礼物页用 `giftPath(code)`。
2. **颜色 / 间距 / 圆角 / 动效**：只用 `shared/styles/tokens.css` 的变量，组件 CSS 不写色值字面量。
3. **页面**：根节点 `PageFrame`，标题 `PageIntro`，容器 `Panel`，按钮 `Button`，阶段 `StageBadge`。
4. **新页面 5 步**：建目录 → 写页面 → 加 `paths` → 加 `routes` 一条 → 补两组测试（`ROUTE_CASES` / `PAGES`）。
5. **可测逻辑**：不依赖 React 的计算放纯 `.ts`（参考 `features/gift/cardCode.ts`、`engine/starfield/generateStars.ts`），组件只做渲染。
6. **类型导入**：使用 `import { type Foo }`（ESLint `consistent-type-imports` 已强制）。
7. **命名**：页面组件 `XxxPage`，其目录下的子组件直接具名（`EntryCard`、`OrbitPreview`），页面私有 hook 用 `useXxx`。

## 常见问题

**Q：`npm run test` 报 `matchMedia is not a function`？**
A：说明某处直接调用了 `window.matchMedia` 且没有走 `MotionPreferenceProvider`。测试环境只有 `tests/setup.ts` 里的替身。

**Q：`npm run test:e2e` 报找不到浏览器？**
A：执行 `npx playwright install chromium`。CI 上用 `npx playwright install --with-deps chromium`。

**Q：深层路由刷新 404？**
A：本地用 `npm run dev` / `npm run preview` 自带 history fallback；线上依赖 `vercel.json` 的 rewrite。若部署在其他静态托管，需要自行配置回落到 `index.html`。

**Q：为什么 TypeScript 不是最新版？**
A：`typescript-eslint` 目前不接受 TS 7。锁定 `~5.9.3` 是为了让 lint 门禁可用，详见 `ARCHITECTURE.md` D7。

## 目录速查

```bash
src/app/router/routes.tsx        # 路由表
src/shared/styles/tokens.css     # 设计变量
src/components/common/           # 页面只会用到的 5 个原语
src/engine/starfield/            # 渲染引擎（当前为 DOM 星层）
src/features/gift/cardCode.ts    # NFC 卡码规则
tests/                           # 路由与礼物页集成测试
tests/e2e/                       # 浏览器与响应式测试
```
