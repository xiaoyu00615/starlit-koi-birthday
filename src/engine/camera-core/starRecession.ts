/**
 * G19 星空后退底层（用户 2026-12-30 23:08 CST：「周围星星
 * 向后退真正的穿梭感这种，现在暂时还不用，如果要动底层
 * 可以提前实现」）。
 *
 * 本轮把底层做成可调系统、默认克制，不全开抢戏：
 *
 * 1. **分层视差**：背景星尘按远/亮/中/近四层给不同的
 *    「后退增益」。渲染位置 = 世界位置 − 相机位置 × 增益，
 *    等价于把该层相对相机的视差放大 (1+增益) 倍：近层
 *    掠过快、远层几乎不动——真实 dolly-in 的光流（optical
 *    flow）正是近点径向流出快、远点慢。增益由强度滑杆与
 *    速度共同驱动（速度越快后退越明显，停靠时回落到
 *    静态视差，不漂移、不累积误差，暂停即冻结）。
 * 2. **环绕回收（wrap）**：中/近层在以相机为中心的盒内
 *    取模回收，相机飞多远星尘都不会跑光；盒边界用透明度
 *    羽化，避免星点在边界硬跳。
 * 3. **速度拖尾（streak）**：点精灵沿屏幕径向（远离画面
 *    中心的方向）拉长，长度 ∝ 速度 × 层增益 × 径向距离，
 *    与 warp 星流的径向拖尾同理（ℓ ∝ v·r² 的克制版取
 *    线性 r），上限封顶，默认强度低、近乎不可见。
 *
 * 参考（只借思想/公式，零新依赖）：optical flow 径向流与
 * 分层视差（近层快、远层慢）；warp starfield 的径向拖尾
 * 与 wrap 回收（three.js 社区经典做法）。正式飞行与入场
 * 共用同一套：驱动量是真实交付速度，不是时间动画。
 */

export type StarRecessionSettings = {
  /** 总开关（关 = 完全回到 G18 星空行为）。 */
  enabled: boolean;
  /** 后退强度 0–1（默认 0.35 克制；1 = 强穿梭感）。 */
  intensity: number;
  /** 拖尾强度 0–1（默认 0.3；与 intensity 相乘后封顶）。 */
  streak: number;
};

export const G19_RECESSION_DEFAULT: StarRecessionSettings = {
  enabled: true,
  intensity: 0.35,
  streak: 0.3,
};

/**
 * G20 入场前移：后退默认加强（强度 0.35→0.62、拖尾
 * 0.3→0.5），星尘明确向后退/径向流出；Lab 仍可调。
 * 切到 G20 时舞台套用此默认，切回 G19 恢复克制默认。
 */
export const G20_RECESSION_DEFAULT: StarRecessionSettings = {
  enabled: true,
  intensity: 0.62,
  streak: 0.5,
};

export type StarRecessionLayer = 'far' | 'bright' | 'mid' | 'dust';

/**
 * 各层基础增益（强度=1、速度达峰时的视差放大附加量）：
 * 远景几乎不动保住星空稳定感，近景微粒后退最明显。
 */
export const RECESSION_LAYER_GAIN: Record<StarRecessionLayer, number> = {
  far: 0.05,
  bright: 0.1,
  mid: 0.38,
  dust: 0.85,
};

/** 各层 wrap 盒边长（u，0 = 不回收；盒以相机为中心）。 */
export const RECESSION_LAYER_WRAP: Record<StarRecessionLayer, number> = {
  far: 0,
  bright: 0,
  mid: 240,
  dust: 150,
};

export const RECESSION_LIMITS = {
  /** 拖尾拉长上限（径向缩放附加量，1 = 拉长一倍封顶）。 */
  maxStreak: 1.1,
  /** 速度归一化参考（u/s）：达到此速度后退/拖尾满格。 */
  speedReference: 9,
} as const;

function clamp(value: number, low: number, high: number): number {
  return Math.min(high, Math.max(low, Number.isFinite(value) ? value : low));
}

export function normalizeRecessionSettings(
  settings: Partial<StarRecessionSettings> | undefined,
): StarRecessionSettings {
  const base = { ...G19_RECESSION_DEFAULT, ...(settings ?? {}) };
  return {
    enabled: base.enabled !== false,
    intensity: clamp(base.intensity, 0, 1),
    streak: clamp(base.streak, 0, 1),
  };
}

