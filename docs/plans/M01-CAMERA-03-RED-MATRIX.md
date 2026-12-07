# M01-CAMERA-03-RED · 文件级红测矩阵

**状态：设计，未运行。**

本文所有「旧实现预期失败原因」都来自**源码阅读 + 已有证据**，
不是运行结果。本轮没有新增或执行任何测试，因此**没有任何一条 RED 被复现**。
CAMERA-03 实现阶段的第一步就是逐组跑出真实红，并把真实输出贴进
`docs/evidence/m01-camera-03/`；届时若某条「预期红」实际是绿，
要在这里如实改判，不许改判据。

- 基线：`b4b587e`（`src/**` 与本文所有行号对应这个提交）
- 参照：`docs/plans/M01-CAMERA-03-PRE.md`（契约与候选方案）

---

## 0. 矩阵的三个层次

| 层 | 目的 | 判据类型 |
| --- | --- | --- |
| L1 引擎（vitest，`tests/engine/**`） | 证明**运动本身**满足契约 | 逐帧数值断言 |
| L2 浏览器（Playwright，`tests/e2e/**`） | 证明**产品真的这么跑** | 快照指标 |
| L3 负对照 + 变异探针 | 证明**测试有判别力** | 故意写错必须红 |

**为什么负对照要单独列一层**：M01 的历史教训是「测试全绿但缺陷还在」——
因为夹具走了一条缺陷不经过的路径（`leg-resolution` 的手搓位姿落在金轨上，
恰好绕开伴轨偏移）。负对照的作用是**在测试内部制造那个缺陷**，
证明判据会抓住它。

---

## 1. 夹具：必须生产派生，不许手抄

今天的 `CameraComparison.test.ts:24-32` 把固定种子路线的七个坐标**手抄**成 `ROUTE`。
它和 `createJourneyOrder(20260421)` 之间没有任何契约：路线逻辑一改，测试继续
在旧航线上跑绿。

CAMERA-03 的夹具统一走：

```ts
// tests/fixtures/journey-orbit.ts（新增）
import { createJourneyOrder } from '@/features/journey/data/route';
import { getStarNode } from '@/features/journey/data/nodes';

export function anchorsForSeed(seed: number): OrbitAnchor[] {
  return createJourneyOrder(seed).map((id) => ({ id, position: getStarNode(id).position }));
}
```

- `eslint.config.js:109` 的 engine 边界规则只作用于 `src/engine/**`，`tests/` 不在其内，
  所以夹具可以 import `features/`。这不是绕过分层，而是**把唯一来源留在生产代码里**。
- 夹具同时导出 `orderForSeed(seed)`，矩阵用它判定每段的 `backward`。

**种子会改变曲线**：`JourneyStage.tsx:89` 的注释写明「访问顺序决定星轨形状」——
`createOrbitPlan` 的锚点顺序就是访问顺序。所以同一个有向对在不同种子下
**几何不同**（折角位置、`u`、弧长都变）。这一点决定了矩阵不能只跑一个种子。

---

## 2. R-01 · 42 种有向航段（L1，最大的一组）

### 2.1 枚举

种子 `20260421` 的访问顺序（`u` 递增）：
`departure(0) → encounter(1) → eternity(2) → wish(3) → fortune(4) → courage(5) → guardian(6)`。

任意两星构成一段轨段（`createOrbitLeg` 只在同星时返回 `null`），所以有向对 = 7×6 = **42**。

**列的定义**（先把口径写死，避免「拿端头折角当巡航折角」这种误判）：

- **弧长** = `Δu × 148.92`。与 `docs/evidence/m01-camera-02/data/curvature.json` 的
  相邻值逐个对上（14.2 / 52.4 / 14.4 / 33.6 / 16.8 / 17.5）——这一步是表格的可信度锚点。
- **途经** = 严格落在 `(uFrom, uTo)` 之间的节点。**只有它们在巡航窗口内**；
  端头的折角由出发 / 抵达融合负责（`intro` / `outro` 各自定时长）。
- **端头** = 出发节点与抵达节点的折角（度）。
- **预期受影响** = 结构性推断，不是实测。首次运行后**必须回填实测**；
  若与推断不符，改这一列，**不许改判据**。

