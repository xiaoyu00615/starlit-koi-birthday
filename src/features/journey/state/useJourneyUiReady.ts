import { useSyncExternalStore } from 'react';

import { isJourneyUiReady, subscribeJourneyUiReady } from './journey-ui-ready';

/**
 * 订阅「旅程 UI 就绪」信号。
 *
 * `JourneyHud` 用它把 `data-journey-ui-ready` 写到 DOM（可观测性 + 验收断言），
 * `JourneyStage` 用它决定降级模式的兜底节拍能不能开始走。
 */
export function useJourneyUiReady(): boolean {
  return useSyncExternalStore(subscribeJourneyUiReady, isJourneyUiReady, isJourneyUiReady);
}
