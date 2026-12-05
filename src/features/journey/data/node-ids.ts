import type { StarNodeId } from '../types';

/**
 * 节点 id 的运行时清单。
 *
 * 类型层面由 `StarNodeId` 联合约束；这里给出运行时版本，
 * 用于校验来自 URL / 引擎回调 / 存档的字符串，避免 `as StarNodeId` 满天飞。
 * 与 data/nodes.ts 的一致性由单元测试守护。
 */
export const STAR_NODE_IDS: readonly StarNodeId[] = [
  'departure',
  'encounter',
  'fortune',
  'courage',
  'guardian',
  'wish',
  'eternity',
];

const NODE_ID_SET = new Set<string>(STAR_NODE_IDS);

export function isStarNodeId(value: unknown): value is StarNodeId {
  return typeof value === 'string' && NODE_ID_SET.has(value);
}
