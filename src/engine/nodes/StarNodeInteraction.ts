import { Vector3, type PerspectiveCamera } from 'three';

export type ProjectedNode = {
  id: string;
  /** 屏幕坐标（CSS 像素，左上角原点）。 */
  x: number;
  y: number;
  /** 命中半径（CSS 像素）。 */
  radius: number;
  /** 相机到节点的距离。 */
  depth: number;
  visible: boolean;
};

export type ProjectNodeInput = {
  id: string;
  position: Vector3;
};

export type ProjectOptions = {
  /** 命中半径基准值。 */
  baseRadius?: number;
  /** 距离衰减系数：距离越远命中圈越小。 */
  falloff?: number;
  minRadius?: number;
  maxRadius?: number;
};

const DEFAULTS: Required<ProjectOptions> = {
  baseRadius: 26,
  falloff: 9,
  minRadius: 15,
  maxRadius: 76,
};

const scratch = new Vector3();
const scratchNdc = new Vector3();

/**
 * 把节点世界坐标投影到屏幕。
 * 先判相机空间 z（背后 / 太近的点直接丢弃），再做投影，
 * 避免直接对 world→NDC 取结果时背面点被镜像到屏幕上。
 */
export function projectNodes(
  camera: PerspectiveCamera,
  nodes: readonly ProjectNodeInput[],
  width: number,
  height: number,
  options: ProjectOptions = {},
): ProjectedNode[] {
  const config = { ...DEFAULTS, ...options };

  return nodes.map((node) => {
    scratch.copy(node.position).applyMatrix4(camera.matrixWorldInverse);

    const inFront = scratch.z < -0.35;
    const depth = Math.max(scratch.length(), 0.001);

    if (!inFront) {
      return { id: node.id, x: -9999, y: -9999, radius: 0, depth, visible: false };
    }

    scratchNdc.copy(scratch).applyMatrix4(camera.projectionMatrix);

    const x = (scratchNdc.x * 0.5 + 0.5) * width;
    const y = (-scratchNdc.y * 0.5 + 0.5) * height;
    const visible = scratchNdc.x > -1.35 && scratchNdc.x < 1.35 && scratchNdc.y > -1.35 && scratchNdc.y < 1.35;

    const radius = Math.min(
      config.maxRadius,
      Math.max(config.minRadius, (config.baseRadius * config.falloff) / depth),
    );

    return { id: node.id, x, y, radius, depth, visible };
  });
}

/**
 * 命中测试：在所有圆内的节点里，取「离圆心最近」的那颗。
 * 用相对距离而非绝对距离，远处的小星也点得中。
 */
export function pickNodeAt(
  nodes: readonly ProjectedNode[],
  x: number,
  y: number,
): string | null {
  let best: string | null = null;
  // 上界用 Infinity 而不是 1：否则「正好落在命中圆边界上」的点（score === 1）永远选不中。
  let bestScore = Number.POSITIVE_INFINITY;

  for (const node of nodes) {
    if (!node.visible || node.radius <= 0) {
      continue;
    }

    const dx = node.x - x;
    const dy = node.y - y;
    const score = Math.hypot(dx, dy) / node.radius;

    if (score <= 1 && score < bestScore) {
      bestScore = score;
      best = node.id;
    }
  }

  return best;
}
