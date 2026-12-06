import { describe, expect, it } from 'vitest';

import { FIRST_NODE_ID } from '../data/nodes';
import { STAR_NODE_IDS, isStarNodeId } from '../data/node-ids';
import { createJourneyOrder } from '../data/route';
import type { JourneyState, StarNodeId } from '../types';

import {
  createJourneyState,
  journeyReducer,
  selectArrivedCount,
  selectCanComplete,
  selectNextNodeId,
  selectProgressLabel,
} from './journey-machine';

/**
 * 进度契约（M01-R1.1 / F01）。
 *
 * 这些用例描述的是产品契约，不是当前实现的镜像：
 * `02 / 07` 必须表示「真的点亮了两颗星」，而不是「走到过路线的第几个下标」。
 *
 * 背景：旧实现用 `progress = max(progress, order.indexOf(id))` 推导进度，
 * 并把 `progress + 1` 当作下一颗星。随机访问之后，最大下标既不能代表访问数量，
 * 也不能代表下一颗未访问的星——直接导致「跳到路线第七颗 = 07 / 07」和提前完成。
 */

const SEEDS = [20260421, 7, 991, 2026, 123456];

function fresh(seed = 20260421): JourneyState {
  return createJourneyState(seed);
}

/** 走一步：抵达当前焦点。 */
function arriveCurrent(state: JourneyState): JourneyState {
  return journeyReducer(state, { type: 'arrive', nodeId: state.focusId as StarNodeId });
}

function visit(state: JourneyState, nodeId: StarNodeId): JourneyState {
  const focused = journeyReducer(state, { type: 'focus', nodeId });
  return arriveCurrent(focused);
}

describe('进度 = 真实访问数量（不是路线下标）', () => {
  it('顺序访问三颗：计数依次为 1/2/3，标签 01/02/03', () => {
    let state = journeyReducer(fresh(), { type: 'begin' });
    state = arriveCurrent(state);
    expect(selectArrivedCount(state)).toBe(1);
    expect(selectProgressLabel(state)).toBe('01 / 07');

    state = journeyReducer(state, { type: 'advance' });
    state = arriveCurrent(state);
    expect(selectArrivedCount(state)).toBe(2);
    expect(selectProgressLabel(state)).toBe('02 / 07');

    state = journeyReducer(state, { type: 'advance' });
    state = arriveCurrent(state);
    expect(selectArrivedCount(state)).toBe(3);
    expect(selectProgressLabel(state)).toBe('03 / 07');
  });

  it('首颗星抵达后自由探索路线最后一颗：计数为 2，标签 02 / 07，不允许提前完成', () => {
    const ordered = createJourneyOrder(20260421);
    const last = ordered[ordered.length - 1] as StarNodeId;

    let state = journeyReducer(fresh(), { type: 'begin' });
    state = arriveCurrent(state);
    expect(selectArrivedCount(state)).toBe(1);

    state = visit(state, last);

    expect(state.focusId).toBe(last);
    expect(selectArrivedCount(state)).toBe(2);
    expect(selectProgressLabel(state)).toBe('02 / 07');
    // 关键回归：旧实现这里会给出 07 / 07 并允许完成。
    expect(selectCanComplete(state)).toBe(false);
    expect(state.phase).toBe('arrived');
  });

  it('自由探索之后「继续探索」去剩余未访问的星，而不是去找不存在的下一颗', () => {
    const ordered = createJourneyOrder(20260421);
    const last = ordered[ordered.length - 1] as StarNodeId;

    let state = journeyReducer(fresh(), { type: 'begin' });
    state = arriveCurrent(state);
    state = visit(state, last);

    const next = selectNextNodeId(state);
    // 路线第一颗已访问，第二颗是第一个未访问节点。
    expect(next).toBe(ordered[1]);
    expect(next).not.toBeNull();

    const advanced = journeyReducer(state, { type: 'advance' });
    expect(advanced.phase).toBe('traveling');
    expect(advanced.focusId).toBe(next);
  });

  it('从后向前探索：计数仍然随真实访问递增，下一颗从路线开头补', () => {
    const ordered = createJourneyOrder(991);
    let state = journeyReducer(createJourneyState(991), { type: 'begin' });
    state = arriveCurrent(state);
    expect(selectArrivedCount(state)).toBe(1);

    const tail = ordered.slice(3).reverse();
    for (const id of tail) {
      state = visit(state, id);
    }

    expect(selectArrivedCount(state)).toBe(tail.length + 1);
    expect(selectProgressLabel(state)).toBe('05 / 07');

    // 未访问的是路线第 2、3 颗，第一个未访问应该是 ordered[1]。
    expect(selectNextNodeId(state)).toBe(ordered[1]);
  });

  it('多组种子 × 任意顺序：计数恒等于去重访问数，且不超过 7', () => {
    for (const seed of SEEDS) {
      const ordered = createJourneyOrder(seed);
      // 固定打乱顺序（按路线下标 2,6,1,4,3,5,0 走），避免依赖随机源。
      const shuffle = [2, 6, 1, 4, 3, 5, 0];

      let state = journeyReducer(createJourneyState(seed), { type: 'begin' });
      state = arriveCurrent(state);

      for (const index of shuffle) {
        const id = ordered[index] as StarNodeId;
        state = visit(state, id);

        expect(selectArrivedCount(state)).toBe(state.visited.length);
        expect(new Set(state.visited).size).toBe(state.visited.length);
        expect(selectArrivedCount(state)).toBeLessThanOrEqual(STAR_NODE_IDS.length);
      }

      expect(selectArrivedCount(state)).toBe(STAR_NODE_IDS.length);
      expect(selectProgressLabel(state)).toBe('07 / 07');
      expect(selectCanComplete(state)).toBe(true);
    }
  });
});

