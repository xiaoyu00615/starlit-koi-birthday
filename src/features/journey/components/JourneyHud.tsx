import { cx } from '@/shared/utils/cx';

import { useJourney } from '../state/useJourney';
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
  const { state, progressLabel, arrivedCount, narrativeNodes, focusNode, pause, resume, skip } =
    useJourney();

  const traveling = state.phase === 'traveling';
  const paused = state.paused;
  const settled = state.phase === 'arrived' || state.phase === 'completed';
  // 星图在飞行中收起；暂停时允许打开——镜头已经冻住，看地图是安全动作。
  const canOpenMap = settled || paused;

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
    <div className={styles.hud}>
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
            type="button"
            className={cx(styles.mapButton, paused && styles.mapButtonActive)}
            onClick={paused ? resume : pause}
            data-testid="journey-pause"
            aria-pressed={paused}
          >
            {paused ? '继续穿梭' : '暂停'}
          </button>
        ) : null}

        <AudioToggle />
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

        {state.phase === 'traveling' || state.phase === 'arrived' ? (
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
