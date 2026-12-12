# `M01-CAMERA-03-C-R2-INTEGRATION-FIX` 证据目录

本目录**只**放本轮（接线修复）的产物。上一轮的 `../lab/`、`../gates/`、`../probes/`、
`../probes-review-fix/` 一个文件都没有改动。

## 0 这一轮证明了什么

| 问题 | 证据位置 |
| --- | --- |
| G4 / G5 真的走自己那条路径（不是只换前视） | `lab/controller-runs.json` 的 `wiring` 字段 + `tests/engine/camera-c-r2-integration-fix.test.ts` |
| 首帧 144 u/s 是**落位**、不是飞行速度 | `lab/screenshots.json` 的 `if03`（五位置）+ `g{2,4,5}-0*.png` |
| 速度量的是**交付位姿**，不是 `currentSpeed` | `lab/screenshots.json` 的 `metricSource` 与 `arrival.maxSpeed` |
| 三处接线退回旧写法会被抓住 | `probes/IF-A..IF-D`（4/4 KILLED） |
| 44 条既有失败没被这次改动动过 | `gates/full-vitest-compare.json`（`identical=44`、`differing=0`） |

## 1 目录结构

```text
lab/controller-runs.json   18 代表航线 + 378 行（42 腿 × 3 种子）+ 60 行参数实验
                           meta 里记 sourceSha / generatedAt / environment / wiring
lab/screenshots.json       IF03 五位置、独立量测读数、计划身份与映射指纹
lab/g2-01-midflight.png    中段：主画布 = 真实场景摄像机视角，左下角 = 俯视轨迹（补充）
lab/g2-02-arrival.png      抵达：同一条航段飞到 reached
lab/g2-03-clean.png        纯净画面：关掉全部调试叠加，只剩星空与运镜
lab/g4-*.png / g5-*.png    同上，换 G4 / G5
gates/full-vitest-integration-fix.log   本轮全量 `npx vitest run` 原始输出
gates/full-vitest-compare.json          与上一轮逐条对照（44 / 44 消息逐字节相同）
probes/IF-A.json … IF-D.json            四枚接线负对照的完整记录（补丁 / 退出码 / 失败用例 / 还原哈希）
probes/summary.json                     本轮探针台账（4 枚，全 KILLED）
hashes.json                             本目录关键文件的 SHA-256
qualitative/CAMERA-浏览.html            本机启动与操作说明（可离线打开）
```

## 2 复算（Windows / bash）

```bash
# 全量门禁
npm run typecheck && npm run lint && npm run build
npx vitest run

# 有限回归 + 证据（**显式**才落盘；不给环境变量就只算不写）
SHA=$(git rev-parse HEAD)
AT=$(date -u +%Y-%m-%dT%H:%M:%S.000Z)
M01C3_EVIDENCE_WRITE=1 M01C3_PROTOTYPE_SHA=$SHA M01C3_PROTOTYPE_AT=$AT \
  npx vitest run tests/node/camera-c-r2-review-fix-runs.test.ts

# 真实浏览器运镜预览（6 张 + 3 张纯净画面）
M01C3_EVIDENCE_WRITE=1 M01C3_PROTOTYPE_SHA=$SHA M01C3_PROTOTYPE_AT=$AT \
  npx playwright test tests/e2e/camera-lab-paths.spec.ts

# 接线负对照（会临时改产品代码，跑完原样还原并校验哈希）
M01C3_PROBE_OUT=docs/evidence/m01-camera-03/c-r2/integration-fix/probes \
M01C3_PROBE_ONLY=IF-A,IF-B,IF-C,IF-D \
  node scripts/m01c3-mutation-probes.mjs
```

证据里的 `sourceSha` 是 `320f4c96e2c08251a3756d76c3db9d66d703a4ed`——**生成那一刻**的代码提交。
其后 `31fe681` 只改了本文件所在目录的默认值（生成器的输出路径），不涉及被测代码与任何数字。

**为什么默认不落盘**：`sourceSha` / `generatedAt` 一旦在每次 `vitest run` 时重写，
已入库的证据就会自己过期（上一轮踩过）。现在只有显式给 `M01C3_EVIDENCE_WRITE=1` 才写，
且 SHA 由生成者传入——代码里**不写死任何提交号**。

## 3 口径（读数字前先看这三条）

1. **`maxSpeed` 是独立量测**：相邻交付位置之差 ÷ 这一帧真实推进的秒数。
   它不是控制器自报的 `currentSpeed`（后者在暂停 / 收尾 / 抵达对齐时归零）。
2. **落位不是飞行**：`snapTo` / 回到全景是唯一被授权的瞬移。它记在 `if03.landingDistance`
   与 `landing.frame` 里，**不进**飞行速度；落位之后的每一帧（含首帧）都计入。
3. **`wiring`**：本轮所有数字都来自「原始 `OrbitSampler` 构造控制器 + `travelOrbit`
   第三参数覆盖候选」这一种接法——与真实页面 `StarfieldStage` 完全一致。

## 4 与上一轮的差异（避免把两轮数字混着用）

| 项 | 上一轮 `../lab/` | 本轮 |
| --- | --- | --- |
| 控制器接法 | 候选当构造参数（夹具接法） | 舞台接法（第三参数覆盖） |
| 速度读数 | `currentSpeed` 峰值 | 交付位姿独立量测 |
| 首帧 | 混在 `firstFrameSpeed` 里，144 u/s 未解释 | `if03` 五位置 + 落位/飞行分账 |
| 路径身份 | 只有配置指纹（G4/G5 与 G2 撞车） | 折叠 `pathSourceId`（含曲线指纹） |
| 截图目录 | `../lab/` | `lab/`（本轮） |

上一轮的数字**不能**与本轮直接比较——接法不同。要比较请用本轮的 `controller-runs.json`。
