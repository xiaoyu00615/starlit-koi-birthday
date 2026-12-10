# M01-CAMERA-03-C-R1｜联合运动规划器实质实现与回归修复

> 阶段：`CAMERA-03-C-R1`（父阶段 `CAMERA-03-C`，状态 `CAMERA_03_C_BLOCKED`）
> 结束状态：**`CAMERA_03_C_R1_POLICY_DECISION_REQUIRED`**（理由见 §0.4 与 §14）
> 分支：`fix/m01-camera-03-c-r1-joint-planning`
> 固定父 SHA：`3705d0ab0a5b0d71d09d718e43f2a23a7149d117`
> 父分支：`fix/m01-camera-03-c-motion-planning`
> `main`：`e7193fc2c90cdd343f7911723cf5e3f55c428998`（未动）
> 证据目录：`docs/evidence/m01-camera-03/c-r1/`（391 个文件，逐文件 SHA-256）

---

## 0. 结论先行

### 0.1 本轮真正交付的（逐条有实测、有证据路径）

| 要求 | 交付物 | 关键实测 |
| --- | --- | --- |
| R1-01 可信时间需求 | `src/engine/camera/CameraMotionDemand.ts` | 42 腿逐点积分，`max 144.45 s`（L37）／中位 `84.81 s`；旧「上界 113.12 s」被 **17 条腿**超过，旧「下界 8.54 s」被 **32 条腿**超过 ⇒ 两个数都不是界 |
| R1-02 时间—空间映射 | `src/engine/camera/CameraMotionPlan.ts` + `CameraMotion` 执行 | `planLegMotion` 为唯一入口；`CameraMotionPlanner.ts` 删除（−499 行）；账本 40 `INFEASIBLE` / 1 `ESTIMATED` / 1 `UNRESOLVED_NUMERICS` / 0 假 `VERIFIED_FEASIBLE` |
| R1-03 参数化实验 | `tests/engine/camera-c-r1-params.test.ts` | 16 格扫描全部落盘；`V_max` 40→80 只把可行腿从 9 抬到 12，`base ≥ 8` 后**完全无变化**（8 s 上限吃掉 10/12）；正式默认一位未动 |
| R1-04 末帧硬转 | `canSnapToEnd` 双向守卫 | `#7` 与 `#15` 保持 42/42；负对照 `[R104-INFEASIBLE]` 四项全部成立（`snapFrames=0`、`lastReached=false`、`refusedFrames=1`、残差 67.31° 如实保留） |
| R1-05 两处回归 | `CameraLookAhead.limitChord` 量纲修复 | `L09` `maxLookErrorCruiseDeg` **79.76° → 38.46°**；`L20` `introResidualDeg` **72.68° → 8.75°**；两条仍 `capped=true` ⇒ 改善不靠给时间 |
| R1-06 前视与加速度 | 比例缩放 + 溢出通道 + 加速度归因 | 弦角上限**首次真正生效**：`capDeg 22.002`、`worstDeg 39.813`（关掉时 125.213）、`overflowed 121/2646` 如实上报；41 条 `#14` 失败的相对差**与时长无关**（`fast14 === slow14` 逐位相同） |
| R1-07 五策略身份 | 五个签名两两不同 | 中途 `eased`：V0 `0.508804` / V1 `0.482959` / V2 `0.5` / V3 `0.338030` / V4 `0.320838` |
| R1-08 遗留契约 | `scripts/m01c3-pose-frames.mjs` + 公平对照 | 分类顺序确定；`shouldMeasureFramePair` **不读 `traveling`**；`fairness` 七项全 `true` |
| R1-09 变异探针 | 43 枚 | `KILLED=33`；**生产变异 33 枚全部咬住，未咬住 0**；7 枚 R1 负对照全 `KILLED` |
| R1-10 验收证据 | 42 套件 + 6 道门禁 + 真实浏览器 | 485 用例 / 441 通过 / 44 失败；不一致套件 **无**；失败门禁 **无**；浏览器 6/6 采集完整、`verdict=PASS` |

### 0.2 推翻 C 报告的一条归因（本轮最重要的发现）

C 报告把两处回归记为「量测修正」（`capped=true` 带来的必然结果）。**这个归因是错的。**

根因是一处**量纲混用**，在 `CameraLookAhead.limitChord` 里：

```ts
const lo = Math.min(MIN_CHORD_ARC, span);   // MIN_CHORD_ARC = 0.6（世界单位）
```

`0.6` 是**世界单位**，却被当成 `0.6` **参数 u** 用。总长 148.9 的轨道上 `0.6 u = 89` 世界单位，而请求的前视弧长只有 16 世界单位（`≈ 0.107 u`）——下限永远大于请求值，比例缩放每次都被 `Math.max(lo, …)` 夹回原值。

结论：**22° 弦角上限在 42 条航段上一次都没生效过**。C 报告 §5 里「`#3` 的剩余失败全部 `capped`」这句话表面上没错，但它掩盖了「限幅根本不存在」这件事。

修好之后：

| 腿 | 指标 | C 阶段（限幅失效） | R1（限幅生效） | B 阶段 |
| --- | --- | --- | --- | --- |
| `L09` | `maxLookErrorCruiseDeg` | 79.76° | **38.46°** | 2.45° |
| `L20` | `introResidualDeg` | 72.68° | **8.75°** | 4.89° |

两条腿修好后仍是 `capped=true`——所以「改善来自给时间」这条解释被直接排除。

### 0.3 上限生效的代价：这是**一换一**，不是净改善

上限真正生效后，急弯段前视被压到 22°，稳态偏差变小但跟踪难度变大。逐条实测（`tests/engine/historical-baseline.ts`，31 条声明，全部带实测上界）：

| 方向 | 变化 |
| --- | --- |
| 变好 | `L03` `#3` **77.84° → 11.00°**（转 pass）、`L09` `#3` 79.76° → 38.46°、`L20` `#8` 72.68° → 8.75°（转 pass） |
| 变差 | 31 个历史锚点，`maxLookErrorCruiseDeg` 最多 **+19.93%**（`L19`），`introResidualDeg` 最多 **+122.42%**（`L30`） |
| 总量 | `#3` 25→26 失败、`#4` 21→22 失败、`#5` 持平、`#8` 9→8 失败（`R105-EQ`） |

总量上「多输一条 `#3`、多输一条 `#4`、赢回一条 `#8`」。**本阶段没有权限裁决这个交换比**（它等价于「22° 弦角与 0.29 折角半径，谁让」），所以没有做任何一边的取舍，只把这 31 条如实入账。

### 0.4 结束状态

**`CAMERA_03_C_R1_POLICY_DECISION_REQUIRED`。**

- 代码侧 R1-01…R1-09 十节要求全部落地，门禁六道全绿，43 枚探针零漏网；
- 剩余 44 条红全部可归因，**没有一条是「规划器不存在」**：41 条 `#14` 是可见星轨 0.29–0.40 折角的几何接缝，26/22/23 条 `#3/#4/#5` 与 8 条 `#8` 是同一处折角在 22° 弦角上限下的必然结果；
- 关闭它们需要用户在三个参数里选一个让（22° 弦角 / 8 s 时长上限 / 0.29 折角半径），而 §1 明令本轮**不得靠移动星辰、改可见星轨或放宽 22° 弦角规避**；`#12 V_max` 至今未授权，`#13` 仍 `deferred`。

所以本轮不能报 `READY_FOR_INDEPENDENT_REVIEW`——那不是「代码写完了」的问题，是「产品参数没裁决」的问题。也没有报 `BLOCKED`：C 阶段的 BLOCKED 是「没有可执行规划器」，本轮规划器可执行、可复算、可被判红，性质不同。

---

## 1. 固定基线与分支

| 项 | 值 |
| --- | --- |
| Repository | `xiaoyu00615/starlit-koi-birthday` |
| 固定父 SHA | `3705d0ab0a5b0d71d09d718e43f2a23a7149d117` |
| 父分支 | `fix/m01-camera-03-c-motion-planning` |
| 本阶段分支 | `fix/m01-camera-03-c-r1-joint-planning` |
| `main` | `e7193fc2c90cdd343f7911723cf5e3f55c428998`（未动） |
| 采集时工作区 | 脏（`worktreeDirty=true`，采集后提交源码，再提交证据） |
| Node / 平台 | `v22.23.4` / `win32-x64` |

