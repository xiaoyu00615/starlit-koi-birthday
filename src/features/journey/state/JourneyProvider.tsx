import { useCallback, useEffect, useMemo, useReducer, useRef, useState, type ReactNode } from 'react';

import { createSeed } from '@/shared/utils/random';
import type { G22RouteInfo } from '@/shared/types/g22';

import { getStarNode } from '../data/nodes';
import type { StarNodeId } from '../types';

import { JourneyContext, type JourneyContextValue } from './journey-context';
import {
  createJourneyState,
  journeyReducer,
  normalizeRestoredState,
  selectArrivedCount,
  selectCanComplete,
  selectNextNodeId,
  selectProgressLabel,
} from './journey-machine';
import { resolveInitialSeed } from './journey-seed';
import {
  clearJourneyState,
  loadJourneyState,
  saveJourneyState,
  writeStoredSeed,
} from './journey-storage';

function initJourney() {
  const stored = loadJourneyState();

  if (stored) {
    return normalizeRestoredState(stored);
  }

  const seed = resolveInitialSeed(import.meta.env.VITE_JOURNEY_SEED);
  writeStoredSeed(seed);
  return createJourneyState(seed);
}

/**
 * 旅程状态容器。
 * 挂载在应用根部（app/providers），因此首页与星轨页共享同一份进度，
 * 路由切换不会重置旅程。
 */
export function JourneyProvider({ children }: { children: ReactNode }) {
  const [state, dispatch] = useReducer(journeyReducer, undefined, initJourney);
  const [labCandidate, setLabCandidateState] = useState('G7');
  const [hoveredNodeId, setHoveredNodeIdState] = useState<StarNodeId | null>(null);
  const [g22Info, setG22InfoState] = useState<G22RouteInfo | null>(null);
  const setG22Info = useCallback((info: G22RouteInfo | null) => {
    setG22InfoState(info);
  }, []);
  const setHoveredNodeId = useCallback((nodeId: StarNodeId | null) => {
    setHoveredNodeIdState((current) => (current === nodeId ? current : nodeId));
  }, []);
  const setLabCandidate = useCallback((candidate: string) => {
    setLabCandidateState(candidate);
  }, []);
  const seededRef = useRef(state.seed);
  const travelIntentRef = useRef<'direct' | 'line' | null>(null);
  const [overviewRequest, setOverviewRequest] = useState(0);
  const requestOverview = useCallback(() => setOverviewRequest((v) => v + 1), []);

  useEffect(() => {
    saveJourneyState(state);
  }, [state]);

  useEffect(() => {
    if (seededRef.current !== state.seed) {
      seededRef.current = state.seed;
      writeStoredSeed(state.seed);
    }
  }, [state.seed]);

  const begin = useCallback(() => { travelIntentRef.current = 'line'; dispatch({ type: 'begin' }); }, []);
  const arrive = useCallback((nodeId: StarNodeId) => dispatch({ type: 'arrive', nodeId }), []);
  const advance = useCallback(() => { travelIntentRef.current = 'line'; dispatch({ type: 'advance' }); }, []);
  const focusNode = useCallback((nodeId: StarNodeId, intent?: 'direct' | 'line') => {
    travelIntentRef.current = intent ?? null;
    dispatch({ type: 'focus', nodeId });
  }, []);
  const pause = useCallback(() => dispatch({ type: 'pause' }), []);
  const resume = useCallback(() => dispatch({ type: 'resume' }), []);
  const complete = useCallback(() => dispatch({ type: 'complete' }), []);
  const skip = useCallback(() => dispatch({ type: 'skip' }), []);
  const restart = useCallback(() => {
    clearJourneyState();
    dispatch({ type: 'restart', seed: createSeed() });
  }, []);

  /**
   * 固定种子重启：路线由种子唯一决定，所以同一个种子每次都得到同一条路。
   *
   * 与 `restart()` 的唯一差别是种子来源；清理存档这一步完全一样——
   * 「换了路线却把旧进度带过去」是这里最容易出的错，所以两条路径共用同一段代码。
   */
  const restartWithSeed = useCallback((seed: number) => {
    clearJourneyState();
    dispatch({ type: 'restart', seed });
  }, []);

  /** 只清进度、不改种子：回到「一颗都没点亮」，路线保持原样。 */
  const resetJourney = useCallback(() => {
    clearJourneyState();
    dispatch({ type: 'restart', seed: seededRef.current });
  }, []);

  const value = useMemo<JourneyContextValue>(() => {
    const orderedNodes = state.order.map((id) => getStarNode(id));
    // 路线是随机的，但目录里显示的序号是叙事序号（01→07）；
    // 直接按访问顺序列会得到 01/06/02/04… 这样看似乱序的列表。
    const narrativeNodes = [...orderedNodes].sort(
      (left, right) => left.routeMetadata.step - right.routeMetadata.step,
    );
    const currentNode = state.focusId ? getStarNode(state.focusId) : null;
    const nextId = selectNextNodeId(state);

    return {
      state,
      orderedNodes,
      narrativeNodes,
      currentNode,
      currentBlessing: state.focusId ? state.blessings[state.focusId] ?? null : null,
      nextNode: nextId ? getStarNode(nextId) : null,
      progressLabel: selectProgressLabel(state),
      arrivedCount: selectArrivedCount(state),
      canComplete: selectCanComplete(state),
      paused: state.paused,
      begin,
      arrive,
      advance,
      focusNode,
      pause,
      resume,
      complete,
      skip,
      restart,
      restartWithSeed,
      resetJourney,
      labCandidate,
      setLabCandidate,
      hoveredNodeId,
      setHoveredNodeId,
      g22Info,
      setG22Info,
      travelIntentRef,
      overviewRequest,
      requestOverview,
    };
  }, [
    state,
    begin,
    arrive,
    advance,
    focusNode,
    pause,
    resume,
    complete,
    skip,
    restart,
    restartWithSeed,
    resetJourney,
    labCandidate,
    setLabCandidate,
    hoveredNodeId,
    setHoveredNodeId,
    g22Info,
    setG22Info,
    overviewRequest,
    requestOverview,
  ]);

  return <JourneyContext.Provider value={value}>{children}</JourneyContext.Provider>;
}
