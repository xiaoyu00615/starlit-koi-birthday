# MEMORIA 工程总入口

> 本目录是 Memoria 后续产品、架构、研发治理和阶段排期的统一规划入口。任何文件都不得被理解为自动开发授权。

## 当前状态

- 文档版本：V1.4（G00 FINAL 登记，2027-01-01）
- 日期：2027-01-01
- 文档基线分支：`docs/memoria-modular-governance-v1`
- 文档基线父提交：`1515ff3cea5171ede2ed28e8dbb57765fd137a9c`（`feat/memoria-rebuild`）
- 当前默认分支 `main`：`8a2ad360cbac92fcf948967f8f46b9772cdb513e`（2027-01-01 G00 核验），该提交是 G22 静态部署产物，不等同于完整源代码开发基线。真实最新源码在 `exp/m01-camera-g7`（`7457cd3e4d834466292c2028c6e0edf4f0b87311`），未合并。完整核验见 [12-BASELINE-AUDIT.md](12-BASELINE-AUDIT.md)。
- 路径口径：用户总指令曾写 `docs/memoria/`，真实目录为 `docs/memoria-governance/`，以真实为准，不建第二套。
- 当前 G6 实验分支历史锚点：`37dea4c8af0b5695bc267aed426dea78b061ece3`；G6 不得被描述为已验收或正式默认。
- 当前文档 PR #4（Draft，被批准 head `bf51831146db65d9045e2eaa5f76c94b37150161`，16 文件、1570 行新增，CI run 53101990959 两项 success）**不合并到 `feat/memoria-rebuild`**（用户审查决定），保持 Draft 作历史记录；治理文档随源码主线迁移到 develop 基线形成干净文档 PR（12 号文件 §6、11 号注册表 MIG-01..03）。不自动合并 `main`、不部署、不发布。
- 主线角色：`main` 保留部署产物；`develop/memoria` 为正式开发候选（待批准创建，基线 G22 固定 SHA `7457cd3e4d834466292c2028c6e0edf4f0b87311`）；`exp/m01-camera-g7` 历史基线保留；`feat/memoria-rebuild` 旧基线保留；旧分支不删。
- G00 状态：**FINAL**（用户 2027-01-01 独立复审批准，登记见 11 号注册表与 13 号文件 WORK-G00-FINAL-01）。MIG-01..03 执行中；G01 启动条件见 14 号文件。唯一下一工作项见 03 号文件 §14。

## 阅读顺序

1. [产品目标与体验流程](01-PRODUCT.md)
2. [总体架构与模块化边界](02-ARCHITECTURE.md)
3. [完整阶段路线图](03-ROADMAP.md)
4. [受控研发流程与门禁](04-ENGINEERING-GOVERNANCE.md)
5. [模块目录与契约规则](05-MODULE-REGISTRY.md)
6. [文档与文件维护规则](06-DOCUMENTATION-MAINTENANCE.md)
7. [决策记录](07-DECISION-LOG.md)
8. [对话来源与历史记录索引](08-CONVERSATION-LEDGER.md)
9. [验收矩阵](09-ACCEPTANCE-MATRIX.md)
10. [Muse 长期执行手册](10-MUSE-START.md)
11. [工作项注册表](11-WORK-REGISTRY.md)
12. [真实状态核验与源码审计](12-BASELINE-AUDIT.md)
13. [Audit Trail 制度与审计日志](13-AUDIT-TRAIL.md)
14. [未决清单与下一阶段方案](14-OPEN-QUESTIONS-NEXT.md)

## 单一事实源

| 信息 | 唯一权威位置 |
|---|---|
| 产品目标与用户体验 | `01-PRODUCT.md` |
| 架构边界与依赖方向 | `02-ARCHITECTURE.md` |
| 阶段状态和下一项 | `03-ROADMAP.md` |
| 研发流程和审批规则 | `04-ENGINEERING-GOVERNANCE.md` |
| 模块所有权与契约 | `05-MODULE-REGISTRY.md` |
| 文档维护方法 | `06-DOCUMENTATION-MAINTENANCE.md` |
| 已确认决定及变更 | `07-DECISION-LOG.md` |
| 对话来源、时间线、证据 | `08-CONVERSATION-LEDGER.md` |
| 测试与验收标准 | `09-ACCEPTANCE-MATRIX.md` |
| 接手入口和长期执行规则 | `10-MUSE-START.md` |
| 工作项 ID 与状态 | `11-WORK-REGISTRY.md` |
| 真实状态核验快照 | `12-BASELINE-AUDIT.md` |
| 执行留痕与审计日志 | `13-AUDIT-TRAIL.md` |
| 未决问题与下一阶段 | `14-OPEN-QUESTIONS-NEXT.md` |

不要在多个文件复制一整套规则。其他文件只引用权威章节。

## 重要口径

- “已讨论”不等于“已批准”；“已批准规划”不等于“已授权实施”；“代码已实现”不等于“已验收”；“PR 已创建”不等于“已合并”；“已合并”不等于“已发布”。
- 产品决策以用户最新明确指令为准。发生冲突时，先登记冲突并请求裁决，不自行猜测。
- GitHub 中的固定提交、代码、测试和证据才是工程事实。聊天记忆只作为决策来源和追溯线索。
- 本文档包是治理基线，不是对现有代码实现状态的声明。接手时必须重新核验分支、HEAD、源码、CI、部署和运行效果。
