# M01-CAMERA-03-RED · RED 阶段报告

> 阶段：`MODE: RED_TEST_DEVELOPMENT`（建立可信、可重复、有真实判别力的**失败测试**，不修算法）
> 父基线：`e93410365bb8326e08c056e3633efae5a04ba8c0`
> 分支：`fix/m01-camera-03-red`（未合入 `main`，未推送）
> 状态：**`RED_READY_FOR_REVIEW`**，覆盖边界见 §11（四项维度**未覆盖**，不得据本报告关闭）

---

## 0. 三分钟摘要

| 问题 | 答案 |
| --- | --- |
| 失败测试建起来了吗 | 建起来了：6 个套件、48 个测试文件中的 1 个文件、691 个用例中的 42 个 |
| 红是**行为断言**触发的吗 | 是。42 条红全部由角度 / 速度 / 位移触发，没有一条来自编译错误、模块缺失或超时 |
| 有判别力吗 | 21 枚探针（19 枚任务书要求 + 2 枚归因补充）里 **8 枚咬住**，6 枚如实记录「未咬住」，7 枚不适用/待授权 |
| 最硬的一条红是什么 | `#7` 抵达残差：判据 `1e-6 rad`（5.73e-5°），实测**最小** `0.002°`（L38）＝判据的 **35 倍**，最大 `101.99°`（L09） |
| 量测口径可信吗 | 四条契约已证：快照属本帧、末帧恒等式 `< 1e-6`、残差 ≤ 整步、帧率一致性最差 **1.97%** |
| 安全负对照做了吗 | 做了（27 项，26 通过）；唯一失败是真缺口 `.canary-tmp` 未被忽略，属 S01-B 待办 |
| 有什么新发现 | `arrivalSnapAngle` **不是**结构性 0（推翻 F15 的强表述）；`MAX_TURN_DURATION` **不是**死代码（推翻 CAMERA-02 的结论） |

---

## 1. 基线核验（任务 A · R-00）

| 项 | 实测 | 结论 |
| --- | --- | --- |
| 固定 SHA | `e93410365bb8326e08c056e3633efae5a04ba8c0` | 与任务书一致 |
| 父提交 | `git rev-parse HEAD^` 已记入 `manifest.json` | 一致 |
| 当前分支 | `fix/m01-camera-03-red` | 独立分支，未改 `main` |
| `main` | 未触碰（`manifest.json:main`） | 未动 |
| 工作区 | `worktreeDirty: true`（仅本轮新增/修改） | 见 §12 |
| 远端 | 未推送 | 见 §15 |

**质量门禁（首次结果，未复跑掩盖）**：

| 门禁 | 命令 | 结果 |
| --- | --- | --- |
| 依赖 | `npm ci` | 0 |
| 类型 | `npm run typecheck` | 0 |
| 静态 | `npm run lint` | 0 |
| 证据安全 | `npm run evidence:check` | 0（扫描 155 文本、跳过 84、0 命中） |
| 生产构建 | `npm run build` | 0（1.61 s） |
| 浏览器 | `npm run test:e2e` | **101 passed**（5.3 min） |

原始输出：`docs/evidence/m01-camera-03/red/logs/{gates-static,vitest-full,build,e2e}.txt`。

**全量 Vitest 首次结果**（这是本阶段唯一一次「全量」，之后所有运行都是分套件）：

```text
Test Files  1 failed | 47 passed (48)
     Tests  42 failed | 649 passed (691)
```

唯一失败文件是 `tests/engine/camera-leg-matrix.test.ts`——**红全部集中在本阶段新建的那一个文件里**，既有 47 个文件仍全绿。这一条本身就是「没有改坏既有行为」的证据。

> **未运行**：旧 canary（`scripts/m01fc-canary.mjs`）。按任务 F 禁止运行；§10 用「脚本哈希跑前跑后一致」证明它确实没被跑。

---

## 2. 量测接线与文件级差异（任务 B）

### 2.1 改了什么（只加观察器，不改行为）

```text
src/engine/camera/CameraLegTrace.ts    | 147 +++++++++++++++++++++++++++++++++
src/engine/camera/CameraMotion.ts      |  13 ++-
src/engine/camera/CameraOrientation.ts |  93 +++++++++++++++++++++
3 files changed, 252 insertions(+), 1 deletion(-)
```

唯一的一处 `-1` 是 `CameraMotion` 里把一个内联 getter 展开成带注释的转发，**没有删除任何逻辑**。

1. **`CameraOrientation`** 新增 `OrientationProbe`（`demand/limited/aligned` 四元数、`limitedStepRad`、`limitShortfallRad`、`preSnapResidualRad`、`snapped`、`stepped`、`raw`、`delta`）。
   关键实现点：`fillProbe()` 在 `solve` 的**两条出口**都写快照——正常 ⑤→⑥ 路径与「目标与镜头重合」早退路径。只写第一条会让调用方读到**上一帧**的值（本轮实测踩过，27 条腿命中）。
2. **`CameraMotion`** 暴露 `orientationProbe`。
3. **`CameraLegTrace`** 帧级新增 10 个字段、摘要级新增 8 个字段；新增 `quaternionAngleDeg()`；`maxAccelBody` 明确**排除末帧**。

### 2.2 行为中性的证明（不是声明，是对照）

`tests/fixtures/camera-pose-baseline.json` 是在 **`e934103`、且 `git stash push -- src`（未加接线）** 时捕获的 42 行位姿指纹；`camera-measurement-parity.test.ts` 逐腿比对帧数与指纹（`fnv1a` + `toExponential(17)`，不量化）：

```text
44 passed (44)   # 42 腿指纹 + 帧数 + 2 条确定性自检
```

**探针 M-11 反过来证明这把尺子不是橡皮图章**：把 `signature()` 掺进 `performance.now()` 后，**44 例里 43 例立刻变红**。

> 为什么不用 `node:crypto`：`tsconfig.json` 的 `types` 只有 `vite/client`，引 Node 内置模块会让 `tsc` 直接报错。

---

## 3. 量测契约（任务 B 的四条，全部已证）

| 契约 | 判定 | 实测 |
| --- | --- | --- |
| 快照属**本帧**（不是上一帧） | `probeRaw === raw` | 42/42 相等（容差 1e-9） |
| 末帧恒等式 `lastFrameAngle = ⑤limitedStep + ⑥snapCorrection` | `camera-arrival-contract` | 全部 < 1e-6，**四分量互不冒充** |
| `preSnapResidual` 读的是**限速后**姿态 | 残差 ≤ 整步 | 42/42 成立 |
| 帧率一致性 | 同 `raw` 区间**累计转角 ÷ 实际耗时** | 30/60/120/240 fps = 14.984 / 14.844 / 14.663 / 14.551 °/s，最差 **1.97%** |

**帧率一致性这一条纠正了一个会造假的写法**：原写法「同一帧号比瞬时角速度」在 30 fps 与 240 fps 之间读到 **180%** 的假差异——那是指标定义错误，不是产品抖动。改为区间累计后回落到 1.97%。

### 3.1 `ε_float` 从 1e-9 校准为 1e-5（依据独立数值实验，不是拍脑袋）

`camera-precision.test.ts` 输出 `[M01C3-PRECISION]`：固定「剩余角 / 单步 = 1.5」时，相对超调上确界 **7.976e-6**；剩余角 ≥ 2 倍步长时回落到 **1.33e-12**（纯浮点）。

