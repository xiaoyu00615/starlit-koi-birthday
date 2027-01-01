# 10 · Muse 首轮接手说明

## 1. 任务目标

Muse 首轮不是直接开发生日页或游戏，而是完成 G00-02：只读核验真实仓库、分支、源码、部署、PR、现有文档和技术状态，并给出可靠的后续执行基线。

## 2. 必须先读

1. 本目录 README。
2. 01-PRODUCT。
3. 02-ARCHITECTURE。
4. 03-ROADMAP。
5. 04-ENGINEERING-GOVERNANCE。
6. 05-MODULE-REGISTRY。
7. 06-DOCUMENTATION-MAINTENANCE。
8. 07-DECISION-LOG。
9. 08-CONVERSATION-LEDGER。
10. 09-ACCEPTANCE-MATRIX。

## 3. 当前已知仓库事实

- 仓库：`xiaoyu00615/starlit-koi-birthday`
- 默认分支：`main`
- main 核验 HEAD：`424809ef609389bda4058d8d81b7f359ea912c71`
- main 对应 G21 GitHub Pages 静态部署产物；本次递归树看到的是 `index.html`、`assets/*`、`player.js`、`styles.css`、媒体等，不应据此认为源码目录已包含在 main。
- 源码开发分支历史主线：`feat/memoria-rebuild`，本次文档分支父 SHA：`1515ff3cea5171ede2ed28e8dbb57765fd137a9c`。
- G6 实验分支记录 SHA：`37dea4c8af0b5695bc267aed426dea78b061ece3`。
- 历史 M01 FINAL-CLOSURE PR #3 目标为 `feat/memoria-rebuild`，当时为 open；需重新核验 PR 当前状态。
- 现有技术交接文档记录 React 19、TypeScript 5.9、Vite 8、React Router 7、Three.js 0.187；必须读取当前源码分支的 package.json 和锁文件确认。
- 旧 PRODUCT/ROADMAP 的“记忆与礼物平台”定位与后续游戏世界方向存在演进关系，需向用户确认是否保留 NFC/礼物作为兼容能力。

以上是 2027-01-01 文档准备时的快照，不是以后每次接手都可直接沿用的实时状态。

## 4. 首轮只读任务

### MUSA-00-01 仓库状态核验
- 读取所有分支 HEAD、PR、CI、Pages/Vercel 部署关系。
- 识别源码主线、部署分支、实验分支和历史归档。
- 确认 G21 页面构建来源、G6 当前状态、M01/M02 等里程碑实际完成度。
- 不修改代码和分支。

### MUSA-00-02 文档与实现差异审计
- 对照旧 docs/PRODUCT.md、ARCHITECTURE.md、ROADMAP.md、ROUTES.md、DEVELOPMENT.md、DEPLOYMENT.md。
- 对照本目录新规划，列出冲突、过期、重复和缺失。
- 不直接覆盖旧文档；先提出迁移映射。

### MUSA-00-03 模块化可行性审计
- REUSE/EXTEND/NEW 审计现有路由、星轨、状态机、存储、渲染和组件。
- 判断哪些属于 Core、哪些是 Domain、哪些是 Adapter、哪些是 Content。
- 识别唯一状态所有者和跨层依赖违规。
- 提出最小契约集合，不实现新模块。

### MUSA-00-04 排期复核
- 复核 G01-G18 依赖关系和优先级。
- 给出首个垂直切片范围、真实设备测试要求和风险。
- 仅推荐一个下一工作项。

## 5. 首轮输出格式

1. 仓库分支/HEAD/PR/CI/部署矩阵。
2. 当前真实代码与产品文档差异。
3. 现有模块清单与 REUSE/EXTEND/NEW 审计。
4. 登录入口→生日页→身份入口（游客/登录/注册）→星域大厅→序章→游戏的路由与状态方案。
5. G00-G18 排期的依赖审查和修订建议。
6. 未决问题、风险和未验证事项。
7. 唯一建议下一项及其 PRE 任务书草案。

## 6. 禁止事项

- 不修改代码、不重构、不迁移数据。
- 不合并 PR、不改 main、不部署、不发布。
- 不把 G6 实验默认化，不声称其已通过。
- 不自行决定旧 NFC/礼物能力是否删除。
- 不自行编造故事、生日信息、世界设定细节。
- 不把用户讨论当作实施批准。
- 不把历史摘要写成逐字完整对话。

## 7. 可直接使用的首轮指令

请只读审查 Memoria 当前仓库，并以 docs/memoria-governance/ 为本轮产品与研发治理基线。遵循 WeaveSpace 模块化/插件化的受控研发方法：先核验固定 SHA、分支、源码、CI、部署和文档；对现有能力执行 REUSE/EXTEND/NEW 审计；明确单一状态所有者、Composition Root、模块契约、生命周期和数据边界。特别核验最新入口流程：生日快乐欢迎页先出现，随后进入身份入口，保留游客、登录、注册，再进入星域大厅、序章和游戏。不要修改代码、不要创建生产分支、不要合并、不要部署。输出仓库状态矩阵、文档差异、模块边界、阶段排期修订、风险和唯一下一项 PRE 任务书，等待用户批准后再实施。
