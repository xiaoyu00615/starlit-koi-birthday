/**
 * M01-CAMERA-03 RED-R1 §III-D：**真实浏览器位姿**指标计算与断言。
 *
 * 输入是 `tests/e2e/camera-poses.spec.ts` 采到的原始样本（`CAMERA_POSES=1`），
 * 经 Playwright 的 JSON 报告交过来（`testInfo.attach`）。输出是
 * `browser-pose-report.json`、展开后的 `poses/*.json` 与逐条 `[M01C3-POSE]` 行。
 *
 * 为什么判据放在这里而不放在浏览器里：
 * 1. 与 `m01camera-acceptance.mjs` 同一套做法——「怎么算」只有一份实现，
 *    报告数字与断言数字不可能对不上；
 * 2. 浏览器里只能拿到一帧的快照，跨帧的量（转角、位移、连续性）本来就要
 *    在后处理里算，顺手放在同一处。
 *
 * 这里**只读证据、不跑浏览器**：缺样本时明确报缺哪一份，不伪造。
 *
 * 用法：
 *   CAMERA_POSES=1 PLAYWRIGHT_JSON_OUTPUT_NAME=test-results/playwright-results.json \
 *     npx playwright test tests/e2e/camera-poses.spec.ts --reporter=json
 *   node scripts/m01c3-browser-poses.mjs
 *   node scripts/m01c3-browser-poses.mjs --results <报告> --out <输出>
 */
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';

import { poseFramePairs } from './m01c3-pose-frames.mjs';

const args = {};
for (let index = 2; index < process.argv.length; index += 1) {
  const key = process.argv[index];
  if (!key.startsWith('--')) continue;
  args[key.slice(2)] = process.argv[index + 1];
  index += 1;
}

const ROOT = path.resolve(process.env.M01C3_ROOT ?? '.');
const RESULTS = path.resolve(ROOT, args.results ?? 'test-results/playwright-results.json');
const DIR = path.resolve(ROOT, args.samples ?? process.env.M01C3_POSE_OUT ?? 'docs/evidence/m01-camera-03/red/browser/poses');
const REPORT = path.resolve(ROOT, args.out ?? 'docs/evidence/m01-camera-03/red/browser/browser-pose-report.json');

/** 摄像机转角上限（度/秒），与 `CAMERA_TUNING.orientation.maxTurnRate` 同源。 */
const OMEGA_DEG = (1.66 * 180) / Math.PI;
/** 抵达判据（弧度）与它的度数换算。 */
const EPS_SNAP_RAD = 1e-6;
const EPS_SNAP_DEG = (EPS_SNAP_RAD * 180) / Math.PI;

const failures = [];
const findings = [];
const rows = [];

const num = (value, digits = 6) =>
  Number.isFinite(value) ? Number(value.toFixed(digits)) : null;

function fail(shot, message) {
  failures.push({ shot, message });
}

/**
 * 「发现」与「失败」分开记。
 *
 * 这个脚本的职责是**出证据**，不是重判产品对错：判据（单帧位移不得超中位
 * 步长的 8 倍）在确定性用例 `tests/engine/camera-node-jump.test.ts` 里，
 * 那里 fps、种子、航段身份都可控。浏览器这边只记录实测值，不改判据——
 * 否则同一件事会有两个数字、两套阈值。
 */
function note(shot, message) {
  findings.push({ shot, message });
}

/**
 * 有效配置：优先取 `getEffectiveTuning()` 的运行时值。
 *
 * `getOrbitSnapshot().tuning` 报的是常量（已知缺陷 V-03，RED 阶段不修），
 * 所以它只作为 `orbit` 一并留档，**不当作有效配置**用。
 */
function configOf(shot) {
  const effective = shot.config?.effective ?? null;
  return {
    revision: effective?.revision ?? null,
    values: effective?.values ?? null,
    orbit: shot.config?.orbit ?? null,
  };
}

function quatAngleDeg(a, b) {
  const dot = Math.abs(a[0] * b[0] + a[1] * b[1] + a[2] * b[2] + a[3] * b[3]);
  return (2 * Math.acos(Math.min(1, dot)) * 180) / Math.PI;
}

