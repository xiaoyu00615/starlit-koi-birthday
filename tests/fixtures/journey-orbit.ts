import { FIRST_NODE_ID, getStarNode } from '../../src/features/journey/data/nodes';
import { createJourneyOrder } from '../../src/features/journey/data/route';
import type { StarNodeId } from '../../src/features/journey/types';

/**
 * 路线夹具：**生产派生**，不手抄坐标。
 *
 * 为什么必须派生：`CameraComparison.test.ts` 曾把固定种子路线的七个坐标手抄成
 * 常量，与 `createJourneyOrder` 之间没有任何契约——路线逻辑一改，测试继续在
 * 旧航线上跑绿，而且看不出来。RED 矩阵 §1 把这条列为夹具缺陷。
 *
 * 这里只做「把生产的唯一来源搬过来」：顺序来自 `createJourneyOrder(seed)`，
 * 坐标来自 `getStarNode(id).position`。没有任何一个数字是写死的。
 *
 * `tests/` 不在 `src/engine/**` 的边界规则内，所以夹具可以 import `features/`。
 * 这不是绕过分层，而是把唯一来源留在生产代码里。
 */

export type OrbitAnchor = {
  id: string;
  position: [number, number, number];
};

/** 该种子下的访问顺序（`departure` 恒为第一颗，其余六颗洗牌）。 */
export function orderForSeed(seed: number): StarNodeId[] {
  return createJourneyOrder(seed);
}

/** 该种子下 `createOrbitPlan` 需要的锚点：顺序即航线，坐标直接取自生产数据。 */
export function anchorsForSeed(seed: number): OrbitAnchor[] {
  return createJourneyOrder(seed).map((id) => {
    const position = getStarNode(id).position;
    // 复制一份：锚点是可变数组，直接引用生产常量会让测试有机会改到产品数据。
    return { id, position: [position[0], position[1], position[2]] };
  });
}

/**
 * 该种子下旅程**实际会飞**的相邻航段（`order[i] → order[i+1]`）。
 *
 * 6 条：七颗星按顺序飞，段数 = 节点数 − 1。跨段（不相邻的两颗）不在这里，
 * 那是 R-01 的 42 条有向航段负责的事。
 */
export function adjacentPairsForSeed(seed: number): Array<{ fromId: string; toId: string }> {
  const order = createJourneyOrder(seed);
  const pairs: Array<{ fromId: string; toId: string }> = [];

  for (let index = 0; index + 1 < order.length; index += 1) {
    pairs.push({ fromId: order[index]!, toId: order[index + 1]! });
  }

  return pairs;
}

/** 出发星恒定，可用它校验「种子只改顺序、不改起点」。 */
export const JOURNEY_ORIGIN: StarNodeId = FIRST_NODE_ID;
