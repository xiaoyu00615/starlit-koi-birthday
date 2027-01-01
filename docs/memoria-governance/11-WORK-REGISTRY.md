# 11 · 工作项注册表（Work Item Registry）

> 本文件是全部工作项的唯一注册表：ID、状态、依赖、证据位置。阶段定义与排期理由见 [03-ROADMAP.md](03-ROADMAP.md)；本文件只登记状态，不复制规格。
> 状态枚举：`NOT_STARTED / PREPARING / RED / IMPLEMENTING / VERIFYING / REVIEW / FINAL / BLOCKED / DEFERRED`。
> 规则：新工作项先在本表登记 ID 再开工；状态变化必须同步本表并在 [13-AUDIT-TRAIL.md](13-AUDIT-TRAIL.md) 追加记录；无证据链接不得标 FINAL。

## G00 · 工程接管（本轮）

| ID | 工作项 | 状态 | 依赖 | 证据 / 交付 |
|---|---|---|---|---|
| G00-01 | 对话与决策归档：决策矩阵、历史对话档案（摘要，非逐字）、冲突与缺失清单 | REVIEW | 无 | 07-DECISION-LOG.md、08-CONVERSATION-LEDGER.md |
| G00-02 | GitHub 基线核验：main/分支/PR/CI/Pages/源码真实状态矩阵 | REVIEW | 无 | 12-BASELINE-AUDIT.md |
| G00-03 | 文档架构冻结：单一事实源、Documentation-First、Audit Trail、验收与证据规范 | REVIEW | G00-01、G00-02 | README.md、04、06、09、13 |
| G00-04 | 交付与交接：Draft PR 更新、工作项注册表、未决清单、下一阶段方案、Muse 长期执行手册 | IMPLEMENTING | G00-01..03 | PR #4、本文件、14-OPEN-QUESTIONS-NEXT.md、10-MUSE-START.md |

G00 边界（用户总指令）：只做文档治理；不开发游戏功能、不修改生产代码、不删除旧功能、不合并 main、不部署、不发布、不迁移生产数据、不伪造历史。G00 全部工作项进入 REVIEW 后，须经用户确认才可标 FINAL 并启动 G01。

## G01–G18 · 后续阶段（未授权实施）

以下仅为排期登记，状态均为 NOT_STARTED（远期项 DEFERRED）；每项启动前须单独 PRE 冻结并取得用户批准，详见 03-ROADMAP.md。

| 阶段 | 名称 | 状态 | 前置依赖 |
|---|---|---|---|
| G01 | 产品与入口规格冻结（生日页/游客/登录/注册/星域大厅/序章） | NOT_STARTED | G00 FINAL |
| G02 | 模块化架构与契约（Core/插件/数据所有权/生命周期/权限/事件） | NOT_STARTED | G01 |
| G03 | 入口体验垂直切片 | NOT_STARTED | G01、G02 |
| G04 | 3D 游戏垂直切片 | NOT_STARTED | G02、G03 |
| G05 | 世界基础内核（时间/实体/事件/存档/离线结算） | NOT_STARTED | G02 |
| G06 | 人物与 NPC 生活 | NOT_STARTED | G05 |
| G07 | 生态与天气 | NOT_STARTED | G05、G06 |
| G08 | 经济与生产 | NOT_STARTED | G06、G07 |
| G09 | 历史与文明 | NOT_STARTED | G05、G06 |
| G10 | 剧情、任务与发现 | NOT_STARTED | G09 |
| G11 | 时间线与穿越 | NOT_STARTED | G05、G09 |
| G12 | 战斗、政治与军事 | NOT_STARTED | G06、G08、G09 |
| G13 | 建造与载具 | NOT_STARTED | G04、G08 |
| G14 | 多世界与跨世界旅行 | NOT_STARTED | G05、G11 |
| G15 | 多人联机 | DEFERRED | G05、G14 |
| G16 | AI NPC 增强 | DEFERRED | G06 |
| G17 | 世界编辑器与创作生态 | DEFERRED | G02、G14 |
| G18 | 性能与发布候选 | NOT_STARTED | G03、G04 及目标切片 |

## 历史工作线（非 G 系列，不得混淆）

- M00 工程底座、M01 七星旅程与摄影机 G2–G22 候选迭代是既有历史工作线，状态见 12-BASELINE-AUDIT.md §4；其编号（M01、G7 摄影机候选等）与本表 G00–G18 阶段编号是两套体系，引用时必须注明所属体系，避免「G22 摄影机候选」与「G22 阶段（不存在）」混淆。
- 历史工作线的新增工作（如摄影机继续迭代、登录后端接入）须在本表登记新 ID 后再启动，不得借 G00 名义实施。

## 变更记录

| 日期（UTC） | 版本 | 变更 | 来源 |
|---|---|---|---|
| 2027-01-01 | 1.0 | G00 建立注册表，登记 G00-01..04 与 G01–G18 | 用户 G00 总指令 |
