# 12 · 真实状态核验与源码审计（G00-02）

> 核验时间：2027-01-01T05:04–05:12Z。方法：GitHub connector 只读工具（list_pull_requests、pull_request_read、list_commits、get_file_contents、search_repositories）+ 本地仓库只读审计。GitHub 为唯一事实源；本地状态单独标注，不覆盖远端事实。
> 本文件是时点快照；后续引用状态前必须重新核验，不得把本表当实时状态。

## 1. 仓库与部署

| 项 | 核验结果 |
|---|---|
| 仓库 | `xiaoyu00615/starlit-koi-birthday`，公开仓库，默认分支 `main`，`has_pages=true` |
| main HEAD | `8a2ad360cbac92fcf948967f8f46b9772cdb513e`（2027-01-01T04:56:27Z），提交信息为 G22 构建部署到 GitHub Pages（实验分支 `7457cd3` 构建） |
| main 内容 | 仅部署产物与旧生日卡残留文件：`index.html`、`assets/*`（含多份历史 JourneyStage bundle 累积）、`404.html`、`.nojekyll`、`favicon.svg`，及旧生日卡的 `player.js`、`styles.css`、`starlight.mp3`、`gold-koi.webp`。main 不是源码基线 |
| Pages 来源 | connector 无 Pages 设置读取工具；由 main 根目录构建产物、`.nojekyll`、部署提交信息与线上路径 `https://xiaoyu00615.github.io/starlit-koi-birthday/` 推定为 main 根目录部署。此为推定，未经 Pages 设置页直接证实，登记为未决核验项（14 号文件 Q-10） |
| Vercel | 源码分支含 `vercel.json`（SPA rewrite + 安全头），是否已实际部署未核验，不宣称已上线 |

## 2. 分支矩阵（24 个已知分支全部存在）

| 分支 | HEAD（短） | 角色 |
|---|---|---|
| `main` | `8a2ad36` | Pages 部署产物（G22），非源码 |
| `feat/memoria-rebuild` | `1515ff3` | M00 工程底座基线；PR #2/#3/#4 的 base。package.json 无 three 依赖，docs 仅 6 份旧文档 + reports |
| `exp/m01-camera-g7` | `7457cd3` | 真实最新源码：M01 七星旅程 + 摄影机 G2–G22 候选 + G21 登录模拟 + G22 随机线路/18 行星节点。未合并、未开 PR |
| `docs/memoria-modular-governance-v1` | `d2724a3` | 本治理文档分支（PR #4 head），父提交为 feat 基线 |
| `archive/starlit-koi-birthday-v1` | `e7193fc` | 旧生日卡存档，可回滚 |
| `feat/m01-star-journey` | `19659ec` | PR #2 head |
| `fix/m01-final-closure` | `47786f9` | PR #3 head |
| `feat/m01-camera-g6-lab` | `37dea4c` | G6 实验锚点 |
| 其余 16 个 `fix/m00-*`、`fix/m01-*` | 见审计日志 | M00/M01 历史修复链，保留不删 |

完整 SHA 与提交时间见 13-AUDIT-TRAIL.md 的 G00 核验记录。本地 `~/workspace/memoria-camera/repo` 在 `exp/m01-camera-g7` 本地提交 `1e024fc`（G22），与远端 `7457cd3` 为同一内容的不同提交（snapshot push 产生）；本地有 2 个未提交 evidence 文件改动（`docs/evidence/m01-camera-03/c-r2/camera-path-lab.html`、`paths.json`），G00 未触碰。

关键结构事实：**治理文档分支基于旧的 feat 基线，而真实最新源码在 exp 分支**。PR #4 即使合并进 feat，也不会带入 G22 源码；源码主线如何收敛（exp → feat 的 PR、PR #2/#3 去留）是未决决策（14 号文件 Q-01），G00 不擅自处理。

## 3. PR 与 CI

| PR | 状态 | Head → Base | CI（check runs） |
|---|---|---|---|
| #1 | closed / merged | `fix/m00-engine-boundary-r2` → feat | — |
| #2 | open，未合并 | `feat/m01-star-journey` `19659ec` → feat；95 文件 | Playwright、类型/规范/单测/构建均 success |
| #3 | open，未合并 | `fix/m01-final-closure` `47786f9` → feat；文件列表分页上限 100，未取全量 | 两项检查各 2 次运行均 success |
| #4 | open，**Draft**，未合并 | `docs/memoria-modular-governance-v1` `d2724a3` → feat `1515ff3`；12 文件（根 README +3 行、治理目录 11 文件） | Playwright、类型/规范/单测/构建均 success（run 53090679617） |

