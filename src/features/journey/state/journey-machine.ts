import type { JourneyState, StarNodeId } from '../types';

import { pickBlessing } from '../data/blessing-picker';
import { getStarNode } from '../data/nodes';
import { createJourneyOrder } from '../data/route';

export type JourneyAction =
  | { type: 'begin' }
  | { type: 'arrive'; nodeId: StarNodeId }
  | { type: 'advance' }
  | { type: 'focus'; nodeId: StarNodeId }
  | { type: 'complete' }
  | { type: 'restart'; seed: number }
  | { type: 'restore'; state: JourneyState };

export function createJourneyState(seed: number): JourneyState {
  return {
    seed,
    order: createJourneyOrder(seed),
    progress: -1,
    focusId: null,
    phase: 'idle',
    visited: [],
    blessings: {},
    usedTemplateIds: [],
  };
}

/**
 * 旅程状态机。
 *
 * 只描述「发生了什么」，不描述「镜头怎么飞」：
 * 位移由引擎的 CameraMotion 负责，这里只决定「该去哪颗星」。
 * 因此这个 reducer 可以在没有 WebGL 的环境里完整测试。
 */
export function journeyReducer(state: JourneyState, action: JourneyAction): JourneyState {
  switch (action.type) {
    case 'begin': {
      if (state.phase !== 'idle') {
        return state;
      }
      return {
        ...state,
        focusId: state.order[0] ?? null,
        phase: 'traveling',
      };
    }

    case 'arrive': {
      if (state.phase !== 'traveling' || state.focusId !== action.nodeId) {
        return state;
      }

      const index = state.order.indexOf(action.nodeId);
      const alreadyBlessed = state.blessings[action.nodeId];
      const node = getStarNode(action.nodeId);

      const pick = alreadyBlessed
        ? null
        : pickBlessing(node, state.seed, state.usedTemplateIds);

      return {
        ...state,
        phase: 'arrived',
        progress: Math.max(state.progress, index),
        visited: state.visited.includes(action.nodeId)
          ? state.visited
          : [...state.visited, action.nodeId],
        blessings: pick
          ? { ...state.blessings, [action.nodeId]: pick.text }
          : state.blessings,
        usedTemplateIds: pick
          ? [...state.usedTemplateIds, pick.templateId]
          : state.usedTemplateIds,
      };
    }

    case 'advance': {
      if (state.phase !== 'arrived') {
        return state;
      }

      const nextIndex = state.progress + 1;
      const nextId = state.order[nextIndex];

      if (!nextId) {
        return { ...state, phase: 'completed' };
      }

      return {
        ...state,
        focusId: nextId,
        phase: 'traveling',
      };
    }

    case 'focus': {
      // 已经停在这颗星上，不需要再飞一次。
      if (state.focusId === action.nodeId && state.phase === 'arrived') {
        return state;
      }

      return {
        ...state,
        focusId: action.nodeId,
        phase: 'traveling',
      };
    }

    case 'complete': {
      if (state.phase === 'completed') {
        return state;
      }
      return { ...state, phase: 'completed' };
    }

    case 'restart': {
      return createJourneyState(action.seed);
    }

    case 'restore': {
      return action.state;
    }

    default:
      return state;
  }
}

/* ---------------------------------- 选择器 --------------------------------- */

export function selectNextNodeId(state: JourneyState): StarNodeId | null {
  return state.order[state.progress + 1] ?? null;
}

export function selectIsFinalNode(state: JourneyState): boolean {
  return state.progress >= state.order.length - 1;
}

/** 形如 `01 / 07` 的进度标签；未出发时显示 `— / 07`。 */
export function selectProgressLabel(state: JourneyState): string {
  const total = String(state.order.length).padStart(2, '0');
  const current = state.progress < 0 ? '—' : String(state.progress + 1).padStart(2, '0');
  return `${current} / ${total}`;
}

export function selectArrivedCount(state: JourneyState): number {
  return state.visited.length;
}

/** 恢复存档时的归一化：飞行中途被打断，一律落到「已抵达」。 */
export function normalizeRestoredState(state: JourneyState): JourneyState {
  if (state.phase !== 'traveling' || !state.focusId) {
    return state;
  }

  const index = state.order.indexOf(state.focusId);
  const node = getStarNode(state.focusId);
  const existing = state.blessings[state.focusId];

  const pick = existing ? null : pickBlessing(node, state.seed, state.usedTemplateIds);

  return {
    ...state,
    phase: 'arrived',
    progress: Math.max(state.progress, index),
    visited: state.visited.includes(state.focusId)
      ? state.visited
      : [...state.visited, state.focusId],
    blessings: pick ? { ...state.blessings, [state.focusId]: pick.text } : state.blessings,
    usedTemplateIds: pick
      ? [...state.usedTemplateIds, pick.templateId]
      : state.usedTemplateIds,
  };
}
