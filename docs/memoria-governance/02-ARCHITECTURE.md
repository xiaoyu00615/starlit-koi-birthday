# 02 · 总体架构与模块化边界

## 1. 中心思想

借鉴 WeaveSpace 的模块化/插件化治理思想，但按 Memoria 的游戏领域重新设计：

- **稳定底座提供通用能力，领域模块实现具体业务。**
- **核心规则不依赖 UI、渲染器、具体 AI Provider 或某个玩法插件。**
- **模块之间只通过明确契约通信，不直接穿透内部实现。**
- **唯一权威状态所有者（Single Source of Truth）。**
- **先复用，再扩展，最后才新增（REUSE → EXTEND → NEW）。**
- **装配层负责组合（Composition Root），不承载领域业务。**
- **Contract First：先冻结输入、输出、错误、权限、生命周期和版本兼容契约，再实现。**
- **Fail Closed：授权、数据完整性、分支隔离或状态不明时，默认拒绝危险操作。**
- **插件可独立启停、替换、卸载；卸载不能删除插件之外的玩家原始数据。**

## 2. 分层结构

```text
Presentation / Shell
  ├─ Welcome & Birthday Experience
  ├─ Identity Entry (Guest / Login / Register)
  ├─ Starfield Hub / Story Prologue
  └─ Game UI / HUD / Menus
          │ 只调用公开应用接口
          ▼
Application / Composition Root
  ├─ Use Cases / Commands / Queries
  ├─ Module Registry & Lifecycle
  ├─ Permissions / Save Orchestration
  └─ Event Routing / Observability
          │
          ▼
Headless World Core（不依赖渲染）
  ├─ World Identity & Rules
  ├─ Time / Timeline / Causality
  ├─ Entity / Character / Relationship
  ├─ Simulation Scheduler
  ├─ Event Ledger / Snapshot / Save
  └─ Deterministic Rules & Validation
          │ 通过稳定契约连接
          ▼
Domain Modules / Plugins
  ├─ Ecology / Weather / Economy
  ├─ Civilization / Politics / War
  ├─ Quest / Story / Discovery
  ├─ Crafting / Building / Vehicles
  ├─ AI Services / NPC Enhancements
  └─ World Packs / Content Packs
          │
          ▼
Adapters / Infrastructure
  ├─ Local Storage / Cloud Sync
  ├─ Auth Provider / Weather Provider
  ├─ Renderer Adapter (Three.js or later alternative)
  ├─ Audio / Asset / Input
  └─ Multiplayer Transport (future)
```

## 3. 各层职责

### 3.1 Presentation / Shell

负责页面、导航、HUD、用户输入和可视化。不得拥有世界事实、人物权威状态、历史账本或经济结算规则。页面只编排展示和调用应用用例。
生日页、身份入口、星域大厅、序章和游戏 HUD 是不同体验模块，可共享设计系统和通用 UI，但不能把所有流程塞进单个巨型页面。

### 3.2 Application / Composition Root

负责组装模块、路由命令、执行权限检查、保存协调、事件分发、模块生命周期和可观测性。
它是依赖注入和插件装配的唯一入口。禁止各业务模块自行扫描全局状态并相互 import 内部实现。

### 3.3 Headless World Core

只维护世界运行必需的通用能力：世界 ID、规则版本、统一时间、对象身份、事件账本、快照、模拟调度、确定性随机、因果依赖、权限边界。
不得依赖 React、Three.js、浏览器 DOM、具体数据库 SDK 或某个 LLM Provider。
Core 不负责具体天气、战争、任务或某个世界的专属剧情。

### 3.4 Domain Modules / Plugins

实现可插拔领域能力，例如生态、天气、经济、文明、战斗、任务、制作、载具、AI NPC 增强和世界内容包。
每个模块声明唯一 ID、版本、依赖、提供能力、所需权限、数据所有权、启动/停止钩子和迁移策略。
模块之间不得通过直接 import 对方内部文件耦合；通过公开契约、命令、查询和事件协作。

### 3.5 Adapters / Infrastructure

负责把外部服务和设备能力映射到稳定契约，例如本地文件、数据库、云同步、认证、天气服务、渲染器、输入、音频和未来多人传输。
替换 Provider 不应迫使领域核心改写。

## 4. 模块化与插件化规则

- 每个模块只有一个明确职责和权威状态所有者。
- 模块暴露公开 API，不暴露内部类、渲染对象、数据库连接或可变集合。
- 模块依赖通过 manifest/dependency declaration 显式声明。
- 插件启动、激活、暂停、停止、卸载和失败恢复均有生命周期契约。
- 插件停止必须释放订阅、定时任务、资源句柄和临时状态。
- 插件卸载不能删除世界档案、玩家存档或其他模块拥有的数据。
- 模块版本升级必须有 schema version 和可验证迁移；迁移失败保持原数据可恢复。
- 可选模块缺失时核心世界应进入明确降级模式，不能假装能力仍然存在。
- 内容包与代码插件分开：内容包提供数据、场景、规则配置和资产；代码插件提供行为和服务。
- 可信第一方插件与第三方插件的安全等级必须区分。不能仅因使用同一进程就宣称有沙箱隔离。

## 5. 模块通信

