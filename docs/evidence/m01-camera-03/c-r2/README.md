# M01-CAMERA-03-C-R2 证据目录

父提交 `eb90023fc63ddc7fa62333a963bd03d7acaa588f`，分支 `fix/m01-camera-03-c-r2-visual-motion`。
报告：`docs/reports/M01-CAMERA-03-C-R2.md`。

**本目录只增不改**：历史目录（`../a` `../b` `../c` `../c-r1` `../red`）本轮未删除、未重采。

## 1 原型（可观看、可切换）

| 文件 | 说明 |
| --- | --- |
| `camera-path-lab.html` | 自包含实验台，598,787 B，JSON 已内联，`file://` 双击即开，不依赖网络与服务 |
| `paths.json` | 同一份数据的机器可读版，1,273,796 B：8 段 × 3 候选 × 241 采样点（全精度） |
| `lab-template.html` | 模板（生成器把 `__PAYLOAD__` 换成数据） |
| `01-lab-default.png` | 真实浏览器截图：G4 · departure→encounter |
| `02-lab-g5-l20.png` | G5 · wish→encounter（反向） |
| `03-lab-g2-l20.png` | G2 · 同一段对照 |

复算：

```bash
npx vitest run tests/node/camera-c-r2-prototype.test.ts   # 重新生成 html + json
```

生成器走的是产品自己的链路（`createOrbitPlan` → `createOrbitLeg` → `createPathCandidate`），
固定种子 `20260421`、固定 `sourceSha` 与 `generatedAt`（均为常量，可用
`M01C3_PROTOTYPE_SHA` / `M01C3_PROTOTYPE_AT` 覆盖），重跑结果**逐字节一致**（已实测两次 md5 相同）。

浏览器验证用的是 Playwright chromium 打开 `file://`，`pageerror` 与 `console.error` 均为空。

## 2 门禁对照（§5.4 / §7.2）

### 2.1 其余门禁（本轮实跑）

| 门禁 | 结果 |
| --- | --- |
| `npm run build`（typecheck + vite build） | 通过，163 模块 |
| `npm run lint` | 通过，0 告警 |
| `npm run test:e2e`（Playwright chromium） | 101 passed / 27 skipped / 0 failed |
| `npm run test`（vitest） | 4 文件 / 44 条红 / 935 通过（979），见下 |

### 2.2 全量与父提交逐条对照

| 文件 | 说明 |
| --- | --- |
| `gates/full-vitest-current.log` | 本轮全量 `npx vitest run` 原始输出：4 文件 / 44 条红 / 935 通过（979） |
| `gates/parent-4suites.log` | 父提交 `eb90023`（`git worktree`）跑同四套件的原始输出 |
| `gates/full-vitest-compare.json` | 逐条对照：41/41、1/1、1/1、1/1，**消息逐字节相同**（`identical=44`、`differing=0`），含两份日志 SHA-256 |

### 2.3 真实浏览器位姿

| 文件 | 说明 |
| --- | --- |
| `browser/playwright-results.json` | `CAMERA_POSES=1 npx playwright test tests/e2e/camera-poses.spec.ts` 的 JSON 报告 |
| `browser/poses/*.json` | 展开后的逐帧原始位姿（6 张样本：P-01…P-05） |
| `browser/browser-pose-report.json` | 判据结论：`verdict = PASS`、`samplingSync` 全覆盖、`failures = []`、`findings = []` |

复算：

```bash
npx vitest run
git worktree add /tmp/wt-parent eb90023 && ln -s "$PWD/node_modules" /tmp/wt-parent/node_modules
cd /tmp/wt-parent && npx vitest run tests/engine/camera-leg-matrix.test.ts \
  src/engine/camera/CameraComparison.test.ts src/engine/camera/CameraOrientation.test.ts \
  tests/engine/camera-lookahead-continuity.test.ts

CAMERA_POSES=1 PLAYWRIGHT_JSON_OUTPUT_NAME=docs/evidence/m01-camera-03/c-r2/browser/playwright-results.json \
  npx playwright test tests/e2e/camera-poses.spec.ts --reporter=json
node scripts/m01c3-browser-poses.mjs \
  --results docs/evidence/m01-camera-03/c-r2/browser/playwright-results.json \
  --samples docs/evidence/m01-camera-03/c-r2/browser/poses \
  --out docs/evidence/m01-camera-03/c-r2/browser/browser-pose-report.json
```

## 3 变异探针（§7.3）

47 枚 = C-R1 的 43 枚（本轮**全部重跑**，结果累加合并，不覆盖历史目录）+ 本轮新增 `F39`–`F42`。

台账：`KILLED 36 / SURVIVED 1 / NO_OP 2 / NOT_APPLICABLE 3 / EQUIVALENT_MUTANT 1 /
POLICY_PENDING 1 / DEFERRED_TO_GREEN 1 / CONFIG_EXPERIMENT 2`，
**生产变异 37 枚：咬住 36 / 未咬住 1**（`C-06`，原因见 `C-06.json` 与报告 §7.3）。

