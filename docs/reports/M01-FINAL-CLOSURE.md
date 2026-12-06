# M01-FINAL-CLOSURE 执行报告

> 状态：**已完成代码与验收，等待复审。未合并、未关闭旧 PR、未进入 M02。**
> 本轮只做收尾（安全事故治理 + 契约收口 + 最终验收），不新增产品功能。

---

## 1. 基线与最终 SHA

| 项 | 值 |
| --- | --- |
| 目标基线 | `6f12d28480377cfd5c30d6c1589b450665bdd3ff`（R1.3 最终 HEAD，也是远端 `fix/m01-fallback-entry-retarget` 的头部） |
| 研发分支 | `fix/m01-final-closure`（从该 SHA 直出，未 rebase、未 force push） |
| 集成分支（PR 目标） | `feat/memoria-rebuild` @ `1515ff3cea5171ede2ed28e8dbb57765fd137a9c`（本轮核验未变） |
| 最终代码 SHA | `b7c9b3fcc28c9d00086639db7b2a10a70bc65167` |
| 相对基线的提交 | 5 个（见下） |

```text
b7c9b3f test(m01-fc): 补重开旅程与上下文丢失恢复两条验收，文档记录 S01/E01 口径
8d44cc1 feat(m01-fc): 降级时钟按八时刻记账，验收不再拿墙钟冒充预算误差
65315f5 fix(m01-fc): 极短航段只在真的停在停靠位时收尾，短距离改走可见收尾段
0b8003a chore(m01-fc): canary 证据与历史报告归一化
5513d2b fix(m01-fc): 报告不再携带整份进程环境，证据入库前加安全门禁
```

「最终代码 SHA」指**代码与证据都已定格**的那个提交。本报告自身的提交是 docs-only 跟进，
不改任何代码、测试或证据。

相对基线共改动 **33 个文件 / +5379 / −334**；其中 19 个新增、14 个修改、**0 个删除**。

---

## 2. S01：测试报告安全治理

### 2.1 S01-A 事故影响范围调查

| 调查项 | 结论 |
| --- | --- |
| 被 Push Protection 拦截的提交 | 本地 4 个：`5f11e15` / `89c29e4` / `79ac12d` / `ffe5bad`（R1.3 工程的重写前版本） |
| 这 4 个提交是否可达 | `git for-each-ref --contains` 对四者均为**空**：未被任何本地分支、远端分支或 tag 包含。远端分支列表核对一致（`fix/m01-fallback-entry-retarget` = `6f12d28`，不含它们） |
| 最初的敏感报告路径 | `docs/evidence/m01-r13/mutation-A2-e2e.json`、`docs/evidence/m01-r13/mutation-B-e2e.json` |
| 泄露内容形态 | 不是手写的密钥，而是 `config.webServer.env` 里 `...(process.env)` 展开产生的**整份进程环境**（301 个变量），经 Playwright JSON reporter 序列化进报告 |
| 最终可达提交是否仍含敏感信息 | **否**。两份报告已过安全序列化：`config` 从 26 个字段收到 5 个（`forbidOnly / fullyParallel / projects / workers / webServer`），`env` 整块剥离；失败断言文案与用例名完整保留 |
| 当前工作树全量扫描 | `npm run evidence:check` 扫 27 个文本文件、跳过 40 个二进制/超大文件（`docs/evidence`、`docs/reports`），**0 命中** |
| 仓库外临时产物 | `/tmp/r13-build-evidence.log`、`/tmp/m01-pr-resp.json`、`/tmp/m01-run.json` 逐个扫描，0 命中 |
| `test-results/` | 被 `.gitignore:12` 忽略，不在版本库内 |
| 本地不可达对象残留 | 上述 4 个提交对象仍在本地对象库中（仅 reflog 可达）。它们从未进入远端；如需物理清除，在确认无回退需求后执行 `git gc --prune=now --expire=now` |

> 本节只记录路径、变量名、风险类型与脱敏结果，**不含任何真实密钥值**。

