import { CatmullRomCurve3, Vector3 } from 'three';

import { horizontalPerpendicular, safeNormalize, toVector3, type Vec3Tuple } from '../math/vector';
import { CAMERA_TUNING, type CameraTuning } from './CameraConfig';

export type NodeAnchor = {
  id: string;
  position: Vec3Tuple;
};

export type ArrivalPose = {
  nodeId: string;
  /** 镜头停留位置。 */
  position: Vector3;
  /** 视线落点（节点本身）。 */
  lookAt: Vector3;
  /** 该节点处的航线切线，朝向后续节点。 */
  tangent: Vector3;
};

/**
 * 把 7 个节点串成一条连续航线。
 * 使用 centripetal Catmull–Rom：节点间距不均时不会打圈或过冲，
 * 这是「镜头沿连续轨迹运动」的几何基础。
 */
export function buildRouteCurve(nodes: readonly NodeAnchor[]): CatmullRomCurve3 {
  const points = nodes.map((node) => toVector3(node.position));
  const curve = new CatmullRomCurve3(points, false, 'centripetal', 0.5);
  curve.arcLengthDivisions = CAMERA_TUNING.arcLengthDivisions;
  return curve;
}

/**
 * 每个节点的抵达机位。
 *
 * 位置 = 节点 − 切线 × 停留距离 + 抬升。
 * 「从前方倒退停住」的构图意味着：前往下一颗星时，镜头会自然掠过这颗星继续向前，
 * 不需要回退，也不会出现镜头瞬移到节点背面。
 */
export function computeArrivalPoses(
  nodes: readonly NodeAnchor[],
  tuning: CameraTuning = CAMERA_TUNING,
): ArrivalPose[] {
  const positions = nodes.map((node) => toVector3(node.position));
  const poses: ArrivalPose[] = [];

  for (let index = 0; index < nodes.length; index += 1) {
    const current = positions[index];

    if (!current) {
      continue;
    }

    const previous = positions[index - 1] ?? current;
    const next = positions[index + 1] ?? current;
    const tangent = safeNormalize(new Vector3().subVectors(next, previous), new Vector3(0, 0, -1));

    const position = current
      .clone()
      .addScaledVector(tangent, -tuning.arrivalDistance)
      .add(new Vector3(0, tuning.arrivalRise, 0));

    poses.push({
      nodeId: nodes[index]?.id ?? String(index),
      position,
      lookAt: current.clone(),
      tangent,
    });
  }

  return poses;
}

/**
 * 首页全景机位：退到航线起点后方，沿航线看向远处，
 * 让整片星域在纵深上铺开，而不是平贴屏幕。
 */
export function computeOverviewPose(
  nodes: readonly NodeAnchor[],
  tuning: CameraTuning = CAMERA_TUNING,
): ArrivalPose {
  const poses = computeArrivalPoses(nodes, tuning);
  const first = poses[0];
  const firstNode = nodes[0];

  if (!first || !firstNode) {
    throw new Error('computeOverviewPose 需要至少一个节点。');
  }

  const origin = toVector3(firstNode.position);

  const position = origin
    .clone()
    .addScaledVector(first.tangent, -tuning.arrivalDistance * 3.8)
    .add(new Vector3(0, tuning.arrivalDistance * 0.95, 0));

  const lookAt = origin.clone().addScaledVector(first.tangent, tuning.arrivalDistance * 1.6);

  return { nodeId: 'overview', position, lookAt, tangent: first.tangent };
}

/**
 * 单段飞行曲线：起点 → 巡航线 → 终点。
 *
 * 几何形状是「一个拱」：整条曲线都在 (前进方向, 水平侧向) 张成的平面里，
 * 只朝一侧鼓出去，因此切线沿弧长的转角被距离本身限制住——这是「不突然转头」的几何前提。
 *
 * 曾经的写法是把起跑点沿当前镜头朝向推出去 34% 距离，看起来更"顺着镜头"，
 * 但当前朝向以俯角看向节点时，那个点会掉到十几单位以下，曲线先俯冲再拉回，
 * 切线在 1% 弧长内转 26°，镜头表现为猛甩。现在只取朝向的水平分量决定鼓向哪一侧。
 *
 * 另外两个约束：
 * 1. 起点就是当前镜头位置，位移严格连续；
 * 2. 终点前收在节点前方，减速落位。
 */
export function buildTravelCurve(
  from: Vector3,
  to: Vector3,
  forward: Vector3,
  tuning: CameraTuning = CAMERA_TUNING,
): CatmullRomCurve3 {
  const span = new Vector3().subVectors(to, from);
  const distance = span.length();
  const direction = safeNormalize(span.clone(), forward.clone());
  const lateral = horizontalPerpendicular(direction);

  // 鼓向当前镜头朝向的水平一侧：不是硬拽着镜头走，但也不会和它对拧。
  const sideSign = forward.dot(lateral) >= 0 ? 1 : -1;
  const bow = Math.min(distance * tuning.arcBend * 1.2, 7) * sideSign;

  const start = from.clone();
  const near = from
    .clone()
    .addScaledVector(direction, distance * 0.3)
    .addScaledVector(lateral, bow * 0.72);
  const far = from
    .clone()
    .addScaledVector(direction, distance * 0.66)
    .addScaledVector(lateral, bow * 0.34);
  const brake = to.clone().addScaledVector(direction, -distance * 0.22);
  const end = to.clone();

  const curve = new CatmullRomCurve3([start, near, far, brake, end], false, 'centripetal', 0.5);
  curve.arcLengthDivisions = tuning.arcLengthDivisions;
  return curve;
}

/** 航线上等弧长采样，用于可视化光轨。 */
export function sampleRoute(
  curve: CatmullRomCurve3,
  segments = 480,
): { points: Vector3[]; total: number; distances: number[] } {
  const points = curve.getSpacedPoints(segments);
  const distances: number[] = [0];
  let total = 0;

  for (let index = 1; index < points.length; index += 1) {
    const point = points[index];
    const previous = points[index - 1];

    if (!point || !previous) {
      continue;
    }

    total += point.distanceTo(previous);
    distances.push(total);
  }

  return { points, total, distances };
}
