# M01-CAMERA-03-PRE · 只读复审与设计报告

**状态：PRE_R2_READY_FOR_REVIEW**（第 3 轮，R2 契约收口）

- 模式：**DESIGN_CORRECTION_ONLY**（`src/**`、`tests/**`、默认参数、证据文件零改动；
  不新增架构、不做原型实验、不启动 RED）
- 基线：`b4b587e37c52d26cb64d7cff6a7004b9fcc79c10`
- R2 基提交：`1f8df31dc7988e159faf98844e0b7edd5325db89`
- 本文分支：`fix/m01-camera-03-pre-r2`
- 分支提交链：`b4b587e` → `93455f1` → `b217af8` → `2671561`（R1 主体）
  → `1dbb661`（R1 措辞修正）→ `1f8df31`（R1 CI 回填）→ **R2 修订提交（见 §11）**
- 交付：本文 + `docs/plans/M01-CAMERA-03-PRE.md` + `docs/plans/M01-CAMERA-03-RED-MATRIX.md`
- 未运行任何 RED 套件；未运行旧 Canary；未改 `main`；未合并；未进 M02
- 普查：R1 的 42 腿只读普查**保留**为研发参考，但按任务 F 降级——
  脚本未入库，**不得**声称已独立复现（见 §10 声明与 RED §2.1 注）

**R2 改了什么（一句话）**：把三处「口径混装」的判据拆干净——
角速度用解析式（撤销 2e-3 容差）、抵达用 `preSnapResidual`+`lastFrameAngle`（旧字段停用）、
出发用绝对误差（超额降为诊断），并把速度契约统一到物理弧长 `ℓ`、把 D 明确为待验证方案。
A–H 逐条对照见 §12，需要复审确认的三处见 §12.3。

**R1 改了什么（保留）**：把「靠公式推断」的四处换成「实测 + 可复算」，
并据此改正了 4 处结论错误（详见 §9）；但 R2 又改掉了 R1 自己的 6 处错误（§12.2）。

---

## 1. 基线核验

逐项**实测**，不以研发总结代替。

| 项 | 期望 | 实测 | 结论 |
| --- | --- | --- | --- |
| 仓库 | `xiaoyu00615/starlit-koi-birthday` | `git remote -v` → `https://github.com/xiaoyu00615/starlit-koi-birthday.git` | 一致 |
| 父提交 SHA | `b4b587e37c5…fcc79c10` | `git rev-parse b4b587e…` → 同一 40 位 | 一致 |
| 远端 `fix/m01-camera-follow` | `b4b587e` | `git ls-remote origin refs/heads/fix/m01-camera-follow` → `b4b587e37c52d26cb64d7cff6a7004b9fcc79c10` | 一致（网络已恢复） |
| 设计分支 | `fix/m01-camera-03-pre` | 从 `b4b587e` 新建；R1 的**内容提交** = `1dbb661`（CI 依据）；其上还有一笔**纯文档回填提交**（见 §11 末两行） | 一致 |
| 工作区 | 干净 | `git status --short` 空 | 一致 |
| `main` | 未触碰 | `git rev-parse --short main` → `e7193fc` | 未改 |
| CI Run（基线） | `47759987027` | API 查询：`name=CI`、`head_branch=fix/m01-camera-follow`、`head_sha=b4b587e…`、`run_number=26`、`event=push`、`conclusion=success` | **通过** |
| CI Run（R1 前的本分支） | `47820289350` | `head_branch=fix/m01-camera-03-pre`、`head_sha=b217af8…`、`run_number=28`、`event=push`、`conclusion=success`；两个 job 逐步骤 `success` | **通过** |
| 设计分支 HEAD（R1 前） | `b217af8` | `git rev-parse origin/fix/m01-camera-03-pre` → `b217af83482da532df4f3761407a5bbe4586e185` | 一致 |
| CI Run（R1 后·中间提交） | 应有一次 push 触发 | `47830493968` / `#29` / `head_sha=2671561` / `conclusion=cancelled` | **被 `#30` 以 concurrency 取代**，不作通过依据 |
| CI Run（R1 后·最终 HEAD） | `conclusion=success` | `47830775220` / `#30` / `head_sha=1dbb661` / `event=push` / `conclusion=success` | **通过** |
| 设计分支 HEAD（R1 内容提交） | `1dbb661` | `git rev-parse origin/fix/m01-camera-03-pre` → `1dbb661a1e53ae2b71015ee93102813e717e1e4e` | 一致 |
| 设计分支 HEAD（R1 末端） | 内容提交 + 回填提交 | `1dbb661` 之上还有一笔只改本文件表格文字的提交（`1f8df31`）；R2 从它开分支 | 一致 |
| **R2 分支** | `fix/m01-camera-03-pre-r2` | `git checkout -b fix/m01-camera-03-pre-r2` → 从 `1f8df31` 起 | 一致 |
| **R2 基提交** | `1f8df31` | `git rev-parse HEAD` → `1f8df31dc7988e159faf98844e0b7edd5325db89` | 一致 |
| **R2 分支 HEAD** | R2 修订提交 | 只改三份文档；SHA 见 §11（本表不自引） | 一致 |

CI 的两个 job 逐步骤结论（`#30`，head `1dbb661`，API `/jobs`）：

| job | 步骤 | 结论 |
| --- | --- | --- |
| 类型 / 规范 / 单测 / 构建 | 安装依赖 / 类型检查 / ESLint / 证据安全检查 / Vitest / 生产构建 | 全部 `success`（功能步 6 步 + 框架步 6 步 = 12 步） |
| Playwright | 安装 Chromium / 浏览器测试 / 打包已审证据 / 证据安全检查（暂存目录）/ 上传门禁 | 全部 `success`（功能步 5 步，共 13 步含框架与 `skipped`） |

`#28`（head `b217af8`）与 `#30`（head `1dbb661`）的逐步骤结论**完全一致**，两个 job 都是 `success`。
`#29`（head `2671561`）被 `#30` 以 concurrency 取代，`conclusion=cancelled`——
**不作为通过依据**，最终通过依据只有 `#30`。

唯一的 `skipped` 是「上传失败报告」——`m01fc-artifact-gate` 在**成功**时要
`allow=false`，所以跳过是**设计行为**，不是失败（`.github/workflows/ci.yml:104-111`）。

### 1.1 一处必须说清的偏差：本地还有一个未推送提交

本机 `fix/m01-camera-follow` 的 HEAD 是 `0c5b5a8`（`b4b587e` 的**直接子提交**），
上个会话推送三次失败，提交只留在本地。它与本基线的关系已实测：

```text
git diff --stat b4b587e..0c5b5a8
docs/engine/CAMERA-MOTION.md         |  42 +-
docs/evidence/…（fps-consistency / fps-poses / summary / variant-comparison）
docs/reports/M01-CAMERA-02.md        | 109 +-
scripts/m01camera02-evidence.mjs     |  31 +
src/engine/camera/CameraFrameRate.test.ts | 280 +  （新增）
src/engine/camera/CameraLegTrace.ts  |  41 +-
（对 src/engine/{orbit,starfield,camera/CameraMotion,CameraConfig,LookAhead,Orientation,SpeedProfile} 的改动：**0**）
```

**结论：`0c5b5a8` 不改任何产品行为**，只改量测模块（三处「跳变」是残留值而非运动）、
加一套帧率一致性测试、更新文档与证据。因此：

- 本轮**严格按任务书**在 `b4b587e` 上做设计；
- 但 RED 矩阵里 Q-05 / A-06 两条「预期红」正是 `0c5b5a8` 已修的量测假象，
  已在矩阵里标注「该修复在本机后续提交里，不在本轮基线」；
- `0c5b5a8` 的去留（推送 / 丢弃 / 之后 rebase）列为**未决项 U-1**，本轮不动它。

### 1.2 核验过的文档与源码

文档：`docs/engine/CAMERA-MOTION.md`（631 行，基线版本含 §10.1–10.5，
**不含** §10.6）、`docs/reports/M01-CAMERA-01.md`、`docs/reports/M01-CAMERA-02.md`、
`docs/reports/M01-FINAL-CLOSURE.md`（S01 全套）、`docs/ROADMAP.md`、
`docs/ARCHITECTURE.md`（D13）。

源码逐个读过（不是读总结）：`OrbitPlan`、`OrbitSampler`、`RouteSmoothing`、
`leg-resolution`、`CameraMotion`、`CameraConfig`、`CameraLookAhead`、`CameraOrientation`、
`CameraRotation`、`CameraTelemetry`、`CameraSpeedProfile`、`CameraLegTrace`、
`CameraComparison`、`CameraRig`、`CameraLab`、`StarfieldStage`、`math/vector`、
`playwright.config.ts`、`eslint.config.js`、`.github/workflows/ci.yml`、
`scripts/m01fc-canary.mjs`、`scripts/m01camera02-evidence.mjs`、
`tests/e2e/camera-reverse.spec.ts`。

