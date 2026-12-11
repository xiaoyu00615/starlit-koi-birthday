# M01-CAMERA-03-C-R2-REVIEW-FIX 交付报告

> 状态：**`CAMERA_03_C_R2_REVIEW_FIX_READY`**（复审修复范围内）。
> **运镜可行性仍未通过**：G4 / G5 在部分航段上被时长上限压住（`capped`），
> 计划层自报 `INFEASIBLE`；这一项**不在本轮修复范围内**，见 §8，**不得**据此切换正式默认方案。
>
> 固定基线：`57f61e506570ee33be1f6c20e6e02f1dc1c53029`（原分支
> `fix/m01-camera-03-c-r2-visual-motion`）。本轮从它拉出
> `fix/m01-camera-03-c-r2-review-fix`，`main` 仍是 `e7193fc2`，未改、未合并。

---

## §0 这一轮到底做了什么（先看结论）

复审提出的三件事，本轮都落成了可执行的代码与可复算的证据：

1. **E04 的八条「错误报绿」缝隙全部关闭**（§2），每条都有行为断言 +
   一枚**注入真实生产代码**的负对照（6/6 咬住、6/6 还原）。
2. **G4 / G5 的端点契约重写**（§3）：起点必须由调用方给真实位姿，
   删掉 `startForward` / `endForward` 这对「没人实现」的假契约，
   测试的期望值改为**独立算出**的停靠位与抵达构图（原来是自己跟自己比）。
3. **G4 / G5 真正接入运行链**（§4）：不再只是空间曲线，而是走
   `CameraMotion → CameraMotionDemand → CameraMotionPlan → CameraOrientation`，
   需求积分与时间映射仍是**同一份逐区间数据**；并在真实场景里跑出可观看的
   摄像机画面（6 张截图 + 逐帧读数）。

顺带把证据本身修干净了（§7）：年份、`sourceSha` / `generatedAt`、哈希、
截图重采、47 枚旧探针原样保留、44 条失败逐字节不变。

---

## §1 修复前的三个「看起来没问题」其实有问题

这一节是为了让复审能对账「哪一句被推翻」。

| 复审指出的问题 | 本轮实测确认 | 修法 |
| --- | --- | --- |
| 几何层 `INFEASIBLE` 会被控制器层 `VERIFIED_FEASIBLE` 覆盖 | `summarizeConfirmation` 原来直接 `overall = controller.feasibility` | 改成按最坏层合并（`INFEASIBLE` > `UNRESOLVED_NUMERICS` > `ESTIMATED` > `VERIFIED`） |
| 只量了「计划说 vMax 是多少」 | 旧报告里 `maxSpeed` 从未与 `vMax` 比 | 实测 `maxSpeed` / `vMax` 比值进报告，超了即 `INFEASIBLE` |
| 计划带 `reference` 但控制器层从不复核相对速度 | 旧 `confirmControllerExecution` 里根本没有相对速度这一项 | 用**实际逐帧速度**按弧长比例与参考曲线比，无参考显式 `NOT_APPLICABLE` |
| 候选的「起点」是自己算出来的点 | 旧测试 `positionAt(0)` 与 `positions[0]` 比，恒为 0 | 期望值改为 `arrivalPoseAt` + **新建采样器**的 `arrivalFrame` |
| `startForward` / `endForward` 是假契约 | 构造函数里两个参数被 `void` 掉，从未参与几何 | 删除；改为显式 `endpoints` + `orientationSource: 'controller-fusion'` |
| G4 / G5 只导出了曲线 | 旧实验台是 precompute 的静态坐标 | 接进真控制器，页面里即时切换 |

---

## §2 第一阶段：关闭 E04 的错误报绿（八条 + 六枚负对照）

### 2.1 八条修复

