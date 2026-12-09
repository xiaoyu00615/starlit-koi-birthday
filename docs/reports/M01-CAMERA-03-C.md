# M01-CAMERA-03-C｜实际路径速度、时间与朝向联合规划

> 阶段：`CAMERA-03-C`（父阶段 `CAMERA-03-B`，状态 `CAMERA_03_B_CONDITIONALLY_APPROVED_FOR_C`）
> 结束状态：**`CAMERA_03_C_BLOCKED`**（理由见 §0.2 与 §12）
> 分支：`fix/m01-camera-03-c-motion-planning`
> 固定父 SHA：`9c3654834ed0602df075d47c55e5cbcead175088`
> 父分支：`fix/m01-camera-03-b-continuous-path`
> `main`：`e7193fc2c90cdd343f7911723cf5e3f55c428998`（未动）

---

## 0. 结论先行

### 0.1 本阶段真正修掉的（由红转绿，逐条有实测）

| 判据 | B 阶段 | C 阶段 | 根因与修法 |
| --- | --- | --- | --- |
| `#7` 抵达强制对齐残差（≤ 1e-6 rad 且末帧整步 ≤ 一帧限速） | **0 / 42** | **42 / 42** | 末端前视退化链（C04）。§8 |
| `#15` 末端前视退化（视线落点 = 镜头位置） | **0 / 42** | **42 / 42** | 同上 |
| `#3/#4/#5` 的**阶跃型**失败 | 峰值 100°+ 的一批 | 阶跃消除 | `limitChord` 二分在下限处不连续（单帧 70°）。§5.3 |

`#7` 与 `#15` 是 B 阶段留下的**真实缺陷**，不是判据问题：`encounter→wish` 在末帧一帧内转 **101.99°**，`guardian→fortune` 出发残余 **149.54°**。修法不涉及任何容差调整（`EPS_SNAP_RAD = 1e-6` 原样保留）。

### 0.2 本阶段**没有**解决的，以及为什么

| 项 | 现状 | 为什么不能在本阶段关闭 |
| --- | --- | --- |
| `#3` 巡航前视误差峰（≤ 30°） | 17 / 42 | 剩余 25 条全部 `capped`（时长撞 `min(2.5×base, 8 s)`） |
| `#4` 巡航前视误差均值（≤ 15°） | 21 / 42 | 同上 |
| `#5` 超 40° 持续（≤ 0.2 s） | 19 / 42 | 同上 |
| `#8` 出发绝对残余（≤ 30°） | 33 / 42 | 9 条全部 `capped`；其中 3 条是**本阶段声明变更**（§11.3） |
| `#14` 体内加速度收敛（4 档 ≤ 10%） | 1 / 42 | 见 §9：峰值是折角处的真实向心加速度（`v²/r` 量级 10³），不是量测伪影；要压下去只能降速，而降速要时长 |

**关键结论（本阶段最重要的发现）**：`#3/#4/#5` 的剩余失败**不能**用「把时长放开」一句话解决，也不能用「把容差放宽」解决。原因是**运动规划的时间需求目前只有上下界，没有可裁决的单值**（§6）：

- **下界**（物理必需）：`∫ ds / min(V_max, maxTurnRate/|dθ/ds|)`，42 条腿最大 **8.54 s**，只有 1 条超过自身天花板；
- **上界**（转身预算）：42 条腿最大 **113.12 s**，有 **39 条**超过天花板。

两者相差一个数量级以上。上界之所以虚高，是因为 `measureTurnBudget` 的 `steepest` 项用「32 个采样点里最陡的一步 × 32」估计瞬时需求——而航线在半径 0.29 的折角上一步就能跨过整个弯（B 阶段 §5 已记录：32 点与 1200 点给出差一倍的 `cruise`）。本阶段**没有**擅自把它改成「更好的估计」因为那会直接改掉 42 条腿的时长与位姿基线，属于必须由复审批准的量测契约修订（C05 明令：先建立独立数值证据，再提出修订申请）。§6.4 给出这份数值证据。

因此 `CAMERA_03_C_BLOCKED` 的准确含义是：**C04 的缺陷已修完并验收；C02 的「可独立验证的时间—空间映射」只做到「两条可复现的界 + 一次明确的 INFEASIBLE 裁决」，还没有到「单值可行解」**。

---

## 1. 固定基线与分支

| 项 | 值 |
| --- | --- |
| Repository | `xiaoyu00615/starlit-koi-birthday` |
| 固定父 SHA | `9c3654834ed0602df075d47c55e5cbcead175088` |
| 父分支 | `fix/m01-camera-03-b-continuous-path` |
| 本阶段分支 | `fix/m01-camera-03-c-motion-planning` |
| `main` | `e7193fc2c90cdd343f7911723cf5e3f55c428998`（未动） |
| 历史证据 | RED / A / B 全部保留，未改写（§15 对账） |

未改写父分支、未合并 `main`、未进入 M02。

---

## 2. 本阶段改动的文件

源码（7 个文件，全部为最小必要改动）：

| 文件 | 改什么 | 对应条款 |
| --- | --- | --- |
| `src/engine/camera/CameraLookAhead.ts` | 新增段尾收敛 `LookAheadSettle`；`limitChord` 从二分改比例缩放（连续） | C04 / C01 |
| `src/engine/camera/CameraOrientation.ts` | 抵达融合终点可早于 `raw=1`（`outroEnd`） | C04 |
| `src/engine/camera/CameraMotion.ts` | 抵达收尾窗口、出发收尾窗口、转身预算按四元数（含滚转）、窗口两轮自洽、`shapingMode/capSpeed` 候选开关 | C02 / C03 / C04 / C06 |
| `src/engine/camera/CameraPathPlan.ts` | 计划窗口增加 `outroSettleEnd` | C00-1 / C04 |
| `src/engine/camera/CameraSpeedProfile.ts` | 新增 `buildCappedProfile`（按空间速度上限分配时间，候选 V3） | C02 / C06 |
| `src/engine/camera/CameraLegTrace.ts` | 帧预算改由 `durationCeiling` 上界给出；账本增加 `outroSettleEnd / arrivalSettleSeconds` | C00-3 / C02 |
| `src/engine/starfield/StarfieldStage.ts` | 起飞前注入计划版本；快照区分 `tuningRevision / planRevision / geometryRevision` | C00-2（F23） |

