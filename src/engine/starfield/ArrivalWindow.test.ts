import { describe, expect, it } from 'vitest';

import { ArrivalWindow } from './ArrivalWindow';

/**
 * 点亮期间暂停的时序契约（M01-R1.2 / P1）。
 *
 * 这几条用例对应一个真实缺陷：摄像机停稳后，`CameraMotion.traveling` 已经
 * 变成 false，而揭晓还要等 `IGNITION_SECONDS * 0.55`。那段窗口里
 * `motion.pause()` 无处可冻，`onArrive` 又会因为 `JourneyState.paused`
 * 被拒 —— 用户就卡在 traveling + paused，祝福永远不出来。
 *
 * 现在的做法：揭晓窗口自带一条**可冻结的时钟**，暂停冻在这条时钟上。
 * 下面每个 `it` 都是那条不变量的一次独立验证。
 */
describe('ArrivalWindow：可冻结的揭晓时钟', () => {
  it('未安排抵达时是 idle，推进多少都不揭晓', () => {
    const window = new ArrivalWindow();

    expect(window.phase).toBe('idle');
    expect(window.pendingNode).toBeNull();
    expect(window.remainingSeconds()).toBe(0);
    for (let index = 0; index < 10; index += 1) {
      expect(window.advance(0.1, false)).toBeNull();
    }
    expect(window.phase).toBe('idle');
  });

  it('arm 之后先点亮、到点才揭晓，且只揭晓一次', () => {
    const window = new ArrivalWindow();
    window.arm('alpha', 0.5);

    expect(window.phase).toBe('igniting');
    expect(window.pendingNode).toBe('alpha');
    expect(window.remainingSeconds()).toBeCloseTo(0.5, 6);

    // 0.5 秒之前一个字都不许出。
    expect(window.advance(0.2, false)).toBeNull();
    expect(window.advance(0.2, false)).toBeNull();
    expect(window.phase).toBe('igniting');
    expect(window.remainingSeconds()).toBeCloseTo(0.1, 6);

    expect(window.advance(0.05, false)).toBeNull();
    expect(window.advance(0.06, false)).toBe('alpha');
    expect(window.phase).toBe('settled');
    expect(window.pendingNode).toBeNull();

    // 已揭晓：后续推进不再重复发事件（不重复发祝福）。
    expect(window.advance(10, false)).toBeNull();
  });

  it('冻结：时钟、倒计时、待揭晓目标全部不动，也不会提前揭晓', () => {
    const window = new ArrivalWindow();
    window.arm('alpha', 0.5);
    window.advance(0.2, false);
    const before = window.now;
    const remaining = window.remainingSeconds();

    window.pause();
    expect(window.isPaused).toBe(true);

    // 模拟 1.2 秒的暂停：每帧都带 frozen=true 推进。
    for (let index = 0; index < 72; index += 1) {
      expect(window.advance(1 / 60, true)).toBeNull();
    }

    expect(window.now).toBe(before);
    expect(window.remainingSeconds()).toBe(remaining);
    expect(window.pendingNode).toBe('alpha');
    expect(window.phase).toBe('igniting');
  });

  it('恢复：从剩余时间继续倒计时，最终只触发一次', () => {
    const window = new ArrivalWindow();
    window.arm('alpha', 0.5);
    window.advance(0.2, false);
    window.pause();
    for (let index = 0; index < 72; index += 1) window.advance(1 / 60, true);
    window.resume();

    expect(window.isPaused).toBe(false);
    // 剩余 0.3 秒：再走 0.29 不揭晓，补齐才揭晓。
    expect(window.advance(0.29, false)).toBeNull();
    expect(window.advance(0.02, false)).toBe('alpha');
    expect(window.advance(1, false)).toBeNull();
  });

  it('已揭晓之后再暂停没有意义：isPaused 恒为 false', () => {
    const window = new ArrivalWindow();
    window.arm('alpha', 0);
    expect(window.advance(0.016, false)).toBe('alpha');

    window.pause();
    expect(window.isPaused).toBe(false);
    expect(window.phase).toBe('settled');
  });

  it('reset 清空待揭晓状态与暂停标记，但时钟继续走（舞台时间不倒退）', () => {
    const window = new ArrivalWindow();
    window.arm('alpha', 1);
    window.advance(0.3, false);
    window.pause();
    const now = window.now;

    window.reset();

    expect(window.phase).toBe('idle');
    expect(window.pendingNode).toBeNull();
    expect(window.isPaused).toBe(false);
    expect(window.now).toBe(now);
  });

  it('新一次 arm 会清掉上一次的暂停标记：第二颗星不该继承暂停', () => {
    const window = new ArrivalWindow();
    window.arm('alpha', 0.5);
    window.pause();
    expect(window.isPaused).toBe(true);

    window.arm('beta', 0.5);

    expect(window.isPaused).toBe(false);
    expect(window.pendingNode).toBe('beta');
    expect(window.remainingSeconds()).toBeCloseTo(0.5, 6);
  });

  it('markSettled：刷新恢复直接落位时报「已抵达」，且不会再发一次揭晓', () => {
    const window = new ArrivalWindow();
    window.markSettled('alpha');

    expect(window.phase).toBe('settled');
    expect(window.pendingNode).toBeNull();
    expect(window.remainingSeconds()).toBe(0);
    expect(window.isPaused).toBe(false);
    // 已经「宣布过」了：后续推进不能再触发一次 onArrive（不重复发祝福）。
    expect(window.advance(10, false)).toBeNull();
  });

  it('异常 delta（NaN / 负数）不会把时钟推坏', () => {
    const window = new ArrivalWindow();
    window.arm('alpha', 0.2);
    const before = window.now;

    expect(window.advance(Number.NaN, false)).toBeNull();
    expect(window.advance(-5, false)).toBeNull();

    expect(window.now).toBe(before);
    expect(window.advance(0.21, false)).toBe('alpha');
  });
});
