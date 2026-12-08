# M01-CAMERA-03-B｜连续伴轨几何、节点衔接与计划冻结

执行分支 `fix/m01-camera-03-b-continuous-path`，父提交 `af279bbac674edd4cc456fb1a605554c50b8ebbe`
（`fix/m01-camera-03-a-path-evaluation` 的 tip），`main` 保持 `e7193fc2c90cdd343f7911723cf5e3f55c428998`。

状态：**CAMERA_03_B_READY_FOR_INDEPENDENT_REVIEW**

---

## 1. 执行前核验

| 项 | 核验方式 | 结果 |
| --- | --- | --- |
| HEAD | `git rev-parse HEAD` | `af279bb…`（= 固定父提交） |
| 分支 | `git rev-parse --abbrev-ref HEAD` | `fix/m01-camera-03-a-path-evaluation` |
| 工作区 | `git status --porcelain` | 空（干净） |
| 父提交存在 | `git cat-file -t af279bb…` | `commit` |
| 远端父分支 | `git ls-remote --heads git@github.com:…` | `af279bb…`（与本地一致） |
| 远端 `main` | 同上 | `e7193fc…`（与本地一致） |
| B 分支此前是否存在 | 同上 | 不存在（本次新建） |
| A 阶段证据 | `hashes-all.txt` 逐文件复核 | 192 文件，**0 处不符** |
| RED 历史证据 | 文件计数 | 161 文件，本阶段**未改动**（`git diff --name-only b656430 HEAD -- docs/evidence/m01-camera-03/red` = 0） |

新分支 `fix/m01-camera-03-b-continuous-path` 从 `af279bb` 直接创建，未改写 A / RED 分支，未合并 `main`。

---

## 2. 文件级架构与实际变更

### 2.1 新增模块

| 文件 | 职责 |
| --- | --- |
| `src/engine/camera/CameraPathPlan.ts` | **不可变路径计划**（B01）：航段身份 / 起点位姿 / 终点构图 / 伴轨配置**值** / 起点偏离 / 内部节点与锚定偏移 / 策略身份 / 配置版本。`Object.freeze` 深冻结，飞行中只读。 |
| `tests/engine/declared-geometry-changes.ts` | B03 的**已声明几何变更清单**（12 条必须逐位不变 / 30 条必须改变 / 6.5 u 包络）。 |
| `tests/engine/camera-pose-completeness.test.ts` | B00-3 完整姿态基线（86 例）。 |
| `tests/engine/camera-leg-speed.test.ts` | B00-2 跨段速度量测（4 例）。 |
| `tests/engine/camera-path-roles.test.ts` | B00-1 路径角色（6 例）。 |
| `tests/engine/camera-continuity-acceptance.test.ts` | B04 几何连续性验收（7 例，四条与时间步无关的判据）。 |
| `tests/engine/camera-path-switching.test.ts` | B05 正反向与改道（7 例）。 |
| `scripts/m01c3b-evidence.mjs` | B 阶段证据采集器（21 套件 + 6 门禁，含**独立生产构建**）。 |
| `tests/fixtures/m01-camera-03b-pose-baseline.json` | 父提交上的完整位姿基线（42 腿 × 60/30 fps）。 |

### 2.2 调用链对照（改前 → 改后）

```text
【位置】改前
  CameraMotion.update
    → evaluatePathInto(path, sampler, leg, eased, deviation, JOIN)      // 位置
    → 但 sampler.sample() 读的是 sampler.tuning（舞台刚装进去的那份）

【位置】改后
  CameraMotion.travelOrbit
    → createPathPlan({ … companion（值）, nodes（内部节点 + 锚定偏移）, policy, revision })
       → Object.freeze  → this.plan
  CameraMotion.update
    → evaluatePathInto(path, sampler, leg, eased, deviation, JOIN, this.plannedTuning)
       → OrbitSampler.sample(leg, q, plannedTuning)
          → 中段形态（tuning 冻结值）
          → 内部节点锚定（权重归一化凸组合）
          → 首尾锚定（startWeight / endWeight）
```

