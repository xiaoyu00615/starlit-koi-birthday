/**
 * 降级模式（无 WebGL）的抵达时钟。
 *
 * 为什么单独一个时钟：`/journey` 要等首页那 460ms 的淡出结束才导航，
 * 而旅程状态在点下「开始探索」的那一刻就已经是 `traveling`。
 * 早期把倒计时挂在「状态进入 traveling」上，于是预算里的前 460ms
 * 是在用户根本看不到暂停按钮的时候被消耗掉的——实测首跳从按钮出现
 * 到抵达只剩 699 / 725ms（预算 1200ms），慢机上甚至出现「按钮还没出现
 * 就已经抵达」。
 *
 * 所以这个时钟**只认两个开关**：
 *   1. `arm()` / `resume()` —— 上层确认「旅程 UI 已就绪且未暂停」时才调用；
 *   2. `pause()` —— 冻结时把已消耗的时间记进 `remaining`，之后一律不动。
 *
 * 它不碰 DOM、不碰 React、不碰计时器：`now` 由调用方给（毫秒墙钟），
 * 因此「冻结期间一秒都不掉」可以用纯函数测试钉死。
 */

/** 无引擎时的抵达节拍（毫秒）。比正常飞行短，不让用户干等。 */
export const FALLBACK_ARRIVAL_MS = 1200;

export class FallbackArrivalClock {
  readonly budgetMs: number;

  /** 还能走多少时间（未在计时时就是冻结下来的余量）。 */
  private remaining: number;

  /** 计时起点；null 表示「没有在走」。 */
  private startedAt: number | null = null;

  constructor(budgetMs: number = FALLBACK_ARRIVAL_MS) {
    this.budgetMs = Number.isFinite(budgetMs) ? Math.max(0, budgetMs) : FALLBACK_ARRIVAL_MS;
    this.remaining = this.budgetMs;
  }

  /** 是否正在消耗时间。 */
  get isRunning(): boolean {
    return this.startedAt !== null;
  }

  /** 冻结时的剩余量（未在走时就是它本身）。 */
  get remainingMs(): number {
    return this.remaining;
  }

  /**
   * 换目标：预算补满、停下等新的就绪信号。
   *
   * 新的一跳必须重新计时，不能继承上一跳的花销——否则「第二跳只剩几十毫秒」
   * 会表现为「刚按继续就到了」。
   */
  retarget(): void {
    this.remaining = this.budgetMs;
    this.startedAt = null;
  }

  /** 开始在 `now` 这一刻计时。重复调用不会重置起点（幂等）。 */
  arm(now: number): void {
    if (this.startedAt !== null) {
      return;
    }
    if (!Number.isFinite(now) || this.remaining <= 0) {
      return;
    }
    this.startedAt = now;
  }

  /**
   * 冻结：把已经走过的时间扣掉，之后不再推进。
   * 重复调用（含未在计时时调用）都是无操作。
   */
  pause(now: number): void {
    if (this.startedAt === null) {
      return;
    }

    // 时钟不倒退：`now` 比起点还早（或非法）时按 0 消耗，绝不把余量加回去。
    const elapsed = Number.isFinite(now) ? Math.max(0, now - this.startedAt) : 0;
    this.remaining = Math.max(0, this.remaining - elapsed);
    this.startedAt = null;
  }

  /** 恢复 = 从剩余量继续走（不是重新计时）。 */
  resume(now: number): void {
    this.arm(now);
  }

  /** `now` 这一刻还剩多少毫秒。 */
  remainingAt(now: number): number {
    if (this.startedAt === null) {
      return this.remaining;
    }
    const elapsed = Number.isFinite(now) ? Math.max(0, now - this.startedAt) : 0;
    return Math.max(0, this.remaining - elapsed);
  }

  /** `now` 这一刻预算是否已经走完。 */
  hasElapsedAt(now: number): boolean {
    return this.remainingAt(now) <= 0;
  }
}