### 2.2 S01-B 消除泄露根因

`playwright.config.ts` 的 `webServer.env` 现在只写必须覆盖的变量：

```ts
env: { VITE_JOURNEY_SEED: '20260421' }
```

删掉 `...(process.env as Record<string, string>)` 的两条理由都写进了配置注释：**冗余**
（Playwright 自己做 `{...DEFAULT_ENVIRONMENT_VARIABLES, ...process.env, ...webServer.env}`，
子进程本来就继承整份环境）与**危险**（`webServer.env` 会进报告）。

新增 `scripts/lib/report-safety.mjs`（+ 手写 `.d.mts`，避免为 import 开 `allowJs`）：

- 字段白名单：`CONFIG_ALLOW = [testDir, timeout, fullyParallel, forbidOnly, retries, workers, projects, webServer]`，`webServer` 只留 `url`；`SUITE / SPEC / TEST / RESULT / ERROR / STEP / STATS` 各有自己的白名单。
- 逐字符串脱敏：5 类密钥形态（`sk-` / `ark-` / `github-pat` / `aws-akid` / `jwt` / `bearer` / `basic-auth` / url 内嵌凭据）。
- 凭据键名判定 `isCredentialKey()`：按后缀 `apikey / key / token / secret / password / passwd / credential`，因为真实泄露是 `DASHSCOPE_API_KEY` 这种形态。
- 保留测试名、用例层级、退出结果、断言文案、失败原因与必要时间线。

两个入口脚本：

| 脚本 | 用途 |
| --- | --- |
| `scripts/m01fc-sanitize-report.mjs`（`npm run report:sanitize`） | 把任意 Playwright JSON 报告就地清洗；非 Playwright 报告直接跳过 |
| `scripts/m01fc-check-evidence.mjs`（`npm run evidence:check`） | 入库门禁：扫目录或单文件；输出**只含路径 / 行号 / 规则名**，不回显命中的值 |

CI 接入两处：quality job 里跑 `npm run evidence:check`；e2e job 在浏览器测试之后、artifact 上传之前，
先逐个清洗 JSON 报告再跑一次门禁。这样即使有人再次把整份环境写进配置，也进不了 artifact。

### 2.3 S01-C 安全红测试与 canary

`tests/security/report-safety.test.ts`：**14 例**（canary 3 + 清洗可验收 5 + 错误日志 4 + 脱敏 2）。
夹具用 12 个 `MACHINE_VAR_*` 冒充整份环境（必须超过阈值才判「批量」），并用 `?raw` 导入真实
`playwright.config.ts` 做文本断言（剔除注释后只禁 `...process.env`，保留 `Boolean(process.env.CI)` 这类无害用法）。

真实 Playwright 进程的红绿对照（`scripts/m01fc-canary.mjs`，产出
`docs/evidence/m01-final-closure/canary.json`）：运行时生成一份复刻旧写法的
`legacy.config.ts`，用虚构 canary 密钥 `MEMORIA_CANARY_TOKEN` 作探针。

| 侧 | 报告里出现的环境变量数 | canary 是否出现在报告里 | 文本扫描命中 |
| --- | --- | --- | --- |
| 旧形状（展开 `process.env`） | **301** | **是** | 17 处，规则 `ark-key / bearer / credential-env-pair / env-block:bulk / sk-key` |
| 当前 `playwright.config.ts` | 1（`VITE_JOURNEY_SEED`） | 否 | 0 |
| 当前配置 + 安全序列化 | 0（`env` 整块剥离，共剥离 291 个字段） | 否 | 0，残留 0 |

结构化扫描在旧形状侧还指出了 `$.config.webServer.env.<变量名>` 这类路径——这正是 S01-A 里
「泄露不是密钥值而是整份环境」的机制证据。

### 2.4 密钥轮换状态

