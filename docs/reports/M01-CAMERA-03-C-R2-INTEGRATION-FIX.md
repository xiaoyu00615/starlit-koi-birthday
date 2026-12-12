# M01-CAMERA-03-C-R2-INTEGRATION-FIX 交付报告

**状态：`CAMERA_03_C_R2_INTEGRATION_FIX_READY`**（范围见 §1 的三条前置条件，逐条有证据）

本轮只做**工程接线修复**：让 G4 / G5 真正按自己那条路径完成规划、运动、前视与抵达，
并把「首帧 144 u/s」这件事查清楚。**没有**开展新的数学优化，**没有**改任何产品参数、
判据或正式默认路径。

---

## 1 结论先行

| 交付条件（§9） | 结论 | 证据 |
| --- | --- | --- |
| 路径源一致性 | **成立**：三处 `this.sampler` → `this.active`，四处消费者同源 | §3；`tests/engine/camera-c-r2-integration-fix.test.ts`（10 条） |
| 首帧连续性 | **成立**：首帧 0.038–0.044 u/s，落位单独记账 | §5；`integration-fix/lab/screenshots.json` |
| 独立位姿量测 | **成立**：速度 / 角速度由相邻**交付位姿**与真实步长算出 | §6；`CameraMotionExecution.delivery`、`getLabMetrics()` |
| 真实浏览器预览 | **成立**：6 张运镜图 + 3 张纯净画面，无 JS 错误 | §7；`integration-fix/lab/*.png` |

**必须同时声明的一件事**：G4 / G5 在真实航段上仍然是 `INFEASIBLE`（转身预算装不下 150° 折返）。
这与本轮改动无关，本轮**没有**动它，也没有拿它当通过条件。§8 如实列出。

---

## 2 固定基线与分支

| 项 | 值 |
| --- | --- |
| 固定 SHA（父） | `fa2f244b8caf1ace9a9b0ebbfae9350691297b73` |
| 父分支 | `fix/m01-camera-03-c-r2-review-fix` |
| 本轮分支 | `fix/m01-camera-03-c-r2-integration-fix` |
| `main` | `e7193fc2`，未改、未合并、未重写历史 |
| 历史证据 | `docs/evidence/m01-camera-03/c-r2/{lab,gates,probes,probes-review-fix}/` 一个文件没动；本轮全部落在 `integration-fix/` |

---

## 3 IF01：路径源统一（三处）

### 3.1 改了什么

`CameraMotion` 里同时存在两份「位置从哪来」：

- `this.sampler`：构造时那份（舞台永远是 `OrbitSampler`）；
- `this.active`：**本段有效**路径源（`pathSource ?? sampler`，候选从 `travelOrbit` 覆盖）。

修复前只有「起点采样 / 抵达机位 / 前视」走 `active`，而真正决定运动的三处走 `sampler`：

| 位置 | 修前 | 修后 | 后果（修前） |
| --- | --- | --- | --- |
| `planLegMotion` 的 `sampler` | `this.sampler` | **`this.active`** | 时长 / 映射 / 需求积分 / 路径指纹按金轨算 |
| `createPathPlan` 的 `sampler` | `this.sampler` | **`this.active`** | 路径计划账本说的不是走的那条路 |
| `update` 的 `evaluatePathInto` | `this.sampler` | **`this.active`** | **交付位置根本不走候选**——G4/G5 只是换了前视 |

于是「计划说 A、执行 B」：偏差补偿按候选算（=0），求值按金轨走。§5 的 143.94 u/s 就从这条缝里出来。

### 3.2 顺带补上的两个身份

- `MotionPathSource.pathSourceId`：`rail` 或 `candidate:<曲线指纹>`。`OrbitSampler` 返回 `'rail'`，
  `CandidatePathSource` 返回候选自己那条曲线的 16 点指纹。
- `PathPlan.identity` 增加 `pathSourceId` + `fingerprint`，与 `MotionPlan.identity` 同源同值。

**为什么必须有**：G4 / G5 与 G2 的轨道、`u` 区间、伴轨参数**完全相同**，`pathFingerprint`
原来的 11 个组成项一个都不变 ⇒ 两份不同的计划会撞成同一个指纹（实测撞过，见探针 `IF-D`）。

### 3.3 不改 G2 的证明

`tests/engine/camera-c-r2-integration-fix.test.ts` 里有一条专门的「G2 行为不变」：
不传覆盖参数时，计划指纹与逐帧位置与「显式传 `{pathSource: null, lookField: null}`」逐位相同，
且整段位置与金轨采样点最大偏差 < 1e-6。