| # | 要求 | 实现位置 | 行为断言 |
| --- | --- | --- | --- |
| 1 | 实测 `maxSpeed` 与计划 `vMax` 比 | `CameraMotionExecution`：`speedRatio / speedOverBudget` | 「压到 2 s ⇒ 实测超预算」+「正常段不超」 |
| 2 | 计划有 `relativeReference` 时在**执行结果**上复核 | 逐帧 `arc/speed` + `referenceSpeedAt` 二分插值 | 参考×0.5 ⇒ `FAIL`（峰值 >1.5）；×2 ⇒ `PASS` |
| 3 | 无参考显式 `NOT_APPLICABLE` | `relative.verdict` 三态 | 正常段 `verdict === 'NOT_APPLICABLE'` 且不进 `reasons` |
| 4 | 几何 `INFEASIBLE` 不得被覆盖 | `combineFeasibility` / `downgradedBy` | 几何 `INFEASIBLE` + 控制器 `VERIFIED` ⇒ `overall INFEASIBLE` |
| 5 | `UNRESOLVED_NUMERICS` 保留 | 同一合并函数，优先级第二 | `combine([VERIFIED, UNRESOLVED]) === UNRESOLVED` |
| 6 | 关键输出有限性 | `nonFinite: string[]`（9 个量） | 正常段 `nonFinite` 为空，且不判 `UNRESOLVED` |
| 7 | 复现失败禁判 `VERIFIED` | `reproducible === false ⇒ INFEASIBLE` | 候选计划不传方向场 ⇒ 重建签名不同 ⇒ `INFEASIBLE` |
| 8 | 浏览器层只提供证据 | `summarizeConfirmation` 不读 `browser.verdict` | 浏览器 `PASS` 不改变 `overall`（`ESTIMATED` 仍是 `ESTIMATED`） |

### 2.2 六枚独立负对照（`docs/evidence/m01-camera-03/c-r2/probes-review-fix/`）

| 探针 | 注入点（生产代码，只改一处） | 结果 | 咬住的用例 |
| --- | --- | --- | --- |
| `E4-A` 超过绝对速度预算 | `speedOverBudget` 恒 `false` | **KILLED**（新增失败 1） | 「压到 2 s ⇒ 实测超预算」 |
| `E4-B` 超过相对速度预算 | `relative.verdict` 恒 `NOT_APPLICABLE` | **KILLED**（2） | 「参考×0.5 ⇒ FAIL」+「角速度合格而相对超限」 |
| `E4-C` 时长被压缩但实际不可行 | 计划层不再因 `capped` 判 `INFEASIBLE` | **KILLED**（1） | 「压到 2 s ⇒ 计划自报 INFEASIBLE」 |
| `E4-D` 几何不可行、控制器表面正常 | 汇总改回 `overall = controller.feasibility` | **KILLED**（1） | 「几何 INFEASIBLE 不得被覆盖」 |
| `E4-E` 四元数残差非有限 | `finalQuaternionErrorRad = NaN` | **KILLED**（2） | 「关键输出有限」+「不判 UNRESOLVED」 |
| `E4-F` 计划配置被篡改 | `planSignature` 不再覆盖 `duration.planned` | **KILLED**（1） | 「只差时长也必须是不同签名」 |

六枚全部 `restored.ok = true`（还原后逐字节校验），台账另存
`probes-review-fix/summary.json`；**上一轮的 47 枚原样留在 `probes/`，一个文件没动**。

---

## §3 第二阶段：G4 / G5 端点契约

### 3.1 契约改成什么

```ts
export type CandidateEndpoints = {
  startPosition: Vector3;          // 调用方给的真实出发位姿（G4/G5 必填）
  endPosition: Vector3;            // 产品自己的抵达构图（arrivalFrame）
  startSource: 'caller' | 'path-native';
  startTangent: Vector3;           // **路径切向**，不是交付姿态
  endTangent: Vector3;
  orientationSource: 'controller-fusion'; // 姿态只由控制器融合产出
};
```

`CandidateInput.startPosition` 由可选改为**必填**；`startForward` / `endForward`
被删除（它们原来是 `void` 掉的假契约）。

