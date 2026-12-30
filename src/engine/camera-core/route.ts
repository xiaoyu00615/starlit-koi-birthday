import { Vector3 } from 'three';

import { stoppingDistance, type CameraCoreLimits } from './limits';
import {
  laneForDirection,
  laneOffsetOf,
  type DockNode,
  type LaneId,
  type TrackNetwork,
} from './network';

/**
 * G12 路线几何：主线弧长坐标上的车道行进（与节点生成共用数据模型）。
 *
 * 路线是「段」的序列，每段以自身参数 σ 求值位置，再经弧长映射
 * d→σ（五次 Hermite 反演，C2）得到严格弧长参数化：
 * - `lane` 段：P(σ)=main(σ)+sideRight(σ)·o(σ)，o(σ) 是横向偏移
 *   剖面（七次多项式过渡，端点一至三阶导数为零）。同车道续行
 *   o 恒定；换车道（去↔回停靠位不同侧）o 在出发段平滑过渡
 *   2δ；从主线停靠点出发 o 由 0 过渡到 ±δ。
 * - `merge` 段：五次 Hermite 并线（全景/产品停靠位等轨道外出发），
 *   端点位置/切向/加速度指定，C2 接入车道。
 * - 过冲改道：先沿当前车道减速到停住点（段末 stopAtEnd），
 *   再沿较短弧走回（自动换到回程车道），不瞬间调头、不绕整圈。
 *
 * 方向规则与 G11 一致：沿闭环较短弧；方向决定车道（去程/回程），
 * 返回必然走另一条车道。跨节点沿弧顺序经过中间停靠节点。
 */

export type RoutePieceKind = 'merge' | 'lane';

export type RoutePiece = {
  kind: RoutePieceKind;
  length: number;
  startDistance: number;
  stopAtEnd: boolean;
  evalAt: (localDistance: number, out: Vector3) => Vector3;
  tangentAt: (localDistance: number, out: Vector3) => Vector3;
  curvatureAt: (localDistance: number) => number;
  /** 本段横向偏移（相对主线；并线段为 NaN）。 */
  offsetAt: (localDistance: number) => number;
  /** 一次求值位置/切向/曲率向量（热路径用）。 */
  frameAt: (localDistance: number) => {
    position: Vector3;
    tangent: Vector3;
    curvatureVector: Vector3;
    curvature: number;
  };
};

export type CameraRoute = {
  pieces: readonly RoutePiece[];
  length: number;
  /** 主行进方向（沿主线 s 增大为 +1）。 */
  direction: 1 | -1;
  /** 本段车道（去程/回程）。 */
  lane: LaneId;
  turnaround: boolean;
  targetNode: DockNode;
  /** 目标停靠位（对应车道）。 */
  targetPosition: Vector3;
  intermediateIds: readonly string[];
  /**
   * 中间星在路线上的弧长坐标（升序，G17 贝塞尔速度门用）：
   * 跨节点飞行在每个中间星处降速过站、逐段重新加速。
   * 外圈路线不提供（空数组，贝塞尔只用于八字路线）。
   */
  gateDistances: readonly number[];
  /** 主轨段距所走车道的最大偏差（换道过渡完成后，构造性 ≈0）。 */
  laneDeviation: number;
  /** 全程距主线的最大横向距离（车道偏移 δ + 并线，量测用）。 */
  maxMainOffset: number;
  startDistanceToMain: number;
  startTangent: Vector3;
  endTangent: Vector3;
  positionAt: (distance: number, out: Vector3) => Vector3;
  tangentAt: (distance: number, out: Vector3) => Vector3;
  curvatureAt: (distance: number) => number;
  /** 距离 d 处横向偏移（并线段返回投影偏移近似）。 */
  offsetAt: (distance: number) => number;
  isMergeAt: (distance: number) => boolean;
  frameAt: (distance: number) => {
    position: Vector3;
    tangent: Vector3;
    curvatureVector: Vector3;
    curvature: number;
  };
  stopDistances: readonly number[];
  /** 路线采样点（调试/俯视图用）。 */
  samplePoints: (count: number) => Vector3[];
};