---

## 4 IF02：真实路径一致性（测试方式也要改）

### 4.1 为什么上一轮的夹具盖住了这条缺陷

上一轮的写法：

```ts
new CameraMotion({ sampler: candidateSource })          // ← 候选当构造参数
motion.travelOrbit(leg, lookAt, { pathSource: candidateSource })
```

`this.sampler` 本身就是候选，`active === sampler` ⇒ **接线错了也测不出来**。
真实舞台不是这样：控制器永远用原始 `OrbitSampler` 构造，候选只从第三个参数进来。

本轮 `tests/engine/lab-run.ts` 也改成舞台接法（`baseSampler`），
所以 42 × 3 的回归数字是**新接线**下重算的，不是旧结果的复述。

### 4.2 新增套件（10 条，全绿）

| 用例 | 断言的是什么 |
| --- | --- |
| 舞台接法与夹具接法的计划逐字段一致 | 路径指纹 / 需求积分 `cameraLength` / 时长 / 方向场身份 |
| 路径身份进指纹 | G4/G5 ≠ G2；G4 == G5（同一条曲线）；`cameraLength` 不等于轨道弧长 |
| 逐帧交付位置 == `candidate.positionAt(q)` | 中段离金轨 > 0.5u，离候选 < 1e-6 |
| **负对照：去掉覆盖参数** | 同一条航段、同一份候选，偏差从 1e-6 跳到 **> 1u**（比值 > 1e6） |
| 反向起飞 | q=0 == 真实位姿；`endpoints.startSource === 'caller'`；抵达 reached |
| 暂停 / 恢复 | 暂停 30 帧位置与姿态**零变化**；恢复后仍逐帧贴候选 |
| 中途改道 | 新候选 q=0 == 暂停位姿；旧覆盖不残留；新段仍抵达 |
| G4 与 G5 同一 q | 位置逐点相同（< 1e-9），前视方向不同，`field.id` 不同 |
| IF03 镜像落位 | 见 §5 |

### 4.3 四枚接线负对照探针（4/4 KILLED）

| 探针 | 注入 | 结果 |
| --- | --- | --- |
| `IF-A` | `update` 的 `evaluatePathInto` 退回 `this.sampler` | **KILLED**（新增失败 6） |
| `IF-B` | `planLegMotion` 的 `sampler` 退回 `this.sampler` | **KILLED**（新增失败 2） |
| `IF-C` | `createPathPlan` 的 `sampler` 退回 `this.sampler` | **KILLED**（新增失败 1） |
| `IF-D` | `pathSourceId` 恒返回 `'rail'` | **KILLED**（新增失败 1） |

都是**生产变异**（改产品代码），每次只改一处、跑一次、原样还原并校验哈希。

---

## 5 IF03：144–173 u/s 的来源

### 5.1 五个位置（真实页面，`guardian→wish`，G4）

| 时点 | 位置（x, y, z） | 与上一步的距离 |
| --- | --- | --- |
| 重播之前 | `6.831, 6.495, -44.968`（上一段飞完停在 wish） | — |
| `snapTo` 之后 | `-3.172, 0.354, -37.303`（guardian 的**授权落位**） | **14.02 u** |
| `travelOrbit` 之前 | `-3.172, 0.354, -37.303` | 0 |
| 候选 q=0 | `-3.172, -37.303`（与落位逐位相同） | 0 |
| 第一个推进帧 | `-3.1757, 0.3546, -37.3059` | **0.0050 u** |

`G5` 与 `G4` 逐位相同；`G2` 的落位更远（`54.241 u`，从上一段结束位置来），首帧位移同样是 0.004–0.005 u（同一个量级）。

### 5.2 修复前（父提交 `fa2f244`，同一页面、同一段、同一操作）

| 项 | 修前 | 修后 |
| --- | --- | --- |
| 首帧交付位置 | `-14.417, -45.703` | `-3.176, -37.306` |
| 首帧位移 | **14.4 u / 0.1 s** | 0.0036 u / 0.1 s |
| 首帧速度 | **143.94 u/s** | 0.044 u/s |
| 整段峰值 | 143.94 u/s（`maxSpeed`） | 29.56 u/s（独立量测） |
| `G5` 首帧 | **143.94 u/s**（与 G4 同值） | 0.039 u/s |

### 5.3 它是什么、不是什么

