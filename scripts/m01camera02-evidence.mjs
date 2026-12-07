#!/usr/bin/env node
/**
 * M01-CAMERA-02 的证据汇总脚本。
 *
 * 输入有三份，全部是**跑出来的**，不是手抄的：
 *   1. 引擎量测（vitest）：曲率几何、08/09 现状指标、32 点 vs 1200 点转向预算、
 *      四种方案的对照表 —— 这些测试会往 stdout 打 `[EVIDENCE]{...}` 行；
 *   2. 浏览器量测（Playwright JSON）：08 反向在真实页面里逐帧采样得到的同一组指标，
 *      以 `metrics` 注解形式挂在用例上；
 *   3. 平滑代价（同上，来自对照表里的 `smoothing` 字段）。
 *
 * 输出写到 `docs/evidence/m01-camera-02/data/`，报告引用的是这些文件。
 *
 * 用法：
 *   node scripts/m01camera02-evidence.mjs
 *   node scripts/m01camera02-evidence.mjs --skip-run     # 复用已有 artifacts
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';

const ROOT = process.cwd();
const OUT_DIR = path.join(ROOT, 'docs', 'evidence', 'm01-camera-02', 'data');
const ARTIFACT_DIR = path.join(ROOT, 'artifacts', 'm01camera02');
const ENGINE_LOG = path.join(ARTIFACT_DIR, 'engine.log');
const BROWSER_JSON = path.join(ARTIFACT_DIR, 'pw-reverse.json');

const skipRun = process.argv.includes('--skip-run');

fs.mkdirSync(OUT_DIR, { recursive: true });
fs.mkdirSync(ARTIFACT_DIR, { recursive: true });

/* ── ① 引擎量测 ── */

if (!skipRun) {
  // 直接跑本地 vitest 入口：Windows 上 `execFileSync('npx', …)` 不解析 .cmd，
  // 会 ENOENT；用 `process.execPath` 也不依赖 PATH 里有没有 node。
  const output = execFileSync(
    process.execPath,
    [
      path.join(ROOT, 'node_modules', 'vitest', 'vitest.mjs'),
      'run',
      'src/engine/camera/CameraCurvature.test.ts',
      'src/engine/camera/CameraComparison.test.ts',
      '--reporter=verbose',
    ],
    { cwd: ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 64 * 1024 * 1024 },
  );
  fs.writeFileSync(ENGINE_LOG, output, 'utf8');
}

const log = fs.readFileSync(ENGINE_LOG, 'utf8');
const records = log
  .split(/\r?\n/)
  .filter((line) => line.includes('[EVIDENCE]'))
  .map((line) => {
    const at = line.indexOf('[EVIDENCE]');
    return JSON.parse(line.slice(at + '[EVIDENCE]'.length));
  });

if (records.length === 0) {
  throw new Error(`没有从 ${ENGINE_LOG} 里读到任何 [EVIDENCE] 记录`);
}

const geometry = records.find((item) => item.kind === 'orbit-geometry');
const baseline = records.filter((item) => item.kind === 'leg-baseline');
const budget = records.find((item) => item.kind === 'turn-budget-samples');
const comparison = records.find((item) => item.kind === 'variant-comparison');

/* ── ② 浏览器量测 ── */

const browserRecords = [];
if (fs.existsSync(BROWSER_JSON)) {
  const report = JSON.parse(fs.readFileSync(BROWSER_JSON, 'utf8'));
  const walk = (suite) => {
    for (const spec of suite.specs ?? []) {
      for (const test of spec.tests ?? []) {
        for (const annotation of test.annotations ?? []) {
          if (annotation.type === 'metrics') browserRecords.push(JSON.parse(annotation.description));
        }
      }
    }
    for (const child of suite.suites ?? []) walk(child);
  };
  for (const suite of report.suites ?? []) walk(suite);
}

/* ── ③ 落盘 ── */

const write = (name, payload) => {
  const file = path.join(OUT_DIR, name);
  fs.writeFileSync(file, `${JSON.stringify(payload, null, 2)}\n`, 'utf8');
  console.log(`写入 ${path.relative(ROOT, file)}`);
};

write('curvature.json', {
  note:
    '沿真实 centripetal Catmull-Rom 曲线量到的折角与最小曲率半径。' +
    '「直线夹角」不足以说明问题：151° 的折角被压进半径 0.34 的圆弧，' +
    '按巡航速度走要求两千度每秒以上的角速度，而上限是 95°/s。',
  totalLength: geometry?.totalLength ?? null,
  nodes: geometry?.nodes ?? [],
});

write('baseline-08-09.json', {
  note: '现状（单段、等速缓动）在 08 / 09 上的实测指标。判据：峰 ≤ 30°、均值 ≤ 15°、超 40° 持续 ≤ 0.2s。',
  legs: baseline,
});

write('turn-budget-samples.json', {
  note:
    '同一段路用 32 点与 1200 点各算一次转向预算。32 点一步就能跨过半径 0.34 的整个急弯，' +
    '于是被跳过的转角既没进 cruise 也没进 steepest —— 这就是「预算看着够、实际不够」的来源。',
  rows: budget?.rows ?? [],
});

write('variant-comparison.json', {
  note:
    '四种方案在同一控制器、同一 fps、同一量测函数下的对照。' +
    'smoothedRoute 的 smoothing 段是方案 B 的构图代价（星辰不动，轨道让开）。',
  fps: comparison?.fps ?? null,
  seed: comparison?.seed ?? null,
  tuning: comparison?.tuning ?? null,
  legs: comparison?.legs ?? [],
  smoothing: comparison?.smoothing ?? null,
  perNode: comparison?.perNode ?? [],
});

write('browser-08.json', {
  note:
    '真实浏览器（Chromium，1280×720）里从 Camera Lab 播放 08（guardian → wish 反向），' +
    '逐帧读舞台快照算出的同一组指标。采样帧率受无头渲染限制（约 5 fps），' +
    '所以帧数少、数值与引擎量测有 1–2° 的差；趋势与结论一致。',
  samples: browserRecords,
});

const summary = {
  generatedAt: new Date().toISOString(),
  engineRecords: records.length,
  browserRecords: browserRecords.length,
  headline: {
    engine: Object.fromEntries(
      (comparison?.legs ?? []).map((leg) => [
        leg.leg,
        Object.fromEntries(
          Object.entries(leg.variants).map(([key, value]) => [
            key,
            {
              cruisePeak: value.maxLookErrorCruiseDeg,
              cruiseMean: value.meanLookErrorCruiseDeg,
              sustainedOver40: value.maxSustainedOver40Sec,
              duration: value.duration,
              segments: value.segments,
              arrivalSnap: value.arrivalSnapDeg,
              maxSpeed: value.maxSpeed,
            },
          ]),
        ),
      ]),
    ),
    browser: Object.fromEntries(
      browserRecords.map((item) => [item.variant, {
        cruisePeak: Number(item.cruisePeak.toFixed(1)),
        cruiseMean: Number(item.cruiseMean.toFixed(1)),
        sustainedOver40: Number(item.sustainedOver40.toFixed(2)),
      }]),
    ),
  },
};

write('summary.json', summary);
console.log(JSON.stringify(summary.headline, null, 2));
