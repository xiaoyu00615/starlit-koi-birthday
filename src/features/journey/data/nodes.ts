import type { StarNode, StarNodeId } from '../types';

import { BLESSINGS } from './blessings';

/**
 * 七颗星的世界坐标。
 *
 * 空间设计：沿 z 轴后退，x / y 交替偏移，形成一条有起伏的浅弧。
 * 目的是让镜头每次前进都能获得新的构图，而不是在同一条直线上滑行。
 * 坐标一旦发布就属于「数据」，调整它等于改动世界观，需要同步视觉验收截图。
 */
const LAYOUT: { id: StarNodeId; position: [number, number, number] }[] = [
  { id: 'departure', position: [0, 0, 0] },
  { id: 'encounter', position: [7.6, 2.2, -11.5] },
  { id: 'fortune', position: [-6.4, 3.4, -21.5] },
  { id: 'courage', position: [4.6, -2.7, -31.5] },
  { id: 'guardian', position: [-8.8, 1.1, -41.5] },
  { id: 'wish', position: [6.6, 4.1, -52] },
  { id: 'eternity', position: [0.4, -1.4, -63] },
];

type NodeSeed = Omit<StarNode, 'position' | 'routeMetadata' | 'blessingTemplates' | 'region'> & {
  region: StarNode['region'];
};

const SEEDS: NodeSeed[] = [
  {
    id: 'departure',
    type: 'origin',
    title: '启程星',
    essence: '开始 · 希望 · 新的旅程',
    description: '一切从这里亮起来。它不承诺终点，只确认你已经愿意动身。',
    region: 'inner',
    visualStyle: { tint: 0xf2c87d, haloRadius: 0.62, intensity: 1 },
    interaction: { hoverLift: 0.06, hitRadiusScale: 1 },
  },
  {
    id: 'encounter',
    type: 'connection',
    title: '相遇星',
    essence: '缘分 · 相遇 · 连接',
    description: '两条本来平行的轨迹，因为一次偏转，有了交点。',
    region: 'inner',
    visualStyle: { tint: 0xe7d6b3, haloRadius: 0.56, intensity: 0.95 },
    interaction: { hoverLift: 0.06, hitRadiusScale: 1 },
  },
  {
    id: 'fortune',
    type: 'serendipity',
    title: '幸运星',
    essence: '好运 · 惊喜 · 祝福',
    description: '它不制造奇迹，只是让那些「刚好」有机会发生。',
    region: 'middle',
    visualStyle: { tint: 0xd8a54a, haloRadius: 0.58, intensity: 1.05 },
    interaction: { hoverLift: 0.06, hitRadiusScale: 1 },
  },
  {
    id: 'courage',
    type: 'resolve',
    title: '勇气星',
    essence: '勇敢 · 突破 · 成长',
    description: '光最白的一颗。它记得你所有没说出口的「再试一次」。',
    region: 'middle',
    visualStyle: { tint: 0xf6f1e6, haloRadius: 0.52, intensity: 1.1 },
    interaction: { hoverLift: 0.06, hitRadiusScale: 1 },
  },
  {
    id: 'guardian',
    type: 'shelter',
    title: '守护星',
    essence: '陪伴 · 安全 · 守护',
    description: '偏冷的蓝调，是夜里替你留着的那盏灯。',
    region: 'middle',
    visualStyle: { tint: 0xc9d6ea, haloRadius: 0.56, intensity: 0.9 },
    interaction: { hoverLift: 0.06, hitRadiusScale: 1 },
  },
  {
    id: 'wish',
    type: 'aspiration',
    title: '愿望星',
    essence: '梦想 · 期待 · 未来',
    description: '位置最高的一颗。愿望总是要稍微抬头才看得见。',
    region: 'outer',
    visualStyle: { tint: 0xf2d9a0, haloRadius: 0.66, intensity: 1 },
    interaction: { hoverLift: 0.06, hitRadiusScale: 1 },
  },
  {
    id: 'eternity',
    type: 'memory',
    title: '永恒星',
    essence: '回忆 · 珍藏 · 长久',
    description: '旅程的最后一颗，也是最暗的一颗：它靠被想起而发亮。',
    region: 'outer',
    visualStyle: { tint: 0xe7d6b3, haloRadius: 0.5, intensity: 0.85 },
    interaction: { hoverLift: 0.06, hitRadiusScale: 1 },
  },
];

const CAPTIONS: Record<StarNodeId, string> = {
  departure: '第一步',
  encounter: '有人同路',
  fortune: '刚刚好的事',
  courage: '往前一点',
  guardian: '灯还亮着',
  wish: '抬头的地方',
  eternity: '可以被记住',
};

function buildNode(seed: NodeSeed, step: number): StarNode {
  const layout = LAYOUT.find((item) => item.id === seed.id);

  if (!layout) {
    throw new Error(`节点 ${seed.id} 缺少世界坐标：LAYOUT 与 SEEDS 必须一一对应。`);
  }

  return {
    ...seed,
    position: layout.position,
    blessingTemplates: BLESSINGS[seed.id],
    routeMetadata: { step, caption: CAPTIONS[seed.id] },
  };
}

/** 产品叙事的固定顺序（不是随机路线，随机只发生在「访问顺序」上）。 */
export const STAR_NODES: StarNode[] = SEEDS.map((seed, index) => buildNode(seed, index + 1));

export const NODE_COUNT = STAR_NODES.length;

const NODE_MAP = new Map<StarNodeId, StarNode>(STAR_NODES.map((node) => [node.id, node]));

export function getStarNode(id: StarNodeId): StarNode {
  const node = NODE_MAP.get(id);

  if (!node) {
    throw new Error(`未知的星辰节点：${id}`);
  }

  return node;
}

const FIRST_NODE = STAR_NODES[0];

if (!FIRST_NODE) {
  throw new Error('STAR_NODES 为空：至少需要一颗出发星。');
}

/** 出发星：无论种子如何，旅程都从这里开始。 */
export const FIRST_NODE_ID: StarNodeId = FIRST_NODE.id;