- 修前首帧落点 `(-14.417, -45.703)` 与 `resolveArrivalFrame(plan, 'guardian', backward=true)`
  = `(-14.43, 3.55, -45.70)` **逐位吻合**。也就是说：那一帧交付的是一个**落位姿态**，
  不是飞行路上的点 —— 它是「同一个节点的另一侧停靠位」，与镜头真实起点的差正好 **14.4 u**。
- 修前 `plannedDeviation` = **0**（偏差是按候选 q=0 算的，而候选 q=0 就是真实位姿），
  求值却按金轨走。也就是说：这段 14.4 u 的差**没有任何一项在吸收它**，一帧就把它走完了。
- 修后：四处消费者同源，偏差按走的那条路算（G2 上它就是那 14.4 u，由 `smoothstep(0, 0.45, q)`
  的 join 窗口吸收；G4/G5 上候选从真实位姿起笔，偏差本来就是 0），首帧自然连续。

**它是「落位」，不是「飞行」**：`snapTo` 是唯一被授权的瞬移入口。本轮把它记成
`landing{from,to,distance,frame}`，**不进飞行速度**；落位之后的每一帧（包括首帧）都进预算。

### 5.4 诚实边界

父提交上「哪一次调用把位置挪到镜像位」的完整调用序列，**没有**在 Node 里确定性复现出来
（夹具里 `snapTo` 位姿与 `sample(leg,0)` 恰好重合，镜像差为 0，所以夹具复现不出这个跳变）。
因此 §5.2 的前后对照是**真实浏览器**测出来的，机制解释是「几何吻合 + 修复后消失 + 探针可咬住」
三者合起来的推断，不是逐行复现。这一点写在 §8 的第 2 条。

---

## 6 IF04：真实执行量测

### 6.1 口径

- **所有位置与姿态改写完成之后**才记录：`motion.update()`（推进）与 `completeArrival()`（抵达对齐）
  都算改写，记录点在两者之后。
- 速度 = `|p_n − p_{n−1}| / step`，角速度 = `angle(q_{n−1}, q_n) / step`。
  **不读** `currentSpeed`：它在暂停 / 收尾 / 抵达对齐时会归零，用它取峰值会漏计。
- 首帧**计入**预算（不是排除）：它只是从落位之后重新建立基线，落位本身单独记账。

### 6.2 数字（真实页面，`guardian→wish`）

| 路径 | 峰值速度（独立） | ÷ 上限 40 | 首帧 | 峰值角速度 | 帧数 | 抵达 | 飞行异常位移 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| G2 | 29.24 u/s | 0.731 | 0.038 u/s | 95.1°/s | 89 | reached | 0 |
| G4 | 29.56 u/s | 0.739 | 0.044 u/s | 95.1°/s | 90 | reached | 0 |
| G5 | 29.56 u/s | 0.739 | 0.039 u/s | 95.1°/s | 91 | reached | 0 |

### 6.3 计划身份与时间映射指纹

`getLabMetrics()` 现在回显：`planSignature` / `planFingerprint` / `mappingFingerprint` /
`lookFieldId` / `strategy` / `revision` / `candidateArcLength` / `railArcLength` / `failedConstraints`。

同一段实测：候选弧长 **80.02 u**，轨道弧长 **67.95 u**（差值就是「镜头走的不是金轨」），
`lookFieldId` 三条分别是 `rail` / `G4:path-tangent` / `G5:look-field`。

新增 `mappingFingerprint(TimeMapping)`：把 `progressAt` 在 16 个等分点上的取值折成 32 位整数。
`planSignature` 记的是时长 / 窗口 / 剖面身份，**不含**这条时间→空间的曲线，两条时长相同、
映射不同的计划会被审计成同一份。

`CameraMotionExecution` 也补了同源的 `delivery{firstFrameSpeed, firstFrameStep, maxSpeed, maxAngularRate}`，
与自报的 `maxSpeed` 并列（两个数不一致本身就是线索）。

---

## 7 IF05：有限回归与真实预览

### 7.1 六条关键航段（三条候选 × 6 = 18 行）

`departure→encounter`、`encounter→departure`、`encounter→wish`、`wish→encounter`、
`guardian→wish`、`departure→guardian`：**18/18 reached，0 exhausted，末姿态误差 0°**，
15 行控制器 `VERIFIED_FEASIBLE`，3 行因实测 > 40 u/s 判 `INFEASIBLE`。

### 7.2 42 条有向航段 × 3 固定种子（126 行/种子 = 378 行）

