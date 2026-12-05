import { describe, expect, it } from 'vitest';

import { FIRST_NODE_ID } from '../data/nodes';
import { STAR_NODE_IDS } from '../data/node-ids';

import {
  createJourneyState,
  journeyReducer,
  normalizeRestoredState,
  selectArrivedCount,
  selectIsFinalNode,
  selectNextNodeId,
  selectProgressLabel,
} from './journey-machine';

const SEED = 20260421;

function travelThrough(state: ReturnType<typeof createJourneyState>, steps: number) {
  let current = journeyReducer(state, { type: 'begin' });

  for (let index = 0; index < steps; index += 1) {
    const focus = current.focusId;
    if (!focus) break;
    current = journeyReducer(current, { type: 'arrive', nodeId: focus });
    if (index < steps - 1) {
      current = journeyReducer(current, { type: 'advance' });
    }
  }

  return current;
}

describe('createJourneyState：初始快照', () => {
  it('未出发时 phase 为 idle、进度为 -1、没有聚焦', () => {
    const state = createJourneyState(SEED);

    expect(state.phase).toBe('idle');
    expect(state.progress).toBe(-1);
    expect(state.focusId).toBeNull();
    expect(state.visited).toEqual([]);
    expect(state.blessings).toEqual({});
    expect(state.usedTemplateIds).toEqual([]);
  });

  it('路线从启程星开始，长度等于七颗星', () => {
    const state = createJourneyState(SEED);
    expect(state.order[0]).toBe(FIRST_NODE_ID);
    expect(state.order).toHaveLength(STAR_NODE_IDS.length);
  });
});

describe('begin：出发', () => {
  it('从 idle 进入 traveling，聚焦第一颗星', () => {
    const next = journeyReducer(createJourneyState(SEED), { type: 'begin' });

    expect(next.phase).toBe('traveling');
    expect(next.focusId).toBe(FIRST_NODE_ID);
    expect(next.progress).toBe(-1);
  });

  it('重复 begin 是幂等的（返回同一个对象，不重置进度）', () => {
    const traveling = journeyReducer(createJourneyState(SEED), { type: 'begin' });
    const again = journeyReducer(traveling, { type: 'begin' });

    expect(again).toBe(traveling);
  });

  it('已经抵达后 begin 不会把镜头拉回第一颗星', () => {
    const arrived = travelThrough(createJourneyState(SEED), 1);
    const after = journeyReducer(arrived, { type: 'begin' });

    expect(after).toBe(arrived);
    expect(after.focusId).toBe(arrived.focusId);
  });
});

describe('arrive：抵达与祝福', () => {
  it('抵达写入进度、访问记录与一条祝福', () => {
    const traveling = journeyReducer(createJourneyState(SEED), { type: 'begin' });
    const arrived = journeyReducer(traveling, { type: 'arrive', nodeId: FIRST_NODE_ID });

    expect(arrived.phase).toBe('arrived');
    expect(arrived.progress).toBe(0);
    expect(arrived.visited).toEqual([FIRST_NODE_ID]);
    expect(arrived.blessings[FIRST_NODE_ID]).toBeTruthy();
    expect(arrived.usedTemplateIds).toHaveLength(1);
  });

  it('聚焦的不是这颗星时，arrive 被忽略', () => {
    const traveling = journeyReducer(createJourneyState(SEED), { type: 'begin' });
    const stranger = traveling.order[3]!;
    const after = journeyReducer(traveling, { type: 'arrive', nodeId: stranger });

    expect(after).toBe(traveling);
  });

  it('重复抵达同一颗星不会换文案，也不会重复记录访问', () => {
    const arrived = travelThrough(createJourneyState(SEED), 1);
    const text = arrived.blessings[FIRST_NODE_ID];

    const focusAgain = journeyReducer(arrived, { type: 'focus', nodeId: FIRST_NODE_ID });
    const back = journeyReducer(focusAgain, { type: 'arrive', nodeId: FIRST_NODE_ID });

    expect(back.blessings[FIRST_NODE_ID]).toBe(text);
    expect(back.visited.filter((id) => id === FIRST_NODE_ID)).toHaveLength(1);
    expect(back.usedTemplateIds).toHaveLength(arrived.usedTemplateIds.length);
  });

  it('七颗星走完，祝福模板互不重复', () => {
    let state = journeyReducer(createJourneyState(SEED), { type: 'begin' });

    for (let index = 0; index < STAR_NODE_IDS.length; index += 1) {
      const focus = state.focusId!;
      state = journeyReducer(state, { type: 'arrive', nodeId: focus });
      state = journeyReducer(state, { type: 'advance' });
    }

    const texts = Object.values(state.blessings);
    expect(texts).toHaveLength(7);
    expect(new Set(texts).size).toBe(7);
    expect(new Set(state.usedTemplateIds).size).toBe(7);
  });
});

describe('advance：前往下一颗', () => {
  it('抵达后推进，聚焦下一颗并回到 traveling', () => {
    const first = travelThrough(createJourneyState(SEED), 1);
    const next = journeyReducer(first, { type: 'advance' });
    const expected = first.order[1];

    expect(next.phase).toBe('traveling');
    expect(next.focusId).toBe(expected);
    expect(next.progress).toBe(0);
  });

  it('未抵达时 advance 被忽略', () => {
    const traveling = journeyReducer(createJourneyState(SEED), { type: 'begin' });
    expect(journeyReducer(traveling, { type: 'advance' })).toBe(traveling);
  });

  it('最后一颗星之后 advance 进入 completed', () => {
    const done = travelThrough(createJourneyState(SEED), STAR_NODE_IDS.length);
    const after = journeyReducer(done, { type: 'advance' });

    expect(after.phase).toBe('completed');
  });
});

