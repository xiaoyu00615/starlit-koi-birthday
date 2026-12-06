import { beforeEach, describe, expect, it } from 'vitest';

import { FIRST_NODE_ID } from '../data/nodes';
import { STAR_NODE_IDS } from '../data/node-ids';
import { createJourneyState, journeyReducer, normalizeRestoredState } from './journey-machine';

import {
  JOURNEY_SEED_KEY,
  JOURNEY_STORAGE_KEY,
  clearJourneyState,
  loadJourneyState,
  parseJourneyState,
  readStoredSeed,
  saveJourneyState,
  writeStoredSeed,
} from './journey-storage';

const SEED = 20260421;
const ORDER = [...STAR_NODE_IDS];

function validPayload(): Record<string, unknown> {
  return {
    seed: SEED,
    order: ORDER,
    phase: 'arrived',
    paused: false,
    focusId: ORDER[1],
    visited: [ORDER[0], ORDER[1]],
    blessings: { [ORDER[0] as string]: '第一句', [ORDER[1] as string]: '第二句' },
    usedTemplateIds: ['t-1', 't-2'],
  };
}

beforeEach(() => {
  window.sessionStorage.clear();
});

describe('parseJourneyState：外部数据收敛', () => {
  it('合法存档解析出与写入一致的状态', () => {
    const parsed = parseJourneyState(validPayload());

    expect(parsed).not.toBeNull();
    expect(parsed?.seed).toBe(SEED);
    expect(parsed?.phase).toBe('arrived');
    expect(parsed?.focusId).toBe(ORDER[1]);
    expect(parsed?.visited).toEqual([ORDER[0], ORDER[1]]);
    // 进度不再单独存储：它就是 visited.length。
    expect(parsed && 'progress' in parsed).toBe(false);
  });

  it('非对象、null、字符串一律返回 null', () => {
    expect(parseJourneyState(null)).toBeNull();
    expect(parseJourneyState('{}')).toBeNull();
    expect(parseJourneyState(42)).toBeNull();
  });

  it('损坏的 JSON 由 loadJourneyState 兜住，不抛错', () => {
    window.sessionStorage.setItem(JOURNEY_STORAGE_KEY, '{not json');
    expect(loadJourneyState()).toBeNull();
  });

  it('种子非法则整份丢弃', () => {
    expect(parseJourneyState({ ...validPayload(), seed: '' })).toBeNull();
    expect(parseJourneyState({ ...validPayload(), seed: Number.NaN })).toBeNull();
  });

  it('顺序不完整 / 有重复 / 含未知 id 都丢弃', () => {
    expect(parseJourneyState({ ...validPayload(), order: ORDER.slice(0, 3) })).toBeNull();

    const duplicated = [...ORDER];
    duplicated[1] = duplicated[0]!;
    expect(parseJourneyState({ ...validPayload(), order: duplicated })).toBeNull();

    const polluted = [...ORDER];
    polluted[0] = 'overview' as never;
    expect(parseJourneyState({ ...validPayload(), order: polluted })).toBeNull();
  });

  it('未定义的 phase 丢弃（含本轮新增的 skipped 之外的乱码）', () => {
    expect(parseJourneyState({ ...validPayload(), phase: 'flying' })).toBeNull();
    expect(parseJourneyState({ ...validPayload(), phase: 'completed ' })).toBeNull();
    expect(parseJourneyState({ ...validPayload(), phase: 3 })).toBeNull();
  });

  it('skipped 是合法阶段', () => {
    expect(parseJourneyState({ ...validPayload(), phase: 'skipped' })?.phase).toBe('skipped');
  });

  it('旧存档的 progress 字段：合法则忽略，非法（非整数 / 越界 / 非数字）整份丢弃', () => {
    // 旧语义下 progress 是「最大下标」，新契约里它是派生值，读入即丢。
    expect(parseJourneyState({ ...validPayload(), progress: 1 })).not.toBeNull();
    expect(parseJourneyState({ ...validPayload(), progress: -1 })).not.toBeNull();

    expect(parseJourneyState({ ...validPayload(), progress: 99 })).toBeNull();
    expect(parseJourneyState({ ...validPayload(), progress: -8 })).toBeNull();
    expect(parseJourneyState({ ...validPayload(), progress: 1.5 })).toBeNull();
    expect(parseJourneyState({ ...validPayload(), progress: '1' })).toBeNull();
  });

  it('focusId 不在 order 里时置空，而不是带着幽灵焦点渲染', () => {
    expect(parseJourneyState({ ...validPayload(), focusId: 'nope' })?.focusId).toBeNull();
    expect(parseJourneyState({ ...validPayload(), focusId: 7 })?.focusId).toBeNull();
  });

  it('visited 含未知 id 视为脏数据整份丢弃（不再静默保留一半）', () => {
    expect(parseJourneyState({ ...validPayload(), visited: [ORDER[0], 'ghost'] })).toBeNull();
    expect(parseJourneyState({ ...validPayload(), visited: 'departure' })).toBeNull();
  });

  it('visited 重复项被去重，计数不会虚高', () => {
    const parsed = parseJourneyState({
      ...validPayload(),
      visited: [ORDER[0], ORDER[0], ORDER[1], ORDER[1]],
    });

    expect(parsed?.visited).toEqual([ORDER[0], ORDER[1]]);
    expect(parsed?.visited).toHaveLength(2);
  });

  it('blessings 里不属于本次路线或非字符串的键被剔除', () => {
    const parsed = parseJourneyState({
      ...validPayload(),
      blessings: { [ORDER[0] as string]: '保留', ghost: '丢弃', [ORDER[2] as string]: 123 },
    });

    expect(parsed?.blessings).toEqual({ [ORDER[0] as string]: '保留' });
  });

  it('缺失的可选字段退化为安全默认值', () => {
    const parsed = parseJourneyState({ seed: SEED, order: ORDER, phase: 'idle' });

    expect(parsed?.focusId).toBeNull();
    expect(parsed?.paused).toBe(false);
    expect(parsed?.visited).toEqual([]);
    expect(parsed?.blessings).toEqual({});
    expect(parsed?.usedTemplateIds).toEqual([]);
  });

  it('存储里的 paused=true 不会被恢复成暂停态（暂停不跨会话）', () => {
    expect(parseJourneyState({ ...validPayload(), paused: true })?.paused).toBe(false);
  });

  it('不一致的完成状态：解析保留，但归一化后必须降级', () => {
    const parsed = parseJourneyState({
      ...validPayload(),
      phase: 'completed',
      visited: [ORDER[0]],
      focusId: ORDER[0],
    });

    expect(parsed).not.toBeNull();
    const normalized = normalizeRestoredState(parsed!);
    expect(normalized.phase).not.toBe('completed');
    expect(normalized.visited).toHaveLength(1);
  });
});