describe('重复访问：不计数、不重抽、不倒扣、不丢未访问', () => {
  it('第三次回到第一颗星：计数仍是 3，祝福不变', () => {
    let state = journeyReducer(fresh(), { type: 'begin' });
    state = arriveCurrent(state);
    state = journeyReducer(state, { type: 'advance' });
    state = arriveCurrent(state);
    state = journeyReducer(state, { type: 'advance' });
    state = arriveCurrent(state);

    const before = selectArrivedCount(state);
    const blessing = state.blessings[FIRST_NODE_ID];

    state = visit(state, FIRST_NODE_ID);

    expect(selectArrivedCount(state)).toBe(before);
    expect(state.blessings[FIRST_NODE_ID]).toBe(blessing);
    expect(state.visited.filter((id) => id === FIRST_NODE_ID)).toHaveLength(1);
  });

  it('重复访问后剩余未访问节点没有被挤掉', () => {
    const ordered = createJourneyOrder(20260421);
    let state = journeyReducer(fresh(), { type: 'begin' });
    state = arriveCurrent(state);
    state = arriveCurrent(state); // 再点一次同一颗（focus 相同 → 状态不变）

    expect(selectNextNodeId(state)).toBe(ordered[1]);
  });
});

describe('完成判定：七颗全部点亮才成立', () => {
  it('少于七颗时 complete 是空操作', () => {
    let state = journeyReducer(fresh(), { type: 'begin' });
    state = arriveCurrent(state);

    const after = journeyReducer(state, { type: 'complete' });

    expect(after).toBe(state);
    expect(after.phase).toBe('arrived');
  });

  it('自由探索到最后一颗后 complete 依然是空操作', () => {
    const ordered = createJourneyOrder(20260421);
    let state = journeyReducer(fresh(), { type: 'begin' });
    state = arriveCurrent(state);
    state = visit(state, ordered[ordered.length - 1] as StarNodeId);

    expect(journeyReducer(state, { type: 'complete' })).toBe(state);
  });

  it('访问满七颗后 complete 生效，且是幂等的', () => {
    let state = journeyReducer(fresh(), { type: 'begin' });
    state = arriveCurrent(state);

    for (let step = 1; step < STAR_NODE_IDS.length; step += 1) {
      state = visit(state, state.order[step] as StarNodeId);
    }

    expect(selectCanComplete(state)).toBe(true);

    const completed = journeyReducer(state, { type: 'complete' });
    expect(completed.phase).toBe('completed');
    expect(journeyReducer(completed, { type: 'complete' })).toBe(completed);
  });

  it('访问满七颗后 advance 也直接收束为 completed，不会找不存在的下一颗', () => {
    let state = journeyReducer(fresh(), { type: 'begin' });
    state = arriveCurrent(state);

    for (let step = 1; step < STAR_NODE_IDS.length; step += 1) {
      state = journeyReducer(state, { type: 'advance' });
      state = arriveCurrent(state);
    }

    expect(selectArrivedCount(state)).toBe(STAR_NODE_IDS.length);
    expect(selectNextNodeId(state)).toBeNull();

    const after = journeyReducer(state, { type: 'advance' });
    expect(after.phase).toBe('completed');
  });
});

