/**
 * 抵达揭晓窗口。
 *
 * 这是「摄像机已经停稳、星体正在点亮、祝福还没出现」的那段时间。
 * 它有自己的时钟，而不是读渲染循环的累计时间——否则暂停只能冻住位姿，
 * 冻不住点亮动画与揭晓倒计时，用户点下暂停后祝福照样会自己跳出来。
 *
 * 三条不变量（`ArrivalWindow.test.ts` 逐条钉住）：
 * 1. 推进被冻结时，时钟、倒计时、目标一律不动；
 * 2. 同一次 `arm()` 只会揭晓一次；
 * 3. 暂停不会丢掉待揭晓的目标——恢复后接着倒计时，不会重放点亮。
 *
 * 之所以抽成不依赖 three / DOM 的纯类：这段时序是「点亮期间暂停」的根因所在，
 * 必须在 jsdom 里能被逐毫秒验证，而不是只能靠浏览器目测。
 */
export type ArrivalPhase = 'idle' | 'igniting' | 'settled';

export class ArrivalWindow {
  private clock = 0;
  private node: string | null = null;
  private deadline = 0;
  private announced = false;
  private paused = false;

  /** 舞台时钟（秒）。暂停时不推进，点亮动画也读它，所以动画同样被冻住。 */
  get now(): number {
    return this.clock;
  }

  get phase(): ArrivalPhase {
    if (this.node === null) {
      return 'idle';
    }
    return this.announced ? 'settled' : 'igniting';
  }

  /** 是否处于「点亮中的暂停」。已揭晓 / 未安排时恒为 false。 */
  get isPaused(): boolean {
    return this.paused && this.node !== null && !this.announced;
  }

  /** 尚未揭晓的节点；没有则为 null。 */
  get pendingNode(): string | null {
    return this.node !== null && !this.announced ? this.node : null;
  }

  /** 距离揭晓还有多久（秒）。暂停时不变。 */
  remainingSeconds(): number {
    if (this.node === null || this.announced) {
      return 0;
    }
    return Math.max(0, this.deadline - this.clock);
  }

  /** 位移结束：开始点亮，并把揭晓时刻排到 `holdSeconds` 之后。 */
  arm(node: string, holdSeconds: number): void {
    this.node = node;
    this.deadline = this.clock + Math.max(0, holdSeconds);
    this.announced = false;
    this.paused = false;
  }

  pause(): void {
    if (this.node !== null && !this.announced) {
      this.paused = true;
    }
  }

  resume(): void {
    this.paused = false;
  }

  /** 清空待揭晓状态（回全景 / 瞬移落位 / 改道）。时钟本身继续走。 */
  reset(): void {
    this.node = null;
    this.deadline = 0;
    this.announced = false;
    this.paused = false;
  }

  /**
   * 直接标记为「已揭晓」（刷新恢复时用）。
   *
   * `snapTo` 把镜头直接放到停靠位并点亮星体，不存在点亮动画与倒计时；
   * 但舞台阶段必须如实报 `settled`——否则刷新后 `getStagePhase()` 会说
   * 「idle」，而画面上镜头明明停在一颗亮着的星旁边。
   * 标记为 announced 之后 `advance` 不会再发一次 `onArrive`（不重复揭晓）。
   */
  markSettled(node: string): void {
    this.node = node;
    this.deadline = this.clock;
    this.announced = true;
    this.paused = false;
  }

  /**
   * 推进时钟。
   * @param frozen 冻结时既不推进时钟，也不产生揭晓。
   * @returns 本帧应当揭晓的节点 id；同一次 `arm()` 只返回一次。
   */
  advance(delta: number, frozen: boolean): string | null {
    if (frozen) {
      return null;
    }

    const step = Number.isFinite(delta) ? Math.max(0, delta) : 0;
    this.clock += step;

    if (this.node === null || this.announced || this.clock < this.deadline) {
      return null;
    }

    this.announced = true;
    return this.node;
  }
}