---

## 2. F01–F15 复核总表

「可达性」按**用户能不能在正式包里遇到**分级，不按「代码里有没有这段」分级。

| 编号 | 缺陷 | 可达性 | 源码位置 | 严重度 | 本轮结论 |
| --- | --- | --- | --- | --- | --- |
| F01 | 正式默认 `speedShaping = 0` | 正式包：不启用；证据构建：**可能被 Lab 存档覆盖** | `CameraConfig.ts:128`、`CameraLabPanel.tsx:94,133` | 中（证据可信度） | **属实**。默认值正确，但「默认 0」在证据环境不成立 |
| F02 | 速度规划缺少最终可行性确认 | Lab（`speedShaping>0`） | `CameraMotion.ts:657-681` | 中 | **属实**：`ceiling` 夹断后不再复核，静默返回超速映射 |
| F03 | 伴轨横向/后撤偏移在高曲率处引发额外位移 | **正式包可达** | `OrbitSampler.ts:184-197,203-218`、`math/vector.ts:35-44` | **高** | **属实**。依据改为**解析**：折角 90–98° 在 ~0.6 单位内转完 ⇒ `κ ≈ 2.9–3.4 /u`、`‖do/dℓ‖ ≈ κ·‖o⊥‖ ≈ 10–12`，即镜头每沿轨走 1 单位自己要横挪 10 单位以上。**R2 撤回** R1 的「15.51 比 10.0 低估 55%」——两者量纲不同（`d/ds` 与 `d/dℓ`），不能直接比 |
| F04 | 32 点转向预算与实际需求不一致 | **正式包可达**（每段都算） | `CameraMotion.ts:130,167-226` | **高** | **属实**。32 点按**进度等距**，长腿每步 2.1 单位，一步跨过整个急弯 |
| F05 | `MIN_CHORD_ARC` 可能违反弦角限制 | **正式包可达** | `CameraLookAhead.ts:67,148,164` | **高**（升级） | **属实，且比上一稿严重**：0.6 是前视距离的**下界**，与 22° 弦角**上限**方向相反。r=0.29 处弦角 **59.3°**，回拉后不复核 ⇒ 巡航误差 133–157° |
| F06 | 极短航段 × 时长上限 × 末帧对齐 | **正式包可达** | `OrbitPlan.ts:574-579`、`CameraMotion.ts:644,686-692` | 中 | **属实，但结论要改**：短腿 `ceiling = 3.75` 确与 8 s 无关；然而六条短腿实测只有 **3 条红**（L-12/L-19 出发超额、L-42 两侧），不是「全部必撞」 |
| F07 | 实时参数与缓存计划状态不一致 | Lab | `OrbitSampler.ts:203-219`、`StarfieldStage.ts:958,879-884` | 中（调参时失真） | **属实，且是「三份几何并存」**，不是一处 default |
| F08 | Lab 循环/停止/旅程的状态所有权 | Lab | `StarfieldStage.ts:422-436,492-506,963-985` | 中 | **属实**：`showOverview()` 不清 `labLoop`，`restart` 后旧循环仍武装 |
| F09 | 重播 / 运动重建 / 几何重建的语义 | Lab | `StarfieldStage.ts:365-374,445-452,345-351` | 中 | **属实**：三个名字只有两条路径，几何重建根本没有入口 |
| F10 | 量测用基础时长 + 累计时间导致错位 | 量测 | `CameraLegTrace.ts:330-338,374` | 中（证据） | **属实**：第 2 段起 `raw = t_global / duration_本段 > 1` |
| F11 | 09 四方案比较条件不一致 | 量测 | `CameraComparison.ts:294-311` | 中（证据） | **属实**：`segmented` 用整段，其余三列用改道段 |
| F12 | 峰速估算遗漏真实接轨偏差 | Lab（用于定时长） | `CameraSpeedProfile.ts:249,232-257` | **高**（升级） | **属实，且不止 `deviation`**：96 点采样对折角的漏采比 `deviation` 更严重——同段 96 点 100.2 / 401 点 209.8 / 逐帧 282.9 |
| F13 | 浏览器真实位姿与采样生命周期证据不足 | 证据 | `tests/e2e/camera-reverse.spec.ts:118-152` | 中（证据可复现性） | **属实**：rAF 同队列不同序、`dt` 用 wall-clock、转速与位姿不同帧 |
| F14 | 证据缺 SHA 与配置同源校验 | 证据 | `scripts/m01camera02-evidence.mjs` | 中 | **属实**：只有 `generatedAt`，无 SHA / 无 dirty / 无有效参数指纹 |
| F15 | **末帧对齐字段语义混装**（R2 新增） | 量测 | `CameraOrientation.ts:136-145`、`CameraMotion.ts:834` | **中**（判据失效） | **属实**：`arrivalSnapAngle` 在 `solve` 的 ⑥ **之后**测量。单段腿读 **0.01°**、分段腿读 **13.00°**（`CameraComparison` 的证据 JSON），同一个字段装两个量；`CameraContinuity` 那条 `<0.5°` 断言在单段腿上是构造性通过，判不出行为 |

**分级结果**：正式包真实可达 4 条（F03/F04/F05/F06），Lab 6 条（F01 部分、F02、F07/F08/F09、F12），
量测 3 条（F10/F11/F15），证据 2 条（F13/F14）。

**这 15 条里没有一条是「代码风格」问题**——每条后面都能挂一个可判定的数。

---

## 3. 逐项复核

### F01 · 正式默认 `speedShaping = 0`

- **源码**：`CameraConfig.ts:128` 值为 `0`；`CameraMotion` 构造
  `options.speedShaping ?? this.tuning.speedShaping ?? 0`（`:314`）；
  `StarfieldStage` 构造 `CameraMotion` 时**不传** `speedShaping`（`:241-244`）。
  `src/` 里没有任何生产路径读 `memoria.camera-lab.tuning.v1`（只有
  `CameraLabPanel.tsx:57-61,94`）。
- **可达条件**：正式包不可达。**但**面板一旦挂载（开发 / 证据构建），
  `useEffect` 会把 Lab 存档里的 tuning 通过 `setCameraTuning` 写进控制器
  （`CameraLabPanel.tsx:129-136`）。所以「证据构建里的有效参数」不一定是默认值。
- **影响范围**：证据可信度。而 `getOrbitSnapshot().tuning` 又**报常量**
  （`StarfieldStage.ts:879-884`）——于是 json 会声称「参数是默认值」而实际不是。
  这与 F14 是同一个根因的两面。
- **既有覆盖**：`CameraLab.test.ts` 覆盖「恢复默认」的纯函数；没有任何用例断言
  「生产构建里 `speedShaping === 0`」。
- **缺失测试**：`tests/engine/camera-default-lock.test.ts`——断言
  `CAMERA_TUNING.speedShaping === 0`，且 `StarfieldStage.create` 的默认
  `CameraMotion.currentSpeedShaping === 0`。
- **修复候选**：① 证据脚本记录**运行时**有效参数（推荐，与 F14 合并解决）；
  ② `getOrbitSnapshot().tuning` 改读实时 tuning。两者都不改默认值。

### F02 · 缺少最终可行性确认

```ts
// CameraMotion.ts:657-681
if (profile) {
  const floor = base * profile.meanWeight;
  if (floor > ceiling + 1e-9) { this.speedProfile = null; this.shapingSkipped = true; }
  else {
    const referencePeak = peakSpeedOf(sampler, leg, null, actual);
    let shaped = Math.max(actual, floor);
    for (let attempt = 0; attempt < 2 && referencePeak > 1e-9; attempt += 1) {
      const shapedPeak = peakSpeedOf(sampler, leg, profile, shaped);
      if (shapedPeak <= referencePeak) break;
      shaped = Math.min(ceiling, shaped * (shapedPeak / referencePeak) * 1.02);   // ← 夹断
    }
    actual = shaped;            // ← 夹断后不再复核
    this.shapingSkipped = false;
  }
}
```

- **问题**：`Math.min(ceiling, …)` 一旦生效，迭代前提（`shapedPeak ≤ referencePeak`）
  已经不成立，但循环退出后没有任何检查。`shapingSkipped` 还被写成 `false`，
  于是**「降速装不下」与「降速装下了但没解决问题」被标成同一个状态**。
- **可达条件**：`speedShaping > 0`（Lab）。默认 0 时整块不执行。
- **影响范围**：任何「急弯需求 > `ceiling` 能提供的时间」的腿。方案 A 一旦启用
  就是全局影响。
- **既有覆盖**：`CameraSpeedProfile.test.ts` 测「峰速与时长反比」；
  `CameraMotion.test.ts` 测「时长上限三条」。**没有一条断言「最终返回的映射
  确实不超速」**。
- **缺失测试**：`tests/engine/camera-feasibility.test.ts` 三例（不加速 / 角速度 /
  偏移上界），另加「`ceiling` 夹断时必须报 `feasible:false`」。