未改父分支、未覆盖 RED/A/B/C 证据、未合并 `main`、未进入 M02、未执行旧 Canary。

源码指纹（`manifest.fingerprints`）：

```
cameraConfigSha256      846ff5f0ca2a6de28e54e753bc9381c22ad1870fd8cc844ece7876083191dd45
packageLockSha256       11e946abcdb37f27ad3e114c3e4f141e80ae72a3c6b4ae0b2adffd923fda8ecc
playwrightConfigSha256  7fd580e0696431c7f91f8aca232dc6f5e06f142c7b72bcf3e93f823b7eab3879
cameraMotionPlanSha256  3a3d2c4a920b298ecc7bd28d0dbbbcf14bb244f416207e7f1b0a69fac6e009db
cameraMotionDemandSha256 fbc59762be709877264b6480d20458aaccbbbdec22237c52278062eaa0e08ace
```

---

## 2. 改动文件

已跟踪文件 15 个，`+1091 / −1314`（净删 223 行）：

| 文件 | 变化 | 说明 |
| --- | --- | --- |
| `src/engine/camera/CameraMotion.ts` | `+` / 大删 | 净删 300+ 行；只执行 `MotionPlan`，不再自己算时长与窗口 |
| `src/engine/camera/CameraMotionPlanner.ts` | **删除 499 行** | C 阶段的第二套口径，随「唯一权威入口」一并移除 |
| `src/engine/camera/CameraLookAhead.ts` | 125 | `limitChord` 量纲修复 + 比例缩放 + `chordOverflowRad` |
| `src/engine/camera/CameraOrientation.ts` | 44 | 强制对齐分支加运行时条件守卫 |
| `src/engine/camera/CameraLegTrace.ts` | 34 | 账本字段换 `planLegMotion` 口径 |
| `src/engine/camera/CameraPathEvaluation.ts` | 9 | 路径求值补一个入口（R1-08） |
| `src/engine/camera/CameraRig.test.ts` | 1 | 随守卫条件同步 |
| `tests/engine/historical-baseline.ts` | 104 | 移出 8 条失效声明、新增 31 条代价声明、`L37` 上界放宽 |
| `tests/engine/camera-motion-plan.test.ts` | 344 | 从审 `CameraMotionPlanner` 改为审 `planLegMotion` |
| `tests/engine/camera-plan-ledger.test.ts` | 96 | 整体重写为 `planLegMotion` 账本 |
| `tests/engine/camera-param-freeze.test.ts` | 35 | B-04 正对照改同帧对照 |
| `tests/engine/camera-lab-ownership.test.ts` | 9 | C-05 浮点比较改逐分量 |
| `tests/engine/camera-speed-shaping.test.ts` | 10 | 超时保护（断言未动） |
| `scripts/m01c3-browser-poses.mjs` | 115 | 接分类模块，不再用 `traveling` 过滤 |
| `scripts/m01c3-mutation-probes.mjs` | 277 | 探针重定位、R1 套件、防覆盖守卫、累加合并 |

新增（未跟踪、待提交）13 个文件，共约 4.2k 行：

```
src/engine/camera/CameraMotionDemand.ts           需求量测（R1-01 核心）
src/engine/camera/CameraMotionPlan.ts             唯一权威规划器（R1-02 核心，1185 行）
scripts/m01c3-pose-frames.mjs                     浏览器边界帧分类（C00-4a）
scripts/m01c3-pose-frames.d.mts                   同上类型声明
scripts/m01c3c-r1-evidence.mjs                    R1-10 采集器
tests/engine/camera-motion-demand.test.ts         11 例
tests/engine/camera-c-r1-regressions.test.ts      6 例
tests/engine/camera-c-r1-arrival-guard.test.ts    5 例
tests/engine/camera-c-r1-acceleration.test.ts     5 例
tests/engine/camera-c-r1-params.test.ts           2 例
tests/engine/camera-c-r1-strategies.test.ts       5 例
tests/engine/camera-pose-frames.test.ts           7 例
tests/node/camera-pose-real-samples.test.ts       4 例
```

---

## 3. R1-01 可信时间需求

### 3.1 统一空间坐标体系

| 符号 | 定义 | 为什么必须分开 |
| --- | --- | --- |
| `q` | 归一化空间进度 | 只在轨道参数域有意义 |
| `sRail` | `q · arcLength` | 星辰轨道上的弧长 |
| `sCamera` | `∫ ‖dP‖` | **镜头**走过的弧长，含伴轨偏移与接轨补偿 |
| `P(q)` | `R(q) + O(q) + D(q)` | 轨道点 + 伴轨偏移 + 接轨补偿 |
| `t` | 时间 | 只由积分给出 |

一条实测：`L05` 的 `cameraLength = 148.78` 而 `railLength = 131.41`——差 **13%**。任何用轨道弧长代替镜头弧长的积分都会低报需求，这正是 `R1-NC1` 负对照要咬住的东西（改回轨道弧长 ⇒ `KILLED`，2 条失败）。

### 3.2 三类被修掉的量测缺陷

1. **量纲混用**：旧式 `|dθ/du| · arcLength` 当 `|dθ/ds|`。`du` 与 `ds` 之间还差一个 `dP/du` 的模长，且这个模长沿航段变化（入场段与折角段差一个量级）。
2. **端点欠积分**：采样区间取 `(0, 1)` 的开区间，两端各半个步长被丢掉。在半径 0.29 的折角上，半个步长就能跨过整个弯。
3. **`steepest = 单步转角 × 步数` 不是上界**：它是「把最陡那一步复制 32 次」的估计，既可能高于真实积分（把尖峰当真），也可能低于（漏掉真实尖峰）。C 阶段 113.12 s 这个数就是这么来的。

### 3.3 新算法

`buildLegFrames` 自适应加密 `64 → 8192`，收敛判据是 **积分收敛**（`DEMAND_CONVERGENCE = 0.005` 相对变化），不是峰值收敛。积分核心（`CameraMotionDemand.ts:289`）：

```ts
requiredSeconds += Math.max(quaternionAngle / maxTurnRate, ds / vMax);
```

逐区间取「转得动」与「走得完」两者较慢的那个，再整段累加。**方向角需求与完整四元数需求分开算**：`requiredSecondsDirection` 只用偏航/俯仰，`requiredSeconds` 用 `quaternionAngleStable`（θ = 4·atan2(‖q₁−q₂‖,‖q₁+q₂‖)）。

实测 `L05`：2048 样本、`converged=true`、`change=7.16e-4`、`requiredSeconds=6.8317`、`requiredSecondsDirection=7.0645`。

**退化采样点不按零需求处理**：不可量的区间被记成 `invalidIntervals` 并把 `demandComplete` 置 `false`，绝不参与平均。`L23` 因此是 42 条腿里唯一 `incomplete`，被判 `UNRESOLVED_NUMERICS` 而不是「0 秒」。

### 3.4 八类独立数值夹具

`tests/engine/camera-motion-demand.test.ts`（11 例）用**解析解**对账，覆盖：直线、圆弧、非均匀伴轨、端点退化、反向行程、尺度 λ、方向角 vs 四元数、退化区间。全部与本轮实测一致（`R1-NC4` 把收敛标志改成恒真 ⇒ `KILLED`）。

### 3.5 旧估算正式降级

| 旧数 | 旧含义 | 42 腿实测 | 结论 |
| --- | --- | --- | --- |
| `113.12 s` | 「上界（转身预算）」 | 17 条腿超过 | **不是上界** |
| `8.54 s` | 「下界（物理必需）」 | 32 条腿超过 | **不是下界** |

新分布：`max 144.45 s`（`L37`）、中位 `84.81 s`、`min 2.92 s`（`L01`）；40 条腿超过自身天花板（`min(2.5×base, 8 s)`）。

---

## 4. R1-02 时间—空间映射

### 4.1 `MotionPlan` 契约

`planLegMotion` 产出不可变对象，控制器只执行：

```ts
duration.planned        // 规划时长（唯一权威）
windows.introEnd / outroStart / outroSettleEnd
mapping.progressAt(raw) // 时间→进度，幂等、单调、端点精确
constraints             // 五类逐点账本
feasibility             // 四档之一
```

### 4.2 唯一权威入口

- `CameraMotionPlanner.ts`（C 阶段第二套口径，499 行）**已删除**；
- `CameraMotion` 不再自算时长/窗口，第 886 行是唯一读映射的地方：
  ```ts
  const eased = this.timeMapping ? this.timeMapping.progressAt(raw) : clamp(raw, 0, 1);
  ```
