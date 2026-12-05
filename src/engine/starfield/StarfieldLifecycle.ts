import { DEFAULT_GOVERNOR, QualityGovernor } from './QualityGovernor';
import type { QualityLevel } from './StarfieldConfig';

export type LifecycleOptions = {
  /** 每帧回调：delta 单位秒，elapsed 为累计运行时间。 */
  onFrame: (delta: number, elapsed: number) => void;
  onQualityChange?: (level: QualityLevel) => void;
  quality: QualityLevel;
};

const MAX_DELTA = 0.1;

/**
 * 渲染循环与降级调度。
 *
 * 三件事：
 * 1. 用 delta 而不是固定步长驱动，保证任何刷新率下运动一致；
 * 2. 页面隐藏时停掉 rAF（省电、避免恢复时一大坨 delta）；
 * 3. 用实测帧时间喂 QualityGovernor，把画质从高档往下调。
 */
export class StarfieldLifecycle {
  private readonly options: LifecycleOptions;
  private readonly governor = new QualityGovernor(DEFAULT_GOVERNOR);

  private frameHandle = 0;
  private running = false;
  private paused = false;
  private lastTime = 0;
  private elapsed = 0;
  private fpsEma = 60;
  private quality: QualityLevel;
  private disposed = false;

  constructor(options: LifecycleOptions) {
    this.options = options;
    this.quality = options.quality;

    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', this.handleVisibility);
    }
  }

  get fps(): number {
    return this.fpsEma;
  }

  get isRunning(): boolean {
    return this.running && !this.paused;
  }

  start(): void {
    if (this.disposed || this.running) {
      return;
    }

    this.running = true;
    this.paused = typeof document !== 'undefined' && document.hidden;
    this.lastTime = performance.now();

    if (!this.paused) {
      this.frameHandle = requestAnimationFrame(this.tick);
    }
  }

  stop(): void {
    this.running = false;
    if (this.frameHandle !== 0) {
      cancelAnimationFrame(this.frameHandle);
      this.frameHandle = 0;
    }
  }

  dispose(): void {
    this.stop();
    this.disposed = true;

    if (typeof document !== 'undefined') {
      document.removeEventListener('visibilitychange', this.handleVisibility);
    }
  }

  private handleVisibility = (): void => {
    if (!this.running) {
      return;
    }

    if (document.hidden) {
      this.paused = true;
      if (this.frameHandle !== 0) {
        cancelAnimationFrame(this.frameHandle);
        this.frameHandle = 0;
      }
      return;
    }

    if (this.paused) {
      this.paused = false;
      this.lastTime = performance.now();
      this.frameHandle = requestAnimationFrame(this.tick);
    }
  };

  private tick = (now: number): void => {
    if (this.disposed || !this.running) {
      return;
    }

    const rawDelta = (now - this.lastTime) / 1000;
    this.lastTime = now;

    // 首帧 / 卡顿 / 切回标签页时给一个温和的上限，防止镜头被一步甩到终点。
    const delta = Math.min(Math.max(rawDelta, 0), MAX_DELTA);
    this.elapsed += delta;

    const frameMs = rawDelta * 1000;
    if (frameMs > 0 && frameMs < 1000) {
      this.fpsEma += (1000 / frameMs - this.fpsEma) * 0.08;
      const next = this.governor.push(frameMs, this.quality);
      if (next) {
        this.quality = next;
        this.options.onQualityChange?.(next);
      }
    }

    this.options.onFrame(delta, this.elapsed);

    if (this.running) {
      this.frameHandle = requestAnimationFrame(this.tick);
    }
  };
}
