/**
 * 行星档案类型层（G22）：数据在 planetCatalog.ts，
 * 纹理生成在 planetTexture.ts，渲染在 PlanetNodeRenderer.ts，
 * 抽取/避重在 planetSelection.ts。互不堆叠。
 */

/** 行星视觉类型（程序化纹理分支）。 */
export type PlanetType =
  | 'gas-giant'
  | 'ice'
  | 'lava'
  | 'ocean'
  | 'desert'
  | 'amethyst'
  | 'ringed'
  | 'emerald';

export const PLANET_TYPE_LABELS: Record<PlanetType, string> = {
  'gas-giant': '气态巨行星',
  ice: '冰行星',
  lava: '熔岩行星',
  ocean: '海洋行星',
  desert: '沙漠行星',
  amethyst: '紫晶行星',
  ringed: '带环行星',
  emerald: '翡翠行星',
};

/** 一颗预设行星的完整档案：名字、介绍、视觉参数。 */
export type PlanetProfile = {
  id: string;
  /** 名字，如「启程星」。 */
  name: string;
  /** 一句性格标签，如「愿意动身的那一颗」。 */
  epithet: string;
  /** 介绍文案（到达常显 + 终局悬停展示）。 */
  intro: string;
  type: PlanetType;
  /** 配色：[主色, 亮色/纹理色, 深色]，CSS 十六进制。 */
  palette: readonly [string, string, string];
  /** 大气光晕色。 */
  atmosphere: string;
  /** 相对半径（0.8–1.35），节点大小各异。 */
  radiusScale: number;
  /** 是否带光环（带环行星恒带，其余可偶带）。 */
  ring: boolean;
  /** 环倾角（度）与环色。 */
  ringTiltDeg: number;
  ringColor: string;
  /** 纹理特征参数：条纹数/噪声尺度/斑点强度，种子再叠随机。 */
  features: {
    bandCount: number;
    noiseScale: number;
    spot: number;
  };
  /** 纹理种子偏移：同类型不同档案纹理也不同。 */
  seedOffset: number;
};

/** 一次抽取中某节点分到的行星（节点 id → 档案）。 */
export type PlanetAssignment = ReadonlyMap<string, PlanetProfile>;