**未执行，按任务书由用户完成。** 本轮只做「阻断传播 + 消除根因 + 加门禁」，不触碰任何真实凭据。
需要用户处理的对象是当时那台机器环境里的凭据（`canary.json` 里只留下了变量名，可据此核对）：
凡是在 2026-12-05 之前存在于该环境、且可能随报告落盘或上传 artifact 的，都应按泄露处理并轮换。
GitHub Push Protection 已在服务端拦截，未产生公开暴露的分支或提交。

---

## 3. F01：极短距离航段与改道边界

### 3.1 缺陷契约

`createOrbitLegFromU()` 在弧长 `< MIN_LEG_LENGTH`（0.35）时返回 `null`。旧 `travelTo()` 把
`null` **无条件**读成「已抵达」并立刻 `completeArrival()`，因此下面四件事一件都没被证明：

1. 摄像机真的停在目标停靠位；
2. 朝向正确（不是还朝着上一段的前进方向）；
3. 上一段运动任务已经停止；
4. 上一段排的「待抵达事件」已经取消。

关键陷阱：摄像机永远不在金轨上，而是带**伴轨偏移**——偏移在端点收拢、中段张开到
`midPullBack 2.2 / midRise 0.5 / midLateral 2.6`，实测能把机位甩出 7 个世界单位。
所以「轨道参数接近」绝不能代替「位姿抵达」。

### 3.2 先红

`src/engine/orbit/leg-resolution.test.ts`（10 例）第一次运行 **5 红**
（原始输出 `docs/evidence/m01-final-closure/f01-red-before-fix.txt`）：

```text
× 轨道参数接近但未抵达 → 必须飞一段收尾，不能直接 arrive   expected 'arrive' to be 'travel'
× 入场模式下距离极短但没到 → 走 settle-entry
× 位置到了但朝向歪着 → 不能算抵达
× 收尾段长度等于真实剩余弧长，时长足够看清但不过分拖沓
× 收尾段从当前位姿出发、在停靠位结束，且逐帧位移不超过瞬时上界
```

夹具**全部走生产路径**：用 `CameraMotion` + `travelOrbit` 把镜头推进到缺陷窗口再 `pause()`。
第一版夹具是手搓位姿的，结果落在金轨上、恰好绕开了伴轨偏移——这本身就是「手搓夹具会让缺陷消失」
的反面教材。

### 3.3 修复

`src/engine/orbit/leg-resolution.ts` 把决策抽成纯函数，输出四档：

| 决策 | 条件 |
| --- | --- |
| `travel: 'rail'` | 能造出主轨航段 |
| `travel: 'entry'` | 没有主轨参考（全景机位出发 / 首次入场） |
| `travel: 'settle-entry'` | 航段退化为 `null` 但位姿**未**停在停靠位 → 从当前真实位置直线收尾 |
| `arrive: 'at-stance'` | 位置 `≤ 1e-3` 世界单位 **且** 朝向 `≤ 0.02 rad` |

`OrbitPlan.ts` 新增 `createSettleEntryLeg()`：`arcLength` = 真实剩余距离，时长按 `cruiseSpeed`
折算并夹在 `[0.25s, 1.2s]`——短距离不会被拉成夸张长镜头，也不会一闪而过。

`StarfieldStage.travelTo()`：先 `motion.stop()` + 清 `arrivedNode` + `arrivalWindow.reset()`
（**改道即作废旧任务的抵达资格**），再解析决策；并加重复选择守卫（目标就是已抵达的节点、
阶段 `settled`、未在飞且 `isAtStance()` 成立时只更新焦点）。**未使用 `snapTo()` 掩盖连续性。**

### 3.4 变异探针

| 探针 | 改坏什么 | 结果 |
| --- | --- | --- |
| F01-1 | `leg === null` 即 `arrive`（回到旧逻辑） | 单测 **5 红**（`f01-mutation-1-unit.txt`） |
| F01-2 | `isAtStance()` 恒 `true` | 单测 **6 红**（`f01-mutation-2-unit.txt`） |
| F01-3 | 去掉 `travelTo()` 的重复选择守卫 | E2E 报出 `["igniting"×7, "settled"×8]`——同一颗星被揭晓两遍（`f01-mutation-3-e2e.txt`） |

