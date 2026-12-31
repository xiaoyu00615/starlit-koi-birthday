import { Vector3, type Quaternion } from 'three';

/**
 * G19 入场序列（用户 2026-12-30 23:08 CST）：
 * 「开始的时候要在没有这个完整的展示，是空的星空，然后点击
 * 开始，向前移动相机镜头，然后第一个节点渐渐进入视野到达
 * 第一个节点可以时间长一些，但是要有一些设计的感觉」
 *
 * 设计（一句话画面）：开始只有空星空背景星尘 + 文案/开始
 * 按钮，七星与主线隐藏不剧透；点击后相机真实向前 dolly-in
 * （平移而非变焦），第一颗星从远处暗处渐亮、渐大、滑入画面
 * 中心，主线自首星起逐段生长，抵达 01 停靠位。
 *
 * 参考（只借思想/公式，零新依赖、无第三方代码复制）：
 * - Cinematic push-in / dolly-in：相机沿视线轴真实平移靠近
 *   主体、FOV 基本固定，缓入缓出，慢推约 4–8s（threejs-previz
 *   camera-moves 目录 push-in 条目；电影运镜通识）。真实平移
 *   带来前景/背景相对滑动的视差，这是变焦做不到的纵深感。
 * - Reveal：主体先藏在暗处/画外，靠相机运动与显隐渐变进入
 *   视野，而不是一开始就完整展示。
 * - 时间剖面用 CSS cubic-bezier 缓动（W3C CSS Easing
 *   Functions Level 1 §2.2）：P0=(0,0)、P3=(1,1)，取
 *   y1=0、y2=1 使两端速度为零（出发/抵达无阶跃），
 *   x1=0.46、x2=0.38 使前段蓄势、中段推进（峰值比约 2.2）、末段长减速
 *   落位——「时间长一些」但不等待、不冲刺。
 * - 空间路径用三次贝塞尔（控制点沿出发/抵达朝向拉出）：
 *   相机带一点侧向与高度弧线滑入停靠位，边飞边转，开始与
 *   点击时都不突然瞄向目标。
 */

export type EntrySequenceSettings = {
  /** 入场时长（秒，6–9 可调，默认 8.4）。 */
  durationSeconds: number;
  /** 入场起点距停靠位的后退距离（u，沿路线切向反向）。 */
  dollyDistance: number;
  /** 起点抬高（u）。 */
  rise: number;
  /** 起点侧向偏移（u，沿路线右侧）。 */
  lateral: number;
};

export const G19_ENTRY_DEFAULT: EntrySequenceSettings = {
  durationSeconds: 8.4,
  dollyDistance: 44,
  rise: 11,
  lateral: 9,
};

/**
 * G20 入场前移修正（用户 2026-12-31 线上反馈：「开始的那段
 * 我有点感觉不出来是向前，感觉有点向后跑」）：时长略收
 * （7.6s，少漂移感）、侧移/抬高减小（视线更正对首星方向，
 * 前进轴与视线轴更一致，光流膨胀中心落在画面中心附近）。
 */
export const G20_ENTRY_DEFAULT: EntrySequenceSettings = {
  durationSeconds: 7.6,
  dollyDistance: 42,
  rise: 7,
  lateral: 5,
};

export const G19_ENTRY_LIMITS = {
  minDurationSeconds: 6,
  maxDurationSeconds: 9,
  minDollyDistance: 28,
  maxDollyDistance: 64,
} as const;

export function normalizeEntrySettings(
  settings: Partial<EntrySequenceSettings> | undefined,
): EntrySequenceSettings {
  const base = { ...G19_ENTRY_DEFAULT, ...(settings ?? {}) };
  const clamp = (value: number, low: number, high: number) => (
    Number.isFinite(value) ? Math.min(high, Math.max(low, value)) : low
  );
  return {
    durationSeconds: clamp(
      base.durationSeconds,
      G19_ENTRY_LIMITS.minDurationSeconds,
      G19_ENTRY_LIMITS.maxDurationSeconds,
    ),
    dollyDistance: clamp(
      base.dollyDistance,
      G19_ENTRY_LIMITS.minDollyDistance,
      G19_ENTRY_LIMITS.maxDollyDistance,
    ),
    rise: clamp(base.rise, 0, 24),
    lateral: clamp(base.lateral, -20, 20),
  };
}

/** 入场时间贝塞尔形状（x1/y1/x2/y2，y1=0/y2=1 两端速度为零）。 */
export const G19_ENTRY_BEZIER = { x1: 0.46, y1: 0, x2: 0.38, y2: 1 } as const;

function bezierComponent(p1: number, p2: number, t: number): number {
  const u = 1 - t;
  return 3 * u * u * t * p1 + 3 * u * t * t * p2 + t * t * t;
}

function bezierDerivative(p1: number, p2: number, t: number): number {
  const u = 1 - t;
  return 3 * u * u * p1 + 6 * u * t * (p2 - p1) + 3 * t * t * (1 - p2);
}

/**
 * cubic-bezier 缓动求值：给定归一化时间 τ，解 X(t)=τ（二分，
 * X 单调）后返回 Y(t) 与导数 dY/dτ=Y′(t)/X′(t)（速度因子）。
 */