| ID | 航段 | 方向 | 弧长 | 途经（在巡航窗口内） | 端头折角 | 预期受影响 |
| --- | --- | --- | --- | --- | --- | --- |
| L-01 | departure → encounter | 正 | 14.2 | — | 2.1→6.0 | 无（对照组） |
| L-02 | departure → eternity | 正 | 66.6 | encounter | 2.1→**98.4** | #7 风险（大端头，`ceiling=8` 应够） |
| L-03 | departure → wish | 正 | 81.0 | encounter, **eternity** | 2.1→9.9 | #3/#4/#5/#11 |
| L-04 | departure → fortune | 正 | 114.6 | encounter, **eternity**, wish | 2.1→**90.2** | #3/#4/#5/#11 |
| L-05 | departure → courage | 正 | 131.4 | 上述 + **fortune** | 2.1→34.0 | #3/#4/#5/#11 |
| L-06 | departure → guardian | 正 | 148.9 | 全部 5 个 | 2.1→1.7 | #3/#4/#5/#11；**#9 的 126 上界就落在这条** |
| L-07 | encounter → eternity | 正 | 52.4 | — | 6.0→**98.4** | #7 风险 |
| L-08 | encounter → wish | 正 | 66.8 | **eternity** | 6.0→9.9 | #3/#4/#5/#11 |
| L-09 | encounter → fortune | 正 | 100.5 | **eternity**, wish | 6.0→**90.2** | #3/#4/#5/#11 |
| L-10 | encounter → courage | 正 | 117.2 | 上述 + **fortune** | 6.0→34.0 | #3/#4/#5/#11 |
| L-11 | encounter → guardian | 正 | 134.7 | 4 个 | 6.0→1.7 | #3/#4/#5/#11 |
| L-12 | eternity → wish | 正 | 14.3 | — | **98.4**→9.9 | **#7 预期红**（短腿 + 大端头） |
| L-13 | eternity → fortune | 正 | 48.0 | wish | **98.4**→**90.2** | #11（两端都是急弯，但都不在巡航窗口） |
| L-14 | eternity → courage | 正 | 64.8 | wish, **fortune** | 98.4→34.0 | #3/#4/#5/#11 |
| L-15 | eternity → guardian | 正 | 82.3 | wish, fortune, courage | 98.4→1.7 | #3/#4/#5/#11 |
| L-16 | wish → fortune | 正 | 33.7 | — | 9.9→**90.2** | #7 风险 |
| L-17 | wish → courage | 正 | 50.4 | **fortune** | 9.9→34.0 | #3/#4/#5/#11 |
| L-18 | wish → guardian | 正 | 67.9 | fortune, courage | 9.9→1.7 | #3/#4/#5/#11 |
| L-19 | fortune → courage | 正 | 16.8 | — | **90.2**→34.0 | **#7 预期红**；#11 |
| L-20 | fortune → guardian | 正 | 34.3 | courage | 90.2→1.7 | #11 |
| L-21 | courage → guardian | 正 | 17.5 | — | 34.0→1.7 | 无（对照组） |
| L-22 | encounter → departure | 反 | 14.2 | — | 6.0→2.1，**出发 180°** | **#7 预期红**（`intro` 3.26 s > `ceiling` 3.75 的单侧预算） |
| L-23 | eternity → departure | 反 | 66.6 | encounter | **98.4**→2.1 | #11；#7 风险 |
| L-24 | wish → departure | 反 | 81.0 | encounter, **eternity** | 9.9→2.1 | #3/#4/#5/#11 |
| L-25 | fortune → departure | 反 | 114.6 | enc, **eternity**, wish | **90.2**→2.1 | #3/#4/#5/#11 |
| L-26 | courage → departure | 反 | 131.4 | 上述 + **fortune** | 34.0→2.1 | #3/#4/#5/#11 |
| L-27 | guardian → departure | 反 | 148.9 | 全部 5 个 | 1.7→2.1 | #3/#4/#5/#11；CAMERA-01 回归段 |
| L-28 | eternity → encounter | 反 | 52.4 | — | **98.4**→6.0 | #7 风险 |
| L-29 | wish → encounter | 反 | 66.8 | **eternity** | 9.9→6.0 | #3/#4/#5/#11 |
| L-30 | fortune → encounter | 反 | 100.5 | **eternity**, wish | **90.2**→6.0 | #3/#4/#5/#11 |
| L-31 | courage → encounter | 反 | 117.2 | 上述 + **fortune** | 34.0→6.0 | #3/#4/#5/#11 |
| L-32 | guardian → encounter | 反 | 134.7 | 4 个 | 1.7→6.0 | #3/#4/#5/#11 |
| L-33 | wish → eternity | 反 | 14.3 | — | 9.9→**98.4** | **#7 预期红**；#11 |
| L-34 | fortune → eternity | 反 | 48.0 | wish | **90.2**→**98.4** | #11（两处急弯都在端头） |
| L-35 | courage → eternity | 反 | 64.8 | wish, **fortune** | 34.0→98.4 | #3/#4/#5/#11；09 的原始航段 |
| L-36 | guardian → eternity | 反 | 82.3 | wish, fortune, courage | 1.7→98.4 | #3/#4/#5/#11 |
| L-37 | fortune → wish | 反 | 33.7 | — | **90.2**→9.9 | #7 风险；#11 |
| L-38 | courage → wish | 反 | 50.4 | **fortune** | 34.0→9.9 | #3/#4/#5/#11 |
| L-39 | guardian → wish | 反 | 67.9 | fortune, courage | 1.7→9.9 | #3/#4/#5/#11；**08，现状已实测 131.7°** |
| L-40 | courage → fortune | 反 | 16.8 | — | 34.0→**90.2** | **#7 预期红** |
| L-41 | guardian → fortune | 反 | 34.3 | courage | 1.7→**90.2** | #11；#7 风险 |
| L-42 | guardian → courage | 反 | 17.5 | — | 1.7→34.0，**实测 175° 转身** | **#7 预期红**（M01-CAMERA-02 方案 C 实测 13° / 779.8°/s） |

**读法**：`#3/#4/#5`（巡航峰 / 均值 / 超 40° 持续）只在**途经**含 `eternity` 或 `fortune`
时为红——这两处才能把折角留在巡航窗口里。**端头折角由融合负责**，所以
`L-02 / L-07 / L-16 / L-23 / L-28 / L-37 / L-41` 的巡航指标未必红，但它们的
`arrivalSnap`（#7）与加速度（#11）有风险。这一条是读 M01-CAMERA-02 数据时最容易搞错的：
08（L-39）之所以最坏，是因为 `fortune` 与 `courage` 落在**途经**里，而不是端头。

### 2.2 每条腿都跑的断言（12 条，与方案无关）