原因：`angleTo` 在 `dot → 1` 处导数发散，比值 1.5 恰好落在最坏点。故 `EPS_FLOAT = 1e-5`（覆盖 7.976e-6 并留一个量级），而不是 1e-9。

---

## 4. 数值与单位验证（任务 C：9 项）

| # | 验证项 | 结果 |
| --- | --- | --- |
| C1 | 模型完整性 `\|P(sₙ) − P(sₙ₋₁)\| / dt` vs 产品 `speed` | 963 帧 **0 违规**，最差 7.14e-14 ⇒ 产品位置序列确实就是 `P(s) = 轨道点 + 偏移` |
| C1b | 逐帧采样低估瞬时速度 | 最大比 **2.622**（L05 s=0.5062：瞬时 462.5 vs 逐帧 176.4）⇒ 逐帧差分不能当瞬时速度 |
| C2/C3 | 向量和 / 模长和 / 真实模长 | 保守上界 `bound/actual` = **1.014–1.244** |
| C23b | Q-07：向量合成 vs 位移差分 | **4.55e-12** |
| C4 | 包络导数链式求导 | 峰值 = `1.5 / edge = 8.3333`（不是 `1.5`，也不是 `1.5/(edge·arc)`） |
| C5 | `r₄/r₅` 量纲（不再额外除 arc） | 细扫 800 步后比值 **2.48–4.11** |
| C6 | 物理宽度 ≠ 进度宽度 | `edge=0.18` 在 14.17 弧长腿 = **2.55 u**，在 148.92 腿 = **26.81 u**，差 **10.51 倍** |
| C7 | 包络不抹平端点 | 端点偏移 **6.6375–7.8146 u** |
| C9 | 固定采样 vs 自适应细分 | 固定 96/401/逐帧 = **108.4 / 207.2 / 321.2**（L06）⇒ 固定采样**不收敛** |

**「上界与实测差 ≤5%」在数学上不可满足**（正交时比值恰为 `1/√2`），本轮按 Q-07/Q-08 改写为「向量合成 vs 位移差分」与「反向验上界」，并在报告里保留原表述作为**被撤销的判据**（见 §13）。

---

## 5. RED 矩阵结果（任务 D）

14 条判据 × 42 条有向航段（`L01…L42`，21 正向 / 21 反向，固定 7 节点种子路线，60 fps）。

### 5.1 判据分布（`[M01C3-TALLY]`，首轮实测，此后未改）

| 判据 | 阈值 | pass | fail | record | pending | deferred |
| --- | --- | --- | --- | --- | --- | --- |
| #1 起点 = 出发停靠位 | ≤ 1e-9 | **42** | 0 | | | |
| #2 终点 = 该方向抵达位 | ≤ 1e-9 | **42** | 0 | | | |
| #3 巡航前视误差峰 | ≤ 30° | 18 | **24** | | | |
| #4 巡航前视误差均值 | ≤ 15° | 20 | **22** | | | |
| #5 超 40° 持续时长 | ≤ 0.2 s | 18 | **24** | | | |
| #6 非末帧角速度 | ≤ ω·(1+ε) | **42** | 0 | | | |
| #7 抵达强制对齐残差 | ≤ 1e-6 rad 且整步 ≤ ω·dt | 0 | **42** | | | |
| #8 出发绝对残余 | ≤ 30° | 36 | **6** | | | |
| #9 出发超额（诊断） | 仅记录 | | | 42 | | |
| #10 伴轨偏移模长 | ≤ maxOffset | **42** | 0 | | | |
| #11 轨道参考速度 | 恒等式，不判 | | | 42 | | |
| #12 镜头绝对速度 | `V_max` 未授权 | | | | 42 | |
| #13 相对速度（空间对齐） | 候选 D 未实现 | | | | | 42 |
| #14 体内加速度收敛（4 档帧率） | 相邻档 ≤ 10% | 0 | **42** | | | |
| #15 末端前视退化 | 0 帧 | 0 | **42** | | | |

合计 **42 红**。`#9/#11` 只记录不判、`#12` 待授权、`#13` 待实现——这四类**不许混进失败**。

### 5.2 六件套（每组运行都齐全）

每个套件的可复现命令、量测脚本、有效配置、固定 SHA、原始数据、退出码 + 证据哈希，全部在：

```text
docs/evidence/m01-camera-03/red/
  manifest.json     # HEAD / 父 / main / 工作区状态 / cameraConfigSha256 / packageLockSha256 / 逐套件退出码
  hashes.txt        # 采集器自身产物哈希
  hashes-all.txt    # 整个证据目录 106 个文件的 SHA-256
  raw/*.report.json # vitest 原始 JSON（精确计数）
  raw/*.data.json   # 从 stdout 抽出的 [M01C3*] 结构化数据
  stdout/*.txt      # 未裁剪的原始 stdout
  logs/             # 六道基线的原始输出
  probes/           # 21 枚探针（逐枚补丁、命令、退出码、失败用例名、还原哈希）
  security/         # S01-B 负对照
```

---

## 6. 首次失败清单（任务 G：具体到断言）

**首次失败** = 第一次运行 `camera-leg-matrix.test.ts` 时的第一个失败用例 `L01 departure→encounter`，其 `message` 由以下三条行为量拼成：

```text
#7  抵达强制对齐残差: 判据「残差 ≤ 5.73e-5° 且整步 ≤ 1.5852°」，实测 preSnap=0.0514° 整步=0.0514°
#14 体内加速度收敛:   判据「相邻档 ≤ 10%」，实测 498.8 / 616.9 / 699.2 / 723.7
#15 末端前视退化:     判据「0 帧」，实测 2 帧退化，最小距离 0.00e+0 u
```

### 6.1 `#7`（42/42 红）——本轮最硬的一条

`[M01C3]` 逐腿数据里，`preSnapResidualDeg` 的最小值是 **0.002°**（L38），判据 `1e-6 rad = 5.73e-5°`，即**最小残差也是判据的 35 倍**；最大值 **101.99°**（L09）。分档：

| 区间 | 腿数 | 代表 |
| --- | --- | --- |
| < 0.01° | 4 | L38 0.002°、L37 0.003°、L39 0.004°、L21 0.009° |
| 0.01°–0.1° | 30 | L03 0.009°、L01 0.051°、L15 0.075° |
| 0.1°–10° | 2 | L11 3.09°、L18 5.89° |
| > 10° | 6 | L05 11.09°、L42 13.00°、L12 17.74°、L17 21.00°、L06 24.97°、**L09 101.99°** |

（4 + 30 + 2 + 6 = 42，与 `[M01C3]` 逐腿数据逐条对齐。）

### 6.2 `#8` 出发绝对残余（6/42 红）

| 腿 | 残余 |
| --- | --- |
| L32 courage→encounter | **104.53°** |
| L19 wish→departure | **99.59°** |
| L31 courage→departure | **95.06°** |
| L37 guardian→departure | **75.66°** |
| L38 guardian→encounter | **58.80°** |
| L39 guardian→eternity | **58.79°** |

### 6.3 `#14` 体内加速度收敛（42/42 红，且**不是**量测问题）

`maxSpeedStep`（含抵达帧 `speed=0`）的尖峰随 fps 线性放大（60 fps vs 240 fps），会造成 42/42 的**假红**。本轮新增 `maxAccelBody`（排除末帧）作为「顿挫」的正确量，**换成它仍然 42/42 红**：

