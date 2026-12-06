import { beforeEach, describe, expect, it, vi } from 'vitest';

import {
  isJourneyUiReady,
  markJourneyUiReady,
  markJourneyUiUnready,
  resetJourneyUiReady,
  subscribeJourneyUiReady,
} from './journey-ui-ready';

/**
 * 「旅程 UI 就绪」信号。
 *
 * 它是 P1-A 的判定依据：只有暂停按钮真的挂载之后，降级模式的兜底节拍
 * 才允许开始消耗。所以这里要钉住两件事——通知**恰好一次**（幂等），
 * 以及退订之后不再被通知（页面卸载干净）。
 */
describe('journey-ui-ready', () => {
  beforeEach(() => {
    resetJourneyUiReady();
  });

  it('初始为未就绪', () => {
    expect(isJourneyUiReady()).toBe(false);
  });

  it('标记就绪会通知订阅者，且只通知一次', () => {
    const listener = vi.fn();
    subscribeJourneyUiReady(listener);

    markJourneyUiReady();
    expect(isJourneyUiReady()).toBe(true);
    expect(listener).toHaveBeenCalledTimes(1);

    // 重复标记（第二次挂载同一批按钮）不应该再惊动订阅者。
    markJourneyUiReady();
    expect(listener).toHaveBeenCalledTimes(1);
  });

  it('标记未就绪同样幂等', () => {
    const listener = vi.fn();
    markJourneyUiReady();
    subscribeJourneyUiReady(listener);

    markJourneyUiUnready();
    expect(isJourneyUiReady()).toBe(false);
    expect(listener).toHaveBeenCalledTimes(1);

    markJourneyUiUnready();
    expect(listener).toHaveBeenCalledTimes(1);
  });

  it('退订之后不再收到通知（页面卸载不留监听）', () => {
    const listener = vi.fn();
    const unsubscribe = subscribeJourneyUiReady(listener);

    unsubscribe();
    markJourneyUiReady();
    markJourneyUiUnready();

    expect(listener).not.toHaveBeenCalled();
    expect(isJourneyUiReady()).toBe(false);
  });

  it('多个订阅者各自收到一次通知', () => {
    const first = vi.fn();
    const second = vi.fn();
    subscribeJourneyUiReady(first);
    subscribeJourneyUiReady(second);

    markJourneyUiReady();

    expect(first).toHaveBeenCalledTimes(1);
    expect(second).toHaveBeenCalledTimes(1);
  });
});