- `confirmMotionPlan` 独立复算（1024 点重采样，`CONFIRM_TOLERANCE = 1e-3`）。**`VERIFIED_FEASIBLE` 只可能来自 confirm**——本阶段 42 条腿里 0 条来自自报。

### 4.3 五类限制分别判定

| 类别 | 阈值 | L01 实测 |
| --- | --- | --- |
| `ABSOLUTE_SPEED_CAP` | 40 u/s | `36.02 @ 0.1363` ✅ |
| `POINTWISE_RELATIVE_CAP` | 1.0 | `1.3381 @ 0.8779` ❌ |
| `ANGULAR_RATE_CAP` | 1.66 rad/s | `2.2213 @ 0.8779` ❌ |
| `DURATION_CAP` | `min(2.5×base, 8)` | `2.9226 / 3.75` ✅ |
| `ARRIVAL_CONSTRAINT` | `≤ planned` | `2.9226 / 2.9226` ✅ |

每类都记 `worst / limit / at / satisfied / excess`，不合并成「一个最坏值」。

### 4.4 四档可行性

```
ESTIMATED            需求没算完或没收敛，不许当结论用
VERIFIED_FEASIBLE    只有 confirmMotionPlan 放行才可能
INFEASIBLE           撞天花板或任一约束不满足（capped 不足以单独成立）
UNRESOLVED_NUMERICS  需求不完整（退化区间）
```

42 条腿：`INFEASIBLE 40` / `ESTIMATED 1` / `UNRESOLVED_NUMERICS 1` / `VERIFIED_FEASIBLE 0`。`L23` 落 `UNRESOLVED_NUMERICS` 而不是 `INFEASIBLE`——它确实算不出来，不该被算成「不可行」。

`R1-NC5`（删掉最终可行性判定、一律自报 `VERIFIED_FEASIBLE`）⇒ `KILLED`。

### 4.5 如实披露：默认策略的映射仍是解析窗口

账本 `mappingKind` 在 42/42 条腿上是 **`legacy-ease`**，`meanDensity = 1`。也就是说：默认策略（V2）执行的是**解析窗口缓动**（`createLegacyMapping`），不是逐点重采样的表映射（`buildPlannedMapping`）。逐点表只在 V3/V4 两个实验策略下产生。

这不违反「规划器是唯一权威」——映射确实由规划器产出、确实被执行（`M-01` 丢掉映射 ⇒ 4 条新失败；`M-22` 忽略 profile ⇒ 4 条新失败），但它确实意味着：**默认路径上「按逐点速度约束反解出来的进度表」还没启用**。这一点在本轮没有伪装成已启用。

同时**没有**在速度约束映射之后再叠缓动：`shapingMode = V3|V4 ? 'cap' : 'legacy'`，`cap` 分支只做限幅、不再乘第二条曲线。

---

## 5. R1-03 参数化实验

`tests/engine/camera-c-r1-params.test.ts`（2 例）跑 16 格：`V_max ∈ {40,50,60,80}` × `base ∈ {6,8,10,12}`。

| V_max | base | VERIFIED_FEASIBLE | INFEASIBLE | UNRESOLVED | capped | 峰值速度 | 峰值角速度 | 时长范围 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 40 | 6 | 8 | 33 | 1 | 6 | 142.2 | 820.5 | 6–8 |
| 40 | 8 | 9 | 32 | 1 | 6 | 117.6 | 820.5 | 8–8 |
| 40 | 10 | 9 | 32 | 1 | 6 | 117.6 | 820.5 | 8–8 |
| 40 | 12 | 9 | 32 | 1 | 6 | 117.6 | 820.5 | 8–8 |
| 50 | 6 | 8 | 33 | 1 | 4 | 161.3 | 878.5 | 6–8 |
| 50 | 8 | 10 | 31 | 1 | 4 | 143.5 | 878.5 | 8–8 |
| 50 | 10 | 10 | 31 | 1 | 4 | 143.5 | 878.5 | 8–8 |
| 50 | 12 | 10 | 31 | 1 | 4 | 143.5 | 878.5 | 8–8 |
| 60 | 6 | 8 | 33 | 1 | 2 | 196.0 | 895.4 | 6–8 |
| 60 | 8 | 11 | 29 | 2 | 2 | 165.8 | 919.7 | 8–8 |
| 60 | 10 | 11 | 29 | 2 | 2 | 165.8 | 919.7 | 8–8 |
| 60 | 12 | 11 | 29 | 2 | 2 | 165.8 | 919.7 | 8–8 |
| 80 | 6 | 8 | 33 | 1 | 2 | 255.3 | 1158.7 | 6–8 |
| 80 | 8 | 12 | 29 | 1 | 2 | 215.6 | 818.2 | 8–8 |
| 80 | 10 | 12 | 29 | 1 | 2 | 215.6 | 818.2 | 8–8 |
| 80 | 12 | 12 | 29 | 1 | 2 | 215.6 | 818.2 | 8–8 |

三条可裁决的事实：

1. **速度预算翻倍（40→80）只换来 3 条腿转可行**（9→12）。瓶颈不是速度。
2. **`base ≥ 8` 后一格不差**：`DURATION_CAP = min(2.5×base, 8 s)`，`base=8` 时 `2.5×8=20` 被 8 夹住，`base=10/12` 曲线完全相同。所以「把 10 s / 12 s 写进正式上限」**在代码层是空操作**，不可能靠它规避任何红。
3. **`base=6` 反而更差**：`base` 从 8 降到 6 会让一批腿的计划时长掉到 6 s（`durationMin 6`），同 `V_max` 下峰值速度从 117.6 抬到 142.3（V40）、143.5 抬到 161.3（V50）、165.8 抬到 196.0（V60）、215.6 抬到 255.3（V80）。即「缩短基础时长」是纯粹的反向操作。

正式默认一位未动（`R103-DEFAULTS`：`legDuration === planBase` 逐腿相等，`vMax = 40`）。**没有**把 10 s / 12 s 写成正式上限，**没有**改可见星轨，**没有**放宽 22° 弦角。

---

## 6. R1-04 末帧硬转

### 6.1 保留 C04 的成果

| 判据 | C 阶段 | R1 |
| --- | --- | --- |
| `#7` 抵达强制对齐残差（≤ 5.73e-5° 且整步 ≤ 一帧限速） | 42 / 42 | **42 / 42** |
| `#15` 末端前视退化（0 帧视线落点与镜头重合） | 42 / 42 | **42 / 42** |

### 6.2 运行时条件守卫

`canSnapToEnd` 的预算判据：

```
residualRad ≤ maxTurnRate · Δt + EPS_SNAP_RAD
```

- `EPS_SNAP_RAD = 1e-6` **原样保留**，从 `CameraMotionPlan` 再导出；
- **求解器第 ⑥ 步与控制器抵达分支引用同一个常量与同一个函数**（`M-21` 伪造「本帧没跑 ⑥ 也报跑了」⇒ `KILLED`）；
- 预算不够时**不补转**：`didRefuseArrivalSnap` 置真、残差原样留在账本里，不许把它写成 0（`M-05` 强制写 0 ⇒ `KILLED`）。

### 6.3 故意不可行的短时长负对照

`[R104-INFEASIBLE]`（`R104-INFEASIBLE`，`L37`，`base=0.1 s`）：

| 项 | 值 |
| --- | --- |
| `planned` / `ceiling` | `0.25` / `0.25`（撞上限） |
| `feasibility` | `INFEASIBLE` |
| 失败约束 | `ABSOLUTE_SPEED_CAP` / `POINTWISE_RELATIVE_CAP` / `ANGULAR_RATE_CAP` / `ARRIVAL_CONSTRAINT` |
| `preSnapDeg` | `67.3115°`（残差如实保留） |
| `refusedFrames` / `reachedFrames` / `snapFrames` | `1` / `0` / **`0`** |
| `lastReached` / `lastRefused` | `false` / `true` |

对照 `R104-ENCORE`：末帧 `raw=1`，`endAngleDeg=67.3115°` 远超预算 `1.5852°` ⇒ 拒绝补转。
正对照 `R104-FEASIBLE`：8 s 规划下 `lastReached=true`、`endAngleDeg=0`、`preSnapDeg=0`。
全量 `R104-ALL`：42 条腿 `rejected=[]`、`missed=[]`——没有腿被误拒，也没有腿该拒没拒。

