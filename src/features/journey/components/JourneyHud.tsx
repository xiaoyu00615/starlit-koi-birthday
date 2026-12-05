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
 * 旅程抬头显示：进度、状态、音乐、星图。
 * 刻意做得很轻——沉浸页上任何"面板感"都会破坏星空。
 */
export function JourneyHud({ mapOpen, onToggleMap, onCloseMap }: JourneyHudProps) {
  const { state, progressLabel, arrivedCount, narrativeNodes, focusNode } = useJourney();

  const traveling = state.phase === 'traveling';

  const handleSelect = (id: StarNodeId) => {
    onCloseMap();

    if (state.phase !== 'arrived' && state.phase !== 'completed') {
      return;
    }

    focusNode(id);
  };

  return (
    <div className={styles.hud}>
      <div className={styles.row}>
        <span className={styles.progress} data-testid="journey-progress">
          {progressLabel}
        </span>
        <span className={styles.separator} aria-hidden="true" />
        <span className={styles.status} data-phase={state.phase}>
          {traveling ? '正在穿越星轨' : `已点亮 ${arrivedCount} 颗`}
        </span>
      </div>

      <div className={styles.actions}>
        <AudioToggle />
        <button
          type="button"
          className={cx(styles.mapButton, mapOpen && styles.mapButtonActive)}
          onClick={onToggleMap}
          aria-expanded={mapOpen}
          aria-controls="journey-directory"
          disabled={traveling}
        >
          星图
        </button>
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