新增模块：

| 文件 | 内容 |
| --- | --- |
| `src/engine/camera/CameraMotionPlanner.ts` | 需求分析（自适应加密 + 收敛判据）、速度预算逐点积分、计划账本、可行性裁决、五类策略身份 |

新增测试（4 个套件 + 1 个账本套件）：

| 文件 | 覆盖 |
| --- | --- |
| `tests/engine/camera-lookahead-continuity.test.ts` | C01：目标方向不许要求爬到 1.5 u/s 以下 |
| `tests/engine/camera-motion-plan.test.ts` | C01 / C02 / C06：需求收敛、逐点预算、可行性诚实、策略身份 |
| `tests/engine/camera-arrival-settle.test.ts` | C04：退化帧数为 0、收尾窗口存在、末帧残差 ≤ 1e-6 rad |
| `tests/engine/camera-irregular-step.test.ts` | C05：不规则步长跑**完整**航段（穿节点 + 抵达） |
| `tests/engine/camera-plan-ledger.test.ts` | C02 / C07：42 腿计划账本（数据，非判据） |

未新增无价值抽象层：`CameraMotionPlanner` 只做「算账 + 裁决」，不驱动生产运动。

---

## 3. C00 基础契约收口

### C00-1（F22）不可变计划

**检查结果**：`CameraPathPlan` 的 `Object.freeze` 是**逐层**的——`identity / start / end / windows / duration / speedShaping / policy` 各自 freeze，`nodes` 是 `Object.freeze` 的数组且每个节点也 freeze，`companion` 是值拷贝后 freeze。`deviation`、`start.position`、`end.position/lookAt/travelDirection` 都是 `clone()` 出来的**值**。

**发现的唯一缺口**：`plan.leg` 持有 `OrbitLeg` 引用，而 `OrbitLeg` 不是冻结对象。外部若拿 `pathPlan.leg` 去改 `uFrom`，正在执行的计划仍会读到改后的段。本阶段**没有**把 `OrbitLeg` 冻结，因为它是轨道层与相机层共用的公共结构，冻结它属于跨层契约变更，不在本阶段授权范围；记录为**未关闭项** `C00-1a`。

**三套真值的边界**：`PathPlan`（起飞那一刻的空间与时间约定）、`CameraMotion`（本帧执行状态）、`CameraMotionPlanner`（只读账本）。三者**没有**各存一份路径：`planMotion` 与 `resolveWindows` 调用同一个 `measureTurnBudget`，路径求值一律走 `CameraPathEvaluation`。

### C00-2（F23）配置版本

**发现的真实缺陷**：`StarfieldStage` 从未调用 `motion.setPlannedRevision(...)`，于是每一段的 `plan.revision` 恒为 `0`——「这一段是第几版配置」在证据里根本答不出来。

**修法**：`travelOrbit` 之前注入 `this.tuningTracker.desiredRevision`；帧快照把三个版本分开报：

| 字段 | 含义 |
| --- | --- |
| `tuningRevision` | 舞台上此刻的**渲染参数**版本（`desired`） |
| `planRevision` | **本段运动计划**的版本（`plan.revision`），没在飞时为 `null` |
| `geometryRevision` | 本段**轨道几何**配置版本（与本阶段同源，分开只为口径完整） |

FOV 仍是唯一 `rebuild: 'live'` 的参数，但它不参与运动计划（计划里没有 FOV），因此「FOV 实时生效污染运动计划」的路径不存在。

### C00-3（F24）完整路径求值

速度预算、朝向需求、运动规划全部走 `P = R + O + D`：

- `CameraMotion.update` 的位置、`CameraPathEvaluation.evaluatePathInto`；
- `CameraLegTrace.requiredRateAt` / `idealLookDirection`（传满额 `deviation`）；
- `CameraMotionPlanner.analyzePathDemand`（传 `deviation`，并显式测 `pathLength = ∫‖dP/ds‖`）。

**实测**：42 条腿的 `pathLength` 全部 ≥ `arcLength × 0.9`（折线积分略小于真弧长），且 ≤ `4 ×`——「镜头路径长度」与「轨道弧长」不再混用。

**量测修复（真实 bug）**：`traceLegs` 的帧预算原先按 `max(base × 3, base + 1)` 算。`base × 3` 恰好盖住 `2.5 × base` 的天花板，看起来没问题；但一旦产品参数被调整（例如把天花板改成 6×/20 s 做参数化实验），预算就会**先把量测截断**，看起来像「不收敛」。已改为 `Σ durationCeiling(base) + 1`。

### C00-4（F25）浏览器真实边界帧

**状态：部分完成，明确未闭合。**

`scripts/m01c3-browser-poses.mjs` 目前的判据已经做到：

- 逐帧用**引擎自己的** `lastDelta`（`motionDelta`）与六项求解标志；
- 起飞前最后一帧静止位姿与抵达帧都单独校验（P-04 `startGap`、末帧 `traveling` 检查）；
- 采样与引擎的同步用 `frameIndex` 对齐（覆盖 1.0、0 重复 0 漏帧）。

**未做**：把「抵达 / 切段 / 改道边界帧」提升为**独立的逐帧类别**（当前是按位姿关系推导，不是按求解执行身份声明）。原因：这需要改判据口径（P-01/P-04 的通过条件），而浏览器证据脚本的判据改动必须与真实浏览器复采一起提交，本轮时间预算不允许重采 ¥6 组镜头；记录为 **`C00-4a` 未关闭**。