### 3.5 可达性如实记录

交互层目前被状态机短路（`journey-machine` 的 `focus` 分支在 `focusId === nodeId && phase === 'arrived'`
时直接返回原状态），因此**「极短航段误判」这条分支现在只在引擎 API 层可达**，普通点击点不出来。
零长度实例（同一颗星被揭晓两遍）由真实浏览器用例守住，重新选择入口一旦打开就会被这条用例拦住。

---

## 4. E01：降级时钟的验收证据

### 4.1 旧口径错在哪

R1.3 拿「恢复后墙钟耗时 − 1200ms」当预算误差。那个差里混着四件不同的事：定时器调度延迟、
React 提交与 DOM 更新延迟、预算真正被消耗的量、暂停期间流逝的墙钟。四项混成一个数，
既不能证明预算守恒，也不能定位问题。

### 4.2 八时刻 + 五项统计

`src/features/journey/state/fallback-timeline.ts`，全部用 `performance.now()` 单调时钟
（系统墙钟被 NTP 校正或用户改时间都不影响计算）：

```text
八个时刻：DOM 就绪 / 时钟启动 / 暂停点击 / 时钟冻结 / 恢复点击 / 时钟恢复 / 实际到期 / 揭晓渲染
五项统计：暂停前消耗、恢复后消耗、暂停期间、定时器调度延迟、渲染延迟
```

三条实现约束（都有红测试兜底）：

1. **消耗裁到剩余刻度**：`budgetedWall()`，否则调度延迟被重复计成预算消耗；
2. **按「时钟运行区段」汇总**：不能按 kind 各取第一次——StrictMode 的
   `clock-start → clock-freeze → clock-start` 会被读成「暂停前只消耗 1ms」；
3. **拆分点按用户意图**（暂停点击 / 恢复点击）：慢加载时时钟首次启动打的是 `clock-start`，
   用它当分界会让「恢复后消耗」变 `null`，而那正是最该观测的路径。

### 4.3 真实浏览器读数

`docs/evidence/m01-final-closure/fallback-clock.json`（生产包 + `vite preview`，
本机 Chrome 1440×900，预算 1200ms）：

| 场景 | 暂停前消耗 | 恢复后消耗 | 暂停期间墙钟 | 定时器延迟 | 渲染延迟 |
| --- | --- | --- | --- | --- | --- |
| 慢加载（就绪延迟 1400ms） | `null`（时钟未启动） | **1200.0** | 2963.9 | 3.1 | 8.7 |
| 正常第二跳 | 386.9 | 813.1 | 1538.6 | 8.3 | 2.7 |

- 慢加载：按钮先出现（`+479ms`）→ 用户按住 → 就绪信号才到（`+1879ms`）→ 恢复后走满整段预算。
  就绪前时钟**从未启动**，`consumedBeforePauseMs` 为 `null` 就是「一分预算都没动」的表述。
- 第二跳：`386.9 + 813.1 = 1200.0`，守恒。恢复点击到揭晓渲染的墙钟是 `825ms`，
  旧口径会报「11.9ms 误差」；新口径把它拆成 `8.3 定时器 + 2.7 渲染 + 0.9 点击到提交`。

### 4.4 确定性慢加载 E2E

`tests/e2e/journey-controls.spec.ts` 的 `E01 慢加载` 用例：禁用 WebGL、
`window.__MEMORIA_UI_DELAY_MS__ = 1400`（延迟的是**就绪信号**而不是 DOM——按钮确实挂载、
用户其实按得动，比「拖慢首帧」更严）、按钮出现即按住。断言链：

1. 就绪信号相对点击 `> 1200ms`；
2. 顺序必须是「按钮出现 → 按住 → 就绪信号」（`buttonAt < pauseAt < uiReady`）；
3. 就绪前 `clock-start` / `due` / `reveal-render` 全为 `null`，进度仍是 `— / 07`；
4. 就绪后再按住 1.5s，依然不揭晓；
5. 恢复后 `consumedAfterResumeMs ∈ [1190, 1200]`、`pausedWallMs ≥ 1400`；
6. 第二跳：关掉慢加载，暂停前消耗为一正数，`两段消耗之和 ∈ [1150, 1200]`、
   `恢复后消耗 ≤ 1200 − 暂停前消耗`、`pausedWallMs ≥ 1200`、第二颗正常揭晓。

