import { describe, expect, it, beforeEach } from 'vitest';

import {
  monotonicNow,
  readFallbackMarks,
  recordFallbackMark,
  resetFallbackMarks,
  summarizeFallbackMarks,
  type FallbackMark,
} from './fallback-timeline';

/**
 * E01：降级时钟的记账口径。
 *
 * 这一组的目的是把「恢复后墙钟 1220ms」这种含糊说法拆开：
 * 1220 = 预算 1200 + 定时器延迟 + 渲染延迟，而**暂停期间那 1500ms 一点都不该算进去**。
 */

const mark = (kind: FallbackMark['kind'], t: number, remainingMs?: number): FallbackMark =>
  remainingMs === undefined ? { kind, t } : { kind, t, remainingMs };

beforeEach(() => {
  resetFallbackMarks();
});

describe('八时刻 → 五项统计', () => {
  it('暂停前 / 恢复后 / 暂停期间 三段互不重叠', () => {
    const marks = [
      mark('ui-ready', 500),
      mark('clock-start', 510, 1200),
      mark('pause-click', 1000),
      mark('clock-freeze', 1010),
      mark('resume-click', 2600),
      mark('clock-resume', 2610, 700),
      mark('due', 3310),
      mark('reveal-render', 3335),
    ];

    const timeline = summarizeFallbackMarks(marks, 1200);

    // 暂停前：510 → 1010，正好消耗 500。
    expect(timeline.consumedBeforePauseMs).toBe(500);
    // 恢复后：2610 → 3310，正好消耗 700；两段加起来 = 预算。
    expect(timeline.consumedAfterResumeMs).toBe(700);
    expect((timeline.consumedBeforePauseMs ?? 0) + (timeline.consumedAfterResumeMs ?? 0)).toBe(1200);
    // 暂停期间墙钟走了 2610 - 1010 = 1600ms，但一毫秒预算都没花。
    expect(timeline.pausedWallMs).toBe(1600);
  });

  it('定时器延迟与渲染延迟分开算，不混进预算', () => {
    const marks = [
      mark('clock-start', 0, 1200),
      mark('due', 1287),
      mark('reveal-render', 1302),
    ];

    const timeline = summarizeFallbackMarks(marks, 1200);

    // 应到 1200，实际 1287 → 调度延迟 87ms。
    expect(timeline.timerDelayMs).toBe(87);
    // 到期到渲染 15ms。
    expect(timeline.revealRenderDelayMs).toBe(15);
    // **预算消耗被裁到刻度上**：0 → 1287 里只有 1200 是预算，剩下 87 是调度延迟。
    // 旧口径会在这里报 1287，把调度延迟灌水成「预算被消耗」——
    // 于是「恢复后 1220ms」被当成 20ms 预算误差，实际上预算一分没少。
    expect(timeline.consumedBeforePauseMs).toBe(1200);
    expect(timeline.pausedWallMs).toBeNull();
  });

  it('预算消耗与调度延迟严格互斥：两者相加等于整段墙钟', () => {
    const marks = [
      mark('clock-start', 100, 1200),
      mark('clock-freeze', 700),
      mark('clock-resume', 3000, 600),
      mark('due', 3950),
      mark('reveal-render', 3970),
    ];

    const timeline = summarizeFallbackMarks(marks, 1200);

    // 暂停前走了 600，冻结后余量就是 600 —— 恢复段最多只能消耗 600。
    expect(timeline.consumedBeforePauseMs).toBe(600);
    expect(timeline.consumedAfterResumeMs).toBe(600);
    // 恢复段墙钟 3950 - 3000 = 950，其中 600 是预算、350 是调度延迟。
    expect(timeline.timerDelayMs).toBe(350);
    expect((timeline.consumedAfterResumeMs ?? 0) + (timeline.timerDelayMs ?? 0)).toBe(950);
    expect((timeline.consumedBeforePauseMs ?? 0) + (timeline.consumedAfterResumeMs ?? 0)).toBe(
      timeline.budgetMs,
    );
  });

  it('没有暂停的跳动也能算出消耗，且不虚构暂停段', () => {
    const timeline = summarizeFallbackMarks([mark('clock-start', 40, 1200), mark('due', 1240)], 1200);

    expect(timeline.consumedBeforePauseMs).toBe(1200);
    expect(timeline.consumedAfterResumeMs).toBeNull();
    expect(timeline.pausedWallMs).toBeNull();
    expect(timeline.timerDelayMs).toBe(0);
  });

  it('StrictMode 的「启动-冻结-再启动」噪声不改变预算口径', () => {
    // 开发环境下 React 会把 effect 挂载-卸载-再挂载，真实浏览器里真的会看到这串点。
    // 若按 kind 各取第一次，会把 1ms 的记账噪声当成「用户按下的暂停」，
    // 报出「暂停前只消耗 1ms」——预算看起来凭空消失了 1199ms。
    const marks = [
      mark('ui-ready', 480),
      mark('clock-start', 500, 1200),
      mark('clock-freeze', 501),
      mark('clock-start', 502, 1199),
      mark('due', 1701),
      mark('reveal-render', 1712),
    ];

    const timeline = summarizeFallbackMarks(marks, 1200);

    // 1ms 噪声段 + 1199ms 真实段 = 整段预算，一毫秒都没凭空消失。
    expect(timeline.consumedBeforePauseMs).toBe(1200);
    // 没有人按暂停，就不许虚构一个暂停段。
    expect(timeline.pausedWallMs).toBeNull();
    expect(timeline.consumedAfterResumeMs).toBeNull();
    expect(timeline.timerDelayMs).toBe(0);
    expect(timeline.revealRenderDelayMs).toBe(11);
  });

  it('慢加载：时钟还没启动就被按住，恢复后的那一段照样算「恢复后消耗」', () => {
    // 就绪信号被推迟到预算之外时，用户会在时钟启动**之前**就按下暂停。
    // 恢复那一刻时钟是第一次启动，老老实实打 `clock-start`——如果拿 `clock-resume`
    // 当拆分点，这一跳就没有分界，「恢复后消耗」会变成 null，
    // 而这恰恰是最该被观测到的路径。
    const marks = [
      mark('ui-ready', 1400),
      mark('pause-click', 620),
      mark('clock-start', 2900, 1200),
      mark('resume-click', 2900),
      mark('due', 4120),
      mark('reveal-render', 4131),
    ];

    const timeline = summarizeFallbackMarks(marks, 1200);

    // 就绪之前一分预算都没动。
    expect(timeline.consumedBeforePauseMs).toBeNull();
    // 恢复后走满整段预算。
    expect(timeline.consumedAfterResumeMs).toBe(1200);
    // 暂停期间墙钟 = 用户意图那一对点击，与时钟有没有跑过无关。
    expect(timeline.pausedWallMs).toBe(2280);
    // 2900 起走 1200 应到 4100，实际 4120 → 20ms 调度延迟，不算进预算。
    expect(timeline.timerDelayMs).toBe(20);
    expect(timeline.revealRenderDelayMs).toBe(11);
  });

  it('缺时刻一律给 null，不用 0 冒充', () => {
    const timeline = summarizeFallbackMarks([mark('ui-ready', 100)], 1200);

    expect(timeline.marks['ui-ready']).toBe(100);
    expect(timeline.marks['clock-start']).toBeNull();
    expect(timeline.consumedBeforePauseMs).toBeNull();
    expect(timeline.consumedAfterResumeMs).toBeNull();
    expect(timeline.pausedWallMs).toBeNull();
    expect(timeline.timerDelayMs).toBeNull();
    expect(timeline.revealRenderDelayMs).toBeNull();
  });

  it('八时刻各自都能被读出来（顺序与命名固定）', () => {
    const marks = [
      mark('ui-ready', 1),
      mark('clock-start', 2, 1200),
      mark('pause-click', 3),
      mark('clock-freeze', 4),
      mark('resume-click', 5),
      mark('clock-resume', 6, 900),
      mark('due', 7),
      mark('reveal-render', 8),
    ];

    const timeline = summarizeFallbackMarks(marks, 1200);

    expect(timeline.marks).toEqual({
      'ui-ready': 1,
      'clock-start': 2,
      'pause-click': 3,
      'clock-freeze': 4,
      'resume-click': 5,
      'clock-resume': 6,
      due: 7,
      'reveal-render': 8,
    });
  });
});

describe('打点本身', () => {
  it('打点不去重（多跳会重复打），汇总只取每个时刻的第一次', () => {
    recordFallbackMark('clock-start', 1200);
    recordFallbackMark('clock-start', 900);

    const all = readFallbackMarks();
    expect(all).toHaveLength(2);

    const timeline = summarizeFallbackMarks(all, 1200);
    // 取第一次：第二跳的打点不会篡改第一跳的口径。
    expect(timeline.marks['clock-start']).toBe(all[0]!.t);
  });

  it('默认用单调时钟打点（不是 1970 年起的墙钟）', () => {
    recordFallbackMark('ui-ready');
    const stamped = readFallbackMarks()[0];

    expect(stamped).toBeDefined();
    // 单调时钟从导航开始算，量级是秒级；Date.now() 会是 1.7e12 量级。
    expect(stamped!.t).toBeLessThan(1e9);
    expect(Math.abs(stamped!.t - monotonicNow())).toBeLessThan(1000);
  });

  it('reset 清空全部打点', () => {
    recordFallbackMark('ui-ready');
    expect(readFallbackMarks()).toHaveLength(1);
    resetFallbackMarks();
    expect(readFallbackMarks()).toHaveLength(0);
  });
});