describe('跳过旅程：明确记录，不伪造访问', () => {
  it('skip 进入 skipped，访问集合与祝福都不变', () => {
    let state = journeyReducer(fresh(), { type: 'begin' });
    state = arriveCurrent(state);
    const visitedBefore = [...state.visited];
    const blessingsBefore = { ...state.blessings };

    const skipped = journeyReducer(state, { type: 'skip' });

    expect(skipped.phase).toBe('skipped');
    expect(skipped.visited).toEqual(visitedBefore);
    expect(skipped.blessings).toEqual(blessingsBefore);
    expect(selectArrivedCount(skipped)).toBe(visitedBefore.length);
  });

  it('skipped 不等于 completed：不允许误显示七星全亮', () => {
    const skipped = journeyReducer(fresh(), { type: 'skip' });

    expect(skipped.phase).not.toBe('completed');
    expect(selectCanComplete(skipped)).toBe(false);
  });
});

describe('暂停与恢复：状态层只记录意图', () => {
  it('航行中可以暂停，重复暂停幂等', () => {
    const traveling = journeyReducer(fresh(), { type: 'begin' });
    const paused = journeyReducer(traveling, { type: 'pause' });

    expect(paused.paused).toBe(true);
    expect(paused.phase).toBe('traveling');
    expect(journeyReducer(paused, { type: 'pause' })).toBe(paused);
  });

  it('未暂停时 resume 是空操作', () => {
    const traveling = journeyReducer(fresh(), { type: 'begin' });
    expect(journeyReducer(traveling, { type: 'resume' })).toBe(traveling);
  });

  it('暂停后恢复：目标与已访问不变', () => {
    const traveling = journeyReducer(fresh(), { type: 'begin' });
    const paused = journeyReducer(traveling, { type: 'pause' });
    const resumed = journeyReducer(paused, { type: 'resume' });

    expect(resumed.paused).toBe(false);
    expect(resumed.focusId).toBe(traveling.focusId);
    expect(resumed.visited).toEqual(traveling.visited);
  });

  /**
   * 契约修正（M01-R1.2 / P1）。
   *
   * 上一版在这里断言「暂停中抵达事件被忽略」。那是**错误的行为预期**：
   * 摄像机停稳之后还有 0.5225 秒的点亮窗口，HUD 在这段时间里仍然允许暂停；
   * 引擎把抵达事件推迟一帧送到时，reducer 一丢，用户就永远卡在
   * traveling + paused —— 祝福不出来，也回不到已抵达。
   *
   * 正确契约：抵达是**已经发生的物理事件**，暂停不会让它不存在。
   * 冻结属于引擎（舞台时钟），不属于状态层；状态层只负责落地并归位暂停标记。
   * 去重与「不重抽祝福」由 settleArrival 保证，所以重复投递仍然只记一次。
   */
  it('暂停中抵达仍然落地：事件不丢、只记一次、暂停标记归位', () => {
    const traveling = journeyReducer(fresh(), { type: 'begin' });
    const paused = journeyReducer(traveling, { type: 'pause' });
    const focusId = paused.focusId as StarNodeId;
    const arrived = arriveCurrent(paused);

    expect(arrived.phase).toBe('arrived');
    expect(arrived.paused).toBe(false);
    expect(arrived.focusId).toBe(focusId);
    expect(arrived.visited).toEqual([...paused.visited, focusId]);
    expect(arrived.blessings[focusId]).toBeTruthy();

    // 负对照：同一颗星重复投递不会变成两颗，也不会换文案。
    const again = arriveCurrent(arrived);
    expect(again).toBe(arrived);
    expect(again.visited).toHaveLength(arrived.visited.length);
    expect(again.blessings).toEqual(arrived.blessings);
  });

  it('暂停中收到别的节点的抵达事件仍然被忽略（负对照）', () => {
    const traveling = journeyReducer(fresh(), { type: 'begin' });
    const paused = journeyReducer(traveling, { type: 'pause' });
    const other = STAR_NODE_IDS.find((id) => id !== paused.focusId);

    expect(other).toBeDefined();
    expect(journeyReducer(paused, { type: 'arrive', nodeId: other! })).toBe(paused);
    expect(journeyReducer(paused, { type: 'arrive', nodeId: other! }).visited).toEqual(
      paused.visited,
    );
  });

  it('idle 状态下不允许暂停', () => {
    const idle = fresh();
    expect(journeyReducer(idle, { type: 'pause' })).toBe(idle);
  });
});

describe('路线不变量', () => {
  it('任何种子的路线都是七颗不同节点，且启程星第一', () => {
    for (const seed of SEEDS) {
      const order = createJourneyOrder(seed);
      expect(order).toHaveLength(STAR_NODE_IDS.length);
      expect(new Set(order).size).toBe(STAR_NODE_IDS.length);
      expect(order[0]).toBe(FIRST_NODE_ID);
      expect(order.every(isStarNodeId)).toBe(true);
    }
  });
});
