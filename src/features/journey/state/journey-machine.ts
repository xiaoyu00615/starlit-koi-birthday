import type { JourneyState, StarNodeId } from '../types';

import { pickBlessing } from '../data/blessing-picker';
import { getStarNode } from '../data/nodes';
import { createJourneyOrder } from '../data/route';

export type JourneyAction =
  | { type: 'begin' }
  | { type: 'arrive'; nodeId: StarNodeId }
  | { type: 'advance' }
  | { type: 'focus'; nodeId: StarNodeId }
  | { type: 'pause' }
  | { type: 'resume' }
  | { type: 'complete' }
  | { type: 'skip' }
  | { type: 'restart'; seed: number }
  | { type: 'restore'; state: JourneyState };

export function createJourneyState(seed: number): JourneyState {
  return {
    seed,
    order: createJourneyOrder(seed),
    focusId: null,
    phase: 'idle',
    paused: false,
    visited: [],
    blessings: {},
    usedTemplateIds: [],
  };
}

/** 访问集合里是否已有这颗星。 */
function hasVisited(state: JourneyState, nodeId: StarNodeId): boolean {
  return state.visited.includes(nodeId);
}

/**
 * 抵达一颗星的共用收尾：入访问集合（去重）+ 抽一条没被用过的祝福。
 *
 * 已访问过的星不重新抽文案——它的祝福在第一次点亮时就定下了，
 * 反复来访必须看到同一句话，否则「永恒」这件事就不成立了。
 */
function settleArrival(
  state: JourneyState,
  nodeId: StarNodeId,
  options: { ignorePaused?: boolean } = {},
): JourneyState | null {
  if (!options.ignorePaused && state.paused) {
    // 时钟被用户冻住时不该有抵达事件；真发生了说明调用方搞错了顺序，忽略即可。
    return null;
  }

  const node = getStarNode(nodeId);
  const alreadyVisited = hasVisited(state, nodeId);
  const existing = state.blessings[nodeId];
  const pick = existing ? null : pickBlessing(node, state.seed, state.usedTemplateIds);

  return {
    ...state,
    phase: 'arrived',
    paused: false,
    focusId: nodeId,
    visited: alreadyVisited ? state.visited : [...state.visited, nodeId],
    blessings: pick ? { ...state.blessings, [nodeId]: pick.text } : state.blessings,
    usedTemplateIds: pick
      ? [...state.usedTemplateIds, pick.templateId]
      : state.usedTemplateIds,
  };
}

/**
 * 旅程状态机。
 *
 * 只描述「发生了什么」，不描述「镜头怎么飞」：
 * 位移由引擎的轨道规划负责，这里只决定「该去哪颗星」。
 * 因此这个 reducer 可以在没有 WebGL 的环境里完整测试。
 *
 * 进度契约（M01-R1.1 / F01）：
 * - **进度就是 `visited.length`**，不存在第二个可推导的进度字段。
 * - 下一颗星是「路线顺序里第一个未访问的节点」，不是「上次下标 + 1」。
 * - 只有七颗全部进过访问集合，才允许进入 `completed`。
 *
 * 上一版用 `progress = max(progress, order.indexOf(id))` 存了个「最大下标」，
 * 并用它 +1 决定下一颗星。随机访问之后这个数字既不是访问数量、
 * 也不是路线位置，于是出现「先看最后一颗 = 07 / 07」和提前完成。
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
        paused: false,
      };
    }

    case 'arrive': {
      if (state.phase !== 'traveling' || state.focusId !== action.nodeId) {
        return state;
      }

      return settleArrival(state, action.nodeId) ?? state;
    }

    case 'advance': {
      if (state.phase !== 'arrived') {
        return state;
      }

      const nextId = firstUnvisited(state);

      if (nextId) {
        return { ...state, focusId: nextId, phase: 'traveling', paused: false };
      }

      // 没有未访问节点 ⇒ 七颗都点亮了，这一趟走完。
      return { ...state, phase: 'completed', paused: false };
    }

    case 'focus': {
      if (state.focusId === action.nodeId && state.phase === 'arrived') {
        return state;
      }

      return {
        ...state,
        focusId: action.nodeId,
        phase: 'traveling',
        paused: false,
      };
    }

    case 'pause': {
      if (state.phase !== 'traveling' || state.paused) {
        return state;
      }
      return { ...state, paused: true };
    }

    case 'resume': {
      if (state.phase !== 'traveling' || !state.paused) {
        return state;
      }
      return { ...state, paused: false };
    }

    case 'complete': {
      if (state.phase === 'completed') {
        return state;
      }
      // 只有真的点亮了七颗才允许正式完成，否则调用方是在伪造结局。
      if (!selectCanComplete(state)) {
        return state;
      }
      return { ...state, phase: 'completed', paused: false };
    }

    case 'skip': {
      if (state.phase === 'completed' || state.phase === 'skipped') {
        return state;
      }
      // 跳过是明确记录，不是「假装走完了」：访问集合一个字都不改。
      return { ...state, phase: 'skipped', paused: false };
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

/** 路线顺序里第一个还没访问过的节点。 */
function firstUnvisited(state: JourneyState): StarNodeId | null {
  for (const id of state.order) {
    if (!state.visited.includes(id)) {
      return id;
    }
  }
  return null;
}