- **修复候选**：`docs/plans/M01-CAMERA-03-PRE.md` §4.2 的 `confirm()` +
  §4.3 的四级降级阶梯；`capped` 语义改为「确认不通过」。

### F03 · 伴轨偏移在高曲率处的额外位移

- **源码**：`OrbitSampler.sample()` 中段偏移
  `(−T·2.2 + UP·0.5 + N_h·2.6)`（`:184-197`），`N_h` 由
  `horizontalPerpendicular(travel)` **每帧重算**（`:191`，
  实现见 `math/vector.ts:35-44`）。
- **可达条件**：正式包，任何跨 `eternity`/`fortune` 的腿。默认参数下就发生。
- **影响范围**：镜头实际路径的瞬时速度与加速度。**这是「透视误差过百」之外
  的独立缺陷**，M01-CAMERA-02 §0 已记为「未修」。
- **解析（R2 统一单位）**：`‖do/dℓ‖ ≈ κ·‖o⊥‖ = κ·3.406`；`eternity`（`κ = 1/0.34 ≈ 2.94`，
  最小半径处 `1/0.29 ≈ 3.45`）得 **10.0–11.7**，即镜头每沿轨走 1 个单位、自己要横挪 10 个单位以上。
  换算成速度还要乘 `arc·ṡ`（`arc` 14.2–148.9）。
  - **R2 撤回** R1 的两处写法：①「实测 `‖do/darc‖` 峰值 15.51，一阶式只给 10.0，低估 55%」——
    15.51 是**每单位位置进度**、10.0 是**每单位物理弧长**，差一个 `arc`，不能直接比；
    ②「上界 345 u/s」——那个数把 `per s` 与 `per ℓ` 混算了，作废。
  - 保留的结论是**解析事实**：`κ·√(p²+l²)` 只是下界，它漏了 `λ·‖dN/dℓ‖`（`|τ_y|→1` 时发散）、
    `p′`/`λ′` 与两次锚定 lerp 项（PRE §2.2）。这一条不需要实测支撑。
- **既有覆盖**：`CameraMotion.test.ts:412`「七个航段逐帧峰值 ≤ 50」——但这条
  只覆盖**七条相邻腿**，且 50 不是全域合法上界（长腿解析上界 126）；
  `OrbitSampler.test.ts` 只测偏移模长上界，不测偏移的**导数**。
- **缺失测试**：加速度收敛性（RED R-01 #11 / Q-04）——这是唯一能把 F03
  钉成「可判定」的指标。
- **修复候选**：候选 B（可微标架）+ 候选 D（速度预算包络）。参数值待 P1。

### F04 · 32 点转向预算

- **源码**：`TURN_BUDGET_SAMPLES = 32`（`CameraMotion.ts:130`），
  `measureTurnBudget` 按**进度等距**取点（`:193-194` `s = index/count`），
  `steepest = Math.max(steepest, step * count)`（`:211`）。
- **可达条件**：正式包，**每一段都算**（`resolveWindows` 无条件调用）。
- **影响范围**：`duration`。它决定「这段给多少时间转身」，所以对**所有**腿生效。
- **量化**（M01-CAMERA-02，`data/turn-budget-samples.json`）：
  32 点 → `steepest 2271°`；1200 点 → `7420.6°`。**低估 3.3 倍**。
  根因是采样步长：68 单位的腿按 32 点分 ⇒ 每步 2.1 单位，而半径 0.34 的急弯
  **一步就跨完**——被跨过的转角既没进 `cruise` 也没进 `steepest`。
- **既有覆盖**：`CameraCurvature.test.ts` 记录了这个对照，但**没有断言**
  「预算必须收敛」。
- **缺失测试**：断言 `steepest(32)` 与 `steepest(1200)` 的差 ≤ 10%，
  或改成等弧长采样后断言 `Δs ≤ 0.05`。
- **修复候选**：改**等弧长**采样，`Δs = min(0.1, arc/64)`；代价是每段一次、
  约 3000 次 `getPointAt`（预算 §5.3 的 5 ms）。**不改任何产品行为，只改量的准度。**

### F05 · `MIN_CHORD_ARC` 与弦角上限冲突

- **源码**：`MIN_CHORD_ARC = 0.6`（`CameraLookAhead.ts:67`）作为二分下界
  （`:148` `lo = MIN_CHORD_ARC / total`）；二分结束后
  `return Math.min(high, Math.max(low, here + sign*lo))`（`:164`）
  ——**没有复核最终弦角**。
- **可达条件**：正式包，`r < 0.6 / maxChord` 的弯。
  0.6 的弦在 r=0.34 上对应 101°（远大于 22° 上限），所以 `eternity` / `fortune` 处
  限幅**从未真正生效**，只是停在下界。
- **影响范围**：前视方向在折角处仍然「斜着看」，加剧 F03 的视线跳变。
- **既有覆盖**：`CameraLookAhead.test.ts:273`「限幅生效：弦角被压在 22°」——
  它用的是**温和弯**（测试几何），恰好不触发下界。这是「测试走了一条缺陷不经过的路径」
  的典型样本。
- **缺失测试**：在 r=0.34 的**真实**曲线上断言「最终弦角 ≤ maxChord，或明确报告
  `chordLimited === false`」。**不许**因为「压不住」就把断言改成「不报错」。
- **修复候选**：① 下界改成 `maxChord·r`（几何相关，而不是世界常量）；
  ② 压不住时**显式返回 `limited:false`**，让上层与证据知道限幅失效。
  两者都不改 `maxChord` 的数值（P4 待定）。

### F06 · 极短航段 × 时长上限 × 末帧对齐

- **源码**：`resolveDuration` 先 `clamp(arc/cruiseSpeed, 1.5, 3.4)`
  （`OrbitPlan.ts:574-579`）⇒ 17.5 单位的腿 `d₀ = 1.5`；
  `ceiling = min(2.5·1.5, 8) = 3.75`（`CameraMotion.ts:644`）。
- **可达条件**：正式包。`courage↔guardian`（17.5）、`fortune↔courage`（16.8）这类短腿。
- **影响范围**：这些腿上的转身只能靠 `arrivalSnap` 补。M01-CAMERA-02 在方案 C 里
  量到 13° / 779.8°/s——那是 C 的第 1 段，同一几何问题。
- **既有覆盖**：`CameraMotion.test.ts:888`「短航段被 2.5 倍截断」——它**断言了
  截断会发生**，但没有断言「截断之后是否还能对齐」。
- **缺失测试**：RED T-01（`duration ≤ 8` 且 `arrivalSnap ≤ 1.58°` 同时成立）。
- **修复候选**：结构性，只能由 P2 决策：① 抬高短腿倍数；② 短腿允许 8 s 绝对值；
  ③ 允许分两段（产品语义变化，已被 M01-CAMERA-02 否）。
  **本轮不改，只记录「短腿永远由 2.5× 管」这个事实**（此前文档没写清）。

### F07 · 实时参数与缓存计划状态不一致

- **源码**：三份抵达几何并存——
  1. `plan.stances[id].position`：**创建时** tuning 烘焙（`OrbitPlan.ts:158-161`）；
  2. `resolveArrivalFrame(plan, toId, backward, this.tuning)`：**实时** tuning
     （`OrbitSampler.ts:259`）；
  3. `isAtNodeArrival` 调 `resolveArrivalFrame(this.plan, nodeId, backward)`
     —— **省略 tuning ⇒ 默认 `CAMERA_TUNING`**（`StarfieldStage.ts:958`）。
- 于是同一个「抵达位」在一条链上有三个值。`sample()` 内部还混用：
  段首锚定读 ①（`:203-208`），段尾锚定读 ②（`:217-219`）。
- **可达条件**：Lab 改 `arrivalDistance` / `arrivalRise`（两者 `rebuild:'segment'`）。
  正式包不可达（参数不变）。
- **影响范围**：调参后 ① 停靠构图前后不一致；② 抵达后「再点同一颗星」的守卫失效
  → 祝福重播一次（`travelTo` 的重复选择守卫，`StarfieldStage.ts:547-555`）。
- **既有覆盖**：`CameraLab.test.ts:119` 断言 `reloadRequiredKeys` 会列出
  `arrivalDistance`——**它只证明「面板会提示需重建」，没证明「没重建时会坏」**。
- **缺失测试**：RED P-01 / P-03。
- **修复候选**：**收敛到一个来源**，不是再补一处 default。两个选项：
  ① 计划烘焙为准（`setCameraTuning` 对 `rebuild:'segment'` 的键**拒绝实时生效**，
     面板明确「刷新后生效」）；② 实时为准（`plan.stances` 改成按 tuning 求值的 getter）。
  ①改动小、语义诚实，推荐；②性能更好但要重构 `stances`。