```text
L03  30/60/120/240 fps = 2928.4 / 6566.8 / 10764.3 / 20284.3
L01  30/60/120/240 fps =  498.8 /  616.9 /   699.2 /   723.7
```

所以这是**真实不收敛**，不是测量错误——如实保留为红。

### 6.4 `#15` 末端前视退化（42/42 红）

每腿末帧（部分腿 1–2 帧）的 `lookTarget` 与 `position` 距离为 **0.000e+0 u**。原因已定位：`solve` 的「目标与镜头重合」早退分支（`TO_TARGET.lengthSq() < 1e-12`）——**42/42 抵达帧都走这条出口**。

---

## 7. 失败归因（任务 E：四类必须分清）

| 归因 | 条目 | 说明 |
| --- | --- | --- |
| **真实行为缺陷** | `#7` 42、`#14` 42、`#15` 42、`#8` 6、`#3/#4/#5` 24/22/24 | 全部由角度 / 速度 / 位移触发 |
| **量测错误（本轮已修）** | 2 处 | ① `solve` 早退分支不写快照 → 27 腿读到上一帧值；② `snapCorrectionDeg` 用 `alignedQuaternion` 算 → 与 `lastFrameAngle` 恒相等（早退帧的真实对齐发生在 `CameraMotion`）。均已在 §2.1/§3 修正并被 M-17 反向钉住 |
| **环境失败** | 0 | 无一条红来自环境；每套件退出码与计数已逐条记录 |
| **未决策略** | `#12` 42 | `POLICY_PENDING`：`V_max` 未授权 |
| **未实现** | `#13` 42 | `DEFERRED_TO_GREEN`：候选 D 未实现 |

**另有一条独立缺陷（本轮新发现，未列为判据）**：L03 折角处一帧位置位移 **3.19 u**，而同帧轨道点只走 **0.288 u**。切向细扫证明曲线切向连续（±1e-7 处转角 0.01°），故跳变来自 `CameraMotion` 的 `deviation`/`join` 补偿与伴轨偏移方向剧变，**不是轨道几何**。这条不进 14 条判据，作为 GREEN 阶段的候选缺陷记录。

---

## 8. 变异探针结果（任务 D：19 枚，全部有结论）

执行器：`scripts/m01c3-mutation-probes.mjs`——每枚**只改一处、跑一次、立即还原**，并校验文件 SHA-256 与改前一致（21/21 还原成功）。判据「咬住」的判定：**新增失败用例** 或 **`[M01C3-TALLY]` 任一键变化**。

| ID | 改动 | 状态 | 新增失败 | 判据变化 |
| --- | --- | --- | --- | --- |
| M-01 | 丢掉 `speedProfile` | **NO_BITE** | 0 | — |
| M-01b | 【补充】只打开 `speedShaping=1`（不改 src） | **BIT** | 0 | `#4` fail 22→17、`#5` 24→22、`#8` 6→5、`#14` 42→41（共 8 键） |
| M-01c | 【归因】shaping 打开 + 丢掉 profile | **NO_BITE** | 0 | — |
| M-02 | `N_h` 退回水平垂线 | NOT_APPLICABLE | — | 符号不存在（`grep` 0 命中） |
| M-03 | 包络 `σ ≡ 1` | **BIT** | 1 | `C4 包络导数链式求导` 转红 |
| M-04 | `ceiling` 退回死代码写法 | **BIT** | 0 | `#8` fail 6→4 |
| M-05 | `arrivalSnap` 强制写 0（伪造指标） | **NO_BITE** | 0 | — |
| M-06 | 入场段套伴轨偏移 | NOT_APPLICABLE | — | 入场分支在舞台层，6 个套件都不驱动 |
| M-07 | `endOffset` 用烘焙几何 | **BIT** | 0 | `#14` fail 42→39 |
| M-08 | `isAtNodeArrival` 只试正向 | **NO_BITE** | 0 | — |
| M-09 | `requiredRateAt` 用全局 `t` | **NO_BITE** | 0 | — |
| M-10 | `peakSpeedOf` 不加 `deviation` | ALREADY_PRESENT | — | 现状即如此 |
| M-11 | 采样用 `performance.now()` | **BIT** | **43** | `camera-measurement-parity` 44→1 |
| M-12 | 证据不写 `gitSha` | NOT_APPLICABLE | — | 无用例断言 `manifest.json` |
| M-13 | canary 用 `...process.env` | NOT_APPLICABLE | — | S01-B 未实施 + 旧 canary 禁跑 |
| M-14 | `splitLegAtNodes` 忽略 `via` | **NO_BITE** | 0 | — |
| M-15 | 出发残余直接比 0 | ALREADY_PRESENT | — | 判据已是绝对值 |
| M-16 | `MIN_CHORD_ARC` 调回 0.6 当下界 | POLICY_PENDING | — | 当前恰为 0.6，改即替用户拍板 |
| M-17 | `snapCorrectionDeg` 只读 `aligned` | **BIT** | 1 | 末帧恒等式转红（正是本轮修掉的量测缺陷） |
| M-18 | 角速度阈值写回 `95` | **BIT** | 0 | **`#6` fail 0→32** |
| M-19 | `introExcessDeg` 顶替 `introResidualDeg` | **BIT** | 0 | `#8` fail 6→3 |

**分布：咬住 8 / 未咬住 6 / 不适用 4 / 现状即缺陷 2 / 待授权 1 = 21。**

### 8.1 四枚探针的结论值得单独读

1. **M-18（`95` vs `95.110994`）**：`#6` 由 42 绿变 **32 红**。这证明「95 是 95.111 的四舍五入」不是容差问题——写 `95` 会直接造假红，所以必须用解析式 `ω = maxTurnRate × 180/π`。
2. **M-19（用超额顶替残余）**：`#8` 由 6 红变 **3 红**，即「减巡航中位数」会**抵消 3 条真实失败**（L19、L37、L38 一类正是中位数能吃掉的那种）。R2 撤销该口径是对的，本轮有了判别力证据。
3. **M-05（把 `arrivalSnapDeg` 伪造为 0）**：**没有任何用例变红**。这不是缺陷，而是决策 ③ 生效的证明——判据已经换成 `preSnapResidual`，该字段不再承担判决职责，伪造它骗不到测试。M-17 则从反面证明：真正需要守的是 `snapCorrectionDeg` 的取数路径。
4. **M-01 / M-01b / M-01c 三枚连读**：`runLeg` 默认 `speedShaping = 0`，`buildSpeedProfile` 直接返回 `null`，所以 M-01 注入的是**死点**（NO_BITE）。M-01b 只把 shaping 打开、不动 src，判据分布立刻变 8 个键——说明矩阵**看得见**曲率自适应；M-01c 两者叠加又回到基线，说明**整条 shaping 效应都经由 `speedProfile` 流动**。结论：M-01 的未咬住是**被测配置**问题，不是判据不敏感；GREEN 阶段需要补一条 `speedShaping > 0` 的用例。

### 8.2 六枚「未咬住」的处理

M-01（已解释）、M-05（决策 ③ 生效）、M-08（反向抵达守卫无用例）、M-09（`requiredRateDeg` 只是 record 字段，结构上不可能咬住）、M-14（`via` 变体无用例）、M-01c（归因项）。

其中 **M-08 / M-14 是真实覆盖缺口**，已列入 §11，不得包装成「已覆盖」。

---

## 9. 与 R1 / R2 普查的对账

`docs/plans/M01-CAMERA-03-RED-MATRIX.md` §2.1 的 42 行「基线」列与本轮实测逐行对照：