| 种子 | 抵达 | `exhausted` | `capped` | 计划层 `INFEASIBLE` | `VERIFIED_FEASIBLE` | 控制器 `INFEASIBLE` | 末姿态最坏 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| `20260421` | 126 / 126 | 0 | 124 | 124 | 94 | 32 | 0° |
| `20260422` | 125 / 126 | 1 | 124 | 123 | 103 | 23 | **13.968°** |
| `20260423` | 125 / 126 | 1 | 120 | 122 | 88 | 38 | 0.746° |

合计 378 行：**376 抵达 / 2 未抵达**，两条都是 G4 的 `exhausted`：

- `20260422 · L40 eternity→courage · G4`：末姿态差 13.968°、抵达残差 15.5531°，
  `required 138.99 s` 压进 `planned 8 s`；
- `20260423 · L05 departure→fortune · G4`：末姿态差 0.746°、残差 2.3313°，
  `required 145.54 s` 压进 `planned 8 s`。

控制器 `INFEASIBLE` 的那 32 / 23 / 38 行**全部**是「实测速度超 40 u/s」这一条，
没有别的成因。角速度最坏 95.112°/s（上限 95，`+0.12%` 的浮点余量）。

### 7.3 参数实验（60 行）

`vMax 40/50/60/80`、`maxDurationSeconds 8/10/12`、前视弦角 `22/30/40°`，与上一轮同口径重跑。
**不据此推出任何「最优参数」**——本轮的任务不是调参。

### 7.4 本机启动与操作（真实预览）

```bash
# 仓库根目录
npm install                       # 首次
npm run dev -- --host 127.0.0.1 --port 4173
# 打开 http://127.0.0.1:4173/journey
```

页面右侧是 **CAMERA LAB** 面板（点「展开」）：

1. `起点 → 终点` 选一段（例如 `guardian → wish`，长段 + 发夹弯）；
2. 点 `G2 生产路径` / `G4 等弧长样条` / `G5 样条+前视弦` 切换（**只影响下一段**）；
3. 点 `播放` 起飞。主画布就是**真实场景里的摄像机视角**，左下角小图是俯视轨迹（补充）；
4. 读数：当前路径 / 候选弧长 / 计划·剩余 / 飞行峰值（独立量测）/ 速度上限 / 抵达状态 /
   可行性 / 进度 / 首帧 / 计划指纹；落位与飞行异常位移分别提示；
5. 取消勾选 `调试叠加`、`路径标向`、`前进方向`、`前视连线`、`俯视轨迹`，
   就只剩星空与运镜本身（证据里的 `*-03-clean.png` 就是这一屏）。

> 复算截图：`M01C3_EVIDENCE_WRITE=1 npx playwright test tests/e2e/camera-lab-paths.spec.ts`

---

## 8 门禁与证据

### 8.1 门禁

| 门禁 | 结果 |
| --- | --- |
| `npm run typecheck`（app / node / e2e 三套 program） | 通过 |
| `npm run lint` | 通过，0 告警 |
| `npm run build` | 通过 |
| `npx vitest run` | **4 文件 / 44 条红 / 964 通过（1008）** |
| `npm run test:e2e` | **102 passed / 27 skipped / 0 failed** |
| `npm run evidence:check` | 通过（扫描 1638 个文本文件，跳过 103 个二进制/超大文件） |

**44 条红与上一轮逐字节相同**（`identical=44`、`differing=0`）：既没修好、也没变坏。
本轮新增 10 条测试，全部绿。

### 8.2 探针台账

| 集合 | 数量 | 状态 |
| --- | --- | --- |
| `probes/`（C-R1 + C-R2，历史） | 47 | **一个文件没动**，其中 `C-06` 仍是 `SURVIVED` |
| `probes-review-fix/`（E04 八条缝隙） | 6 | 未动 |
| `probes/`（本轮 `integration-fix/probes/`） | 4（`IF-A`…`IF-D`） | **4/4 KILLED**，还原哈希全部一致 |

### 8.2b 真实 CI（GitHub Actions · Run #55，提交 `8d6d0d9`）

| 步骤 | 结论 |
| --- | --- |
| 安装依赖 / 类型检查 / ESLint / 证据安全检查 | **success** |
| Vitest | **failure** —— 44 条既有红（§8.1），不是本轮引入 |
| 生产构建 / Playwright | 因前一步失败被 skipped（本地分别跑过：`build` 通过，`test:e2e` 102/27/0） |

`gates/ci-run-55.json` 存了 API 原文（步骤名 + 结论）。本环境没有 GitHub token，
`actions/jobs/{id}/logs` 需要认证，所以 CI 侧的失败条数拿不到；本地复现数是 44 / 1008，
两份全量日志与逐条对照都在 `gates/`。