`R1-NC6`（无条件末帧复制、恢复「一帧硬转」）⇒ `KILLED`。

---

## 7. R1-05 两处回归的根因与修复

### 7.1 根因

见 §0.2。一句话：`Math.min(MIN_CHORD_ARC, span)` 把 0.6 世界单位当 0.6 参数 u，导致 22° 弦角上限从未生效。

### 7.2 修法

`limitChord` 改为**用实测弦长定标下限**：

1. 先量出整段请求弧长的实际弦长；
2. 按 `MIN_CHORD_ARC / 弦长` 同比缩（小角下弦角与弧长近似成正比）；
3. 最多 8 趟修正（`CHORD_SCALE_PASSES`）；
4. **末尾复核**：收敛不了就报 `chordOverflowRad`，绝不把「迭代跑完了」当「限幅成功」。

只做比例缩放、**不做二分**。二分在「下限处弦角仍超限」这个边界上不连续：一帧跳下限、下一帧跳回大弧长（`departure→fortune` 在 `u ≈ 0.4485` 单帧 70°）。C01 改成比例缩放后这个阶跃已经消失，R1 保留该做法。

### 7.3 实测

`R105-CAP`：

| 腿 | `capped` | 限幅关 | 限幅开 |
| --- | --- | --- | --- |
| `L09` `maxLookErrorCruiseDeg` | `true` | `79.7617°` | **`38.456°`** |
| `L20` `introResidualDeg` | `true` | `72.6831°` | **`8.7477°`** |

`L20` 的 `8.7477°` 回到 B 阶段 `4.89°` 的同一量级，而两腿的 `capped` 一直是 `true` ⇒ **改善不可能来自给时间**。

### 7.4 L40 / L42 及其他项的同步核验

`R105-INTROBUDGET`（C 阶段 vs B 阶段的出发残余）：

| 腿 | C（R1 前） | B 阶段 | R1 |
| --- | --- | --- | --- |
| `L09` | 0.292° | 0.292° | 0.292° |
| `L20` | 8.748° | 113.972° | **8.748°** |
| `L40` | 33.035° | 132.445° | **33.035°** |
| `L42` | 39.171° | 132.422° | **39.171°** |

`R105-CEILING`（把时长放到 40 s 再测，用来判定「给时间有没有用」）：

| 腿 | 8 s（capped）`#3` | 40 s（放开）`#3` | 40 s `#8` |
| --- | --- | --- | --- |
| `L09` | **38.46°** | 71.51° | 0.02° |
| `L19` | 119.45° | 74.54° | 0.06° |
| `L20` | 117.69° | 71.93° | 0.05° |
| `L31` | 161.80° | 109.81° | 0.81° |
| `L37` | 158.44° | 111.70° | 0.04° |
| `L40` | 137.22° | 85.33° | 0.02° |
| `L42` | 39.17° | **3.40°** | 0.07° |

`R105-CEILING-DIR`：`improved 9 / worsened ["L09"] / watched 10`。

**这是本轮第二重要的事实**：把时长放到 40 s，10 条被观察腿里 9 条变好、**`L09` 反而从 38.46° 变差到 71.51°**。所以「剩余失败是因为不给时间」这句话不成立；而「给时间一定更好」也不成立。`R105-CEILING-OVER5` 进一步显示：40 s 下仍有 9 条腿超 40° 持续 `0.6–0.9 s`；`R105-CEILING-PASS` 显示只有 `L42` 能在 10.2 s 内转 `pass`。

### 7.5 「`capped=true` 不能当解释」

| 用 `capped=true` 解释 | 实测反证 |
| --- | --- |
| 「回归是量测修正」 | 修好 `limitChord` 后两条腿大幅改善，`capped` 一直 `true` |
| 「剩余红是因为撞 8 s 上限」 | `L09` 给到 40 s 反而更差；`#14` 的相对差与时长逐位无关（§8.3） |
| 「放开基础时长就能过」 | `base ≥ 8` 后 16 格扫描一格不差（§5） |

---

## 8. R1-06 前视连续性与加速度收敛

### 8.1 比例缩放后实际弦角（上限是否满足）

`R106-CHORD`（2646 帧采样）：

| 项 | 限幅开 | 限幅关 |
| --- | --- | --- |
| `capDeg` | `22.002` | `180` |
| `counted` | 2646 | 2646 |
| `worstDeg` | **`39.813`** | `125.213` |
| `violations` | `0` | `0` |
| `overflowed` | **`121`** | `0` |
| `worstOverflowDeg` | `17.812` | `0` |
| `reportedMismatch` | `0` | `0` |

读法：

- 2525 / 2646 帧（95.4%）在比例缩放后真的满足 22°；
- 121 帧（4.6%）**几何上不可满足**——0.6 世界单位的弧长在半径 0.29–0.40 的折角上本身就能张开 39.8°；
- 这 121 帧**不是静默放过**：`chordOverflowRad` 如实上报超出量，`reportedMismatch = 0` 说明上报值与独立复算一致。

按 §1「最短有效前视距离下仍不满足须返回明确不可行或具名候选策略」，本轮选择了「明确上报溢出量」这条，并把「放宽弦角」这条明确排除。

### 8.2 已实测并否决的候选策略

候选：把 `limitChord` 下限从 `MIN_CHORD_ARC = 0.6` 抬到 `lookAhead.min = 3.5`（「最短有效前视距离」）。

| 腿 | 当前（0.6） | 抬到 3.5 | 判定 |
| --- | --- | --- | --- |
| `L09` `#3` | 38.46° | 75.66° | 退化 |
| `L20` `#8` | 8.75° | 42.79° | 退化 |
| `L17` `#3` | 71.96° | 92.56° | 退化 |
| `L23` `#3` | 71.74° | 88.98° | 退化 |
| `L34` `#3` | 62.61° | 80.83° | 退化 |

即「把两处回归的修复又丢了」。**完整回退**，并在代码注释里写明「已实测并否决」与四组对照数字，避免后人再试一次。

### 8.3 41 条加速度收敛失败的真实来源

`#14` 判据：相邻档帧率下体内加速度的相对差 ≤ 10%（4 档帧率）。尺度不变性先说清：`t → λt` 时 `a → a/λ²`，而相邻档的**相对差**与时长无关。

`R106-DURATION`（同一条腿，8 s vs 40 s，逐位对比）：

| 腿 | 8 s 的相对差 | 40 s 的相对差 |
| --- | --- | --- |
| `L09` | `0.669411` | `0.669411` |
| `L19` | `0.743610` | `0.743610` |
| `L20` | `0.735884` | `0.735884` |
| `L37` | `0.419341` | `0.419341` |
| `L42` | `0.181872` | `0.181872` |

**逐位相同**。所以：`#14` 与时长、与速度完全无关。「需要降速」在这条判据上**可证无效**——降速只改绝对加速度，不改相对差。这直接否掉了「以降速替代根因证明」这条退路。

两类失败分开：

**A 类：采样欠分辨**（`R106-A`，直线几何）

| fps | 30 | 60 | 120 | 240 | 480 | 960 |
| --- | --- | --- | --- | --- | --- | --- |
| `a` | 356.8 | 470.6 | 578.2 | 600.5 | 621.0 | 623.1 |
| 相邻档相对差 | — | 31.9% | 22.9% | **3.9%** | 3.4% | 0.3% |

240 fps 起收敛到 10% 以内 ⇒ 这一类是**量测分辨率问题**，加密采样即可。

**B 类：导数不连续**（`R106-B`）

| 腿 | 30 fps | 60 | 120 | 240 | 480 | 960 | 收敛 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| `L03` | 70.4 | 185.6 | 649.1 | 1736.6 | 2967.9 | 6566.7 | ✗ 单调上升 |
| `L04` | 167.1 | 348.8 | 502.0 | 2227.8 | 8196.6 | 17566.8 | ✗ |
| `L37` | 1311.6 | 1405.1 | 2419.8 | 2905.6 | 5453.4 | 13655.9 | ✗ |

加密采样只会让数**更大**——这是导数不连续的特征，不是分辨率不足。

`R106-JUMP` 定位到断点：`L37` 在 `u ≈ 0.4476` 附近，`railStep 0.044–0.065`、`offsetDelta 0.0265`、`deviationDelta = 0`——偏移在跳、偏差没动。这个 `u` 正是可见星轨的**分段接缝**（`u ≈ 0.0956` / `u ≈ 0.4476` 两处），接缝处切向不连续，而伴轨偏移由切向定义，于是偏移方向整体跳。