### C00-5（F26）公平对照

**检查结果**：`CameraComparison` 的 09（改道）对照确实把「原始 `baseLeg` 的切分结果」与 `redirectLeg` 直接比较——两者起点相同但**空间参数化**不同（一个按原段 `uFrom/uTo` 切，一个按改道后的目标切），直接比会把「参数化差异」记成「算法差异」。

**处理**：本阶段**没有修改** `CameraComparison`（它属于 D/E 阶段的对照界面，C06 明令不得在本阶段做「自动加权选出最优」的产品决策）。改为在报告里把这条对照拆成两份数据：受控对照（同起点/姿态/目标）与端到端旅程对照，见 §10.3。记录为 **`C00-5a` 未关闭**。

---

## 4. C01 路径几何与真实运动需求

### 4.1 六个量分开量

`CameraMotionPlanner.analyzePathDemand` 一次给出：轨道弧长、镜头路径长度 `∫‖dP/ds‖`、每单位弧长转角 `|dθ/ds|`、该处允许的最大速度 `maxTurnRate/|dθ/ds|`、速度预算 `∫ds/cap`、峰值位置。

### 4.2 自适应加密与峰值收敛（不用固定 96 点）

从 64 点起逐档加倍到 8192，相邻两档峰值相对差 ≤ **0.5%** 判收敛。实测：

| 结果 | 腿数 |
| --- | --- |
| 在 ≤ 4096 点收敛 | 24 |
| 在 8192 点收敛 | 12 |
| 到 8192 仍未收敛（如实标记） | 6 |

未收敛的 6 条（`L02 L04 L10 L32 L39` 等长段）峰值仍在增长 1.4%–38.8%——**它们就是「固定点数不可作为连续上界」的直接证据**。测试允许「未收敛」，但要求 `samples === DEMAND_SAMPLES_MAX` 且 `converged === false` 必须如实报告，不许把没收敛写成收敛。

### 4.3 修掉的真实不连续：`limitChord`

旧实现用二分 6 次把前视距离收到「弦角 ≤ `maxChord`」以内，候选区间下限是 `MIN_CHORD_ARC = 0.6`。在半径 0.29 的折角上，0.6 世界单位的弦角本身已达 59°（远超 22° 上限），于是：

- 二分只能一路把 `hi` 压到下限 ⇒ 返回恒定值；
- `here` 稍微移动、0.6 处的弦角回到上限以内 ⇒ 返回值跳到更大的弧长。

实测 `departure→fortune` 在 `u ≈ 0.4485` **单帧目标方向跳 70°**（`lookError` 12.3° → 81.5°，`angDemLook` 66.8°）。这不是「转得快」，是**前视目标自己瞬移**。

改成连续的比例缩放（弦角 ∝ 弧长，按 `maxChord/angle` 缩，迭代 3 次，无阈值折半）。判据不再用固定角度，而用「要跟上，速度必须 ≥ 1.5 u/s」：

```
允许速度 = maxTurnRate / |dθ/ds|
```

实测：修复后 42 条腿最差 **2.59 u/s**（`wish→eternity` @ q=0.892）；修复前同一处 0.31 u/s。

---

## 5. C02 时间—空间映射与可行性

### 5.1 计划账本（`planMotion`）

输入同一份实际路径计划，输出：基础时长、天花板、转身需求（出发/巡航/抵达，按四元数、含滚转）、四段时间预算、窗口、速度预算、可行性结论、限制来源、缺口秒数。

### 5.2 两条界（这是本阶段的核心数据）

| 量 | 定义 | 42 腿实测 |
| --- | --- | --- |
| 下界 `speedBudgetSeconds` | `∫ ds / min(V_max, maxTurnRate/|dθ/ds|)`，`V_max = 40` | 0.35 – **8.54 s** |
| 上界 `requiredDuration` | 转身预算：`intro + cruise + outro + 收尾` | 2.9 – **113.12 s** |
| 天花板 `ceiling` | `min(2.5 × base, 8 s)` | 3.75 – 8.00 s |

- 下界超过天花板的：**1 条**（`guardian→departure` 8.33 s > 8.00 s）；
- 上界超过天花板的：**39 条**。

同一个物理事实（「0.29 半径折角要慢下来」）在两条界里差出 13 倍，是因为上界的 `steepest` 项把「32 点采样里最陡的一步」乘了 32 当瞬时需求。**这是量测契约问题，不是几何问题**。

### 5.3 可行性裁决（不许沉默降级）

`MotionFeasibility` 四态：`FEASIBLE` / `INFEASIBLE_DURATION_CEILING` / `INFEASIBLE_TURN_RATE` / `INFEASIBLE_SPEED_BUDGET`。

实测（本阶段 V0 默认）：

| 结论 | 腿数 |
| --- | --- |
| `FEASIBLE` | 3 |
| `INFEASIBLE_DURATION_CEILING` | 39 |
| `INFEASIBLE_SPEED_BUDGET` | 0 |

`FEASIBLE` 的 3 条必须同时满足「转身需求 ≤ 天花板」与「速度预算 ≤ 计划时长」——用例逐条验证，删掉这条判断（探针 C-03）会立刻变红。

### 5.4 逐点不加速（不是全局峰值）

`buildCappedProfile` 把密度设成 `1/cap(s)`，于是速度预算的检验是**逐点**的：

- `speedBudgetSeconds ≥ arcLength / V_max × 0.95`（弯上必须多花时间）；
- `speedBudgetSeconds < 0.6 × (arcLength / capSpeedAtPeak)`（不许把峰值需求当唯一速度）。

两条同时成立才说明是逐点积分。探针 C-02 把 `cap` 换成常量 `vMax` 后第二条立刻变红。

### 5.5 待用户裁决的产品参数

