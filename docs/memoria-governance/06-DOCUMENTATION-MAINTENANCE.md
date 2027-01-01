# 06 · 文档体系与文件完善规则

## 1. 原则：一份文件只负责一种问题

文档不是聊天记录堆放区，也不是同一规则复制十遍。采用“入口索引 + 权威规格 + 决策记录 + 阶段计划 + 任务书 + 证据报告”的结构。

## 2. 推荐目录

```text
docs/
  memoria-governance/
    README.md
    01-PRODUCT.md
    02-ARCHITECTURE.md
    03-ROADMAP.md
    04-ENGINEERING-GOVERNANCE.md
    05-MODULE-REGISTRY.md
    06-DOCUMENTATION-MAINTENANCE.md
    07-DECISION-LOG.md
    08-CONVERSATION-LEDGER.md
    09-ACCEPTANCE-MATRIX.md
    10-MUSE-START.md
  decisions/                 # 后续重大 ADR，一项一个文件
  contracts/                 # 冻结后的 API/schema 契约
  plans/                     # 每个阶段/任务的执行计划
  reports/                   # 每项交付与独立复审报告
  evidence/                  # 原始、脱敏、可复现证据
  archive/                   # 已被新版本替代但需保留的文档
```

当前已有 docs/PRODUCT.md、ARCHITECTURE.md、ROADMAP.md、ROUTES.md、DEVELOPMENT.md、DEPLOYMENT.md、engine/CAMERA-MOTION.md、engine/PERFORMANCE.md、design/M01-VISUAL-SPEC.md 和 reports/evidence。不要立即删除或覆盖它们；先判定哪些继续适用、哪些历史化、哪些由新规格替代。

## 3. 文件职责和更新触发

| 文件 | 负责什么 | 何时更新 |
|---|---|---|
| README.md | 项目介绍、快速入口、文档导航 | 新增权威文档/改变项目定位 |
| PRODUCT.md | 当前产品目标和用户旅程 | 用户批准产品方向变化 |
| ARCHITECTURE.md | 当前实现架构和依赖边界 | 代码架构实际变化并验收 |
| ROADMAP.md | 阶段顺序、状态、依赖和下一项 | 每个任务状态变化/阶段收口 |
| ROUTES.md | 真实路由与页面职责 | 路由实现变化 |
| DEVELOPMENT.md | 当前可执行开发命令和环境 | 工具链/命令变化 |
| DEPLOYMENT.md | 真实部署方法 | 部署配置变化并验证 |
| CAMERA-MOTION.md | 星轨相机实际技术 | 相机实现变化并验证 |
| DECISION-LOG.md | 用户批准的决策 | 每次新决策或被替代 |
| CONVERSATION-LEDGER.md | 对话来源和追溯索引 | 新增可确认的对话记录 |
| MODULE-REGISTRY.md | 模块 ID、所有者、依赖和状态 | 模块新增/改名/弃用 |
| ACCEPTANCE-MATRIX.md | 测试和验收门禁 | 新测试/门禁变化 |
| 报告 | 某次任务实际做了什么 | 每项任务 FINAL |
| 证据 | 原始日志、测试结果、截图、录屏 | 每次验证产生新证据 |

## 4. 完善现有文件的方法

每次修改文档前：
1. 读取当前文件和所有引用它的文件。
2. 判断它是产品规划、目标架构、当前实现、决策、任务计划还是证据。
3. 找到唯一事实源，避免复制其他文件内容。
4. 用差异更新，不把旧版本整体覆盖。
5. 明确区分“已实现”“计划”“待验证”和“已弃用”。
6. 更新反向链接、目录索引、版本号和变更记录。
7. 检查链接有效、术语一致、阶段编号一致、无互相矛盾的状态。
8. 将文档与对应代码/测试/证据放在同一个 PR 或有明确关联的 PR 中。

## 5. 文档头部标准

```yaml
---
title: "文档标题"
doc_id: "MEMORIA-DOC-XXX"
version: "1.0.0"
status: "draft | active | superseded | archived"
owner: "product | architecture | engineering | module-id"
updated: "YYYY-MM-DD"
source_of_truth: true
supersedes: []
related:
  - "relative/path.md"
---
```

不要求所有 Markdown 工具必须解析 YAML，但字段名和语义应统一。

## 6. 变更记录

重要文档底部维护：
| 日期 | 版本 | 变更 | 来源决策/任务 |
不记录无意义的拼写修复；但涉及产品、架构、接口、验收和路线图的变化必须记录。

## 7. 对话如何进入工程文档

聊天记录不是工程事实本身。处理方式：
- 用户明确决策 → DECISION-LOG，引用对话 ID/日期，保留原意和状态。
- 产品讨论 → PRODUCT 或待决议题。
- 架构讨论 → ARCHITECTURE / ADR。
- 任务执行与测试 → REPORT + EVIDENCE。
- 被否决方案 → DECISION-LOG 标为 REJECTED/ SUPERSEDED，简述原因，避免重复讨论。
- 未确定想法 → OPEN-QUESTIONS，不得提升为已批准要求。
- 代码实现状态 → 必须以 GitHub SHA、测试和实际源码核验，不以聊天摘要代替。

## 8. Documentation-First 制度

1. **先文档、后代码**：新工作项启动前，先在权威文档写明规格/契约/验收口径并在 11 号注册表登记；规格未冻结不得写生产代码。
2. **同 PR 同步**：代码变更的 PR 必须包含对应文档更新（或引用已合并的文档 PR）；只有代码没有文档更新的 PR 不进入 REVIEW。
3. **状态只在一处**：阶段状态只改 11 号注册表，决策只改 07 号文件，未决只改 14 号文件；其他文件引用不复制。
4. **真实状态要核验**：文档中写「当前状态」必须附核验时间与 SHA（见 12 号文件格式）；过期状态文字必须修订或标注历史。
5. **摘要不冒充原文**：对话归档标注摘要/逐字；字母选择等无原始含义的标签标注待确认（见 01 号文件标记）。
6. **留痕**：每次文档修订在 13 号审计日志追加 DOC 记录。

## 9. 对话原文完整性

本轮可访问的上下文包含历史对话摘要、部分项目文件和已检索到的决策记录，不包含所有 Memoria 历史会话的逐字全文。因此 CONVERSATION-LEDGER 记录所有当前可确认的决策线索，并明确标注摘要/缺失范围；不得宣称逐字完整。
如果用户导出或上传原始会话，新增原文归档文件（按日期/主题拆分），保留原始顺序和时间戳，再更新 Ledger 的精确定位链接。不要把个人凭据、访问令牌或敏感个人数据写入归档。
