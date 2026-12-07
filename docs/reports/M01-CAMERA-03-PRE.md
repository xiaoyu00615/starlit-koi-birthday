# M01-CAMERA-03-PRE · 只读复审与设计报告

**状态：PRE_READY_FOR_REVIEW**

- 模式：DESIGN_ONLY / READ_ONLY（`src/**`、`tests/**`、默认参数、证据文件零改动）
- 基线：`b4b587e37c52d26cb64d7cff6a7004b9fcc79c10`
- 本文分支：`fix/m01-camera-03-pre`
- 交付：本文 + `docs/plans/M01-CAMERA-03-PRE.md` + `docs/plans/M01-CAMERA-03-RED-MATRIX.md`
- 未运行任何新测试；未运行旧 Canary；未改 `main`；未合并；未进 M02

---

## 1. 基线核验

逐项**实测**，不以研发总结代替。

| 项 | 期望 | 实测 | 结论 |
| --- | --- | --- | --- |
| 仓库 | `xiaoyu00615/starlit-koi-birthday` | `git remote -v` → `https://github.com/xiaoyu00615/starlit-koi-birthday.git` | 一致 |
| 父提交 SHA | `b4b587e37c5…fcc79c10` | `git rev-parse b4b587e…` → 同一 40 位 | 一致 |
| 远端 `fix/m01-camera-follow` | `b4b587e` | `git ls-remote origin refs/heads/fix/m01-camera-follow` → `b4b587e37c52d26cb64d7cff6a7004b9fcc79c10` | 一致（网络已恢复） |
| 设计分支 | `fix/m01-camera-03-pre` | 从 `b4b587e` 新建，`git rev-parse HEAD` = `b4b587e…` | 一致 |
| 工作区 | 干净 | `git status --short` 空 | 一致 |
| `main` | 未触碰 | `git rev-parse --short main` → `e7193fc` | 未改 |
| CI Run | `47759987027` | API 查询：`name=CI`、`head_branch=fix/m01-camera-follow`、`head_sha=b4b587e…`、`run_number=26`、`event=push`、`conclusion=success` | **通过** |

CI 的两个 job 逐步骤结论（API `/jobs`）：

| job | 步骤 | 结论 |
| --- | --- | --- |
| 类型 / 规范 / 单测 / 构建 | 安装依赖 / 类型检查 / ESLint / 证据安全检查 / Vitest / 生产构建 | 全部 `success`（12 步） |
| Playwright | 安装 Chromium / 浏览器测试 / 打包已审证据 / 证据安全检查（暂存目录）/ 上传门禁 | 全部 `success`（13 步） |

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

## 2. F01–F14 复核总表

「可达性」按**用户能不能在正式包里遇到**分级，不按「代码里有没有这段」分级。

| 编号 | 缺陷 | 可达性 | 源码位置 | 严重度 | 本轮结论 |
| --- | --- | --- | --- | --- | --- |
| F01 | 正式默认 `speedShaping = 0` | 正式包：不启用；证据构建：**可能被 Lab 存档覆盖** | `CameraConfig.ts:128`、`CameraLabPanel.tsx:94,133` | 中（证据可信度） | **属实**。默认值正确，但「默认 0」在证据环境不成立 |
| F02 | 速度规划缺少最终可行性确认 | Lab（`speedShaping>0`） | `CameraMotion.ts:657-681` | 中 | **属实**：`ceiling` 夹断后不再复核，静默返回超速映射 |
| F03 | 伴轨横向/后撤偏移在高曲率处引发额外位移 | **正式包可达** | `OrbitSampler.ts:184-197`、`math/vector.ts:35-44` | **高** | **属实**。解析式 `κ·√(p²+l²)·v`，`eternity` 处 10.0×轨道速度 |
| F04 | 32 点转向预算与实际需求不一致 | **正式包可达**（每段都算） | `CameraMotion.ts:130,167-226` | **高** | **属实**。32 点按**进度等距**，长腿每步 2.1 单位，一步跨过整个急弯 |
| F05 | `MIN_CHORD_ARC` 可能违反弦角限制 | **正式包可达** | `CameraLookAhead.ts:67,148,164` | 中 | **属实**。下界 0.6 在 r=0.34 处对应 101° 弦角，且回拉后不复核 |
| F06 | 极短航段 × 时长上限 × 末帧对齐 | **正式包可达** | `OrbitPlan.ts:574-579`、`CameraMotion.ts:644` | 中 | **属实**。短腿的 `ceiling` 恒为 `2.5×minDuration=3.75`，与 8 s 无关 |
| F07 | 实时参数与缓存计划状态不一致 | Lab | `OrbitSampler.ts:203-219`、`StarfieldStage.ts:958,879-884` | 中（调参时失真） | **属实，且是「三份几何并存」**，不是一处 default |
| F08 | Lab 循环/停止/旅程的状态所有权 | Lab | `StarfieldStage.ts:422-436,492-506,963-985` | 中 | **属实**：`showOverview()` 不清 `labLoop`，`restart` 后旧循环仍武装 |
| F09 | 重播 / 运动重建 / 几何重建的语义 | Lab | `StarfieldStage.ts:365-374,445-452,345-351` | 中 | **属实**：三个名字只有两条路径，几何重建根本没有入口 |
| F10 | 量测用基础时长 + 累计时间导致错位 | 量测 | `CameraLegTrace.ts:330-338,374` | 中（证据） | **属实**：第 2 段起 `raw = t_global / duration_本段 > 1` |
| F11 | 09 四方案比较条件不一致 | 量测 | `CameraComparison.ts:294-311` | 中（证据） | **属实**：`segmented` 用整段，其余三列用改道段 |
| F12 | 峰速估算遗漏真实接轨偏差 | Lab（用于定时长） | `CameraSpeedProfile.ts:249` | 中 | **属实**：`peakSpeedOf` 不含 `deviation` 衰减 |
| F13 | 浏览器真实位姿与采样生命周期证据不足 | 证据 | `tests/e2e/camera-reverse.spec.ts:118-152` | 中（证据可复现性） | **属实**：rAF 同队列不同序、`dt` 用 wall-clock、转速与位姿不同帧 |
| F14 | 证据缺 SHA 与配置同源校验 | 证据 | `scripts/m01camera02-evidence.mjs` | 中 | **属实**：只有 `generatedAt`，无 SHA / 无 dirty / 无有效参数指纹 |