- 红名单**完全一致 24 条**（`only mine` 与 `only r2` 均为空集）；
- 24 条误差峰全部吻合到 **±0.05°**（例：`departure→guardian` R2 `147.4°` / 本轮 `147.44°`；`wish→departure` R2 `99.6°` / 本轮 `99.59°`）。

这条对账证明 R2 的 42 腿数据**可复现**。但按任务 F，它仍然只作**研发参考**：R1/R2 的脚本放在系统临时目录、没有入库，别人拿不到就无法复核，因此**不能宣称「被独立复现」**——「可复现」的定义是自带六件套（§5.2）。

---

## 10. S01-B 安全负对照（任务 F）

脚本：`scripts/m01c3-security-negative-control.mjs`。**27 项检查，26 通过，1 失败**；证据 `docs/evidence/m01-camera-03/red/security/`。

### 10.1 实际拒绝上传（8 组负对照 + 1 组正对照）

| 输入信号 | 期望 | 实测 |
| --- | --- | --- |
| `browser=success` | 拒绝 | `allow=false` |
| `sanitize=failure` / `skipped` | 拒绝 | `allow=false` |
| `scan=failure`（**失败开放的原始形态**） | 拒绝 | `allow=false` |
| `scan=skipped` | 拒绝 | `allow=false` |
| 四项齐备但 `staged=0` | 拒绝 | `allow=false` |
| 四项齐备但清单缺失 | 拒绝 | `allow=false` |
| 信号全空 | 拒绝 | `allow=false` |
| 四项齐备 + `staged=3`（**正对照**） | 放行 | `allow=true` |

每组都额外校验了**拒绝理由非空**（「拒绝了但说不清为什么」不算通过）。退出码契约守住：`artifact-gate` 恒以 **0** 退出，负对照只**读**不**改**。

### 10.2 产物清理

合成报告落盘 → `rm` 暂存目录 → 断言 `exists=false`（通过）。合成凭据全程只在脚本内构造，输出只含布尔 / 计数 / 规则名 / 变量名。

### 10.3 一条重要的**设计澄清**（我最初的断言写错了）

第一版断言是「清洗后不含凭据字面量」——实测**失败**，因为 `sanitizePlaywrightReport` 用 `pick(...ALLOW)` 只做**结构白名单**（`config.env` 整块削掉），**从不改写字符串内容**；`redactText` 只被 `collectRedactionTally` 用来统计，不写回。

这不是缺陷而是分工：**清洗削结构 → 扫描查内容 → 门禁在扫描失败时拒绝**。断言据此改为验证真实契约，并补了一条 **fail-closed 闭环**：把真实复扫结果（命中 2 处 `auth-header` / `credential-env-pair`）喂给门禁 ⇒ `allow=false`。

### 10.4 唯一失败项（真缺口，属 S01-B 待办）

```text
`.canary-tmp` 未被 .gitignore 覆盖 —— git check-ignore 无输出
```

⇒ 旧 canary 若清理失败，残留会被 `git add -A` 带进提交，这正是 S01 的复现路径。S-04 未实施，本轮不关闭。

### 10.5 未运行旧 canary 的证明

跑前 / 跑后对三件产物取哈希并比对，完全一致：

```json
{"canaryJson":"1f5dace3…ef01","canaryTmpExists":false,"canaryScriptSha":"63ef9524…edfc"}
```

凭据轮换状态：**`USER_ACTION_UNCONFIRMED`**（只有用户能确认，本报告不作任何「已轮换」的声称）。

---

## 11. 未运行项目 / 未覆盖维度（必须与结论一起读）

任务 D 要求 10 个覆盖维度，以下 **4 个未覆盖**，本报告的结论**不覆盖**它们，GREEN 阶段不得据此关闭：

| # | 维度 | 现状 | 缺口 |
| --- | --- | --- | --- |
| 1 | **多固定种子** | 只有一条固定 7 节点 `ROUTE` | 没有第二套种子路线，「42 腿」是单路线枚举 |
| 2 | **参数实时修改与计划冻结** | `camera-runtime-states` 覆盖暂停/恢复/改道/异常 dt | 未覆盖运行中改 tuning、也未覆盖「改参数时的计划冻结」 |
| 3 | **Camera Lab 状态所有权** | 未覆盖 | `labLoop` / `arrivalWindow` 由 `StarfieldStage` 持有，6 个套件都不驱动舞台（M-06、M-08 未咬住同因） |
| 4 | **真实浏览器位姿与采样生命周期** | 只作基线门禁跑过 101 例 | 未作为 RED 断言（没有浏览器内的位姿/进度一致性用例） |

另有两项按任务书**不得运行**：旧 canary（F）、候选 D 相关实现（`#13` 保持 `DEFERRED_TO_GREEN`）。

`#12`（绝对速度预算）保持 `POLICY_PENDING`：`V_max` 未授权，本轮只记录数据（`cameraPeakSpeed` 与 `railPeakSpeed` 的逐腿比值已入库）。

---

## 12. 本轮变更文件

**修改（3，只加量测，行为中性已证）**

```text
src/engine/camera/CameraLegTrace.ts
src/engine/camera/CameraMotion.ts
src/engine/camera/CameraOrientation.ts
```

**新增（12）**

```text
tests/engine/red-harness.ts                     # 42 腿枚举、量测辅助、EPS_FLOAT/OMEGA_DEG
tests/engine/pose-signature.ts                  # FNV-1a 位姿指纹（不引 node:crypto）
tests/engine/camera-measurement-parity.test.ts  # 44 例：接线行为中性
tests/engine/camera-precision.test.ts           # ε_float 定标 + 1e-6 rad 分辨率
tests/engine/camera-arrival-contract.test.ts    # 7 例：抵达量测契约
tests/engine/camera-math-contract.test.ts       # 10 例：C1–C9 数值与单位
tests/engine/camera-runtime-states.test.ts      # 5 例：暂停/恢复/改道/异常 dt
tests/engine/camera-leg-matrix.test.ts          # 14 判据 × 42 腿（RED 主体）
tests/fixtures/camera-pose-baseline.json        # 未接线时的位姿基线
scripts/m01c3-red-evidence.mjs                  # 证据采集器
scripts/m01c3-mutation-probes.mjs               # 21 枚探针执行器
scripts/m01c3-security-negative-control.mjs     # S01-B 负对照
```

**未提交、未推送**：全部改动留在 `fix/m01-camera-03-red` 工作区，等复审。

---

## 13. 修订记录（追加，不删除历史失败证据）

任务要求「保留历史结论的修订记录」。以下三条是**本轮实测推翻了 R1/R2 或 CAMERA-02 的表述**，原结论保留在各自文档里，此处只追加修订：