function clamp(value: number, low: number, high: number): number {
  return Math.min(high, Math.max(low, value));
}

/** 七次过渡剖面：端点 1–3 阶导数为零（换道横向 jerk 有界）。 */
function septic(u: number): number {
  const x = clamp(u, 0, 1);
  return x * x * x * x * (35 + x * (-84 + x * (70 - 20 * x)));
}
function septicDeriv(u: number): number {
  const x = clamp(u, 0, 1);
  return 140 * x ** 3 - 420 * x ** 4 + 420 * x ** 5 - 140 * x ** 6;
}
function septicSecond(u: number): number {
  const x = clamp(u, 0, 1);
  return 420 * x ** 2 - 1680 * x ** 3 + 2100 * x ** 4 - 840 * x ** 5;
}

/**
 * 弧长映射：参数 σ∈[σ0,σ1] 的曲线 P(σ) → 弧长 d 的 C2 反演。
 * 结点处存 σ、dσ/dd=1/|P′|、d²σ/dd²=−(P′·P″)/|P′|⁴，
 * 段内五次 Hermite——反函数 C2，交付速度/加速度不逐结点跳变。
 */
type ArcMap = {
  length: number;
  sigmaAt: (distance: number) => number;
};

/** 参数曲线求值：位置 + 一阶 + 二阶导数（对 σ）。 */
type SigmaEval = (sigma: number) => {
  point: Vector3;
  deriv: Vector3;
  second: Vector3;
};

function buildArcMap(sigma0: number, sigma1: number, evalSigma: SigmaEval): ArcMap {
  const span = sigma1 - sigma0;
  const sign = span >= 0 ? 1 : -1;
  const knots = Math.max(8, Math.ceil(Math.abs(span) / 0.5));
  const sigmas = new Float64Array(knots + 1);
  const distances = new Float64Array(knots + 1);
  const firstDeriv = new Float64Array(knots + 1);
  const secondDeriv = new Float64Array(knots + 1);
  const speeds = new Float64Array(knots + 1);
  for (let i = 0; i <= knots; i += 1) {
    const sigma = sigma0 + (span * i) / knots;
    sigmas[i] = sigma;
    const { deriv, second } = evalSigma(sigma);
    const speed = Math.max(1e-9, deriv.length());
    speeds[i] = speed;
    // dσ/dd 带符号：σ 递减段（回程）为负——初版漏符号导致回程路线折返。
    firstDeriv[i] = sign / speed;
    secondDeriv[i] = -deriv.dot(second) / (speed * speed * speed * speed);
  }
  for (let i = 1; i <= knots; i += 1) {
    const midSigma = (sigmas[i - 1]! + sigmas[i]!) / 2;
    const midSpeed = Math.max(1e-9, evalSigma(midSigma).deriv.length());
    distances[i] = distances[i - 1]!
      + Math.abs(sigmas[i]! - sigmas[i - 1]!) * (speeds[i - 1]! + 4 * midSpeed + speeds[i]!) / 6;
  }
  const length = Math.max(1e-9, distances[knots]!);
  const sigmaAt = (distance: number): number => {
    const target = clamp(distance, 0, length);
    let low = 0;
    let high = knots;
    while (low < high - 1) {
      const mid = (low + high) >> 1;
      if (distances[mid]! < target) low = mid;
      else high = mid;
    }
    const h = Math.max(1e-12, distances[high]! - distances[low]!);
    const u = (target - distances[low]!) / h;
    const u2 = u * u;
    const u3 = u2 * u;
    const u4 = u3 * u;
    const u5 = u4 * u;
    return sigmas[low]! * (1 - 10 * u3 + 15 * u4 - 6 * u5)
      + sigmas[high]! * (10 * u3 - 15 * u4 + 6 * u5)
      + firstDeriv[low]! * h * (u - 6 * u3 + 8 * u4 - 3 * u5)
      + firstDeriv[high]! * h * (-4 * u3 + 7 * u4 - 3 * u5)
      + secondDeriv[low]! * h * h * (0.5 * u2 - 1.5 * u3 + 1.5 * u4 - 0.5 * u5)
      + secondDeriv[high]! * h * h * (0.5 * u3 - u4 + 0.5 * u5);
  };
  return { length, sigmaAt };
}

