/**
 * 从 docs/evidence/m01-r11/evidence.json 里的逐帧采样算出运动连续性指标。
 *
 * 两条重要口径：
 *
 * 1) 位姿是「实际渲染摄像机」的，不是 CameraMotion 的理想数学输出——
 *    `StarfieldStage.getPoseSnapshot()` 读的是 this.camera，已包含 CameraRig
 *    的呼吸位移与指针视差，所以这里的位移/转角就是肉眼能看到的那个。
 *
 * 2) 时间步长用 progress 反推，不用采样间隔。采样是独立的 rAF 循环，
 *    在 headless 录制时帧间隔会抖到 11～171ms；拿它去归一化位移，会把
 *    「渲染卡了一帧」误读成「镜头瞬移」。progress = elapsed / duration，
 *    所以 engineDt = Δprogress × 该段总时长，这才是引擎真正走的时长。
 *
 * 用法：node scripts/m01r11-metrics.mjs
 * 产出：docs/evidence/m01-r11/metrics.json
 */
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';

const FILE = path.resolve('docs/evidence/m01-r11/evidence.json');
const OUT = path.resolve('docs/evidence/m01-r11/metrics.json');

const FRAME_60 = 1000 / 60;
/** 单步超过这个时长就记为一次卡顿（渲染掉帧），不计入「瞬移」判据。 */
const HITCH_MS = 60;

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
    min: sorted[0],
    mean: sorted.reduce((sum, value) => sum + value, 0) / sorted.length,
    p50: quantile(sorted, 0.5),
    p95: quantile(sorted, 0.95),
    max: sorted[sorted.length - 1],
  };
};

/** 两个单位四元数之间的旋转角（弧度）。 */
const angleBetween = (a, b) => {
  const dot = Math.abs(a[0] * b[0] + a[1] * b[1] + a[2] * b[2] + a[3] * b[3]);
  return 2 * Math.acos(Math.min(1, dot));
};

const distance = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);

/** 该采样点的「总时长」：remaining 是剩下的秒数，(1 - progress) 是剩下的比例。 */
const legDurationMs = (sample) => (sample.remaining * 1000) / Math.max(1e-6, 1 - sample.progress);

const round = (value, digits = 4) => (value == null ? null : Number(value.toFixed(digits)));

/** 按 progress 回落切段：一旦 progress 变小就说明换了一段轨道。 */
function splitLegs(samples) {
  const legs = [];
  let current = null;

  for (const sample of samples) {
    if (sample.railU == null) continue;
    if (current === null || sample.progress + 1e-6 < current.lastProgress) {
      current = { samples: [], lastProgress: 0 };
      legs.push(current);
    }
    current.samples.push(sample);
    current.lastProgress = sample.progress;
  }

  return legs;
}

function legMetrics(leg, index) {
  const samples = leg.samples;
  const durationMs = legDurationMs(samples[0]);

  const engineDt = [];
  const speed = [];
  const turnDeg = [];
  const turnRate = [];
  const railOffsets = [];
  const railOffsetsAfterJoin = [];
  let teleports = 0;
  let maxTurn = 0;

  for (let i = 1; i < samples.length; i += 1) {
    const previous = samples[i - 1];
    const current = samples[i];
    const deltaProgress = current.progress - previous.progress;
    const step = distance(previous.position, current.position);
    const turn = angleBetween(previous.quaternion, current.quaternion);

    railOffsets.push(current.railOffset ?? 0);
    if (current.progress > 0.5) railOffsetsAfterJoin.push(current.railOffset ?? 0);
    maxTurn = Math.max(maxTurn, turn);

    if (current.paused || previous.paused) continue;

    const dt = Math.max(1, deltaProgress * durationMs);
    engineDt.push(dt);
    speed.push(step / (dt / 1000));
    turnDeg.push((turn * 180) / Math.PI);
    turnRate.push(((turn * 180) / Math.PI) / (dt / 1000));

    if (dt <= HITCH_MS && step / (dt / FRAME_60) > 1) teleports += 1;
  }

  return {
    index,
    frames: samples.length,
    durationMs: round(durationMs, 0),
    fromRailU: round(samples[0].railU, 4),
    toRailU: round(samples[samples.length - 1].railU, 4),
    reachedProgress: round(samples[samples.length - 1].progress, 4),
    engineDtMs: stats(engineDt),
    hitches: engineDt.filter((dt) => dt > HITCH_MS).length,
    speedUnitsPerSecond: stats(speed),
    turnDegPerFrame60: stats(turnDeg.map((value, i) => value * (FRAME_60 / engineDt[i]))),
    turnRateDegPerSecond: stats(turnRate),
    maxTurnDeg: round((maxTurn * 180) / Math.PI, 2),
    railOffsetMax: round(Math.max(...railOffsets), 3),
    railOffsetMaxAfterJoin: round(
      railOffsetsAfterJoin.length > 0 ? Math.max(...railOffsetsAfterJoin) : 0,
      3,
    ),
    teleports,
  };
}