1. **`arrivalSnapAngle` 不是结构性恒 0（修订 F15）**。R2 的 F15 说该字段「在 ⑥ 之后测、量不到残差」。实测：42/42 抵达帧的 `lookTarget` 与 `position` 距离为 **0.000e+0**，`solve` 走「目标与镜头重合」早退分支，⑥ 根本不执行 → 该字段读到的**正是真实残差**（L09 = 101.99°，非零 42/42）。结论仍然成立的部分是「语义混装、不能当判据」（M-05 证明伪造它也骗不到测试），**被推翻的部分**是「恒 0」与「量不到」。
2. **`MAX_TURN_DURATION` 不是死代码（修订 CAMERA-02 §5 的结论）**。`ceiling = min(base×2.5, 8)` 在 `base > 3.2 s` 时确实生效。探针 M-04 恢复旧写法（`max(base×FACTOR, min(base, MAX))`，恒等于 `base×FACTOR`）后，`#8` 由 6 红降到 **4 红** ⇒ 8 秒上限对至少 2 条腿是**起作用**的。CAMERA-02 修掉旧写法是对的，但「8 秒这条约束从来没有生效过」这句话**不成立**。
3. **`#14` 的口径与 `#15` 的新增**。`#14` 原口径 `maxSpeedStep` 含抵达帧 `speed=0` 的尖峰，随 fps 线性放大，会造成假红；已改为 `maxAccelBody`（排除末帧），并如实报告它**仍然 42/42 红**（真实不收敛）。`#15`（末端前视退化）为本轮新增判据，R2 无此项。
4. **被撤销的判据表述**（不是放宽，是换成能被解释的那一条）：`ε_float` 1e-9 → **1e-5**（§3.1）；「逐帧角速度 `95+1e-6`」→ **`ω·(1+ε_float)`**，`ω = maxTurnRate×180/π`；「上界与实测差 ≤5%」→ **Q-07 向量合成 vs 位移差分**；「抵达硬转」`arrivalSnapDeg` → **`preSnapResidual` + `lastFrameAngle`**。既有判据（30°/15°/0.2 s/1.58°/8.05）**一条未改**。

---

## 14. 下一阶段（GREEN）实现边界

**允许**（承接本轮证据）：
1. 修 `#15` 末端前视退化：早退分支必须给出非退化的前视落点（当前距离 0.000e+0 u）。
2. 修 `#7` 的抵达：先定性「`1e-6 rad` 判据 vs 实测最小 `3.5e-5 rad`」的 35 倍差距——**是要算法收敛，还是要判据换口径，必须由用户裁**；不允许 GREEN 自行放宽。
3. 修 `#14`：`maxAccelBody` 在 4 档帧率下不收敛，需要**空间对齐**（候选 D）或时间重采样，二选一需授权。
4. 修 `#8` 的 6 条出发残余（首推 `courage→encounter` 104.53°）。
5. 修 `#3/#4/#5` 的 24/22/24 条巡航误差。
6. 补 §11 的四项覆盖缺口，尤其 `speedShaping > 0` 的用例（M-01 已给出死点证据）。
7. 折角跳变（§7 末条）作为候选缺陷单独立项。

**禁止**（任务书冻结项，本轮未触碰，GREEN 亦不得先做）：
- 改正式默认参数（`speedShaping=0`、时长、构图）——P1–P6 未授权；
- 冻结 `V_max`（`#12` 保持 `POLICY_PENDING`）；
- 合并 `0c5b5a8`、改 `main` 或集成分支、进 M02；
- 删除 / 移动星辰与可见星轨；
- 放宽任何既有断言（30°/15°/0.2 s/1.58°/8.05）。

---

## 15. 状态

**`RED_READY_FOR_REVIEW`**

理由：RED 已**建立**且**有判别力**——42 条红全部由行为断言触发（§6），21 枚探针有 8 枚咬住并如实记录 6 枚未咬住（§8），量测四条契约已证（§3），安全负对照 27 项 26 通过（§10），证据含六件套与 106 文件哈希（§5.2）。

**本报告不主张**：
- 不主张覆盖任务 D 的全部 10 个维度（§11 明确列 4 项未覆盖）；
- 不主张 `.canary-tmp` 缺口已关闭（§10.4）；
- 不主张凭据已轮换（`USER_ACTION_UNCONFIRMED`）；
- 不主张 RED 被独立复现（R1/R2 只作研发参考，§9）；
- 不主张任何默认参数已获授权（P1–P6 未授权）。

**未提交、未推送**：改动全部留在 `fix/m01-camera-03-red` 工作区，等复审决定是否入库。

---

# 附录 A — R1 修订（`M01-CAMERA-03-RED-R1`，追加，不删除 §1–§15）

> 本节是**追加**：§1–§15 是首轮原文，一字未改（含首次失败的断言原文、19 枚探针的旧口径结论、`RED_READY_FOR_REVIEW` 状态）。凡与本节冲突的，以本节为准，并在文中显式标注「修订」。
>
> 本轮**没有**提前实施任何 GREEN 修复；`main`（`e7193fc`）与集成分支未动；未进入 CAMERA-03-A / M02。

## A.1 成果固化（先固化，再补维度）

| 项 | 值 |
| --- | --- |
| 分支 | `fix/m01-camera-03-red` |
| 父基线 | `e93410365bb8326e08c056e3633efae5a04ba8c0`（未变） |
| 检查点提交 | **`4117896b04c738e085e8d025bc1d82c3a0d8c7da`**（已推送，`origin` 一致） |
| 观察性接线差异 | 252 增 / 1 删，3 个 `src` 文件 |
| 探针涉及的 15 份被改文件 | 哈希全部还原一致（见 `probes/summary.json` 的 `restored.files[]`） |

**没有包装成「全部 RED 验收通过」**：检查点提交信息里写明「检查点，非 RED 验收通过」，本节 §A.11 给出本轮状态，且明确列出未覆盖项与未关闭缺口。

## A.2 维度 A：多固定种子（新增 `camera-seed-sweep.test.ts`，13/13 通过）

- 种子：`20260421`（基准）、`1`、`7`、`131`、`7717`；每种子跑 **6 条相邻段 + 3 条最难跨段** = 9 条，共 **45 条**航段轨迹。
- 夹具**生产派生**、零手抄：`tests/fixtures/journey-orbit.ts` 的 `orderForSeed / anchorsForSeed / adjacentPairsForSeed` 直接从 `createOrbitPlan` 的锚点顺序生成；坐标复制一份防污染。
- 「最难跨段」按 **内部折角数降序 → 弧长降序 → `pair` 升序** 完全确定排序，不依赖遍历顺序。
- 结论：① 每种子里**至少有一条**判据红（红不是单一种子的巧合）；② 基准种子 **42 条一条没少**（`legs.length === 42`）；③ S-03 绕开缓存重建两次 `createOrbitPlan`，`totalLength` 与 `stances.u` 逐位相同（确定性的正对照）；④ S-04 同一有向对在不同种子下**坐标不变、`u` 与折角位置变化**——这是「种子只改顺序」的直接证据。
- 一并把 15 条判据从矩阵测试里提取成 `tests/engine/leg-checks.ts`（种子普查与矩阵共用一份实现）。提取后矩阵 tally **逐键相同**（`#1:pass 42 … #15:fail 42`），证明确实是纯重构。

## A.3 维度 B：参数修改与计划冻结（新增 `camera-param-freeze.test.ts`，6 通过 / **1 红**）