/** 由 P/P′/P″（对 σ）组装位置/切向/曲率向量（对弧长 d）。 */
function frameFromDerivs(point: Vector3, deriv: Vector3, second: Vector3) {
  const speed = Math.max(1e-9, deriv.length());
  const tangent = deriv.clone().divideScalar(speed);
  const curvatureVector = second.clone()
    .addScaledVector(deriv, -deriv.dot(second) / (speed * speed))
    .divideScalar(speed * speed);
  return {
    position: point,
    tangent,
    curvatureVector,
    curvature: curvatureVector.length(),
  };
}

/** 路线段构建器（G16 八字路线复用 mergePiece 并线段）。 */
export type PieceBuilder = Omit<RoutePiece, 'startDistance'>;

function lanePiece(
  network: TrackNetwork,
  sigma0: number,
  sigma1: number,
  offsetFrom: number,
  offsetTo: number,
  transitionLength: number,
  stopAtEnd: boolean,
): PieceBuilder {
  const direction = (sigma1 >= sigma0 ? 1 : -1) as 1 | -1;
  const arcSpan = Math.abs(sigma1 - sigma0);
  const transition = clamp(transitionLength, 0, Math.max(0, arcSpan));
  const offsetDelta = offsetTo - offsetFrom;
  const offsetAtSigma = (sigma: number): number => {
    if (transition <= 1e-9 || offsetDelta === 0) return offsetTo;
    return offsetFrom + offsetDelta * septic(Math.abs(sigma - sigma0) / transition);
  };
  // P(σ)=main+side·o；P′=T+side′·o+side·o′；P″≈κvec+side·o″+2side′·o′
  // （略 o·side″，量级 δκ²≈0.002，相对 κ 可忽略）。
  // side′ 由 side=cross(T,up)/|·| 解析求导。
  const evalSigma: SigmaEval = (sigma) => {
    const frame = network.frameAt(sigma);
    const travelled = Math.abs(sigma - sigma0);
    const u = transition > 1e-9 ? travelled / transition : 1;
    const offset = offsetAtSigma(sigma);
    const offsetDeriv = transition > 1e-9 && offsetDelta !== 0
      ? offsetDelta * septicDeriv(u) * direction / transition
      : 0;
    const offsetSecond = transition > 1e-9 && offsetDelta !== 0
      ? offsetDelta * septicSecond(u) / (transition * transition)
      : 0;
    const w = new Vector3().crossVectors(frame.tangent, new Vector3(0, 1, 0));
    const wLength = Math.max(1e-9, w.length());
    const wDeriv = new Vector3().crossVectors(frame.curvatureVector, new Vector3(0, 1, 0));
    const sideDeriv = wDeriv
      .addScaledVector(frame.sideRight, -frame.sideRight.dot(wDeriv))
      .divideScalar(wLength);
    const point = frame.point.clone().addScaledVector(frame.sideRight, offset);
    const deriv = frame.tangent.clone()
      .addScaledVector(sideDeriv, offset)
      .addScaledVector(frame.sideRight, offsetDeriv);
    const second = frame.curvatureVector.clone()
      .addScaledVector(frame.sideRight, offsetSecond)
      .addScaledVector(sideDeriv, 2 * offsetDeriv);
    return { point, deriv, second };
  };
  const arcMap = buildArcMap(sigma0, sigma1, evalSigma);
  const frameAt = (d: number) => {
    const { point, deriv, second } = evalSigma(arcMap.sigmaAt(d));
    return frameFromDerivs(point, deriv, second);
  };
  return {
    kind: 'lane',
    length: arcMap.length,
    stopAtEnd,
    evalAt: (d, out) => out.copy(frameAt(d).position),
    tangentAt: (d, out) => out.copy(frameAt(d).tangent),
    curvatureAt: (d) => frameAt(d).curvature,
    offsetAt: (d) => offsetAtSigma(arcMap.sigmaAt(d)),
    frameAt,
  };
}