原有的 A2 变异判据（点亮中暂停不提前揭晓、恢复后恰好揭晓一次）**原样保留**，未放宽任何断言。

### 4.5 变异探针

| 探针 | 改坏什么 | 结果 |
| --- | --- | --- |
| E01-P1 | 冻结条件去掉 `!uiReady` | E2E 红：就绪前时钟已启动并吃掉 `1074.6ms` 预算 |
| E01-P2 | `budgetedWall()` 不再裁剪 | 单测 3 红（`1287≠1200`、`950≠600`、`1220≠1200`） |
| E01-P3 | 拆分点改回只看 `clock-resume` | 单测 1 红（慢加载的「恢复后消耗」被算成「暂停前消耗」） |
| E01-P4 | `clock-freeze` 不再闭合区段 | 单测 3 红（暂停前消耗消失、互斥破裂、StrictMode 噪声并入真实段） |

原始记录：`docs/evidence/m01-final-closure/e01-mutation-probes.json`。

---

## 5. 最终产品验收

浏览器侧全部为 **Playwright + Chromium**，桌面 1440×900 与 320 / 390 移动视口**模拟**。

| # | 验收项 | 覆盖用例 | 结果 |
| --- | --- | --- | --- |
| 1 | 首页完整视口无意外滚动 | `home-viewport.spec.ts`（4 视口）+ `journey.spec` 桌面纵向滚动 + `responsive.spec` 3×9 无横向溢出 | pass |
| 2 | 开始探索 | `journey.spec` 开启仪式；E01 慢加载从点击开始 | pass |
| 3 | 连续星轨入场 | `journey.spec` 入场抵达；P1-B 两例逐帧位移上界；`entry-retarget.webm` | pass |
| 4 | 首次入场改道 | P1-B「入场 32% 暂停后改选第二颗」「入场途中直接点星点改道」 | pass |
| 5 | 主轨自由改道 | `journey.spec` 星图改道；F05 键盘走完；F01 直接跳最后一颗 | pass |
| 6 | 飞行暂停与恢复 | F03「飞行中暂停」「连点暂停/继续不丢进度」 | pass |
| 7 | 点亮暂停与恢复 | P1「点亮中暂停」+ 降级「抵达窗口同样可被冻结」 | pass |
| 8 | 随机路线 | `route.test.ts`（15 例：同 seed 稳定、跨 seed 变化、七颗齐全）+ `journey-machine.test.ts` | pass |
| 9 | 祝福去重 | `blessing-picker.test.ts`（11 例）+ `journey.spec` 真实文案 | pass |
| 10 | 七星完成 | `journey.spec`「七颗全部点亮后出现完成界面」 | pass |
| 11 | 跳过旅程 | F03「跳过旅程：明确显示跳过，不制造七颗全亮」 | pass |
| 12 | 刷新恢复 | `journey.spec` 直达 /journey 自动续、刷新后进度与揭晓保留；`routes.spec` 深层路由刷新 | pass |
| 13 | 重开旅程 | **本轮新增** E2E「跳过后重新开始：进度回到 01 / 07，旧访问记录不残留」 | pass |
| 14 | WebGL 降级 | `journey.spec` 降级提示且旅程可推进；P1-A 降级首跳；E01 慢加载（全程禁用 WebGL） | pass |
| 15 | 上下文丢失恢复 | **本轮新增** E2E「上下文丢失后给出提示、不丢进度、重新点亮星域后继续」 | pass |
| 16 | 减少动效 | `journey.spec`「系统开启减少动效时仍能完成旅程」+ `QualityGovernor.test.ts`（12 例） | pass |
| 17 | 进入银河入口 | `journey.spec` 七星完成例点「进入银河入口」→ `/entry`；F03 跳过面板同样可达 | pass |