function dist(a, b) {
  return Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
}

function median(values) {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0 ? (sorted[mid - 1] + sorted[mid]) / 2 : sorted[mid];
}

/** 把样本切成「连续 paused 区段」，返回每段的帧数与漂移。 */
function pausedRuns(samples) {
  const runs = [];
  let current = null;
  for (const sample of samples) {
    if (sample.paused) {
      if (!current) current = [];
      current.push(sample);
    } else if (current) {
      runs.push(current);
      current = null;
    }
  }
  if (current) runs.push(current);
  return runs;
}

/**
 * 逐帧连续性：位移步长与转角步长。
 *
 * 预算必须**逐帧按实际时间步**算：headless 的帧间隔不均匀，
 * 用固定的 1/60 会把「掉帧那一帧本该转 2 倍」误判成超预算。
 *
 * ## C00-4a（R1-08）：`traveling` 不许当过滤器
 *
 * 旧写法是 `if (!prev.traveling || !next.traveling) continue;`——抵达那一帧
 * `traveling` 已经翻成 `false`，于是**跨进抵达的那一对帧被整对丢掉**，
 * 而那正是转角最大的地方。分类与过滤现在都在 `scripts/m01c3-pose-frames.mjs`，
 * 由 `tests/engine/camera-pose-frames.test.ts`（合成）与
 * `tests/node/camera-pose-real-samples.test.ts`（真实样本）两处钉住。
 *
 * 这里额外报 `legacyFiltered`：按旧写法**会**被丢掉的那些帧对，以及其中最大转角。
 * 报告里保留这个数，是为了让「过滤掉了多少」可复核，而不是一句「已修复」。
 */
function continuity(samples) {
  const scan = poseFramePairs(samples, OMEGA_DEG);
  const measured = scan.measured;
  const blank = { step: 0, angleDeg: 0, budgetDeg: 0, ratio: 0, deltaSeconds: 0, role: null };
  const worstStep = measured.reduce((acc, item) => (item.step > acc.step ? item : acc), blank);
  const worstAngle = measured.reduce((acc, item) => (item.angleDeg > acc.angleDeg ? item : acc), blank);
  const legacyFiltered = scan.pairs.filter(
    (pair) =>
      (pair.role !== 'pause' && pair.role !== 'rest') && !(pair.prevTraveling && pair.nextTraveling),
  );

  return {
    counted: measured.length,
    /** 采样步长中位值（秒）：headless 常常只有 10–15fps，读数要连带这个一起看。 */
    medianDelta: num(median(measured.map((item) => item.deltaSeconds)), 6),
    medianStep: num(median(measured.map((item) => item.step))),
    maxStep: num(worstStep.step),
    maxAngleDeg: num(worstAngle.angleDeg, 4),
    /** 最大转角出现在哪种边界上（`arrival` / `takeoff` / `cruise` / …）。 */
    maxAngleRole: worstAngle.role,
    worstBudgetDeg: num(worstAngle.budgetDeg, 4),
    maxBudgetRatio: num(Math.max(0, ...measured.map((item) => item.ratio)), 4),
    roles: scan.roles,
    legacyFiltered: {
      count: legacyFiltered.length,
      maxAngleDeg: num(Math.max(0, ...legacyFiltered.map((item) => item.angleDeg)), 4),
      roles: [...new Set(legacyFiltered.map((item) => item.role))].sort(),
    },
  };
}

function legSequence(samples) {
  const legs = [];
  for (const sample of samples) {
    const key = sample.leg ? sample.leg.join('→') : null;
    if (key === null) continue;
    if (legs.length === 0 || legs[legs.length - 1].leg !== key) {
      legs.push({ leg: key, from: sample.progress, frames: 1 });
    } else {
      legs[legs.length - 1].frames += 1;
    }
  }
  return legs;
}

/**
 * 从 Playwright 的 JSON 报告里把 `pose:<shot>` 附件全部捞出来，并展开成
 * `poses/<shot>.json`（证据要可复核、可哈希，不能只存在于 test-results 里）。
 */