**分级结果**：正式包真实可达 4 条（F03/F04/F05/F06），Lab 6 条（F01 部分、F02、F07、F08、F09、F12），
量测 2 条（F10/F11），证据 2 条（F13/F14）。

**这 14 条里没有一条是「代码风格」问题**——每条后面都能挂一个可判定的数。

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
- **解析**：`|do/ds| ≈ κ·√(p²+l²) = κ·3.406`；`eternity`（κ=2.941）得 10.0，
  即镜头横甩速度是轨道速度的 10 倍。按峰值 `v≈3×巡航`，上界 345 u/s；
  实测 30→480 fps 为 146.7 / 207.1 / 240.1 / 246.7 / 273.0——**还在向上收敛**。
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
| P1 | 折角处镜头允许多贴轨（候选 D 的 `V_budget`） | `∞`（≡ 现状） | 一个数（u/s），或「不许改构图」⇒ 候选 D 不启用 |
| P2 | 短腿装不下转身怎么办 | 维持 2.5× | 三选一（抬倍数 / 允许 8 s / 允许分段） |
| P3 | `speedShaping` 是否启用 | 0 | 0 / 4.5 / 按航段类型 |
| P4 | `MIN_CHORD_ARC` 是否调整 | 0.6 | 维持 / 调到 1.0–3.0 |
| P5 | 42 条腿是否全部纳入巡航判据 | 只纳入旅程实际会飞的段 | 是 / 否（会影响长腿 126 u/s 的解释） |

**没有 P1 与 P2 的答案，CAMERA-03 的实现可以做到「不改行为、只修量测与所有权」
（F07/F10/F11/F13/F14 + F04/F05 的报告口径），但动不了 F03/F06 的观感结论。**

---

## 6. 未完成与未决

| 编号 | 事项 | 原因 |
| --- | --- | --- |
| U-1 | 本地未推送提交 `0c5b5a8` 的去留 | 不在任务书基线内；含帧率一致性测试与三处量测假象修复，与本轮 Q-05/A-06 重叠 |
| U-2 | 42 条腿的实际指标 | 本轮只读，不能跑新测试；矩阵已列全，等实现阶段跑 |
| U-3 | 09 四列修正后的数字 | 依赖 F11 修复，本轮不修 |
| U-4 | GPU 机器重录录像 | M01-CAMERA-02 遗留；本机 5 fps |
| U-5 | 完整 CI（GitHub Actions）对本分支 | 分支已建但未推送；`fix/**` 会触发 CI（`.github/workflows/ci.yml:5-9`） |
| U-6 | 凭据轮换确认 | `USER_ACTION_UNCONFIRMED` |

**没有阻断项。** 设计不依赖任何未确定的外部条件，可以进入独立复审。

---

## 7. 本轮变更文件

```
docs/plans/M01-CAMERA-03-PRE.md            新增（设计冻结：调用链 / 契约 / 候选 / 文件规划）
docs/plans/M01-CAMERA-03-RED-MATRIX.md     新增（14 组红测 + 14 枚探针 + S01-B 设计）
docs/reports/M01-CAMERA-03-PRE.md          新增（本文件）
```

`src/**`、`tests/**`、`scripts/**`、`playwright.config.ts`、`docs/evidence/**`：
**零改动**（`git status` 可验证）。

---

## 8. 状态

**PRE_READY_FOR_REVIEW**

- 基线、父提交、远端、工作区、CI Run `47759987027` 已逐项实测；
- F01–F14 逐条落到源码行号，并给出「正式包可达 / Lab / 量测 / 证据」分级；
- S01-B 只读核验确认任务书判断属实，脚本未运行；
- 运动模型给出 A/B/C/D 四候选与可判定的必要条件，**默认行为不变**；
- RED 矩阵含 42 种有向航段全枚举、5 种子、暂停改道、反向、短路、首次接轨、
  异常步长、参数变更、末帧对齐、量测口径、浏览器采样、证据同源、凭据隔离；
  逐条写明**旧实现预期失败原因**，并明示「尚未运行、未复现」；
- 需要用户拍的五条（P1–P5）与六个未决项（U-1–U-6）已单列；
- `main` 仍 `e7193fc`，未合并、未建 PR、未进入 M02。