```text
【需求角速度】改前
  requiredRateAt(…, t /* 多段累计或基础时长 */, null /* 无 deviation */)

【需求角速度】改后（A04 已修时间基准，B00-1 补 deviation）
  requiredRateAt(…, raw /* 本段归一化进度 */, plannedDuration /* 本段实际时长 */,
                 plannedTuning /* 本段冻结配置 */, legRun.deviation /* 满额 D */)
```

```text
【配置身份】改前
  setCameraTuning(t) → this.tuning = t; motion.setTuning(t); sampler.setTuning(t); tracker.install(t)
  （四者共享**同一个引用**，且 install 之后仍可被外部改写）

【配置身份】改后
  setCameraTuning(t) → tracker.install(t)  // 深冻结拷贝 + 新版本号
                     → this.tuning = 冻结拷贝 → motion / sampler 收到同一份冻结拷贝
  CameraMotion.travelOrbit → plannedTuning = 冻结拷贝（本段唯一真值来源）
```

### 2.3 生产行为变更清单（**只有这些**）

1. **伴轨偏移方向策略**：内部节点附近收敛到停靠几何（`COMPANION_NODE_ANCHOR_WINDOW = 18`）。
2. **参数生命周期**：除 `fov` 外，参数表的 `rebuild` 由 `live` 改为 `segment`（前视 / 限速 / 伴轨 / 时长类）。
3. **飞行中读数来源**：改参数不再影响当前航段的几何、前视、限速与时间映射。

**未改**：星星坐标、可见星轨、访问顺序、停靠构图（终点机位定义）、`maxTurnRate` / `cruiseSpeed` /
`maxDuration` / `arrivalDistance` / `arrivalRise` / `companion.*` 的**数值**、42 条观感判据、`speedShaping` 默认值。

---

## 3. 量测一致性证据

### 3.1 三条路径分开（B00-1）

| 判据 | 实测 |
| --- | --- |
| 零偏离时 `reference` 与 `planned` 逐位相同 | 差值 **0**（200 个采样点） |
| 起点偏离 6.87 u 时，窗口内两路分开、窗口外**逐位**重合 | `maxBeyondWindow = 0`，衰减单调 |
| `peakSpeedOf(deviation=∅) === peakSpeedOf(null)` | 逐位相等（默认行为不变） |
| 需求角速度按规划路径重算 | 契约层与实现**逐帧零偏差**（`worstDemandGap = 0`，1083 帧 6 段） |

`V-03b` 一处反直觉事实：偏离**不一定**让路径更长。实测改道段（1.5 u 的抬升、0.45 窗口）路径**短了 0.34 u**——
抬高的起点在那条弯上相当于抄近道。判据因此只判「偏离真的改变了路径」，不预设方向。

### 3.2 跨段速度（B00-2，修掉一个真实量测 bug）

旧口径 `|Δeased| × Σ所有段弧长 / dt` 在**段切换帧**上会算出 `Σarc/dt`：`eased` 每段从 0 到 1，跨段相减差一整段。

| 场景 | 旧口径 | 新口径（按段） | 物理口径 `‖ΔR‖/dt` |
| --- | --- | --- | --- |
| 单段 `guardian→wish` | 25.376 | 25.376（逐位相同） | 25.221 |
| 两段（14.17 + 66.80 u） | **4858**（92× 假峰） | 52.79 | 52.81 |
| 六段连续穿越 | **8935** | 45.85 | — |

段切换那一帧的位移实测 **0**（两段的首尾都在同一节点、ease 两端速度为零），所以「跨段」不是跳变，只是不该被算成速度。

### 3.3 完整姿态基线（B00-3）

在父提交 `af279bb` 上捕获：42 条航段 × 60/30 fps 的完整位姿指纹（`tActual / localT / raw / eased / position /
quaternion / lookTarget / legIndex`）+ 每条腿 8 个锚点数值。

旧夹具（`camera-pose-baseline.json`，`e934103`）只捕获 8 个**输入**量，「朝向没变」是一条**推论**；
这一份是**实测**四元数。

B03 之后的两段式结论：

