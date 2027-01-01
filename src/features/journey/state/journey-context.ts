import { createContext } from 'react';

import type { G22RouteInfo } from '@/shared/types/g22';

import type { JourneyState, StarNode, StarNodeId } from '../types';

export type { G22RouteInfo };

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
  /** 七颗是否全部点亮——完成界面的唯一开关。 */
  canComplete: boolean;
  /** 用户是否冻住了飞行时钟。 */
  paused: boolean;
  begin: () => void;
  arrive: (nodeId: StarNodeId) => void;
  advance: () => void;
  /**
   * 前往节点。intent='line' = 普通沿线飞行（前一个/后一个按钮）；
   * 缺省点击节点在 G20 完成旅程后为直飞，第一遍仍沿线。
   */
  focusNode: (nodeId: StarNodeId, intent?: 'direct' | 'line') => void;
  /** 最近一次飞行意图（装配层读后传给舞台）。 */
  travelIntentRef: { current: 'direct' | 'line' | null };
  /** G20「看全景」请求计数（装配层监听后触发终局拉起）。 */
  overviewRequest: number;
  requestOverview: () => void;
  pause: () => void;
  resume: () => void;
  complete: () => void;
  skip: () => void;
  restart: () => void;
  /**
   * 以**指定种子**重启：清掉旅程存档，路线由该种子唯一决定。
   *
   * 只给开发模式的旅程测试台用（`CameraLabPanel` 的「固定种子」）。
   * 用户按钮走的仍是 `restart()`——随机种子是产品行为，不该被测试入口改写。
   */
  restartWithSeed: (seed: number) => void;
  /**
   * 只清进度、**不改种子**：回到「一颗都没点亮」的初始状态。
   *
   * 与 `restartWithSeed` 分开是为了不误伤：调参的人想重放同一段路，
   * 不该因为「重置」把路线也换了。
   */
  resetJourney: () => void;
  /**
   * Camera Lab 当前候选 id（默认 'G7'）。只给 G18 入场门用：
   * G18 模式下 /journey 在 idle 时呈现入场界面、不自动 begin；
   * 其它候选（含正式默认 G7）行为不变。由舞台候选变更回调写入。
   */
  labCandidate: string;
  setLabCandidate: (candidate: string) => void;
  /**
   * G21 终局 hover/点按的节点（场景拾取写入，终局面板读）。
   * 只展示信息、不触发飞行（不自由探索）。
   */
  hoveredNodeId: StarNodeId | null;
  setHoveredNodeId: (nodeId: StarNodeId | null) => void;
  /**
   * G22 当前随机线路 + 行星组合（舞台抽取后写入）：
   * 节点介绍/终局悬停按 nodeId 查行星档案展示。
   */
  g22Info: G22RouteInfo | null;
  setG22Info: (info: G22RouteInfo | null) => void;
};

/**
 * 不给默认值：漏挂 Provider 时必须立刻抛错。
 * 否则组件会拿着 undefined 静默渲染，问题被推迟到更难定位的地方。
 */
export const JourneyContext = createContext<JourneyContextValue | undefined>(undefined);

export const JOURNEY_PROVIDER_MISSING_MESSAGE =
  'useJourney 必须位于 <JourneyProvider> 内：旅程状态只由装配层提供。';