建议提供四类稳定接口：
1. Command：请求改变状态，必须经过权限与规则验证。
2. Query：读取状态，不得产生副作用。
3. Domain Event：描述已经提交的事实，按版本化 schema 发布。
4. Capability API：模块向宿主声明可提供的能力。

事件必须有 eventId、worldId、timelineId、occurredAt、recordedAt、schemaVersion、sourceModule、causationId/correlationId 和 payload。
命令必须有 commandId、actor、目标世界/时间线、权限上下文、预期版本/并发条件和幂等键（适用时）。
预测、建议、草案和已提交事实使用不同类型，禁止将 AI 预测当作 World Event。

## 6. 状态所有权与持久化

| 数据 | 权威所有者 | 规则 |
|---|---|---|
| 世界身份/规则版本 | World Core | 不由 UI 或插件私自改写 |
| 世界时间/时间线 | Time Module / Core Contract | 单一时间权威 |
| 客观历史事件 | Historical Ledger | 追加式；纠错追加新事件 |
| 人物身份/生命周期 | Character Domain | 模拟精度变化不丢身份 |
| 生态状态 | Ecology Module | 对外发布领域事件 |
| 经济账本 | Economy Module | 交易需原子性/幂等 |
| 玩家本地偏好 | Player Profile | 不混入世界事实 |
| 账号凭据 | Auth Adapter / Server | 不放入客户端明文或世界存档 |
| 渲染状态 | Renderer | 可重建，不是世界事实 |
| AI 建议 | AI Service | 未经规则批准不写入世界 |

## 7. 目录结构建议

仅作为目标结构，不代表当前源码已存在：

```text
src/
  app/                 # Composition Root, routes, providers
  shell/               # Welcome, identity, hub, prologue, HUD
  core/
    world/
    time/
    timeline/
    events/
    persistence/
    permissions/
    simulation/
  domains/
    character/
    relationships/
    ecology/
    economy/
    civilization/
    history/
    discovery/
    quests/
  plugins/
    manifest/
    registry/
    lifecycle/
    adapters/
  adapters/
    auth/
    storage/
    weather/
    renderer/
    audio/
  shared/
    contracts/
    types/
    testing/
tests/
  unit/
  contract/
  integration/
  e2e/
docs/
  memoria-governance/
  architecture/
  decisions/
  reports/
  evidence/
```

实际目录必须根据现有代码审计后逐步演进，不为追求目录整齐而大规模搬迁。模块先有真实职责和消费者，再建立目录。

## 8. REUSE / EXTEND / NEW 审计

每个任务 PRE 必须回答：
- REUSE：仓库已有哪个模块、API、数据结构或测试可复用？
- EXTEND：是否只需扩展现有契约？兼容性如何？
- NEW：为什么确实需要新模块？是否有重叠能力？
- Owner：唯一权威状态归谁？
- Consumers：哪些页面/模块/测试调用它？
- Removal：模块卸载或功能关闭后，数据和引用如何处理？

不允许先写新实现，再寻找重复能力来解释。

## 9. 文件规模与职责

建议工程约束（需在 S0 审计后根据语言和文件类型冻结）：
- 新业务模块通常控制在 50–200 行左右，优先单一职责；不是为了凑行数机械拆分。
- 超过 250 行必须说明职责为何不可再拆；超过 300 行优先提出拆分方案并记录理由。
- UI 文件只负责编排和呈现；纯计算放无 UI 的模块。
- 不允许用 barrel export 隐藏循环依赖或让内部 API 变成公共 API。
- 目录结构按领域与职责组织，不按开发者或任务日期组织。
- 文件命名表达领域职责，不使用 vague、misc、helpers 等垃圾桶文件承载核心逻辑。

## 10. 当前技术路线

已有源码交接记录 React 19、TypeScript 5.9、Vite 8、React Router 7、Three.js 0.187。该技术基线属于现有 Web/星轨工程，不代表最终大型游戏引擎已选定。
先在现有工程上做小型 3D 垂直切片，测量目标设备的帧率、内存、包体、渲染和交互能力。只有当证据显示现有路线无法达到目标，才比较其他引擎。不得因为“高画质”直接假定 UE5 是唯一方案。

## 11. 现状映射（G00 审计，2027-01-01）

目标分层与现有源码的对应关系（现状登记，不代表已达标）：

| 目标层 | 现有对应 | 差距 |
|---|---|---|
| Presentation / Shell | `src/pages`、`src/components`、`src/app` | 生日页/游客身份/大厅为规划或骨架（见 12 号文件 §4） |
| Application / Composition Root | `src/app/router`、`src/app/providers`、`JourneyProvider` | 无模块注册表/生命周期管理，装配靠静态 import |
| Headless World Core | 不存在 | 世界/时间/事件/存档内核未建，属 G05 |
| Domain Modules | `src/features`（auth/gift/journey） | 无 manifest/契约版本，模块边界靠目录约定 |
| Adapters | `AuthService` 接口（本地模拟实现）、journey-storage | 仅 auth 有接口边界；存储直连 localStorage/sessionStorage |
| Renderer | `src/engine`（Three.js 星轨/相机/行星） | 与 journey 状态耦合在 Stage 层；超大文件待拆（只登记） |

插件规范以 §4–§6 与 05 号文件 manifest 草案为准，G02 冻结前不得按草案宣称已实现插件系统。