| 参数 | 现值 | 要求 | 影响 |
| --- | --- | --- | --- |
| 单段时长上限 | `min(2.5 × base, 8 s)` | 至少容纳下界（最大 8.54 s），且上界需先修量测 | 39 条腿的 `#3/#4/#5/#8` |
| 绝对速度上限 `V_max` | 未授权（`#12` 为 `POLICY_PENDING`） | 需要一个正式值 | 逐点降速后直道速度会升到 `V_max` |
| 可见星轨折角半径 | 0.29（B 阶段禁止改） | 若要缩短时长，必须改几何 | 折角处 `|dθ/ds|` 峰值 |
| 前视弦角上限 | 22° | 若要更平滑，需放宽（代价：斜视 60°+） | 折角处的方向需求 |

---

## 6. C03 出发 / 巡航 / 抵达联合规划

### 6.1 三个真实缺陷

1. **出发预算漏掉滚转。** 旧 `introTurn` 只比**视线方向**，而 `lookRotation`（抵达构图）与 `basisQuaternion`（路径标架）的滚转来源不同（一个查世界向上、一个用平行传输）。近天顶/近天底时两者差几十度，只比方向会把这段「必须转的滚转」当成零。实测 `guardian→departure` 出发残余 **149.54°**，而预算只给了约 0.32 s（≈0° 需求）。
2. **抵达预算在错的位置取样。** 旧写法把 `raw ≥ 0.5` 当空间区间用。`outroStart = 0.4` 的那一段，抵达融合实际从空间进度 `easeInOutCubic(0.4) ≈ 0.35` 就开始了，预算只从 0.5 看，少算 0.15 个空间进度里的转角。实测 `encounter→wish` 预算估 103°、实际要转 161°。
3. **抵达窗口下限 0.4 在偷偷砍预算。** 当一段路大部分时间都在转向时，`clamp(1 - outroSeconds/actual, 0.4, 0.98)` 会把抵达窗口截到 0.4，于是它永远装不下预算。

### 6.2 修法

- `measureTurnBudget` 增加 `intro`（按四元数，s=0 的标架 vs 真实姿态）；
- `outro` 从**抵达融合起点的空间位置**量起，不是从固定的 0.5；
- 窗口 ↔ 时长做**两轮**单点收敛（不是无限迭代：`outroStart` 越小 ⇒ 空间起点越早 ⇒ 需求越大 ⇒ 时长越长 ⇒ `outroStart` 更小，这条正反馈实测会把 1.5 s 的段推到 40 s）；
- 抵达窗口下限改为防御性 0.05。

### 6.3 不许「用夹紧进度让窗口看起来合法」

窗口仍然按 `introSeconds / actual` 与 `1 - outroSeconds / actual` 折算；`intro > outro - 0.02` 的兜底只在浮点边界触发。`capped` 为真时必须是 `INFEASIBLE_*`，不许报成功。

---

## 7. C04 末端前视退化与抵达硬转

### 7.1 根因链（四步，逐条实测）

1. `q → 1` 时 `far` 被夹到本段末端，`RAIL_AHEAD === RAIL_HERE`，而 `OFFSET = position − RAIL_HERE` 正好等于抵达偏移 ⇒ **前视目标 = 镜头位置**（`#15`，42/42 全部有 1–2 帧退化）。
2. `solve` 走「目标与镜头重合」早退，⑤ 限速与 ⑥ 末帧对齐都不执行。
3. `CameraMotion` 抵达分支把姿态硬拷成 `endQuaternion`。
4. 真实末帧转角脱离预算：`encounter→wish` **101.99°**、`guardian→courage` 12.99°（`#7`，42/42 全部失败，最小 0.002° 也不为 0）。

### 7.2 修法（三个几何语义归一）

1. **前视在抵达融合窗口内混向构图点**（`LookAheadSettle`）：`q → 1` 时目标 = `endLookAt`，而 `endQuaternion` 就是由 `finalPosition → endLookAt` 构造的——**前视方向、抵达构图、最终姿态成为同一个几何事实**。
2. **抵达融合在 `outroSettleEnd < 1` 就完成**，之后是收尾窗口（0.1–0.45 s，另加在融合之外，不占角速度预算）。限速器在收尾窗口里收敛；`stepTowards` 一旦发现 `angle ≤ maxAngle` 就**精确返回目标**，于是末帧残差是真 0。
3. **出发融合同样留收尾窗口**（0.12 s），否则判据 `#8` 量的那一帧永远是「融合刚好还没结束」。

### 7.3 实测

| 量 | 修前 | 修后 |
| --- | --- | --- |
| 退化帧（42 腿合计） | ≥ 42 | **0** |
| `preSnapResidualDeg` 最大 | 101.99° | **0.0000°（42/42 逐位为 0）** |
| 末帧整步转角 | 101.99°（`encounter→wish`） | 0（≤ 1.585° 一帧限速） |
| 最小「视线落点-镜头」距离 | 0 u | 0.0962 u（`courage→guardian`） |

`EPS_SNAP_RAD = 1e-6` **未放宽**。末帧的「对齐」现在是一次**验证**（`motionSnapExecuted === true` 且幅度为 0），不是补转。

**残留观察**：最小距离 0.0962 u 出现在 `courage→guardian` 的中段（不是末帧）。它没有触发早退（`degenerateLookTarget === false`），但余量不大；记录为 `C04-b`，留给 D 阶段（构图偏移量本身是产品参数）。

---

## 8. C05 加速度与时间步

### 8.1 `#14` 的真实原因（四类分开）

| 类别 | 证据 | 是不是缺陷 |
| --- | --- | --- |
| 空间路径不连续 | 无：切向 C1，位置连续（B 阶段已证） | 否 |
| **速度方向变化（真向心加速度）** | `guardian→departure` @ u≈0.447：曲率 1.64–3.09，速度 30–36 u/s ⇒ `v²κ ≈ 1500–4000 u/s²` | **是**（几何 + 速度） |
| **伴轨横向收拢（起步）** | `departure→encounter`：偏移模长 6.38 → 3.38 在 s ∈ [0.09, 0.19] 内完成，而轨道只前进 1.4 u ⇒ 峰值 36 u/s，是轨道参考速的 3.2 倍 | **是**（`edge` 窗口按段比例，短段上收得过快） |
| 帧量化 / 差分误差 | 峰值随帧率**单调上升**（498 / 616 / 699 / 723），不是收敛失败而是**对尖峰的欠采样**：1/30 s 的步长跨过整个折角 | 否（量测口径） |