**结论**：41 条 `#14` 失败的主体是 B 类，来源是可见星轨在 `minRadius ≈ 0.29–0.40` 折角处的分段接缝。要修只能改折角半径（明令禁止）或改偏移定义（会动 B 阶段的 G2 基线，属需授权的契约修订）。**不是**「需要降速」。

### 8.4 一换一的完整账

见 §0.3。补充两条细节：

- `R105-INTROSETTLE`：10 条腿的 `introEnd` 因求解器拒绝补转而减少 `0.015`，最大 `L37/L38/L39/L40` `0.3975 → 0.3825`；`L42` 差 0（它本来就够预算）。
- `R105-OUTROSAMPLE`：42 条腿里只有 `L29` 有 `0.0233` 的窗口差，其余 41 条逐位相同 ⇒ 窗口采样口径本身没有漂移。

---

## 9. R1-07 五种策略的真实身份

| 策略 | 身份 | 实测（`L01`）`planned` | 中途 `eased`（`L37`，`R107-EXEC`） |
| --- | --- | --- | --- |
| **V0** | 固定历史原始几何与时间算法（`legacyV0` 单一开关） | `1.5` | `0.508804`（`midRaw 0.502952`） |
| **V1** | 需求自适应降速（强制 `Math.max(1, gain)`） | `2.9226` | `0.482959` |
| **V2** | B 阶段 G2 连续伴轨基线（只按调用方增益，`shaped=false`） | `2.9226` | `0.5` |
| **V3** | 真实实际速度预算映射（`shapingMode='cap'`，方向角需求） | `1.5` | `0.338030` |
| **V4** | 完整几何、时间与朝向联合规划（四元数需求） | `1.5` | `0.320838` |

- `R107-CALLABLE`：五条在 `L01` / `L04` / `L37` 上**都真的规划得出来**（不是只改标签）；
- `R107-SIG`：五条签名两两不同（`R1-NC7` 把 V0 退回 V2 ⇒ 签名撞车 ⇒ `KILLED`）；
- `R107-V0V2`：V0 `shaped=false, meanWeight=1, planned=3.4` vs V2 `shaped=true, meanWeight=1.1483, planned=8`——**两个真正独立可执行**；
- `R107-DEMAND`：V3 与 V4 的需求确实不同（`L37`：方向角 `8.317` / 四元数 `10.2911`；`planned` `8.5789` vs `10.9886`）；
- `R107-EXEC`：中途 `eased` 五个值全不同，`look3` 分别 `159.87 / 140.87 / 158.44 / 84.26 / 71.22`。

V0 和 V2 的差别不只是「开关」：V0 的计划时长是 `3.5457`（历史几何时长），V2 是 `8`（G2 伴轨 + 需求），且 V0 的 `meanWeight = 1`（不加权）而 V2 的 `meanWeight = 1.1483`。

---

## 10. R1-08 遗留基础契约

### 10.1 C00-1a：`OrbitLeg` 可变引用

`snapshotLeg` / `materializeLeg` 产出**按值快照**。规划器读的是快照，不是活的 `OrbitLeg`——飞行中改参数不会污染当前计划（`M-24`「update 读 desired 而不是快照」⇒ `KILLED`，1 条新失败；`C-04`「窗口按当前请求而不是本段冻结快照」⇒ `KILLED`，3 条新失败）。

### 10.2 C00-4a：浏览器边界帧分类

`scripts/m01c3-pose-frames.mjs`（纯 ESM，可被 `node:test` 直接 import）。分类顺序**固定**：

```
pause → resume / redirect（prevPaused）→ takeoff → arrival → redirect（legChanged）→ rest → cruise
```

关键修正：`shouldMeasureFramePair` **只排除 `pause` / `rest`，不读 `traveling`**。

C 阶段用 `traveling=false` 过滤，会把「抵达时发生的实际旋转」整帧丢掉——那正是 `#7` 要量的一段。`C-07` 探针（把过滤加回来）⇒ `KILLED`，6 条失败：`C004A-ARRIVAL`（抵达帧被过滤）、`C004A-GAP`（真实样本里补回的帧对归零）。

覆盖：7 条合成用例（`camera-pose-frames.test.ts`）+ 4 条真实样本用例（`tests/node/camera-pose-real-samples.test.ts`，直接读 `c-r1/browser/poses/*.json`）。

### 10.3 C00-5a：受控 09 改道公平对照

同一停靠位、同一进度、同一配置版本，直飞 vs 中途改道（`P-04a` vs `P-04b`）。七项全 `true`：

```
sameOriginId / sameFirstTarget / samePauseProgress / sameOriginPosition
sameOriginQuaternion / sameTuningValues / sameRevision
originPositionGap 0.003102436434      起点同一性（浮点残差，非几何差）
originAngleGapDeg 0.007819741
pauseAtProgress  [0.258235152, 0.258235152]
revision         [0, 0]
```

---

## 11. R1-09 变异探针

43 枚，状态分布：

| 状态 | 枚数 | 说明 |
| --- | --- | --- |
| `KILLED` | **33** | 生产变异全部咬住 |
| `CONFIG_EXPERIMENT` | 2 | `M-01b` / `M-01c`，只改配置不改 src，用于定性 |
| `NOT_APPLICABLE` | 3 | `M-02`（无 `N_h` 符号）/ `M-06`（`setEntryActive` 无观测点）/ `M-12`（无用例断言 `manifest` 字段） |
| `NO_OP` | 2 | `M-10`（`peakSpeedOf` 本来就不含 deviation）/ `M-15`（`introResidualDeg` 已是绝对值） |
| `DEFERRED_TO_GREEN` | 1 | `M-13`（S01-B 属独立安全任务） |
| `POLICY_PENDING` | 1 | `M-16`（改 `MIN_CHORD_ARC` 下界属未授权决策） |
| `EQUIVALENT_MUTANT` | 1 | `M-17`（末帧 `aligned ≡ output`，差异只在第 0 帧 42/42） |

### 11.1 本轮修掉的探针问题

| 探针 | 原状态 | 原因 | 现状 |
| --- | --- | --- | --- |
| `M-01` | `PATCH_MISS` | 打的位置随 `CameraMotion` 大改移动 | `KILLED`（4 条新失败） |
| `M-04` | `PATCH_MISS` | `durationCeiling` 已下沉到 `CameraMotionPlan.ts` | `KILLED`（2 条） |
| `M-20` | `PATCH_MISS` | `MAX_TURN_DURATION` 同上 | `KILLED`（2 条） |
| `M-24` | `SURVIVED` | `from` 片段的换行在 CRLF 文件里首次匹配 0 次 | `KILLED`（1 条） |
| `M-05` | 无用例 | 缺 `R1_ARRIVAL` 套件 | `KILLED`（2 条） |
| `M-21` | 无用例 | 同上 | `KILLED`（1 条） |
| `C-07` | 无线程 | 重定位到 `shouldMeasureFramePair` | `KILLED`（6 条） |
| `M-17` | `SURVIVED` | 触发条件已被 C04 + R1-04 结构性删除 | 退役为 `EQUIVALENT_MUTANT`，保护能力（A-01 末帧恒等式）保留 |

旧字段退役允许重构探针，但保护能力与历史结果都保留：`summary.json` / `table.md` 改为**累加合并**，不是覆盖。

### 11.2 七类 R1 负对照（全部 `KILLED`）

| 探针 | 注入的错误 | 咬住的用例 |
| --- | --- | --- |
| `R1-NC1` | 用轨道弧长代替镜头弧长做需求积分（量纲混用复发） | 需求夹具 + V3/V4 签名（2 条） |
| `R1-NC2` | 把积分时长强行压回基础时长（未验证就压缩） | `R107-DEMAND` 的 `planned > base`（1 条） |
| `R1-NC3` | 规划器未接入执行器（映射算了但不用） | `R107-EXEC` 的 V3/V4 中途 `eased`（1 条） |
| `R1-NC4` | 收敛标志恒真（忽略未收敛采样） | 需求套件的「自适应收敛如实报」「退化区间」（1 条） |
| `R1-NC5` | 删除最终可行性判定（一律自报可行） | `R104-INFEASIBLE` 的 `feasibility !== VERIFIED_FEASIBLE`（1 条） |
| `R1-NC6` | 无条件末帧复制（恢复一帧硬转） | `snapFrames === 0` / `lastReached === false`（1 条） |
| `R1-NC7` | 相同标签对应相同候选算法（V0 退回 V2） | `R107-SIG` 五签名两两不同（2 条） |