`tests/engine/camera-leg-matrix.test.ts`，每个 ID 一个 `it`，共 42 例 × 12 断言：

| # | 断言 | 阈值 | 旧实现预期 |
| --- | --- | --- | --- |
| 1 | 起点严格等于出发停靠位 | `distanceTo ≤ 1e-9` | 通过 |
| 2 | 终点严格等于该方向的抵达位 | `≤ 1e-9` | 通过 |
| 3 | 巡航前视误差峰 | `≤ 30°` | **途经含急弯的 24 条预期红**：L-03…L-06、L-08…L-11、L-14…L-15、L-17…L-18、L-24…L-27、L-29…L-32、L-35…L-36、L-38…L-39 |
| 4 | 巡航前视误差均值 | `≤ 15°` | 同上 |
| 5 | 超 40° 持续 | `≤ 0.2 s` | 同上 |
| 6 | 逐帧角速度 | `≤ 95°/s + 1e-6` | 通过（限速器保证） |
| 7 | `arrivalSnap` | `≤ 1.58°`（60 fps 一帧步长） | **L-12 / L-19 / L-22 / L-33 / L-40 / L-42 预期红**（短腿 + 大端头，或反向 180° 出发；`intro` 一侧就吃掉 3.26 s） |
| 8 | 偏移模长 | `≤ OrbitSampler.maxOffset` | 通过 |
| 9 | 线速度峰 | `≤ instantaneousSpeedLimit() = 126` | 通过（L-06 会贴着这个上界） |
| 10 | 线速度峰（相对） | 新 ≤ 旧（同腿同帧率） | **方案 D 实现后必须仍成立**，否则「降速换指标」 |
| 11 | 加速度序列收敛 | 30/60/120/240 相邻两档差 ≤ 10% | **除 L-01 / L-21 / L-22 / L-42 外全部预期红**（这四条腿的 `u` 区间不碰 `eternity` / `fortune`） |
| 12 | 同输入两跑逐位相等 | `===` | 通过（纯函数链） |

> 第 9 条为什么是 126 而不是 50：最长腿 `departure → guardian`（arc 148.9）会被
> `maxMeanSpeed` 反算出 3.545 s（> `maxDuration` 3.4）⇒ 均值恰好 42、
> `easeInOutCubic` 峰值 3 倍 ⇒ **126.0**，正好是解析上界。**把 50 当全域判据会
> 把这条合法长腿判红**，那就是「用错误的判据制造假红」。
> 既有「七个航段判 50」覆盖的是 1 条入场段 + 6 条相邻轨段（实测峰值最高 45.9，
> 见 `CameraMotion.test.ts:412` 的注释），**原样保留，一条不改**。
>
> 第 11 条是这 12 条里**覆盖面最宽、也最可能过度预测**的一条：38/42 条腿的 `u` 区间
> 至少碰到 `eternity` 或 `fortune` 之一（端点也算碰），只有 `L-01 / L-21 / L-22 / L-42`
> 四条整段落在 `[0, 0.0952]` 或 `[0.8824, 1]` 这两个平滑区间内。首次运行后若某条腿实测
> 收敛，**改这一列**并记进证据目录——按 §2.1 的规矩，不许为了让表格「看起来一致」去调判据。
> 第 7 条同理会随实测调整：它只锁定「短腿 + 大端头 / 反向 180° 出发」这一族，
> 与第 11 条的名单**故意交叉但不重合**（`L-22`、`L-42` 两条同时在两处）。

### 2.3 为什么 3/4/5 条在那 24 条腿上必红（源码级）

```text
OrbitSampler.ts:184-197   offset = −T·pullBack + UP·rise + N_h·lateral
OrbitSampler.ts:191       N_h = horizontalPerpendicular(travel)      ← 每帧按切向重算
OrbitSampler.ts:185       weight = edgeWeight(s, 0.18)               ← 中段 weight=0
CameraMotion.ts:779       eased = positionProgress(profile, raw)     ← speedShaping=0 ⇒ 恒等
CameraLookAhead.ts:148    lo = MIN_CHORD_ARC / total                 ← 下界 0.6，见 F05
CameraLookAhead.ts:164    return here + sign·lo                      ← 回拉后不复核弦角
```

合起来：折角处 `|do/ds| = κ·√(p²+l²) ≈ 2.941×3.406 ≈ 10.0`（`eternity`），
镜头以 10 倍轨道速度横甩；前视点又因 `MIN_CHORD_ARC` 无法拉到 22° 以内，
视线方向在 0.6 单位内转过 90° 以上。**这是几何，不是参数**（M01-CAMERA-02 §2 已量）。

### 2.4 负对照

| 编号 | 负对照 | 期望 |
| --- | --- | --- |
| N-01 | 把 `companion.midLateral` 与 `midPullBack` 置 0（镜头贴轨） | 3/4/5 条**转绿**，7/8/10 条仍绿 ⇒ 证明红点确实来自偏移，而不是前视算法 |
| N-02 | 把 `maxChord` 放大到 1.2 rad | 3 条可能转绿但 `headingError` 与「不越过本段」断言变差 ⇒ 证明「放大容差」不是解 |
| N-03 | 冻住 `N_h` 为常量（不随切向转） | 偏移不再横甩 ⇒ 证明 F03 的机制是标架旋转，而不是偏移大小 |

### 2.5 变异探针