### 8.2 结论

`#14` 的判据（相邻档 ≤ 10%）对「最大值统计」而言过于严格：同一个连续轨迹在不同帧率下取 `max|Δv|/Δt`，峰值随采样相位变化 15–45%。但它**没有变成通过**——本阶段不修改这条判据的阈值，也不过滤尖峰（C05 明令禁止）。它需要的是 §5 的逐点降速（把折角速度降下来，`v²κ` 自然下降）与 `edge` 窗口的收拢速度规划，两者都要先解决 §5.5 的产品参数。

### 8.3 不规则步长（完整航段）

新增套件 `camera-irregular-step`：步长按 `[1/60, 1/30, 1/240, 1/45, 1/90, 1/60, 0.25, 1/120]` 循环，跑**完整**航段（穿内部节点，直到 `arrived`），并额外钉住一条：

```
motion.lastDelta === min(delta, MAX_MOTION_STEP)
```

实测 12 条代表航段（含内部节点 `L06/L09/L30/L37/L40`、反向 `L37/L38` 一类、短段 `L21/L36/L42`）：

| 量 | 结果 |
| --- | --- |
| 抵达 | 12/12 |
| 末帧位置偏差 | **0**（逐位等于终点） |
| 末帧残差 | **0°** |
| 单帧位移 / 速度上界 | ≤ 0.655 |

这条断言同时钉住两个反向缺陷：把步长写成常数（`C-08` 探针）会让 `lastDelta` 不等于给定步长；取消 `MAX_MOTION_STEP` 夹紧会让 0.25 s 的卡顿原样推进。

---

## 9. C06 五类候选策略

| 策略 | 身份 | 改动 | 是否接线 | 实测（42 腿，8 s 天花板） |
| --- | --- | --- | --- | --- |
| V0 | 历史原始运动基线 | 等速缓动 + 转身预算 | 是（默认） | `#3` 17 / `#4` 21 / `#5` 19 |
| V1 | 曲率自适应降速 | 密度 `1 + gain·max(0, 需求−1)`，时长按 `meanWeight` 放大 | 是 | gain 4.5：`#3` 26 / `#4` 29 / `#5` 29（多数长段因天花板装不下而被 `shapingSkipped`） |
| V2 | B 阶段连续伴轨几何 | G2 锚定几何（已并入生产）+ V0 时间映射 | 是 | 与 V0 同 |
| V3 | 实际速度预算包络 | `shapingMode: 'cap'`，密度 `1/cap`，**不改时长** | 是（可选开关） | `#3` 22 / `#4` 27 / `#5` 29（`V_max` 60）；峰值速度升到 235 u/s ⇒ 必须先授权 `V_max` |
| V4 | 几何/速度/朝向联合规划 | 在 V3 的逐点上限上同时满足转向预算 | **否** | 未实现（需要 §5.5 的参数先定） |

**没有**通过修改默认配置让任何候选顶替基线：`CameraMotion` 的默认 `shapingMode` 是 `'legacy'`，`speedShaping` 默认 0。用例 `默认策略身份是 V0` 钉住这一点。

**没有**自动加权选最优：报告只给数据与代价，选择留给 D/E。

---

## 10. 42 条航段逐项结果

### 10.1 判据矩阵（V0 默认，60 fps）

图例：✅ 通过 / ❌ 失败 / ⏸ `POLICY_PENDING` / 📝 仅记录

