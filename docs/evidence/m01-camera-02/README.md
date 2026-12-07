# M01-CAMERA-02 证据

三份来源，全部是跑出来的：

| 来源 | 怎么产生 | 落在这里 |
| --- | --- | --- |
| 引擎量测（vitest） | `node scripts/m01camera02-evidence.mjs` | `data/curvature.json`、`data/baseline-08-09.json`、`data/turn-budget-samples.json`、`data/variant-comparison.json` |
| 真实浏览器指标 | `npx playwright test tests/e2e/camera-reverse.spec.ts --reporter=json > artifacts/m01camera02/pw-reverse.json` 之后同一个脚本汇总 | `data/browser-08.json` |
| 对照录像 | `CAMERA_FOOTAGE=1 npx playwright test tests/e2e/camera-reverse-footage.spec.ts` | `videos/*.webm`、`videos/frames/*-sheet.png` |

`data/summary.json` 是上面几份的摘要，报告里的表引用的就是它。

## 一句话读法

- `curvature.json`：沿**实际曲线**量的折角与最小半径。151.5° 被压进半径 0.34 ——
  这就是「跟不住」的全部原因，不是参数问题。
- `baseline-08-09.json`：现状有多差。
- `turn-budget-samples.json`：32 点采样把急弯摊平了，被跳过的转角既没进
  `cruise` 也没进 `steepest`。
- `variant-comparison.json`：四种方案同口径对照；`smoothing` 段是「方案 B 必须付
  的位置代价」（轨道挪 10.48、停靠位挪 5.54）。
- `browser-08.json`：同一段路在真浏览器里的逐帧采样。无头软件渲染约 5 fps，
  帧数少，与引擎量测差 1–2°，趋势一致。

## 复现

```bash
node scripts/m01camera02-evidence.mjs                       # 重跑引擎量测 + 汇总
npx playwright test tests/e2e/camera-reverse.spec.ts \
  --reporter=json > artifacts/m01camera02/pw-reverse.json   # 重跑浏览器量测
CAMERA_FOOTAGE=1 npx playwright test tests/e2e/camera-reverse-footage.spec.ts
ffmpeg -y -ss 3 -i videos/08-reverse-baseline.webm \
  -vf "fps=1,scale=440:-1,tile=4x2" -frames:v 1 videos/frames/08-reverse-baseline-sheet.png
```

> `--reporter=json` 的输出**不要**写进 `test-results/`：Playwright 启动时会清空
> 那个目录，输出文件正被占用会让清理失败，整轮直接跑 0 个用例（踩过一次）。
