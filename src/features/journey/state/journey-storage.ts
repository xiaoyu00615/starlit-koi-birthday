import { normalizeSeed } from '@/shared/utils/random';

import type { JourneyState, JourneyPhase, StarNodeId } from '../types';

import { isValidOrder } from '../data/route';

export const JOURNEY_STORAGE_KEY = 'memoria.journey.v1';
export const JOURNEY_SEED_KEY = 'memoria.journey.seed';

const PHASES: JourneyPhase[] = ['idle', 'traveling', 'arrived', 'completed', 'skipped'];

function safeStorage(): Storage | null {
  if (typeof window === 'undefined') {
    return null;
  }

  try {
    const storage = window.sessionStorage;
    const probe = '__memoria_probe__';
    storage.setItem(probe, '1');
    storage.removeItem(probe);
    return storage;
  } catch {
    // 隐私模式 / 被策略禁用：当作没有存储，旅程仍然可用，只是刷新后重置。
    return null;
  }
}

export function readStoredSeed(): number | null {
  const storage = safeStorage();
  if (!storage) {
    return null;
  }

  try {
    return normalizeSeed(storage.getItem(JOURNEY_SEED_KEY));
  } catch {
    return null;
  }
}

export function writeStoredSeed(seed: number): void {
  const storage = safeStorage();
  try {
    storage?.setItem(JOURNEY_SEED_KEY, String(seed));
  } catch {
    // 忽略：种子写不进去不影响本次会话。
  }
}

/**
 * 把外部数据收敛成合法状态。
 *
 * 储层只做「结构合法性」判断，不做语义修复：
 * - 结构不对（种子、路线、阶段、进度字段类型）整份丢弃，宁可重新开始；
 * - 语义不一致（如声称完成但没走满七颗）交给 `normalizeRestoredState` 降级处理，
 *   这样用户的星星不会因为一次脏写就全丢。
 *
 * `memoria.journey.v1` 的兼容：旧存档带一个 `progress` 字段（最大下标），
 * 新契约里进度就是 `visited.length`，所以该字段被读入校验后丢弃——
 * 它在旧语义下也只是派生值，丢掉不会损失信息。
 */
export function parseJourneyState(raw: unknown): JourneyState | null {
  if (typeof raw !== 'object' || raw === null) {
    return null;
  }

  const value = raw as Record<string, unknown>;
  const seed = normalizeSeed(value.seed);

  if (seed === null) {
    return null;
  }

  if (!Array.isArray(value.order) || !isValidOrder(value.order as string[])) {
    return null;
  }

  if (typeof value.phase !== 'string' || !PHASES.includes(value.phase as JourneyPhase)) {
    return null;
  }

  const phase = value.phase as JourneyPhase;
  const order = value.order as StarNodeId[];

  // 旧字段：存在就必须是合法整数范围内，否则视为脏数据（不是「忽略」）。
  if (value.progress !== undefined) {
    const legacy = value.progress;
    if (
      typeof legacy !== 'number' ||
      !Number.isInteger(legacy) ||
      legacy < -1 ||
      legacy > order.length - 1
    ) {
      return null;
    }
  }

  const focusId =
    typeof value.focusId === 'string' && order.includes(value.focusId as StarNodeId)
      ? (value.focusId as StarNodeId)
      : null;

  // 非数组 / 含非法元素的 visited 一律视为脏数据，不做「尽量保留」。
  if (value.visited !== undefined) {
    if (!Array.isArray(value.visited)) {
      return null;
    }
    for (const id of value.visited) {
      if (typeof id !== 'string' || !order.includes(id as StarNodeId)) {
        return null;
      }
    }
  }

  const rawVisited = (value.visited as string[] | undefined) ?? [];
  const visited: StarNodeId[] = [];
  for (const id of rawVisited as StarNodeId[]) {
    if (!visited.includes(id)) {
      visited.push(id);
    }
  }

  const blessings: Partial<Record<StarNodeId, string>> = {};
  if (typeof value.blessings === 'object' && value.blessings !== null) {
    for (const [key, text] of Object.entries(value.blessings as Record<string, unknown>)) {
      if (order.includes(key as StarNodeId) && typeof text === 'string' && text.length > 0) {
        blessings[key as StarNodeId] = text;
      }
    }
  }

  const usedTemplateIds = Array.isArray(value.usedTemplateIds)
    ? (value.usedTemplateIds as unknown[]).filter((id): id is string => typeof id === 'string')
    : [];

  return {
    seed,
    order,
    phase,
    // 暂停是「这一秒的意图」，不跨会话保留：刷新后必须是可以继续的状态。
    paused: false,
    focusId,
    visited,
    blessings,
    usedTemplateIds,
  };
}

export function loadJourneyState(): JourneyState | null {
  const storage = safeStorage();
  if (!storage) {
    return null;
  }

  try {
    const raw = storage.getItem(JOURNEY_STORAGE_KEY);
    if (!raw) {
      return null;
    }
    return parseJourneyState(JSON.parse(raw));
  } catch {
    return null;
  }
}

export function saveJourneyState(state: JourneyState): void {
  const storage = safeStorage();
  if (!storage) {
    return;
  }

  try {
    storage.setItem(JOURNEY_STORAGE_KEY, JSON.stringify(state));
  } catch {
    // 忽略：写满配额时不影响当前会话。
  }
}

export function clearJourneyState(): void {
  const storage = safeStorage();
  try {
    storage?.removeItem(JOURNEY_STORAGE_KEY);
  } catch {
    // 忽略。
  }
}
