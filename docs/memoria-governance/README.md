# MEMORIA 工程总入口

> 本目录是 Memoria 后续产品、架构、研发治理和阶段排期的统一规划入口。任何文件都不得被理解为自动开发授权。

## 当前状态

- 文档版本：V1.1 governance baseline
- 日期：2027-01-01
- 文档基线分支：`docs/memoria-modular-governance-v1`
- 文档基线父提交：`1515ff3cea5171ede2ed28e8dbb57765fd137a9c`（`feat/memoria-rebuild`）
- 当前默认分支 `main`：`424809ef609389bda4058d8d81b7f359ea912c71`，该提交是 G21 静态部署产物，不等同于完整源代码开发基线。
- 当前 G6 实验分支历史锚点：`37dea4c8af0b5695bc267aed426dea78b061ece3`；G6 不得被描述为已验收或正式默认。
- 当前文档 PR 只提议进入 `feat/memoria-rebuild`，不自动合并 `main`、不部署、不发布。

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
10. [Muse 首轮接手说明](10-MUSE-START.md)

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
| 接手入口和首轮任务 | `10-MUSE-START.md` |

不要在多个文件复制一整套规则。其他文件只引用权威章节。

## 重要口径

- “已讨论”不等于“已批准”；“已批准规划”不等于“已授权实施”；“代码已实现”不等于“已验收”；“PR 已创建”不等于“已合并”；“已合并”不等于“已发布”。
- 产品决策以用户最新明确指令为准。发生冲突时，先登记冲突并请求裁决，不自行猜测。
- GitHub 中的固定提交、代码、测试和证据才是工程事实。聊天记忆只作为决策来源和追溯线索。
- 本文档包是治理基线，不是对现有代码实现状态的声明。接手时必须重新核验分支、HEAD、源码、CI、部署和运行效果。