const main = async () => {
  const evidence = JSON.parse(await readFile(FILE, 'utf8'));
  const samples = evidence.trajectory ?? [];

  if (samples.length < 2) {
    throw new Error('证据里没有足够的轨迹采样');
  }

  const legs = splitLegs(samples).map(legMetrics);

  const allDeltas = [];
  for (const leg of splitLegs(samples)) {
    const durationMs = legDurationMs(leg.samples[0]);
    for (let i = 1; i < leg.samples.length; i += 1) {
      const previous = leg.samples[i - 1];
      const current = leg.samples[i];
      if (current.paused || previous.paused) continue;
      allDeltas.push({
        dt: (current.progress - previous.progress) * durationMs,
        step: distance(previous.position, current.position),
        turn: angleBetween(previous.quaternion, current.quaternion),
        speed: legDurationMs(current),
      });
    }
  }

  const overview = {
    generatedAt: new Date().toISOString(),
    source: path.relative(process.cwd(), FILE),
    samples: samples.length,
    spanMs: samples[samples.length - 1].t - samples[0].t,
    samplingIntervalMs: stats(
      samples.slice(1).map((sample, index) => Math.max(1, sample.t - samples[index].t)),
    ),
    legs: legs.length,
    engineDtMs: stats(allDeltas.map((item) => item.dt)),
    hitches: allDeltas.filter((item) => item.dt > HITCH_MS).length,
    speedUnitsPerSecond: stats(allDeltas.map((item) => item.step / (item.dt / 1000))),
    turnDegPerFrame60: stats(
      allDeltas.map((item) => ((item.turn * 180) / Math.PI) * (FRAME_60 / item.dt)),
    ),
    turnRateDegPerSecond: stats(
      allDeltas.map((item) => ((item.turn * 180) / Math.PI) / (item.dt / 1000)),
    ),
    railOffsetMaxAfterJoin: Math.max(...legs.map((leg) => leg.railOffsetMaxAfterJoin)),
    railOffsetMax: Math.max(...legs.map((leg) => leg.railOffsetMax)),
    teleports: legs.reduce((sum, leg) => sum + leg.teleports, 0),
    pauseFreeze: evidence.pauseFreeze,
    pauseCalibrations: evidence.pauseCalibrations,
    legDetail: legs,
  };

  await writeFile(OUT, JSON.stringify(overview, null, 2), 'utf8');

  console.log('[metrics] samples', overview.samples, 'span', round(overview.spanMs / 1000, 2), 's', 'legs', legs.length);
  console.log(
    '[metrics] 采样间隔 p50', round(overview.samplingIntervalMs.p50, 1),
    'ms p95', round(overview.samplingIntervalMs.p95, 1),
    '| 引擎步长 p50', round(overview.engineDtMs.p50, 1),
    'p95', round(overview.engineDtMs.p95, 1),
    'max', round(overview.engineDtMs.max, 1),
    'hitches', overview.hitches,
  );
  console.log(
    '[metrics] 速度 max', round(overview.speedUnitsPerSecond.max, 2),
    '| 角速度 max', round(overview.turnRateDegPerSecond.max, 1), 'deg/s',
    '| 折算 60fps 单帧转角 max', round(overview.turnDegPerFrame60.max, 2), 'deg',
  );
  console.log(
    '[metrics] 贴轨距离 全程 max', round(overview.railOffsetMax, 2),
    '| 接轨窗口之后 max', round(overview.railOffsetMaxAfterJoin, 2),
    '| 瞬移帧', overview.teleports,
  );
  for (const leg of legs) {
    console.log(
      '[metrics] leg', leg.index,
      `u ${leg.fromRailU}→${leg.toRailU}`,
      `duration ${leg.durationMs}ms`,
      `railOffset ${leg.railOffsetMaxAfterJoin}`,
      `speedMax ${round(leg.speedUnitsPerSecond.max, 1)}`,
      `turnPerFrame60Max ${round(leg.turnDegPerFrame60.max, 2)}`,
      `hitches ${leg.hitches}`,
    );
  }
};

main().catch((error) => {
  console.error('[metrics] failed:', error);
  process.exit(1);
});