| ID | 改动 | 期望咬住 |
| --- | --- | --- |
| M-01 | `eased = positionProgress(null, raw)`（丢掉 profile） | 方案 D/A 实现后 3/4/5 条回红 |
| M-02 | `N_h` 退回 `horizontalPerpendicular`（若实现换成传输标架） | L-13 / L-16 的加速度收敛条回红 |
| M-03 | `σ(u) ≡ 1`（包络失效） | 3/4/5 条回红 |

---

## 3. R-02 · 多种固定种子（L1）

种子只改**顺序**，不改坐标，但顺序改曲线（§1）。所以「同一有向对」在不同种子下
几何不同，不能用 R-01 的结论替代。

`tests/engine/camera-seed-sweep.test.ts`：

| ID | 场景 | 例数 | 判据 | 旧实现预期 |
| --- | --- | --- | --- | --- |
| S-01 | 种子 × 该种子顺序下的 6 条**相邻**腿（旅程实际会飞的） | 5 种子 × 6 = 30 | 同上 12 条（不含 #10 相对判据） | 每种子至少 1 条红（含 `eternity` 或 `fortune` 的相邻腿） |
| S-02 | 种子 × 最难 3 条跨段（按跨角数排序取前 3） | 5 × 3 = 15 | 同上 | 全红 |
| S-03 | 同一种子跑两次，`plan.totalLength` 与 `stances.u` 逐位相等 | 5 | `===` | 通过 |
| S-04 | 种子只改顺序不改坐标 | 5 | 每颗星的 `position` 与 `nodes.ts` 常量逐位相等 | 通过 |

种子集合：`20260421`（基准）、`1`、`7`、`131`、`7717`（后四个取自 `route.test.ts` 已用的洗牌样例，保证覆盖）。

> 「42 × 5 种子 = 210」是**不必要的**：同一种子里同一个有向对的几何与「它是不是相邻」
> 无关，R-01 已覆盖 42 对的全几何；S-01/S-02 只补「换种子后几何变了」这一自由度。
> 这一点必须在实现时写进文件头，避免后人把矩阵当成 210 条来跑。

---

## 4. R-03 · 反向穿越（L1 + L2）

反向是**独立缺陷源**，不是「正向取负」：`travel = −tangent` 会翻转横向偏移的侧别，
也让 `arrivalFrame` 换到星星另一侧。

| ID | 层 | 场景 | 判据 | 旧实现预期失败原因 |
| --- | --- | --- | --- | --- |
| B-01 | L1 | 六条相邻腿全部反向 | 12 条断言 | 同 R-01（几何不变，方向变） |
| B-02 | L1 | 反向出发融合：`introTurn ≈ 180°` | `introSeconds ≤ introMax`，且 `introEnd ≥ 0.02` | 180° 需 `(π/1.66)×1.5×1.15 ≈ 3.26 s` ≤ `introMax=3.4` ⇒ **刚好卡住**，短腿必撞 `2.5×` |
| B-03 | L1 | 反向抵达构图：`lookError(final)` | `≤ 1e-6 rad` | 通过（`endQuaternion` 由 `arrivalFrame` 构造） |
| B-04 | L2 | `guardian → wish`（08）真浏览器 | 巡航峰 ≤ 30°、均值 ≤ 15°、超 40° ≤ 0.2 s | **已实测红**：123.4° / 46.2° / 2.03 s（M01-CAMERA-02） |
| B-05 | L2 | `guardian → wish` 在 `speedShaping=4.5` 下 | 同上 | **已实测绿**：22.9° / 11.7° / 0 s；本轮把它从「证据」升级为**门禁断言** |
| B-06 | L2 | 反向循环 3 圈，第 2/3 圈指标与第 1 圈相同 | 差值 ≤ 0.5° | 旧实现未知（`labLoop` 走 `replayTravel → snapTo`，每圈重新落位），**预期通过**，作为回归 |

**B-05 的性质要写清**：它证明的是「方案 A 有效」，不是「产品已启用 A」。
默认 `speedShaping=0` 时 B-04 仍必须红——**两条同时存在**才说明测试没被开关糊住。

---

## 5. R-04 · 暂停后改道（L1 + L2）

| ID | 层 | 场景 | 判据 | 旧实现预期 |
| --- | --- | --- | --- | --- |
| D-01 | L1 | 08 飞 25% 时改道到 `eternity`（09） | 接续帧位移 ≤ 一帧步长；首帧转角 ≤ 95°/s×dt | 通过（`deviation` + `stop()` 已保证） |
| D-02 | L1 | 同上，改道后 12 条断言 | 同 R-01 | **预期红**：改道段仍跨 2 个折角 |
| D-03 | L1 | 暂停中改道，恢复后第一帧 | 位移 ≤ 一帧步长；`progress` 单调 | 通过 |
| D-04 | L1 | 改道到身后的星（反向 180°） | 首帧不翻面（转角 ≤ 95°/s×dt） | 通过（`CameraContinuity` 已覆盖单段，此处是「暂停 + 改道」组合） |
| D-05 | L2 | 真实浏览器：入场 40% 暂停 → 改选另一颗星 | 切换帧位移 `=== 0`；引导线终点立刻换 | 通过（M01-R1.3 已实测 0.000000） |
| D-06 | L1 | 改道 3 次链式（每次都在上一段 30% 处） | 累计位移与逐帧上界；不回到起点 | 通过 |

**09 的四变体对照本身有缺陷**（F11）：`CameraComparison.ts:311` 的
`splitLegAtNodes(basePlan, baseLeg)`用的是**整段原始 leg**，而 baseline / curveSpeed /
smoothedRoute 用的是 `redirectLeg`（从暂停点起算）。四列不同起点 ⇒ 不可比。
D-02 因此要**先修 F11 再跑**，否则量到的是夹具错误。