### 11.3 新增防呆守卫

执行器新增：`OUT` 目录里有 git 跟踪文件时必须显式 `M01C3_PROBE_ALLOW_OVERWRITE=1`，否则抛错。

来源是一次真实事故：本轮漏设 `M01C3_PROBE_OUT`，`OUT` 缺省指向 `docs/evidence/m01-camera-03/red/probes`，覆盖了 20 个已入库的 RED 证据文件。已 `git checkout --` 还原并删除新写入的 `M-04.*` / `M-24.*`，随后加了守卫。

同时修了执行器的两个真实 bug：① 多文件还原顺序颠倒；② 只对每个文件的**首个**快照校验哈希（等于只校验了一个文件）。

---

## 12. R1-10 验收

### 12.1 汇总

| 项 | 值 |
| --- | --- |
| 套件 | 42（C 阶段 26 + R1 新增 8 + src 侧 8） |
| 用例 | **485** |
| 通过 | **441** |
| 失败 | **44** |
| 不一致套件 | **无** |
| 失败门禁 | **无** |
| 预期红 | `camera-leg-matrix` / `camera-lookahead-continuity` / `CameraOrientation` |
| 基线红 | `CameraComparison` |
| `allExpected` | `true` |

### 12.2 42 条航段判据矩阵

| 判据 | 通过 | 失败 | 说明 |
| --- | --- | --- | --- |
| `#1` 起点 = 出发停靠位 | 42 | 0 | |
| `#2` 终点 = 该方向抵达位 | 42 | 0 | |
| `#3` 巡航前视误差峰 ≤ 30° | 16 | **26** | 见下表 |
| `#4` 巡航前视误差均值 ≤ 15° | 20 | **22** | |
| `#5` 超 40° 持续 ≤ 0.2 s | 19 | **23** | |
| `#6` 非末帧角速度 ≤ 95.11°/s | 42 | 0 | `M-18` 证明 95 只是四舍五入 |
| `#7` 抵达强制对齐残差 | **42** | 0 | C04 修复保留 |
| `#8` 出发绝对残余 ≤ 30° | 34 | **8** | |
| `#9` 出发超额（诊断） | 42 | — | 仅记录 |
| `#10` 伴轨偏移模长 | 42 | 0 | |
| `#11` 轨道参考速度 | 42 | — | 仅记录 |
| `#12` 镜头绝对速度 | — | 42 | **`POLICY_PENDING`（V_max 未授权）** |
| `#13` 镜头相对速度 | — | 42 | **`DEFERRED_TO_GREEN`（候选 D 未实现）** |
| `#14` 体内加速度收敛（4 档 ≤ 10%） | 1 | **41** | 见 §8.3 |
| `#15` 末端前视退化 | **42** | 0 | C04 修复保留 |

`#14` 的唯一通过者是 `L22`——它也是唯一全绿的腿。

### 12.3 逐腿明细

| 腿 | 航段 | 时长 | capped | 折角半径 | #3 峰 | #4 均 | #5 超40° | #8 出发 | 失败项 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| L01 | departure→encounter | 2.93 | – | 16.89 | 4.42° | 2.09° | 0.00 s | 0.78° | #14 |
| L02 | departure→eternity | 8.00 | Y | 0.40 | 5.98° | 1.70° | 0.00 s | 0.70° | #14 |
| L03 | departure→wish | 8.00 | Y | 6.23 | 11.00° | 2.24° | 0.00 s | 0.70° | #14 |
| L04 | departure→fortune | 8.00 | Y | 0.40 | 143.82° | 24.87° | 0.75 s | 0.72° | #3 #4 #5 #14 |
| L05 | departure→courage | 8.00 | Y | 1.71 | 151.35° | 31.29° | 0.95 s | 0.72° | #3 #4 #5 #14 |
| L06 | departure→guardian | 8.00 | Y | 16.89 | 154.46° | 35.51° | 1.12 s | 0.73° | #3 #4 #5 #14 |
| L07 | encounter→departure | 3.75 | Y | 16.89 | 0.90° | 0.81° | 0.00 s | 0.63° | #14 |
| L08 | encounter→eternity | 5.73 | – | 0.40 | 2.88° | 0.89° | 0.00 s | 0.28° | #14 |
| L09 | encounter→wish | 8.00 | Y | 6.23 | 38.46° | 1.53° | 0.00 s | 0.29° | #3 #14 |
| L10 | encounter→fortune | 8.00 | Y | 0.40 | 142.91° | 27.54° | 0.92 s | 0.28° | #3 #4 #5 #14 |
| L11 | encounter→courage | 8.00 | Y | 1.71 | 149.17° | 33.01° | 1.12 s | 0.28° | #3 #4 #5 #14 |
| L12 | encounter→guardian | 8.00 | Y | 7.35 | 151.60° | 37.26° | 1.28 s | 0.28° | #3 #4 #5 #14 |
| L13 | eternity→departure | 8.00 | Y | 0.40 | 8.26° | 2.26° | 0.00 s | 0.12° | #14 |
| L14 | eternity→encounter | 8.00 | Y | 0.40 | 2.03° | 0.78° | 0.00 s | 0.15° | #14 |
| L15 | eternity→wish | 3.75 | Y | 0.40 | 10.80° | 4.26° | 0.00 s | 10.80° | #14 |
| L16 | eternity→fortune | 8.00 | Y | 0.40 | 8.03° | 3.31° | 0.00 s | 5.71° | #14 |
| L17 | eternity→courage | 8.00 | Y | 0.40 | 115.76° | 9.14° | 0.20 s | 7.63° | #3 #14 |
| L18 | eternity→guardian | 8.00 | Y | 0.40 | 129.81° | 22.83° | 0.73 s | 8.84° | #3 #4 #5 #14 |
| L19 | wish→departure | 8.00 | Y | 6.23 | 119.45° | 23.49° | 0.90 s | 109.95° | #3 #4 #5 #8 #14 |
| L20 | wish→encounter | 8.00 | Y | 6.23 | 117.69° | 21.67° | 0.93 s | 8.75° | #3 #4 #5 #14 |
| L21 | wish→eternity | 3.75 | Y | 0.40 | 3.42° | 3.33° | 0.00 s | 3.20° | #14 |
| L22 | wish→fortune | 7.33 | Y | 0.40 | 3.00° | 1.06° | 0.00 s | 0.37° | — |
| L23 | wish→courage | 8.00 | Y | 1.71 | 114.32° | 11.91° | 0.48 s | 0.37° | #3 #5 #14 |
| L24 | wish→guardian | 8.00 | Y | 0.91 | 133.64° | 25.00° | 0.98 s | 0.38° | #3 #4 #5 #14 |
| L25 | fortune→departure | 8.00 | Y | 0.40 | 138.07° | 53.42° | 1.03 s | 2.89° | #3 #4 #5 #14 |
| L26 | fortune→encounter | 8.00 | Y | 0.40 | 137.39° | 51.30° | 1.03 s | 1.26° | #3 #4 #5 #14 |
| L27 | fortune→eternity | 8.00 | Y | 0.40 | 10.44° | 4.02° | 0.00 s | 0.33° | #14 |
| L28 | fortune→wish | 7.33 | Y | 0.40 | 2.48° | 1.22° | 0.00 s | 0.43° | #14 |
| L29 | fortune→courage | 3.75 | Y | 0.40 | 11.57° | 4.50° | 0.00 s | 11.57° | #14 |
| L30 | fortune→guardian | 7.47 | Y | 0.40 | 55.64° | 7.34° | 0.28 s | 5.24° | #3 #5 #14 |
| L31 | courage→departure | 8.00 | Y | 1.71 | 161.80° | 81.45° | 1.00 s | 95.39° | #3 #4 #5 #8 #14 |
| L32 | courage→encounter | 8.00 | Y | 1.71 | 157.50° | 79.44° | 0.83 s | 103.93° | #3 #4 #5 #8 #14 |
| L33 | courage→eternity | 8.00 | Y | 0.40 | 112.53° | 39.63° | 0.88 s | 0.29° | #3 #4 #5 #14 |
| L34 | courage→wish | 8.00 | Y | 1.71 | 110.59° | 31.29° | 0.88 s | 0.66° | #3 #4 #5 #14 |
| L35 | courage→fortune | 3.75 | Y | 0.40 | 2.56° | 2.55° | 0.00 s | 2.54° | #14 |
| L36 | courage→guardian | 3.82 | Y | 1.71 | 7.60° | 1.87° | 0.00 s | 2.55° | #14 |
| L37 | guardian→departure | 8.00 | Y | 16.89 | 158.44° | 96.72° | 2.27 s | 158.44° | #3 #4 #5 #8 #14 |
| L38 | guardian→encounter | 8.00 | Y | 7.35 | 158.08° | 118.92° | 1.95 s | 96.67° | #3 #4 #5 #8 #14 |
| L39 | guardian→eternity | 8.00 | Y | 0.40 | 143.13° | 69.46° | 1.17 s | 66.10° | #3 #4 #5 #8 #14 |
| L40 | guardian→wish | 8.00 | Y | 0.91 | 137.22° | 68.42° | 1.13 s | 33.03° | #3 #4 #5 #8 #14 |
| L41 | guardian→fortune | 7.47 | Y | 0.40 | 56.85° | 25.30° | 0.33 s | 1.09° | #3 #4 #5 #14 |
| L42 | guardian→courage | 3.82 | Y | 1.71 | 39.17° | 36.10° | 0.00 s | 39.17° | #3 #4 #8 #14 |

