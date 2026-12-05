import type { QualityLevel } from './StarfieldConfig';

/**
 * 画质调节器。
 *
 * 只看实测帧时间，不看设备型号：每 ~1.5 秒汇总一次，
 * 连续两次超预算才降级，一次明显富余才升级，
 * 避免在阈值附近来回跳导致画面亮度变化。
 */

export type QualityGovernorOptions = {
  /** 目标帧时间（毫秒）。60fps ≈ 16.7ms。 */
  targetFrameMs: number;
  /** 降级阈值：平均帧时间超过 target × downgradeRatio。 */
  downgradeRatio: number;
  /** 升级阈值：平均帧时间低于 target × upgradeRatio。 */
  upgradeRatio: number;
  /** 汇总窗口（秒）。 */
  windowSeconds: number;
};

export const DEFAULT_GOVERNOR: QualityGovernorOptions = {
  targetFrameMs: 1000 / 60,
  downgradeRatio: 1.5,
  upgradeRatio: 0.85,
  windowSeconds: 1.5,
};

const ORDER: QualityLevel[] = ['low', 'medium', 'high'];

/** 纯函数：根据平均帧时间决定下一档画质。 */
export function evaluateQuality(
  averageFrameMs: number,
  current: QualityLevel,
  options: QualityGovernorOptions = DEFAULT_GOVERNOR,
): QualityLevel {
  const index = ORDER.indexOf(current);
  const downgradeAt = options.targetFrameMs * options.downgradeRatio;
  const upgradeAt = options.targetFrameMs * options.upgradeRatio;

  if (averageFrameMs > downgradeAt) {
    return ORDER[Math.max(0, index - 1)] ?? current;
  }

  if (averageFrameMs < upgradeAt) {
    return ORDER[Math.min(ORDER.length - 1, index + 1)] ?? current;
  }

  return current;
}

export class QualityGovernor {
  private readonly options: QualityGovernorOptions;

  private windowElapsed = 0;
  private frames = 0;
  private totalMs = 0;
  private lowStreak = 0;
  private highStreak = 0;

  constructor(options: QualityGovernorOptions = DEFAULT_GOVERNOR) {
    this.options = options;
  }

  /**
   * 记录一帧耗时。
   * 返回建议的新画质；无变化返回 null。
   */
  push(frameMs: number, current: QualityLevel): QualityLevel | null {
    if (!Number.isFinite(frameMs) || frameMs <= 0) {
      return null;
    }

    this.frames += 1;
    this.totalMs += frameMs;
    this.windowElapsed += frameMs / 1000;

    if (this.windowElapsed < this.options.windowSeconds) {
      return null;
    }

    const average = this.totalMs / this.frames;
    const next = evaluateQuality(average, current, this.options);

    this.windowElapsed = 0;
    this.frames = 0;
    this.totalMs = 0;

    if (next === current) {
      this.lowStreak = 0;
      this.highStreak = 0;
      return null;
    }

    const isDowngrade = ORDER.indexOf(next) < ORDER.indexOf(current);

    if (isDowngrade) {
      this.lowStreak += 1;
      this.highStreak = 0;
      return this.lowStreak >= 2 ? next : null;
    }

    this.highStreak += 1;
    this.lowStreak = 0;
    return this.highStreak >= 3 ? next : null;
  }

  reset(): void {
    this.windowElapsed = 0;
    this.frames = 0;
    this.totalMs = 0;
    this.lowStreak = 0;
    this.highStreak = 0;
  }
}
