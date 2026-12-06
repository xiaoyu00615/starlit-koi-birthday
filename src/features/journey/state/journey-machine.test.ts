import { describe, expect, it } from 'vitest';

import { FIRST_NODE_ID } from '../data/nodes';
import { STAR_NODE_IDS } from '../data/node-ids';

import {
  createJourneyState,
  journeyReducer,
  normalizeRestoredState,
  selectArrivedCount,
  selectCanComplete,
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

/**
 * 说明：M01-R1.1 起进度字段 `progress` 被删除，改为「进度 = visited.length」。
 * 因此本文件里所有对 `state.progress` 的断言都改成了 `selectArrivedCount`，
 * `selectIsFinalNode`（「是否在最后一颗」）改成了 `selectCanComplete`（「七颗是否全亮」）。
 * 这些是**契约变更**，不是为了让测试变绿而放宽：旧断言固化的正是 F01 的缺陷语义
 * （最大下标当进度、任意时刻都能 complete）。
 */
describe('createJourneyState：初始快照', () => {
  it('未出发时 phase 为 idle、没有已点亮的星、没有聚焦', () => {
    const state = createJourneyState(SEED);

    expect(state.phase).toBe('idle');
    expect(state.paused).toBe(false);
    expect(selectArrivedCount(state)).toBe(0);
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
  it('从 idle 进入 traveling，聚焦第一颗星，但还没点亮任何一颗', () => {
    const next = journeyReducer(createJourneyState(SEED), { type: 'begin' });

    expect(next.phase).toBe('traveling');
    expect(next.focusId).toBe(FIRST_NODE_ID);
    expect(selectArrivedCount(next)).toBe(0);
    expect(selectProgressLabel(next)).toBe('— / 07');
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
  it('抵达写入访问集合与一条祝福，计数为 1', () => {
    const traveling = journeyReducer(createJourneyState(SEED), { type: 'begin' });
    const arrived = journeyReducer(traveling, { type: 'arrive', nodeId: FIRST_NODE_ID });

    expect(arrived.phase).toBe('arrived');
    expect(selectArrivedCount(arrived)).toBe(1);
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
    expect(selectArrivedCount(back)).toBe(1);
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
  it('抵达后推进，聚焦下一个未访问节点并回到 traveling', () => {
    const first = travelThrough(createJourneyState(SEED), 1);
    const next = journeyReducer(first, { type: 'advance' });
    const expected = first.order[1];

    expect(next.phase).toBe('traveling');
    expect(next.focusId).toBe(expected);
    expect(selectArrivedCount(next)).toBe(1);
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
  it('航行中改道只换目标，不重置访问集合', () => {
    const arrived = travelThrough(createJourneyState(SEED), 2);
    const target = arrived.order[5]!;
    const after = journeyReducer(arrived, { type: 'focus', nodeId: target });

    expect(after.phase).toBe('traveling');
    expect(after.focusId).toBe(target);
    expect(selectArrivedCount(after)).toBe(selectArrivedCount(arrived));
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

  it('可以点回已经点亮的星，计数不被倒扣', () => {
    const arrived = travelThrough(createJourneyState(SEED), 3);
    const firstVisited = arrived.visited[0]!;
    const focused = journeyReducer(arrived, { type: 'focus', nodeId: firstVisited });
    const back = journeyReducer(focused, { type: 'arrive', nodeId: firstVisited });

    expect(selectArrivedCount(back)).toBe(selectArrivedCount(arrived));
    expect(back.blessings[firstVisited]).toBe(arrived.blessings[firstVisited]);
  });
});

describe('complete / restart', () => {
  it('没走满七颗时 complete 是空操作（不能伪造结局）', () => {
    const idle = createJourneyState(SEED);

    // 负对照：旧实现允许在任何阶段直接 complete，那是 F01 的另一半。
    expect(journeyReducer(idle, { type: 'complete' })).toBe(idle);

    const arrived = travelThrough(idle, 1);
    expect(journeyReducer(arrived, { type: 'complete' })).toBe(arrived);
  });

  it('走满七颗后 completed 幂等', () => {
    const done = travelThrough(createJourneyState(SEED), STAR_NODE_IDS.length);
    const completed = journeyReducer(done, { type: 'complete' });

    expect(completed.phase).toBe('completed');
    expect(journeyReducer(completed, { type: 'complete' })).toBe(completed);
  });

  it('restart 用新种子重建路线，并清空访问记录', () => {
    const arrived = travelThrough(createJourneyState(SEED), 2);
    const restarted = journeyReducer(arrived, { type: 'restart', seed: 7 });

    expect(restarted.seed).toBe(7);
    expect(restarted.phase).toBe('idle');
    expect(selectArrivedCount(restarted)).toBe(0);
    expect(restarted.visited).toEqual([]);
    expect(restarted.order).toEqual(createJourneyState(7).order);
  });
});

describe('选择器', () => {
  it('selectNextNodeId 指向第一个未访问节点，全访问后为 null', () => {
    const fresh = createJourneyState(SEED);
    expect(selectNextNodeId(fresh)).toBe(fresh.order[0]);

    const done = travelThrough(fresh, STAR_NODE_IDS.length);
    expect(selectNextNodeId(done)).toBeNull();
  });

  it('selectCanComplete 只在七颗全亮时为真', () => {
    expect(selectCanComplete(createJourneyState(SEED))).toBe(false);
    expect(selectCanComplete(travelThrough(createJourneyState(SEED), 6))).toBe(false);
    expect(selectCanComplete(travelThrough(createJourneyState(SEED), 7))).toBe(true);
  });

  it('进度标签形如 02 / 07，未点亮时显示 —', () => {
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
    expect(selectArrivedCount(restored)).toBe(1);
  });

  it('已有祝福时不重新抽，文案保持不变', () => {
    const arrived = travelThrough(createJourneyState(SEED), 1);
    const text = arrived.blessings[FIRST_NODE_ID];
    const forced = { ...arrived, phase: 'traveling' as const };
    const restored = normalizeRestoredState(forced);

    expect(restored.blessings[FIRST_NODE_ID]).toBe(text);
    expect(restored.usedTemplateIds).toHaveLength(arrived.usedTemplateIds.length);
  });

  it('idle / arrived / completed 原样返回同一个对象', () => {
    const idle = createJourneyState(SEED);
    expect(normalizeRestoredState(idle)).toBe(idle);

    const arrived = travelThrough(idle, 1);
    expect(normalizeRestoredState(arrived)).toBe(arrived);
  });

  it('traveling 但没有焦点：退回 idle，而不是留在无法解释的运行态', () => {
    const broken = { ...createJourneyState(SEED), phase: 'traveling' as const, focusId: null };
    const restored = normalizeRestoredState(broken);

    expect(restored.phase).toBe('idle');
    expect(restored.visited).toEqual([]);
  });

  it('声称完成但访问不足：降级为已抵达，不保留假结局', () => {
    const arrived = travelThrough(createJourneyState(SEED), 2);
    const faked = { ...arrived, phase: 'completed' as const };
    const restored = normalizeRestoredState(faked);

    expect(restored.phase).toBe('arrived');
    expect(selectCanComplete(restored)).toBe(false);
    expect(selectArrivedCount(restored)).toBe(2);
  });

  it('暂停标记不跨会话保留', () => {
    const traveling = journeyReducer(createJourneyState(SEED), { type: 'begin' });
    const paused = journeyReducer(traveling, { type: 'pause' });

    expect(normalizeRestoredState(paused).paused).toBe(false);
  });
});