- **同类第二面**：`getOrbitSnapshot().tuning` 与 `lookAtFor` 用的是
  `CAMERA_TUNING` 常量（`StarfieldStage.ts:879-884,928`），与实时值无关。

### F08 · Lab 循环 / 停止 / 旅程的状态所有权

- **源码**：
  - `labLoop` 由 `StarfieldStage` 独占（`:192-195,422-428`），循环触发点在
    `completeArrival`（`:979-984`），带 `labLoopGuard` 防零时长自递归。
  - `stopLabPlayback`（`:431-436`）清 `labLoop`、`motion.stop()`、清
    `arrivalWindow` 与 `pendingArrival`。**不清 `lastTravel`、不清 `arrivedNode`**。
  - `showOverview`（`:492-506`）清 `pendingArrival / arrivedNode / arrivalWindow`，
    **不清 `labLoop`**。
  - 面板的 `loopOn` 是**第二份状态**（`CameraLabPanel.tsx` 的 `useState`），
    与 `stage.getLabLoop()` 无同步。
- **可达条件**：Lab。用户在循环播放中点「重新开始 / 清除旅程存档」。
- **影响范围**：`labLoop` 残留 ⇒ 下一次飞到该目标时**突然自动重播**，
  而旅程状态机认为这是一次正常抵达。表现为「点一次飞了无数遍」。
- **既有覆盖**：`camera-reverse.spec.ts` 覆盖了「循环播放能跑」，**没有一条**
  覆盖「循环中 restart / 清除存档」。
- **缺失测试**：RED L-组新增（见矩阵 R-08 之外的一条）：
  「循环中 `resetJourney()` → `getLabLoop() === null`」。
- **修复候选**：`labLoop` 的所有权归**一个**地方，且所有「旅程级重置」
  （`showOverview` / `snapTo` / `resetJourney`）都走同一个 `stopLabPlayback()`。
  面板的 `loopOn` 改为从 `stage.getLabLoop()` 派生，不再自持一份。

### F09 · 重播 / 运动计划重建 / 几何重建的语义

- **源码**：
  - `replayTravel(fromId, toId)`（`:365-374`）：`showOverview()` 或 `snapTo(fromId)`
    ——**一次瞬移**，然后 `travelTo(toId)`。
  - `rebuildLastTravel()`（`:445-452`）：`replayTravel(last.fromId, last.toId)`——
    **与重播完全同一条路径**。
  - `setCameraTuning`（`:345-351`）：只换 tuning 引用，注释明确「不重建轨道计划」。
  - 所以「重建当前航段」=「重播」，而「几何重建」**没有任何入口**，只能整页刷新。
- **可达条件**：Lab。调 `arrivalDistance` 后点「重建当前航段」——用户预期看到
  新构图，实际**仍用旧 `plan.stances`**（F07 的 ①），所以看不出变化。
- **影响范围**：工作台的可信度（「点了没反应」），以及**两段录像是否可比**
  （`replayTravel` 会 `snapTo` 到起点，若起点本身被旧几何烘焙，两段素材的起点不同）。
- **既有覆盖**：无。`camera-lab.spec.ts` 只测「按钮存在且可点」。
- **缺失测试**：断言「重建前后 `plan.stances` 是否被重建」——用一个可观测的
  差异量（`stance.position` 与 `arrivalDistance` 的关系）。
- **修复候选**：三个语义分开命名、分开实现：
  `replaySegment()`（瞬移到起点 + 重飞）、`reapplyTuning()`（实时参数）、
  `rebuildPlan()`（重建 `OrbitPlan` + 场景，需明确「会重新落位」）。
  本轮只冻结命名与语义，不实现。

### F10 · 量测用基础时长 + 累计时间导致错位

```ts
// CameraLegTrace.ts:330-338（push 内部；行号对应基线 b4b587e）
requiredRateDeg: requiredRateAt(
  sampler, activeLeg, tuning,
  Math.max(1e-6, activeLeg.duration),   // ← 本段时长
  t + dt * 0.5,                          // ← 全局累计时间（跨段累加）
  demandStep, motion.activeSpeedProfile,
),
```

- `requiredRateAt` 内部 `raw = clamped / duration`（`idealLookDirection` `:496,505`）。
  第 1 段 `t ∈ [0, d₁]` 正常；第 2 段 `t ∈ (d₁, d₁+d₂]`，除以 `d₂` 后 `raw > 1`，
  被 `clamp` 到 1 ⇒ **整段的需求角速度恒等于该段末值**。
- **可达条件**：任何 `traceLegs`（方案 C / 分段穿越的量测）。
- **影响范围**：`variant-comparison.json` 里 `segmented` 的 `maxRequiredRateDeg`。
  它可能**低估或高估**，取决于末值；无论如何都不是「沿路的需求」。
- **既有覆盖**：无。`CameraComparison.test.ts` 只用它做对照表的附列，没有断言。
- **缺失测试**：RED Q-01（`raw` 必须落在 `[0,1]`）、Q-02（与逐段单独 trace 对照）。
- **修复候选**：给 `push` 传**段内相对时间** `t - segmentStart`；或让
  `requiredRateAt` 接收 `(leg, relativeT)` 而不是绝对 `t`。**纯量测修正，零产品风险。**

### F11 · 09 改道四方案比较条件不一致

```ts
// CameraComparison.ts:294-309（baseline / curveSpeed）
const traceBaseline = spec.via && redirectLeg && start
  ? traceLeg(basePlan, redirectLeg, { startPosition: start.position, startQuaternion: start.quaternion })
  : traceLeg(basePlan, baseLeg, { fps });
// :311（segmented）
const segments = splitLegAtNodes(basePlan, baseLeg);      // ← 整段，忽略 via
const traceSegmented = traceLegs(basePlan, segments, { fps });
```

- **问题**：四列表里三列从**暂停点**起算，`segmented` 从**原起点**起算。
  于是 09 的「A vs C」不是同一个实验。
- **可达条件**：只有 `variant-comparison.json` 与报告 §3 的 09 行。
- **影响范围**：M01-CAMERA-02 的结论「C 巡航最好」在 09 上**没有可比性**。
  08（无 `via`）的四列是干净的，所以那条结论仍成立。
- **既有覆盖**：`CameraComparison.test.ts` 只断言 08 的两条与「B 的代价」，
  **没有断言 09 的四列同起点**。
- **缺失测试**：断言四变体的 `startPosition` 是同一个点（把它写进 `LegSpec` 的
  返回值或用 `traceLegs` 的第一帧对照）。
- **修复候选**：`splitLegAtNodes` 接受可选起点 `{ startU }`，或用 `redirectLeg`
  再切分。修完重跑 09 的四列，报告数字要更新（**不许保留旧数字**）。

### F12 · 峰速估算遗漏真实接轨偏差

- **源码**：`peakSpeedOf` 采样 `sampler.sample(leg, eased).position`（`:249`），
  **不含** `CameraMotion.update` 里叠加的 `deviation · (1 − smoothstep(0, 0.45, eased))`
  （`CameraMotion.ts:788-791`）。
- **可达条件**：需要估算峰速的路径——即 `speedShaping > 0` 时的时长下限（Lab），
  以及 `CameraSpeedProfile.test.ts` 的「峰速与时长反比」。
- **影响范围**：接轨窗口（前 45% 进度）的真实速度被低估。首帧偏差最大
  （M01-CAMERA-02 实测入场接轨 27.13 单位 → 峰值 71 u/s）。
- **既有覆盖**：`CameraSpeedProfile.test.ts` 断言「按实际位置算，不按弧长」——
  它修的是「轨道 vs 实际位置」，**没修「实际位置 vs 含偏差的实际位置」**。
- **缺失测试**：RED Q-03（`peakSpeedOf` 与逐帧实测差 ≤ 5%）。
- **修复候选**：`peakSpeedOf` 增加可选 `deviation` 入参，或直接改为消费
  `CameraMotion` 的逐帧结果。后者更诚实（同一个消费者），但会引入耦合；
  前者需要 `CameraMotion` 把 `deviation` 暴露成 getter（只读）。

### F13 · 浏览器真实位姿与采样生命周期

- **源码**：`tests/e2e/camera-reverse.spec.ts:118-152` 另装一个 rAF 循环，
  每帧 `stage.getCameraSnapshot()`，`t` 用 `performance.now()`。
- **三个具体问题**（都能在源码里指出来）：
  1. **同队列不同序**：舞台的 rAF 在 `StarfieldLifecycle.start()` 注册，采样器在
     `page.evaluate` 里注册。同一帧内两者的执行顺序**不保证**，所以一条样本可能是
     「推进前」或「推进后」的状态，但都被记成同一个 `t`。
  2. **`dt` 用 wall-clock**：「超 40° 持续」按 `sample.t - previous.t` 累加
     （`:66-72`）。无头环境帧间隔 11–171 ms，这个数的抖动直接进指标。
  3. **转速与位姿不同帧**：`angularSpeedDeg` 读 `frameAngularSpeed`（上一帧算好），
     而 `position/quaternion` 是本帧的；`CameraRig` 的呼吸/视差又只在 `idle` 时叠加。