| 组 | 条数 | 判据 | 实测 |
| --- | --- | --- | --- |
| 无内部节点 | 12 | 完整位姿指纹逐位相同 | 12/12 通过 |
| 有内部节点 | 30 | 必须改变 + 位置偏差 ≤ 6.5 u | 30/30 改变，最大 **6.211 u** |
| 交叉检查 | 42 | 「改变了但无内部节点」= 空 | **空**（改动严格局部） |

---

## 4. 变异探针（28 枚）

`docs/evidence/m01-camera-03/b/probes/summary.json`，**全部 `restored = true`**。

| 状态 | 数量 |
| --- | --- |
| `KILLED` | **19**（生产变异 19/19 全咬住） |
| `SURVIVED` | **0** |
| `PATCH_MISS` | **0** |
| `CONFIG_EXPERIMENT` | 2（M-01b / M-01c，不计入） |
| `NOT_APPLICABLE` | 3（M-02 / M-06 / M-12） |
| `NO_OP` | 2（M-10 / M-15） |
| `DEFERRED_TO_GREEN` | 1（M-13，S01-B 凭据隔离） |
| `POLICY_PENDING` | 1（M-16，`MIN_CHORD_ARC` 属 P4） |

**本阶段新增两枚，直接针对本次修复**：

| 探针 | 注入 | 新失败 | 结论 |
| --- | --- | --- | --- |
| **M-24** | `update` 里把 `plannedTuning` 换回 `this.tuning`（参数重新污染当前计划） | 1 | `camera-param-freeze` 的 **B-04 变红**（本段位姿不再与对照逐位相同） |
| **M-25** | 锚定窗口置 1e-9（恢复 G0：偏移恒贴瞬时切向） | **65** | `camera-node-jump` **J-01**、`camera-continuity-acceptance` **A-04**、`camera-pose-completeness` 同时变红 |

M-24 / M-25 的方向性很关键：它们证明「修好的东西能被恢复旧缺陷检出」，而不是「测试跟着实现改」。

**M-01 从 `PATCH_MISS` 恢复为 `KILLED`**：B02 把 `buildSpeedProfile(...)` 的第四参从 `this.tuning` 改成
`this.plannedTuning`，补丁锚点随目标搬家；重定位后咬住 1 条（映射不再被构造）。

M-11（采样掺入 `performance.now()`）本轮只咬出 13 条（A 阶段 43 条）：位姿指纹套件从「42 条八元组」
扩到「84 条完整位姿 + 8 锚点 × 42」，注入后**先**在完整位姿套件里炸，断言数量因而不是同一批。

---

## 5. 候选方案比较（B03 的核心）

### 5.1 先把成因量清楚

- 节点处切向**是连续的**：`fortune` 附近 ±1e-6（约 1.5e-4 世界单位）内夹角 **0.037°**，±2.4e-3 处 69.8°。
- 但折角极锐：`fortune` 在 ±12 世界单位内累计转向 **157°**，折角半径 **0.29**（`CameraMotion` 注释里的
  「0.34」是同一量级）。
- 伴轨偏移模长 3.2，方向恒等于瞬时切向 ⇒ 一帧之内偏移转过约 60°，单帧位移 **3.45 u**（同段中位步长 0.073，**47×**）。

**结论：J-01 不是「位置断裂」，而是「刚性偏移绕 0.29 半径折角公转」的速度尖峰。** 用帧率检验进一步佐证：
`maxStep × fps` 在 30–480 fps 下是常数（29.77 → 29.93，spread **0.53%**），即路径 Lipschitz 连续，没有固定断口。

### 5.2 四种方案实测

判据统一为「最大单帧位移 ÷ 同段中位步长」（J-01 的尺子，60 fps，三条历史夹具腿）。

