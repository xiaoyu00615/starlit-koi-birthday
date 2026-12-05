import { createRandom, hashSeed, shuffle } from '@/shared/utils/random';

import type { StarNodeId } from '../types';

import { FIRST_NODE_ID, STAR_NODES } from './nodes';

/**
 * 生成本次旅程的访问顺序。
 *
 * - 启程星恒为第一颗（产品约束：先有出发，才谈其余）；
 * - 其余六颗由种子洗牌，同一会话稳定，换会话换路线；
 * - 纯函数：同一个 seed 永远得到同一个顺序，测试可完全确定。
 */
export function createJourneyOrder(seed: number): StarNodeId[] {
  const rest = STAR_NODES.filter((node) => node.id !== FIRST_NODE_ID).map((node) => node.id);
  const random = createRandom(hashSeed(`journey-order:${seed}`));

  return [FIRST_NODE_ID, ...shuffle(rest, random)];
}

/** 校验一段外部传入的顺序是否合法（长度、去重、包含全部节点）。 */
export function isValidOrder(order: readonly string[]): order is StarNodeId[] {
  if (order.length !== STAR_NODES.length) {
    return false;
  }

  const expected = new Set(STAR_NODES.map((node) => node.id));
  const seen = new Set<string>();

  for (const id of order) {
    if (!expected.has(id as StarNodeId) || seen.has(id)) {
      return false;
    }
    seen.add(id);
  }

  return true;
}
