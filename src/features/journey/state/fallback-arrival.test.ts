import { describe, expect, it } from 'vitest';

import { FALLBACK_ARRIVAL_MS, FallbackArrivalClock } from './fallback-arrival';

/**
 * 降级抵达时钟的语义验收。
 *
 * 这一组测试盯住的是 P1-A 的真正机制：**没有就绪信号，一秒都不许走**。
 * 早期实现把倒计时挂在「状态进入 traveling」上，于是首页那 460ms 的淡出
 * 窗口把预算吃掉了一半，用户看到按钮时只剩 699ms——本轮修复就是让
 * 「时间只在 UI 真的可交互之后才被消耗」成为一条可测的契约。
 */
describe('FallbackArrivalClock：只在 UI 就绪之后消耗时间', () => {
  it('没有 arm（UI 未就绪）时，墙钟怎么走都不消耗预算', () => {
    const clock = new FallbackArrivalClock();

    // 模拟「点开始探索 → 状态已 traveling → 460ms 后页面才渲染」：
    // 这 460ms 里时钟根本没启动，所以余量必须还是满的。
    expect(clock.remainingAt(0)).toBe(FALLBACK_ARRIVAL_MS);
    expect(clock.remainingAt(460)).toBe(FALLBACK_ARRIVAL_MS);
    expect(clock.remainingAt(5_000)).toBe(FALLBACK_ARRIVAL_MS);
    expect(clock.isRunning).toBe(false);
  });

  it('arm 之后按墙钟消耗', () => {
    const clock = new FallbackArrivalClock();
    clock.arm(1_000);

    expect(clock.isRunning).toBe(true);
    expect(clock.remainingAt(1_400)).toBe(FALLBACK_ARRIVAL_MS - 400);
    expect(clock.hasElapsedAt(1_000 + FALLBACK_ARRIVAL_MS - 1)).toBe(false);
    expect(clock.hasElapsedAt(1_000 + FALLBACK_ARRIVAL_MS)).toBe(true);
  });

  it('暂停冻结：冻结期间墙钟再走多久，余量都不变', () => {
    const clock = new FallbackArrivalClock();
    clock.arm(0);
    clock.pause(300);

    expect(clock.isRunning).toBe(false);
    expect(clock.remainingMs).toBe(FALLBACK_ARRIVAL_MS - 300);
    expect(clock.remainingAt(10_000)).toBe(FALLBACK_ARRIVAL_MS - 300);
    expect(clock.hasElapsedAt(10_000)).toBe(false);
  });

  it('恢复 = 从剩余量继续，不是重新计时', () => {
    const clock = new FallbackArrivalClock();
    clock.arm(0);
    clock.pause(300);
    clock.resume(10_000);

    expect(clock.remainingAt(10_100)).toBe(FALLBACK_ARRIVAL_MS - 400);
    expect(clock.hasElapsedAt(10_000 + (FALLBACK_ARRIVAL_MS - 300) - 1)).toBe(false);
    expect(clock.hasElapsedAt(10_000 + (FALLBACK_ARRIVAL_MS - 300))).toBe(true);
  });

  it('多次暂停 / 恢复总量守恒：消耗的只有真正在走的时间', () => {
    const clock = new FallbackArrivalClock();
    clock.arm(0);
    clock.pause(100); // 走 100
    clock.resume(1_000);
    clock.pause(1_250); // 走 250
    clock.resume(5_000);

    expect(clock.remainingAt(5_000)).toBe(FALLBACK_ARRIVAL_MS - 350);
    expect(clock.remainingAt(5_400)).toBe(FALLBACK_ARRIVAL_MS - 750);
  });

  it('重复 pause / arm 幂等：不会重复扣时，也不会把起点重置掉', () => {
    const clock = new FallbackArrivalClock();
    clock.arm(0);
    clock.arm(500); // 第二次 arm 不得把起点推到 500
    expect(clock.remainingAt(500)).toBe(FALLBACK_ARRIVAL_MS - 500);

    clock.pause(500);
    clock.pause(900); // 第二次 pause 无操作
    expect(clock.remainingMs).toBe(FALLBACK_ARRIVAL_MS - 500);
  });

  it('换目标：预算补满并停下，等新的就绪信号', () => {
    const clock = new FallbackArrivalClock();
    clock.arm(0);
    clock.pause(1_100);
    expect(clock.remainingMs).toBe(100);

    clock.retarget();

    expect(clock.isRunning).toBe(false);
    expect(clock.remainingAt(9_999)).toBe(FALLBACK_ARRIVAL_MS);
  });

  it('预算被一帧走完也不会变成负数，且耗尽后不再启动', () => {
    const clock = new FallbackArrivalClock(500);
    clock.arm(0);

    expect(clock.remainingAt(10_000)).toBe(0);
    expect(clock.hasElapsedAt(10_000)).toBe(true);

    clock.pause(10_000);
    clock.resume(20_000);
    expect(clock.isRunning).toBe(false);
    expect(clock.remainingAt(20_000)).toBe(0);
  });

  it('时钟不倒退：传入比起点更早的 now 不会把余量加回去', () => {
    const clock = new FallbackArrivalClock();
    clock.arm(1_000);
    clock.pause(400);

    expect(clock.remainingMs).toBe(FALLBACK_ARRIVAL_MS);
    expect(clock.remainingAt(0)).toBe(FALLBACK_ARRIVAL_MS);
  });

  it('NaN / Infinity 不污染状态', () => {
    const clock = new FallbackArrivalClock();
    clock.arm(Number.NaN);
    expect(clock.isRunning).toBe(false);

    clock.arm(0);
    clock.pause(Number.POSITIVE_INFINITY);
    // 非有限值按 0 消耗，余量保持原样，时钟照常停下。
    expect(clock.remainingMs).toBe(FALLBACK_ARRIVAL_MS);
    expect(clock.isRunning).toBe(false);
  });

  it('自定义预算生效', () => {
    const clock = new FallbackArrivalClock(250);
    expect(clock.budgetMs).toBe(250);
    clock.arm(0);
    expect(clock.hasElapsedAt(249)).toBe(false);
    expect(clock.hasElapsedAt(250)).toBe(true);
  });
});
