import { Vector3, type Quaternion } from 'three';

/**
 * 丝滑规则量测（docs/engine/CAMERA-SMOOTHNESS.md §0 口径）。
 * 对交付位姿采样做向量有限差分，G11/G12 同口径对比共用。
 */

export type PoseSample = { t: number; position: Vector3; quaternion: Quaternion };

export type SmoothnessMetrics = {
  duration: number;
  peakSpeed: number;
  peakAccel: number;
  peakJerk: number;
  peakOmegaDeg: number;
  peakAlphaDeg: number;
  peakAngularJerkDeg: number;
  peakPitchRateDeg: number;
  firstFrameSpeed: number;
  firstFrameOmegaDeg: number;
  lastFrameSpeed: number;
  firstSecond: {
    peakAccel: number;
    peakJerk: number;
    peakOmegaDeg: number;
    peakAlphaDeg: number;
    peakAngularJerkDeg: number;
    speedAt025: number;
    speedAt05: number;
    speedAt1: number;
    distanceAt1: number;
  };
  /** 中段近原地等待（t>0.8s 且距计划抵达 >0.35s，速度 <1u/s）。 */
  midWait: number;
  /** 出发爬升段速度 <1u/s 的时长。 */
  startRampBelow1: number;
};

const DEG = 180 / Math.PI;

export function measureSmoothness(
  samples: readonly PoseSample[],
  planSeconds: number,
): SmoothnessMetrics {
  const vel: Vector3[] = [];
  const omg: Vector3[] = [];
  const pitchRate: number[] = [];
  for (let i = 1; i < samples.length; i += 1) {
    const dt = Math.max(1e-9, samples[i]!.t - samples[i - 1]!.t);
    vel.push(samples[i]!.position.clone().sub(samples[i - 1]!.position).divideScalar(dt));
    const dq = samples[i]!.quaternion.clone()
      .multiply(samples[i - 1]!.quaternion.clone().invert());
    if (dq.w < 0) { dq.x *= -1; dq.y *= -1; dq.z *= -1; dq.w *= -1; }
    const angle = 2 * Math.acos(Math.min(1, dq.w));
    const s = Math.sqrt(Math.max(0, 1 - dq.w * dq.w));
    omg.push(s > 1e-9
      ? new Vector3(dq.x / s, dq.y / s, dq.z / s).multiplyScalar(angle / dt)
      : new Vector3());
    const f0 = new Vector3(0, 0, -1).applyQuaternion(samples[i - 1]!.quaternion);
    const f1 = new Vector3(0, 0, -1).applyQuaternion(samples[i]!.quaternion);
    pitchRate.push(Math.abs(
      Math.asin(Math.max(-1, Math.min(1, f1.y)))
      - Math.asin(Math.max(-1, Math.min(1, f0.y))),
    ) / dt);
  }
  const diff = (arr: Vector3[]): Vector3[] => arr.slice(1).map((v, i) => {
    const dt = Math.max(1e-9, samples[i + 2]!.t - samples[i + 1]!.t);
    return v.clone().sub(arr[i]!).divideScalar(dt);
  });
  const acc = diff(vel);
  const jerk = diff(acc);
  const alpha = diff(omg);
  const angularJerk = diff(alpha);
  const peak = (arr: Vector3[], until = Number.POSITIVE_INFINITY): number => Math.max(
    0,
    ...arr.filter((_, i) => samples[i + 1]!.t <= until).map((v) => v.length()),
  );
  const speedAt = (tt: number): number => {
    let best = 0;
    let bestDelta = Number.POSITIVE_INFINITY;
    vel.forEach((v, i) => {
      const delta = Math.abs(samples[i + 1]!.t - tt);
      if (delta < bestDelta) { bestDelta = delta; best = v.length(); }
    });
    return best;
  };
  const distanceAt = (tt: number): number => {
    const sample = samples.reduce(
      (a, b) => (Math.abs(b.t - tt) < Math.abs(a.t - tt) ? b : a),
      samples[0]!,
    );
    return sample.position.distanceTo(samples[0]!.position);
  };

  let midWait = 0;
  let run = 0;
  let startRampBelow1 = 0;
  vel.forEach((v, i) => {
    const dt = samples[i + 1]!.t - samples[i]!.t;
    const t = samples[i + 1]!.t;
    if (t <= 0.8 && v.length() < 1) startRampBelow1 += dt;
    const inMid = t > 0.8 && t < planSeconds - 0.35;
    run = inMid && v.length() < 1 ? run + dt : 0;
    midWait = Math.max(midWait, run);
  });

  return {
    duration: samples[samples.length - 1]!.t,
    peakSpeed: peak(vel),
    peakAccel: peak(acc),
    peakJerk: peak(jerk),
    peakOmegaDeg: peak(omg) * DEG,
    peakAlphaDeg: peak(alpha) * DEG,
    peakAngularJerkDeg: peak(angularJerk) * DEG,
    peakPitchRateDeg: Math.max(0, ...pitchRate) * DEG,
    firstFrameSpeed: vel[0]?.length() ?? 0,
    firstFrameOmegaDeg: (omg[0]?.length() ?? 0) * DEG,
    lastFrameSpeed: vel[vel.length - 1]?.length() ?? 0,
    firstSecond: {
      peakAccel: peak(acc, 1),
      peakJerk: peak(jerk, 1),
      peakOmegaDeg: peak(omg, 1) * DEG,
      peakAlphaDeg: peak(alpha, 1) * DEG,
      peakAngularJerkDeg: peak(angularJerk, 1) * DEG,
      speedAt025: speedAt(0.25),
      speedAt05: speedAt(0.5),
      speedAt1: speedAt(1),
      distanceAt1: distanceAt(1),
    },
    midWait,
    startRampBelow1,
  };
}

export function median(xs: readonly number[]): number {
  const sorted = xs.slice().sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)] ?? 0;
}
