/**
 * 从 docs/evidence/m01-r12/evidence.json 的逐帧采样算出本轮要报的数值。
 *
 * 与 R1.1 的口径一致且更严格：
 * - 时间步长用 progress 反推（engineDt = Δprogress × 该段总时长），不用采样间隔；
 *   headless 录制时采样间隔会抖到 11～171ms，拿它归一化会把「掉一帧」读成「瞬移」。
 * - 位姿是**实际渲染摄像机**的（含 CameraRig 呼吸与指针视差），不是 CameraMotion
 *   的理想输出。
 * - 本轮新增：把**入场段**也切成一段（railU 全程为 null），单独算
 *   「到可见引导线的距离」与峰值速度——旧实现这一段是零长度假轨段。
 *
 * 用法：node scripts/m01r12-metrics.mjs
 * 产出：docs/evidence/m01-r12/metrics.json
 */
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';

const FILE = path.resolve('docs/evidence/m01-r12/evidence.json');
const OUT = path.resolve('docs/evidence/m01-r12/metrics.json');

const FRAME_60 = 1000 / 60;
const HITCH_MS = 60;

const round = (value, digits = 3) => (value == null ? null : Number(value.toFixed(digits)));
const quantile = (sorted, ratio) => {
  if (sorted.length === 0) return null;
  const index = Math.min(sorted.length - 1, Math.max(0, Math.round((sorted.length - 1) * ratio)));
  return sorted[index];
};
const stats = (values) => {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  return {
    count: sorted.length,
    min: round(sorted[0], 2),
    mean: round(sorted.reduce((sum, value) => sum + value, 0) / sorted.length, 2),
    p50: round(quantile(sorted, 0.5), 2),
    p95: round(quantile(sorted, 0.95), 2),
    max: round(sorted[sorted.length - 1], 2),
  };
};

const angleBetween = (a, b) => {
  const dot = Math.abs(a[0] * b[0] + a[1] * b[1] + a[2] * b[2] + a[3] * b[3]);
  return 2 * Math.acos(Math.min(1, dot));
};
const distance = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);

/**
 * 由「剩余时间 / 剩余进度」反推这一段的总时长。
 *
 * 已经抵达、只剩揭晓倒计时的那些帧（progress 恒为 1）没有剩余行程可除，
 * 上一版这里除到 1e-6 上，算出 522500000ms 这种数字。这类段返回 null，
 * 逐帧步长退回用采样时间戳。
 */
const legDurationMs = (sample) => {
  const span = 1 - sample.progress;
  if (span < 1e-3) return null;
  const estimate = (sample.remaining * 1000) / span;
  return Number.isFinite(estimate) && estimate > 0 && estimate < 120_000 ? estimate : null;
};

/** 一帧的引擎步长：优先用 progress 反推，站住不动的帧退回采样时间戳。 */
const frameDtMs = (previous, current, durationMs) => {
  const span = current.progress - previous.progress;
  if (durationMs && span > 1e-9) return Math.max(1, span * durationMs);
  return Math.max(1, current.t - previous.t);
};

/** 点到入场引导线的距离（直线投影）。 */
function distanceToEntry(entry, position) {
  const [fx, fy, fz] = entry.from;
  const [tx, ty, tz] = entry.to;
  const length = Math.hypot(tx - fx, ty - fy, tz - fz) || 1;
  const dx = (tx - fx) / length;
  const dy = (ty - fy) / length;
  const dz = (tz - fz) / length;
  const projected = Math.max(
    0,
    Math.min(
      length,
      (position[0] - fx) * dx + (position[1] - fy) * dy + (position[2] - fz) * dz,
    ),
  );
  return Math.hypot(
    position[0] - (fx + dx * projected),
    position[1] - (fy + dy * projected),
    position[2] - (fz + dz * projected),
  );
}

/**
 * 切段：progress 回落（换了一段）或 railU 出现 / 消失（入场 ↔ 主轨）都算新的一段。
 * 注意入场段的 railU 恒为 null，不能像 R1.1 那样直接跳过。
 */
