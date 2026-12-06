import { CatmullRomCurve3, Vector3 } from 'three';

import { toVector3, WORLD_UP, type Vec3Tuple } from '../math/vector';
import { CAMERA_TUNING, type CameraTuning } from '../camera/CameraConfig';

export type OrbitAnchor = {
  id: string;
  position: Vec3Tuple;
};

/** 镜头在某个节点上的停靠位姿。 */
export type OrbitStance = {
  nodeId: string;
  /** 停靠位置：轨道点沿切向后撤 + 抬升。 */
  position: Vector3;
  /** 视线落点（节点中心，构图偏移由装配层叠加）。 */
  lookAt: Vector3;
  /** 轨道在该点的切向（朝向后一颗）。 */
  tangent: Vector3;
  /** 该点在整条轨道上的等弧长参数 u ∈ [0,1]。 */
  u: number;
};

/** 两颗相邻节点之间的可见轨段。 */
export type OrbitSegment = {
  id: string;
  fromId: string;
  toId: string;
  uStart: number;
  uEnd: number;
  /** 可见星轨上的弧长区间。 */
  arcStart: number;
  arcEnd: number;
  length: number;
};

export type OrbitPlan = {
  anchors: readonly OrbitAnchor[];
  /**
   * **唯一一条**轨道曲线：既是被画出来的金色星轨，
   * 也是摄像机取位的参考系。摄像机的实际位置由
   * `轨道点 + 伴轨偏移` 得到，偏移量有上界、可测量（见 OrbitSampler）。
   */
  curve: CatmullRomCurve3;
  totalLength: number;
  stances: Map<string, OrbitStance>;
  segments: OrbitSegment[];
  /** 首页全景机位：退到轨道起点之后，沿轨道看向纵深。 */
  overview: OrbitStance;
};

const LENGTH_DIVISIONS = 640;

/**
 * 规划一条轨道。
 *
 * 全部几何只在这里生成一次：可见星轨 = 摄像机参考系 = `curve`。
 * 上一版可见星轨用 `buildRouteCurve`、摄像机另用 `buildTravelCurve`，
 * 两条曲线毫无关系，于是「镜头挑了一条线、画面里画着另一条线」。
 */
export function createOrbitPlan(
  anchors: readonly OrbitAnchor[],
  tuning: CameraTuning = CAMERA_TUNING,
): OrbitPlan {
  if (anchors.length === 0) {
    throw new Error('createOrbitPlan 需要至少一个节点。');
  }

  const points = anchors.map((anchor) => toVector3(anchor.position));
  const curve = new CatmullRomCurve3(points, false, 'centripetal', 0.5);
  curve.arcLengthDivisions = tuning.arcLengthDivisions;
  curve.updateArcLengths();

  const totalLength = curve.getLength();

  // 控制点在曲线上的位置：CatmullRomCurve3 的 getPoint(i/(n-1)) 正好落在第 i 个控制点，
  // 但摄像机要用等弧长参数，所以再把它换算成累计弧长比例。
  const lengths = curve.getLengths(LENGTH_DIVISIONS);
  const uOfIndex = (index: number): number => {
    if (anchors.length === 1 || totalLength <= 0) {
      return 0;
    }
    const t = index / (anchors.length - 1);
    const scaled = t * LENGTH_DIVISIONS;
    const low = Math.floor(scaled);
    const high = Math.min(LENGTH_DIVISIONS, low + 1);
    const lowLength = lengths[low] ?? 0;
    const highLength = lengths[high] ?? lowLength;
    const arc = lowLength + (highLength - lowLength) * (scaled - low);
    return Math.min(1, Math.max(0, arc / totalLength));
  };

  const stances = new Map<string, OrbitStance>();
  anchors.forEach((anchor, index) => {
    const u = uOfIndex(index);
    const servicePoint = curve.getPointAt(u, new Vector3());
    const tangent = curve.getTangentAt(u, new Vector3());
    const position = servicePoint
      .clone()
      .addScaledVector(tangent, -tuning.arrivalDistance)
      .addScaledVector(WORLD_UP, tuning.arrivalRise);

    stances.set(anchor.id, {
      nodeId: anchor.id,
      position,
      lookAt: servicePoint,
      tangent,
      u,
    });
  });

  const segments: OrbitSegment[] = [];
  for (let index = 0; index < anchors.length - 1; index += 1) {
    const from = anchors[index];
    const to = anchors[index + 1];
    if (!from || !to) continue;

    const uStart = uOfIndex(index);
    const uEnd = uOfIndex(index + 1);
    const arcStart = uStart * totalLength;
    const arcEnd = uEnd * totalLength;

    segments.push({
      id: `${from.id}->${to.id}`,
      fromId: from.id,
      toId: to.id,
      uStart,
      uEnd,
      arcStart,
      arcEnd,
      length: Math.max(0, arcEnd - arcStart),
    });
  }

  const first = anchors[0]!;
  const firstStance = stances.get(first.id)!;
  const firstPoint = firstStance.lookAt;
  const overview: OrbitStance = {
    nodeId: 'overview',
    position: firstPoint
      .clone()
      .addScaledVector(firstStance.tangent, -tuning.arrivalDistance * 3.8)
      .addScaledVector(WORLD_UP, tuning.arrivalDistance * 0.95),
    lookAt: firstPoint
      .clone()
      .addScaledVector(firstStance.tangent, tuning.arrivalDistance * 1.6),
    tangent: firstStance.tangent.clone(),
    u: 0,
  };

  return { anchors, curve, totalLength, stances, segments, overview };
}