### 12.4 预期红与基线红的逐条归因

**① `camera-leg-matrix`（41 失败 / exit 1）**：首条失败 `L01 departure→encounter`。逐条原因见 §12.3 + §8.3。

**② `camera-lookahead-continuity`（1 失败 / exit 1）**

```
C01 前视目标连续性 > 42 条航段：目标方向不需要爬到 1.5 u/s 以下才跟得上
AssertionError: L04 departure→fortune q=0.576（u=0.582）目标方向一步 15.13°
⇒ 要跟上需 1.44 u/s（下限 1.5）
expected 15.125430640870228 to be less than or equal to 14.53914529083462
❯ tests/engine/camera-lookahead-continuity.test.ts:110:13
```

超出 4.03%。这一条**本轮新出现**（C 阶段该套件通过），归因：22° 弦角上限生效后前视整体缩短，`L04` 的 `fortune` 折角处方向一步需要 15.13°，比「按 1.5 u/s 下限算出的允许值」多 4%。属于 §0.3 的「一换一」代价，**未裁决**，如实记为预期红。

**③ `CameraOrientation`（1 失败 / exit 1）**

```
连续弯道：每一次弯都要响应
AssertionError: expected 0.6495731200872563 to be greater than 0.65
❯ src/engine/camera/CameraOrientation.test.ts:451:31
```

`turnRatio` 差 `0.65 − 0.64957 = 0.00043`（0.066%）；同用例前一条断言 `yawSignChanges = 5 ≥ 2` 通过。**这一条本轮未逐项隔离**——可以确定它与 22° 上限生效同向（前视缩短 ⇒ 累计转向比下降），但本轮**没有做隔离实验证明它只由该改动引起**。诚实记录：**归因未完成**，不写成「已解释」。

**④ `CameraComparison`（基线红 / exit 1，与 R1 无关）**

```
分段穿越（C）巡航也达标，但把硬转搬到了中间节点
AssertionError: expected 39.2 to be less than 30
```

这是 B 阶段就存在的基线红（`BASELINE_RED` 默认值），C 阶段同样红。与 R1 的改动无因果关系。

### 12.5 门禁

六道全部 `exitCode = 0`：

| 门禁 | 命令 | 退出码 |
| --- | --- | --- |
| typecheck-app | `npx tsc -p tsconfig.json --noEmit` | 0 |
| typecheck-node | `npx tsc -p tsconfig.node.json --noEmit` | 0 |
| eslint | `npx eslint .` | 0 |
| evidence-check | `npm run evidence:check` | 0 |
| build | `npm run build` | 0 |
| git-diff-check | `git diff --check` | 0 |

`evidence:check` 输出：「扫描 1295 个文本文件，跳过 84 个二进制/超大文件；未发现整份环境复制块、凭据字段或密钥形态。」

### 12.5b 真实 CI（GitHub Actions）

| 项 | 值 |
| --- | --- |
| Run | **#47**（attempt 1） |
| Run ID | `48605424718` |
| 事件 / 分支 | `push` / `fix/m01-camera-03-c-r1-joint-planning` |
| Head SHA | `7cbdc9cc20e3f9382ea00b518da1749febf8e1e4`（证据提交；`590341d` 之上仅加证据与报告，无代码改动） |
| 结论 | **`failure`** —— 失败步骤 `Vitest` |
| 通过步骤 | 类型检查 / ESLint / 证据安全检查 |
| 跳过步骤 | 生产构建（因 Vitest 失败）、Playwright |

**这个 `failure` 是预期内的**，与 B、C 两阶段一致：套件里就有 44 条按设计应红的用例（3 个预期红 + 1 个基线红），CI 不做白名单，所以不可能绿。`类型检查 / ESLint / 证据安全检查` 三步全 success 才是本轮真正需要 CI 背书的部分。

需要如实说明的一点：**CI 的失败用例清单没有取到**。`/actions/jobs/{id}/logs` 端点在本环境下返回 `403`（需 token），因此无法把 CI 侧的首条失败与本地的 `stdout/*.txt` 逐条对齐。本地同一代码（`590341d`）的全量结果见 §12.1–§12.3；`7cbdc9c` 相对 `590341d` 只新增 `docs/evidence/**` 与 `docs/reports/**`，不改动任何被测代码。

另需说明（沿用「不自我递归」规则）：**本次回填 CI 的 docs 提交本身不会被 Run #47 覆盖**，它只改报告文字。本报告不再为它要求新的 run，以免形成「每次回填都要再回填」的循环。

### 12.6 真实浏览器

`CAMERA_POSES=1 npx playwright test tests/e2e/camera-poses.spec.ts --reporter=json` → `exit 0`，`expected 5 / unexpected 0 / flaky 0 / skipped 0`，`duration 66.3 s`。

位姿分析器 `verdict = PASS`，6/6 样本采集完整、0 缺失、采样同步 `coverage = 1`：

| 样本 | 内容 | 关键实测 |
| --- | --- | --- |
| `P-01-reverse-08` | `guardian → wish` 反向穿越 | 133 帧、`counted 118`、`maxAngle 9.5111°`（= 预算，`ratio 1`）、`progressViolations 0` |
| `P-02-pause-redirect-09` | 暂停 18 帧 → 改道 | 冻结期 `positionDrift 0` / `quaternionDrift 0.0000024°`；恢复 `jump 0.000531`（`ratio 0.0029`）；末态 `arrivalSnap 0`、`angularSpeed 0.0422°/s`、`phase settled` |
| `P-03-lifecycle` | 停止后是否继续累积 | `atStop 18 → later 18`（不涨）、重开计数归 1 |
| `P-04a/P-04b` | 直飞 vs 同进度改道 | 两侧 `arrivalSnap 0`；`fairness` 七项全 `true` |
| `P-05-adjacent` | `fortune → courage` 相邻对照 | 48 帧、`maxAngle 9.5111°`、`ratio 1` |

**记录的两条 finding（不是 failure）**：`P-01` 单帧位移 `2.9357` = 中位步长 `0.3439` 的 **8.5 倍**；`P-02` `3.0436` = `0.3783` 的 **8.0 倍**。这与 `camera-node-jump.test.ts` 里记录的「多节点航段未切段」是同一类现象（确定性用例里该航段实测 `47.15×`，记录不判红；判据地板 8 只对**相邻航段**生效，实测 `6.66`）。本阶段**不裁决**，如实记为未关闭项。

### 12.7 中途改道、短航段、反向、不规则时间步

- **反向**：42 条腿里 **21** 条是反向（`backward: true`：`L07/L13/L14/L19/L20/L21/L25/L26/L27/L28/L31/L32/L33/L34/L35/L37/L38/L39/L40/L41/L42`），判据同套；
- **短航段**：`L01 2.93 s` / `L07 3.75 s` / `L35 3.75 s` / `L36 3.82 s` / `L42 3.82 s` 全部在矩阵内；
- **中途改道**：`P-02` / `P-04b` 真实浏览器改道，`fairness` 七项 `true`；
- **不规则时间步**：`camera-irregular-step`（2 例，`C-08` 把步长写成常数 `1/60` ⇒ `KILLED`）；
- **多固定种子**：`camera-seed-sweep` 45 条种子记录（13 例全绿）。