function splitLegs(samples) {
  const legs = [];
  let current = null;

  for (const sample of samples) {
    const kind = sample.railU == null ? 'entry' : 'rail';
    const reset =
      current === null ||
      current.kind !== kind ||
      sample.progress + 1e-6 < current.lastProgress;

    if (reset) {
      current = { kind, samples: [], lastProgress: 0 };
      legs.push(current);
    }
    current.samples.push(sample);
    current.lastProgress = sample.progress;
  }

  return legs;
}

function legMetrics(leg, index, entry) {
  const samples = leg.samples;
  const durationMs = legDurationMs(samples[0]);

  const speed = [];
  const engineDt = [];
  const turnPerFrame = [];
  const turnRate = [];
  const entryDistances = [];
  const railOffsets = [];

  for (let i = 1; i < samples.length; i += 1) {
    const previous = samples[i - 1];
    const current = samples[i];
    const step = distance(previous.position, current.position);
    const turn = angleBetween(previous.quaternion, current.quaternion);

    if (leg.kind === 'entry' && entry) {
      entryDistances.push(distanceToEntry(entry, current.position));
    }
    if (leg.kind === 'rail' && current.railOffset != null) {
      railOffsets.push(current.railOffset);
    }

    if (current.paused || previous.paused) continue;

    const dt = frameDtMs(previous, current, durationMs);
    engineDt.push(dt);
    speed.push(step / (dt / 1000));
    turnPerFrame.push(((turn * 180) / Math.PI) * (FRAME_60 / dt));
    turnRate.push(((turn * 180) / Math.PI) / (dt / 1000));
  }

  const last = samples[samples.length - 1];

  return {
    index,
    kind: leg.kind,
    frames: samples.length,
    durationMs: round(durationMs, 0),
    progressSpan: round(last.progress - samples[0].progress, 4),
    fromRailU: leg.kind === 'rail' ? round(samples[0].railU, 4) : null,
    toRailU: leg.kind === 'rail' ? round(last.railU, 4) : null,
    reachedProgress: round(last.progress, 4),
    engineDtMs: stats(engineDt),
    hitches: engineDt.filter((dt) => dt > HITCH_MS).length,
    speedUnitsPerSecond: stats(speed),
    turnDegPerFrame60: stats(turnPerFrame),
    turnRateDegPerSecond: stats(turnRate),
    entryDistance: leg.kind === 'entry' ? stats(entryDistances) : null,
    railOffset: leg.kind === 'rail' ? stats(railOffsets) : null,
    /** 抵达瞬间的贴轨距离（这一段最后一帧）。 */
    railOffsetAtEnd: leg.kind === 'rail' ? round(last.railOffset, 3) : null,
  };
}