export function mergePiece(
  p0: Vector3,
  p1: Vector3,
  m0: Vector3,
  m1: Vector3,
  a0: Vector3,
  a1: Vector3,
): PieceBuilder {
  const c0 = p0.clone();
  const c1 = m0.clone();
  const c2 = a0.clone().multiplyScalar(0.5);
  const dp = p1.clone().sub(p0);
  const c3 = dp.clone().multiplyScalar(10)
    .addScaledVector(m0, -6).addScaledVector(m1, -4)
    .addScaledVector(a0, -1.5).addScaledVector(a1, 0.5);
  const c4 = dp.clone().multiplyScalar(-15)
    .addScaledVector(m0, 8).addScaledVector(m1, 7)
    .addScaledVector(a0, 1.5).addScaledVector(a1, -1);
  const c5 = dp.clone().multiplyScalar(6)
    .addScaledVector(m0, -3).addScaledVector(m1, -3)
    .addScaledVector(a0, -0.5).addScaledVector(a1, 0.5);
  const evalSigma: SigmaEval = (u) => {
    const point = c5.clone().multiplyScalar(u).add(c4).multiplyScalar(u)
      .add(c3).multiplyScalar(u).add(c2).multiplyScalar(u)
      .add(c1).multiplyScalar(u).add(c0);
    const deriv = c5.clone().multiplyScalar(5 * u).addScaledVector(c4, 4).multiplyScalar(u)
      .addScaledVector(c3, 3).multiplyScalar(u).addScaledVector(c2, 2).multiplyScalar(u)
      .add(c1);
    const second = c5.clone().multiplyScalar(20 * u).addScaledVector(c4, 12).multiplyScalar(u)
      .addScaledVector(c3, 6).multiplyScalar(u).addScaledVector(c2, 2);
    return { point, deriv, second };
  };
  const arcMap = buildArcMap(0, 1, evalSigma);
  const frameAt = (d: number) => {
    const { point, deriv, second } = evalSigma(arcMap.sigmaAt(d));
    return frameFromDerivs(point, deriv, second);
  };
  return {
    kind: 'merge',
    length: arcMap.length,
    stopAtEnd: false,
    evalAt: (d, out) => out.copy(frameAt(d).position),
    tangentAt: (d, out) => out.copy(frameAt(d).tangent),
    curvatureAt: (d) => frameAt(d).curvature,
    offsetAt: () => Number.NaN,
    frameAt,
  };
}

export type RouteInput = {
  network: TrackNetwork;
  targetStationId: string;
  startPosition: Vector3;
  startForward: Vector3;
  startVelocity: Vector3;
  startAccel: Vector3;
  limits: CameraCoreLimits;
};

