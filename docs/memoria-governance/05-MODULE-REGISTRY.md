# 05 · 模块目录、契约与生命周期

## 1. 模块注册表目的

本文件维护“谁负责什么、谁拥有状态、谁能调用谁、如何启停和升级”。新增模块前必须查重并更新注册表。模块注册表不是愿望清单；状态必须标为 PLANNED / CONTRACTED / IMPLEMENTED / VERIFIED / DEPRECATED。

## 2. 目标模块清单

| ID | 模块 | 职责 | 权威数据 | 状态 |
|---|---|---|---|---|
| shell.welcome | 欢迎/生日页 | 生日欢迎、进入/跳过 | 用户偏好/展示记录 | PLANNED |
| identity.access | 身份入口 | Guest/Login/Register | 身份与会话 | PLANNED |
| shell.star-hub | 星域大厅 | 世界入口、继续游戏、选择世界 | 展示状态；不拥有世界事实 | PLANNED |
| story.prologue | 序章 | 章节、播放进度、跳过/恢复 | 剧情内容与玩家播放状态 | PLANNED |
| core.world | 世界核心 | 世界身份、规则版本、生命周期 | 世界元数据 | PLANNED |
| core.time | 时间系统 | 世界时间、日历、时间倍率 | 时间权威状态 | PLANNED |
| core.timeline | 时间线 | 父子分支、快照、分支差异 | 时间线元数据 | PLANNED |
| core.events | 事件账本 | 事实事件、因果关联、重放 | 历史事件 | PLANNED |
| core.simulation | 模拟调度 | 离线/在线模拟精度和调度 | 调度状态 | PLANNED |
| core.persistence | 存档与快照 | 本地保存、恢复、迁移 | 存档索引/快照元数据 | PLANNED |
| domain.character | 人物 | 人物身份、生命周期 | 人物实体 | PLANNED |
| domain.relationships | 关系 | 家庭、社交和组织关系 | 关系图 | PLANNED |
| domain.ecology | 生态 | 植物、动物、种群和环境 | 生态状态 | PLANNED |
| domain.weather | 天气 | 天气状态和预测适配 | 世界天气事实/预测分离 | PLANNED |
| domain.economy | 经济 | 资源、库存、交易和生产 | 经济账本 | PLANNED |
| domain.civilization | 文明 | 城镇、组织、政权和文化 | 文明状态 | PLANNED |
| domain.history | 历史 | 档案、历史事实、纠正事件 | 历史档案索引 | PLANNED |
| domain.discovery | 发现 | 玩家已知线索和档案 | 玩家知识状态 | PLANNED |
| domain.quest | 剧情/任务 | 任务条件、章节事件 | 任务状态 | PLANNED |
| domain.combat | 战斗 | 战斗规则和战场事件 | 战斗实例状态 | PLANNED |
| domain.building | 建造 | 建筑、改造、耐久和维护 | 建筑实体 | PLANNED |
| domain.vehicle | 载具 | 载具状态、驾驶和维修 | 载具实体 | PLANNED |
| service.ai | AI 服务 | 建议、预测、事件草案 | AI 运行记录，不是世界事实 | PLANNED |
| adapter.renderer | 渲染适配 | Three.js 或后续渲染器 | 仅渲染缓存 | PLANNED |
| adapter.auth | 认证适配 | Supabase 或其他认证提供方 | 账号会话 | PLANNED |
| adapter.storage | 存储适配 | 本地/云端存储 | 按存储契约 | PLANNED |
| adapter.multiplayer | 联机适配 | 网络同步与传输 | 传输态，不拥有领域真相 | FUTURE |

## 3. 插件 Manifest 最小字段

```ts
type ModuleManifest = {
  id: string;                 // 全局唯一，稳定，不随显示名改变
  name: string;
  version: string;            // SemVer
  apiVersion: string;
  kind: "core" | "domain" | "adapter" | "content";
  provides: string[];
  requires: Array<{ capability: string; versionRange: string }>;
  permissions: string[];
  owns: string[];             // 明确声明权威数据域
  migrations?: Array<{ from: string; to: string; id: string }>;
  lifecycle: {
    initialize: boolean;
    activate: boolean;
    deactivate: boolean;
    dispose: boolean;
  };
};
```

此为待冻结的契约草案，正式实现前须完成 schema、校验器和负向测试。不得只靠显示名称或文件夹名称识别模块。

## 4. 生命周期

```text
DISCOVERED → VALIDATED → INITIALIZED → ACTIVE
                                 ↓
                       SUSPENDED / FAILED
                                 ↓
                         DEACTIVATED → DISPOSED
```

要求：
- 初始化前检查 manifest、版本、依赖和权限。
- 缺少必需依赖时拒绝激活并给出可诊断错误。
- activate 必须幂等或明确拒绝重复激活。
- deactivate 停止工作、取消订阅和计时器。
- dispose 释放资源；不得清理不归模块所有的数据。
- 失败模块隔离，不能使整个 World Core 静默进入不一致状态。
- 模块升级迁移必须可预检、可备份、可验证、可恢复。

## 5. 插件数据和卸载

- 模块代码、模块配置、玩家数据、世界事实和历史档案分开保存。
- 卸载模块只移除代码注册和运行资源；数据保留策略按数据所有权决定。
- 数据删除必须由明确的数据生命周期策略和用户授权触发，不得把“卸载”当作“删除存档”。
- 第三方插件默认最小权限；未授权文件、网络、世界写入能力不可用。
- 不能把同进程运行描述为安全沙箱。需要更强隔离时必须使用独立进程/受控 RPC 或其他可验证隔离机制。

## 6. 模块依赖与版本兼容

- 依赖只指向公开 capability，不引用另一个插件内部路径。
- 依赖图必须无循环；启动顺序由宿主拓扑排序。
- API/schema 采用显式版本；不兼容升级需迁移和兼容策略。
- 旧存档在升级后仍可读取；未知字段保留或安全拒绝，不静默丢弃。
- 模块缺失时，核心数据仍可读；相关功能显示不可用，而非伪造成功。

## 7. 现状登记（G00 审计，2027-01-01）

以下为现有源码真实模块，状态按实测登记；与 §2 目标清单同名者以本节状态为准，目标清单其余项仍为 PLANNED。

| 现有模块 | 位置 | 状态 | 说明 |
|---|---|---|---|
| 路由与页面骨架 | `src/app/router`、`src/pages` | IMPLEMENTED | 9 条路由；Dashboard/Explore 为骨架/占位 |
| identity.access（部分） | `src/features/auth` | IMPLEMENTED（本地模拟） | AuthService 接口可复用；无真实后端、无游客身份 |
| 星轨旅程状态机 | `src/features/journey/state` | VERIFIED（线上 G22） | 只向前七星、终局悬停、进入登录 |
| 摄影机候选体系 | `src/engine/camera`、`camera-core` | VERIFIED（Lab） | 默认 G7；G4/G5 对照；G6 在独立分支未验收 |
| 行星节点内容 | `src/engine/planets` | IMPLEMENTED | 18 预设节点池，内容数据与渲染分离 |
| 礼物卡码 | `src/features/gift` | IMPLEMENTED | 卡码解析；NFC 领取未实现 |
| 世界内核/存档/DB | — | NOT_STARTED | 无数据库，仅浏览器本地存储 |