| 编号 | 负对照 | 期望 |
| --- | --- | --- |
| N-04 | 让 `redirectLeg` 也用整段（去掉 `via`） | 3/4/5 条明显更差 ⇒ 证明「从当前位置改道」确实改善观感 |
| N-05 | 改道时不 `motion.stop()`（保留旧任务） | 出现「UI 说抵达、镜头继续飞旧目标」⇒ 证明取消资格是必要的 |

---

## 6. R-05 · 极短航段（L1）

| ID | 场景 | 判据 | 旧实现预期失败原因 |
| --- | --- | --- | --- |
| T-01 | `guardian → courage` 反向（arc 17.5，转身 175°） | `duration ≤ 8` 且 `arrivalSnap ≤ 1.58°` | **红**：`d₀=1.5`（撞 `minDuration`）⇒ `ceiling=3.75`；175° 转身需求 ≈4.35 s ⇒ 残差挤进末帧（M01-CAMERA-02 方案 C 实测 13° / 779.8°/s） |
| T-02 | `createSettleEntryLeg` 收尾（长度 0.4–1.2） | `duration ∈ [0.25, 1.2]`；末帧位移 `≤ 1e-9` | 通过 |
| T-03 | `arcLength < MIN_LEG_LENGTH(0.35)` | 返回 `null`，上层走 `settle-entry` | 通过（`leg-resolution` 已覆盖） |
| T-04 | 同一目标连点 3 次 | 只揭晓 1 次；位姿不漂移 | 通过（±两侧判据已覆盖） |
| T-05 | 极短腿 + `speedShaping=4.5` | `shapingSkipped === true` 时不报超峰速 | 通过（`CameraMotion.ts:660-667` 的放弃分支） |

T-01 的红是**结构性**的（`docs/plans/M01-CAMERA-03-PRE.md` §4.4）：短腿 `d₀` 被
`minDuration` 顶住 ⇒ `ceiling = 2.5×1.5 = 3.75` 与 `8` 无关。这条红**不能靠改判据消除**，
只能由 P2 决策（抬高倍数 / 允许 8 s / 允许分段）。

| 变异探针 | 改动 | 期望咬住 |
| --- | --- | --- |
| M-04 | `ceiling` 退回 `Math.max(base*2.5, Math.min(base,8))`（死代码写法） | T-01 的 `duration ≤ 8` 一例红（8.5 > 8） |
| M-05 | 末帧不 reserve：`arrivalSnap` 强制写 0 | T-01 红（0 但位姿不连续 ⇒ 用相邻帧位移判） |

---

## 7. R-06 · 首次接轨（L1 + L2）

| ID | 层 | 场景 | 判据 | 旧实现预期 |
| --- | --- | --- | --- | --- |
| E-01 | L1 | 全景机位 → `departure` 入场 | 贴引导线 `≤ 1e-6`；`railU === null`；`railOffset === null` | 通过 |
| E-02 | L1 | 入场 45% 内 `railOffset` 从「偏差」衰减到 0 | 单调不增 | 通过 |
| E-03 | L1 | 入场段线速度峰 | `≤ instantaneousSpeedLimit()`（126） | 通过（实测 33.5） |
| E-04 | L2 | 真实浏览器入场：`railOffset` 在 45% 后 ≤ `maxOffset` | ≤ 8.05 | 通过（M01-R1.1 实测 7.82） |
| E-05 | L1 | 入场到站后 `arrivedNode` 守卫：再点同一颗 | 只更新焦点，不重播揭晓 | 通过 |

E 组主要作为**回归网**：CAMERA-03 改 `OrbitSampler.sample()` 时，入场段走的是
`kind === 'entry'` 分支（`OrbitSampler.ts:162-172`），必须逐位不变。

| 变异探针 | 改动 | 期望咬住 |
| --- | --- | --- |
| M-06 | 入场段也套用 `CompanionOffsetField` | E-01 红（贴线距离 > 1e-6） |

---

## 8. R-07 · 异常时间步长（L1）

| ID | 输入 | 判据 | 旧实现预期 |
| --- | --- | --- | --- |
| A-01 | `update(NaN)` | 位姿不变，`speed === 0` | 通过（`CameraMotion.ts:758`） |
| A-02 | `update(-1)` | 位姿不变 | 通过 |
| A-03 | `update(60)` | `dt` 被夹到 0.1，单帧位移 ≤ 0.1×126 | 通过 |
| A-04 | 连续 100 次 `update(0)` | `elapsed` 不变；`progress` 不变 | 通过 |
| A-05 | `dt` 抖动 1/240…1/24 随机（固定随机源） | 终态与 1/60 定步长差 ≤ 1e-6 | **预期通过但需验证**：`dampingWeight` 用 `1−exp(−λdt)`，积分有 O(dt) 误差；阈值 1e-6 可能偏紧，**首跑若红要如实记录并给出「是否属于真实帧率依赖」的判断** |
| A-06 | `update(0)` 后立即 `travelOrbit`（起飞前不推进） | `lookTarget` 是**本段**的前视，不是上一颗星 | **预期红**（`travelOrbit` 只写终点构图；这是 M01-CAMERA-02 在本机后续提交 `0c5b5a8` 已修的量测假象，不在本轮基线） |

---

## 9. R-08 · 参数变更（L1 + L2）

**这是 F07 的主战场**：同一份抵达几何今天有三个来源。