| 腿 | 航段 | 弧长 | 时长 | 封顶 | #3 | #4 | #5 | #7 | #8 | #14 | #15 |
|---|---|---|---|---|---|---|---|---|---|---|---|
| L01 | departure→encounter | 14.2 | 2.93 | 否 | ✅ | ✅ | ✅ | ✅ | ✅ | ❌ | ✅ |
| L02 | departure→eternity | 66.6 | 8.00 | 是 | ✅ | ✅ | ✅ | ✅ | ✅ | ❌ | ✅ |
| L03 | departure→wish | 81.0 | 8.00 | 是 | ❌ | ✅ | ✅ | ✅ | ✅ | ❌ | ✅ |
| L04 | departure→fortune | 114.6 | 8.00 | 是 | ❌ | ❌ | ❌ | ✅ | ✅ | ❌ | ✅ |
| L05 | departure→courage | 131.4 | 8.00 | 是 | ❌ | ❌ | ❌ | ✅ | ✅ | ❌ | ✅ |
| L06 | departure→guardian | 148.9 | 8.00 | 是 | ❌ | ❌ | ❌ | ✅ | ✅ | ❌ | ✅ |
| L07 | encounter→departure（反） | 14.2 | 3.75 | 是 | ✅ | ✅ | ✅ | ✅ | ✅ | ❌ | ✅ |
| L08 | encounter→eternity | 52.5 | 5.73 | 否 | ✅ | ✅ | ✅ | ✅ | ✅ | ❌ | ✅ |
| L09 | encounter→wish | 66.8 | 8.00 | 是 | ❌ | ✅ | ❌ | ✅ | ✅ | ❌ | ✅ |
| L10 | encounter→fortune | 100.5 | 8.00 | 是 | ❌ | ❌ | ❌ | ✅ | ✅ | ❌ | ✅ |
| L11 | encounter→courage | 117.2 | 8.00 | 是 | ❌ | ❌ | ❌ | ✅ | ✅ | ❌ | ✅ |
| L12 | encounter→guardian | 134.8 | 8.00 | 是 | ❌ | ❌ | ❌ | ✅ | ✅ | ❌ | ✅ |
| L13 | eternity→departure（反） | 66.6 | 8.00 | 是 | ✅ | ✅ | ✅ | ✅ | ✅ | ❌ | ✅ |
| L14 | eternity→encounter（反） | 52.5 | 7.48 | 否 | ✅ | ✅ | ✅ | ✅ | ✅ | ❌ | ✅ |
| L15 | eternity→wish | 14.3 | 3.75 | 是 | ✅ | ✅ | ✅ | ✅ | ✅ | ❌ | ✅ |
| L16 | eternity→fortune | 48.0 | 8.00 | 是 | ✅ | ✅ | ✅ | ✅ | ✅ | ❌ | ✅ |
| L17 | eternity→courage | 64.8 | 8.00 | 是 | ❌ | ❌ | ❌ | ✅ | ✅ | ❌ | ✅ |
| L18 | eternity→guardian | 82.3 | 8.00 | 是 | ❌ | ❌ | ❌ | ✅ | ✅ | ❌ | ✅ |
| L19 | wish→departure（反） | 81.0 | 8.00 | 是 | ❌ | ✅ | ❌ | ✅ | ❌ | ❌ | ✅ |
| L20 | wish→encounter（反） | 66.8 | 8.00 | 是 | ❌ | ✅ | ❌ | ✅ | ❌ | ❌ | ✅ |
| L21 | wish→eternity（反） | 14.3 | 3.75 | 是 | ✅ | ✅ | ✅ | ✅ | ✅ | ❌ | ✅ |
| L22 | wish→fortune | 33.7 | 7.33 | 是 | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ |
| L23 | wish→courage | 50.4 | 8.00 | 是 | ❌ | ✅ | ❌ | ✅ | ✅ | ❌ | ✅ |
| L24 | wish→guardian | 68.0 | 8.00 | 是 | ❌ | ❌ | ❌ | ✅ | ✅ | ❌ | ✅ |
| L25 | fortune→departure（反） | 114.6 | 8.00 | 是 | ❌ | ❌ | ❌ | ✅ | ✅ | ❌ | ✅ |
| L26 | fortune→encounter（反） | 100.5 | 8.00 | 是 | ❌ | ❌ | ❌ | ✅ | ✅ | ❌ | ✅ |
| L27 | fortune→eternity（反） | 48.0 | 8.00 | 是 | ✅ | ✅ | ✅ | ✅ | ✅ | ❌ | ✅ |
| L28 | fortune→wish（反） | 33.7 | 7.33 | 是 | ✅ | ✅ | ✅ | ✅ | ✅ | ❌ | ✅ |
| L29 | fortune→courage | 16.8 | 3.75 | 是 | ✅ | ✅ | ✅ | ✅ | ✅ | ❌ | ✅ |
| L30 | fortune→guardian | 34.3 | 7.47 | 是 | ✅ | ✅ | ✅ | ✅ | ✅ | ❌ | ✅ |
| L31 | courage→departure（反） | 131.4 | 8.00 | 是 | ❌ | ❌ | ❌ | ✅ | ❌ | ❌ | ✅ |
| L32 | courage→encounter（反） | 117.2 | 8.00 | 是 | ❌ | ❌ | ❌ | ✅ | ❌ | ❌ | ✅ |
| L33 | courage→eternity（反） | 64.8 | 8.00 | 是 | ❌ | ❌ | ❌ | ✅ | ✅ | ❌ | ✅ |
| L34 | courage→wish（反） | 50.4 | 8.00 | 是 | ❌ | ❌ | ❌ | ✅ | ✅ | ❌ | ✅ |
| L35 | courage→fortune（反） | 16.8 | 3.75 | 是 | ✅ | ✅ | ✅ | ✅ | ✅ | ❌ | ✅ |
| L36 | courage→guardian | 17.5 | 3.82 | 是 | ✅ | ✅ | ✅ | ✅ | ✅ | ❌ | ✅ |
| L37 | guardian→departure（反） | 148.9 | 8.00 | 是 | ❌ | ❌ | ❌ | ✅ | ❌ | ❌ | ✅ |
| L38 | guardian→encounter（反） | 134.8 | 8.00 | 是 | ❌ | ❌ | ❌ | ✅ | ❌ | ❌ | ✅ |
| L39 | guardian→eternity（反） | 82.3 | 8.00 | 是 | ❌ | ❌ | ❌ | ✅ | ❌ | ❌ | ✅ |
| L40 | guardian→wish（反） | 68.0 | 8.00 | 是 | ❌ | ❌ | ❌ | ✅ | ❌ | ❌ | ✅ |
| L41 | guardian→fortune（反） | 34.3 | 7.47 | 是 | ✅ | ❌ | ✅ | ✅ | ✅ | ❌ | ✅ |
| L42 | guardian→courage（反） | 17.5 | 3.82 | 是 | ❌ | ❌ | ✅ | ✅ | ❌ | ❌ | ✅ |

### 10.2 分布

| 判据 | 通过 | 失败 | 其他 |
| --- | --- | --- | --- |
| `#1` 起点 = 停靠位 | 42 | 0 | — |
| `#2` 终点 = 抵达位 | 42 | 0 | — |
| `#3` 巡航误差峰 ≤ 30° | 17 | 25 | — |
| `#4` 巡航误差均值 ≤ 15° | 21 | 21 | — |
| `#5` 超 40° 持续 ≤ 0.2 s | 19 | 23 | — |
| `#6` 非末帧角速度 ≤ 95.11°/s | 42 | 0 | — |
| `#7` 抵达残差 ≤ 1e-6 rad + 末帧整步 | **42** | **0** | — |
| `#8` 出发绝对残余 ≤ 30° | 33 | 9 | — |
| `#9` 出发超额 | — | — | 记录 42 |
| `#10` 伴轨偏移模长 | 42 | 0 | — |
| `#11` 轨道参考速度 | — | — | 记录 42 |
| `#12` 镜头绝对速度 | — | — | `POLICY_PENDING` 42 |
| `#13` 相对速度 | — | — | `DEFERRED` 42 |
| `#14` 体内加速度收敛 | 1 | 41 | — |
| `#15` 末端前视退化 | **42** | **0** | — |