- **可达条件**：所有浏览器证据（`browser-08.json`、录像的结论）。
- **影响范围**：证据可复现性。M01-CAMERA-02 已如实写「无头 ~5 fps，与引擎量测差 1–2°」，
  但没有把「为什么差」归因到采样生命周期。
- **既有覆盖**：无（这是证据链本身的缺口）。
- **缺失测试**：RED R-11（B-10…B-14）。需要给快照加两个**只读**字段
  （`frame`、`elapsedSeconds`），属于实现阶段的小增量。
- **修复候选**：
  - 采样只在**帧号变化**时记一条（去重）；
  - 所有 `dt` 用 `elapsedSeconds` 差值，不用 wall-clock；
  - 指标同时报「缺帧率」，让读者知道采样有多稀。

### F14 · 证据缺 SHA 与配置同源校验

- **源码**：`scripts/m01camera02-evidence.mjs` 的 `summary.json` 只有
  `generatedAt` / `seed` / `tuning`（且 `tuning` 是从对照表抄来的**一部分**），
  没有 `gitSha`、没有 `dirty`、没有 `effectiveTuning`（18 键全量）、
  没有 `playwright.config.ts` 的哈希、没有该种子的访问顺序。
- **可达条件**：所有 `docs/evidence/m01-camera-02/data/*.json`。
- **影响范围**：**任何一份证据都无法回答「它对应哪个提交」**。复审者只能相信报告里的
  文字声明（「基线 `b4b587e`」），而声明与文件之间没有机器可校验的链接。
  这正是本轮开头必须单列一节解释 `0c5b5a8` 的原因——没有同源字段，
  读者无法判断证据是哪一版跑出来的。
- **既有覆盖**：`evidence:check` 只扫「凭据与整份环境」，**不做同源校验**。
- **缺失测试**：RED R-12（V-01…V-06）。
- **修复候选**：
  1. 每个 `data/*.json` 加 `provenance: { gitSha, gitBranch, gitDirty,
     effectiveTuning, order, configHash, sessions }`；
  2. `evidence:check` 增加「`provenance.gitSha` 必须等于 HEAD，否则失败」
     （带 `--allow-dirty` 显式放行，便于开发中重跑）；
  3. 与 F01 合并：`effectiveTuning` 必须来自**运行时**，不是常量。

---

### F15 · 末帧对齐字段语义混装（R2 新增）

- **源码**：`CameraOrientation.ts:136-145` 的末段是
  ```text
  ⑤ stepTowards(output, TARGET, ω·dt)
  ⑥ if (raw >= 1 − 1e-9) out.copy(input.endQuaternion)     // 强制对齐，**不受限速约束**
  ```
  `CameraMotion.ts:834` 的测量在 `solve` **之后**：
  `arrivalSnap = angleBetweenQuaternions(quaternion, endQuaternion)`。
- **实测两条**（同一个字段、两种读数）：
  | 情形 | `arrivalSnapDeg` | 同证据的 `maxAngularSpeedDeg` |
  | --- | --- | --- |
  | 单段腿（`08` 基线） | **0.01°** | 95.1 |
  | 分段腿（`08` 的 `segmented`） | **13.00°** | 779.8 |

  0.01° 与「⑥ 已执行」一致；13.00° 恰好是 `779.8 / 60`，即**末帧整步转角**。
- **影响**：同一个字段既可能是「浮点残渣」又可能是「末帧整步」，调用方无法分辨。
  于是两件事都没被判住：
  1. 「有没有靠末帧硬补」——需要 `preSnapResidual`（⑥ 之前），**今天读不到**；
  2. 「末帧转角大不大」——需要 `lastFrameAngle`，它能被算出来，但从没被当成独立判据。
- **既有覆盖的反例**：`CameraContinuity.test.ts:203-213` 断言
  `arrivalSnapAngle < 0.5°`（30 fps 时 `< 1.5°`）。单段腿上 ⑥ 会把它清到 0.01°，
  阈值比可达值宽 25 倍以上 ⇒ 这条断言是**构造性通过**，与行为无关。
  （本报告不主张删它，只主张「它不能当末帧判据」。）
- **缺失测试**：RED R-09 F-01（`preSnapResidual` + `lastFrameAngle`）、F-03（四档帧率）、
  探针 M-17（只在单段腿上读该字段，证明读到 0.01°）。
- **修复候选**：`CameraOrientation.solve` 增加出参 `alignmentResidual`
  （⑥ 执行前量一次），`CameraMotion` 把它写进 `MotionFrame`，
  `CameraLegTrace` 暴露 `preSnapResidualDeg` / `lastFrameAngleDeg`。
  **行为一行不改**——这是纯量测补口。

---

## 4. S01-B · 只读核验（未运行）

核验结果已在 `docs/plans/M01-CAMERA-03-RED-MATRIX.md` §14.1 逐行列出。要点：

1. `scripts/m01fc-canary.mjs:40` 仍 `env: { ...process.env, [CANARY_KEY]: CANARY_VALUE }`；
2. `:81` 仍用**历史缺陷形状**的 `legacy.config.ts` 跑真实 Playwright；
3. `:44` 把那份原始报告写进 `.canary-tmp/legacy-raw.json`（含整机环境）；
4. `:157` 的 `rm` **不在 `finally`**，前面任一步抛错就留盘；
5. **`.gitignore` 没有 `.canary-tmp`**（实测 `git check-ignore .canary-tmp` 无输出）。

任务书的三条判断**全部属实**。因此本轮**没有执行**该脚本，也没有读取任何
真实环境变量或原始报告。设计见矩阵 §14.2（S-01…S-08）。

**凭据轮换状态：`USER_ACTION_UNCONFIRMED`。** 本轮未做、也无法从代码侧确认；
需要用户明确说明。本文不含任何真实凭据、环境变量值或含真实环境的原始报告。

---

## 5. 必须由用户决定

| 编号 | 决策 | 默认（本轮不动） | 需要什么才能继续 |
| --- | --- | --- | --- |
| P1 | **镜头实际速度的绝对上界 `V_max`**（R1 改口径：上一稿问的是「贴多近」） | `∞`（≡ 现状，实测峰 321.2 u/s） | 一个数（u/s），或「不许改构图」⇒ 候选 D 不启用 |
| P2 | 短腿装不下转身怎么办 | 维持 2.5× | 三选一（抬倍数 / 允许 8 s / 允许分段） |
| P3 | `speedShaping` 是否启用 | 0 | 0 / 4.5 / 按航段类型。**注意它对 F03 无效**：只改第 ① 项的时间分配 |
| P4 | **最小前视距离与弦角上限怎么取舍**（R1 重新设计，见 PRE §7.1） | 0.6 当下界（现状：限幅被突破） | 四选一。推荐「②+④」：`MIN_CHORD_ARC` 降级为数值容差、前视距离由 `L ≤ 2·r·θ_max` 推出，配后置断言 |
| P5 | 42 条腿是否全部纳入巡航判据 | 只纳入旅程实际会飞的段 | 是 / 否。R1 实测：判据在 42 腿上**可判**（24 红 / 18 绿；规则「窗口∩锐角档」覆盖 23 条，`L-24` 是出发泄漏的单一例外） |
| P6 | **包络过渡宽度 `W` 与最终视觉构图** | 不设（`σ ≡ 1`） | **不是本轮要拍的**：按任务 G 归到 CAMERA-03-PROTOTYPE 阶段，由用户体验后确认（PRE §8）。列在这里只是为了让「它有人管」这件事可审计 |

**没有 P1 与 P2 的答案，CAMERA-03 的实现可以做到「不改行为、只修量测与所有权」
（F07/F10/F11/F13/F14 + F04/F05 的报告口径），但动不了 F03/F06 的观感结论。**

**R2 补一句**：P 表里**没有**「候选 D 是不是最优」这一条——按任务 G，D 是**待验证方案**，
它的取舍（`W`、贴轨程度、最终构图）放在 PROTOTYPE 阶段，由用户体验决定。
本轮只保证「它的预算可以逐点算出来」，不保证「它更好看」。

---

## 6. 未完成与未决