**本轮补的两条**（此前无端到端证据）：

- **重开旅程**：`restart` 只有 reducer 单测，UI 上把它接错成 `advance` / `skip` 不会被任何用例发现。
- **上下文丢失**：直接派发 `webglcontextlost`，走真实的 `preventDefault` → `context-lost` →
  「重新点亮星域」重建 → 继续旅程这条链。中间任何一环断掉，用户看到的是静止画布 + 不再前进的旅程。

**未执行**：真机（见 §8）。

---

## 6. 完整门禁（最终代码树 `b7c9b3f`）

| 命令 | 结果 |
| --- | --- |
| `npm run typecheck` | pass（`tsconfig.json` + `tsconfig.node.json`） |
| `npm run lint` | pass（0 warning） |
| `npm test` | **30 文件 / 432 passed / 0 failed**（基线为 397 例，本轮 +35） |
| `npx playwright test` | **90 passed**（基线 86 例，本轮 +4） |
| `npm run build` | pass（`index` 361.76 kB / `JourneyStage` 586.68 kB，gzip 116.02 / 148.15） |
| `git diff --check` | clean |
| `npm run evidence:check` | 27 个文本文件 / 跳过 40 个，**0 命中**（本报告入库后为 28 个，同样 0 命中） |

覆盖强度**只增不减**：无任何断言被放宽或删除；E01 反而把原来「差 20ms 算通过」的模糊判据换成
`∈ [1190, 1200]` 的预算守恒断言。首次失败与变异探针结果全部留在
`docs/evidence/m01-final-closure/`，未做清理。

---

## 7. GitHub Actions 原始记录

工作流 `CI`，运行编号 **47657161916**，头部 SHA `b7c9b3fcc28c9d00086639db7b2a10a70bc65167`，
创建于 `2026-12-06T13:48:55Z`。
链接：https://github.com/xiaoyu00615/starlit-koi-birthday/actions/runs/47657161916

| Job | 区间 | 耗时 | 结论 |
| --- | --- | --- | --- |
| 类型 / 规范 / 单测 / 构建 | `13:48:59Z → 13:49:43Z` | 44s | **success** |
| Playwright | `13:49:45Z → 13:55:20Z` | 5m35s | **success** |

整轮 **success**（两个 job 全绿）。quality job 内已包含本轮新增的「证据安全检查」
（`npm run evidence:check`），Playwright job 内含「清洗可上传证据」与「artifact 入库前门禁」两步，
因此这两道新门禁是**在 CI 上真的跑过并通过**的，不只是本地通过。

分支上触发过的全部运行（`push` 与 `pull_request` 各一次，PR 提交时旧运行会被并发策略取消）：

