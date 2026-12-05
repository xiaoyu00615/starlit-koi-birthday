import { normalizeSeed } from '@/shared/utils/random';

import type { JourneyState, JourneyPhase, StarNodeId } from '../types';

import { isValidOrder } from '../data/route';

export const JOURNEY_STORAGE_KEY = 'memoria.journey.v1';
export const JOURNEY_SEED_KEY = 'memoria.journey.seed';

const PHASES: JourneyPhase[] = ['idle', 'traveling', 'arrived', 'completed'];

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
 * 任何一项不合法就整份丢弃 —— 宁可重新开始，也不要带着半截脏数据渲染。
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
  const progress = typeof value.progress === 'number' ? value.progress : -1;
  const focusId =
    typeof value.focusId === 'string' && order.includes(value.focusId as StarNodeId)
      ? (value.focusId as StarNodeId)
      : null;

  const visited = Array.isArray(value.visited)
    ? (value.visited as string[]).filter((id): id is StarNodeId => order.includes(id as StarNodeId))
    : [];

  const blessings: Partial<Record<StarNodeId, string>> = {};
  if (typeof value.blessings === 'object' && value.blessings !== null) {
    for (const [key, text] of Object.entries(value.blessings as Record<string, unknown>)) {
      if (order.includes(key as StarNodeId) && typeof text === 'string') {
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
    progress: Math.max(-1, Math.min(progress, order.length - 1)),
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