async function loadShots() {
  let raw;
  try {
    raw = JSON.parse(await readFile(RESULTS, 'utf8'));
  } catch (error) {
    console.error(
      `[M01C3-POSE] 读不到 Playwright 报告：${RESULTS}（${error.code ?? error.message}）`,
    );
    console.error(
      '[M01C3-POSE] 先跑：CAMERA_POSES=1 PLAYWRIGHT_JSON_OUTPUT_NAME=' +
        'test-results/playwright-results.json npx playwright test tests/e2e/camera-poses.spec.ts --reporter=json',
    );
    process.exit(2);
  }

  const attachments = [];
  const walk = (suite) => {
    for (const spec of suite.specs ?? []) {
      for (const test of spec.tests ?? []) {
        for (const result of test.results ?? []) {
          for (const attachment of result.attachments ?? []) {
            if (attachment.name?.startsWith('pose:')) attachments.push(attachment);
          }
        }
      }
    }
    for (const child of suite.suites ?? []) walk(child);
  };
  for (const suite of raw.suites ?? []) walk(suite);

  if (attachments.length === 0) {
    console.error(`[M01C3-POSE] 报告里没有 pose: 附件：${RESULTS}`);
    process.exit(2);
  }

  await mkdir(DIR, { recursive: true });
  const shots = new Map();
  for (const attachment of attachments) {
    const name = attachment.name.slice('pose:'.length);
    let text;
    if (attachment.path) {
      text = await readFile(attachment.path, 'utf8');
    } else if (typeof attachment.body === 'string') {
      // JSON reporter 把附件正文写成 **base64**（不是原文）。
      // 直接 `JSON.parse` 会得到「Unexpected token 'e'」——首字符就是 base64 的 'e'。
      text = Buffer.from(attachment.body, 'base64').toString('utf8');
    }
    if (!text) {
      fail(name, `附件 ${attachment.name} 既没有 body 也没有可读的 path`);
      continue;
    }
    shots.set(name, JSON.parse(text));
    await writeFile(path.join(DIR, `${name}.json`), text, 'utf8');
  }
  return shots;
}

/* ------------------------------------------------------------------ P-01 */

function checkReverse08(shot) {
  const samples = shot.samples;
  const legs = legSequence(samples);
  const moving = samples.filter((sample) => sample.traveling && sample.motionDelta > 0);

  if (moving.length < 30) {
    fail('P-01', `可动帧只有 ${moving.length}，不够判连续性`);
  }

  // 航段身份：**终点**必须是目标星，`kind` 必须是 rail。
  //
  // 起点不是节点名而是 `u:<参数>`：从星图直接选一颗非相邻星时，产品是
  // 「从当前轨道参数出发」，所以 `fromId` 记的是参数而非节点 id。
  // 反向的判据因此不能写成 `guardian→wish`，只能看「终点 + 起点参数在轨道末端」。
  const reverse = legs.find((item) => item.leg.endsWith('→wish→rail'));
  if (!reverse) {
    fail('P-01', `没有采到终点为 wish 的 rail 段，实际段序：${legs.map((l) => l.leg).join(' | ')}`);
  } else if (!/^u:0\.9|^u:1/.test(reverse.leg)) {
    note('P-01', `反向起点参数不在轨道末端：${reverse.leg}`);
  }

  // 空间进度在**同一段内**必须单调不减（反向是「u 变小」而不是「progress 变小」）。
  let progressViolations = 0;
  let maxProgressDrop = 0;
  for (let index = 1; index < samples.length; index += 1) {
    const prev = samples[index - 1];
    const next = samples[index];
    if (!prev.leg || !next.leg) continue;
    if (prev.leg.join('→') !== next.leg.join('→')) continue;
    if (next.paused || prev.paused) continue;
    const drop = prev.progress - next.progress;
    if (drop > 1e-9) {
      progressViolations += 1;
      maxProgressDrop = Math.max(maxProgressDrop, drop);
    }
  }
  if (progressViolations > 0) {
    fail('P-01', `同一航段内进度回退 ${progressViolations} 次（最大 ${maxProgressDrop.toFixed(9)}）`);
  }

  const finite = samples.every(
    (sample) =>
      sample.position.every((value) => Number.isFinite(value)) &&
      sample.quaternion.every((value) => Number.isFinite(value)),
  );
  if (!finite) fail('P-01', '样本里出现非有限数（NaN / Infinity）');

  const cont = continuity(samples);

  return {
    legs,
    continuity: cont,
    movingFrames: moving.length,
    progressViolations,
    config: configOf(shot),
  };
}

