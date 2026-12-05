import { describe, expect, it } from 'vitest';

import {
  DEFAULT_GOVERNOR,
  QualityGovernor,
  evaluateQuality,
  type QualityGovernorOptions,
} from './QualityGovernor';

const OPTIONS: QualityGovernorOptions = { ...DEFAULT_GOVERNOR };
const DOWNGRADE_AT = OPTIONS.targetFrameMs * OPTIONS.downgradeRatio;
const UPGRADE_AT = OPTIONS.targetFrameMs * OPTIONS.upgradeRatio;

/**
 * 用固定帧时间把调节器精确推过 n 个汇总窗口。
 *
 * 帧数按窗口长度算：ceil(windowSeconds / frameMs)，正好让最后一条 push 触发一次汇总，
 * 不会多推、也不会少推（多推会让「连续两个窗口」这类断言失去意义）。
 */
function feed(
  governor: QualityGovernor,
  frameMs: number,
  current: 'low' | 'medium' | 'high',
  windows: number,
) {
  const framesPerWindow = Math.ceil(OPTIONS.windowSeconds / (frameMs / 1000));
  const results: Array<'low' | 'medium' | 'high' | null> = [];

  for (let window = 0; window < windows; window += 1) {
    let suggestion: 'low' | 'medium' | 'high' | null = null;
    for (let index = 0; index < framesPerWindow; index += 1) {
      const next = governor.push(frameMs, current);
      if (next) {
        suggestion = next;
      }
    }
    results.push(suggestion);
  }

  return results;
}

describe('evaluateQuality：纯函数判定', () => {
  it('帧时间明显超标则降一档', () => {
    expect(evaluateQuality(DOWNGRADE_AT + 1, 'high', OPTIONS)).toBe('medium');
    expect(evaluateQuality(DOWNGRADE_AT + 1, 'medium', OPTIONS)).toBe('low');
  });

  it('已经是 low 时不再往下降', () => {
    expect(evaluateQuality(1000, 'low', OPTIONS)).toBe('low');
  });

  it('帧时间明显富余则升一档', () => {
    expect(evaluateQuality(UPGRADE_AT - 1, 'low', OPTIONS)).toBe('medium');
    expect(evaluateQuality(UPGRADE_AT - 1, 'medium', OPTIONS)).toBe('high');
  });

  it('已经是 high 时不再往上加', () => {
    expect(evaluateQuality(1, 'high', OPTIONS)).toBe('high');
  });

  it('处在两阈值之间时保持不变（不做无意义的抖动）', () => {
    const middle = (DOWNGRADE_AT + UPGRADE_AT) / 2;
    for (const level of ['low', 'medium', 'high'] as const) {
      expect(evaluateQuality(middle, level, OPTIONS)).toBe(level);
    }
  });
});

describe('QualityGovernor：需要连续多次才换档', () => {
  it('单个超预算窗口不降级（避免一次卡顿就掉画质）', () => {
    const governor = new QualityGovernor(OPTIONS);
    const results = feed(governor, DOWNGRADE_AT + 6, 'high', 1);
    expect(results).toEqual([null]);
  });

  it('连续两个超预算窗口后降级', () => {
    const governor = new QualityGovernor(OPTIONS);
    const results = feed(governor, DOWNGRADE_AT + 6, 'high', 2);
    expect(results).toEqual([null, 'medium']);
  });

  it('升级更保守：需要连续三个富余窗口', () => {
    const governor = new QualityGovernor(OPTIONS);
    const results = feed(governor, UPGRADE_AT - 6, 'low', 4);
    expect(results).toEqual([null, null, 'medium', 'medium']);
  });

  it('区间内的帧时间不会造成任何换档', () => {
    const governor = new QualityGovernor(OPTIONS);
    const middle = (DOWNGRADE_AT + UPGRADE_AT) / 2;
    const results = feed(governor, middle, 'medium', 4);
    expect(results).toEqual([null, null, null, null]);
  });

  it('抖动后回到正常区间会清空连续计数', () => {
    const governor = new QualityGovernor(OPTIONS);

    // 一个超预算窗口
    feed(governor, DOWNGRADE_AT + 6, 'high', 1);
    // 一个正常窗口，计数清零
    feed(governor, (DOWNGRADE_AT + UPGRADE_AT) / 2, 'high', 1);
    // 再来一个超预算窗口，不应该降级
    const results = feed(governor, DOWNGRADE_AT + 6, 'high', 1);

    expect(results).toEqual([null]);
  });

  it('非法帧时间被忽略，不污染统计', () => {
    const governor = new QualityGovernor(OPTIONS);

    expect(governor.push(Number.NaN, 'high')).toBeNull();
    expect(governor.push(-1, 'high')).toBeNull();
    expect(governor.push(0, 'high')).toBeNull();

    // 统计未被污染：仍然是需要两个窗口才降级。
    const results = feed(governor, DOWNGRADE_AT + 6, 'high', 1);
    expect(results).toEqual([null]);
  });

  it('reset 之后重新开始计数', () => {
    const governor = new QualityGovernor(OPTIONS);
    feed(governor, DOWNGRADE_AT + 6, 'high', 1);

    governor.reset();
    const results = feed(governor, DOWNGRADE_AT + 6, 'high', 1);

    expect(results).toEqual([null]);
  });
});
