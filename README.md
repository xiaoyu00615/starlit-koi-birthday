# MEMORIA

> 把星光，留给值得的人。

MEMORIA 是一个以「星域」为隐喻的记忆与礼物平台：用户认领一颗星，在星域里收存记忆、交换礼物、设置谁能看见哪些星光。

本仓库前身是一张纯静态的生日卡页面（`starlit-koi-birthday`）。**M00 阶段已在新分支 `feat/memoria-rebuild` 上完成纯净重建**：旧站的 HTML / CSS / JS 与素材全部移除，仅保留在 Git 历史与归档分支中；新工程基于 React + TypeScript + Vite 从零搭建。

## 当前状态

| 项目 | 状态 |
| --- | --- |
| 阶段 | M00 — 工程底座与路由骨架 |
| 技术栈 | React 19 · TypeScript 5.9 · Vite 8 · React Router 7 |
| 页面路由 | 9 条（8 个页面 + 404），已全部可直达、可刷新、可前进后退 |
| 设计系统 | Design Tokens + CSS Modules，深空黑 / 暖金 / 香槟金 / 暖白 |
| 测试 | Vitest 单元与组件测试、Playwright 浏览器测试、响应式检查 |
| 部署 | Vercel 配置就绪（SPA rewrite），尚未切换生产域名 |
| 线上旧站 | 未改动（GitHub Pages / 原站点照常运行） |

M00 **不包含**：真实认证、Supabase 连接、三维星轨动画、NFC 领取逻辑、小程序业务。这些按 `docs/ROADMAP.md` 逐阶段交付。

## 快速开始

```bash
npm ci          # 首次安装（严格按 package-lock.json）
npm run dev     # 本地开发，默认 http://localhost:5173
```

其余命令：

```bash
npm run typecheck   # tsc 项目检查（应用 + 配置文件）
npm run lint        # ESLint 10 flat config
npm run test        # Vitest 单元 / 组件测试
npm run test:e2e    # Playwright 浏览器测试（首次需 npx playwright install chromium）
npm run build       # typecheck + 生产构建到 dist/
npm run preview     # 预览产物
```

要求 Node.js ≥ 22.12（Vite 8 的最低版本要求），仓库使用 npm 与 `package-lock.json`。

## 目录结构

```text
src/
├── app/          应用装配：路由表、Provider、布局
├── pages/        9 个页面，各自独立目录（入口 / 样式 / 子组件 / hooks / 测试）
├── components/   跨页面复用：common / navigation / feedback
├── engine/       渲染引擎层（M00 仅 starfield 静态星层）
├── features/     业务能力域（M00 仅 gift 卡码解析、auth 能力预告）
├── shared/       设计变量、hooks、工具函数
└── main.tsx      挂载入口
```

详细职责与依赖方向见 [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md)。

## 文档

- [`docs/PRODUCT.md`](docs/PRODUCT.md) — 产品定位、用户类型、用户旅程
- [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) — 分层架构、模块职责、扩展原则
- [`docs/ROUTES.md`](docs/ROUTES.md) — 路由表与每页职责
- [`docs/ROADMAP.md`](docs/ROADMAP.md) — M00–M09 阶段计划与进度
- [`docs/DEVELOPMENT.md`](docs/DEVELOPMENT.md) — 本机环境与命令
- [`docs/DEPLOYMENT.md`](docs/DEPLOYMENT.md) — GitHub / Vercel 部署流程
- [`docs/memoria-governance/README.md`](docs/memoria-governance/README.md) — **新治理文档入口：产品方向、模块化架构、完整排期、研发门禁、决策与对话追溯**

> 注意：旧文档描述的是其编写时的阶段与实现状态。新治理目录明确标记产品方向演进、当前待核验状态和后续文档迁移方法；完成只读审计前，不要把旧状态文字当作实时事实。

## 分支

- `main` — 旧生日卡状态，未改动，仍是对外线上版本
- `archive/starlit-koi-birthday-v1` — 指向 M00 开始前的 `main` 基线，永久保留
- `feat/memoria-rebuild` — 新工程开发分支

## 许可

原仓库未包含 LICENSE 文件，本仓库同样未擅自添加许可证，默认保留所有权利。若后续需要开源，请由项目负责人明确许可类型后再补入。