### 8.3 证据清单（`docs/evidence/m01-camera-03/c-r2/integration-fix/`）

```text
lab/controller-runs.json              18 代表航线 + 378 行（42 腿 × 3 种子）+ 60 行参数实验
lab/screenshots.json                  IF03 五位置 + 独立量测读数 + 计划身份（sourceSha/generatedAt）
lab/g{2,4,5}-0{1,2}-*.png             6 张：中段 / 抵达（主画布 = 真实摄像机视角）
lab/g{2,4,5}-03-clean.png             3 张：关掉全部叠加后的纯净运镜画面
gates/full-vitest-integration-fix.log 本轮全量 vitest 原始输出
gates/full-vitest-compare.json        与上一轮逐条对照（identical=44 / differing=0）+ 两份日志 SHA-256
probes/                               4 枚接线负对照的完整记录（补丁 / 退出码 / 失败用例 / 还原哈希）
qualitative/CAMERA-浏览.html           本机启动 / 操作步骤 / 纯运镜说明（可离线打开）
hashes.json                           本目录 **36 个文件**的 SHA-256（逐文件）
README.md                             复算命令、口径、以及与上一轮数字不可混用的原因
```

关键文件的哈希（全表见 `hashes.json`）：

| 文件 | 字节 | SHA-256（前 16） |
| --- | --- | --- |
| `lab/controller-runs.json` | 438,227 | `78a129028dae7d28` |
| `lab/screenshots.json` | 4,976 | `b038c8f4e7fa3d1f` |
| `gates/full-vitest-compare.json` | 1,055 | `f524395b6ab83634` |
| `probes/summary.json` | 1,916 | `437f4a4ec758de46` |
| `probes/IF-A.json` | 2,407 | `a51d2d414ab2d3dd` |

证据的 `sourceSha` 是**生成时**的提交（`320f4c96e2c08251a3756d76c3db9d66d703a4ed`），
由生成命令显式传入；代码里没有写死任何提交号，也没有用父提交冒充。
其后的 `31fe681` 只改生成器的默认输出目录（不涉及被测代码），因此数字与那份提交一致。

---

## 9 未做 / 不做（以及为什么）

1. **不改 G4/G5 的 `INFEASIBLE`**：150° 折返的转身预算装不下，是几何与产品参数问题，
   本轮只修接线。改它属于「调参」或「新数学优化」，任务书明确排除。
2. **不换正式默认路径**：`StarfieldStage.setPathCandidate` 只有 Camera Lab 调用，生产不传。
3. **不改七颗星位置、可见星轨、速度与时长上限、角速度与抵达残差判据**：一个都没动
   （`git diff` 里 `CameraConfig.ts` 零改动）。
4. **不进 M02、不跑旧 Canary。**
5. **不声称「参数最优」**：§7.3 只是把上一轮的三组实验用新接线重跑一遍。

### 9.1 三处测试基础设施变更（都不是判据）

| 变更 | 原因 |
| --- | --- |
| `vitest.config.ts` 的 `testTimeout: 60_000` | 42 腿 × 真实控制器的套件单跑 1.7–8.7 s，全量并行时默认 5 s 会被挤爆成 `TestTimeoutError`（本轮实测 3 处）。只放超时，断言一条没改 |
| `journey.spec.ts` 七颗星用例 90 s → 180 s | 该用例单跑 49–52 s、同 worker 连跑 78 s、全量并行顶到 90 s。只放超时 |
| `camera-arrival-adjudication` A-01 显式 60 s | 同上（42 腿全程，默认 5 s） |

### 9.2 自我更正

- 初稿把「修前首帧 = 14.4 u」直接写成「路径源接错」的结论，但**没有**先证明
  「14.4 u 到底是什么」。补测后才发现它逐位等于 `guardian` 的**反向抵达位**——
  也就是说它是一次落位，而不是飞行点。报告按后者写。
- 上一轮我用「候选当构造参数」的夹具，等于在测试里替产品做了一次它不会做的接线。
  本轮的 `lab-run.ts` 已改成舞台接法，42 × 3 的数字全部重算。

---

## 10 一句话

**G4 / G5 现在真的沿着自己那条曲线飞完了全程，首帧不再瞬移；144 u/s 是落位，不是飞行速度。**
运镜可行性（150° 折返的转身预算）仍是开放问题，交给你做视觉与参数决策。