export function buildRoute(input: RouteInput): CameraRoute {
  const { network, limits } = input;
  const targetNode = network.nodeById(input.targetStationId);
  const startPosition = input.startPosition.clone();
  const velocity = input.startVelocity.clone();
  const speed0 = velocity.length();

  const projection = network.project(startPosition);
  const s0 = projection.s;
  const distToMain = projection.distance;
  const lateral0 = projection.lateralOffset;
  const tangent0 = network.tangentAt(s0, new Vector3());
  const vAlong = velocity.dot(tangent0);

  let direction: 1 | -1 = network.shortestDelta(s0, targetNode.s) >= 0 ? 1 : -1;
  let targetS = s0 + network.shortestDelta(s0, targetNode.s);
  const initialArc = Math.abs(targetS - s0);

  const builders: PieceBuilder[] = [];
  let turnaround = false;
  let lane: LaneId = laneForDirection(direction);

  const brakeDistance = stoppingDistance(Math.abs(vAlong), limits) * 1.05 + 0.3;
  // 车道曲线上的对应点与真实起点残差（多为竖直差）：残差大必须并线，
  // 否则路线在 d=0→ε 会跳到车道曲线上（位置不连续）。
  const startOnCurve = network.offsetAt(s0, lateral0, new Vector3());
  const curveResidual = startPosition.distanceTo(startOnCurve);
  const nearLane = distToMain < 0.9 && curveResidual < 0.06;
  const needsOvershoot = nearLane
    && speed0 > 0.8
    && Math.abs(vAlong) > 0.8
    && (vAlong * direction < 0 || brakeDistance > initialArc + 2);

  if (needsOvershoot) {
    turnaround = true;
    const travelDirection = (vAlong >= 0 ? 1 : -1) as 1 | -1;
    const sTurn = s0 + travelDirection * brakeDistance;
    builders.push(lanePiece(network, s0, sTurn, lateral0, lateral0, 0, true));
    direction = network.shortestDelta(sTurn, targetNode.s) >= 0 ? 1 : -1;
    lane = laneForDirection(direction);
    targetS = sTurn + network.shortestDelta(sTurn, targetNode.s);
    const targetOffset = laneOffsetOf(lane);
    builders.push(lanePiece(
      network, sTurn, targetS, lateral0, targetOffset,
      clamp(Math.abs(targetS - sTurn) * 0.45, 8, 16), false,
    ));
  } else if (!nearLane) {
    // 并线：轨道外出发（全景/产品停靠位）汇入目标车道。
    const targetOffset = laneOffsetOf(lane);
    const mergeArc = clamp(distToMain * 1.4, 7, 20);
    const sJoin = s0 + direction * Math.min(mergeArc, initialArc);
    const joinPoint = network.offsetAt(sJoin, targetOffset, new Vector3());
    const joinTangent = network.tangentAt(sJoin, new Vector3()).multiplyScalar(direction);
    const chord = Math.max(0.5, startPosition.distanceTo(joinPoint));
    const departDirection = speed0 > 0.8
      ? velocity.clone().divideScalar(speed0)
      : input.startForward.clone().normalize();
    const kappa = network.curvatureAt(sJoin);
    const side = network.sideRightAt(sJoin, new Vector3());
    // 向心方向：弯内侧。sideRight 指向行进右手侧；闭环逆时针时内侧在左。
    const toCenter = network.mainAt(sJoin, new Vector3());
    const centroidApprox = new Vector3();
    network.nodes.forEach((node) => centroidApprox.add(node.star));
    centroidApprox.divideScalar(network.nodes.length);
    const inward = centroidApprox.sub(toCenter).normalize();
    const normal = inward.lengthSq() > 1e-12 ? inward : side;
    const mScale = chord * 0.85;
    builders.push(mergePiece(
      startPosition,
      joinPoint,
      departDirection.multiplyScalar(mScale),
      joinTangent.clone().multiplyScalar(mScale),
      input.startAccel.clone().multiplyScalar((mScale * mScale) / Math.max(1, speed0 * speed0)),
      normal.multiplyScalar(kappa * mScale * mScale),
    ));
    if (Math.abs(targetS - sJoin) > 1e-6) {
      builders.push(lanePiece(network, sJoin, targetS, targetOffset, targetOffset, 0, false));
    }
  } else {
    // 车道行进：横向偏移由当前值过渡到目标车道（换道/主线出发）。
    const targetOffset = laneOffsetOf(lane);
    const offsetDelta = Math.abs(targetOffset - lateral0);
    const transition = offsetDelta < 0.02
      ? 0
      : clamp(9 + offsetDelta * 6, 9, 17);
    builders.push(lanePiece(network, s0, targetS, lateral0, targetOffset, transition, false));
  }

  const targetPosition = targetNode[lane].position.clone();

  if (builders.length === 0 || builders.every((piece) => piece.length < 1e-6)) {
    builders.length = 0;
    builders.push({
      kind: 'lane',
      length: 0,
      stopAtEnd: false,
      evalAt: (_d, out) => out.copy(targetPosition),
      tangentAt: (_d, out) => out.copy(tangent0).multiplyScalar(direction),
      curvatureAt: () => network.curvatureAt(targetNode.s),
      offsetAt: () => laneOffsetOf(lane),
      frameAt: () => ({
        position: targetPosition.clone(),
        tangent: tangent0.clone().multiplyScalar(direction),
        curvatureVector: new Vector3(),
        curvature: network.curvatureAt(targetNode.s),
      }),
    });
  }

  let length = 0;
  const pieces: RoutePiece[] = builders.map((builder) => {
    const piece: RoutePiece = { ...builder, startDistance: length };
    length += builder.length;
    return piece;
  });

  const pieceAt = (distance: number): { piece: RoutePiece; local: number } => {
    const d = clamp(distance, 0, length);
    for (const piece of pieces) {
      if (d <= piece.startDistance + piece.length || piece === pieces[pieces.length - 1]) {
        return { piece, local: clamp(d - piece.startDistance, 0, piece.length) };
      }
    }
    const last = pieces[pieces.length - 1]!;
    return { piece: last, local: last.length };
  };

  const positionAt = (distance: number, out: Vector3): Vector3 => {
    if (distance <= 0) return out.copy(startPosition);
    if (distance >= length) return out.copy(targetPosition);
    const { piece, local } = pieceAt(distance);
    return piece.evalAt(local, out);
  };
  const tangentAt = (distance: number, out: Vector3): Vector3 => {
    const { piece, local } = pieceAt(distance);
    return piece.tangentAt(local, out);
  };
  const curvatureAt = (distance: number): number => {
    const { piece, local } = pieceAt(distance);
    return piece.curvatureAt(local);
  };
  const offsetAt = (distance: number): number => {
    const { piece, local } = pieceAt(distance);
    const offset = piece.offsetAt(local);
    if (Number.isFinite(offset)) return offset;
    return network.project(positionAt(distance, new Vector3())).lateralOffset;
  };

  // 中间停靠节点：主行进弧上顺序经过的节点（过冲段不计）。
  const mainStartS = turnaround
    ? s0 + Math.sign(vAlong) * brakeDistance
    : s0;
  const intermediateIds = network.nodes
    .filter((node) => node.id !== targetNode.id)
    .map((node) => ({
      id: node.id,
      rep: mainStartS + network.shortestDelta(mainStartS, node.s),
    }))
    .filter(({ rep }) => (direction > 0
      ? rep > mainStartS + 0.05 && rep < targetS - 0.05
      : rep < mainStartS - 0.05 && rep > targetS + 0.05))
    .sort((a, b) => (direction > 0 ? a.rep - b.rep : b.rep - a.rep))
    .map((node) => node.id);

  // 量测：车道偏差（后半程横向偏移与目标车道之差）与距主线最大距离。
  // 车道段偏移解析已知，不必逐点投影；并线段抽样投影。
  let laneDeviation = 0;
  let maxMainOffset = 0;
  const probe = new Vector3();
  const SAMPLES = 200;
  for (let i = 0; i <= SAMPLES; i += 1) {
    const d = (i / SAMPLES) * length;
    const { piece, local } = pieceAt(d);
    if (piece.kind === 'lane') {
      const offset = piece.offsetAt(local);
      maxMainOffset = Math.max(maxMainOffset, Math.abs(offset));
      if (d > length * 0.55) {
        laneDeviation = Math.max(laneDeviation, Math.abs(offset - laneOffsetOf(lane)));
      }
    } else if (i % 10 === 0) {
      positionAt(d, probe);
      maxMainOffset = Math.max(maxMainOffset, network.project(probe).distance);
    }
  }

  return {
    pieces,
    length,
    direction,
    lane,
    turnaround,
    targetNode,
    targetPosition,
    intermediateIds,
    gateDistances: [],
    laneDeviation,
    maxMainOffset,
    startDistanceToMain: distToMain,
    startTangent: tangentAt(0, new Vector3()),
    endTangent: tangentAt(length, new Vector3()),
    positionAt,
    tangentAt,
    curvatureAt,
    offsetAt,
    isMergeAt: (distance) => pieceAt(distance).piece.kind === 'merge',
    frameAt: (distance) => {
      const { piece, local } = pieceAt(distance);
      return piece.frameAt(local);
    },
    stopDistances: pieces
      .filter((piece) => piece.stopAtEnd)
      .map((piece) => piece.startDistance + piece.length),
    samplePoints: (count) => Array.from(
      { length: count + 1 },
      (_, i) => positionAt((i / count) * length, new Vector3()),
    ),
  };
}