| ID | 层 | 场景 | 判据 | 旧实现预期失败原因 |
| --- | --- | --- | --- | --- |
| P-01 | L1 | 起飞前把 `arrivalDistance` 改到 12，再飞一段 | 终点 = **用一个 tuning 算出的**一条几何；`arrivalSnap ≤ 1.58°` | **预期红**：`OrbitSampler.ts:204` 的 startAnchor 用 `plan.stances`（创建时烘焙），`:218` 的 endOffset 用实时 tuning ⇒ 端头端尾两套几何 |
| P-02 | L1 | 飞到一半改 `lookAhead.base` | 本段 `speedProfile` 与新的前视需求仍一致（或明确记 `staleProfile`） | **预期红**：`CameraMotion.ts:537` 的 profile 已算好，`:800` 的前视用新值 ⇒ 映射与需求脱钩 |
| P-03 | L1 | 抵达后改 `arrivalDistance`，再点同一颗星 | 守卫判定「已在该星抵达位」⇒ 不重播 | **预期红**：`StarfieldStage.ts:958` 的 `resolveArrivalFrame(plan, nodeId, backward)` 用**默认** `CAMERA_TUNING`，与实时值差 `‖12−7.2‖×2` |
| P-04 | L1 | 改任意参数后 `getOrbitSnapshot().tuning` | 等于**实时**值 | **预期红**：`StarfieldStage.ts:879-884` 报的是 `CAMERA_TUNING` 常量 |
| P-05 | L2 | Camera Lab 拖 `companion.midLateral`，当帧生效 | 下一帧 `railOffset` 变化 | 通过（`OrbitSampler.setTuning` 逐样本读） |
| P-06 | L1 | `speedShaping` 中途改 | 本段映射不变、下一段生效 | 通过（已设计） |

`P-01/P-03` 的修法是**把抵达几何收敛到一个来源**（实时 tuning 或计划烘焙，二选一），
不是「再补一处 default」。这一点必须在实现时写进契约，否则会变成第四份几何。

| 变异探针 | 改动 | 期望咬住 |
| --- | --- | --- |
| M-07 | `sample()` 的 endOffset 改用 `plan.stances`（回到烘焙几何） | P-01 红 |
| M-08 | `isAtNodeArrival` 传入实时 tuning（若实现只改一半） | P-03 需**两侧都试**才绿；只改正向会红 |

---

## 10. R-09 · 末帧对齐（L1，跨方案）

| ID | 场景 | 判据 | 旧实现预期 |
| --- | --- | --- | --- |
| F-01 | 42 腿逐段 | `arrivalSnap ≤ 1.58°` | L-12 / L-19 / L-22 / L-33 / L-40 / L-42 预期红（弧长 14.2–17.5，`d₀` 撞 `minDuration`） |
| F-02 | 30/60/120 fps 三档 | 各档 `arrivalSnap` 不得随帧率线性放大 | **预期红（若出现）**：若残差由「一帧补完」造成，会正比于帧率（M01-CAMERA-02 §6 的 C 变体 437/780/1464） |
| F-03 | 末 10 帧朝向变化 | 单调收窄（不出现「先转过去再转回来」） | 通过 |
| F-04 | 末帧位姿 | 与 `endQuaternion` 逐位相等 | 通过 |

F-02 是**关键判别式**：`arrivalSnap × fps` 是否恒定，一眼看出「对齐」还是「硬转」。

---

## 11. R-10 · 量测口径（L1，F10 / F12）

| ID | 场景 | 判据 | 旧实现预期失败原因 |
| --- | --- | --- | --- |
| Q-01 | 分段穿越（3 段）的 `requiredRateDeg` | 每段的 `raw` 必须落在 `[0,1]` | **预期红**：`CameraLegTrace.ts:330-338` 传的是**全局累计 `t`** 加**本段 `activeLeg.duration`** ⇒ 第 2 段起 `raw>1` 被夹到 1，需求恒为该段末值 |
| Q-02 | 同上，与「逐段单独 trace 再拼接」的结果对照 | 逐帧 `requiredRate` 差 ≤ 2% | **预期红**（同因） |
| Q-03 | 峰速：`peakSpeedOf` vs 逐帧实测（含 `deviation`） | 两者差 ≤ 5% | **预期红**：`CameraSpeedProfile.ts:249` 只取 `sampler.sample(...).position`，不含 `CameraMotion.ts:788-791` 的 `deviation` 衰减 ⇒ 接轨窗口被低估（F12） |
| Q-04 | 固定 `v` 后测 `maxSpeed` 的帧率序列 | 30/60/120/240 单调收敛到 (★)（`κ·√(p²+l²)·v`）的 ±5% | **预期红**：现状 146.7→273.0 单调上升且未收敛（尖峰欠采样） |
| Q-05 | 第 0 帧 `lookTarget` | 等于本段前视，且 `lookErrorDeg` 不是假 0 | **预期红**（基线无 `update(0)`） |
| Q-06 | 同段 30/60/120 fps 的位置 | 逐位相等 | 通过（`sample(leg, positionProgress(raw))` 与步长无关） |

Q-04 是**唯一能把 F03 量化到解析式**的用例：它把「不收敛」从现象变成
`v_offset = κ·√(p²+l²)·v` 的验证。

---

## 12. R-11 · 浏览器位姿与采样生命周期（L2，F13）

### 12.1 今天的问题

