import { beforeEach, describe, expect, it } from 'vitest';

import { FIRST_NODE_ID } from '../data/nodes';
import { STAR_NODE_IDS } from '../data/node-ids';
import { createJourneyState, journeyReducer } from './journey-machine';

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
    progress: 1,
    focusId: ORDER[1],
    phase: 'arrived',
    visited: [ORDER[0], ORDER[1]],
    blessings: { [ORDER[0] as string]: '第一句', [ORDER[1] as string]: '第二句' },
    usedTemplateIds: ['t-1', 't-2'],
  };
}

beforeEach(() => {
  window.sessionStorage.clear();
});

describe('parseJourneyState：外部数据收敛', () => {
  it('合法存档原样解析', () => {
    const parsed = parseJourneyState(validPayload());

    expect(parsed).not.toBeNull();
    expect(parsed?.seed).toBe(SEED);
    expect(parsed?.phase).toBe('arrived');
    expect(parsed?.progress).toBe(1);
    expect(parsed?.focusId).toBe(ORDER[1]);
    expect(parsed?.visited).toEqual([ORDER[0], ORDER[1]]);
  });

  it('非对象、null、字符串一律返回 null', () => {
    expect(parseJourneyState(null)).toBeNull();
    expect(parseJourneyState('{}')).toBeNull();
    expect(parseJourneyState(42)).toBeNull();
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

  it('未定义的 phase 丢弃', () => {
    expect(parseJourneyState({ ...validPayload(), phase: 'flying' })).toBeNull();
    expect(parseJourneyState({ ...validPayload(), phase: 3 })).toBeNull();
  });

  it('progress 被夹到 [−1, 6]，越界不会造成越界索引', () => {
    expect(parseJourneyState({ ...validPayload(), progress: 99 })?.progress).toBe(6);
    expect(parseJourneyState({ ...validPayload(), progress: -8 })?.progress).toBe(-1);
    expect(parseJourneyState({ ...validPayload(), progress: 'x' })?.progress).toBe(-1);
  });

  it('focusId 不在 order 里时置空，而不是带着幽灵焦点渲染', () => {
    expect(parseJourneyState({ ...validPayload(), focusId: 'nope' })?.focusId).toBeNull();
    expect(parseJourneyState({ ...validPayload(), focusId: 7 })?.focusId).toBeNull();
  });

  it('visited 与 blessings 里不属于本次路线的键被剔除', () => {
    const parsed = parseJourneyState({
      ...validPayload(),
      visited: [ORDER[0], 'ghost'],
      blessings: { [ORDER[0] as string]: '保留', ghost: '丢弃', [ORDER[2] as string]: 123 },
    });

    expect(parsed?.visited).toEqual([ORDER[0]]);
    expect(parsed?.blessings).toEqual({ [ORDER[0] as string]: '保留' });
  });

  it('缺失的可选字段退化为安全默认值', () => {
    const parsed = parseJourneyState({ seed: SEED, order: ORDER, phase: 'idle' });

    expect(parsed?.progress).toBe(-1);
    expect(parsed?.focusId).toBeNull();
    expect(parsed?.visited).toEqual([]);
    expect(parsed?.blessings).toEqual({});
    expect(parsed?.usedTemplateIds).toEqual([]);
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

  it('存档 JSON 损坏时返回 null，不抛错', () => {
    window.sessionStorage.setItem(JOURNEY_STORAGE_KEY, '{not json');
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
});