| 方案 | 机制 | `guardian→wish` | `departure→guardian` | `courage→guardian` | 代价 |
| --- | --- | --- | --- | --- | --- |
| **G0** | 偏移恒贴瞬时切向（现状） | **47.15** | **30.76** | 2.41 | 尖峰 |
| **G1-a** | 弦方向窗口（2–20 u）取代切向 | 24.2 → 13.1 → **9.3** | 19.9 → 10.6 → 9.7 | 2.4–2.7 | **仍 > 8**（对圆弧型折角几乎不减速） |
| **G1-b** | 限曲率标架（跟踪器，`R_min` 4–16 u） | **5.1–9.1** ✓ | 3.3–7.8 ✓ | 2.4–3.2 | 标架滞后 **90–117°**，镜头偏离原几何最多 **5.7–9.3 u** |
| **G2** | 节点锚定：偏移收敛到该节点停靠几何（8–24 u） | 8.8 → 7.4 → **6.6** ✓ | 7.6 → 6.4 → 5.9 ✓ | 2.41（不变） | 节点附近偏移从 3.2 拉到 **7.25**（最大路径偏差 6.21 u） |
| **G3** | `splitLegAtNodes` 切段 | **6.27** ✓ | 7.18 ✓ | 6.48 ✓ | 每段各自时长预算与**抵达构图**（等于在每个中途星"到站"）、总时长 +2 s 量级、需在舞台层屏蔽重复抵达事件 |

### 5.3 为什么采用 G2

1. **只有 G1-b / G2 / G3 能把 47× 压到 8× 以下**。G1-a 的上限卡在 9.3：弦方向对圆弧折角的曲率几乎不改变。
2. **G1-b 的代价不透明**：100° 的标架滞后意味着「后撤方向」不再是运动反方向——它不是一个可解释的
   产品语义，而是一个滤波器状态。B06 要求不引入未授权的策略。
3. **G3 是一次产品决策**（每个中途节点变成"到站"，时长预算重算），本阶段无权拍板（B03 原文：
   「不得未经比较就把 G3 接入生产作为唯一正式方案」）。
4. **G2 的语义是产品已有的**：停靠偏移（`−travel·arrivalDistance + UP·arrivalRise`）本来就是每个节点
   都有的几何；让镜头"飞过一颗星时走这颗星的停靠偏移"是既有视觉语言的延伸，不引入新概念。
5. **G2 只改方向、不改幅度定义**：中段形态（2.6 / 0.5 / 2.2）与端点形态（7.2 / 0.85）的**数值一个没动**。

### 5.4 锚定窗口的取舍（G2 的唯一参数）

| 窗口（世界单位） | 最差腿比值（全 42 条） | 判定 |
| --- | --- | --- |
| 6 | 11.3 | ✗ |
| 8 | 8.8 | ✗ |
| 12 | 7.42（`guardian→wish`） | ✓（但另一条腿 **8.13 ✗**） |
| 14 | — | ✗（`courage→encounter` 8.13） |
| 16 | 7.61 | ✓（余量 5%） |
| **18** | **7.37** | ✓（余量 8%） |
| 24 | 5.9 | ✓（但中段形态被压成"沿直线平移"） |

取 **18**：它把全部 42 条压到 7.37 以内，同时保留中段伴轨形态。**代价如实记在这里**：本路线节点间距
16–24 u，18 的窗口意味着**中段也常被锚定**——典型偏移从 3.2 长到约 5.4，节点附近到 7.25。
这是「折角不再尖峰」的对价，不是 bug；若将来放开 8× 判据或平滑可见星轨（两者都不在本阶段授权内），
窗口可以缩小。

---

## 6. 历史 RED 与当前差异

### 6.1 44 条红 → 42 条红，每一条的变化都有解释

| 套件 | RED | 现在 | 解释 |
| --- | --- | --- | --- |
| `camera-leg-matrix` | 42 | **42** | B06 明令本阶段**不得关闭**观感判据。数值有变化（见 6.2），红/绿不变 |
| `camera-param-freeze` B-03 | 1 | **0（绿）** | 参数冻结修好：`dt=0` 时改伴轨参数，位置位移 **0**（RED 阶段是 3.19） |
| `camera-node-jump` J-01 | 1 | **0（绿）** | 节点锚定：47.15 → **6.08** |

### 6.2 42 条观感判据的数值变化（只记录，不判红）

`camera-history-baseline` 的 378 格数值对账：**29 格变好 / 340 格不变 / 9 格变差（已声明）**。