`tests/e2e/camera-reverse.spec.ts:118-152` 另起一个 `requestAnimationFrame` 循环采样。
它与 `StarfieldStage.handleFrame` 的 rAF **同队列、不同顺序**：同一帧里采样可能读到
**推进前**或**推进后**的位姿，`t` 用 `performance.now()` 而不是引擎时间。
后果有三：

1. 「超 40° 持续」用 wall-clock `dt` 累加，**受渲染抖动影响**（无头环境 11–171 ms）；
2. `angularSpeedDeg` 来自上一帧 `frameAngularSpeed`，与同一快照里的 `position/quaternion`
   **不同帧**；
3. 采样条数随机器性能变化 ⇒ 均值不可复现。

### 12.2 设计（实现阶段的小幅增量）

`CameraSnapshot` / `StagePoseSnapshot` 增加两个**只读**字段：

```ts
frame: number;          // handleFrame 的单调序号
elapsedSeconds: number; // motion 的引擎时间（暂停时不增）
```

于是：

| ID | 判据 | 旧实现预期 |
| --- | --- | --- |
| B-10 | 采样器丢弃 `frame` 重复的快照（同帧只取一次） | **预期红**（没有 `frame`，无法去重） |
| B-11 | 所有指标用 `elapsedSeconds` 差值做 `dt`，不碰 `performance.now()` | **预期红**（只能用 wall-clock） |
| B-12 | 同一段路跑两次，巡航均值差 ≤ 0.5° | **预期红**（采样条数随性能变） |
| B-13 | `angularSpeedDeg` 与「同帧位置差 / 引擎 dt」互证，差 ≤ 5% | **预期红**（两者不同帧） |
| B-14 | 断言采样覆盖 `progress` 的 `[0.02, 0.98]` 且缺帧率 < 5% | **预期红**（无 `frame` 无法判断缺帧） |

**这是新增的只读字段，不改行为**；但它把「证据可复现」从口头承诺变成可断言。

### 12.3 负对照

| 编号 | 负对照 | 期望 |
| --- | --- | --- |
| N-06 | 故意在采样器里插入一次 `sleep(50ms)` | B-11 仍绿（引擎时间不受影响）、B-06（wall-clock 版）红 ⇒ 证明换成引擎时间是必要的 |
| N-07 | 把 `elapsedSeconds` 改成 `performance.now()/1000` | B-11 红 |

---

## 13. R-12 · 证据同源（node 测试，F14）

`scripts/m01camera02-evidence.mjs` 现在只写 `generatedAt` + 从对照表抄来的 `seed/tuning`。
它**不能回答**「这份 JSON 是哪个提交、哪份参数、哪份 config 跑出来的」。

| ID | 判据 | 旧实现预期 |
| --- | --- | --- |
| V-01 | 每个 `data/*.json` 含 `provenance.gitSha`（40 位） | **预期红**（字段不存在） |
| V-02 | 含 `provenance.gitDirty`（布尔）且为 `false` | **预期红** |
| V-03 | 含 `provenance.effectiveTuning`（18 个可调键全量，值来自**运行时**） | **预期红**（`getOrbitSnapshot` 报常量，见 P-04） |
| V-04 | 含 `provenance.playwrightConfigHash`（`playwright.config.ts` 的 SHA-256） | **预期红** |
| V-05 | 含 `provenance.order`（该种子的访问顺序数组） | **预期红** |
| V-06 | 仓库 HEAD 与 `gitSha` 不一致时，`evidence:check` 失败 | **预期红**（无此校验） |

| 编号 | 负对照 | 期望 |
| --- | --- | --- |
| N-08 | 手工删掉 `provenance.gitSha` 再跑 `evidence:check` | V-06 红 |
| N-09 | 把 `effectiveTuning.speedShaping` 改成 4.5（与运行时 0 不符） | V-03 红（运行时不读 JSON，用交叉校验） |

---

## 14. R-13 · S01-B 凭据隔离（L3，只读核验后的设计）

### 14.1 只读核验结论（未执行脚本）

| 位置 | 现状 | 风险 |
| --- | --- | --- |
| `scripts/m01fc-canary.mjs:40` | `env: { ...process.env, [CANARY_KEY]: CANARY_VALUE }` | 显式展开整份进程环境交给子进程 |
| `:81` | 用**历史缺陷形状**的 `legacy.config.ts` 跑一次真实 Playwright | 生成 `legacy-raw.json`，内含 `config.webServer.env` 全量 |
| `:44` | 把该原始报告写进 `.canary-tmp/legacy-raw.json` | **整机环境落盘** |
| `:157` | `rm(TMP, {recursive, force})` 在**最后一行普通语句**位置 | 任何前面一步抛错 ⇒ 原始报告留在盘上 |
| `.gitignore` | **没有** `.canary-tmp` 条目（实测 `git check-ignore .canary-tmp` 无输出） | 残留文件会被 `git add -A` 带进提交 —— 这正是 S01 的复现路径 |
| `:35` | `shell: process.platform === 'win32'` | 参数是常量，暂无注入面，但 `shell:true` 本身不必要 |

**结论**：任务书说的「仍继承 `process.env` 并在历史缺陷配置下生成原始报告」**属实**。
因此本轮**不运行**该脚本。

### 14.2 设计

