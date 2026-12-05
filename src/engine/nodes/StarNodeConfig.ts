import type { Vec3Tuple } from '../math/vector';

/** 引擎只认识「一颗星在哪儿、什么颜色、多大」，不关心它的文案与业务。 */
export type StarNodeSpec = {
  id: string;
  position: Vec3Tuple;
  /** 显示空间 16 进制主色。 */
  tint: number;
  /** 光晕半径（世界单位）。 */
  haloRadius: number;
};

export type NodeVisualState = 'idle' | 'hovered' | 'focused' | 'lit' | 'visited';

export type NodeVisual = {
  /** 相对 haloRadius 的缩放。 */
  scale: number;
  /** 整体不透明度。 */
  opacity: number;
  /** 访问环的不透明度。 */
  ringOpacity: number;
};

/**
 * 五种状态的视觉规格（见 docs/design/M01-VISUAL-SPEC.md）。
 * 差异刻意小：星体之间靠位置与光强区分，不靠大小砸人。
 */
export const NODE_VISUALS: Record<NodeVisualState, NodeVisual> = {
  idle: { scale: 1, opacity: 0.82, ringOpacity: 0 },
  hovered: { scale: 1.26, opacity: 1, ringOpacity: 0 },
  focused: { scale: 1.14, opacity: 0.95, ringOpacity: 0 },
  lit: { scale: 1.5, opacity: 1, ringOpacity: 0.38 },
  visited: { scale: 1.22, opacity: 0.92, ringOpacity: 0.45 },
};

/** 点亮动画时长（秒）。文字揭晓与它同步，不早于最亮的一刻。 */
export const IGNITION_SECONDS = 0.95;

/** 核心相对光晕的尺寸比例。 */
export const CORE_SCALE_RATIO = 0.2;

/** 访问环相对光晕的尺寸比例。 */
export const RING_SCALE_RATIO = 1.5;