describe('focus：自由探索改道', () => {
  it('航行中改道只换目标，不重置进度与已访问', () => {
    const arrived = travelThrough(createJourneyState(SEED), 2);
    const target = arrived.order[5]!;
    const after = journeyReducer(arrived, { type: 'focus', nodeId: target });

    expect(after.phase).toBe('traveling');
    expect(after.focusId).toBe(target);
    expect(after.progress).toBe(arrived.progress);
    expect(after.visited).toEqual(arrived.visited);
  });

  it('已经停在这颗星上时再点它，不重新飞一次', () => {
    const arrived = travelThrough(createJourneyState(SEED), 1);
    const after = journeyReducer(arrived, {
      type: 'focus',
      nodeId: arrived.focusId!,
    });

    expect(after).toBe(arrived);
  });

  it('可以点回已经点亮的星，进度不被倒扣', () => {
    const arrived = travelThrough(createJourneyState(SEED), 3);
    const firstVisited = arrived.visited[0]!;
    const focused = journeyReducer(arrived, { type: 'focus', nodeId: firstVisited });
    const back = journeyReducer(focused, { type: 'arrive', nodeId: firstVisited });

    expect(back.progress).toBe(arrived.progress);
    expect(back.blessings[firstVisited]).toBe(arrived.blessings[firstVisited]);
  });
});

describe('complete / restart', () => {
  it('completed 幂等', () => {
    const completed = journeyReducer(createJourneyState(SEED), { type: 'complete' });
    expect(completed.phase).toBe('completed');
    expect(journeyReducer(completed, { type: 'complete' })).toBe(completed);
  });

  it('restart 用新种子重建路线，并清空进度', () => {
    const arrived = travelThrough(createJourneyState(SEED), 2);
    const restarted = journeyReducer(arrived, { type: 'restart', seed: 7 });

    expect(restarted.seed).toBe(7);
    expect(restarted.phase).toBe('idle');
    expect(restarted.progress).toBe(-1);
    expect(restarted.visited).toEqual([]);
    expect(restarted.order).toEqual(createJourneyState(7).order);
  });
});

describe('选择器', () => {
  it('selectNextNodeId 指向下一颗，最后一颗之后为 null', () => {
    const fresh = createJourneyState(SEED);
    expect(selectNextNodeId(fresh)).toBe(fresh.order[0]);

    const done = travelThrough(fresh, STAR_NODE_IDS.length);
    expect(selectNextNodeId(done)).toBeNull();
  });

  it('selectIsFinalNode 只在最后一颗为真', () => {
    expect(selectIsFinalNode(createJourneyState(SEED))).toBe(false);
    expect(selectIsFinalNode(travelThrough(createJourneyState(SEED), 6))).toBe(false);
    expect(selectIsFinalNode(travelThrough(createJourneyState(SEED), 7))).toBe(true);
  });

  it('进度标签形如 01 / 07，未出发显示 —', () => {
    expect(selectProgressLabel(createJourneyState(SEED))).toBe('— / 07');
    expect(selectProgressLabel(travelThrough(createJourneyState(SEED), 1))).toBe('01 / 07');
    expect(selectProgressLabel(travelThrough(createJourneyState(SEED), 7))).toBe('07 / 07');
  });

  it('selectArrivedCount 等于去重后的访问数', () => {
    const arrived = travelThrough(createJourneyState(SEED), 3);
    expect(selectArrivedCount(arrived)).toBe(3);
  });
});

describe('normalizeRestoredState：飞行中途被打断', () => {
  it('traveling 存档恢复为 arrived，并补发一条祝福', () => {
    const traveling = journeyReducer(createJourneyState(SEED), { type: 'begin' });
    const restored = normalizeRestoredState(traveling);

    expect(restored.phase).toBe('arrived');
    expect(restored.visited).toEqual([FIRST_NODE_ID]);
    expect(restored.blessings[FIRST_NODE_ID]).toBeTruthy();
    expect(restored.progress).toBe(0);
  });

  it('已有祝福时不重新抽，文案保持不变', () => {
    const arrived = travelThrough(createJourneyState(SEED), 1);
    const text = arrived.blessings[FIRST_NODE_ID];
    const forced = { ...arrived, phase: 'traveling' as const };
    const restored = normalizeRestoredState(forced);

    expect(restored.blessings[FIRST_NODE_ID]).toBe(text);
    expect(restored.usedTemplateIds).toHaveLength(arrived.usedTemplateIds.length);
  });

  it('idle / arrived / completed 原样返回', () => {
    const idle = createJourneyState(SEED);
    expect(normalizeRestoredState(idle)).toBe(idle);

    const arrived = travelThrough(idle, 1);
    expect(normalizeRestoredState(arrived)).toBe(arrived);
  });

  it('traveling 但没有焦点时不变（脏数据不制造假进度）', () => {
    const broken = { ...createJourneyState(SEED), phase: 'traveling' as const, focusId: null };
    expect(normalizeRestoredState(broken)).toBe(broken);
  });
});