| ID | 文件 | 内容 | 判据 |
| --- | --- | --- | --- |
| S-01 | `scripts/lib/canary-env.mjs`（新增） | `minimalEnv(overrides)`：只放 `PATH / SystemRoot / COMSPEC / PATHEXT / TEMP / TMP / HOME / USERPROFILE / APPDATA / LOCALAPPDATA / npm_config_cache / LANG`，再并入显式 overrides | 返回对象的键集合 ⊆ 白名单 |
| S-02 | 同上 | `assertNoCredentialKeys(env)`：键名匹配 `/(KEY\|TOKEN\|SECRET\|PASSWORD\|CREDENTIAL\|AUTH)/i` 直接抛错（除 `MEMORIA_CANARY_TOKEN`） | 抛错 |
| S-03 | `scripts/m01fc-canary.mjs` | `env: minimalEnv({ [CANARY_KEY]: CANARY_VALUE })`；`mkdir/write` 全包进 `try { } finally { await rm }` | 注入异常后临时目录不存在 |
| S-04 | `.gitignore` | 增加 `.canary-tmp/` | `git check-ignore` 有输出 |
| S-05 | `tests/security/canary-isolation.test.ts`（新增） | 父进程设 `MEMORIA_TEST_SECRET_<随机>=<随机>`，spawn `node -e "console.log(JSON.stringify(process.env))"`，用 `minimalEnv` | 子进程环境里**不含**该变量 |
| S-06 | 同上 | 用 `minimalEnv` 跑一次 `--list`，把输出写到临时文件，扫 `scanText` | 0 命中 |
| S-07 | 同上 | 模拟「第 2 步抛错」：`minimalEnv` 之后立刻 `throw`，验证 `finally` 清掉目录 | 目录不存在 |
| S-08 | 同上 | 断言 `canary.json` 只含变量名与 `valueShape`，不含值 | 文本不含 `canary-FAKE` |

**S-05 是这一组的核心**：它证明的不是「我们的代码没写 process.env」，
而是「子进程**看不到**父进程的凭据」——这才是隔离。

### 14.3 禁止

| 禁止 | 原因 |
| --- | --- |
| 直接运行当前 `scripts/m01fc-canary.mjs` | 会生成含整机环境的原始报告，且清理不在 `finally` |
| 输出任何真实环境变量值 | 任务书明令 |
| 输出含真实环境的原始报告 | 同上 |
| 声称「凭据已轮换」 | 轮换状态 `USER_ACTION_UNCONFIRMED`，只有用户能确认 |

---

## 15. 变异探针总表（14 枚）

| ID | 改动 | 应咬住的用例 | 若没咬住说明什么 |
| --- | --- | --- | --- |
| M-01 | 丢掉 `speedProfile` | R-01 #3/4/5（方案实现后） | 3/4/5 与时间映射无关 ⇒ 判据不可信 |
| M-02 | `N_h` 退回水平垂线 | R-01 #11、L-13 | 加速度判据对「标架跳变」不敏感 |
| M-03 | 包络 `σ ≡ 1` | R-01 #3/4/5 | 包络没接进产品路径 |
| M-04 | `ceiling` 退回死代码写法 | T-01 #duration | 上限逻辑没被钉住（CAMERA-02 修过，需回归） |
| M-05 | `arrivalSnap` 强制写 0 | T-01（末帧位移判据） | 该指标可被伪造 |
| M-06 | 入场段套伴轨偏移 | E-01 | 入场分支被误改 |
| M-07 | `endOffset` 用烘焙几何 | P-01 | 三份几何仍并存 |
| M-08 | `isAtNodeArrival` 只试正向 | P-03 | 反向抵达守卫漏判 |
| M-09 | `requiredRateAt` 用全局 `t` | Q-01/Q-02 | 时间基准错位未被钉住 |
| M-10 | `peakSpeedOf` 不加 `deviation` | Q-03 | 峰速口径分叉未被钉住 |
| M-11 | 采样用 `performance.now()` | B-11 | 证据可复现性未被钉住 |
| M-12 | 证据不写 `gitSha` | V-01/V-06 | 同源校验形同虚设 |
| M-13 | canary 用 `...process.env` | S-05 | 隔离测试没有真实判别力 |
| M-14 | `splitLegAtNodes` 忽略 `via` | D-02（F11 修复后） | 四变体条件不一致未被钉住 |

**每一枚只改一处、跑一次、还原**，并把「红了几条」如实记进证据目录。
历史经验（M01-CAMERA-02 §5.4）：两枚探针可能落在同一条用例上——那要如实写，
不许包装成「各咬住一例」。

---

## 16. 运行顺序与通过条件

```text
① R-00 · 基线自证（先证明现有全量测试是绿的；否则后面任何「红」都不可信）
② R-01 / R-02 / R-03(L1) / R-05 / R-09      ← 运动本身
③ R-06 / R-07                                ← 边界与异常
④ R-08                                       ← 参数所有权
⑤ R-10                                       ← 量测口径（必须在 ② 之前修 F10，否则 ② 的数字不可信）
⑥ R-11 / R-12                                ← 浏览器与证据
⑦ R-13                                       ← 安全（不跑旧 canary）
⑧ 全部转绿 → 才允许进入「改默认参数」的单独提交
```

注意 ⑤ 与 ② 的先后：**F10 是量测口径错误**，若先跑 ② 再修 ⑤，② 的红可能是假的。
所以实际执行顺序是 **⑤ → ②**，上表的编号保留语义顺序，运行顺序按箭头。

**通过条件**（三者同时）：

1. 14 组全部有真实运行记录（红转绿的证据在 `docs/evidence/m01-camera-03/`）；
2. 14 枚探针各自至少咬住一条用例，未咬住的如实记录；
3. 既有判据（30°/15°/0.2 s/95°/s/1.58°/8.05）**一条都没改**。

**当前状态：0 组已运行，0 条 RED 已复现。**