/* ------------------------------------------------------------------ P-02 */

function checkPauseRedirect(shot, label) {
  const samples = shot.samples;
  const legs = legSequence(samples);
  const runs = pausedRuns(samples);

  if (runs.length === 0) {
    fail(label, '没有采到暂停区段：暂停没有被观测到');
  }

  // 暂停冻结：整段 paused 期间位置、四元数、时间步都不许动。
  const frozen = runs.map((run) => {
    let positionDrift = 0;
    let quaternionDrift = 0;
    let frameDeltaMax = 0;
    let motionDeltaMax = 0;
    for (let index = 1; index < run.length; index += 1) {
      positionDrift = Math.max(positionDrift, dist(run[index - 1].position, run[index].position));
      quaternionDrift = Math.max(
        quaternionDrift,
        quatAngleDeg(run[index - 1].quaternion, run[index].quaternion),
      );
    }
    for (const sample of run) {
      frameDeltaMax = Math.max(frameDeltaMax, Math.abs(sample.frameDelta));
      motionDeltaMax = Math.max(motionDeltaMax, Math.abs(sample.motionDelta));
    }
    return {
      frames: run.length,
      positionDrift: num(positionDrift, 12),
      quaternionDriftDeg: num(quaternionDrift, 10),
      frameDeltaMax: num(frameDeltaMax),
      motionDeltaMax: num(motionDeltaMax),
    };
  });

  for (const run of frozen) {
    if (run.frames < 5) continue;
    if (run.positionDrift > 1e-9) fail(label, `暂停期间位置漂移 ${run.positionDrift}`);
    // 姿态阈值取 1e-5°（≈1.7e-7 rad）：实测最大 2.4e-6°（P-04b），
    // 那是 CameraRig 的指针缓动乘以 0 之后的浮点残差，不是「暂停没冻住」。
    // 判「冻结」要看它是否**不随时间增长**，不是要求逐位相同。
    if (run.quaternionDriftDeg > 1e-5) fail(label, `暂停期间姿态漂移 ${run.quaternionDriftDeg}°`);
    if (run.frameDeltaMax > 0) fail(label, `暂停期间 frameDelta 非零（${run.frameDeltaMax}）`);
    if (run.motionDeltaMax > 0) fail(label, `暂停期间 motionDelta 非零（${run.motionDeltaMax}）`);
  }

  // 改道连续性：恢复后的第一帧必须接在暂停那一帧上，不许跳。
  const resumeIndex = samples.findIndex(
    (sample, index) => index > 0 && !sample.paused && samples[index - 1].paused,
  );
  let resume = null;
  if (resumeIndex > 0) {
    const before = samples[resumeIndex - 1];
    const after = samples[resumeIndex];
    const jump = dist(before.position, after.position);
    const angle = quatAngleDeg(before.quaternion, after.quaternion);
    // 参考步长：恢复后**已经动起来**的帧的中位位移（排除第一帧本身）。
    const moving = samples
      .slice(resumeIndex)
      .filter((sample) => sample.traveling && sample.motionDelta > 0);
    const reference = median(
      moving.slice(1, 40).map((sample, index) => dist(moving[index].position, sample.position)),
    );
    resume = {
      index: resumeIndex,
      jump: num(jump),
      angleDeg: num(angle, 4),
      budgetDeg: num(OMEGA_DEG * Math.max(1e-6, after.motionDelta), 4),
      referenceStep: num(reference),
      jumpRatio: reference > 0 ? num(jump / reference, 4) : null,
      legBefore: before.leg?.join('→') ?? null,
      legAfter: after.leg?.join('→') ?? null,
    };

    if (!Number.isFinite(jump)) fail(label, '恢复帧位置不是有限数');
    // 判定「不瞬移」：与恢复后的常规步长同量级（留 3 倍余量，
    // 因为改道那一刻位置映射整体重排，首帧本来就会比巡航步长大一点）。
    if (resume.jumpRatio !== null && resume.jumpRatio > 3) {
      fail(label, `改道恢复首帧位移 ${resume.jump} = 常规步长的 ${resume.jumpRatio} 倍（瞬移）`);
    }
    // 转角：首帧允许超预算（改道要重新对准），但不能是「一帧转 90°」。
    if (resume.angleDeg > 45) {
      fail(label, `改道恢复首帧转角 ${resume.angleDeg}° 过大`);
    }
  } else {
    fail(label, '没有找到「暂停 → 恢复」的边界帧');
  }

  const cont = continuity(samples);

  // 抵达收尾：末帧必须已经停稳（角速度为 0 或很小），且对齐残差在小阈值内。
  const last = samples[samples.length - 1];
  const tail = samples.slice(-6);
  const finalAngular = Math.max(
    0,
    ...tail.map((sample) => (sample.angularSpeedDeg === null ? 0 : Math.abs(sample.angularSpeedDeg))),
  );

  if (last.traveling) fail(label, '末帧仍在飞行：采样窗口没有覆盖到抵达');

  return {
    legs,
    frozen,
    resume,
    continuity: cont,
    final: {
      angularSpeedDeg: num(finalAngular, 4),
      arrivalSnapDeg: num(last.arrivalSnapDeg, 9),
      flags: last.flags,
      phase: last.phase,
      target: shot.to,
    },
    config: configOf(shot),
  };
}

