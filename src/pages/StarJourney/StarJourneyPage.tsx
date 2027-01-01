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
    begin, advance, complete, labCandidate, focusNode, requestOverview, g22Info,
  } = useJourney();
  const isG20 = labCandidate === 'G20';
  const isG21 = labCandidate === 'G21' || labCandidate === 'G22';
  const isG22 = labCandidate === 'G22';
  // G20：是否已完成过一遍（终局拉起停稳展示过选项）。
  // 完成前抵达最后一颗只提示拉起、不早弹完成/重来；
  // 完成后自由探索介绍里提供「看全景」再回选项。
  const [completedOnce, setCompletedOnce] = useState(false);
  const [completedPhase, setCompletedPhase] = useState(state.phase);
  if (completedPhase !== state.phase) {
    setCompletedPhase(state.phase);
    if (state.phase === 'completed') setCompletedOnce(true);
    if (state.phase === 'idle') setCompletedOnce(false);
  }

  const [mapRequested, setMapRequested] = useState(false);

  // G18/G19 入场门：idle 不自动出发，先呈现入场界面，
  // 点击「开始探索」才飞第一颗星（修复入场缺失/直飞第二颗）。
  // G19 入场是空星空：七星与主线隐藏，点击后镜头前移、
  // 首星渐渐进入视野。其它候选（含正式默认 G7）保持原行为。
  const entryGate = (labCandidate === 'G18' || labCandidate === 'G19' || isG20 || isG21)
    && state.phase === 'idle';
  const isG19 = labCandidate === 'G19' || isG20 || isG21;
  // G19 点击开始后入场文案淡出（不硬切）：入场飞行期间
  // 保留面板做 CSS 淡出动画，指针穿透不挡画面。
  const entryFading = isG19 && state.phase === 'traveling'
    && state.visited.length === 0;
  useEffect(() => {
    if (state.phase === 'idle' && labCandidate !== 'G18' && labCandidate !== 'G19' && labCandidate !== 'G20' && labCandidate !== 'G21' && labCandidate !== 'G22') {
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
          planet={isG22 ? g22Info?.planets.find((p) => p.nodeId === currentNode.id) : undefined}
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
          g21Nav={isG21 ? {
            // G21 只能向前：下一个 = advance（下一颗未访问星，
            // 普通沿线飞行）；最后一颗无下一个，只等终局拉起。
            onNext: canComplete ? null : () => { setMapRequested(false); advance(); },
            finalePending: canComplete && !completedOnce,
          } : undefined}
          g20Nav={isG20 ? (() => {
            const index = state.order.indexOf(currentNode.id);
            const prevId = index > 0 ? state.order[index - 1] : undefined;
            const nextId = index >= 0 && index < state.order.length - 1
              ? state.order[index + 1] : undefined;
            return {
              onPrev: prevId ? () => { setMapRequested(false); focusNode(prevId, 'line'); } : null,
              onNext: nextId ? () => { setMapRequested(false); focusNode(nextId, 'line'); } : null,
              onOverview: canComplete && completedOnce ? requestOverview : null,
              finalePending: canComplete && !completedOnce,
            };
          })() : undefined}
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
              ? (isG21
                ? (isG22 ? '每次打开都是新的随机线路与行星，沿星轨一直向前走完七颗。' : '沿星轨一直向前，逐颗走完七颗星，最后看完整星图。')
                : isG20 ? '镜头向前穿梭，星尘向后退去，第一颗星迎面变大。' : '这段入场会走得慢一些，看星尘向后退去。')
              : '点击开始，镜头会平滑飞向第一颗星。'}
          </p>
        </div>
      ) : null}

      {state.phase === 'completed' ? <CompletionPanel /> : null}
      {state.phase === 'skipped' ? <JourneySkipped /> : null}
    </div>
  );
}