| 编号 | 事项 | 原因 |
| --- | --- | --- |
| U-1 | 本地未推送提交 `0c5b5a8` 的去留 | 不在任务书基线内；含帧率一致性测试与三处量测假象修复，与本轮 Q-05/A-06 重叠。**R2 未合并、未删除、未 rebase**（任务 H） |
| U-2 | 42 条腿的实际指标 | 本轮只读，不能跑新测试；矩阵已列全，等实现阶段跑 |
| U-3 | 09 四列修正后的数字 | 依赖 F11 修复，本轮不修 |
| U-4 | GPU 机器重录录像 | M01-CAMERA-02 遗留；本机 5 fps |
| U-5 | 完整 CI（GitHub Actions）对本分支 | **已闭环（含 R1）**：分支已推送，`fix/**` 触发 CI（`.github/workflows/ci.yml:5-9`）；`47820289350`（#28，head `b217af8`）= success，R1 后的 `47830775220`（#30，head `1dbb661`）= success，两个 job 逐步骤全绿（详见 §1 与 §11）。`#29` 被 concurrency 取代，不作为依据 |
| U-6 | 凭据轮换确认 | `USER_ACTION_UNCONFIRMED` |
| U-7 | **S01-B 安全阻断项**（R2 单列） | 独立于 CAMERA-03。旧 Canary **禁止执行**；最小环境隔离、失败路径清理、上传门禁失败注入排到 RED 之后的独立安全轮次（PRE §9.1、RED §14） |

**设计阶段没有阻断项。** 设计不依赖任何未确定的外部条件，可以进入独立复审。
**但 S01-B 是独立的取证阻断项**：它不挡设计与 RED 的设计，只挡「真的去跑旧 Canary 取证」这个动作。

---

## 7. 本轮变更文件

首轮（`93455f1` + `b217af8`）新增三份文档；R1（`2671561` + `1dbb661` + `1f8df31`）与
R2 都**只改这三份**：

```
M docs/plans/M01-CAMERA-03-PRE.md         R1: §2 变量表 / 五项速度分解 / 点态预算 / §2.5 普查摘要 /
                                              §3.1 §3.4 §3.5 §4.2 §4.4 §4.5 §5.2 §6 §7 §7.1
                                          R2: §2.1 补 ℓ / arc / ω / dt；§2.2 重写为「向量导数 + 三个量」；
                                              §2.3 改四个必要条件（绝对+相对+全航段+空间对齐）；
                                              §3.4 链式求导 / W 复核 / 规划期接轨；§4.2 六条判定；
                                              §5.1 末帧口径；§5.2 重写为 N1–N14；新增 §5.4；
                                              §6.2 三行补字段；§6.3 两条禁令；新增 §8 PROTOTYPE；
                                              §9 / §9.1（S01-B）
M docs/plans/M01-CAMERA-03-RED-MATRIX.md  R1: §2.1 42 行实测表 / §2.2 12→14 断言 / §2.3 机制 /
                                              §6 六短腿 / §10 两端对齐 / §11 Q-07 / §15 §16
                                          R2: §2.1 证据地位注；§2.2 重写 #6/#7/#8/#12 并扩到 16 条；
                                              #13/#16 新增；§2.3 量纲更正；§10 重写（四个量）；
                                              §11 Q-07 改口径 + 新增 Q-08；§14 补 S-09/S-10；
                                              §15 补 M-17/M-18/M-19；§16 五条通过条件
M docs/reports/M01-CAMERA-03-PRE.md        R1: 头 / §1 / §2 / §5 / §6 / §7 / §8 / 新增 §9 §10 §11
                                          R2: 头 / §2 补 F15 / §3 新增 F15 详解 / F03 量纲更正 /
                                              §5 补 P6 与 PROTOTYPE 说明 / §6 补 U-7 / §7 §8 /
                                              新增 §12（A–H 对照）
```

`src/**`、`tests/**`、`scripts/**`、`playwright.config.ts`、`docs/evidence/**`：
**零改动**（`git status` 可验证）。基线普查用的脚本放在系统临时目录、不进仓库、跑完即删。

**R2 额外说明**：本轮为了核对 F15，**运行了一次既有测试**（
`npx vitest run src/engine/camera/CameraComparison.test.ts`，5 例全过），
只读它的 `[EVIDENCE]` 输出，**没有修改任何测试文件或断言**。
证据就是那段输出里的 `arrivalSnapDeg: 0.01`（单段）与 `13`（分段）。

---

## 8. 状态

**PRE_R2_READY_FOR_REVIEW**

- 基线、父提交、远端、工作区、CI（`47759987027` 基线 + `47820289350` + `47830775220`）
  已逐项实测；R2 的 CI 见 §13；
- F01–**F15** 逐条落到源码行号，并给出「正式包可达 / Lab / 量测 / 证据」分级；
  R1 用实测改过 F03 / F05 / F06 / F12；**R2 又把 F03 的量纲依据改成解析、新增 F15**；
- S01-B 只读核验确认任务书判断属实，脚本未运行；R2 把它列为**独立安全阻断项**（U-7）；
- 运动模型给出 A/B/C/D 四候选；**R2 明确 D 是待验证方案**，取舍归 PROTOTYPE（PRE §8）；
- 速度契约：五项分解统一到 `ℓ` 口径、三个量分开、点态约束覆盖 `[0,1]`、绝对与相对两条预算；
- 角速度判据改成解析式 `ω = 1.66×180/π = 95.11099399°/s`，**撤销 `2e-3` 百分比容差**；
- 抵达判据拆成 `preSnapResidual` / `lastFrameAngle` / `snapCorrectionAngle` / `actualAngularRate`，
  并指出旧字段 `arrivalSnapAngle` 语义混装（F15）；
- 出发判据改成**绝对误差** `introResidualDeg ≤ 30°`，`introExcessDeg` 降为诊断；
- RED 矩阵：42 种有向航段（研发参考）、**16 条断言**、**19 枚探针**、
  新增 Q-08 反向探针、六件套证据要求；**套件仍是 0 组已运行**；
- 需要用户拍的 P1–P5（P6 归 PROTOTYPE）与未决项 U-1–U-7 已单列；
- `main` 仍 `e7193fc`，未合并、未建 PR、未进入 M02。

---

## 9. 本轮修订说明（R1，逐条对应任务书十项）

| # | 任务书要求 | 落在哪里 | 改之前 → 改之后 |
| --- | --- | --- | --- |
| 1 | 修正候选 D 的速度预算定义，完整考虑包络导数、边缘融合及接轨偏差 | PRE §2.2（五项分解）、§3.4（D 重写）、§3.5 | 「只压 ② 项」→「按项分账 `r₁…r₅`」。新增 ③ 包络导数项（并发现「过渡越陡越慢」的最优宽度）、④ 边缘融合项、⑤ 接轨偏差项，并把 ④⑤ 显式扣账 `V_eff = V_max − r₄ − r₅` |
| 2 | 最终速度可行性检查改成逐空间位置约束 | PRE §2.3 第 2 条、§4.2 `confirm()` | 「比较全局峰值」→「∀s ∈ 窗口，`v_cam(s) ≤ V_max`」，并报违反点的 `(u, 项, 值)`。理由：同一段 96 点 / 401 点 / 逐帧 = 100.2 / 209.8 / 282.9，全局峰值没有稳定取值 |
| 3 | 修正 126 的适用范围，区分轨道参考速度与镜头实际速度 | PRE §5.2 N1/N2、RED §2.2 #10/#11 | 「线速度（绝对）≤ 126」一格混用两个量 → 拆成 N1（`arc·ṡ`，且是**恒等式** `3·arc/dur ≤ 126`，抓不住缺陷）与 N2（含 `o`/`deviation`，实测峰 321.2，今天无判据） |
| 4 | 重新设计 P4：最小前视距离与弦角限幅的关系 | PRE §7.1 | 上一稿的「0.6 调到 1.0–3.0」**方向错了**（0.6 是下界、22° 是上限）。新设计给出 `L ≤ 2·r·θ_max`（r=0.29 ⇒ L ≤ 0.223）、四个选项与推荐「②+④」、并补「后置断言 + `chordBudgetViolated`」 |
| 5 | 42 条航线逐条计算实际巡航窗口，重定预期红点 | RED §2.1（42 行实测）、PRE §2.5 | 「节点严格落在 `(uFrom,uTo)`」→「窗口是 `raw` 空间，过 `ease` 换算」。红点规则改为「窗口 ∩ 锐角档 ≠ ∅」，覆盖 23/24 条（`L-24` 例外）；**名单换掉 4 条**：去掉 L-03 / L-08（实测绿），补上 L-20 / L-41（实测红） |
| 6 | 出发转身与抵达硬转分别建指标，重算六条短腿 | RED §10（F-01…F-07）、§6（六短腿表）、PRE §4.5 §5.2 N5/N6 | 「末帧对齐」一条 → 出发 `introExcessDeg`（减稳态）+ 抵达 `arrivalSnapDeg`。六条短腿从「全部预期红」改成 **3 红 / 3 绿**，并解释为什么正向短腿反而更糟 |
| 7 | 统一路径求值函数的变量、单位与数据依赖 | PRE §2.1（12 行符号表）+ §1.3（补 `κ`/`deviation`） | 上一稿写「未启用降速时 `warp` 是恒等」——**错**，实际是 `easeInOutCubic`；`s ≠ raw`。同时钉死「`introEnd` 作用在 `raw` 上」这条最容易搞错的依赖 |
| 8 | 更新复审报告的 SHA、分支、CI 与 U-5 | 本文头、§1、§6、§11 | 补入 `b217af8` 与 CI `47820289350`（#28，success）**以及 R1 的 `2671561` / `1dbb661` 与 CI `47830775220`（#30，success）**；U-5 从「未推送」改为「已闭环（含 R1）」；`#29` 的 `cancelled` 如实记入 §11 |
| 9 | 保留 `0c5b5a8` 为独立未决项 | §1.1、§6 U-1 | 不变。R1 未合并、未丢弃、未 rebase；只在矩阵里继续标注「该修复不在本轮基线」 |
| 10 | 更新 RED 预期结果与源码依据，仍保持 0 组实际运行 | RED §2.1/§2.2/§2.3/§16 | 期望值来源从「结构推断」改成「实测基线」；§16 追加说明：普查不是 RED，套件仍 **0 组已运行、0 条 RED 已复现** |