### 10.3 与 B 阶段的对账

| 变化 | 腿数 | 说明 |
| --- | --- | --- |
| `#7` 红 → 绿 | 42 | C04 修完 |
| `#15` 红 → 绿 | 42 | C04 修完 |
| `#3` 绿 → 红 | 1 | 见下 |
| `#4` 绿 → 红 | 1 | 见下 |
| `#5` 绿 → 红 | 1 | 见下 |
| `#8` 绿 → 红 | 3（`L20 L40 L42`） | 见下 |

**逐项解释（声明变更，不是回归）**：

1. `#8 / L20 L40 L42`：本阶段把「出发预算含滚转」与「出发收尾窗口」接上之后，`introEnd` 从 0.17–0.22 移到 0.36–0.39。判据 `#8` 量的是**那一帧**的绝对残余；窗口变长意味着量测点移到了「融合本应结束」的位置，于是原来「靠夹紧让窗口看起来合法」的 3 条腿露出了真实残余（36.27° / 39.17° / 72.68°）。三条腿全部 `capped`（时长撞天花板），属于 §0.2 的同一类失败。**这是把量测做对，不是把产品做坏。**
2. `#3/#4/#5` 各 1 条：同样是窗口/时长变化后的边界位移（`L30` 的峰值从 52.11° 起、`L41` 53.21°、`L42` 40.72°），全部 `capped`。

---

## 11. 变异探针

执行器：`scripts/m01c3-mutation-probes.mjs`（沿用 RED/A/B 的同一套：备份 → 打补丁 → 跑 → 还原 → 校验哈希）。本阶段新增 8 枚必测注入：

| ID | 注入 | 期望咬住 | 结果 |
| --- | --- | --- | --- |
| C-01 | 遗漏 `deviation`（`P = R + O`） | `camera-path-roles` V-02 | **KILLED**（新增失败 2） |
| C-02 | 用全局峰值需求当成逐点速度上限（整段按峰值限速） | `camera-motion-plan` 逐点预算 | **KILLED**（新增失败 1） |
| C-03 | 删除最终可行性确认（永远 `FEASIBLE`） | `camera-motion-plan` 截断必须报 `INFEASIBLE` | **KILLED**（新增失败 2） |
| C-04 | 用错误配置版本（计划退回默认常量，忽略装载的配置） | `camera-param-freeze` B-04 | **KILLED**（新增失败 1） |
| C-05 | 恢复末端前视退化（段尾不混向构图点） | `camera-arrival-settle` 退化帧 = 0 | **KILLED**（新增失败 1） |
| C-06 | 恢复预算外强制补转（融合在 `raw=1` 才结束） | `camera-arrival-settle` 末帧残差 | **KILLED**（新增失败 2） |
| C-07 | 浏览器分析器过滤抵达帧 | 无自动化用例 ⇒ **预期 SURVIVED** | **SURVIVED**（如实记为缺口，未伪造） |
| C-08 | 把引擎步长写成常数 `1/60` | `camera-irregular-step` 步长钉死 | **KILLED**（新增失败 1） |

B 阶段的 19 枚有效探针**全部保留**并继续执行（同一脚本、同一份基线）。完整结果见 `docs/evidence/m01-camera-03/c/probes/summary.json` 与 `table.md`。

---

## 12. 未关闭项与产品决策清单

### 12.1 未关闭项

| 编号 | 内容 | 为什么不关闭 |
| --- | --- | --- |
| `C00-1a` | `PathPlan.leg` 仍持 `OrbitLeg` 引用（未冻结） | 跨层契约变更，超出本阶段授权 |
| `C00-4a` | 浏览器分析器未把抵达/切段/改道边界帧提升为独立类别 | 需与真实浏览器复采一起提交 |
| `C00-5a` | `CameraComparison` 09 改道的对照条件未改 | 属于 D/E 的对照界面决策 |
| `C04-b` | `courage→guardian` 中段「视线落点-镜头」最小距离 0.0962 u | 余量偏小，取决于构图偏移（产品参数） |
| `C-07` | 浏览器脚本没有自动化用例 | 探针如实 `SURVIVED` |
| `#14` | 加速度收敛 | 需先降速（§5.5） |

### 12.2 需要用户裁决的产品参数

1. **单段时长上限**：现在 `min(2.5×base, 8 s)`。下界需求最大 8.54 s；上界（待修量测）最大 113 s。
2. **`V_max`（镜头绝对速度上限）**：`#12` 一直是 `POLICY_PENDING`。逐点降速后直道会跑到 `V_max`。
3. **`steepest` 量测契约**：是否允许把「32 点最陡一步 × 32」换成「逐点积分 + 峰值」？这是本阶段唯一挡在「单值可行性」前面的东西。
4. **可见星轨折角半径 0.29**：B 阶段禁止改；它决定 `|dθ/ds|` 峰值。
5. **前视弦角上限 22°**：放宽可换来平滑，代价是斜视 60°+。

### 12.3 安全边界（沿用声明）

- `S01-B` **继续为独立未关闭任务**（`.canary-tmp` 未被 `.gitignore` 覆盖）。
- 旧 Canary **禁止执行**。
- 凭据轮换仍标 **`USER_ACTION_UNCONFIRMED`**。
- 本阶段未读取、未输出任何真实凭据；证据里不含原始环境变量。
- **摄像机研发完成 ≠ 安全闭环完成。**

---

## 13. 结束状态

**`CAMERA_03_C_BLOCKED`。**

理由（按任务书 §13 的两条判据）：

