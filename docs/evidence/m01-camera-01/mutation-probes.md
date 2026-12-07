# 四项变异探针（首次失败原文）

做法：在**最终代码树**上就地改一行源码 → 跑最该咬住它的测试 → 记下退出状态与
第一条失败原文 → `git checkout --` 还原。每一条都必须是「改对了才绿」，
不是「改坏了也绿」。

原始日志在 `artifacts/mutations/*.log`（`artifacts/` 不入库，这里是摘要）。

---

## 探针① 退回旧实现：起终点四元数整段插值

改动 `src/engine/camera/CameraMotion.ts`：

```diff
-    this.orientation.solve({ position, lookTarget, startQuaternion, endQuaternion, … }, this.quaternion);
+    this.quaternion.slerpQuaternions(this.startQuaternion, this.endQuaternion, smoothstep(0.05, 0.95, raw));
```

结果：**8 条红 / 25 条绿**（`CameraContinuity` + `CameraOrientation`），
第一条失败原文：

```
FAIL  src/engine/camera/CameraContinuity.test.ts > 动态前视不是「起止姿态插值」
      > 航段中段的视线与旧算法相差 10° 以上（旧算法根本不知道路怎么拐）
AssertionError: expected 0 to be greater than 10
 ❯ src/engine/camera/CameraContinuity.test.ts:229:53
```

其余七条（都在 `CameraOrientation.test.ts`）：

```
直线航线：视线始终跟着路走                 expected 6.7329 to be less than 4
S 形：视线必须跟着左右两次转向走           expected 51.1275 to be less than 25
左转弯 / 右转弯：转弯过程中视线不滞后于路  左转弯: expected 31.4291 to be less than 12
连续弯道：每一次弯都要响应                 expected 0 to be greater than or equal to 2
上下三维曲线：俯仰跟着路走，不是平视一路   expected 34.8270 to be less than 30
反向行程：视线跟的是新的前进方向           expected 128.5429 to be less than 25
近天顶 / 近天底：滚转不突变                近天底: expected 11.4767 to be less than 6
```

**补充：真实航线验收一开始没咬住。** 第一次跑这探针时
`CameraRouteAcceptance.test.ts` 5 条全绿——因为它的判据是「时长 / 帧率一致 /
转向符号与量级」，而单次 slerp 同样转过了整段路径的转角，符号对、量级也对，
只是中段严重偏离。于是补了一条产品级判据（正向航段巡航前视峰 < 25°），
再跑同一探针：

```
FAIL  CameraRouteAcceptance > 30 / 60 / 120fps 飞出来的是同一段飞行
AssertionError: expected 55.32435671267906 to be less than 25
```

这条补充是这一轮里唯一因为「探针没咬住」而改的测试，改的是**判据**不是阈值：
原来缺的是「中段跟得准不准」这件事，不是把 25 挪到 60。

---

## 探针② 反向也按 u 增大方向取前视点（漏掉「回头」这个符号）

改动 `src/engine/camera/CameraLookAhead.ts`：

```diff
-  const sign = backward ? -1 : 1;
+  const sign = 1;
```

结果：**3 条红 / 36 条绿**，全部在 `CameraLookAhead.test.ts`：

```
FAIL 反向航段的前视参数变小（朝 u 减小方向），方向与 -切向 重合
AssertionError: expected 0.6354166666666666 to be less than 0.5

FAIL 反向航段在弯道上同样朝着 -切向：弦与切向的夹角只是提前量，不是反向
AssertionError: expected 175.88891306020918 to be less than 10

FAIL 负对照：漏掉反向符号会整整差 180°（镜头倒着看）
AssertionError: expected 1 to be less than -0.99
```

真实航线验收同样补了咬合点（反向航段巡航航向峰 < 140°，
把「折角处 114° 的欠账」与「倒着看 180°」分开）：

```
FAIL 反向航段在三种帧率下也是同一段飞行
AssertionError: expected 179.98893407589708 to be less than 140
```

---

## 探针③ 禁用旋转稳定：不再搬运上方向，每帧直接查世界向上

改动 `src/engine/camera/CameraOrientation.ts`：