重跑抓到四个真实问题：`C-02` / `C-03` / `R1-NC2` / `R1-NC5` 首次全部 `PATCH_MISS`
（E01/E02/E04/§2-B 把锚点挪走了），已按新落点重定位并全部 `KILLED`；
`C-06` 从 `KILLED` 变 `SURVIVED`，属**结构性补偿**（E03 之后该变异不再制造违例），如实保留。

| 文件 | 说明 |
| --- | --- |
| `probes/summary.json` | 总表：状态、咬住条数、判据分布差异 |
| `probes/table.md` | 人读对照表，可直接贴进报告 |
| `probes/<ID>.json` | 单枚完整记录：补丁 `from`/`to`、命令、退出码、新增失败用例名、还原哈希 |
| `probes/<ID>.<suite>.stdout.txt` | 单枚运行的原始 stdout |
| `probes/_baseline.*.report.json` | 每套件的基线（判「新增失败」的参照，避免把本来红的算成探针咬出来的） |

复算：

```bash
M01C3_PROBE_OUT=docs/evidence/m01-camera-03/c-r2/probes node scripts/m01c3-mutation-probes.mjs
# 只跑四枚新增负对照：
M01C3_PROBE_OUT=docs/evidence/m01-camera-03/c-r2/probes M01C3_PROBE_ONLY=F39,F40,F41,F42 \
  node scripts/m01c3-mutation-probes.mjs
```

`OUT` 若指向已入库目录，执行器会要求显式 `M01C3_PROBE_ALLOW_OVERWRITE=1`——这是 RED 阶段
一次真实覆盖事故之后加的守卫。

## 4 `F39`–`F42` 的编号口径

`F39`–`F42` 在本仓库**没有编号定义**（历史探针是 `M-xx` / `C-xx` / `R1-NCx`）。本轮按任务的
内容（「有效负对照」）落位到 E01–E04 四个结论上，一位一枚，四枚全部 `KILLED`：

| 探针 | 注入的错误 | 咬住的用例 |
| --- | --- | --- |
| `F39` | 每步都算同一份时间（映射退回等 q 分配） | `E01` 半程时间 / 同源 |
| `F40` | 相对速度取值退回 `v·(dθ/ds)/ω` | `E02` 参考×2 / 两判据不重复 |
| `F41` | 抵达守卫改回量 ⑤ 之后姿态 | `R104-INFEASIBLE` 负对照 |
| `F42` | 几何层自称 `VERIFIED_FEASIBLE` | `E04` 最多 ESTIMATED |

`F41` 在 42 条生产腿上等价（`newFailures=0`），判别力只来自「拒绝抵达」场景——如实记录，不夸大。

## 5 CI（GitHub Actions）

| 运行 | 提交 | 结论 |
| --- | --- | --- |
| `Run #49` | `e2424349` | 红在 **证据安全检查**：`paths.json` 里字段名叫 `key`（8 条腿各一处）⇒ 改名 `slug` 后重生成 |
| `Run #50` | `859c796` | 证据安全检查 **success**；`Vitest` **failure**；构建 / Playwright skipped |

`Vitest` 这一步在 C-R1 的收尾运行（`Run #48`）上就是红的，原因是 §7.2 的 44 条既没修、
也没加白名单。本轮不把它变绿——两条能让它变绿的路（改判据口径 / 加预期红）都被任务书禁止。

---

## 6 REVIEW-FIX 追加（`M01-CAMERA-03-C-R2-REVIEW-FIX`）

本轮**不改**上面任何一份历史证据；新增内容全部在独立路径下：

| 路径 | 内容 |
| --- | --- |
| `lab/controller-runs.json` | 18 条代表航线 + 378 行（42 腿 × 3 种子 × 3 候选）+ 60 行参数实验，全部由**真控制器**逐帧跑出 |
| `lab/screenshots.json` | 真实浏览器运镜预览的清单：`sourceSha` / `generatedAt` / 每张的中段与抵达读数 |
| `lab/g{2,4,5}-0{1,2}-*.png` | 6 张重采截图：主画布 = 真实摄像机视角，左下角 = 俯视轨迹补充 |
| `gates/full-vitest-review-fix.log` | 本轮全量 `npx vitest run` 原始输出（4 文件 / 44 条 / 954 通过） |
| `gates/full-vitest-compare-review-fix.json` | 与上一轮逐条对照：`identical=44`、`differing=0` |
| `probes-review-fix/` | 本轮 6 枚 E04 负对照（`E4-A`…`E4-F`，全部 KILLED）；**`probes/` 的 47 枚一个文件没动** |
| `hashes.json` | 复核入口：本目录关键文件的 SHA-256 |

复算：

```bash
npx vitest run tests/node/camera-c-r2-review-fix-runs.test.ts   # 重出 controller-runs.json
npx playwright test tests/e2e/camera-lab-paths.spec.ts          # 重采 6 张截图
```

两份生成器都用**固定** `sourceSha` / `generatedAt`（`M01C3_PROTOTYPE_SHA` / `M01C3_PROTOTYPE_AT`
可覆盖），所以重跑产物逐字节一致。