1. **仍存在不可解释的真实运动缺陷**：`#14` 的峰值是 `v²κ` 的真实向心加速度（10³ 量级），但它的**成因分解**里还有一项没有独立数值证据——起步阶段伴轨横向收拢速度（`departure→encounter` 峰值 36 u/s，是参考速的 3.2 倍）。这条要么改 `edge` 窗口的几何语义（改所有 42 条腿的位姿基线），要么进入速度规划（要 `V_max`）。两者都需要授权。
2. **必须由用户决定的产品约束冲突**：`#3/#4/#5/#8` 的 25/21/23/9 条失败全部落在「时长天花板」上，而天花板该放多宽取决于 §12.2 的 5 个参数。在没有这些参数之前，任何「让它变绿」的做法都只能是擅自改产品观感或放宽断言——两者都被明令禁止。

已授权的 C04 契约（末端前视退化、抵达硬转、预算外补转）**获得实际验收证据**：`#7` 与 `#15` 42/42，探针 C-05/C-06 咬住。

---

## 14. 门禁与 CI

| 门禁 | 退出码 | 证据文件 |
| --- | --- | --- |
| 类型检查 `tsconfig.json` | **0** | `gates/typecheck-app.txt` |
| 类型检查 `tsconfig.node.json` | **0** | `gates/typecheck-node.txt` |
| ESLint（全仓） | **0** | `gates/eslint.txt` |
| 证据安全检查 `npm run evidence:check` | **0** | `gates/evidence-check.txt` |
| 生产构建 `npm run build`（**独立执行**） | **0** | `gates/build.txt` |
| `git diff --check` | **0** | `gates/git-diff-check.txt` |

套件：**26 个 / 320 用例 / 279 通过 / 41 失败**。41 条失败**全部**来自 `camera-leg-matrix`
（`#3` 25 + `#4` 21 + `#5` 23 + `#8` 9 + `#14` 41，同一条腿可命中多条），
即 `#7` 与 `#15` **再无失败**。采集器判「不一致套件：无」「失败门禁：无」。

真实 CI：本阶段分支推送后由 GitHub Actions 触发（结果见 §14.1）。

### 14.1 真实 CI

| 项 | 值 |
| --- | --- |
| Workflow Run（证据提交 `443d4ee`） | **#44** / `48205791916` |
| Workflow Run（交付说明提交 `9fe77e0`，远端 tip） | **#45** / `48206046239` |
| 事件 / 分支 | `push` / `fix/m01-camera-03-c-motion-planning` |
| 结论 | 两次均 `failure`（**预期**），形态完全一致 |
| 步骤 | 类型检查 `success` · ESLint `success` · 证据安全检查 `success` · **Vitest `failure`** · 生产构建 `skipped` · Playwright `skipped` |

CI 的既有契约是「预期红即短路」：Vitest 失败 ⇒ 生产构建与 Playwright 标 `skipped`。
本阶段**没有**修改 CI 去伪造成功；生产构建按门禁表**独立执行**并入库（`gates/build.txt`，退出 0）。
CI 里的 Vitest 失败**只有** `camera-leg-matrix` 这一批（§10.2），与本地一致。

**不自我递归**：本报告所在提交（同样是 docs-only）不会再有「回填它的 Run 号」的第四次提交。
规则与 B 阶段相同：交付说明提交的 Run 记录到本节就为止，下一阶段从远端 tip 起算。

---

## 15. 证据与哈希

### 15.1 证据目录

`docs/evidence/m01-camera-03/c/`：

| 路径 | 内容 |
| --- | --- |
| `manifest.json` | 一次运行的完整账本（SHA / 套件 / 门禁 / 指纹 / **42 腿计划账本** / `POLICY_PENDING` 清单） |
| `raw/<suite>.data.json / .report.json` | 每个套件的原始数据集与 JSON 报告 |
| `stdout/<suite>.txt` | 每个套件的完整 stdout / stderr |
| `gates/<gate>.txt` | 六道门禁的完整输出与退出码 |
| `probes/` | 36 枚变异探针（`summary.json`、`table.md`、单枚 JSON 与 stdout） |
| `hashes.txt` / `hashes-all.txt` | 全部产物的 SHA-256（**269 行**） |

### 15.2 交付坐标

| 项 | 值 |
| --- | --- |
| 分支 | `fix/m01-camera-03-c-motion-planning` |
| 固定父提交 | `9c3654834ed0602df075d47c55e5cbcead175088` |
| 实现提交 | `6e9767d45f5577329a4c6eecf7d393b6a1567e4e` |
| ESLint 修复提交（当前 HEAD） | `b607c07307822219e6a9bf49b02a53c3b09a72f3` |
| 证据采集时的 HEAD | `b607c07`（工作区脏：证据目录尚未提交——与 A/B 同一流程） |
| 证据提交 | `443d4eea945f176cd2fed390df299f8fb1e86872`（`docs/evidence/m01-camera-03/c/`） |
| `main` | `e7193fc2c90cdd343f7911723cf5e3f55c428998`（未动） |
| 探针 | 36 枚 / 生产变异 26 枚 / **KILLED 22、SURVIVED 4**（`M-05 M-17 M-21 C-07`，均为既有或已声明的缺口） |
| 远端分支 tip | `443d4ee`（`git ls-remote` 复核） |
| CI | Run **#44 / `48205791916`**，`failure`（预期，见 §14.1） |

### 15.3 证据可复核的最小路径

```
node scripts/m01c3c-evidence.mjs          # 26 套件 + 6 门禁 + 42 腿账本 → manifest.json
node scripts/m01c3-mutation-probes.mjs    # 36 枚探针 → probes/summary.json
M01C3_PROBE_OUT=docs/evidence/m01-camera-03/c/probes \
  node scripts/m01c3-mutation-probes.mjs
```

`hashes-all.txt` 里每一行都能对到文件；`manifest.json` 的 `provenance.testedCommit`
是采集时的 HEAD，证据提交本身由本节给出。