9 格变差全部写进 `DECLARED_CHANGES`，每格带**上界**（`maxRelative`）：最坏是 `L41 introResidualDeg`
7.33° → 8.22°（相对 +12.2%，绝对 +0.89°）。判据要求「已声明 **且** 未超界 **且** 真的发生」三条同时成立，
所以声明不是永久豁免。

### 6.3 一处结论反转（必须记录）

A 阶段 `camera-speed-shaping` T-03 的结论是「开启曲率自适应后视线误差与峰速**都**变好」。B03 之后：

| 量 | 结果 |
| --- | --- |
| 巡航视线误差峰改善 | **31 / 42** 条改善，9 条变差，2 条不变 |
| 峰速上升 | **31 / 42** 条 |
| 时长变化 | 11 / 42 条 |

原因是速度映射当初是**对着未锚定的几何**标定的：折角处的需求分布变了，`w(s)` 的密度就不再对准真正需要时间的位置。
`speedShaping` 默认仍是 **0**（B06 / A05 都要求如此），「该不该开、开多大」是 P 待定决策，本阶段不关闭。

同时 `CameraComparison` 的「A 方案四项判据全部达标」也不再成立：08 / 09 的**视线三项现在达标**
（25.2° / 20.5°，均值 13.9° / 11.4°，超 40° 持续 0），唯一不达标的是**逐帧峰速不超过基线**——
这正是 A 阶段记下的 F02（采样峰 vs 逐帧峰）缺口，仍未关闭。

---

## 7. 测试与 CI

### 7.1 套件（21 个，全部独立运行）

| 结果 | 数量 |
| --- | --- |
| 总用例 | **880**（全量 `vitest run`） |
| 通过 | **838** |
| 失败 | **42**（`camera-leg-matrix`，B06 明令保留） |

B 阶段新增 5 个套件、**+31 例**：`camera-leg-speed` 4 / `camera-path-roles` 6 / `camera-pose-completeness` 86 /
`camera-continuity-acceptance` 7 / `camera-path-switching` 7。

### 7.2 门禁

| 门禁 | 退出码 |
| --- | --- |
| `tsc -p tsconfig.json` | 0 |
| `tsc -p tsconfig.node.json` | 0 |
| `eslint .` | 0 |
| `npm run evidence:check` | 0 |
| `npm run build`（**本次入库**，含 stdout/stderr） | 0 |
| `git diff --check` | 0 |

### 7.3 B04 连续性验收（四条与时间步无关的判据）

| 判据 | 实测 |
| --- | --- |
| 节点左右极限（70 处穿越） | δ 缩小 10 倍，两侧差**恰好**缩小 10 倍（0.0041 → 0.00041 → 0.000041） |
| `maxStep × fps`（30–480 fps） | 29.77 / 29.79 / 29.85 / 29.90 / 29.93（spread **0.53%**） |
| 不规则步长（含 0.1 s 夹紧） | 最大/中位 = **1.34**（不出现孤立尖峰） |
| 位移方向连续性 | 111.4° → 78.5° → 47.1°（帧率 ×4，转角 ÷2.4） |

**位移方向的绝对转角仍然很大**（60 fps 时 111°）：那是可见星轨在 `eternity` 处半径 0.29 的**几何事实**，
任何贴着它走的镜头都会在折角上快速改向。本阶段不改可见星轨（B03 原文），所以只判「随帧率收敛」，
不判「转角够小」——把后者写成门禁等于要求改变可见轨道。

### 7.4 真实浏览器位姿（A08 口径，6 个镜头）

`CAMERA_POSES=1` + `video: 'off'`，1280×720，`docs/evidence/m01-camera-03/b/browser/`：

| 项 | 结果 |
| --- | --- |
| `collectionStatus` | **ok**（6/6 镜头到齐，无缺失/未分析；采样与引擎**同步**：覆盖 1.0、重复帧 0、漏帧 0） |
| `behaviorStatus` | 无 `failures`；`findings` 见下 |
| 暂停冻结 | 23 帧 / 9 帧：位置漂移 **0**、四元数漂移 **0°**、`frameDelta` 与 `motionDelta` 全 0 |
| 恢复首帧 | jump 0.000215 / 0.000206（常规步长 0.0005 / 0.0008 倍），转角 0.084°（预算 6.34°） |
| 直飞 vs 改道 | 航段序列不同（改道真改了）；起点同源差 0.0017 u；抵达残差 0.0083° vs 0.2341° |
| 停止后重开 | `atStop = later = 14`，重开从 1 帧起 |
| 角速度预算 | `maxBudgetRatio = 1.00`（逐帧转角恰好压在 ω·Δt） |

