import { CatmullRomCurve3, Vector3 } from 'three';

import { toVector3, WORLD_UP, type Vec3Tuple } from '../math/vector';
import { EASE_IN_OUT_CUBIC_PEAK_RATE } from '../math/easing';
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

/**
 * 入场引导线：全景机位到第一颗星停靠位的直线段。
 *
 * 它是**可见的**（`OrbitRenderer` 会把它画出来），摄像机也确实沿它飞，
 * 所以「镜头与画面里的轨迹脱节」这件事在入场段不再成立。
 */
export type OrbitEntry = {
  fromId: 'overview';
  toId: string;
  /** 起点 = 全景机位。 */
  from: Vector3;
  /** 终点 = 第一颗星的停靠位（随后接到主轨道的 `arrivalU`）。 */
  to: Vector3;
  /** 视线方向（单位向量）。 */
  direction: Vector3;
  /** 直线长度（世界单位）。 */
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
  /**
   * 入场引导线：全景机位 → 第一颗星停靠位的**直线**。
   *
   * 为什么需要它：全景机位在轨道起点之外（`u` 不存在），所以第一段飞行
   * 无法用主轨道的参数区间描述。早期版本把它伪装成「uFrom === uTo 的零长度
   * 轨段」，于是遥测里 `railU` 一动不动却走了二十多个世界单位，
   * 观者看到的是「镜头和可见轨迹脱节」。
   *
   * 现在入场段有自己的、**被真正画出来**的引导线：摄像机沿这条线飞，
   * 遥测里 `railU` 为空（没有主轨道参数），抵达后才接到主轨道的 `u`。
   * 这是一次显式的电影式入场，不是伪装的轨道运动。
   */
  entry: OrbitEntry;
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

  const entry: OrbitEntry = {
    fromId: 'overview',
    toId: first.id,
    from: overview.position,
    to: firstStance.position,
    direction: new Vector3().subVectors(firstStance.position, overview.position).normalize(),
    length: overview.position.distanceTo(firstStance.position),
  };

  return { anchors, curve, totalLength, stances, segments, overview, entry };
}

/** 节点在轨道上的等弧长参数；节点不在本次计划里时返回 null。 */
export function locateNode(plan: OrbitPlan, nodeId: string): OrbitStance | null {
  return plan.stances.get(nodeId) ?? null;
}

/**
 * 一次飞行的几何。
 *
 * 两种：
 * - `rail`：沿主轨道从 uFrom 到 uTo 的一段。任意两颗星之间都能取到
 *   （相邻是短段，跨行是长段），因此自由探索不需要另一套曲线——
 *   这是「镜头永远贴着同一条星轨」的来源。
 * - `entry`：首页全景机位 → 第一颗星，沿 `plan.entry` 那条**被画出来的**
 *   引导线。它没有主轨道参数，所以 `railU` 为空，而不是伪造一个固定值。
 */
export type OrbitLeg = OrbitRailLeg | OrbitEntryLeg;

type OrbitLegBase = {
  fromId: string;
  toId: string;
  /** 这一段要走的路径长度（rail 段为弧长，entry 段为直线长度）。 */
  arcLength: number;
  duration: number;
};

export type OrbitRailLeg = OrbitLegBase & {
  kind: 'rail';
  uFrom: number;
  uTo: number;
  /** 是否反向（uTo < uFrom）。 */
  backward: boolean;
};

export type OrbitEntryLeg = OrbitLegBase & {
  kind: 'entry';
  /** 引导线端点（引用 plan.entry 上的向量，不复制）。 */
  from: Vector3;
  to: Vector3;
  /** 抵达后接入主轨道的哪个参数。 */
  arrivalU: number;
};