### 3.2 六类验证（`tests/engine/camera-c-r2-candidates.test.ts` + `lab-pipeline`）

| 验证 | 断言 | 实测 |
| --- | --- | --- |
| 正向起飞 | `positionAt(0)` 与独立 `arrivalPoseAt` 距离 | 42 腿最坏 **1.11e-16** |
| 反向起飞 | `encounter→departure` 的 `endpoints.startSource='caller'`、`plan.identity.backward` | 通过 |
| 出发姿态融合 | 计划 `start.position` 严格等于真实位姿 | `< 1e-6` |
| 抵达姿态融合 | 控制器 `arrivalStatus='reached'`、末位置误差 | `< 1e-3`，姿态残差 **0°** |
| 真实停靠位 | `start` 与 `plan.stances.get(fromId).position` | `< 1e-9` |
| 内部节点不停靠 | G4/G5 沿 q 最小步长 / 中位步长 | **0.989–0.999**（G2 有 1e-4 级驻留，如实不设此断言） |
| 暂停 / 恢复 / 改道 | 暂停 30 帧位移 = 0、剩余时间不变；恢复后抵达；改道新路径 q=0 = 暂停位姿 | 全部通过 |

「不是自比较」的直接证据：把起点平移 0.75 u 再建候选，`positionAt(0)` 跟着走
同样的量（>0.5 u），而 `positionAt(1)` 一步不动——旧断言在结构上不可能测出这件事。

---

## §4 第三阶段：接进隔离运行环境（本轮重点）

### 4.1 只加了一层结构接口，没有第二套时间算法

新增 `src/engine/camera/MotionPathSource.ts`：

- `MotionPathSource`：`sample / arrivalFrame / railPointAt / tangentAt / distanceToRail /
  totalLength / orbitPlan / maxOffset`。`OrbitSampler` **原样满足**（结构类型，零改动）；
- `CandidatePathSource`：位置来自候选曲线，**轨道点 / 抵达机位 / 轨道参数仍来自金轨**，
  所以 `offset`、`railOffset`、前视弧长换算都还是同一个意思；
- `LookField`：候选自己的前视方向场（只给方向，不给距离、不给姿态）。

全链路的参数类型从 `OrbitSampler` 改成 `MotionPathSource`（`CameraPathEvaluation`、
`CameraLookAhead`、`CameraMotionDemand`、`CameraMotionPlan`、`CameraSpeedProfile`、
`CameraPathPlan`、`CameraMotion`）。这是一次**纯类型放宽**：42 腿 × 3 候选的全部既有
套件在改完之后仍然 100 条全绿（§9），说明没有行为漂移。

### 4.2 方向场必须同时进「需求积分」和「控制器」

这是本轮最容易写错的一处，也是被测试逼出来的：

- 第一版只把 `lookField` 接进 `buildLegFrames`（需求）与 `update`（执行），
  **漏了 `planLegMotion` 里 V2 分支的 `measureTurnBudget`**。
  结果：G4 的末段转身需求被估成 **29.5°**（用金轨 `endTravelDirection`），
  而实际要转 **153.3°**，于是时长按旧前视定、控制器按新前视转，
  `departure→encounter` 的 G4 直接 `exhausted`（尾部 0.5 s 用完仍差 12.1°）。
- 补上之后同一段 `measureTurnBudget` 给出 **153.34°**（G2 是 29.53°），
  计划时长 2.92 s → 3.75 s，抵达状态 `reached`、残差 **0°**。

`planSignature` 也加了 `lookFieldId`：G4 与 G5 可以在时长、窗口、映射上完全相同，
唯一差别就是「看向哪」。不写进签名，两份不同的计划会被审计成同一份。

### 4.3 舞台接线（生产路径一个字没改）

`CameraMotion.travelOrbit(leg, endLookAt, override?)` 增加第三个**可选**参数；
`StarfieldStage` 新增 `setPathCandidate(id)`，只在 Camera Lab 里被调用。
不传第三个参数时 `active` 退回构造时那份采样器——**G2 的代码路径与行为完全不变**
（42 腿的全量对照见 §5：G2 的 126 行与上一轮完全一致）。