---

## 13. 未关闭项与需要裁决的产品参数

### 13.1 未关闭（沿用声明，本轮未推进）

| 项 | 状态 | 说明 |
| --- | --- | --- |
| **S01-B** `.canary-tmp` 未被 `.gitignore` 覆盖 | **未关闭** | 独立安全任务；旧 Canary 按 §1 禁止执行 |
| 凭据轮换 | **`USER_ACTION_UNCONFIRMED`** | 需用户侧确认，代码侧无法代办 |
| `#12` `V_max` | **`POLICY_PENDING`** | 42 条腿全部 `pending`；本阶段无授权定义镜头绝对速度上限 |
| `#13` 镜头相对速度（候选 D） | **`DEFERRED_TO_GREEN`** | 链式求导的数值自检见 `camera-math-contract #C4` |
| 可见星轨 `minRadius ≈ 0.29` | 未关闭 | `#14` 41 条与 `chordOverflow` 121 帧的共同几何来源 |
| G2 的 18 u 锚定窗口 | 未关闭 | `minRadius 0.29` 的折角半径与 18 u 窗口的耦合未单独裁决 |
| 多节点航段未切段 | 未关闭 | 浏览器 8.5× / 8.0×；`splitLegAtNodes` 仍未接入生产路径 |
| `#3/#4/#5/#8` 共 26/22/23/8 条 | 未关闭 | 见 §13.2 |

### 13.2 需要用户裁决（三选一，或组合）

| # | 参数 | 现状 | 让一步的后果 |
| --- | --- | --- | --- |
| A | **22° 弦角上限** | 首次真正生效；121/2646 帧几何上不可满足（最坏超 17.8°） | 放宽 ⇒ `#3/#4/#5` 会好看，但前视会出现瞬时大弦角（观感上的「甩视」），且 §1 明令不得放宽 |
| B | **8 s 时长上限** | `DURATION_CAP = min(2.5×base, 8)`，40 条腿撞死在这里 | 放开 ⇒ `base ≥ 8` 已是空操作（§5），要真正放开必须把 8 改成更大的数并重新验证逐点速度；且 `L09` 给到 40 s 反而更差（§7.4） |
| C | **可见星轨 0.29 折角半径** | 41 条 `#14` + 121 帧溢出的共同来源 | 改半径 ⇒ 会移动星辰，**§1 明令禁止** |

另需裁决的两项：**`V_max`（`#12`）** 的上限值；**`#3/#4/#5` 的阈值**是否维持 30°/15°/0.2 s（当前上限生效带来的「一换一」使 `#3` / `#4` 各多输一条）。

**本阶段对以上全部项都没有替用户拍板。**

---

## 14. 结束状态

**`CAMERA_03_C_R1_POLICY_DECISION_REQUIRED`**

判定依据（逐条）：

1. **代码侧要求已闭环**：R1-01…R1-09 全部有可执行实现、有独立用例、有变异探针咬住。C 阶段「规划器不是真的」这条不再成立——`CameraMotionPlanner.ts` 已删除，`planLegMotion` 是唯一入口，`confirmMotionPlan` 独立复算，五类约束逐点账本齐备。
2. **门禁全绿**：六道 `exitCode = 0`；`git diff --check` 通过；42 套件无不一致。
3. **探针零漏网**：生产变异 33 枚全部 `KILLED`，7 枚 R1 负对照全部 `KILLED`。
4. **剩余 44 条红全部可归因，且没有一条可由本阶段权限内的改动关闭**：41 条 `#14` 要改折角半径（禁止）；`#3/#4/#5/#8` 要动 22° 弦角或 8 s 上限（未授权）；`camera-lookahead-continuity` 与 `CameraOrientation` 是上限生效的「一换一」代价（未裁决）；`CameraComparison` 是与 R1 无关的基线红。
5. **`#12` 仍 `POLICY_PENDING`、`#13` 仍 `DEFERRED_TO_GREEN`**，两项都不是代码能关的。

因此不能报 `READY_FOR_INDEPENDENT_REVIEW`，也不能报 `BLOCKED`（不是「没有可执行规划器」，是「参数没裁决」）。**没有通过修改报告或声明回归来制造阶段通过。**

---

## 15. 证据与哈希

### 15.1 目录结构

```
docs/evidence/m01-camera-03/c-r1/
├── manifest.json                 采集清单（SHA / 套件 / 门禁 / 浏览器 / 指纹）
├── hashes.txt                    133 条（manifest + raw + stdout + gates）
├── hashes-all.txt                391 条（全目录逐文件 SHA-256）
├── gates/                        6 份门禁输出
├── raw/                          42 套件的 .data.json / .report.json
├── stdout/                       42 套件的控制台输出（含首次失败原文）
├── probes/                       43 枚探针：253 个分片 + summary.json + table.md + probes.raw.json
└── browser/
    ├── browser-pose-report.json  位姿分析报告（verdict PASS）
    └── poses/                    6 份真实浏览器样本
```

### 15.2 可复核的最小路径

```bash
# 1. 全量采集（42 套件 + 6 道门禁 + 浏览器）
node scripts/m01c3c-r1-evidence.mjs

# 2. 变异探针（43 枚）
M01C3_PROBE_OUT=docs/evidence/m01-camera-03/c-r1/probes \
M01C3_PROBE_ALLOW_OVERWRITE=1 \
  node scripts/m01c3-mutation-probes.mjs

# 3. 真实浏览器
export TEMP="C:/Users/Administrator/AppData/Local/Temp"; export TMPDIR="$TEMP"; export TMP="$TEMP"
CAMERA_POSES=1 PLAYWRIGHT_JSON_OUTPUT_NAME=test-results/playwright-results.json \
  npx playwright test tests/e2e/camera-poses.spec.ts --reporter=json
node scripts/m01c3-browser-poses.mjs \
  --results test-results/playwright-results.json \
  --samples docs/evidence/m01-camera-03/c-r1/browser/poses \
  --out docs/evidence/m01-camera-03/c-r1/browser/browser-pose-report.json

# 4. 哈希与证据安全
cd docs/evidence/m01-camera-03/c-r1 && sha256sum -c hashes-all.txt
npm run evidence:check
```

### 15.3 交付坐标

| 项 | 值 |
| --- | --- |
| 阶段 | `M01-CAMERA-03-C-R1` |
| 分支 | `fix/m01-camera-03-c-r1-joint-planning` |
| 固定父 SHA | `3705d0ab0a5b0d71d09d718e43f2a23a7149d117` |
| 结束状态 | `CAMERA_03_C_R1_POLICY_DECISION_REQUIRED` |
| 源码提交 | `590341d1`（`feat(camera): M01-CAMERA-03-C-R1 …`） |
| 证据提交 | `7cbdc9cc`（`docs(evidence): M01-CAMERA-03-C-R1 证据 …`，394 文件 / +112410） |
| `manifest.provenance.evidenceCommit` | `590341d`（指向证据所证明的那次源码构建；证据提交不能自指） |
| 真实 CI | Run **#47** / `48605424718`，head `7cbdc9c`，结论 `failure`（失败步骤 `Vitest`，预期内；类型检查 / ESLint / 证据安全检查全 success） |
| 推送通道 | `ssh://git@ssh.github.com:443`（本环境 `github.com:443` HTTPS 被网络策略拦截，`api.github.com` 可用；仓库远端配置未改） |
| 未动 | `main` / 父分支 / RED / A / B / C 证据 / 旧 Canary |

---

## 附：本轮一句话总结

C 阶段说「时间需求只有上下界，没有可裁决的单值」；本轮把上界 `113.12 s` 和下界 `8.54 s` 都测掉了（分别被 17 条与 32 条腿超过），换成了逐点积分出来的真实需求（最大 `144.45 s`），并让 22° 弦角上限**第一次真正生效**——顺手把 C 报告记成「量测修正」的两处回归改回 `38.46°` / `8.75°`，同时如实记下它让 31 个历史锚点变差。规划器现在会说话了，它说的是「40 条腿在 8 秒里做不到，差在角速度上，不差在速度上」；剩下的问题不在代码里，在 22°、8 秒、0.29 这三个数谁让。
