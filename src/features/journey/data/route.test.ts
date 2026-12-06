import { describe, expect, it } from 'vitest';

import { FIRST_NODE_ID, NODE_COUNT, STAR_NODES, getStarNode } from './nodes';
import { STAR_NODE_IDS, isStarNodeId } from './node-ids';
import { createJourneyOrder, isValidOrder } from './route';

describe('节点数据：七颗星的结构完整性', () => {
  it('恰好七颗，id 与运行时清单一致', () => {
    expect(NODE_COUNT).toBe(7);
    expect(STAR_NODES.map((node) => node.id)).toEqual([...STAR_NODE_IDS]);
  });

  it('每颗星都有标题、寓意、描述与位置', () => {
    for (const node of STAR_NODES) {
      expect(node.title.length).toBeGreaterThan(0);
      expect(node.essence.length).toBeGreaterThan(0);
      expect(node.description.length).toBeGreaterThan(0);
      expect(node.position).toHaveLength(3);
      expect(node.position.every((value) => Number.isFinite(value))).toBe(true);
    }
  });

  it('位置不重合：没有任何两颗星落在同一坐标', () => {
    const keys = new Set(STAR_NODES.map((node) => node.position.join(',')));
    expect(keys.size).toBe(NODE_COUNT);
  });

  it('航线沿 z 轴持续后退，纵深单调递减', () => {
    for (let index = 1; index < STAR_NODES.length; index += 1) {
      const previous = STAR_NODES[index - 1]!;
      const current = STAR_NODES[index]!;
      expect(current.position[2]).toBeLessThan(previous.position[2]);
    }
  });

  it('getStarNode 对未知 id 抛错，而不是返回 undefined', () => {
    expect(() => getStarNode('not-a-node' as never)).toThrow();
  });

  it('isStarNodeId 只认七颗已知的星', () => {
    for (const id of STAR_NODE_IDS) {
      expect(isStarNodeId(id)).toBe(true);
    }
    expect(isStarNodeId('overview')).toBe(false);
    expect(isStarNodeId(null)).toBe(false);
    expect(isStarNodeId(1)).toBe(false);
  });
});

describe('createJourneyOrder：访问顺序', () => {
  it('启程星恒为第一颗，任何种子都不变', () => {
    for (const seed of [0, 1, 7, 20260421, 4294967295]) {
      expect(createJourneyOrder(seed)[0]).toBe(FIRST_NODE_ID);
    }
  });

  it('顺序是七颗星的一个排列：不丢项、不重复', () => {
    const order = createJourneyOrder(20260421);
    expect(order).toHaveLength(NODE_COUNT);
    expect(new Set(order).size).toBe(NODE_COUNT);
    expect([...order].sort()).toEqual([...STAR_NODE_IDS].sort());
  });

  it('同一个种子永远得到同一个顺序（刷新页面路线不变）', () => {
    expect(createJourneyOrder(1234)).toEqual(createJourneyOrder(1234));
  });

  it('不同种子确实会给出不同路线', () => {
    const orders = new Set(
      Array.from({ length: 24 }, (_, index) => createJourneyOrder(index * 7717).join('>')),
    );
    expect(orders.size).toBeGreaterThan(1);
  });

  it('除启程星外的六颗都会被洗到不同位置（不是固定尾序）', () => {
    const tailVariants = new Set(
      Array.from({ length: 40 }, (_, index) => createJourneyOrder(index * 131).slice(1).join('>')),
    );
    expect(tailVariants.size).toBeGreaterThan(3);
  });
});

describe('isValidOrder：外部顺序校验', () => {
  it('接受合法顺序', () => {
    expect(isValidOrder(createJourneyOrder(5))).toBe(true);
    expect(isValidOrder([...STAR_NODE_IDS])).toBe(true);
  });

  it('长度不对直接拒绝', () => {
    expect(isValidOrder(['departure', 'encounter'])).toBe(false);
    expect(isValidOrder([...STAR_NODE_IDS, 'departure'])).toBe(false);
  });

  it('有重复项直接拒绝', () => {
    const duplicated = [...STAR_NODE_IDS];
    duplicated[1] = 'departure';
    expect(isValidOrder(duplicated)).toBe(false);
  });

  it('包含未知 id 直接拒绝', () => {
    const polluted = [...STAR_NODE_IDS];
    polluted[0] = 'overview' as never;
    expect(isValidOrder(polluted)).toBe(false);
  });
});