### 4.4 实验台（真实场景 + 俯视补充）

- 主画布：**真实场景里的摄像机视角**（产品自己的渲染管线、`CameraRig` 呼吸都在）；
- 左下角内嵌：**俯视轨迹**（可见星轨 / 候选路径 / 星辰 / 镜头三角与前视短线）——
  它只是补充，不是替代；
- 右面板：G2 / G4 / G5 即时切换、计划时长与剩余、飞行峰值速度与角速度、
  速度上限、抵达状态、可行性、进度。

6 张截图（`lab/`）：`g2|g4|g5-01-midflight.png` + `g2|g4|g5-02-arrival.png`，
配套 `screenshots.json`（`sourceSha` / `generatedAt` / 每张的中段与抵达读数）。
刻意的取舍：面板首行显示的是 **`maxSpeedSteady`**（飞行峰值），
首帧那一个大数单独标成「首帧含传送」（`lab/` 三张图都能看到这句说明）。

> 为什么首帧会大：`replayTravel` 先用 `snapTo` **传送**到起点，首帧的
> `speed` 里含这次传送的位移。G2 为 0（起点与 `snapTo` 目标同侧），
> G4/G5 为 144–173 u/s（候选起点用的是真实位姿，与舞台的落位口径差
> `2 × arrivalDistance = 14.4 u`）。**这不是飞行速度**，已排除在峰值之外并单独展示。

---

## §5 有限回归（`lab/controller-runs.json`）

全部由 `buildCandidateRun` → `confirmControllerExecution` 产生（60 fps、真控制器）。

### 5.1 8 条代表航线 × 3 候选（18 行）

| 指标 | 值 |
| --- | --- |
| 抵达（`reached`） | **18 / 18** |
| 末姿态残差最坏 | **0.0000°** |
| 控制器层 `VERIFIED_FEASIBLE` | 15 |
| 控制器层 `INFEASIBLE` | 3（全部是实测速度 > 40 u/s 的段） |
| 计划层 `INFEASIBLE` | 18（全部 `capped`） |
| 逐帧预算超额 | 0 |

### 5.2 42 条有向航段 × 3 个固定种子 × 3 候选（378 行）

| 种子 | 行数 | 抵达 | `exhausted` | 控制器 VERIFIED | 控制器 INFEASIBLE | 超速度预算 | 最坏末姿态 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 20260421 | 126 | 126 | 0 | 94 | 32 | 32 | 0° |
| 20260422 | 126 | 125 | 1 | 103 | 23 | 22 | **13.97°** |
| 20260423 | 126 | 125 | 1 | 88 | 38 | 38 | 0.75° |

两处 `exhausted` 都在 **G4**：尾部 0.5 s 用完仍差 13.97° / 0.75°（可恢复状态，
`completeArrival()` 可显式收尾）。如实记录，不并入「通过」。

按候选分（基准种子）：G2 40 capped / 30 verified，G4 42 / 32，G5 42 / 32。

> **注意这张表最重要的一行不是「verified」，而是 `capped = 124/126`**：
> 时长上限（`min(2.5 × base, 8)`）几乎在所有航段上都不够，计划层因此全部
> `INFEASIBLE`。这与上一轮登记的 44 条失败同源（§8.2），不是本轮引入的。

---

## §6 参数实验（60 行，两条代表段 × 三候选 × 三组参数）