export function createOrbitLeg(
  plan: OrbitPlan,
  fromId: string,
  toId: string,
  tuning: CameraTuning = CAMERA_TUNING,
): OrbitRailLeg | null {
  const from = plan.stances.get(fromId);
  const to = plan.stances.get(toId);

  if (!from || !to || fromId === toId) {
    return null;
  }

  const arcLength = Math.abs(to.u - from.u) * plan.totalLength;

  return {
    kind: 'rail',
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
): OrbitRailLeg | null {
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
    kind: 'rail',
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

/**
 * 从全景机位进入第一颗星的入场段。
 *
 * 早期版本把它写成 `uFrom === uTo` 的零长度轨段，位置完全靠「起点偏差补偿」
 * 把镜头从全景机位拉到停靠位：遥测里 `railU` 全程不动、`arcLength` 为 0，
 * 时长却按「直线距离 × 0.6」算——这是自相矛盾的一份假轨道进度。
 * 现在入场段如实描述成一条直线引导线，时长按**它自己的长度**推算。
 */
export function createEntryLeg(
  plan: OrbitPlan,
  toId: string,
  tuning: CameraTuning = CAMERA_TUNING,
): OrbitEntryLeg | null {
  const stance = plan.stances.get(toId);

  if (!stance) {
    return null;
  }

  const { from, to } = plan.entry;
  const length = from.distanceTo(to);

  if (length < MIN_LEG_LENGTH) {
    return null;
  }

  return {
    kind: 'entry',
    fromId: 'overview',
    toId,
    from,
    to,
    arrivalU: stance.u,
    arcLength: length,
    duration: resolveDuration(length, tuning),
  };
}

/**
 * 时长 = 路径长度 / 巡航速度，并夹在 [min, max] 之间。
 *
 * 长段会超出 `maxDuration`，此时改用**最大平均速度**反算时长下限，
 * 避免「一秒钟飞完两百个世界单位」的观感。
 *
 * 语义边界（M01-R1.2 明确）：这里约束的是**平均速度**。
 * 位移进度用 `easeInOutCubic`，其导数峰值是 3，所以实际瞬时峰值
 * 是平均值的 3 倍 —— 见 `instantaneousSpeedLimit` 与 `legPeakSpeed`。
 * 不要把 `maxMeanSpeed` 当成「瞬时速度上限」来读。
 */
export function resolveDuration(length: number, tuning: CameraTuning = CAMERA_TUNING): number {
  const natural = length / tuning.cruiseSpeed;
  const clamped = Math.min(tuning.maxDuration, Math.max(tuning.minDuration, natural));
  const speedFloor = length / tuning.maxMeanSpeed;
  return Math.max(clamped, speedFloor);
}

/**
 * **轨道参考点**的瞬时速度上界（世界单位 / 秒）。
 *
 * = 最大平均速度 × `easeInOutCubic` 的导数峰值。可证：轨道点速度
 * = 弧长 × |deased/dt| / 时长 ≤ 弧长 / 时长 × 3 ≤ `maxMeanSpeed × 3`。
 *
 * 它约束的是「镜头在轨道上的参考点跑多快」，**不含伴轨偏移自身的摆动**：
 * 偏移在段两端是 `arrivalDistance` 量级、中段收到 `midPullBack`，所以短航段
 * 上镜头实际走的路径比轨道弧长更长（实测一段 1.4 单位的 hop 横移约 10 单位，
 * 摄像机峰值 43.3 而轨道点峰值只有 27.7）。真正逐帧测量摄像机时请对照
 * 「实测上界」，本函数只保证轨道那一层。
 */
export function instantaneousSpeedLimit(tuning: CameraTuning = CAMERA_TUNING): number {
  return tuning.maxMeanSpeed * EASE_IN_OUT_CUBIC_PEAK_RATE;
}

/**
 * 某一段飞行的**平均**速度（世界单位 / 秒），即 `路径长度 / 时长`。
 *
 * rail 段的路径长度是轨道弧长，entry 段是引导线长度。这也是
 * `resolveDuration` 用来压住速度的量 —— 它**不是**瞬时峰值。
 */
export function legMeanSpeed(leg: OrbitLeg): number {
  return leg.duration > 0 ? leg.arcLength / leg.duration : 0;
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
