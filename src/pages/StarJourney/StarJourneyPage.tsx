import { useEffect, useState } from 'react';

import { CompletionPanel } from '@/features/journey/components/CompletionPanel';
import { JourneyHud } from '@/features/journey/components/JourneyHud';
import { NodeReveal } from '@/features/journey/components/NodeReveal';
import { SpeedVeil } from '@/features/journey/components/SpeedVeil';
import { useJourney } from '@/features/journey/state/useJourney';

import styles from './StarJourneyPage.module.css';

/**
 * 星轨穿梭。
 *
 * 页面本身不画任何星体：三维场景由 RootLayout 上的舞台负责，
 * 这里只呈现「状态」——正在去哪、到了哪、剩下几颗。
 * 直接打开 /journey 或刷新时会自动从当前进度继续。
 */
export function StarJourneyPage() {
  const {
    state,
    currentNode,
    currentBlessing,
    progressLabel,
    isFinal,
    begin,
    advance,
    complete,
  } = useJourney();

  const [mapRequested, setMapRequested] = useState(false);

  useEffect(() => {
    if (state.phase === 'idle') {
      begin();
    }
  }, [state.phase, begin]);

  const traveling = state.phase === 'traveling';

  // 星图在飞行中恒为收起：用推导而不是「effect 里 setState」，避免多一次渲染。
  const mapOpen = mapRequested && !traveling;
  const liveMessage = traveling
    ? `正在前往${currentNode?.title ?? '下一颗星'}`
    : state.phase === 'arrived' && currentNode
      ? `已抵达${currentNode.title}`
      : '';

  return (
    <div className={styles.page}>
      <h1 className="memoria-visually-hidden">星轨穿梭</h1>

      <p className="memoria-visually-hidden" aria-live="polite">
        {liveMessage}
      </p>

      <SpeedVeil active={traveling} />

      <JourneyHud
        mapOpen={mapOpen}
        onToggleMap={() => setMapRequested((open) => !open)}
        onCloseMap={() => setMapRequested(false)}
      />

      {state.phase === 'arrived' && currentNode && currentBlessing ? (
        <NodeReveal
          node={currentNode}
          blessing={currentBlessing}
          progressLabel={progressLabel}
          isFinal={isFinal}
          onAdvance={() => {
            setMapRequested(false);
            if (isFinal) {
              complete();
            } else {
              advance();
            }
          }}
          onOpenMap={() => setMapRequested(true)}
          obscured={mapOpen}
        />
      ) : null}

      {state.phase === 'completed' ? <CompletionPanel /> : null}
    </div>
  );
}