/**
 * G20 入场时间贝塞尔：x1 前移（0.46→0.28）让出发更早动起来，
 * 不再前段长时间近静止漂移（静止+星尘漂移正是「向后跑」
 * 的一部分）；x2 后移（0.38→0.55）峰值更平、末段减速更长。
 */
export const G20_ENTRY_BEZIER = { x1: 0.28, y1: 0, x2: 0.55, y2: 1 } as const;

export function entryEasing(
  tau: number,
  variant: 'g19' | 'g20' = 'g19',
): { weight: number; derivative: number } {
  const x = Math.min(1, Math.max(0, tau));
  if (x <= 0) return { weight: 0, derivative: 0 };
  if (x >= 1) return { weight: 1, derivative: 0 };
  const { x1, y1, x2, y2 } = variant === 'g20' ? G20_ENTRY_BEZIER : G19_ENTRY_BEZIER;
  let lo = 0;
  let hi = 1;
  let t = x;
  for (let iteration = 0; iteration < 40; iteration += 1) {
    t = (lo + hi) / 2;
    if (bezierComponent(x1, x2, t) < x) lo = t;
    else hi = t;
  }
  const dx = Math.max(1e-9, bezierDerivative(x1, x2, t));
  return {
    weight: bezierComponent(y1, y2, t),
    derivative: bezierDerivative(y1, y2, t) / dx,
  };
}

function smootherstep(u: number): number {
  const x = Math.min(1, Math.max(0, u));
  return x * x * x * (x * (x * 6 - 15) + 10);
}

/**
 * 入场显现编排（纯函数，舞台与测试共用同一口径）：
 * - firstStar：首星显现 0–1（暗到亮/小到大/光晕渐强共用）；
 * - line：主线生长进度 0–1（全线口径，入场只长到首段约
 *   1/6 处，邀请继续而不是剧透全图）；
 * - copyFade：入场文案剩余不透明度（点击后先淡出）；
 * - fovDeltaDeg：FOV 呼吸增宽（中段最宽、抵达回落，≤+3.5°，
 *   克制版 dolly 呼吸，不做 vertigo 式夸张）。
 */
export function entryRevealAt(
  tau: number,
  variant: 'g19' | 'g20' = 'g19',
): {
  firstStar: number;
  line: number;
  copyFade: number;
  fovDeltaDeg: number;
} {
  const x = Math.min(1, Math.max(0, tau));
  const { weight } = entryEasing(x, variant);
  if (variant === 'g20') {
    // G20 前移感：首星更早出现并全程迎面变大（reveal 起点
    // weight 0.24→0.06）；FOV 改微收窄（−2.5°，push-in 放大
    // 感）而非增宽——增宽等于变焦缩小，正是「向后退」的
    // 视觉信号之一。光流参考：向前运动时画面绕膨胀中心
    // (focus of expansion) 径向扩张、迎面物体变大。
    return {
      firstStar: smootherstep((weight - 0.06) / 0.9),
      line: (1 / 6) * smootherstep((weight - 0.2) / 0.76),
      copyFade: 1 - smootherstep(x / 0.22),
      fovDeltaDeg: -2.5 * Math.sin(Math.PI * Math.min(1, Math.max(0, weight))) ** 1.5,
    };
  }
  return {
    firstStar: smootherstep((weight - 0.24) / 0.74),
    line: (1 / 6) * smootherstep((weight - 0.34) / 0.62),
    copyFade: 1 - smootherstep(x / 0.22),
    fovDeltaDeg: 3.5 * Math.sin(Math.PI * Math.min(1, Math.max(0, weight))) ** 1.5,
  };
}

export type EntrySequencePlan = {
  duration: number;
  startPosition: Vector3;
  endPosition: Vector3;
  startQuaternion: Quaternion;
  endQuaternion: Quaternion;
  /** 路径长度（u，数值积分）。 */
  pathLength: number;
  peakSpeed: number;
  peakOmegaDeg: number;
  poseAt: (elapsed: number, position: Vector3, quaternion: Quaternion) => void;
  stateAt: (elapsed: number) => {
    speed: number;
    accel: number;
    angularVelocity: Vector3;
    angularAccel: Vector3;
    progress: number;
    /** 距离进度权重（贝塞尔缓动输出 0–1）。 */
    weight: number;
  };
};

/**
 * 入场 dolly 计划：空间三次贝塞尔 + 时间 cubic-bezier 缓动 +
 * 朝向 slerp（转头权重略滞后于位移，先动起来再慢慢看向
 * 首星，边飞边转）。端点位姿精确、端点速度为零。
 */
