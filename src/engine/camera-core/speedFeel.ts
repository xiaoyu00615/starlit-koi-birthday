/**
 * G17 穿梭感/速度感（用户 2026-12-30：「加强穿梭感/速度感」）。
 *
 * 克制组合，全部有量化上限、Lab 可开关对比，不破坏浪漫梦幻：
 *
 * 1. **FOV 随速度呼吸**：速度越高视场越宽，边缘星流加速掠过
 *    （游戏相机惯例：speed-reactive FOV widening sells velocity）。
 *    上限 +6°（55°→61°），变化率 ≤3.5°/s，停靠/终局全景
 *    自动回落到基础 FOV，不改变构图落点。
 * 2. **轻微 banking（压弯）**：转弯时相机向弯内侧倾斜，
 *    倾角 ∝ 侧向加速度 a_lat=v²κ（带符号），上限 5.5°，
 *    变化率 ≤14°/s。只滚转不改视线方向，边飞边转不受影响。
 * 3. **星尘流速**：近景微粒漂移幅度随速度放大，上限 2.2 倍，
 *    让近处星尘「流」起来；不加粒子数、不改亮度，避免雪花噪点。
 *
 * 三者都由真实交付速度/侧向加速度驱动（不是时间动画），
 * 暂停时冻结、改道时连续；reduced-motion 时舞台层整体关闭。
 * 本模块只做纯函数 + 阻尼状态，舞台层负责写入相机/场景。
 */

export type SpeedFeelSettings = {
  fov: boolean;
  banking: boolean;
  dust: boolean;
};

export const G17_SPEED_FEEL_DEFAULT: SpeedFeelSettings = {
  fov: true,
  banking: true,
  dust: true,
};

/** 量化上限（硬封顶，测试锁定）。 */
export const SPEED_FEEL_LIMITS = {
  /** FOV 最大增宽（度）。 */
  maxFovDeltaDeg: 6,
  /** FOV 变化率上限（度/秒）。 */
  maxFovRateDegPerSec: 3.5,
  /** banking 最大倾角（度）。 */
  maxBankDeg: 5.5,
  /** banking 变化率上限（度/秒）。 */
  maxBankRateDegPerSec: 14,
  /** 星尘漂移倍率上限。 */
  maxDustFlow: 2.2,
  /** 速度归一化参考下限（u/s）：峰值更低的短段也按此归一，避免短段 FOV 乱跳。 */
  minPeakReference: 8,
} as const;

function clamp(value: number, low: number, high: number): number {
  return Math.min(high, Math.max(low, value));
}

function smootherstep(u: number): number {
  const x = clamp(u, 0, 1);
  return x * x * x * (x * (x * 6 - 15) + 10);
}

/** 速度归一化 0–1：相对本段峰值（下限封底），smootherstep 整形。 */
export function speedNorm(speed: number, peakSpeed: number): number {
  const reference = Math.max(SPEED_FEEL_LIMITS.minPeakReference, peakSpeed);
  return smootherstep(clamp(speed / reference, 0, 1));
}

/** FOV 增宽目标（度，0–6）：速度达峰时最宽，出发/抵达回落。 */
export function fovDeltaTargetDeg(speed: number, peakSpeed: number): number {
  return SPEED_FEEL_LIMITS.maxFovDeltaDeg * speedNorm(speed, peakSpeed);
}

/**
 * banking 目标倾角（度，带符号，正 = 向右压弯）。
 * signedLateralAccel > 0 表示弯心在右侧（向右转），相机向右倾。
 * 倾角 = atan(a_lat / g_eff) 的克制版：a_lat=4.9（侧向预算满）
 * 时约 5.5° 封顶；小侧向加速度近线性、不抖。
 */
export function bankingTargetDeg(signedLateralAccel: number): number {
  const raw = Math.atan(signedLateralAccel / 9.8) * (180 / Math.PI) * 0.42;
  return clamp(raw, -SPEED_FEEL_LIMITS.maxBankDeg, SPEED_FEEL_LIMITS.maxBankDeg);
}

/** 星尘漂移倍率目标（1–2.2）。 */
export function dustFlowTarget(speed: number, peakSpeed: number): number {
  return 1 + (SPEED_FEEL_LIMITS.maxDustFlow - 1) * speedNorm(speed, peakSpeed);
}

/**
 * 速度感阻尼状态：目标值经指数阻尼 + 变化率封顶后交付，
 * 保证 FOV/banking 本身不产生顿挫（丝滑规则的精神同样适用）。
 */
export class SpeedFeelState {
  fovDeltaDeg = 0;
  bankDeg = 0;
  dustFlow = 1;
  norm = 0;

  update(input: {
    delta: number;
    speed: number;
    peakSpeed: number;
    signedLateralAccel: number;
    settings: SpeedFeelSettings;
    active: boolean;
  }): void {
    const dt = clamp(input.delta, 0, 0.1);
    if (dt <= 0) return;
    const on = input.active;
    this.norm = on ? speedNorm(input.speed, input.peakSpeed) : 0;
    const fovTarget = on && input.settings.fov
      ? fovDeltaTargetDeg(input.speed, input.peakSpeed)
      : 0;
    const bankTarget = on && input.settings.banking
      ? bankingTargetDeg(input.signedLateralAccel)
      : 0;
    const dustTarget = on && input.settings.dust
      ? dustFlowTarget(input.speed, input.peakSpeed)
      : 1;
    this.fovDeltaDeg = approach(
      this.fovDeltaDeg, fovTarget, 1.7, SPEED_FEEL_LIMITS.maxFovRateDegPerSec, dt,
    );
    this.bankDeg = approach(
      this.bankDeg, bankTarget, 2.6, SPEED_FEEL_LIMITS.maxBankRateDegPerSec, dt,
    );
    this.dustFlow = approach(this.dustFlow, dustTarget, 1.7, 1.2, dt);
  }

  reset(): void {
    this.fovDeltaDeg = 0;
    this.bankDeg = 0;
    this.dustFlow = 1;
    this.norm = 0;
  }
}

function approach(
  current: number,
  target: number,
  lambda: number,
  maxRate: number,
  dt: number,
): number {
  const damped = current + (target - current) * (1 - Math.exp(-lambda * dt));
  const step = clamp(damped - current, -maxRate * dt, maxRate * dt);
  return current + step;
}