export function selectNextNodeId(state: JourneyState): StarNodeId | null {
  return firstUnvisited(state);
}

/** 已点亮的星数量——这就是进度本身。 */
export function selectArrivedCount(state: JourneyState): number {
  return state.visited.length;
}

/** 七颗是否全部点亮：完成界面的唯一开关。 */
export function selectCanComplete(state: JourneyState): boolean {
  return state.visited.length === state.order.length;
}

/** 形如 `02 / 07` 的进度标签；一颗都没点亮时显示 `— / 07`。 */
export function selectProgressLabel(state: JourneyState): string {
  const total = String(state.order.length).padStart(2, '0');
  const count = state.visited.length;
  const current = count === 0 ? '—' : String(count).padStart(2, '0');
  return `${current} / ${total}`;
}

/* ------------------------------ 存档归一化 ------------------------------ */

function sameState(left: JourneyState, right: JourneyState): boolean {
  return (
    left.seed === right.seed &&
    left.phase === right.phase &&
    left.paused === right.paused &&
    left.focusId === right.focusId &&
    left.order === right.order &&
    left.visited === right.visited &&
    left.blessings === right.blessings &&
    left.usedTemplateIds === right.usedTemplateIds
  );
}

/**
 * 把任意来源的状态收敛成一个**合法**状态。
 *
 * 原则：
 * 1. 只做「能确定用户意图」的修复，不制造未发生的访问；
 * 2. 任何不确定的情况退回更保守的阶段（completed → arrived → idle）；
 * 3. 暂停标记不跨会话保留（刷新后一定是可继续的）；
 * 4. 已经合法的状态原样返回同一个对象——归一化不该无条件触发重渲染。
 *
 * 飞行中途被刷新这种最常见的情况：镜头位置没存，所以让旅程落在目标节点上
 * （用户视觉上本来就要到那儿），这一颗计入访问集合。除此之外不会凭空加星。
 */
export function normalizeRestoredState(state: JourneyState): JourneyState {
  const order = state.order;
  const validIds = new Set<StarNodeId>(order);

  const visited: StarNodeId[] = [];
  for (const id of state.visited) {
    if (validIds.has(id) && !visited.includes(id)) {
      visited.push(id);
    }
  }

  const focusId = state.focusId && validIds.has(state.focusId) ? state.focusId : null;

  const blessings: Partial<Record<StarNodeId, string>> = {};
  for (const [key, text] of Object.entries(state.blessings)) {
    if (typeof text === 'string' && validIds.has(key as StarNodeId)) {
      blessings[key as StarNodeId] = text;
    }
  }

  const unknownVisited = state.visited.some((id) => !validIds.has(id));
  const visitedNeedsRepair =
    unknownVisited ||
    visited.length !== state.visited.length ||
    visited.some((id, index) => id !== state.visited[index]);

  const blessingKeys = Object.keys(blessings);
  const blessingsNeedRepair =
    blessingKeys.length !== Object.keys(state.blessings).length ||
    blessingKeys.some(
      (key) => state.blessings[key as StarNodeId] !== blessings[key as StarNodeId],
    );

  const templatesNeedRepair =
    state.usedTemplateIds.some((id) => typeof id !== 'string') ||
    new Set(state.usedTemplateIds).size !== state.usedTemplateIds.length;

  const base: JourneyState = {
    ...state,
    paused: false,
    visited: visitedNeedsRepair ? visited : state.visited,
    focusId,
    blessings: blessingsNeedRepair ? blessings : state.blessings,
    usedTemplateIds: templatesNeedRepair
      ? [...new Set(state.usedTemplateIds.filter((id) => typeof id === 'string'))]
      : state.usedTemplateIds,
  };

  const repair = (candidate: JourneyState): JourneyState =>
    sameState(candidate, state) ? state : candidate;

  switch (state.phase) {
    case 'traveling': {
      // 没有目标就无法解释「正在飞」——退回未出发，而不是留在运行态。
      if (!focusId) {
        return repair({ ...base, phase: 'idle' });
      }
      // 落到目标节点：这一颗本来就该到，计入访问是诚实的。
      return repair(settleArrival(base, focusId, { ignorePaused: true }) ?? base);
    }

    case 'arrived': {
      if (!focusId) {
        return repair({ ...base, phase: 'idle' });
      }
      return repair(
        settleArrival({ ...base, phase: 'traveling' }, focusId, { ignorePaused: true }) ?? base,
      );
    }

    case 'completed': {
      // 访问不足却声称完成：降级到「已抵达当前节点」，绝不保留假结局。
      if (visited.length < order.length) {
        if (!focusId) {
          return repair({ ...base, phase: 'idle' });
        }
        return repair(
          settleArrival({ ...base, phase: 'traveling' }, focusId, { ignorePaused: true }) ?? base,
        );
      }
      return repair({ ...base, phase: 'completed' });
    }

    case 'skipped': {
      return repair({ ...base, phase: 'skipped' });
    }

    default: {
      return repair({ ...base, phase: 'idle', focusId: null });
    }
  }
}