**`verdict = PASS` 的含义（按 A08 拆开读）**：采集完整 **且** 行为判据无失败项。
它**不**等于「五组运镜全部正常」——`findings` 仍然记录：改道那一枪的抵达残差 0.234°（直飞 0.008°），
以及可见星轨折角处 7.9°/帧 的方向变化（§7.3）。

### 7.5 B05 切换与接轨

| 判据 | 实测 |
| --- | --- |
| 正反向同段都连续、方向相反 | 6.80 / 2.73；同 u 处方向点积 **-0.982** |
| 暂停后改道：切换帧位移 | **0**；新计划起点 = 交付位姿（差 0） |
| 连续改目标 3 次 | 每次起点差 0，计划代数 1→4 |
| 首次入场改道 | 新引导线起点 = 当前位姿（距全景机位 14.45 u） |
| 距节点 0.95 u 处改道 | 起点差 0，接轨偏差非零，只抵达 1 次 |
| 穿越 5 个内部节点 | `arrived` 只触发 **1** 次（终点），进度到 1 |

---

## 8. 首次失败与修复记录（本轮踩到的坑）

1. **弦方向窗口救不了圆弧折角**：G1-a 最低只到 9.3，因为弦方向对**圆弧**的曲率不变（只对"尖点"有平滑作用）。
   差点把它当"够用了"——是 42 条腿的普查把它否掉的。
2. **等曲率跟踪器的滞后被低估**：`R_min = 10` 时滞后 103°，镜头偏离原几何 5.7 u。这个代价没法在
   「伴轨几何不变」的前提下解释，于是放弃 G1-b。
3. **锚定窗口 14 在别的腿上越界**：`guardian→wish` 7.42 通过，但 `courage→encounter` **8.13**。
   「用一条腿调参」的典型翻车，改判 42 条后取 18。
4. **A-06 用 ω 当几何预算**：把「位移方向转角」和「镜头朝向转角」混成一个量，得到 3152 帧假红。
   两者不是一回事：镜头可以横移而不转头。
5. **A-06 的 `Vector3.sub` 就地改写**：`b.sub(a)` 之后再 `c.sub(b)` 用的是被改过的 `b`，
   于是「176° 且不随帧率下降」——看着像固定断口，其实是测试自己写错。
6. **速度比值被起步帧污染**：起步位置是 `O(raw³)`，进度在走、位置几乎不动，把这些帧算进中位数会把
   中位数压到 2e-3，比值变成 22–31 倍的假尖峰。门限改为「步长 > 1e-3」。
7. **路径长度方向先验错**：以为「加偏离一定更长」，实测改道段**短了 0.34 u**（抬高的起点在那条弯上抄了近道）。
8. **`resolveStart` 需要位置+四元数同时给**：只给 `startPosition` 会静默退回停靠位，
   于是「改道偏差」被读成 0。
9. **`createRig` 的时长正对照选错腿**：`departure→guardian` 已被 8 s 天花板夹住，`maxTurnRate` 再收紧
   时长也不变，正对照假报"不敏感"。改用未夹住的 `departure→encounter`。
10. **M-01 因目标搬家变成 `PATCH_MISS`**：B02 改了 `buildSpeedProfile` 的入参，补丁锚点失效。重定位后恢复 `KILLED`。
11. **`CameraMotion` 的 `plan` 字段只写不读**：getter 插入位置没命中，`tsc` 的 `noUnusedLocals` 抓住它。
12. **`OrbitSampler` 的抵达机位缓存只按 leg**：B02 之后同一段 leg 会有两份参数，缓存必须按 `(leg, 参数身份)` 键。

---

