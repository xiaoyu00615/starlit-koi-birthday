# 07 · 决策记录（Decision Log）

状态定义：CONFIRMED（用户明确确认） / PROPOSED（建议） / OPEN（待确认） / REJECTED（已否决） / SUPERSEDED（被新决定替代）。

| ID | 日期/来源 | 决策 | 状态 | 影响 |
|---|---|---|---|---|
| D-001 | 早期 PRODUCT.md | Memoria 以星域隐喻承载记忆、星星、可见性和 NFC 礼物 | 历史已确认，当前定位待重新裁决 | 既有产品/资产兼容 |
| D-002 | 用户后续游戏方向讨论 | 扩展为可持续演化的 3D 世界体验，玩家是世界参与者 | CONFIRMED（方向） | 产品、架构、路线图 |
| D-003 | 最新入口要求 2027-01-01 | 登录入口首先显示生日快乐页，随后进入游戏身份入口；保留游客、登录、注册 | CONFIRMED | G01/G03 |
| D-004 | 入口讨论 | 游客不强制注册，游客与正式用户进入同一游戏系统 | CONFIRMED | Identity、Save、Migration |
| D-005 | 产品方向 | 探索与生活 balanced；玩家为世界参与者 | CONFIRMED | 产品和玩法 |
| D-006 | 产品方向 | 世界持续自主发展；玩家可推翻王朝但不能永久控制世界 | CONFIRMED | World Core、NPC、Civilization |
| D-007 | 世界规模 | gradual：先小规模可验证，再扩张 | CONFIRMED | Roadmap |
| D-008 | 跨世界身份 | personal：个人身份和个人资产跨世界关联；世界专属权力受世界规则约束 | CONFIRMED | Identity、World |
| D-009 | 世界旅行 | story：跨世界旅行由剧情/入口/世界规则驱动 | CONFIRMED | Timeline、Travel |
| D-010 | NPC 自主性 | independent；基础行为程序驱动，AI 后续增强 | CONFIRMED | Character、AI |
| D-011 | 离线运行 | Hybrid：事件重放 + 数值推演 + 关键节点详细模拟 | CONFIRMED | Simulation |
| D-012 | 时间基础 | 世界时间默认现实 1:1，特殊世界可配置 | CONFIRMED（方向） | Time |
| D-013 | 现实天气 | 仅作为参考上下文，不直接成为世界事实 | CONFIRMED | Weather Adapter |
| D-014 | 世界规模/人口 | adaptive，不预设固定人口硬上限，按资源预算动态精度 | CONFIRMED（方向） | Simulation/Performance |
| D-015 | 历史可逆性 | C：支持历史分支/改写并保留原始历史 | CONFIRMED（标签） | Timeline |
| D-016 | 历史回溯 | Hybrid：普通世界偏平行分支，特殊世界可直接改写 | CONFIRMED（方向） | Timeline |
| D-017 | 历史改变权限 | world：每个世界独立决定 | CONFIRMED | World Rules |
| D-018 | 历史发现 | C：固定 + 动态线索，动态线索必须有真实历史来源 | CONFIRMED | History/Discovery |
| D-019 | AI 权限 | limited；AI 提议/分析，正式写入需规则验证和授权 | CONFIRMED | AI Services |
| D-020 | 技术路线 | 先在现有 Three.js 工程做小型垂直切片，按证据决定是否换引擎 | PROPOSED（推荐） | G04 |
| D-021 | 模块化 | 借鉴 WeaveSpace：稳定宿主/核心提供通用能力，模块/插件提供业务能力 | CONFIRMED（治理方向） | Architecture |
| D-022 | 研发流程 | PRE→RED→最小 GREEN→集成→验证→独立复审→FINAL | CONFIRMED（治理方向） | Engineering Governance |
| D-023 | Git 纪律 | 固定父 SHA、独立分支、保留首败、证据化交付；未经批准不合并/发布 | CONFIRMED（治理方向） | Engineering Governance |
| D-024 | 任务粒度 | 一次一个明确工作项；相邻可验收项可合并，禁止大而全连续任务 | CONFIRMED（治理方向） | Roadmap |
| D-025 | 文档维护 | 单一事实源；按职责拆文件；代码、测试、报告、证据相互关联 | CONFIRMED（治理方向） | Documentation |
| D-026 | 用户 G00 总指令 2027-01-01 | 只执行 G00 工程接管：不开发游戏功能、不改生产代码、不删旧功能、不合并 main、不部署、不发布、不迁移生产数据、不伪造历史；GitHub 为唯一事实源 | CONFIRMED | G00 全部工作项 |
| D-027 | 用户确认 2027-01-01 | G22 随机不重复线路与行星节点确认可用；移动端节点过大暂缓 | CONFIRMED | 现有线上体验、Q-12 |
| D-028 | G00 核验 2027-01-01 | 文档真实路径为 `docs/memoria-governance/`（指令写 `docs/memoria/`），以真实为准不建第二套 | CONFIRMED（执行口径） | 文档体系 |
| D-029 | 历史字母选择 | 经济/职业/政治/生态/文明/战争等 C、hybrid、both、all、adaptive、physical、free 等标签原始含义缺失，待用户确认（Q-03），禁止凭字母实现 | OPEN | G06–G12 |
| D-030 | 用户审查决定 2027-01-01 | G00 FINAL 条件批准并收口：G00-01..04 全 REVIEW，形成 FINAL 候选报告待确认；不合并 PR #4/#2/#3、不改 main、不部署、不开始 G01 生产代码 | CONFIRMED | G00 全部工作项 |
| D-031 | 用户审查决定 2027-01-01 | PR #4 不合并到 feat；主线角色：main=部署、develop/memoria=正式开发候选（G22 固定 SHA `7457cd3e4d834466292c2028c6e0edf4f0b87311` 为基线候选）、exp=历史基线、feat=旧基线保留，旧分支不删，不盲目合并约 114 个提交 | CONFIRMED（迁移执行待批准） | MIG-01..03、Q-01 |
| D-032 | 用户审查决定 2027-01-01 | G01 规格 PRE（G01-01 生日页、G01-02 身份流程）批准，G00 FINAL 后启动；规格须明确展示顺序/入口/跳过返回/状态恢复/游客同系统/存档迁移接口/刷新退出异常恢复/移动桌面体验 | CONFIRMED（待 FINAL 后启动） | G01、14 号文件 §3 |
| D-034 | 用户独立复审批准 2027-01-01 | G00 FINAL 生效：G00-01..04 标 FINAL；被批准完整 SHA `bf51831146db65d9045e2eaa5f76c94b37150161`，CI run 53101990959 两项 success；批准执行 MIG-01..03（develop/memoria 以 G22 固定 SHA `7457cd3e4d834466292c2028c6e0edf4f0b87311` 建立、治理文档迁移干净 PR、PR #2/#3 条件式关闭）；PR #4 保持 Draft 作历史记录；G01 本次不启动，启动条件为 MIG 完成 + 独立审查 + 治理文档正式合并后仅做 G01-01/G01-02 规格 PRE | CONFIRMED | G00、MIG-01..03、G01 |
| D-033 | 用户审查决定 2027-01-01 | 研发流程定版：PRE→DOC→DOC REVIEW→CONTRACT FREEZE→RED→GREEN→VERIFY→INDEPENDENT REVIEW→FINAL；完整 UTC/SHA/测试/首败/修复/审查记录；文档直接提交 GitHub。替代 D-022 的旧流程表述 | CONFIRMED | Engineering Governance |

## 待裁决事项

- O-001：Memoria 当前最终定位是完全转为游戏，还是保留“记忆/礼物/NFC”作为世界内独立产品能力？早期 PRODUCT 与后续游戏方向尚未形成完整的明确取代决议。
- O-002：生日页出现频率、生日信息来源、收件人和最终文案。
- O-003：游客身份在设备清理/跨设备时的恢复策略和云同步策略。
- O-004：登录方式、身份 Provider 和服务端部署方案。
- O-005：首个世界的故事、场景、角色和玩法由用户后续提供。
- O-006：经济、职业、政治等历史选项标签 C 的完整语义和数值模型。
- O-007：目标设备、性能指标、首个世界地图范围和 NPC 数量。
- O-008：最终渲染引擎与运行平台。
- O-009：多人联机、世界托管、内容包和第三方插件的安全模型。

## 决策变更规则

用户新决定不得覆盖旧记录。旧决定标记 SUPERSEDED，并新增决策 ID，写明新旧差异、来源和受影响文档/模块。