| 参数 | 结果 | 判读 |
| --- | --- | --- |
| `vMax` 40 / 50 / 60 / 80 u/s | 四档**逐字段相同**（峰值 35.99 u/s） | 代表段的实测峰值 36 u/s 低于四档上限，**参数不生效**。要它生效必须压到 <36，而那已低于产品巡航量级——不是可用的旋钮 |
| `maxDurationSeconds` 8 / 10 / 12 s | G2 `required` 9.74 → **75.40** → 75.40；G4 9.05 → **47.11** → 47.11；G5 13.61 → **39.00** | 抬高绝对上限**没有让计划变可行**，反而让两轮窗口自洽的 `required` 发散（2 轮内从 4 s 涨到 47 s）。**结论：它不是解，先别动** |
| 前视弦角 22° / 30° / 40° | 只对 **G2** 生效（`required` 9.74 → 18.50 → 34.47）；G4/G5 完全不变 | G4/G5 走的是**方向场**，不走 `resolveLookAhead` 的弦角限幅 ⇒ 弦角参数对它们**没有作用**。要让 22/30/40 有意义，得先给方向场定义「等效弦角」——那是下一轮的设计题 |

---

## §7 第四阶段：证据修复

| 项 | 之前 | 现在 |
| --- | --- | --- |
| `full-vitest-compare.json` 年份 | `2025-12-11T09:46:00Z`（错一年） | `2026-12-11T09:46:00Z`，并加 `corrections` 说明；**判据、条数、两份日志 SHA 未改** |
| 原型 `sourceSha` / `generatedAt` | 常量，但截图侧没有清单 | 三处证据（`paths.json` / `lab/controller-runs.json` / `lab/screenshots.json`）统一为 `57f61e5…` + `2026-12-11T00:00:00.000Z`（可用 `M01C3_PROTOTYPE_SHA/AT` 覆盖） |
| 截图 | 4 张旧图（precompute 实验台） | 6 张**重采**（真控制器、真场景、含俯视补充），旧的 4 张保留不动 |
| 47 枚探针 | C-R2 的台账 | **一个文件没动**；本轮 6 枚新探针另存 `probes-review-fix/` |
| 44 条失败 | 首次证据在 `gates/` | 新增本轮全量日志 + 逐条对照：**44 条消息逐字节相同**（`identical=44`、`differing=0`） |

本轮的 44 条红与上一轮**一条不差**（文件层面 41 / 1 / 1 / 1）。
**没有修改任何断言去制造绿色**，也没有把任何一条标成「预期 RED」。

---

## §8 仍未关闭的缺陷（必须单列）

### 8.1 G4 / G5 的末段折返：150° 转身需求

`departure→encounter`（L01）上量到的转身预算：

| 候选 | `measureTurnBudget.outro` | 计划时长 | 结果 |
| --- | --- | --- | --- |
| G2 | 29.53° | 2.92 s | `reached`，残差 0° |
| G4 | **153.34°** | 3.75 s（`capped`） | `reached`（靠 0.5 s 尾部） |
| G5 | 153.34° | 3.75 s（`capped`） | 同上 |

原因不是实现错，是**几何事实**：这一段靠近到站的那几十个世界单位里，可见星轨本身
有一个折返，G4/G5 跟着伴轨偏移绕过去（前视 = 路径切向），于是相机在抵达前必须
转 150° 才能看向抵达构图。G2 之所以「只要 29.5°」，是因为它的前视取自金轨、
在折返之前就已经转向构图——**这正是 C-R2 §4.2 记的「G2 的低转向密度是口径假象」**。

本轮**不修**（不调前视、不改上限、不动路径），因为它属于产品取向：
要么承认 G4/G5 在折返段更长、要么改抵达构图、要么给方向场加「等效弦角」。
三条都超出「复审修复」的授权。

### 8.2 `capped` 是系统性的，不是本轮的

124/126 行 `capped`、126/126 计划层 `INFEASIBLE`——这两件事在 C-R2 就已经是
那 44 条红的内容（`#3/#4/#5/#8/#14`）。本轮**没有**用它来宣称任何通过。

### 8.3 首帧传送读数

`lab/screenshots.json` 里 G4/G5 的 `firstFrameSpeed` 144–173 u/s 是 `snapTo`
传送产生的位移，不是飞行速度（`maxSpeedSteady` 29.6 u/s 才是）。
它被**显示出来**而不是丢掉，但读表时必须分清。