## 9. 未解决问题与 CAMERA-03-C 建议边界

| 编号 | 内容 | 归属 |
| --- | --- | --- |
| F02 | 速度预算的最终确认：`resolveWindows` 用 96 点**采样峰**，交付判据用**逐帧峰**；`CameraComparison` 里 08/09 只差这一项 | 需 P 授权（V_max / ρ），C 阶段前置 |
| 42 腿观感 | 朝向与抵达判据全红（本阶段不动） | C / GREEN |
| `speedShaping` | B03 之后效果混合（31 改善 / 9 变差 / 31 峰速上升），默认仍为 0，需要重新标定 | P 待定，C 或后续 |
| 可见星轨折角 | 半径 0.29 的尖角是"转角 111°/帧"的根因；若允许改可见轨形，锚定窗口可显著缩小 | 需产品决策（B03 禁止本阶段改） |
| 中段偏移变长 | 3.2 → 典型 5.4 / 节点 7.25，是锚定的对价 | 建议 C 阶段与视觉方案一并复核 |
| S01-B | `.canary-tmp` 未被 `.gitignore` 覆盖，凭据隔离未闭合 | **独立安全任务，仍未关闭**；凭据轮换 `USER_ACTION_UNCONFIRMED` |
| V-03 | `getOrbitSnapshot().tuning` 已报真值，但 `desired/pending/effective` 的**过渡策略**（冻结方式、Camera Lab UI）未定 | C 或 UI 阶段 |

**CAMERA-03-C 建议边界**：只做「观感判据与速度包络」的决策与实施（F02 + 42 腿），不改伴轨锚定窗口与
可见星轨；S01-B 仍走独立安全任务，不与运动算法合并关闭。

---

## 10. 交付信息

| 项 | 值 |
| --- | --- |
| 分支 | `fix/m01-camera-03-b-continuous-path` |
| 父提交 | `af279bbac674edd4cc456fb1a605554c50b8ebbe` |
| B00 检查点 | `ce9396a`（基础契约收口，独立提交） |
| B01–B05 实现 | `ba79b68` |
| 报告与采集器 | `4c54531` |
| 证据提交（远端 tip） | **`a6b7a9d5dd8315eccc2a5b5b5b54dd8bd4dfe3fe`** |
| `main` | `e7193fc2c90cdd343f7911723cf5e3f55c428998`（本地与远端一致，**未动**） |
| 源码差异（`af279bb..ba79b68`） | 28 文件 `+11213 / −238` |
| 报告差异（`ba79b68..4c54531`） | 5 文件 `+762 / −8` |
| 证据差异（`4c54531..a6b7a9d`） | 225 文件 `+101266 / −11`，全部在 `docs/evidence/m01-camera-03/b/` |
| 合计（`af279bb..a6b7a9d`） | 255 文件 `+113230 / −246` |
| RED / A 证据 | 改动文件数 **0 / 0**（`git diff --name-only` 逐目录核对） |

哈希：`docs/evidence/m01-camera-03/b/hashes-all.txt` **224 行**（225 文件，去掉自身）。
复核：`cd docs/evidence/m01-camera-03/b && while read h f; do [ "$(sha256sum "$f"|cut -d' ' -f1)" = "$h" ] || echo MISS $f; done < hashes-all.txt`

## 11. 真实 CI

| 项 | 值 |
| --- | --- |
| Run | **#42 / `48109362941`** |
| 提交 | `a6b7a9d`（证据提交 = 远端 tip） |
| 结论 | **`failure`（预期）** |
| 逐步 | 安装依赖 `success` / 类型检查 `success` / ESLint `success` / 证据安全检查 `success` / **Vitest `failure`** / 生产构建 `skipped` / Playwright `skipped` |

形态与 A 阶段（Run #39 / #40）**完全一致**：Vitest 红来自 `camera-leg-matrix` 的 42 条观感判据
（B06 明令本阶段不得关闭），构建与 Playwright 按既有短路契约跳过。**没有**关断言、跳测试、
改 CI 或删用例来制造通过。生产构建已在本地独立执行并入库（`gates/build.txt`，退出码 0）。
