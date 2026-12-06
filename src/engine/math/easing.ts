/**
 * 缓动与插值。
 * 全部为纯函数：摄像机速度曲线、UI 过渡权重都从这里取，
 * 保证「加速—匀速—减速」只有一套定义。
 */

export const clamp01 = (value: number): number => (value < 0 ? 0 : value > 1 ? 1 : value);

export const clamp = (value: number, min: number, max: number): number =>
  value < min ? min : value > max ? max : value;

export const lerp = (from: number, to: number, weight: number): number =>
  from + (to - from) * weight;

/** 0→1 的平滑过渡，区间外夹紧。前后一阶导数为 0，适合做「无突变」的权重。 */
export function smoothstep(edge0: number, edge1: number, value: number): number {
  if (edge1 === edge0) {
    return value < edge0 ? 0 : 1;
  }
  const t = clamp01((value - edge0) / (edge1 - edge0));
  return t * t * (3 - 2 * t);
}

/**
 * `easeInOutCubic` 的导数峰值，出现在 t = 0.5。
 *
 * 位移进度 = easeInOutCubic(时间进度)，所以**瞬时速度 = 平均速度 × 导数**，
 * 峰值就是平均速度的 3 倍。任何声称「最大速度」的上界都必须乘上它，
 * 否则写下来的数字只约束了平均值。见 `CAMERA_TUNING.maxMeanSpeed`。
 */
export const EASE_IN_OUT_CUBIC_PEAK_RATE = 3;

/** 三次缓入缓出：两端速度为 0，中段最快，用于位移进度。 */
export function easeInOutCubic(t: number): number {
  const x = clamp01(t);
  return x < 0.5 ? 4 * x * x * x : 1 - (-2 * x + 2) ** 3 / 2;
}

export function easeOutCubic(t: number): number {
  const x = clamp01(t);
  return 1 - (1 - x) ** 3;
}

export function easeInOutQuint(t: number): number {
  const x = clamp01(t);
  return x < 0.5 ? 16 * x ** 5 : 1 - (-2 * x + 2) ** 5 / 2;
}

/** 指数衰减插值：用于「跟随指针」这类与帧率无关的平滑。 */
export function damp(current: number, target: number, lambda: number, delta: number): number {
  // dt 为 NaN 时按 0 处理：这个函数每帧都在跑，一次脏数据不能让平滑状态永久变成 NaN。
  const dt = Number.isFinite(delta) ? Math.max(0, delta) : 0;
  return lerp(current, target, 1 - Math.exp(-lambda * dt));
}

/** 把角度差折到 (-π, π]，避免旋转走远路。 */
export function shortestAngleDelta(from: number, to: number): number {
  const twoPi = Math.PI * 2;
  let delta = (to - from) % twoPi;
  if (delta > Math.PI) {
    delta -= twoPi;
  }
  if (delta <= -Math.PI) {
    delta += twoPi;
  }
  return delta;
}