---

## §9 门禁（本地，全跑）

| 门禁 | 结果 |
| --- | --- |
| `npm run typecheck` | 通过（3 套 program：app / node / **e2e**） |
| `npm run lint` | **0 问题** |
| `npm run build` | 通过 |
| `npx vitest run` | **4 文件 / 44 条红 / 954 通过（998）**，与上一轮 44 条逐字节相同 |
| `npm run test:e2e` | **102 passed / 27 skipped / 0 failed**（含新增的 1 条运镜预览用例） |
| `npm run evidence:check` | 通过（扫描 1607 个文本文件，跳过 94 个二进制） |

### 9.1 一处配置变更（为了让 e2e 真的被类型检查）

新增 `tests/e2e/tsconfig.json` 并把 `tests/e2e` 从 `tsconfig.json` 的 `include` 里排除：
e2e 用例跑在 Node 里（要用 `node:fs` 写证据），但页面回调里要用 `document`。
放进 app program 会认不出 `node:fs`，放进 node program 会认不出 `document`，
所以单开一套。`npm run typecheck` 因此是**三套 program**（app / node / e2e），
一条命令仍然全跑。

### 9.2 真实 CI（GitHub Actions · Run #53，提交 `ad8c45c`）

| 步骤 | 结论 |
| --- | --- |
| 类型检查（app + node + e2e） | **success** |
| ESLint | **success** |
| 证据安全检查 | **success** |
| Vitest | **failure**（44 条既有红，见 §7；不是本轮引入） |
| 生产构建 / Playwright | 因前一步失败被 skipped（本地分别跑过：build 通过、e2e 102 passed） |

`gates/ci-run-53.json` 存了 API 原文（步骤名 + 结论）。本环境没有 GitHub token，
`actions/jobs/{id}/logs` 需要认证，所以 CI 侧**失败条数**拿不到；本地复现数是
44 / 998，两份全量日志与逐条对照都在 `gates/`。

### 9.3 证据哈希（`docs/evidence/m01-camera-03/c-r2/hashes.json`）

| 文件 | 字节 | SHA-256（前 16） |
| --- | --- | --- |
| `paths.json` | 1,273,796 | `412ac74cb75106b9` |
| `camera-path-lab.html` | 598,787 | `a4223f957f7320fb` |
| `lab/controller-runs.json` | 387,009 | `8b7d647eb8989c5b` |
| `lab/screenshots.json` | 1,641 | `0dda58ba968f5902` |
| `lab/g4-01-midflight.png` | 103,115 | `f2ae5826ab8ba921` |
| `lab/g4-02-arrival.png` | 99,230 | `687e2de236417d0b` |
| `gates/full-vitest-review-fix.log` | 400,103 | `6c3f0554a4557d3b` |
| `gates/full-vitest-compare-review-fix.json` | 1,139 | `3796b0d09a7e8635` |
| `probes/summary.json`（47 枚，未改） | 31,888 | `6adfdede3da867e3` |
| `probes-review-fix/summary.json`（6 枚） | 2,601 | `e33a1d6539d30095` |

全表见 `hashes.json`（含 6 张截图与两份全量日志）。

---

## §10 交付判定与不做的事

**READY（复审修复范围）**：E04 八条 + 六枚负对照、端点契约、真控制器接入、
可观看预览、有限回归、证据与哈希，全部有可复算的产出。

**未通过（运镜可行性）**：G4/G5 的 `capped` 与折返段 150° 转身需求仍在（§8）。

因此本轮：

- **不建议**把 G4 / G5 设为正式默认；
- **没有**改 `TURN_DURATION_FACTOR` / `MAX_TURN_DURATION` / 弦角 / 伴轨任何产品常量；
- **没有**降低 `#14` 或 `turnRatio` 的判据；
- **没有**合并 `main`、没有进 M02、没有开启无限数学优化。

到此停手，等用户体验与最终视觉选择。