### 9.1 本轮自查发现并改掉的 4 处**自己的**错误

如实列出，方便复审直接查这四处：

1. **`warp` 是恒等** → 错。`positionProgress(null, raw) = easeInOutCubic(raw)`，
   导数峰值 3。连带把「融合窗口 `raw`→`u`」也算错了（RED §2.3 已标出这一行）。
2. **「24 条腿红」名单错 4 条**：上一稿列了 L-03 / L-08（实测 11.7° / 2.4°，绿），
   漏了 L-20 / L-41（实测 51.9° / 54.6°，红）。计数碰巧对，成员不对。
3. **「六条短腿全部预期红」** → 实测只有 3 条（L-12 / L-19 出发、L-42 两侧）。
   根因：上一稿把「`introEnd` 撞 0.60 夹紧」当成了「转不完」。
   `L-22` 撞了夹紧却只剩 0.66° 残余——2.25 s × 95°/s = 214°，够 180°。
4. **P4 的方向错**：把「前视距离下界」当成「可以调大的容差」。
   实际 0.6 与 22° 是方向相反的两条约束，必须放弃一条。

### 9.2 一处需要复审特别确认的**判据容差**（**R2 已否决本节结论**）

> **R2 撤回**：本节当时认为 95.1°/s 是「限速器对齐余量 0.105%」，据此加了 `2e-3` 容差。
> R2 复核后确认：`95.11099399` 就是 `1.66 × 180/π`，95.1 只是**四舍五入**，
> 不存在「额外的百分比余量」。正式判据改为 `ω·(1+ε_float)`，`ε_float` 只留浮点量级。
> 本节**保留原文**作为修订记录，结论以 §12.1 任务 A 与 §12.3 第 1 条为准。

「逐帧角速度 ≤ 95°/s + 1e-6」这个既有写法，在 42 腿上会产生 **24 条假红**：
实测这 24 条的峰值恰为 **95.1°/s**，来源是 `stepTowards` 在「剩余角度不足一步」时的对齐，
属设计行为（余量 0.105%）。因此矩阵把阈值写成 `95 · (1 + 2e-3)`，
并**明确标注这是「重新标定容差」而不是「降低断言」**——真越界的 8 条（185–6120°/s）一条没漏。
**这一条请复审明确认可或否决**，因为它是本轮唯一动到既有阈值表述的地方。

---

## 10. 基线普查（42 腿，一次性只读）

**做法**：`traceLeg(plan, leg, { fps: 60, speedShaping: 0 })`，读 `LegTraceSummary`。
`plan` 由 `createJourneyOrder(20260421)` + `getStarNode` 生产派生（不手抄坐标）。
脚本在系统临时目录、跑完即删，不进仓库，不写 `docs/evidence/`。

**六条最重要的实测结论**：

| # | 结论 | 数 |
| --- | --- | --- |
| 1 | 巡航误差超 30° 的腿 | **24 / 42**（规则：窗口含 `eternity`/`fortune`/`courage` 之一；唯一例外 L-24 是出发泄漏） |
| 2 | 镜头实际速度峰 | **321.2 u/s**（L-06），同期轨道参考速度峰 55.8，比值 **5.75×** |
| 3 | `peakSpeedOf` 96 点 vs 逐帧 | 同段 100.2 vs **282.9**，低估 **2.8×** |
| 4 | 抵达硬转超标（>1.58°） | **8 条**，最坏 L-08 **101.99°**（= 6119.7°/s × 1/60） |
| 5 | 出发超额超标（>1.58°） | **10 条**，最坏 L-24 **94.68°**；若直接比 0 会误报 26 条 |
| 6 | 六条短腿 | **3 红**（L-12 / L-19 / L-42）/ 3 绿（L-22 / L-33 / L-40） |

**这六条都不是「更精确的估计」，而是对上一稿结论的修正**：其中 1、3、5、6 直接改了红名单。

**R2 降级声明（任务 F）**：本节与 RED §2.1 的 42 行数据来自**一次性只读普查**，
脚本未入库 ⇒ 任何人无法复核。因此：

- 它们**不是**「已独立复现的基线」，只能算**研发参考**（量级与分布可信，具体数值待重测）；
- 正式 RED 必须自带**六件套**（可复现命令 / 脚本 / 有效配置 / 固定 SHA / 原始数据 /
  退出码 + 证据哈希），那一套才算「可复现」；
- 本节保留不改（任务书第三节：不删历史结论），但**不得**据此写「已通过 / 已否决」。

---

## 11. 提交与 CI

| 项 | 值 |
| --- | --- |
| 首轮提交 | `93455f1`（三份文档） |
| 更正提交 | `b217af8`（星名 `witness` → 实有星名） |
| R1 修订提交（主体） | `2671561`（3 files changed，+709 / −269；点态预算、五项分解、42 腿实测） |
| R1 修订提交（措辞修正） | `1dbb661`（3 files，+7 / −5；去掉「零例外」与 24 条的自相矛盾） |
| R1 内容提交（CI 依据） | `1dbb661a1e53ae2b71015ee93102813e717e1e4e` |
| 远端分支 | `fix/m01-camera-03-pre`（本地与远端一致） |
| R1 前 CI | run `47820289350` / #28 / head `b217af8` / `conclusion = success` |
| R1 中间提交的 CI | run `47830493968` / #29 / head `2671561` / `conclusion = cancelled`（被 #30 concurrency 取代，**不作通过依据**） |
| R1 的 CI（最终依据） | run `47830775220` / #30 / head `1dbb661` / `event = push` / 两个 job 均 `success` |
| 回填提交（R1） | `1f8df31`（只改表格文字，把 `#30` 的结论填回来，不改任何结论） |
| **R2 分支** | `fix/m01-camera-03-pre-r2`（从 `1f8df31` 起） |
| **R2 修订提交** | `039f95daeb3ca51287ec81c9a96428b0ef314ea3`（3 files changed，+886 / −276；契约收口） |
| **R2 的 CI（内容提交）** | run `47842698119` / #32 / head `039f95d` / `event = push` / `conclusion = success` |
| R2 回填提交 | `ccfaca8`（只改本文 §9.2 的撤回说明、§11 的 SHA/CI 两格，以及 PRE §3.1 的 `λ` 量纲；**不改任何结论**） |
| R2 回填的 CI | #33 / head `ccfaca8` / `conclusion = success` |
| R2 行数修正 | `e672cec`（把 §11 的 `+887` 改成 `+886`，以 `git show --stat` 为准） |
| R2 行数修正的 CI | #34 / head `e672cec` / `conclusion = success` |
| 记录本表这一笔 | 纯文档、只补上面三行；**它自己的 CI 不在本表记录**（否则每次记录都会再触发一次，无限递归）。规则：**以远端 HEAD 的 run 为准**，`git rev-parse @{u}` 取 SHA，再到 Actions 页面看该 SHA 的 run |
| `main` | `e7193fc`（未触碰） |

---

## 12. 本轮修订说明（R2，逐条对应任务书 A–H）

### 12.1 A–H 逐条对照