/** 节点在轨道上的等弧长参数；节点不在本次计划里时返回 null。 */
export function locateNode(plan: OrbitPlan, nodeId: string): OrbitStance | null {
  return plan.stances.get(nodeId) ?? null;
}

/**
 * 一次飞行的几何：轨道上从 uFrom 到 uTo 的一段。
 *
 * 任意两颗星之间都能取到一段（相邻是短段，跨行是长段），
 * 因此自由探索不需要另一套曲线——这是「镜头永远贴着同一条星轨」的来源。
 */
export type OrbitLeg = {
  fromId: string;
  toId: string;
  uFrom: number;
  uTo: number;
  /** 轨道上的弧长（非负）。 */
  arcLength: number;
  /** 是否反向（uTo < uFrom）。 */
  backward: boolean;
  duration: number;
};

export function createOrbitLeg(
  plan: OrbitPlan,
  fromId: string,
  toId: string,
  tuning: CameraTuning = CAMERA_TUNING,
): OrbitLeg | null {
  const from = plan.stances.get(fromId);
  const to = plan.stances.get(toId);

  if (!from || !to || fromId === toId) {
    return null;
  }

  const arcLength = Math.abs(to.u - from.u) * plan.totalLength;

  return {
    fromId,
    toId,
    uFrom: from.u,
    uTo: to.u,
    arcLength,
    backward: to.u < from.u,
    duration: resolveDuration(arcLength, tuning),
  };
}

/**
 * 从「轨道上的当前位置」飞到目标节点。
 *
 * 自由改道时摄像机已经不在任何节点的停靠位上，此时按当前 u 起算，
 * 而不是假装从上一个节点出发——这是「不回起点」在几何上的保证。
 */
export function createOrbitLegFromU(
  plan: OrbitPlan,
  uFrom: number,
  toId: string,
  tuning: CameraTuning = CAMERA_TUNING,
): OrbitLeg | null {
  const stance = plan.stances.get(toId);

  if (!stance) {
    return null;
  }

  const from = Math.min(1, Math.max(0, uFrom));
  const to = stance.u;
  const arcLength = Math.abs(to - from) * plan.totalLength;

  if (arcLength < MIN_LEG_LENGTH) {
    return null;
  }

  return {
    fromId: `u:${from.toFixed(4)}`,
    toId,
    uFrom: from,
    uTo: to,
    arcLength,
    backward: to < from,
    duration: resolveDuration(arcLength, tuning),
  };
}

/** 小于这个弧长的行程不构成一次飞行（已经停在那儿了）。 */
export const MIN_LEG_LENGTH = 0.35;

/** 从全景机位进入轨道起点的第一段。 */export function createEntryLeg(
  plan: OrbitPlan,
  toId: string,
  tuning: CameraTuning = CAMERA_TUNING,
): OrbitLeg | null {
  const to = plan.stances.get(toId);
  const first = plan.anchors[0];

  if (!to || !first) {
    return null;
  }

  const arcLength = Math.abs(to.u) * plan.totalLength;
  const distance = plan.overview.position.distanceTo(to.position);

  return {
    fromId: 'overview',
    toId,
    uFrom: to.u,
    uTo: to.u,
    arcLength,
    backward: false,
    duration: resolveDuration(Math.max(distance * 0.6, arcLength), tuning),
  };
}

/**
 * 时长 = 弧长 / 巡航速度，并夹在 [min, max] 之间。
 * 跨整条轨道的大跳会超出 max，此时改用最大速度反算下限，
 * 避免「一秒钟飞完两百个世界单位」的观感。
 */
export function resolveDuration(length: number, tuning: CameraTuning = CAMERA_TUNING): number {
  const natural = length / tuning.cruiseSpeed;
  const clamped = Math.min(tuning.maxDuration, Math.max(tuning.minDuration, natural));
  const speedFloor = length / tuning.maxSpeed;
  return Math.max(clamped, speedFloor);
}

/** 沿轨道等弧长取点（可见星轨的采样，也是摄像机的参考点）。 */
export function sampleOrbitPoint(plan: OrbitPlan, u: number, out = new Vector3()): Vector3 {
  return plan.curve.getPointAt(Math.min(1, Math.max(0, u)), out);
}

/** 取一段轨道的采样点，用于渲染高亮轨段。 */
export function sampleSegmentPoints(
  plan: OrbitPlan,
  uStart: number,
  uEnd: number,
  count: number,
): Vector3[] {
  const points: Vector3[] = [];
  const steps = Math.max(2, count);

  for (let index = 0; index <= steps; index += 1) {
    const u = uStart + ((uEnd - uStart) * index) / steps;
    points.push(sampleOrbitPoint(plan, u));
  }

  return points;
}

/** 覆盖 [uFrom, uTo] 的可见轨段（用于高亮「当前正在用的轨段」）。 */
export function segmentsCovering(plan: OrbitPlan, uFrom: number, uTo: number): OrbitSegment[] {
  const low = Math.min(uFrom, uTo);
  const high = Math.max(uFrom, uTo);
  const epsilon = 1e-6;

  return plan.segments.filter(
    (segment) => segment.uEnd > low + epsilon && segment.uStart < high - epsilon,
  );
}