- `desired / pending / effective` 三分：`CAMERA_TUNING_BOUNDS[].rebuild` 把 18 个可调键分成 `live`（`lookAhead.*`、`orientation.*`、`companion.*`、`fov`）与 `segment`（`cruiseSpeed / minDuration / maxDuration / arrivalDistance / arrivalRise / speedShaping`）。**声明与实测一致**（B-07），并带敏感度正对照（不敏感就断言失败，防空过）。
- 计划冻结（B-01）：飞行中改 `segment` 类参数**不污染执行中计划**——长腿上 `duration` 钉在 8.0 s；敏感腿 `courage→guardian` 上 `1.5716 → 3.0462`（只在**下一段**生效）。
- **B-03 红（真实缺陷）**：中段把 `companion.midLateral` 从 2.6 拉到 0，`update(0)` 单帧位移 **2.6 u**，是正常一帧步长（1.018 u）的 **2.554 倍** ⇒ 相机瞬移。影响面仅限 Camera Lab（生产旅程不调该接口），但「伴轨参数改动当帧生效」与「镜头不许瞬移」在语义上冲突，需 GREEN 决定是给伴轨换参数加过渡还是要一段缓冲。
- **「参数有声明 ≠ 参数有影响」**（B-01 首版就是栽在这里）：`cruiseSpeed` 在 `departure→guardian` 上**完全无效**（撞 8 s 上限），`maxDuration` 只在长腿上（8→9）有影响，`arrivalDistance` 只在 `eternity→wish`（3.6763→3.6272）敏感。所以对照必须挑敏感腿，否则「改了没反应」会被误读成「参数没生效」。

## A.4 维度 C：Camera Lab 状态所有权（新增 `camera-lab-ownership.test.ts`，10/10 通过）

- **C-01 就是 §VIII 要求的 M-08 目标用例**：`isAtNodeArrival` 从 `StarfieldStage` **纯提取**到 `src/engine/orbit/leg-resolution.ts`（逻辑逐字不变），于是可在无 WebGL 环境下用真实正反抵达帧验证「两侧都认」（separation **14.4 u**）。并加了 `forwardOnly` 退化自检（`[true,false]`）——否则「两侧都对」与「恒为真」分不开。M-08 探针据此**由 `SURVIVED` 转 `KILLED`**（见 §A.9）。
- 覆盖：连续改道（目标取轨道末端 `guardian`，剩余弧长 **86.37 → 58.08 → 32.76** 单调递减）、改道首帧连续（jump `3e-6`，转角 `7.1e-5 rad ≤ 0.02767`）、不是停靠位就不给 `arrive`、存档键与旅程状态**分离**、导出物只含 18 个可调字段、`pending` 只报 `segment` 键、`resetLabTuning()` 返回的是 `CAMERA_TUNING` **本体**（`aliased=true`，保护靠 `withTuningNumber` 返回新对象）、导入不静默、相邻段首尾相接。
- 明确**不把 Lab 调试状态当旅程状态**：Lab 的暂停/重播/循环不进 `JourneyState`，两者只有「当前位姿」一个接缝。

## A.5 维度 D：真实浏览器位姿（新增 `camera-poses.spec.ts` + `m01c3-browser-poses.mjs`）

真实产品页 + Playwright，逐帧记录 **位置 / 四元数 / 两个时间步（舞台 `frameDelta` 与控制器 `motionDelta`）/ 航段身份 / 空间进度 / 有效配置版本 / 四个求解分支标志**。判据统一在 Node 侧算（与 `m01camera-acceptance.mjs` 同套路），浏览器只采集。

| 镜头 | 内容 | 结果 |
| --- | --- | --- |
| `P-01-reverse-08` | 反向穿越：`u:1.0000 → wish`（途经 fortune、eternity） | 107 可动帧，进度**零回退**；`maxBudgetRatio = 1`（逐帧转角恰好压在 ω·dt 上，限速器全程工作） |
| `P-02-pause-redirect-09` | `courage→guardian` 途中暂停 → 改道永恒星 | 冻结 19 帧：位置漂移 **0**、姿态漂移 **0**、`frameDelta/motionDelta` 全 **0**；恢复首帧 jump **0.000364 u**（常规步长的 **0.0013 倍**）、转角 **0.155°**（预算 7.92°） |
| `P-03-lifecycle` | 采样生命周期 | 停止后 `atStop=later=16`（rAF 真的取消了）；重开从 1 帧开始 |
| `P-04a/P-04b` | **M-14 的真实改道比较条件**：同一停靠位、同一进度 | 起点同源（位置差 **0.0029 u** = 呼吸相位，姿态差 < 0.1°）；直飞 1 段 vs 改道 **2 段**（航段序列不同 ⇒ 改道真的改了）；抵达残差 0.4506° vs **0.0149°** |
| `P-05-adjacent` | 顺路直飞对照 | 未触发限速（7.72° < 9.51° 预算）——与 P-01 的 `=1` 形成对照 |

**最终角速度**：两处改道镜头末 6 帧最大值 **0.042°/s**，`arrivalSnapDeg` 0.0149–0.13°；末帧 `phase = settled`、`traveling = false`（采样窗口覆盖到停稳）。
**有效配置**：新增只读入口 `getEffectiveTuning()` 记录 18 个键的运行时值（`revision = 0`，全程未改配置）。`getOrbitSnapshot().tuning` **仍报常量**——那是有记录的缺陷（`M01-CAMERA-03-PRE.md` §P-04、RED-MATRIX 的 V-03 预期红），按 RED 纪律**本轮不修**，也不拿它当有效配置。

## A.6 抵达判据正式裁决（`camera-arrival-adjudication.test.ts`，5/5 通过）

- **`1e-6 rad` 保留，不放宽**（A-05：`EPS_SNAP_RAD === 1e-6`，最小残差 `0.002123°` 是判据的 **37 倍**）。约束对象明确为「**未纳入合法逐帧角度预算的强制对齐修正**」；GREEN 允许在合法预算内精确抵达。
- **42 条失败三分类**（A-02）：`numeric = 0`、`withinBudget = 34`、`hardTurn = 8`。8 条硬转：`departure→courage 11.09°`、`departure→guardian 24.97°`、`encounter→wish 101.99°`、`encounter→courage 3.09°`、`encounter→guardian 17.74°`、`eternity→courage 21.00°`、`eternity→guardian 5.89°`、`guardian→courage 13.00°`。
- **四分量分别记录**（A-01）：上一帧姿态 → 本帧限速后姿态 → 强制对齐后姿态 → 实际完整转角 / 强制对齐修正 / 实际时间步 / 求解分支。恒等式 `lastFrameAngleDeg = limitedStepDeg + snapCorrectionDeg` 实测 < `1e-6`。
- **提前返回路径显式记录**：`degenerateLookTarget = 42`、`limiterExecuted = 0`、`solverSnapExecuted = 0`、`motionSnapExecuted = 42`。也就是说 42 条末帧**全部**走「视线落点与镜头重合」早退，⑥ 一次没执行 ⇒ `arrivalSnapDeg` **不是**结构性恒 0（另加一条断言「42 条必须全部 > 0」，把「伪造恒零」这条路也钉死）。
- **量测可靠性**（A-04）：`1e-6 rad` 附近的四元数量化台阶 **4.44e-11 rad**（判据的 1/22497），相对误差 ≤ 4.5e-5；`1e-8 rad` 转四元数后被 `w` 的四舍五入**抹平成 0**（双精度地板，不是判据误差）。
- **编号对账**（A-03）：101.99° 是 `encounter→wish`，即 R1 的 `L-08`、本稿的 `L09`；本稿 `L08 = encounter→eternity`（残差 0.0100°）。**跨稿只能按 `pair` 名对账，编号会撞**。

## A.7 计划结构 + 一个真实量测 bug（`camera-plan-limits.test.ts`，4/4 通过）