| 运行 | 头部 SHA | 事件 | 结论 |
| --- | --- | --- | --- |
| [47657161916](https://github.com/xiaoyu00615/starlit-koi-birthday/actions/runs/47657161916) | `b7c9b3f`（代码定格） | push | **success** |
| [47657424454](https://github.com/xiaoyu00615/starlit-koi-birthday/actions/runs/47657424454) | `b7c9b3f` | pull_request | cancelled（被同一 PR 的新推送取代，非失败） |
| [47657896536](https://github.com/xiaoyu00615/starlit-koi-birthday/actions/runs/47657896536) | `fae67ac` | push | **success** |
| [47657901425](https://github.com/xiaoyu00615/starlit-koi-birthday/actions/runs/47657901425) | `fae67ac` | pull_request | **success** |
| [47658890856](https://github.com/xiaoyu00615/starlit-koi-birthday/actions/runs/47658890856) | `019d988` | push | **success** |
| [47658896335](https://github.com/xiaoyu00615/starlit-koi-birthday/actions/runs/47658896335) | `019d988` | pull_request | **success** |

`fae67ac` 之后的所有提交都是本报告的 docs-only 修订，门禁结果与 `b7c9b3f` 一致：
**代码与证据在 `b7c9b3f` 就已经定格**，报告只追加记录，不再改代码。`b7c9b3f` 之前的
`47657161916` 是唯一一次带完整「S01 门禁 + Playwright + 证据清洗」的代码级全绿运行。

---

## 8. 正式集成准备

| 项 | 结果 |
| --- | --- |
| `feat/memoria-rebuild` 是否仍为 `1515ff3` | **是**（API 复核，未被动过） |
| 本地 `feat/memoria-rebuild` | `13acf9d`，落后远端 5 个提交。**本轮未 checkout、未合并、未改动** |
| 本分支相对集成基线的差异 | 29 个提交 / **184 文件 / +69834 / −320**（含 M01 全量、四轮修复与全部证据） |
| 集成 PR | **#3** https://github.com/xiaoyu00615/starlit-koi-birthday/pull/3 |
| PR 目标分支 | 仅 `feat/memoria-rebuild`（不指向 `main`） |
| 与旧 PR #2 的关系 | #3 是 #2 的替代（#2 基于过期基线且缺 FINAL-CLOSURE）。**本轮未关闭 #2、未合并任何 PR** |

差异最大的文件是三轮证据快照（`m01-r11/evidence.json` 23504 行、`m01-r12` 10923 行、
`m01-r13` 9469 行）与 `tests/e2e/journey-controls.spec.ts`（+1579）。评审建议把证据文件当二进制看待，
重点看 `src/`、`scripts/`、`tests/`、`docs/reports/` 与三份架构文档。

---

## 9. 未完成事项与阻断原因

| 项 | 状态 | 原因 |
| --- | --- | --- |
| 真实密钥撤销与轮换 | **未做** | 任务书明确由用户执行；本轮只阻断传播、消除根因、加门禁 |
| 真机验收（iOS Safari / Android Chrome） | **未做** | 环境内无真机，也无 BrowserStack 一类设备云；现有结论全部来自 Chromium 桌面与视口模拟 |
| 环境音乐的实际播放验收 | **未做** | 仓库内没有自有版权或明确授权的音频素材，只有「无素材时不出现控件、不报错」的负向验收 |
| 低端设备帧率下限 | **无数据** | 单机 Chrome 采样，不能代表低端真机；`PERFORMANCE.md` 已写明 |
| 本地 4 个不可达提交的物理清除 | **未做** | 需用户确认无回退需求后再 `git gc --prune=now`；已确认从未进入远端 |
| PR #2 的去留 | **未动** | 按本轮要求不关闭旧 PR、不执行合并 |
| M02 | **未开始** | 按任务书要求，本轮结束后停止等复审 |

---

## 10. 证据索引

| 文件 | 内容 |
| --- | --- |
| `docs/evidence/m01-final-closure/canary.json` | 旧/新配置的真实 Playwright 红绿对照，含结构化命中路径 |
| `docs/evidence/m01-final-closure/canary-report.sanitized.json` | 清洗后的报告样例（canary 已消失、291 字段剥离） |
| `docs/evidence/m01-final-closure/f01-red-before-fix.txt` | F01 测试第一次运行：5 红 |
| `docs/evidence/m01-final-closure/f01-mutation-1-unit.txt` | 探针 F01-1（`null` 即抵达）：5 红 |
| `docs/evidence/m01-final-closure/f01-mutation-2-unit.txt` | 探针 F01-2（`isAtStance` 恒真）：6 红 |
| `docs/evidence/m01-final-closure/f01-mutation-3-e2e.txt` | 探针 F01-3（去掉重复守卫）：`igniting` 重播 |
| `docs/evidence/m01-final-closure/e01-mutation-probes.json` | E01 四个探针的改动、期望与真实失败信息 |
| `docs/evidence/m01-final-closure/fallback-clock.json` | 八时刻 + 五项统计的真实浏览器读数（两场景） |
| `docs/evidence/m01-r13/` | R1.3 的截图、两段 webm、逐帧位姿与指标 |