const main = async () => {
  const evidence = JSON.parse(await readFile(FILE, 'utf8'));
  const samples = evidence.trajectory ?? [];
  if (samples.length < 2) throw new Error('证据里没有足够的轨迹采样');

  const entry = evidence.orbit?.entry ?? null;
  const tuning = evidence.orbit?.tuning ?? null;
  const legs = splitLegs(samples).map((leg, index) => legMetrics(leg, index, entry));

  const overallSpeed = [];
  const overallTurn = [];
  for (const leg of splitLegs(samples)) {
    const durationMs = legDurationMs(leg.samples[0]);
    for (let i = 1; i < leg.samples.length; i += 1) {
      const previous = leg.samples[i - 1];
      const current = leg.samples[i];
      if (current.paused || previous.paused) continue;
      const dt = frameDtMs(previous, current, durationMs);
      overallSpeed.push(distance(previous.position, current.position) / (dt / 1000));
      overallTurn.push(((angleBetween(previous.quaternion, current.quaternion) * 180) / Math.PI) * (FRAME_60 / dt));
    }
  }

  const railLegs = legs.filter((leg) => leg.kind === 'rail');
  const entryLeg = legs.find((leg) => leg.kind === 'entry') ?? null;

  const overview = {
    generatedAt: new Date().toISOString(),
    source: path.relative(process.cwd(), FILE),
    samples: samples.length,
    spanMs: samples[samples.length - 1].t - samples[0].t,
    legs: legs.length,
    speed: {
      measuredPeak: stats(overallSpeed),
      perLegPeak: legs.map((leg) => ({ index: leg.index, kind: leg.kind, peak: leg.speedUnitsPerSecond?.max ?? null })),
      declared: tuning
        ? {
            cruiseSpeed: tuning.cruiseSpeed,
            maxMeanSpeed: tuning.maxMeanSpeed,
            /** easeInOutCubic 的导数峰值是 3：瞬时上界 = 3 × 最大平均速度。 */
            instantaneousLimit: round(tuning.maxMeanSpeed * 3, 2),
          }
        : null,
    },
    turn: {
      degPerFrame60: stats(overallTurn),
    },
    railOffset: {
      max: railLegs.length ? Math.max(...railLegs.map((leg) => leg.railOffset?.max ?? 0)) : null,
      min: railLegs.length
        ? Math.min(...railLegs.map((leg) => leg.railOffset?.min ?? Number.POSITIVE_INFINITY))
        : null,
      atArrival: railLegs.map((leg) => ({ index: leg.index, value: leg.railOffsetAtEnd })),
      declaredMaxOffset: evidence.orbit?.maxOffset ?? null,
    },
    entry: entryLeg
      ? {
          frames: entryLeg.frames,
          durationMs: entryLeg.durationMs,
          distanceToLine: entryLeg.entryDistance,
          speedPeak: entryLeg.speedUnitsPerSecond?.max ?? null,
          railU: 'null（入场段没有主轨道参数）',
          length: round(entry?.length ?? null, 3),
        }
      : null,
    ignitionPause: evidence.ignitionPause ?? null,
    ignitionFreeze: evidence.ignitionFreeze ?? null,
    shots: (evidence.shots ?? []).map((shot) => ({
      file: shot.file,
      note: shot.note,
      phase: shot.pose?.phase ?? null,
      progress: shot.pose?.progress ?? null,
      railOffset: shot.pose?.railOffset ?? null,
      entryActive: shot.pose?.entryActive ?? null,
      entryDistance: shot.entryDistance?.distance ?? null,
    })),
    calibrations: (evidence.calibrations ?? []).map((item) => ({
      label: item.label,
      target: item.target,
      actual: item.endProgress,
      error: item.progressError,
      ok: item.ok,
    })),
    legDetail: legs,
  };

  await writeFile(OUT, JSON.stringify(overview, null, 2), 'utf8');

  console.log('[r12] samples', overview.samples, 'legs', legs.length);
  if (overview.speed.declared) {
    console.log(
      '[r12] 峰值速度 实测', overview.speed.measuredPeak.max,
      '| 每段', JSON.stringify(overview.speed.perLegPeak),
      '| 声明 平均上限', overview.speed.declared.maxMeanSpeed,
      '瞬时上界', overview.speed.declared.instantaneousLimit,
    );
  }
  console.log('[r12] 单帧转角 60fps max', overview.turn.degPerFrame60.max, 'deg');
  console.log(
    '[r12] railOffset max', overview.railOffset.max,
    'min', overview.railOffset.min,
    'arrival', JSON.stringify(overview.railOffset.atArrival),
  );
  if (overview.entry) {
    console.log(
      '[r12] 入场段 distanceToLine max', overview.entry.distanceToLine?.max,
      'peakSpeed', overview.entry.speedPeak,
      'duration', overview.entry.durationMs,
    );
  }
  console.log('[r12] 点亮暂停', JSON.stringify(overview.ignitionFreeze));
};

main().catch((error) => {
  console.error('[r12] failed:', error);
  process.exit(1);
});
