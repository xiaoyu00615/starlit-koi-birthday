import { createContext } from 'react';

import type { JourneyState, StarNode, StarNodeId } from '../types';

export type JourneyContextValue = {
  state: JourneyState;
  /** 按本次旅程的访问顺序排列的节点（完成页用：「按你走过的顺序」）。 */
  orderedNodes: StarNode[];
  /** 按叙事顺序（01→07）排列的节点（星图目录用：序号必须连续可读）。 */
  narrativeNodes: StarNode[];
  /** 当前聚焦节点：航行中为目标，抵达后为当前。 */
  currentNode: StarNode | null;
  /** 当前节点已揭晓的祝福。 */
  currentBlessing: string | null;
  nextNode: StarNode | null;
  progressLabel: string;
  arrivedCount: number;
  isFinal: boolean;
  begin: () => void;
  arrive: (nodeId: StarNodeId) => void;
  advance: () => void;
  focusNode: (nodeId: StarNodeId) => void;
  complete: () => void;
  restart: () => void;
};

/**
 * 不给默认值：漏挂 Provider 时必须立刻抛错。
 * 否则组件会拿着 undefined 静默渲染，问题被推迟到更难定位的地方。
 */
export const JourneyContext = createContext<JourneyContextValue | undefined>(undefined);

export const JOURNEY_PROVIDER_MISSING_MESSAGE =
  'useJourney 必须位于 <JourneyProvider> 内：旅程状态只由装配层提供。';
