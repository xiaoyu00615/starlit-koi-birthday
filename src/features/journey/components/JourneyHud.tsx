import { useLayoutEffect, useRef } from 'react';

import { cx } from '@/shared/utils/cx';

import { recordFallbackMark } from '../state/fallback-timeline';
import { markJourneyUiReady, markJourneyUiUnready } from '../state/journey-ui-ready';
import { useJourney } from '../state/useJourney';
import { useJourneyUiReady } from '../state/useJourneyUiReady';
import type { StarNodeId } from '../types';

import { AudioToggle } from './AudioToggle';
import styles from './JourneyHud.module.css';

type JourneyHudProps = {
  mapOpen: boolean;
  onToggleMap: () => void;
  onCloseMap: () => void;
};

/**
 * 旅程抬头显示：进度、状态、暂停/继续、音乐、星图。
 * 刻意做得很轻——沉浸页上任何"面板感"都会破坏星空。
 */
export function JourneyHud({ mapOpen, onToggleMap, onCloseMap }: JourneyHudProps) {
  const { state, progressLabel, arrivedCount, narrativeNodes, focusNode, pause, resume, skip, labCandidate } =
    useJourney();

  const traveling = state.phase === 'traveling';
  const paused = state.paused;
  const settled = state.phase === 'arrived' || state.phase === 'completed';
  // 星图在飞行中收起；暂停时允许打开——镜头已经冻住，看地图是安全动作。
  const canOpenMap = settled || paused;

  const pauseRef = useRef<HTMLButtonElement | null>(null);
  const uiReady = useJourneyUiReady();

  /**
   * 「旅程 UI 就绪」= 暂停按钮真的挂在 DOM 里、可用、能接收点击。
   *
   * 为什么由这里定义：首页点「开始探索」时**先**把状态切到 `traveling`，
   * 再等 460ms 淡出才导航到 `/journey`。那 460ms 里没有任何可交互控件，
   * 如果让降级模式的兜底节拍从状态变化起算，预算就在用户看不见的时候
   * 被吃掉一半（实测首跳从按钮出现到抵达只剩 699ms）。
   *
   * 用 `useLayoutEffect` 而不是 `useEffect`：它在 DOM 提交后、浏览器绘制前
   * 执行，此时 ref 已经指向真实节点，信号与「按钮存在于这一帧」严格同步。
   */
  useLayoutEffect(() => {
    const node = pauseRef.current;

    if (!traveling || !node || !node.isConnected || node.disabled) {
      return;
    }

    // 确定性慢加载：E2E 用 `window.__MEMORIA_UI_DELAY_MS__` 模拟「首帧迟迟不出现」。
    // 这里延迟的是**就绪信号**而不是 DOM —— 按钮已经挂载、用户其实能按，但时钟
    // 仍然必须等信号才能走。相比「把首帧拖慢」，这是更严的判据：慢的是信号本身。
    const requested = Number(
      (window as unknown as { __MEMORIA_UI_DELAY_MS__?: number }).__MEMORIA_UI_DELAY_MS__ ?? 0,
    );
    // 和 `__MEMORIA_STAGE__` 用同一个开关：证据构建（生产包 + VITE_EXPOSE_STAGE=1）
    // 也要能复现慢加载，否则这条证据只能在 dev 包上采集，而那并不是验收的那棵树。
    const canSimulate = import.meta.env.DEV || import.meta.env.VITE_EXPOSE_STAGE === '1';
    const delay = canSimulate && Number.isFinite(requested) && requested > 0 ? requested : 0;

    if (delay === 0) {
      recordFallbackMark('ui-ready');
      markJourneyUiReady();

      return () => {
        markJourneyUiUnready();
      };
    }

    const timer = window.setTimeout(() => {
      recordFallbackMark('ui-ready');
      markJourneyUiReady();
    }, delay);

    return () => {
      window.clearTimeout(timer);
      markJourneyUiUnready();
    };
  }, [traveling]);

  const handleSelect = (id: StarNodeId) => {
    onCloseMap();

    if (!settled && !paused) {
      return;
    }

    focusNode(id);
  };

  const statusText = traveling
    ? paused
      ? '已暂停'
      : '正在穿越星轨'
    : state.phase === 'skipped'
      ? '已跳过'
      : `已点亮 ${arrivedCount} 颗`;

  return (
    <div className={styles.hud} data-journey-ui-ready={uiReady ? 'true' : 'false'}>
      <div className={styles.row}>
        <span className={styles.progress} data-testid="journey-progress">
          {progressLabel}
        </span>
        <span className={styles.separator} aria-hidden="true" />
        <span className={styles.status} data-phase={paused ? 'paused' : state.phase}>
          {statusText}
        </span>
      </div>

      <div className={styles.actions}>
        {traveling ? (
          <button
            ref={pauseRef}
            type="button"
            className={cx(styles.mapButton, paused && styles.mapButtonActive)}
            onClick={() => {
              // 「按下」和「时钟真的冻住」是两个时刻：前者是用户意图，后者是
              // 状态落定。两者之差就是 React 提交延迟，E01 要求分开记账。
              recordFallbackMark(paused ? 'resume-click' : 'pause-click');
              if (paused) {
                resume();
              } else {
                pause();
              }
            }}
            data-testid="journey-pause"
            aria-pressed={paused}
          >
            {paused ? '继续穿梭' : '暂停'}
          </button>
        ) : null}

        <AudioToggle />
        {/* G21 简化流程：无星图自由探索入口（只能向前）。 */}
        {labCandidate === 'G21' || labCandidate === 'G22' ? null : (
        <button
          type="button"
          className={cx(styles.mapButton, mapOpen && styles.mapButtonActive)}
          onClick={onToggleMap}
          aria-expanded={mapOpen}
          aria-controls="journey-directory"
          disabled={!canOpenMap}
        >
          星图
        </button>
        )}

        {labCandidate !== 'G21' && labCandidate !== 'G22'
          && (state.phase === 'traveling' || state.phase === 'arrived') ? (
          <button
            type="button"
            className={styles.skipButton}
            onClick={skip}
            data-testid="journey-skip"
          >
            跳过旅程
          </button>
        ) : null}
      </div>

      {mapOpen ? (
        <div className={styles.directory} id="journey-directory">
          <p className={styles.directoryHint}>选择一颗星，从当前位置前往</p>
          <ul className={styles.directoryList}>
            {narrativeNodes.map((node) => {
              const visited = state.visited.includes(node.id);
              const current = state.focusId === node.id;

              return (
                <li key={node.id}>
                  <button
                    type="button"
                    className={cx(
                      styles.directoryItem,
                      visited && styles.directoryItemVisited,
                      current && styles.directoryItemCurrent,
                    )}
                    onClick={() => handleSelect(node.id)}
                    aria-current={current ? 'true' : undefined}
                  >
                    <span className={styles.directoryIndex}>
                      {String(node.routeMetadata.step).padStart(2, '0')}
                    </span>
                    <span className={styles.directoryTitle}>{node.title}</span>
                    <span className={styles.directoryState}>{visited ? '已点亮' : '未抵达'}</span>
                  </button>
                </li>
              );
            })}
          </ul>
        </div>
      ) : null}
    </div>
  );
}