- **时长天花板 = `min(base × 2.5, MAX_TURN_DURATION = 8)`**（L-01）：42 条中 `capped = 30`，其中**撞 8 秒 23 条**（`base ≥ 3.2`，实测恰好 `8.000`）、**撞 `2.5×base` 7 条**（如 `encounter→departure` base 1.5 → 3.75）。全表无一条 > 8 s。
- **切段结构**（L-02）：`departure→guardian` 被切成 **6 段**，首尾相接，弧长和 `148.920752` = 全长。
- **切段连飞**（L-03）：**1083 帧**、`maxFrameStep 0.9031`、`endGap = 0`。
- **L-04**：相邻航段切段返回原段本身（`segments = 1`），这是 M-14 的判别基线。
- **修掉一个真实量测 bug**：`traceLegs` 的帧预算原先只按**首段**时长算（`ceil((adjustment.actual + 1) * fps) + 8`），6 段切分时只跑 230 帧，末帧停在 `u = 0.147`、离抵达位 **23.6 u**——表面上像「切段不收敛」，其实只是**量测长度不够**。改为按所有段求和后同一用例转绿。**这是量测层修复，不是摄像机算法修复**，与产品行为无关。
- **L-01 首版假红的澄清**：`fortune→guardian` 实测 `7.4667` vs `2.5×base = 7.4504`，差 `0.0162369` —— 那正好是 `summary.duration` 的**帧量化**（计划 7.450430 s → 448 帧 → 7.466667 s，差 0.974 帧）。断言改为「落在 `[天花板, 天花板 + 一帧]`」，并把 `maxFrameQuantization = 0.016237` 打进证据，不靠放宽阈值蒙过去。

## A.8 本轮发现的三个真实缺陷（都不是量测问题）

1. **多节点航段未切段 ⇒ 中途节点处镜头瞬移**（新增 `camera-node-jump.test.ts`，**J-01 红**）。
   浏览器 P-01 采到单帧位移 **7.04 u**（中位步长 0.45 u，15.6 倍），发生在 `progress ≈ 0.50`——不是抵达、不是切段边界，之后轨迹又从新位置平滑继续，说明是**轨迹本身断了**。根因：`plan.curve` 是分段拼接曲线，节点处只保证 C0（位置连续），**切向会跳**（fortune 处 `Δu ≈ 0.0024` 内切向转了 ~35°）；伴轨偏移由切向定义（`-T·pullBack + UP·rise + lateral·midLateral`），切向一跳，偏移方向整体跟着跳，模长 3.2 u × 35° ≈ **1.9 u** 的位置跳变，而一帧本来只走 0.07 u。**相邻航段看不到这件事**，因为节点那时在航段端点，被 `startWeight / endWeight` 的锚定窗口吸收。
   | 航段 | 段数 | 未切段 max/中位 | 切段后 |
   | --- | --- | --- | --- |
   | `courage→guardian`（相邻，对照） | 1 | 6.66 | 6.66 |
   | `guardian→wish`（途经 2 颗） | 3 | **47.15** | 6.27 |
   | `departure→guardian`（途经 5 颗） | 6 | **26.51** | 7.18 |
   | `encounter→wish`（途经 1 颗） | 2 | **22.89** | 6.48 |
   判据取 **8**（相邻段实测地板 6.66），两群之间有 3 倍空档。**方案 C（`splitLegAtNodes`）至今只在诊断脚本里被调用，没有接进生产路径**——所以生产页面上这条缺陷现在是**活的**。
2. **伴轨参数中段改动造成瞬移**（B-03，见 §A.3）：2.6 u，常规步长的 2.554 倍。
3. **`traceLegs` 帧预算只看首段**（量测 bug，已修，见 §A.7）。

## A.9 探针补全（23 枚，七类状态；**修订 §8 的 19 枚口径**）

`BIT / NO_BITE / ALREADY_PRESENT` 三种旧口径作废，改为七类；`PATCH_MISS` 保留为**执行错误**（补丁没打上 ≠ 变异没咬住）。

| 状态 | 枚数 | 含义 |
| --- | --- | --- |
| `KILLED` | **12** | 注入后有用例变红 ⇒ 有判别力 |
| `SURVIVED` | **2** | 注入后全绿 ⇒ 这块没有用例钉住（缺口） |
| `CONFIG_EXPERIMENT` | **2** | 只改测试配置、不改生产代码（M-01b/M-01c）。**不计入生产变异成功** |
| `NOT_APPLICABLE` | 3 | 被变异符号不存在（附 grep 计数） |
| `NO_OP` | 2 | 「变异」与现状等价（M-10 / M-15） |
| `POLICY_PENDING` | 1 | 依赖未冻结策略（M-16 / P4） |
| `DEFERRED_TO_GREEN` | 1 | 所属任务未实施（M-13 / S01-B） |

**生产变异 14 枚：咬住 12 / 未咬住 2**。23 枚全部 `restored = true`（逐文件 SHA-256 复核）。

- **M-14 由 `SURVIVED` 转 `KILLED`**：新增 L-02（切段结构）与 J-02（切段后连续性）后，注入「不切段」会红 3 条。首轮之所以空跑，是因为**矩阵本身从不切段**（每个航段都是相邻两星）。
- **M-08 由 `SURVIVED` 转 `KILLED`**：`isAtNodeArrival` 提取到 `leg-resolution.ts` 后 C-01 直接咬住。旧探针目标（`StarfieldStage.ts`）会 `PATCH_MISS`，已随之搬家。
- **新增 M-20（8 秒上限）**：`MAX_TURN_DURATION 8 → 100` ⇒ L-01 红 + 判据分布变 2 键。这是 8 秒上限**第一次有直接判据**。
- **新增 M-21（M-05 的负对照）**：伪造**新增的权威姿态字段**（`solverSnapExecuted` 恒 `true`）⇒ A-01 的四标志断言红。用来证明新增字段不是「恒真摆设」。
- **M-05 由 `SURVIVED` 转 `KILLED`**：`arrivalSnapDeg` 硬写 0 ⇒ A-01 的「42 条必须全部 > 0」红。矩阵仍不红是**预期**（该字段已按决策 ③ 退出判据）。
- **仍有 2 枚 `SURVIVED`，如实记录**：M-01（`speedProfile` 丢掉后全绿 ⇒ `speedShaping > 0` 在矩阵里不可观测，配合 M-01b/M-01c 的配置实验定位到「默认 `speedShaping = 0`，这段代码在本矩阵里根本没跑」）、M-09（`requiredRateAt` 用全局 `t` 不影响任何判据 ⇒ 该字段只是 `record`，#11 不承担判据）。
- **包络 / 标架 / 安全隔离的算法级变异**（M-02、M-06）仍为 `NOT_APPLICABLE`：这些算法**在 RED 阶段尚未引入**，本轮**不声称**做过真实变异。

## A.10 安全约束（未变，S01-B 仍未关闭）

- 旧 Canary **继续禁止执行**（M-13 因此是 `DEFERRED_TO_GREEN`，不是「通过」）。
- 负对照只用**合成凭据**，不上传任何不安全产物；§10 的 26/27 原始结果与失败项**保留**。
- `.canary-tmp` 未被 `.gitignore` 覆盖是**真实缺口**，进入独立 `S01-B`；**没有**用「加一行 `.gitignore`」冒充凭据隔离已修复。
- 凭据轮换继续标 **`USER_ACTION_UNCONFIRMED`**。
- 上传门禁继续验证 `allow=false` + 原因 + 真实禁止条件，不改既有退出码契约。

## A.11 门禁与证据（本轮）

