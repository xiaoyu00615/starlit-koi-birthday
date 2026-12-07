#!/usr/bin/env node
/**
 * 摄像机数值验收的汇总脚本（阶段 E）。
 *
 * 输入是 `tests/e2e/camera-acceptance.spec.ts` 逐帧记下的 `getCameraSnapshot()`，
 * 输出是每个镜头的可比较指标。判据集中在这里算一次，报告与录像引用的是同一份数。
 *
 * 用法：
 *   node scripts/m01camera-acceptance.mjs --results test-results/playwright-results.json \
 *     --label new --out docs/evidence/m01-camera-01/data/new-real-route.json
 */
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';

const args = {};
for (let index = 2; index < process.argv.length; index += 1) {
  const key = process.argv[index];
  if (!key.startsWith('--')) continue;
  args[key.slice(2)] = process.argv[index + 1];
  index += 1;
}

const resultsPath = args.results ?? 'test-results/playwright-results.json';
const label = args.label ?? 'new';
const outPath = args.out ?? `artifacts/footage/${label}-real-route.json`;

const raws = JSON.parse(fs.readFileSync(resultsPath, 'utf8'));

/* ── 几何工具（与引擎同一套口径：三点夹角、两点方向） ── */

const RAD = 180 / Math.PI;

function sub(a, b) {
  return [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
}

function dot(a, b) {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

function norm(a) {
  return Math.hypot(a[0], a[1], a[2]);
}

function angleBetween(a, b) {
  const la = norm(a);
  const lb = norm(b);
  if (la < 1e-12 || lb < 1e-12) return 0;
  const cosine = Math.max(-1, Math.min(1, dot(a, b) / (la * lb)));
  return Math.acos(cosine) * RAD;
}

/** 与 `src/features/journey/data/nodes.ts` 的 LAYOUT 同值（证据脚本不引 TS）。 */
const NODES = {
  departure: [0, 0, 0],
  encounter: [7.6, 2.2, -11.5],
  fortune: [-6.4, 3.4, -21.5],
  courage: [4.6, -2.7, -31.5],
  guardian: [-8.8, 1.1, -41.5],
  wish: [6.6, 4.1, -52],
  eternity: [0.4, -1.4, -63],
};

/** 桌面构图偏移（`CAMERA_TUNING.desktopLookOffset`）：抵达时视线落在星体旁边一点点。 */
const DESKTOP_LOOK_OFFSET = [-1.35, -0.28, 0];

/** 镜头节点顺序（与种子 20260421 的路线一致）。 */
const ROUTE = ['departure', 'encounter', 'eternity', 'wish', 'fortune', 'courage', 'guardian'];

const SHOT_TARGET = {
  '01-entry': 'departure',
  '02-departure-encounter': 'encounter',
  '03-encounter-eternity': 'eternity',
  '04-eternity-wish': 'wish',
  '05-wish-fortune': 'fortune',
  '06-fortune-courage': 'courage',
  '07-courage-guardian': 'guardian',
  '08-reverse-guardian-wish': 'wish',
  '09-pause-redirect': 'eternity',
  '10-pause-resume': 'guardian',
};

/* ── 汇总 ── */

function collectSamples() {
  const shots = [];
  const suites = [...(raws.suites ?? [])];
  while (suites.length > 0) {
    const suite = suites.shift();
    for (const spec of suite.specs ?? []) {
      for (const test of spec.tests ?? []) {
        for (const result of test.results ?? []) {
          const attachment = (result.attachments ?? []).find(
            (item) => item.name === 'camera-samples.json',
          );
          if (!attachment?.body) continue;
          const parsed = JSON.parse(Buffer.from(attachment.body, 'base64').toString('utf8'));
          shots.push({ shot: parsed.shot ?? spec.title.replace(/^samples\s+/, ''), samples: parsed.samples });
        }
      }
    }
    suites.push(...(suite.suites ?? []));
  }
  return shots;
}

function analyze(shot, samples) {
  const flightStart = samples.findIndex((sample) => sample.traveling);
  if (flightStart < 0) return { shot, error: '没有采到飞行帧' };

  let flightEnd = flightStart;
  for (let index = flightStart; index < samples.length; index += 1) {
    const sample = samples[index];
    if (!sample.traveling) {
      flightEnd = index;
      break;
    }
    flightEnd = index;
  }

  /**
   * 抵达那一帧**不算进跟随指标**。
   *
   * 抵达时控制器把姿态对齐到精确构图，而 `lookAheadTarget` 还停在本帧之前
   * 算出的前视点上（`leg` 已置空，不再更新）。于是「视线 vs 前视目标」在
   * 这一刻会读到 88° 量级——那是**量测口径的断点**，不是镜头在那一刻甩了 88°。
   * 抵达单独用 `arrivalSnapDeg` 与构图误差评价。
   */
  const frames = samples.slice(flightStart, Math.max(flightStart + 1, flightEnd));
  const arrivalFrame = samples[flightEnd] ?? frames[frames.length - 1];
  const first = frames[0];
  const last = frames[frames.length - 1];
  const windows = arrivalFrame.blendWindows ?? last.blendWindows ?? { introEnd: 0.18, outroStart: 0.82 };

  const max = (values) => (values.length ? Math.max(...values) : 0);
  const mean = (values) => (values.length ? values.reduce((a, b) => a + b, 0) / values.length : 0);
  const numbers = (key) => frames.map((f) => f[key]).filter((value) => typeof value === 'number');

  // 巡航窗：用控制器自己的融合窗口，外扩 2% 避开边界残余。
  const cruise = frames.filter(
    (sample) =>
      sample.progress >= windows.introEnd + 0.02 && sample.progress <= windows.outroStart - 0.02,
  );

  const turn = (list) => {
    let view = 0;
    let pathTurn = 0;
    for (let index = 1; index < list.length; index += 1) {
      const previous = list[index - 1];
      const current = list[index];
      const travelPrevious = previous.travelDirection ?? previous.pathForward;
      const travelCurrent = current.travelDirection ?? current.pathForward;
      if (!travelPrevious || !travelCurrent) continue;
      view += angleBetween(previous.forward, current.forward);
      pathTurn += angleBetween(travelPrevious, travelCurrent);
    }
    // 入场段的「路径」是一条直线，累计转向为 0：比值没有意义，报 null 而不是
    // 一个由 1e-6 除出来的天文数字。
    return { view, pathTurn, ratio: pathTurn > 1 ? view / pathTurn : null };
  };

  const cruiseTurn = turn(cruise);
  const allTurn = turn(frames);

  const dt = [];
  for (let index = 1; index < frames.length; index += 1) {
    dt.push((frames[index].t - frames[index - 1].t) / 1000);
  }

  // 暂停冻结：暂停帧之间位置必须逐位不变。
  const pausedPairs = [];
  for (let index = 1; index < frames.length; index += 1) {
    if (frames[index].paused && frames[index - 1].paused) {
      pausedPairs.push(norm(sub(frames[index].position, frames[index - 1].position)));
    }
  }

  // 恢复后的第一帧：从 paused 变非 paused 的那一帧的角速度。
  let resumeAngular = null;
  for (let index = 1; index < frames.length; index += 1) {
    if (frames[index - 1].paused && !frames[index].paused) {
      resumeAngular = frames[index].angularSpeedDeg;
      break;
    }
  }

  // 抵达构图误差：末帧视线与「星体 + 桌面构图偏移」的夹角。
  const target = NODES[SHOT_TARGET[shot]];
  const approach = target
    ? angleBetween(
        arrivalFrame.forward,
        sub(
          [
            target[0] + DESKTOP_LOOK_OFFSET[0],
            target[1] + DESKTOP_LOOK_OFFSET[1],
            target[2] + DESKTOP_LOOK_OFFSET[2],
          ],
          arrivalFrame.position,
        ),
      )
    : null;

  /** 巡航窗内的跟随误差：出发/抵达两次构图融合不算「跟丢」。 */
  const cruiseLook = cruise.map((sample) => sample.lookErrorDeg);

  const tail = frames.slice(-10);
  let tailMaxStep = 0;
  for (let index = 1; index < tail.length; index += 1) {
    tailMaxStep = Math.max(
      tailMaxStep,
      angleBetween(tail[index - 1].forward, tail[index].forward) +
        angleBetween(tail[index - 1].up, tail[index].up),
    );
  }

  return {
    shot,
    target: SHOT_TARGET[shot] ?? null,
    frames: frames.length,
    measuredSeconds: Number(((last.t - first.t) / 1000).toFixed(3)),
    meanFrameMs: Number((mean(dt) * 1000).toFixed(2)),
    meanFps: Number((1 / mean(dt)).toFixed(1)),
    durationAdjustment: last.durationAdjustment,
    /** 视线与前视目标的夹角峰值：方向跟随的主判据。 */
    maxLookErrorDeg: Number(max(numbers('lookErrorDeg')).toFixed(2)),
    meanLookErrorDeg: Number(mean(numbers('lookErrorDeg')).toFixed(2)),
    maxLookErrorCruiseDeg: cruiseLook.length ? Number(max(cruiseLook).toFixed(2)) : null,
    meanLookErrorCruiseDeg: cruiseLook.length ? Number(mean(cruiseLook).toFixed(2)) : null,
    /** 视线与瞬时前进方向的夹角峰值：完全独立于前视几何的第二判据。 */
    maxHeadingErrorDeg: Number(max(numbers('headingErrorDeg')).toFixed(2)),
    maxAngularSpeedDeg: Number(max(numbers('angularSpeedDeg')).toFixed(1)),
    maxSpeed: Number(max(numbers('speed')).toFixed(2)),
    meanSpeed: Number(mean(numbers('speed')).toFixed(2)),
    turnRatioCruise: cruiseTurn.ratio === null ? null : Number(cruiseTurn.ratio.toFixed(2)),
    turnRatioAll: allTurn.ratio === null ? null : Number(allTurn.ratio.toFixed(2)),
    viewTurnCruiseDeg: Number(cruiseTurn.view.toFixed(1)),
    pathTurnCruiseDeg: Number(cruiseTurn.pathTurn.toFixed(1)),
    cruiseWindows: windows,
    cruiseFrames: cruise.length,
    arrivalSnapDeg: Number((arrivalFrame.arrivalSnapDeg ?? 0).toFixed(3)),
    arrivalLookErrorDeg: approach === null ? null : Number(approach.toFixed(2)),
    tailMaxStepDeg: Number(tailMaxStep.toFixed(2)),
    pausedFrames: frames.filter((sample) => sample.paused).length,
    maxPausedDrift: pausedPairs.length ? Number(max(pausedPairs).toExponential(2)) : 0,
    resumeAngularSpeedDeg: resumeAngular === null ? null : Number(resumeAngular.toFixed(1)),
  };
}

const shots = collectSamples()
  .map(({ shot, samples }) => analyze(shot, samples))
  .sort((a, b) => a.shot.localeCompare(b.shot));

const report = {
  label,
  source: resultsPath,
  generatedAt: new Date().toISOString(),
  viewport: { width: 1280, height: 720 },
  shots,
};

fs.mkdirSync(path.dirname(outPath), { recursive: true });
fs.writeFileSync(outPath, `${JSON.stringify(report, null, 2)}\n`);

console.log(
  ['镜头'.padEnd(26), '时长s', '巡航前视峰', '全程前视峰', '跟随比', '角速度峰', '抵达对齐', '构图误差'].join('  '),
);
for (const shot of shots) {
  console.log(
    [
      shot.shot.padEnd(26),
      String(shot.measuredSeconds).padStart(5),
      String(shot.maxLookErrorCruiseDeg ?? '—').padStart(10),
      String(shot.maxLookErrorDeg).padStart(10),
      String(shot.turnRatioCruise ?? '—').padStart(6),
      String(shot.maxAngularSpeedDeg).padStart(8),
      String(shot.arrivalSnapDeg).padStart(8),
      String(shot.arrivalLookErrorDeg ?? '—').padStart(8),
    ].join('  '),
  );
}
console.log(`\n写入 ${outPath}`);
