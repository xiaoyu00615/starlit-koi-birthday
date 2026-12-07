import { CatmullRomCurve3, Vector3, type Curve } from 'three';

import { toVector3, WORLD_UP, type Vec3Tuple } from '../math/vector';
import { EASE_IN_OUT_CUBIC_PEAK_RATE } from '../math/easing';
import { CAMERA_TUNING, type CameraTuning } from '../camera/CameraConfig';

import { createFilletedRoute } from './RouteSmoothing';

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
   *
   * 类型是 `Curve<Vector3>` 而不是 `CatmullRomCurve3`：方案 B（路线平滑）
   * 会把轨道换成「折角圆弧化」的折线曲线，两者只有基类接口是共同的。
   */
  curve: Curve<Vector3>;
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

export type OrbitPlanOptions = {
  /**
   * 路线平滑（M01-CAMERA-02 的方案 B）：把折角换成圆弧。
   *
   * 打开之后 `stances.lookAt` 取**星辰坐标本身**而不是轨道点——轨道在折角处
   * 让开了，星心不在轨道上，构图仍必须对着星。关掉时两者是同一个点。
   */
  smoothing?: { maxRadius: number } | null;
};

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
  options: OrbitPlanOptions = {},
): OrbitPlan {
  if (anchors.length === 0) {
    throw new Error('createOrbitPlan 需要至少一个节点。');
  }

  const points = anchors.map((anchor) => toVector3(anchor.position));
  const smoothing = options.smoothing ?? null;
  const filleted = smoothing
    ? createFilletedRoute(points, { maxRadius: smoothing.maxRadius })
    : null;

  const curve =
    filleted?.curve ?? new CatmullRomCurve3(points, false, 'centripetal', 0.5);
  curve.arcLengthDivisions = tuning.arcLengthDivisions;
  curve.updateArcLengths();

  const totalLength = curve.getLength();

  // 控制点在曲线上的位置：CatmullRomCurve3 的 getPoint(i/(n-1)) 正好落在第 i 个控制点，
  // 但摄像机要用等弧长参数，所以再把它换算成累计弧长比例。
  const lengths = filleted ? curve.getLengths() : curve.getLengths(LENGTH_DIVISIONS);
  const uOfIndex = (index: number): number => {
    if (anchors.length === 1 || totalLength <= 0) {
      return 0;
    }
    // 圆角化之后轨道不再穿过星心：参数取「离这颗星最近的那个轨道点」。
    if (filleted) {
      return Math.min(1, Math.max(0, filleted.starU[index] ?? 0));
    }
    const divisions = LENGTH_DIVISIONS;
    const t = index / (anchors.length - 1);
    const scaled = t * divisions;
    const low = Math.floor(scaled);
    const high = Math.min(divisions, low + 1);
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
      // 构图注视点：平滑之后轨道让开了，视线的落点仍然是星辰本身。
      lookAt: filleted ? toVector3(anchor.position) : servicePoint,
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
 * 抵达某颗星时的机位。
 *
 * 为什么不能直接用 `plan.stances`：那张表是按「沿 u 增大方向抵达」定义的
 * ——镜头后撤到轨道点的 `-tangent` 侧，看着星星。反向飞的时候，
 * 那个位置在前进方向的**前方**：镜头会飞过星星、再回头 180° 才能看它
 * （实测反向航向误差 173°，收尾一帧还要硬转回来）。
 *
 * 所以抵达位必须知道「从哪一侧来」：
 * - 正向：`railPoint − travel·d`，即停在星星之前，看着它；
 * - 反向：`railPoint − travel·d` 同样成立——只要 `travel = −tangent`，
 *   眼睛自然就落在星星前进方向的这一侧。一个公式，两个方向都对。
 *
 * `travelDirection` 同时是「抵达瞬间镜头该朝哪」的基准（再叠加构图偏移），
 * 因此反向抵达不需要在最后转头，它一路都在看自己前进的方向。
 */
export type ArrivalFrame = {
  /** 镜头停靠位置。 */
  position: Vector3;
  /** 轨道上的落点（节点附近的金轨点，不含构图偏移）。 */
  railPoint: Vector3;
  /** 抵达时的前进方向（单位向量，已含反向）。 */
  travelDirection: Vector3;
  /** 该点在整条轨道上的等弧长参数。 */
  u: number;
};

export function resolveArrivalFrame(
  plan: OrbitPlan,
  toId: string,
  backward: boolean,
  tuning: CameraTuning = CAMERA_TUNING,
): ArrivalFrame | null {
  const stance = plan.stances.get(toId);
  if (!stance) return null;

  const railPoint = stance.lookAt.clone();
  const travelDirection = stance.tangent.clone();
  if (backward) travelDirection.negate();

  const position = railPoint
    .clone()
    .addScaledVector(travelDirection, -tuning.arrivalDistance)
    .addScaledVector(WORLD_UP, tuning.arrivalRise);

  return { position, railPoint, travelDirection, u: stance.u };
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
  /**
   * 引导线起点 = **入场那一刻摄像机的真实位置**（拷贝，不引用 `plan.entry`）。
   *
   * 为什么要拷贝而不是引用计划里的固定端点：首次入场途中暂停、改选别的星时，
   * 起点必须是镜头此刻所在的位置，终点必须换成新目标的停靠位。早期这里固定
   * 引用 `plan.entry.to`（第一颗星），而 `CameraMotion` 的终点取自
   * `stanceOf(toId)`——两者在改道后不是同一个点，最后一帧只能靠瞬移补上。
   */
  from: Vector3;
  /** 引导线终点 = 所选目标节点的停靠位（与 `stanceOf(toId)` 严格同一点）。 */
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
 * 把一段跨多个节点的航段拆成**逐节点的子航段**（M01-CAMERA-02 的方案 C）。
 *
 * 为什么需要它：`guardian → wish` 一次飞过 `courage` 与 `fortune` 两个折角，
 * 而这段路的时长预算是一份——中间那两个 146°/104° 的折角既不在出发窗口、
 * 也不在抵达窗口，只能靠巡航的角速度去追。实测需求 2553°/s、上限 95°/s，
 * 镜头在这些折角上会持续 1–2 秒对着别处。
 *
 * 拆开之后，每个折角都变成某一段的**端头**：那一段的抵达融合负责「转过去看它」，
 * 下一段的出发融合负责「从它转向新航向」，两段都有各自的时间预算。
 *
 * 返回顺序与前进方向一致；不足一段时原样返回一个元素的数组。
 */
export function splitLegAtNodes(plan: OrbitPlan, leg: OrbitLeg): OrbitLeg[] {
  if (leg.kind !== 'rail') {
    return [leg];
  }

  const low = Math.min(leg.uFrom, leg.uTo);
  const high = Math.max(leg.uFrom, leg.uTo);
  const between: { id: string; u: number }[] = [];

  for (const stance of plan.stances.values()) {
    if (stance.u > low + 1e-6 && stance.u < high - 1e-6) {
      between.push({ id: stance.nodeId, u: stance.u });
    }
  }

  if (between.length === 0) {
    return [leg];
  }

  // 沿前进方向排序：反向段的 u 是从大到小的。
  between.sort((left, right) => (leg.backward ? right.u - left.u : left.u - right.u));

  const stops = [
    { id: leg.fromId, u: leg.uFrom },
    ...between,
    { id: leg.toId, u: leg.uTo },
  ];

  const legs: OrbitLeg[] = [];

  for (let index = 0; index < stops.length - 1; index += 1) {
    const from = stops[index]!;
    const to = stops[index + 1]!;
    const arcLength = Math.abs(to.u - from.u) * plan.totalLength;

    if (arcLength < MIN_LEG_LENGTH) {
      continue;
    }

    legs.push({
      kind: 'rail',
      fromId: from.id,
      toId: to.id,
      uFrom: from.u,
      uTo: to.u,
      arcLength,
      backward: to.u < from.u,
      duration: resolveDuration(arcLength),
    });
  }

  return legs.length > 0 ? legs : [leg];
}

/**
 * 收尾段时长区间（秒）。
 *
 * 收尾段只有零点几个世界单位，用常规的 `resolveDuration` 会被 `minDuration`
 * （1.5s）撑成「几乎不动地停一秒半」。这里单独给一条更快的曲线：
 * 短到不拖沓，长到看得出镜头确实在移动（而不是凭空跳过去）。
 */
export const SETTLE_MIN_DURATION = 0.25;
export const SETTLE_MAX_DURATION = 1.2;

/**
 * 「只差一点点」时用的一段短途收尾：从摄像机此刻的位置**直线**走到停靠位。
 *
 * 为什么用入场段形状而不是轨段：
 * 主轨段的 `sample()` 带伴轨偏移，端点权值在 s=0/1 处才收拢到停靠位。
 * 若拿一段 arcLength≈0 的轨段来收尾，s 走到中段时偏移会重新张开到
 * `midPullBack/midRise/midLateral`——实测能把镜头甩出 7 个世界单位再拉回来，
 * 0.25 秒内完成，肉眼就是一次抽搐。
 * 直线段没有这个问题：位置是起点与终点的线性插值，长度就是真实剩余距离。
 *
 * 朝向仍由 `CameraMotion` 用起止四元数球面插值处理，所以即使距离为 0
 * （位置已经到了、只是朝向差一点），这一段也只会原地转身，不会瞬移。
 */
export function createSettleEntryLeg(
  plan: OrbitPlan,
  toId: string,
  from: Vector3,
  tuning: CameraTuning = CAMERA_TUNING,
  backward = false,
): OrbitEntryLeg | null {
  const frame = resolveArrivalFrame(plan, toId, backward, tuning);

  if (!frame) {
    return null;
  }

  const origin = from.clone();
  const target = frame.position;
  const length = origin.distanceTo(target);

  if (!Number.isFinite(length) || length < 0) {
    return null;
  }

  const natural = length / tuning.cruiseSpeed;
  const duration = Math.min(SETTLE_MAX_DURATION, Math.max(SETTLE_MIN_DURATION, natural));

  return {
    kind: 'entry',
    fromId: 'camera',
    toId,
    from: origin,
    to: target,
    arrivalU: frame.u,
    arcLength: length,
    duration,
  };
}

/**
 * 从「摄像机此刻的位置」进入所选节点的入场段。
 *
 * 早期版本把它写成 `uFrom === uTo` 的零长度轨段，位置完全靠「起点偏差补偿」
 * 把镜头从全景机位拉到停靠位：遥测里 `railU` 全程不动、`arcLength` 为 0，
 * 时长却按「直线距离 × 0.6」算——这是自相矛盾的一份假轨道进度。
 * 后来改成一条如实描述的直线引导线，但端点仍然写死成 `plan.entry`：
 * **首次入场途中改选别的星时，引导线还指着第一颗星，而镜头最后要停在新目标上**，
 * 于是最后一帧只能瞬移过去。现在起点取调用方给的真实位置，终点取目标停靠位，
 * 两者都由这一段自己持有，改道就是「另起一条从当前位姿出发的线」。
 *
 * `from` 省略时用全景机位（首次入场），保持既有调用与语义不变。
 */
export function createEntryLeg(
  plan: OrbitPlan,
  toId: string,
  tuning: CameraTuning = CAMERA_TUNING,
  from: Vector3 = plan.entry.from,
  backward = false,
): OrbitEntryLeg | null {
  const frame = resolveArrivalFrame(plan, toId, backward, tuning);

  if (!frame) {
    return null;
  }

  const origin = from.clone();
  const target = frame.position;
  const length = origin.distanceTo(target);

  if (length < MIN_LEG_LENGTH) {
    return null;
  }

  return {
    kind: 'entry',
    // 起点不是某个节点，而是「入场那一刻摄像机在哪」，所以不冒充 overview。
    fromId: 'camera',
    toId,
    from: origin,
    to: target,
    arrivalU: frame.u,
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