```diff
     minimalArcRotation(this.transportForward, DESIRED, PATH_QUATERNION);
-    this.transportUp.applyQuaternion(PATH_QUATERNION);
+    this.transportUp.set(0, 1, 0);
     orthonormalizeUp(DESIRED, this.transportUp, this.transportUp);
```

结果：**1 条红 / 32 条绿**：

```
FAIL  src/engine/camera/CameraOrientation.test.ts > 摄像机方向跟随 > 近天顶 / 近天底：滚转不突变
AssertionError: 近天底: expected 10.035662597608034 to be less than 6
```

说明：这一探针只被一条用例咬住，判别力不如 ①②，如实记下来。
余量 10.04° vs 阈值 6° 不算宽（不是「一改就爆」的量级）；
更彻底的对照在 `CameraRotation.test.ts` 的跨极点扫掠用例里——那里直接对比
两种策略，搬运上方向单帧 < 1°、查世界向上 > 20°，但它测的是**策略**不是求解器，
所以不能替代这一条。

---

## 探针④ 安全门禁：扫描没覆盖到东西时必须拒绝，不许假绿

这三条都不是改源码，是给门禁本身喂负对照（`artifacts/mutations/scan/`）。

**(a) 根路径不存在**

```
$ node scripts/m01fc-check-evidence.mjs artifacts/mutations/scan/does-not-exist
扫描 0 个文本文件，跳过 0 个二进制/超大文件
证据安全检查失败：以下根路径不存在或不可读，无法审阅。
  artifacts/mutations/scan/does-not-exist  (missing-or-unreadable)
扫描没有覆盖到这些路径，因此不能宣称任何产物安全。
exit=1
```

**(b) 伪造密钥**

```
$ node scripts/m01fc-check-evidence.mjs artifacts/mutations/scan
扫描 1 个文本文件，跳过 0 个二进制/超大文件
证据安全检查失败：1 处命中（只列位置，不显示原文）
  artifacts/mutations/scan/secret.txt:1  github-pat
exit=1
```

**(c) 超大文本（9 MB > 8 MB 上限）**

```
$ node scripts/m01fc-check-evidence.mjs artifacts/mutations/scan
扫描 0 个文本文件，跳过 1 个二进制/超大文件
证据安全检查失败：实际审阅了 0 个文本文件（跳过 1 个二进制/超大文件）。
「什么都没看」不等于「什么都没问题」——拒绝用空集作为通过依据。
exit=1
```

**(d) 扫描失败时上传必须被阻断**

```
$ node scripts/m01fc-artifact-gate.mjs --browser failure --sanitize success --scan failure --manifest …
上传门禁：browser=failure sanitize=success scan=failure staged=0
结论：禁止上传 —— 产物安全扫描结果为 failure：扫描未通过或被跳过，禁止上传
```

完整的七条决策矩阵（含「四项齐备 → 允许上传」的正对照）在最终代码树上重跑：

```
PASS  allow-all-ready          期望=允许上传 实际=true   四项条件齐备，上传 2 个已审文件
PASS  deny-scan-failed         期望=禁止上传 实际=false
PASS  deny-sanitize-failed     期望=禁止上传 实际=false
PASS  deny-no-staged           期望=禁止上传 实际=false
PASS  deny-tests-passed        期望=禁止上传 实际=false
PASS  deny-scan-skipped        期望=禁止上传 实际=false
PASS  deny-cancelled           期望=禁止上传 实际=false
证据：docs/evidence/m01-camera-01/artifact-gate-matrix.json（7 条）
```

---

## 汇总

| 探针 | 期望 | 实际 | 判别力 |
|---|---|---|---|
| ① 退回 slerp | 跟随测试红 | 8 红 | 强：6 个几何 + 连续性 + 产品级 |
| ② 漏反向符号 | 反向测试红 | 3 红 + 产品级 1 红 | 强：含 180° 负对照 |
| ③ 查世界向上 | 滚转测试红 | 1 红 | 中：只有一条用例，余量 1.7 倍 |
| ④ 门禁假绿 | 全部 exit=1 | 3 条 exit=1 + 7 条决策矩阵 PASS | 强：路径缺失/密钥/超大/决策四路 |