describe('sessionStorage 往返', () => {
  it('保存后能读回同一份状态', () => {
    const state = journeyReducer(
      journeyReducer(createJourneyState(SEED), { type: 'begin' }),
      { type: 'arrive', nodeId: FIRST_NODE_ID },
    );

    saveJourneyState(state);
    expect(loadJourneyState()).toEqual(state);
  });

  it('没有存档时返回 null', () => {
    expect(loadJourneyState()).toBeNull();
  });

  it('clearJourneyState 清掉旅程存档', () => {
    saveJourneyState(createJourneyState(SEED));
    clearJourneyState();
    expect(window.sessionStorage.getItem(JOURNEY_STORAGE_KEY)).toBeNull();
  });

  it('种子单独存取，与旅程进度解耦', () => {
    expect(readStoredSeed()).toBeNull();

    writeStoredSeed(SEED);
    expect(window.sessionStorage.getItem(JOURNEY_SEED_KEY)).toBe(String(SEED));
    expect(readStoredSeed()).toBe(SEED);
  });

  it('存储里是脏种子时读回 null', () => {
    window.sessionStorage.setItem(JOURNEY_SEED_KEY, '   ');
    expect(readStoredSeed()).toBeNull();
  });

  it('存储被禁用时不影响当前会话', () => {
    const descriptor = Object.getOwnPropertyDescriptor(window, 'sessionStorage');
    // 模拟隐私模式 / 被策略禁用：连取用 storage 都会抛。
    Object.defineProperty(window, 'sessionStorage', {
      configurable: true,
      get() {
        throw new Error('SecurityError: storage disabled');
      },
    });

    try {
      expect(() => saveJourneyState(createJourneyState(SEED))).not.toThrow();
      expect(loadJourneyState()).toBeNull();
      expect(readStoredSeed()).toBeNull();
      expect(() => clearJourneyState()).not.toThrow();
    } finally {
      Object.defineProperty(window, 'sessionStorage', descriptor!);
    }
  });
});
