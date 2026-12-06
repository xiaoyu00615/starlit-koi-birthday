import type { Vec3Tuple } from '@/shared/types/geometry';

/** 七颗星。顺序即产品叙事顺序，不代表天文含义。 */
export type StarNodeId =
  | 'departure'
  | 'encounter'
  | 'fortune'
  | 'courage'
  | 'guardian'
  | 'wish'
  | 'eternity';

export type BlessingMood = 'quiet' | 'warm' | 'bright';

export type BlessingTemplate = {
  id: string;
  /** 情绪基调，只用于让同一节点的三条文案彼此有差异，不参与渲染。 */
  mood: BlessingMood;
  text: string;
};

export type StarVisualStyle = {
  /** 显示空间 16 进制主色。 */
  tint: number;
  /** 光晕半径（世界单位）。 */
  haloRadius: number;
  /** 亮度权重，留给后续按层级调光。 */
  intensity: number;
};

export type StarInteraction = {
  /** 悬停时的呼吸幅度。 */
  hoverLift: number;
  /** 命中判定半径系数（与屏幕投影半径相乘）。 */
  hitRadiusScale: number;
};

export type RouteMetadata = {
  step: number;
  caption: string;
};

/**
 * 星辰节点：世界的基本内容单元。
 * 位置、视觉、文案、交互参数全部数据化，渲染层只消费这份结构，
 * 不允许在组件里散落任何一颗星的硬编码。
 */
export type StarNode = {
  id: StarNodeId;
  type: string;
  title: string;
  /** 一行寓意，例如「开始 · 希望 · 新的旅程」。 */
  essence: string;
  description: string;
  /** 世界坐标。 */
  position: Vec3Tuple;
  /** 空间分区，用于后续按区域批量加载。 */
  region: 'inner' | 'middle' | 'outer';
  blessingTemplates: BlessingTemplate[];
  visualStyle: StarVisualStyle;
  interaction: StarInteraction;
  routeMetadata: RouteMetadata;
};

export type JourneyPhase = 'idle' | 'traveling' | 'arrived' | 'completed' | 'skipped';

export type JourneyState = {
  /** 本次会话的随机种子，决定路线与文案。 */
  seed: number;
  /** 本次旅程的访问顺序，第一项恒为启程星。 */
  order: StarNodeId[];
  /** 当前聚焦的节点：航行中为目标，抵达后为当前。 */
  focusId: StarNodeId | null;
  phase: JourneyPhase;
  /** 用户是否冻住了飞行时钟。只表达意图，位姿仍在引擎里。 */
  paused: boolean;
  /**
   * 已点亮的节点，按首次访问顺序排列、且去重。
   * **它的长度就是进度**：不存在第二个「进度」字段可以与之不一致。
   */
  visited: StarNodeId[];
  /** 每个节点已抽到的祝福，一旦确定不再变。 */
  blessings: Partial<Record<StarNodeId, string>>;
  /** 已用过的模板 id，保证同一趟旅程内不重复。 */
  usedTemplateIds: string[];
};