function smootherstep(u: number): number {
  const x = clamp(u, 0, 1);
  return x * x * x * (x * (x * 6 - 15) + 10);
}

/** 速度归一化 0–1（smootherstep 整形，出发/抵达不跳）。 */
export function recessionSpeedNorm(speed: number): number {
  return smootherstep(clamp(speed, 0, RECESSION_LIMITS.speedReference * 2)
    / RECESSION_LIMITS.speedReference);
}

/**
 * 某层当前后退增益：强度 × 层基础 × (0.3 + 0.7×速度归一)。
 * 静止时保留 30% 静态视差（相机平移本身仍有纵深），
 * 飞行达峰时满格；关闭时恒 0（G18 行为逐位不变）。
 */
export function recessionGainFor(
  layer: StarRecessionLayer,
  settings: StarRecessionSettings,
  speedNorm: number,
): number {
  if (!settings.enabled) return 0;
  const normalized = normalizeRecessionSettings(settings);
  return RECESSION_LAYER_GAIN[layer]
    * normalized.intensity
    * (0.3 + 0.7 * clamp(speedNorm, 0, 1));
}

/** 某层拖尾量 0–maxStreak：只在真的飞时出现，静止为 0。 */
export function recessionStreakFor(
  layer: StarRecessionLayer,
  settings: StarRecessionSettings,
  speedNorm: number,
): number {
  if (!settings.enabled) return 0;
  const normalized = normalizeRecessionSettings(settings);
  const raw = RECESSION_LAYER_GAIN[layer]
    * normalized.intensity
    * normalized.streak
    * clamp(speedNorm, 0, 1)
    * 2.4;
  return Math.min(RECESSION_LIMITS.maxStreak, raw);
}

/**
 * 后退阻尼状态：速度归一经指数阻尼后交付，保证增益/拖尾
 * 本身不产生顿挫；暂停时舞台传 delta=0 即冻结。
 */
export class StarRecessionState {
  speedNorm = 0;
  /**
   * G20 积分后退偏移（每层）：offset += 相机位移 × 当前增益。
   *
   * G19 公式 world = pos − camPos×gain(t)：gain 随速度变化时
   * 产生 −camPos×Δgain 的伪平移，方向由「相机相对原点位置」
   * 决定、与运动方向无关——入场时这股伪平移可指向画面前方，
   * 星尘看起来像向前涌/相机向后跑。积分版只跟随真实位移：
   * 相机向前，星尘严格向后退；gain 变化只改变后续速率，
   * 不产生位置跳变。传送（snap/重开）时 reset 清零。
   */
  readonly offsets: Record<StarRecessionLayer, { x: number; y: number; z: number }> = {
    far: { x: 0, y: 0, z: 0 },
    bright: { x: 0, y: 0, z: 0 },
    mid: { x: 0, y: 0, z: 0 },
    dust: { x: 0, y: 0, z: 0 },
  };

  update(delta: number, speed: number, active: boolean): void {
    const dt = clamp(delta, 0, 0.1);
    if (dt <= 0) return;
    const target = active ? recessionSpeedNorm(speed) : 0;
    this.speedNorm += (target - this.speedNorm) * (1 - Math.exp(-2.2 * dt));
  }

  /** G20：按本帧真实相机位移累积各层后退偏移。 */
  advance(
    cameraDelta: { x: number; y: number; z: number },
    settings: StarRecessionSettings,
  ): void {
    for (const layer of ['far', 'bright', 'mid', 'dust'] as const) {
      const gain = recessionGainFor(layer, settings, this.speedNorm);
      const offset = this.offsets[layer];
      offset.x += cameraDelta.x * gain;
      offset.y += cameraDelta.y * gain;
      offset.z += cameraDelta.z * gain;
    }
  }

  reset(): void {
    this.speedNorm = 0;
    for (const layer of ['far', 'bright', 'mid', 'dust'] as const) {
      this.offsets[layer].x = 0;
      this.offsets[layer].y = 0;
      this.offsets[layer].z = 0;
    }
  }
}
