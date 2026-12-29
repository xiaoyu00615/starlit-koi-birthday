# MEMORIA

> 把星光，留给值得的人。

MEMORIA 是一个以「星域」为隐喻的记忆与礼物平台：用户认领一颗星，在星域里收存记忆、交换礼物、设置谁能看见哪些星光。

本仓库前身是一张纯静态的生日卡页面（`starlit-koi-birthday`）。**M00 阶段已在新分支 `feat/memoria-rebuild` 上完成纯净重建**：旧站的 HTML / CSS / JS 与素材全部移除，仅保留在 Git 历史与归档分支中；新工程基于 React + TypeScript + Vite 从零搭建。

## 当前状态

| 项目 | 状态 |
| --- | --- |
| 阶段 | M01 — 七星旅程与星际穿越（摄影机 G7 已设正式默认，收尾中；未合并入基线） |
| 技术栈 | React 19 · TypeScript 5.9 · Vite 8 · React Router 7 |
| 页面路由 | 9 条（8 个页面 + 404），已全部可直达、可刷新、可前进后退 |
| 设计系统 | Design Tokens + CSS Modules，深空黑 / 暖金 / 香槟金 / 暖白 |
| 测试 | Vitest 单元与组件测试、Playwright 浏览器测试、响应式检查 |
| 部署 | Vercel 配置就绪（SPA rewrite），尚未切换生产域名 |
| 线上旧站 | 未改动（GitHub Pages / 原站点照常运行） |

M01 已实现七颗星辰、可见金色星轨、星辰交互与摄影机穿越（暂停 / 恢复 / 中途改道）。
摄影机正式默认是 **G7 独立电影式路径**（`DEFAULT_PATH_CANDIDATE_ID`，正式路径与 Camera Lab
共用 `candidateMotionAssembly` 组装口径）；G2/G4/G5 保留为 Camera Lab 对照。
真实认证、Supabase 连接、NFC 领取逻辑、小程序业务仍未包含，按 `docs/ROADMAP.md` 逐阶段交付。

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
├── engine/       渲染引擎层（camera / orbit / nodes / particles / scene / starfield）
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
- [`docs/engine/CAMERA-MOTION.md`](docs/engine/CAMERA-MOTION.md) — 摄影机运动与 G7 正式默认
- [`docs/engine/CAMERA-ORIENTATION.md`](docs/engine/CAMERA-ORIENTATION.md) — 摄影机朝向
- [`docs/dev/CAMERA-LAB.md`](docs/dev/CAMERA-LAB.md) — 开发模式摄影机工作台

## 分支

- `main` — 旧生日卡状态，未改动，仍是对外线上版本
- `archive/starlit-koi-birthday-v1` — 指向 M00 开始前的 `main` 基线，永久保留
- `feat/memoria-rebuild` — 新工程开发分支（Memoria 基线）
- `fix/m01-final-closure` — M01 集成（PR #3，未合并）
- `feat/m01-camera-g6-lab` — 摄影机 CAMERA-03 链
- `exp/m01-camera-g7` — G7 独立摄影机路径实验分支（G7 已设正式默认，未合并、未改 `main`）

## 许可

原仓库未包含 LICENSE 文件，本仓库同样未擅自添加许可证，默认保留所有权利。若后续需要开源，请由项目负责人明确许可类型后再补入。