export function planEntrySequence(input: {
  startPosition: Vector3;
  startQuaternion: Quaternion;
  endPosition: Vector3;
  endQuaternion: Quaternion;
  durationSeconds: number;
  /** G20 前移修正缓动（缺省 g19 原形，旧候选行为不变）。 */
  variant?: 'g19' | 'g20';
}): EntrySequencePlan {
  const variant = input.variant ?? 'g19';
  const duration = Math.max(0.1, input.durationSeconds);
  const start = input.startPosition.clone();
  const end = input.endPosition.clone();
  const startForward = new Vector3(0, 0, -1).applyQuaternion(input.startQuaternion).normalize();
  const endForward = new Vector3(0, 0, -1).applyQuaternion(input.endQuaternion).normalize();
  const chord = start.distanceTo(end);
  // 控制点沿两端朝向拉出：出发沿当前视线前推，抵达沿停靠
  // 视线反向收线，路径带一点弧度但不绕圈、不抄近道横切。
  const control1 = start.clone().addScaledVector(startForward, chord * 0.36);
  const control2 = end.clone().addScaledVector(endForward, -chord * 0.3);

  const pointAtWeight = (w: number, out: Vector3): Vector3 => {
    const u = 1 - w;
    return out.set(0, 0, 0)
      .addScaledVector(start, u * u * u)
      .addScaledVector(control1, 3 * u * u * w)
      .addScaledVector(control2, 3 * u * w * w)
      .addScaledVector(end, w * w * w);
  };
  const derivAtWeight = (w: number, out: Vector3): Vector3 => {
    const u = 1 - w;
    return out.set(0, 0, 0)
      .addScaledVector(control1.clone().sub(start), 3 * u * u)
      .addScaledVector(control2.clone().sub(control1), 6 * u * w)
      .addScaledVector(end.clone().sub(control2), 3 * w * w);
  };

  // 路径长与峰值速度数值采样（规划期一次，播放期零分配近似）。
  let pathLength = 0;
  let peakSpeed = 0;
  const probe = new Vector3();
  const previous = pointAtWeight(0, new Vector3());
  const angle = input.startQuaternion.angleTo(input.endQuaternion);
  for (let i = 1; i <= 400; i += 1) {
    const tau = i / 400;
    const { weight, derivative } = entryEasing(tau, variant);
    pointAtWeight(weight, probe);
    pathLength += probe.distanceTo(previous);
    previous.copy(probe);
    const spatial = derivAtWeight(weight, new Vector3()).length();
    peakSpeed = Math.max(peakSpeed, (spatial * derivative) / duration);
  }
  // 转头权重 smootherstep 峰值导数 1.875，摊在 0.86 的窗口上。
  const peakOmegaDeg = ((angle * 1.875) / (duration * 0.86)) * (180 / Math.PI);

  const axis = (() => {
    const dq = input.endQuaternion.clone()
      .multiply(input.startQuaternion.clone().invert());
    if (dq.w < 0) { dq.x *= -1; dq.y *= -1; dq.z *= -1; dq.w *= -1; }
    const s = Math.sqrt(Math.max(0, 1 - dq.w * dq.w));
    return s > 1e-9
      ? new Vector3(dq.x / s, dq.y / s, dq.z / s)
      : new Vector3(0, 1, 0);
  })();

  const lookWeightAt = (tau: number) => smootherstep((tau - 0.07) / 0.86);
  const lookDerivAt = (tau: number) => {
    const x = Math.min(1, Math.max(0, (tau - 0.07) / 0.86));
    return (30 * x * x * (1 - x) * (1 - x)) / 0.86;
  };

  return {
    duration,
    startPosition: start.clone(),
    endPosition: end.clone(),
    startQuaternion: input.startQuaternion.clone(),
    endQuaternion: input.endQuaternion.clone(),
    pathLength,
    peakSpeed,
    peakOmegaDeg,
    poseAt: (elapsed, position, quaternion) => {
      const tau = Math.min(1, Math.max(0, elapsed / duration));
      const { weight } = entryEasing(tau, variant);
      pointAtWeight(weight, position);
      quaternion.copy(input.startQuaternion)
        .slerp(input.endQuaternion, lookWeightAt(tau));
    },
    stateAt: (elapsed) => {
      const tau = Math.min(1, Math.max(0, elapsed / duration));
      const { weight, derivative } = entryEasing(tau, variant);
      const spatial = derivAtWeight(weight, new Vector3()).length();
      const speed = (spatial * derivative) / duration;
      // 加速度数值差分（状态量测用，播放不依赖它积分）。
      const h = 1 / 240;
      const speedAt = (t: number) => {
        const eased = entryEasing(Math.min(1, Math.max(0, t)), variant);
        return (derivAtWeight(eased.weight, new Vector3()).length() * eased.derivative)
          / duration;
      };
      const accel = tau <= 0 || tau >= 1
        ? 0
        : (speedAt(tau + h) - speedAt(tau - h)) / (2 * h * duration);
      const omega = (angle * lookDerivAt(tau)) / duration;
      const alphaH = 1 / 240;
      const alpha = tau <= 0 || tau >= 1
        ? 0
        : (angle * (lookDerivAt(tau + alphaH) - lookDerivAt(tau - alphaH)))
          / (2 * alphaH * duration * duration);
      return {
        speed,
        accel,
        angularVelocity: axis.clone().multiplyScalar(omega),
        angularAccel: axis.clone().multiplyScalar(alpha),
        progress: tau,
        weight,
      };
    },
  };
}