CI 定义在 `.github/workflows/ci.yml`：push 到 feat 与 `fix/**`、PR 到 feat/main 时运行 typecheck、ESLint、证据安全检查、Vitest、构建与 Playwright。注意：`exp/**` 与 `docs/**` 分支 push 不触发 CI，PR #4 的 CI 来自 PR 事件。

## 4. 源码审计（exp 分支 / 本地 G22 源码）

技术栈（package.json 实测）：React `^19.3.1`、react-router-dom `^7.18.7`、three `0.187.0`、TypeScript `~5.9.3`、Vite `^8.4.1`、Vitest `^5.1.2`、Playwright `^1.65.2`；无后端、无数据库、无状态管理库。src 共 243 文件、约 45,818 行（ts/tsx）；测试文件 101 个（src 内 + tests/）。

结构：`src/app`（路由/Provider/舞台装配）、`src/pages`（9 页）、`src/components`、`src/engine`（camera、camera-core、orbit、starfield、nodes、planets、particles、scene、math）、`src/features`（auth、gift、journey）、`src/shared`。

| 能力 | 真实状态 |
|---|---|
| 路由 | `/` StarIntro、`/journey` 七星旅程、`/entry` GalaxyEntry、`/login`、`/register`、`/app` Dashboard、`/explore`、`/gift/:cardCode`、`*` 404 |
| 登录/注册 | G21 前端本地模拟：`AuthService` 接口 + 本地模拟实现，任意合法邮箱 + 8 位以上密码可进，页面明示未接后端；密码不落盘，localStorage 只存模拟会话与记住的邮箱。无真实账号体系 |
| 游客 | 无游客身份系统；仅 `/entry` 有「游客探索」入口卡与 `/explore` 静态占位页（M07 标注），不创建游客身份、不存档 |
| 生日页 | 源码内无「生日快乐」欢迎页；旧生日卡仅存于 archive 分支与 main 残留静态文件。01-PRODUCT 的生日页为规划，未实现 |
| 星域大厅 | `/app` Dashboard 为登录后骨架（内容游戏/记忆/礼物/可见性/设置卡片占位），无世界选择、无真实数据；`/entry` 为身份分流静态页 |
| 星轨/七星旅程 | 已实现且线上运行（G22）：空星空入场、只向前逐颗走完七星、终局拉起完整展示 + 悬停节点信息、进入登录；每次打开随机不重复线路、18 个预设行星节点池（planetCatalog，含启程星、幸运星等）抽 7 个 |
| 3D 相机 | 候选体系 G2/G4/G5/G7–G22 并存于 Camera Lab；正式默认仍 G7（JourneyProvider 初始 `labCandidate='G7'`），Pages 部署构建默认进 G22 仅在构建副本中。G4/G5 为 Lab 对照候选（等弧长样条/样条+前视弦）；G6 在独立实验分支 `37dea4c`，未验收、非默认，exp 源码候选目录无 G6 |
| DB/存档 | 无数据库。localStorage：模拟会话、记住邮箱、Camera Lab 调参、G22 线路历史；sessionStorage：旅程进度与种子。无云同步、无世界存档 |
| 依赖风险 | 运行时依赖仅 4 个，无大型依赖；three 为精确版本锁定 |

可复用能力（REUSE 候选）：AuthService 接口边界、路由与路径常量、journey 状态机与存储层、camera-core 纯函数模块、planetCatalog 内容数据模式、证据安全检查脚本与 CI 门禁、设计 tokens 与通用组件。详见 05-MODULE-REGISTRY.md 现状登记。

已知技术债（只登记，G00 不修）：`StarfieldStage.ts` 约 2,979 行、`CameraMotionPlan.ts` 约 1,538 行等超大文件与 02 号文件规模约束冲突；main 的 assets 累积多份历史 bundle；根 README 分支说明已过期（称 main 为旧生日卡）；旧 docs 与新治理目录并存待迁移裁决。

## 5. 文档差异（用户指令 vs 真实）

- 用户总指令写文档路径 `docs/memoria/`，真实路径为 `docs/memoria-governance/`；以真实为准，不建第二套目录。
- 治理 README/10 号文件曾写 main 为 G21 部署 `424809e`，核验时已更新为 G22 部署 `8a2ad36`；本轮已同步修订。
- 03 号文件原仅登记 G00-01..03，本轮补 G00-04 并登记于 11 号注册表。

## 变更记录

| 日期（UTC） | 版本 | 变更 | 来源 |
|---|---|---|---|
| 2027-01-01 | 1.0 | G00-02 核验与源码审计首次建立 | 用户 G00 总指令 |