/* ------------------------------------------------------------------ P-04 */

function checkRedirectComparison(straight, redirect) {
  const a = continuity(straight.samples);
  const b = continuity(redirect.samples);

  const lastA = straight.samples[straight.samples.length - 1];
  const lastB = redirect.samples[redirect.samples.length - 1];

  // 两个条件的起点必须同源：同一停靠位出发。
  //
  // 取「起飞前最后一帧的静止位姿」，不取第一帧 `traveling`：
  // rAF 采样相位不可控，第一帧已经在半路上了（实测两次差 0.029 u）。
  // 静止位姿是停靠位本身，两次必然逐位相同。
  const restBefore = (samples) => {
    const index = samples.findIndex((sample) => sample.traveling);
    if (index < 0) return null;
    return samples[Math.max(0, index - 1)];
  };
  const startA = restBefore(straight.samples);
  const startB = restBefore(redirect.samples);
  const positionGap = startA && startB ? dist(startA.position, startB.position) : Infinity;
  const angleGap = startA && startB ? quatAngleDeg(startA.quaternion, startB.quaternion) : Infinity;

  // 容差 0.01 u / 0.5°：静止位姿不是冻结的——`CameraRig` 的呼吸与指针缓动
  // 让它在停靠位上小幅摆动。实测两次静止帧差 0.0029 u（姿态差 < 0.1°），
  // 那是呼吸相位不同，不是「起点不同源」。
  if (positionGap > 0.01 || angleGap > 0.5) {
    fail('P-04', `两条条件的起点不同源：位置差 ${positionGap} u，姿态差 ${angleGap}°`);
  }

  // 改道的那条腿被重新规划：航段数/航段身份必然不同，这里记录下来给报告用。
  const legsA = legSequence(straight.samples).map((item) => item.leg);
  const legsB = legSequence(redirect.samples).map((item) => item.leg);

  if (JSON.stringify(legsA) === JSON.stringify(legsB)) {
    fail('P-04', '改道条件的航段序列与直飞完全相同：改道没有真的改道');
  }

  /**
   * C00-5a（R1-08）：**公平对照**的四个前提必须逐条成立，不能靠「看起来差不多」。
   *
   * 1. 同源起点：同一条腿、同一个停靠位（位置 / 姿态差在呼吸摆动容差内）；
   * 2. 同一中断点：两次都在同一 `progress` 上暂停（`pauseAtProgress` 相同）；
   * 3. 同一目标：直飞的目标必须等于改道那次的**第一次**目标（`guardian`）——
   *    否则比较的不是「改道 vs 直飞」，而是「去 A vs 去 B」；
   * 4. 同一有效参数：`getEffectiveTuning()` 的 `revision` 与 `values` 逐项相同。
   *    参数一变，所有读数都不同源，比较就没有意义。
   */
  const tuningA = straight.config?.effective ?? null;
  const tuningB = redirect.config?.effective ?? null;
  const sameTuningValues =
    tuningA && tuningB ? JSON.stringify(tuningA.values) === JSON.stringify(tuningB.values) : false;
  const sameRevision = tuningA && tuningB ? tuningA.revision === tuningB.revision : false;

  const fairness = {
    sameOriginId: straight.from === redirect.from,
    sameFirstTarget: straight.to === redirect.firstTarget,
    samePauseProgress:
      typeof straight.pauseAtProgress === 'number' && typeof redirect.pauseAtProgress === 'number'
        ? Math.abs(straight.pauseAtProgress - redirect.pauseAtProgress) < 1e-9
        : null,
    sameOriginPosition: positionGap <= 0.01,
    sameOriginQuaternion: angleGap <= 0.5,
    sameTuningValues,
    sameRevision,
    originPositionGap: num(positionGap, 12),
    originAngleGapDeg: num(angleGap, 9),
    pauseAtProgress: [num(straight.pauseAtProgress, 9), num(redirect.pauseAtProgress, 9)],
    revision: [tuningA?.revision ?? null, tuningB?.revision ?? null],
  };

  if (!fairness.sameOriginId) {
    fail('P-04', `两条条件的起点不是同一条腿：${straight.from} vs ${redirect.from}`);
  }
  if (!fairness.sameFirstTarget) {
    fail(
      'P-04',
      `改道条件的第一目标与直飞目标不同：${redirect.firstTarget} vs ${straight.to}（比较不公平）`,
    );
  }
  if (fairness.samePauseProgress === false) {
    fail(
      'P-04',
      `两次中断不在同一进度：${straight.pauseAtProgress} vs ${redirect.pauseAtProgress}`,
    );
  } else if (fairness.samePauseProgress === null) {
    note('P-04', '样本里没有 pauseAtProgress，中断点是否同源无法确认（旧样本才有这个字段）');
  }
  if (!sameTuningValues) fail('P-04', '两条条件的有效参数（values）不同：对照不同源');
  if (!sameRevision) fail('P-04', '两条条件的参数 revision 不同：对照不同源');

  return {
    straight: { legs: legsA, continuity: a, arrivalSnapDeg: num(lastA.arrivalSnapDeg, 9) },
    redirect: { legs: legsB, continuity: b, arrivalSnapDeg: num(lastB.arrivalSnapDeg, 9) },
    startGap: { position: num(positionGap, 12), angleDeg: num(angleGap, 9) },
    fairness,
  };
}