| 任务 | 要求（原文要点） | 落点 | 改之前 → 改之后 |
| --- | --- | --- | --- |
| **A** | 否决 `95×(1+2e-3)`；真实来源是 `maxTurnRate = 1.66 rad/s` ⇒ `95.11099399°/s`；`stepTowards` 的对齐不是「额外余量」；判据用 `maxTurnRate × dt`，只留浮点误差；禁止改限速值 / 忽略抵达帧 / 放大物理限制 | PRE §4.2(3)、§5.2 N4、§6.3；RED §2.2 #6、§16 条件 3 | 「`95 + 1e-6` → `95·(1+2e-3)`（重新标定容差）」→ **`ω·(1+ε_float)`，`ω = 1.66×180/π`，`ε_float = 1e-9` 待实测校准**。理由改写：95 只是 95.111 的四舍五入，**不是控制余量**；`2e-3` 撤销 |
| **B** | 核验 `solve` 终点对齐与 `arrivalSnap` 的调用顺序；定义四个量；禁止用整步转角冒充残差；重核 R1 八条；帧率一致性要验「每帧转角 vs 时间步长」，不得用 `arrivalSnap × fps` 恒定为唯一判据 | PRE 新增 §5.4；§5.1 末帧行；§6.2 三行；RED §2.2 #7、§10 10.1/10.2 | 「抵达硬转 `arrivalSnapDeg`」→ **`preSnapResidual`（判据，今天读不到）+ `lastFrameAngle`（判据）+ `snapCorrectionAngle`（记录）+ `actualAngularRate`（记录）**；旧字段**停用**并说明原因（单段 0.01° / 分段 13.00°，语义混装）。R1 八条确认为 `lastFrameAngle`，真实残差比它小一个 `ω·dt`（L-08：101.99 → **100.41**） |
| **C** | 统一物理弧长 / 无量纲参数 / 位置进度 / 时间的单位；完整算实际路径的向量导数；`σ` 用一致链式求导；复核 `W = 0.6`，不得称为已证明最优；区分三个量；Q-07 比向量合成与真实位移导数；规划期使用已知起点位姿与 `deviation` | PRE §2.1（补 `ℓ/arc/ω/dt`、`κ` 改成 `1/世界单位`）、§2.2（重写）、§3.4（重写）；RED §11 Q-07/Q-08、§2.3 | 单位：`d/ds` 与 `d/dℓ` 混比 → **全部在 `ℓ` 上做，最后乘 `arc·ṡ`**。向量导数：新增**按 `α/β` 分组**的完整式（`α` 项与沿轨项部分抵消）。`W`：**撤回「最优宽度」**，给出 `r₃ ∝ 1/W` 的单调表（W=0.1→13.5、0.6→2.3 u/s）。三个量：① 分量向量和 / ② 模长和（保守上界）/ ③ 实际模长，并说明 **② 与 ③ 差 29% 是数学必然**，5% 判据不可满足 |
| **D** | 绝对与相对两条预算；覆盖出发、巡航、抵达、接轨；相对必须对齐空间进度；126 只在缓动与均速前提下有效，换映射须重验 | PRE §2.3（改「四个必要条件」）、§4.2（六条判定）；RED §2.2 #12/#13、#11 前条件 | 单一点态预算（且只覆盖巡航窗口）→ **两条预算 × 全航段 `[0,1]`**：绝对 `v_cam ≤ V_max`，相对 `∀s: v_new(s) ≤ ρ·v_base(s)`（等弧长网格 `Δs ≤ 1/1024`）。126 加三条前提 + 一张「映射 → `ease′max` → 上界」表（线性 42 / smoothstep 63 / 五次 78.75） |
| **E** | 保留三个出发量；`introExcessDeg` 降为辅助；不许较大中位数抵消真实失败；绝对误差 / 目标姿态误差 / 窗口可行性 / 角速度四条独立口径 | PRE §5.2 N7/N8/N9/N10；RED §2.2 #8/#9、§10 10.1 | 判据 `introExcessDeg ≤ 1.58°` → **判据 `introResidualDeg ≤ 30°`（绝对）+ 诊断 `introExcessDeg`**。新增「五条独立口径」表：出发绝对误差 / 抵达强制对齐 / 目标姿态误差 / 窗口可行性 / 角速度，并写明「同一条腿可以 N7 红、N5 绿，这是两个事实」 |
| **F** | 42 腿普查保留为研发参考，不删不覆盖；未入库 ⇒ 不得声称已独立复现；正式 RED 须给六件套 | PRE §2.5 注；RED §2.1 注；本文 §10 声明 | 新增**证据地位**三段：研发参考 / 不得称已复现 / 六件套清单（命令、脚本、配置、SHA、原始数据、退出码+哈希）。数据一行没删 |
| **G** | PRE 增加 CAMERA-03-PROTOTYPE；D 是待验证方案；允许比较五个变体；最终构图与默认参数由用户体验确认；本轮不实现 | PRE 新增 §8（5 变体 + 记录维度 + 三条规则 + 入口出口）；§3.4 末句；本文 §6 P6 | 「D 推荐」→ **「D 待验证」+ 独立 PROTOTYPE 阶段**：V0 基线 / V1 自适应降速 / V2 连续伴轨偏移 / V3 速度预算包络 / V4 几何与时间联合规划；**禁止自动加权择优**；默认参数与构图由用户签字 |
| **H** | S01-B 继续独立阻断；禁止执行有凭据风险的旧 Canary；预留最小隔离 / 失败路径清理 / 上传门禁失败注入；`0c5b5a8` 独立未决 | PRE §9.1（新增）、§9 表；RED §14（补 S-09/S-10）；本文 §6 U-7、U-1 | 「阻断项：无」→ **「设计阶段无阻断；S01-B 是独立取证阻断项」**。新增三项预留：S-03/S-07（隔离 + 失败清理）、**S-09/S-10（上传门禁失败注入，今天从未验证）**。`0c5b5a8` 标「未合并、未删除、未 rebase」 |

### 12.2 本轮自查发现并改掉的 **6 处错误**（都是我自己在前两稿写的）

| # | 前稿写法 | 实际 | 影响 |
| --- | --- | --- | --- |
| 1 | 「`arrivalSnapAngle` 就是末帧对齐残差」 | 它在 `solve` 的 ⑥ **之后**测；单段腿 0.01°、分段腿 13.00°，语义混装（F15） | R1 的 #6 与 #7 其实是同一个测量（差 60 倍），不是两条判据 |
| 2 | 「95.1 是限速器多转 0.105%，所以要 2e-3 容差」 | `1.66×180/π = 95.11099399`；95.1 只是**四舍五入** | 凭空引入了 0.2% 的软阈值；已撤销 |
| 3 | 「`‖do/darc‖ = 15.51` 比 `κ·√(p²+l²) = 10.0` 低估 55%」 | 前者是 `d/ds`、后者是 `d/dℓ`，差一个 `arc`（14.2–148.9） | F03 的数值依据撤销，改回解析结论；「上界 345 u/s」作废 |
| 4 | 「D 对 ⑤ 只能事后核账」 | `deviation` 在 `travelOrbit` 里、`resolveWindows` **之前**赋值（`CameraMotion.ts:531-539`） | ⑤ 进规划期预算，不再推给事后 |
| 5 | 「D 有一个最优过渡宽度 `W`」 | `r₃ ∝ 1/W` 单调；剩余项与 `W` 无关 ⇒ **没有内点最优** | 改为「W 由构图决定，归 PROTOTYPE」 |
| 6 | 「Q-07 要求保守上界与实测差 ≤ 5%」 | `‖a+b‖ ≤ ‖a‖+‖b‖`，正交时差 29% | Q-07 改比「向量合成 vs 位移差分」；新增 Q-08 反向验上界 |

另外修掉一处**航段 ID 手抄错误**：PRE §2.5 第 3 点把出发泄漏那条写成 `L-19`，
实际是 `L-24`（`L-19` 是 `fortune→courage`，绿）。计数与规则不受影响，
但它说明「手抄名单」不可靠——RED 里凡按 ID 列名单的断言，都应由**同一份表自动生成**。

### 12.3 需要复审确认的三处（本轮全部动了既有表述）

1. **角速度判据**：`ω·(1+ε_float)`，`ε_float = 1e-9`（待 RED 实测校准）。
   请确认「`ε_float` 只允许浮点量级」这一条成立；若复审认为需要更大的数值容差，
   请给出**实测依据**（不是百分比拍脑袋）。
2. **抵达判据**：旧字段停用、改用 `preSnapResidual + lastFrameAngle`。
   请确认「停用 `arrivalSnapDeg`」不违反「不删历史结论」——本报告与矩阵都**保留**了它的 8 个值，
   只是不再作为判据。
3. **出发判据**：`introResidualDeg ≤ 30°`（判据）+ `introExcessDeg`（诊断）。
   请确认 `30°` 这个绝对阈值可接受（它是 M01-CAMERA-02 巡航峰判据的同口径值）；
   若认为出发应更严（例如 15°），请给定值，RED 的 #8 基线随之重算。

### 12.4 结束条件核对

| 条件 | 实际 |
| --- | --- |
| 只改三份 PRE 文档 | 是（`git diff --name-only` 只有这三份） |
| 不碰生产源码 / 既有测试断言 / 历史证据 / main / 集成分支 | 是（`src tests scripts playwright.config.ts docs/evidence` 零改动；跑了一次既有测试但没改它） |
| 保留历史修订记录 | 是（R1 的 §9–§11 与 RED 的 R1 说明全部保留，只在其后追加 R2） |
| 完成契约修订即停止 | 是（未做 PROTOTYPE 实验、未跑 RED、未改默认参数） |
| 状态只能二选一 | **`PRE_R2_READY_FOR_REVIEW`** |
