import { useEffect, useState } from 'react';

import { Button } from '@/components/common/Button';
import { CompletionPanel } from '@/features/journey/components/CompletionPanel';
import { JourneyHud } from '@/features/journey/components/JourneyHud';
import { JourneySkipped } from '@/features/journey/components/JourneySkipped';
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
    state, currentNode, currentBlessing, progressLabel, canComplete,
    begin, advance, complete, labCandidate,
  } = useJourney();

  const [mapRequested, setMapRequested] = useState(false);

  // G18/G19 入场门：idle 不自动出发，先呈现入场界面，
  // 点击「开始探索」才飞第一颗星（修复入场缺失/直飞第二颗）。
  // G19 入场是空星空：七星与主线隐藏，点击后镜头前移、
  // 首星渐渐进入视野。其它候选（含正式默认 G7）保持原行为。
  const entryGate = (labCandidate === 'G18' || labCandidate === 'G19')
    && state.phase === 'idle';
  const isG19 = labCandidate === 'G19';
  // G19 点击开始后入场文案淡出（不硬切）：入场飞行期间
  // 保留面板做 CSS 淡出动画，指针穿透不挡画面。
  const entryFading = isG19 && state.phase === 'traveling'
    && state.visited.length === 0;
  useEffect(() => {
    if (state.phase === 'idle' && labCandidate !== 'G18' && labCandidate !== 'G19') {
      begin();
    }
  }, [state.phase, begin, labCandidate]);

  const traveling = state.phase === 'traveling';
  const paused = state.paused;

  // 星图在飞行中恒为收起：用推导而不是「effect 里 setState」，避免多一次渲染。
  const mapOpen = mapRequested && (!traveling || paused);
  const liveMessage = traveling
    ? paused
      ? '已暂停'
      : `正在前往${currentNode?.title ?? '下一颗星'}`
    : state.phase === 'arrived' && currentNode
      ? `已抵达${currentNode.title}`
      : state.phase === 'skipped'
        ? '已跳过这趟旅程'
        : '';

  return (
    <div className={styles.page}>
      <h1 className="memoria-visually-hidden">星轨穿梭</h1>

      <p className="memoria-visually-hidden" aria-live="polite">
        {liveMessage}
      </p>

      {/* 光幕只在真的在飞时出现：暂停时画面必须完全静止，否则「暂停」是假的。 */}
      <SpeedVeil active={traveling && !paused} />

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
          canComplete={canComplete}
          onAdvance={() => {
            setMapRequested(false);
            if (canComplete) {
              complete();
            } else {
              advance();
            }
          }}
          onOpenMap={() => setMapRequested(true)}
          obscured={mapOpen}
        />
      ) : null}

      {entryGate || entryFading ? (
        <div
          className={entryFading ? `${styles.entry} ${styles.entryFading}` : styles.entry}
          data-testid="journey-entry"
          aria-hidden={entryFading || undefined}
        >
          <p className={styles.entryEyebrow}>MEMORIA · 星域记忆</p>
          <h2 className={styles.entryTitle}>
            {isG19 ? '星空还没有展开。' : '七颗星，一条星旋。'}
          </h2>
          <p className={styles.entryLede}>
            {isG19
              ? '点击开始，镜头向前，第一颗星会慢慢进入视野。'
              : '从第一颗星出发，沿星旋逐颗走完，再沿八字回程走回来。'}
          </p>
          {entryGate ? <Button onClick={begin}>开始探索</Button> : null}
          <p className={styles.entryHint}>
            {isG19
              ? '这段入场会走得慢一些，看星尘向后退去。'
              : '点击开始，镜头会平滑飞向第一颗星。'}
          </p>
        </div>
      ) : null}

      {state.phase === 'completed' ? <CompletionPanel /> : null}
      {state.phase === 'skipped' ? <JourneySkipped /> : null}
    </div>
  );
}