/* ---------------------------------------------------------------- P-03/05 */

function checkLifecycle(shot) {
  if (shot.afterStop.atStop !== shot.afterStop.later) {
    fail('P-03', `停止后样本仍在增长：${shot.afterStop.atStop} → ${shot.afterStop.later}`);
  }
  if (!(shot.restarted <= 2)) {
    fail('P-03', `重开采样没有从 0 开始：首帧前已有 ${shot.restarted} 帧`);
  }
  return { afterStop: shot.afterStop, restarted: shot.restarted };
}

function checkAdjacent(shot) {
  const legs = legSequence(shot.samples).map((item) => item.leg);
  if (!legs.some((leg) => leg.endsWith('→courage→rail'))) {
    fail('P-05', `没有采到终点为 courage 的 rail 段：${legs.join(' | ')}`);
  }
  return { legs, continuity: continuity(shot.samples) };
}

/* -------------------------------------------------------------------- 主 */

async function main() {
  const shots = await loadShots();
  const loadShot = (name) => {
    const shot = shots.get(name);
    if (!shot) fail(name, `报告里缺 ${name} 的样本`);
    return shot ?? null;
  };

  const p01 = await loadShot('P-01-reverse-08');
  if (p01) {
    const data = checkReverse08(p01);
    rows.push({ shot: 'P-01-reverse-08', ...data });
    console.log(`[M01C3-POSE]${JSON.stringify({ shot: 'P-01-reverse-08', ...data })}`);
  }

  const p02 = await loadShot('P-02-pause-redirect-09');
  if (p02) {
    const data = checkPauseRedirect(p02, 'P-02');
    rows.push({ shot: 'P-02-pause-redirect-09', ...data });
    console.log(`[M01C3-POSE]${JSON.stringify({ shot: 'P-02-pause-redirect-09', ...data })}`);
  }

  const p03 = await loadShot('P-03-lifecycle');
  if (p03) {
    const data = checkLifecycle(p03);
    rows.push({ shot: 'P-03-lifecycle', ...data });
    console.log(`[M01C3-POSE]${JSON.stringify({ shot: 'P-03-lifecycle', ...data })}`);
  }

  const p04a = await loadShot('P-04a-straight');
  const p04b = await loadShot('P-04b-redirect');
  if (p04a && p04b) {
    const data = checkRedirectComparison(p04a, p04b);
    const b = checkPauseRedirect(p04b, 'P-04b');
    rows.push({ shot: 'P-04', ...data });
    console.log(`[M01C3-POSE]${JSON.stringify({ shot: 'P-04', ...data })}`);
    rows.push({ shot: 'P-04b-pause', ...b });
    console.log(
      `[M01C3-POSE]${JSON.stringify({
        shot: 'P-04b-pause',
        frozen: b.frozen,
        resume: b.resume,
        final: b.final,
      })}`,
    );
  }

  const p05 = await loadShot('P-05-adjacent');
  if (p05) {
    const data = checkAdjacent(p05);
    rows.push({ shot: 'P-05-adjacent', ...data });
    console.log(`[M01C3-POSE]${JSON.stringify({ shot: 'P-05-adjacent', ...data })}`);
  }

  // 统一一条「异常快帧」观察：所有带连续性统计的镜头都过一遍同一口径，
  // 不在每个 check 里各写一份（否则阈值迟早会分叉）。
  for (const row of rows) {
    const cont = row.continuity;
    if (!cont || !(cont.medianStep > 0)) continue;
    const ratio = cont.maxStep / cont.medianStep;
    if (ratio > 8) {
      note(
        row.shot,
        `单帧位移 ${cont.maxStep} = 中位步长 ${cont.medianStep} 的 ${ratio.toFixed(1)} 倍；` +
          '与 camera-node-jump.test.ts 记录的「多节点航段未切段」同一缺陷',
      );
    }
  }

  /**
   * 采样 ↔ 引擎的同步检查（A08）。
   *
   * 采样跑在 `requestAnimationFrame` 里，引擎也跑在 rAF 里，但**两条队列不同序**：
   * 一次采样可能夹在两帧之间，也可能跳过一帧。光看「采样序号」分不清
   * 「同一帧被采了两次」与「引擎真的少推进了一帧」，所以样本里带上了
   * 舞台自己的帧序号（`frameIndex`），这里直接对它判。
   *
   * 判据：不得重复（同一 `frameIndex` 出现两次），漏帧允许（浏览器掉帧是事实），
   * 但漏帧的比例要如实记下来——否则「速度 / 角速度」的读数会被静默拉粗。
   */
  function samplingSync(samples) {
    const indexes = samples
      .map((sample) => sample.frameIndex)
      .filter((value) => typeof value === 'number');

    if (indexes.length < 2) {
      return { ok: false, reason: '样本不足', samples: samples.length, indexed: indexes.length };
    }

    let duplicates = 0;
    let gaps = 0;
    let maxGap = 0;
    const seen = new Set();

    for (let index = 0; index < indexes.length; index += 1) {
      const current = indexes[index];
      if (seen.has(current)) duplicates += 1;
      seen.add(current);
      if (index === 0) continue;
      const step = current - indexes[index - 1];
      if (step <= 0) duplicates += 1;
      else if (step > 1) {
        gaps += 1;
        maxGap = Math.max(maxGap, step);
      }
    }

    const span = indexes[indexes.length - 1] - indexes[0] + 1;
    return {
      ok: duplicates === 0,
      samples: samples.length,
      engineFrames: span,
      coverage: Number((samples.length / Math.max(1, span)).toFixed(4)),
      duplicates,
      gaps,
      maxGap,
    };
  }

  const rel = (target) => path.relative(ROOT, target).split(path.sep).join('/');

  // —— A08：采集状态与行为状态必须分开 ——
  //
  // 旧写法只有一个 `verdict`：采集到 5 个镜头就写成「五组全部通过」。
  // 那是把「我拿到了数据」说成「产品没问题」，两件事没有关系。
  // 「采集完整」判的是**原始样本**到齐没有，不是「算出了几行」：
  // 一行可能合并两个镜头（P-04 同时用到 P-04a 与 P-04b），按行名判会假报缺失。
  const expectedShots = [
    'P-01-reverse-08',
    'P-02-pause-redirect-09',
    'P-03-lifecycle',
    'P-04a-straight',
    'P-04b-redirect',
    'P-05-adjacent',
  ];
  const collected = [...shots.keys()];
  const missing = expectedShots.filter((shot) => !collected.includes(shot));
  // 每个到齐的样本都必须真的被算过一遍，否则「采到了但没用」也是不完整。
  const unanalyzed = expectedShots.filter(
    (shot) => !rows.some((row) => row.shot === shot || row.shot === 'P-04'),
  );
  const syncRows = [...shots.entries()]
    .filter(([, payload]) => Array.isArray(payload?.samples))
    .map(([name, payload]) => ({ shot: name, sync: samplingSync(payload.samples) }));
  const sync = Object.fromEntries(syncRows.map((entry) => [entry.shot, entry.sync]));
  const syncBroken = Object.entries(sync)
    .filter(([, value]) => value && value.ok === false)
    .map(([shot]) => shot);

  const collectionStatus = {
    ok: missing.length === 0 && syncBroken.length === 0 && unanalyzed.length === 0,
    expected: expectedShots,
    collected,
    missing,
    unanalyzed,
    samplingSync: sync,
    samplingBroken: syncBroken,
  };

  const behaviorStatus = {
    ok: failures.length === 0,
    failures,
    findings,
  };

  const report = {
    generatedAt: new Date().toISOString(),
    // 只写相对仓库根的路径：证据要入库，绝对路径等于把本机目录结构带上。
    source: rel(RESULTS),
    samples: rel(DIR),
    constants: {
      omegaDegPerSec: num(OMEGA_DEG, 9),
      epsSnapRad: EPS_SNAP_RAD,
      epsSnapDeg: num(EPS_SNAP_DEG, 12),
      /**
       * 单帧位移判据（与 `camera-node-jump.test.ts` 同一口径）：
       * 相邻航段的实测地板是 6.66，所以**超过 8** 才算异常快帧。
       */
      stepRatioLimit: 8,
    },
    rows,
    collectionStatus,
    behaviorStatus,
    /**
     * 总状态：
     * - `INCOMPLETE`：采集没跑全 / 采样与引擎不同步 ⇒ **不能**据此判产品；
     * - `FAIL`：采集完整，但产品行为有失败项；
     * - `PASS`：采集完整且行为无失败项。
     */
    verdict: !collectionStatus.ok ? 'INCOMPLETE' : behaviorStatus.ok ? 'PASS' : 'FAIL',
  };

  await writeFile(REPORT, JSON.stringify(report, null, 2), 'utf8');
  console.log(
    `[M01C3-POSE]${JSON.stringify({
      report: rel(REPORT),
      verdict: report.verdict,
      collectionStatus,
      behaviorStatus,
    })}`,
  );

  // 退出码分开：2 = 采集不完整（证据不可用），1 = 行为失败（证据可用）。
  if (!collectionStatus.ok) process.exit(2);
  if (!behaviorStatus.ok) process.exit(1);
}

await main();