| 门禁 | 命令 | 结果 |
| --- | --- | --- |
| 类型 | `npx tsc -p tsconfig.json --noEmit` | 0 错误 |
| 类型（Node 侧） | `npx tsc -p tsconfig.node.json --noEmit` | 0 错误 |
| Lint | `npm run lint` | 0 错误（首次 7 个，全部是临时调试文件与一处 `import type`，已清理） |
| 空白 | `git diff --check` | 干净 |
| 证据安全 | `npm run evidence:check` | 通过（见下方「一次真实的门禁命中」） |
| 套件 | 12 个 | **111 通过 / 44 失败 / 155 总数**；3 个非零退出：矩阵 42、`param-freeze` 1、`node-jump` 1 |
| 变异探针 | 23 枚 | 全部 `restored = true`；`KILLED 12 / SURVIVED 2` |
| 浏览器位姿 | 5 镜头 | `verdict = PASS`，2 条 finding（均指向 §A.8 缺陷 1） |

**一次真实的门禁命中（不改门禁，改证据）**：首次跑 `evidence:check` 时 8 处命中 `credential-field`——新增证据里出现了名为 `key` / `tuningKey` / `storageKey` 的字段，而扫描规则把任何以 `key` 结尾的字段名都当作凭据字段（它分不清「调参键」与 API key）。处理方式是**改字段名**（`tuningField` / `storageField`），不是放宽规则——门禁的严格性优先。

**失败就是设计**：`camera-leg-matrix` 42、`camera-param-freeze` 1（B-03 伴轨参数瞬移）、`camera-node-jump` 1（J-01 多节点跳变）——三处红都对应可复现的真实缺陷，不是量测噪声。

## A.12 本轮变更文件（追加于 §12 之后）

被测代码（**全部观察性**，不改运动行为）：
```
src/engine/camera/CameraOrientation.ts   # 三个布尔量：degenerateLookTarget / limiterExecuted / solverSnapExecuted
src/engine/camera/CameraMotion.ts        # solverFlags / currentLeg / lastDelta（"本帧真的走了多久"）
src/engine/camera/CameraLegTrace.ts      # 帧里落四个标志 + 修帧预算 bug（按所有段求和）
src/engine/orbit/leg-resolution.ts       # 新增：isAtNodeArrival 纯提取（StarfieldStage 改为委托）
src/engine/starfield/StarfieldStage.ts   # 委托 + 快照增字段（quaternion/frameDelta/motionDelta/leg/solverFlags/tuningRevision）+ getEffectiveTuning()
```

新增测试与夹具：
```
tests/fixtures/journey-orbit.ts            # 生产派生的种子夹具（零手抄坐标）
tests/engine/leg-checks.ts                 # 15 条判据的唯一实现（矩阵与种子普查共用）
tests/engine/camera-seed-sweep.test.ts     # S-01…S-04
tests/engine/camera-param-freeze.test.ts   # B-01…B-07
tests/engine/camera-lab-ownership.test.ts  # C-01…C-10（含 M-08 目标用例）
tests/engine/camera-arrival-adjudication.test.ts  # A-01…A-05
tests/engine/camera-plan-limits.test.ts    # L-01…L-04
tests/engine/camera-node-jump.test.ts      # J-01…J-04（本轮新发现缺陷）
tests/e2e/camera-poses.spec.ts             # 真实浏览器位姿采集（CAMERA_POSES=1）
```

脚本：
```
scripts/m01c3-browser-poses.mjs   # 位姿判据（读 Playwright JSON 报告）
scripts/m01c3-mutation-probes.mjs # 七类状态口径 + M-20/M-21
scripts/m01c3-red-evidence.mjs    # 套件清单扩到 12 个
```

## A.13 未覆盖 / 未关闭（必须与结论一起读）

- **M-01、M-09 两枚 `SURVIVED`**：`speedShaping > 0` 与 `requiredRate` 口径没有用例钉住，属缺口，需 GREEN 前补。
- **包络 / 加速度标架 / 安全隔离**的算法级变异未执行（符号不存在），不声称已变异。
- **`getOrbitSnapshot().tuning` 报常量**（V-03）**仍未修**，本轮只是绕开（另给 `getEffectiveTuning()`）。
- **`.canary-tmp` 缺口**、**凭据轮换**、**真实 Windows 原生对话框**、**S01-B** 状态同 §10 与 §11，均未关闭。
- 浏览器位姿只在**本机 Chromium headless** 采过（12–15 fps），未在真机 / 移动端 / 其他内核上复核。

## A.14 状态

**`RED_READY_FOR_INDEPENDENT_REVIEW`**

理由：RED 已建立且有判别力（42 + 1 + 1 条红全部由行为断言触发）；四个覆盖维度补齐并落测；抵达判据已按裁决执行（`1e-6 rad` 保留，三分类、四分量、四标志齐全）；探针 23 枚七类口径、生产变异 12/14 咬住、2 枚如实记缺口；另发现**两个**真实产品缺陷（伴轨参数瞬移、多节点未切段跳变）与修复**一个**量测 bug。

**本附录不主张**：
- 不主张 GREEN 已开始或问题已修（三处红仍在）；
- 不主张 2 枚 `SURVIVED` 已覆盖；
- 不主张 S01-B / 凭据轮换 / 原生对话框已验证；
- 不主张任何默认参数已获授权（P1–P6 仍未授权）。

## A.15 交付与真实 CI

| 项 | 值 |
| --- | --- |
| 最终提交 | **`ad336523ac2618f63d909b1063f1f8977b2ae591`** |
| 父提交 | `4117896b04c738e085e8d025bc1d82c3a0d8c7da`（R1 检查点） |
| 基线父提交 | `e93410365bb8326e08c056e3633efae5a04ba8c0`（未变） |
| 分支 | `fix/m01-camera-03-red`（远端同名分支 = `ad33652`） |
| `main` | `e7193fc2c90cdd343f7911723cf5e3f55c428998`（**未动**） |
| 文件级差异 | 144 文件，`+19719 / −11348` |
| 证据 | `docs/evidence/m01-camera-03/red/`，**160 个文件**，全目录 SHA-256 见 `hashes-all.txt` |

**推送通道说明（如实记录）**：HTTPS 推送在本次会话里连续失败——本地代理对 `github.com:443` 返回 `CONNECT tunnel failed, response 502`（`api.github.com` 同时段 200，说明不是仓库或凭据问题）。改用 SSH（`git@github.com:xiaoyu00615/starlit-koi-birthday.git`）推送成功，远端分支 SHA 已用 `git ls-remote` 复核。仓库配置的 `origin` 仍指向 HTTPS，未改动。

**真实 GitHub Actions**（`CI` 工作流，`push` 触发，未用 `workflow_dispatch`、未改 CI）：

| 项 | 值 |
| --- | --- |
| Run | **#37** |
| ID | `47976181794` |
| SHA | `ad33652`（与本提交一致） |
| 结论 | **`failure`**（**预期**） |
| 链接 | https://github.com/xiaoyu00615/starlit-koi-birthday/actions/runs/47976181794 |

逐步结果：`类型检查 = success`、`ESLint = success`、`证据安全检查 = success`、**`Vitest = failure`**、`生产构建 = skipped`（前一步失败，流水线按既有契约短路）、`Playwright = skipped`。

**这就是 RED 阶段应有的样子**：失败点恰好在测试步骤，且失败的是 §A.11 里那 44 条**设计为红**的断言（矩阵 42 / `param-freeze` 1 / `node-jump` 1）。没有关断言、没有 skip 测试、没有改 CI 让它变绿——「让 CI 绿」是 GREEN 阶段的事，前提是先把缺陷修掉。
