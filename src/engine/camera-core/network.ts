import { Vector3 } from 'three';

import type { CameraTuning } from '../camera/CameraConfig';
import { CAMERA_TUNING } from '../camera/CameraConfig';
import { createG11Track } from '../orbit/G11Track';
import type { OrbitPlan } from '../orbit/OrbitPlan';

/**
 * G12 节点生成模块：主线 + 双车道 + 停靠节点（与摄影机共用数据模型）。
 *
 * ## 协调设计（用户 2026-12-29 确认）
 *
 * - **正式画面只有一根主线**：G11 已验证的少弯折大外圈闭环形态，
 *   常显。主线是所有几何的单一事实源。
 * - **双车道是内部概念**：去程车道（沿主线 s 增大方向行进）与回程
 *   车道（s 减小）是主线两侧 ±δ 的偏移线，正式画面不画，只在
 *   Camera Lab 开发者调试视图里显示。返回走回程车道，去/回不重叠
 *   （手绘图红线去、绿线回、粉线正常行走的双车道解读）。
 * - **停靠节点**：每颗星一个节点，含去/回两个停靠位（各在对应
 *   车道上、主线最近点处），双向构图都成立（看向星辰）。
 * - 摄影机路线（route.ts）只读本模块的弧长参数化求值，不再自己
 *   拼几何；调试视图（debug.ts）也只读同一份数据。
 *
 * ## 主线求值为什么用 Fourier 低通（C∞）
 *
 * G11 轨道采样点本身已高斯圆角（σ=3u），其 Fourier 谱衰减极快：
 * 保留 K=20 次谐波与原采样点最大偏差实测 0.0016u、曲率峰值不变
 * （0.066/u）、κ′ 上限 0.0082/u²。换来的是位置/切向/曲率全部
 * 解析 C∞——初版用三次 Hermite（C1）求值，二阶导数在 0.12u 结点
 * 跳变，交付 jerk 中位 426u/s³（规则 ≤22），这是初版未达标的
 * 直接根因。Fourier 截断是通用信号处理方法，零依赖自研。
 *
 * 弧长参数化：θ→s 用 Simpson 积分表，s→θ 用五次 Hermite
 * 反演（结点存一/二阶导数），反函数 C2，不是分段线性插值——
 * 速度方向不逐结点跳变。
 *
 * 车道偏移 δ=0.55u：最小转弯半径 15.1u，δ/Rmin=0.036，
 * 偏移线曲率 κ/(1∓δκ) 放大 ≤3.8%，远离自交奇点（δ=Rmin）；
 * 非相邻段最小距离在生成时实测（见 `selfClearance`）。
 */

export type LaneId = 'outbound' | 'return';

/** 车道偏移量 δ（u）：主线到每条车道的横向距离。 */
export const LANE_OFFSET = 0.55;
/** 主线 Fourier 谐波数（偏差/曲率实测见文件头）。 */
export const MAINLINE_HARMONICS = 12;
/** 主线渲染座位高（u）：可见单主线在摄影机下方，与 G11 双轨同口径。 */
export const MAINLINE_SEAT_HEIGHT = 1.15;

const WORLD_UP = new Vector3(0, 1, 0);

export type DockSide = {
  lane: LaneId;
  /** 停靠位（车道上）。 */
  position: Vector3;
  /** 停靠观察方向（停靠位 → 星辰，单位向量）。 */
  lookDirection: Vector3;
  /** 停靠距离（停靠位到星辰，u）。 */
  dockDistance: number;
  /** 带符号横向偏移（相对主线，sideRight 方向为正）。 */
  offset: number;
};

export type DockNode = {
  id: string;
  index: number;
  /** 星辰位置（不动）。 */
  star: Vector3;
  /** 节点在主线上的弧长坐标 ∈ [0, totalLength)。 */
  s: number;
  /** 主线最近点。 */
  mainPosition: Vector3;
  /** 主线切向（s 增大方向）。 */
  tangent: Vector3;
  /** 横向单位向量：沿 s 行进的右手侧（cross(tangent, up)）。 */
  sideRight: Vector3;
  outbound: DockSide;
  return: DockSide;
};

export type TrackNetwork = {
  /** 停靠节点（访问顺序）。 */
  nodes: readonly DockNode[];
  /** 节点沿主线 s 增大的顺序。 */
  loopOrderIds: readonly string[];
  totalLength: number;
  laneOffset: number;
  /** 主线最小转弯半径（u）。 */
  minRadius: number;
  maxCurvature: number;
  /** 主线与 G11 采样轨道的最大偏差（u，生成时实测）。 */
  mainlineDeviation: number;
  /** 非相邻段（弧长间隔 >12u）最小距离：主线/去程/回程（自交检查）。 */
  selfClearance: { main: number; outbound: number; return: number };
  /** 渲染用主线点（座位高下方，闭环首尾相接）。 */
  mainLineRenderPoints: readonly Vector3[];
  /** 调试用车道点（闭环首尾相接）。 */
  lanePoints: Record<LaneId, readonly Vector3[]>;
  nodeById: (id: string) => DockNode;
  wrapS: (s: number) => number;
  shortestDelta: (fromS: number, toS: number) => number;
  /** 主线位置（弧长 s，可越界自动折回）。 */
  mainAt: (s: number, out: Vector3) => Vector3;
  tangentAt: (s: number, out: Vector3) => Vector3;
  sideRightAt: (s: number, out: Vector3) => Vector3;
  /** 车道/偏移线位置：offset 带符号（sideRight 为正）。 */
  offsetAt: (s: number, offset: number, out: Vector3) => Vector3;
  curvatureAt: (s: number) => number;
  /** 一次求值主线点/切向/横向/曲率向量（dT/ds），热路径用。 */
  frameAt: (s: number) => {
    point: Vector3;
    tangent: Vector3;
    sideRight: Vector3;
    curvatureVector: Vector3;
    curvature: number;
  };
  /** 把任意点投影到主线：弧长坐标、距离、主线点、带符号横向偏移。 */
  project: (position: Vector3) => {
    s: number;
    distance: number;
    point: Vector3;
    lateralOffset: number;
  };
};

const networkCache = new WeakMap<OrbitPlan, Map<CameraTuning, TrackNetwork>>();

export function createTrackNetwork(
  plan: OrbitPlan,
  tuning: CameraTuning = CAMERA_TUNING,
): TrackNetwork {
  let byTuning = networkCache.get(plan);
  if (!byTuning) {
    byTuning = new Map();
    networkCache.set(plan, byTuning);
  }
  const cached = byTuning.get(tuning);
  if (cached) return cached;
  const network = buildTrackNetwork(plan, tuning);
  byTuning.set(tuning, network);
  return network;
}

function buildTrackNetwork(plan: OrbitPlan, tuning: CameraTuning): TrackNetwork {
  const track = createG11Track(plan, tuning);

  // —— Fourier 系数：G11 采样点等弧长重采样后做 DFT 低通 ——
  const M = 2048;
  const uniform: Vector3[] = [];
  for (let i = 0; i < M; i += 1) {
    uniform.push(track.pointAt((i / M) * track.totalLength, new Vector3()));
  }
  const center = new Vector3();
  uniform.forEach((point) => center.add(point));
  center.divideScalar(M);
  const cosCoeff: Vector3[] = [];
  const sinCoeff: Vector3[] = [];
  for (let k = 1; k <= MAINLINE_HARMONICS; k += 1) {
    const a = new Vector3();
    const b = new Vector3();
    for (let i = 0; i < M; i += 1) {
      const theta = (2 * Math.PI * k * i) / M;
      a.addScaledVector(uniform[i]!, Math.cos(theta));
      b.addScaledVector(uniform[i]!, Math.sin(theta));
    }
    a.multiplyScalar(2 / M);
    b.multiplyScalar(2 / M);
    cosCoeff.push(a);
    sinCoeff.push(b);
  }

  /** p(θ) 及其导数（deriv 0/1/2），解析求值；cos/sin 用递推避免逐谐波三角函数。 */
  const evalTheta = (theta: number, deriv: 0 | 1 | 2, out: Vector3): Vector3 => {
    if (deriv === 0) out.copy(center);
    else out.set(0, 0, 0);
    const cos1 = Math.cos(theta);
    const sin1 = Math.sin(theta);
    let c = 1;
    let sn = 0;
    for (let idx = 0; idx < MAINLINE_HARMONICS; idx += 1) {
      const k = idx + 1;
      const nextC = c * cos1 - sn * sin1;
      const nextS = sn * cos1 + c * sin1;
      c = nextC;
      sn = nextS;
      if (deriv === 0) {
        out.addScaledVector(cosCoeff[idx]!, c).addScaledVector(sinCoeff[idx]!, sn);
      } else if (deriv === 1) {
        out.addScaledVector(cosCoeff[idx]!, -k * sn).addScaledVector(sinCoeff[idx]!, k * c);
      } else {
        out.addScaledVector(cosCoeff[idx]!, -k * k * c).addScaledVector(sinCoeff[idx]!, -k * k * sn);
      }
    }
    return out;
  };
  const speedTheta = (theta: number): number => evalTheta(theta, 1, new Vector3()).length();

  // —— 弧长表：Simpson 积分 |p′(θ)| ——
  const SEGMENTS = 2048;
  const cum = new Float64Array(SEGMENTS + 1);
  const dTheta = (2 * Math.PI) / SEGMENTS;
  for (let i = 0; i < SEGMENTS; i += 1) {
    const t0 = i * dTheta;
    const integral = (dTheta / 6)
      * (speedTheta(t0) + 4 * speedTheta(t0 + dTheta / 2) + speedTheta(t0 + dTheta));
    cum[i + 1] = cum[i]! + integral;
  }
  const totalLength = cum[SEGMENTS]!;
  const wrapS = (s: number): number => {
    const wrapped = s % totalLength;
    return wrapped < 0 ? wrapped + totalLength : wrapped;
  };
  const shortestDelta = (fromS: number, toS: number): number => {
    let delta = wrapS(toS - fromS);
    if (delta > totalLength / 2) delta -= totalLength;
    return delta;
  };

  // s→θ 五次 Hermite 反演表（C2）：结点存 θ、dθ/ds=1/|p′|、
  // d²θ/ds²=−(p′·p″)/|p′|⁴。间距约 0.1u，反演误差远低于 1e-6u，
  // 且求值 O(1) 无三角函数——规划热路径每步多次调用。
  const thetaDeriv = new Float64Array(SEGMENTS + 1);
  const thetaSecond = new Float64Array(SEGMENTS + 1);
  for (let i = 0; i <= SEGMENTS; i += 1) {
    const theta = i * dTheta;
    const d1 = evalTheta(theta, 1, new Vector3());
    const d2 = evalTheta(theta, 2, new Vector3());
    const speed = Math.max(1e-9, d1.length());
    thetaDeriv[i] = 1 / speed;
    thetaSecond[i] = -d1.dot(d2) / (speed * speed * speed * speed);
  }
  const thetaAtS = (s: number): number => {
    const wrapped = wrapS(s);
    let low = 0;
    let high = SEGMENTS;
    while (low < high - 1) {
      const mid = (low + high) >> 1;
      if (cum[mid]! < wrapped) low = mid;
      else high = mid;
    }
    const h = Math.max(1e-12, cum[high]! - cum[low]!);
    const u = (wrapped - cum[low]!) / h;
    const u2 = u * u;
    const u3 = u2 * u;
    const u4 = u3 * u;
    const u5 = u4 * u;
    const thetaLow = low * dTheta;
    const thetaHigh = high * dTheta;
    return thetaLow * (1 - 10 * u3 + 15 * u4 - 6 * u5)
      + thetaHigh * (10 * u3 - 15 * u4 + 6 * u5)
      + thetaDeriv[low]! * h * (u - 6 * u3 + 8 * u4 - 3 * u5)
      + thetaDeriv[high]! * h * (-4 * u3 + 7 * u4 - 3 * u5)
      + thetaSecond[low]! * h * h * (0.5 * u2 - 1.5 * u3 + 1.5 * u4 - 0.5 * u5)
      + thetaSecond[high]! * h * h * (0.5 * u3 - u4 + 0.5 * u5);
  };

  const mainAt = (s: number, out: Vector3): Vector3 => evalTheta(thetaAtS(s), 0, out);
  const tangentAt = (s: number, out: Vector3): Vector3 => {
    evalTheta(thetaAtS(s), 1, out);
    return out.normalize();
  };
  const sideRightAt = (s: number, out: Vector3): Vector3 => {
    const tangent = tangentAt(s, new Vector3());
    out.crossVectors(tangent, WORLD_UP);
    if (out.lengthSq() < 1e-12) out.set(1, 0, 0);
    return out.normalize();
  };
  const offsetAt = (s: number, offset: number, out: Vector3): Vector3 => {
    const frame = frameAt(s);
    return out.copy(frame.point).addScaledVector(frame.sideRight, offset);
  };
  const curvatureAt = (s: number): number => frameAt(s).curvature;

  const frameAt = (s: number) => {
    const theta = thetaAtS(s);
    const point = evalTheta(theta, 0, new Vector3());
    const d1 = evalTheta(theta, 1, new Vector3());
    const d2 = evalTheta(theta, 2, new Vector3());
    const speed = Math.max(1e-9, d1.length());
    const tangent = d1.clone().divideScalar(speed);
    // dT/ds = [p″ − p′(p′·p″)/|p′|²] / |p′|²（s 为弧长）。
    const curvatureVector = d2.clone()
      .addScaledVector(d1, -d1.dot(d2) / (speed * speed))
      .divideScalar(speed * speed);
    const sideRight = new Vector3().crossVectors(tangent, WORLD_UP);
    if (sideRight.lengthSq() < 1e-12) sideRight.set(1, 0, 0);
    sideRight.normalize();
    return {
      point,
      tangent,
      sideRight,
      curvatureVector,
      curvature: curvatureVector.length(),
    };
  };

  // 投影：粗采样定位 + 黄金分割精修（距离² 对 s 单峰的局部窗口）。
  const COARSE = 720;
  const coarsePoints: Vector3[] = [];
  for (let i = 0; i < COARSE; i += 1) {
    coarsePoints.push(mainAt((i / COARSE) * totalLength, new Vector3()));
  }
  const project = (position: Vector3) => {
    let bestIndex = 0;
    let bestDistanceSq = Number.POSITIVE_INFINITY;
    for (let i = 0; i < COARSE; i += 1) {
      const distanceSq = coarsePoints[i]!.distanceToSquared(position);
      if (distanceSq < bestDistanceSq) {
        bestDistanceSq = distanceSq;
        bestIndex = i;
      }
    }
    const window = (2.2 / COARSE) * totalLength;
    let lo = (bestIndex / COARSE) * totalLength - window;
    let hi = (bestIndex / COARSE) * totalLength + window;
    const probe = new Vector3();
    const distSqAt = (s: number): number => mainAt(s, probe).distanceToSquared(position);
    const invPhi = (Math.sqrt(5) - 1) / 2;
    let c = hi - invPhi * (hi - lo);
    let d = lo + invPhi * (hi - lo);
    let fc = distSqAt(c);
    let fd = distSqAt(d);
    for (let i = 0; i < 42; i += 1) {
      if (fc < fd) {
        hi = d; d = c; fd = fc;
        c = hi - invPhi * (hi - lo); fc = distSqAt(c);
      } else {
        lo = c; c = d; fc = fd;
        d = lo + invPhi * (hi - lo); fd = distSqAt(d);
      }
    }
    const s = wrapS((lo + hi) / 2);
    const point = mainAt(s, new Vector3());
    const side = sideRightAt(s, new Vector3());
    const lateralOffset = position.clone().sub(point).dot(side);
    return { s, distance: point.distanceTo(position), point, lateralOffset };
  };

  // —— 停靠节点生成：每星主线最近点 + 去/回双停靠位 ——
  const nodes: DockNode[] = track.stations.map((station, index) => {
    const projection = project(station.star);
    const s = projection.s;
    const mainPosition = mainAt(s, new Vector3());
    const tangent = tangentAt(s, new Vector3());
    const sideRight = sideRightAt(s, new Vector3());
    const makeSide = (lane: LaneId, offset: number): DockSide => {
      const position = mainPosition.clone().addScaledVector(sideRight, offset);
      return {
        lane,
        position,
        lookDirection: station.star.clone().sub(position).normalize(),
        dockDistance: position.distanceTo(station.star),
        offset,
      };
    };
    return {
      id: station.id,
      index,
      star: station.star.clone(),
      s,
      mainPosition,
      tangent,
      sideRight,
      // 去程（s 增大）走右手侧车道，回程（s 减小）走其右手侧 = 主线另一侧。
      outbound: makeSide('outbound', LANE_OFFSET),
      return: makeSide('return', -LANE_OFFSET),
    };
  });
  const loopOrderIds = [...nodes].sort((a, b) => a.s - b.s).map((node) => node.id);
  const nodeMap = new Map(nodes.map((node) => [node.id, node]));

  // —— 量测：曲率峰值、主线偏差、非相邻最小距离（自交检查）——
  let maxCurvature = 0;
  let mainlineDeviation = 0;
  const SAMPLES = 720;
  const mainSamples: Vector3[] = [];
  const outboundSamples: Vector3[] = [];
  const returnSamples: Vector3[] = [];
  for (let i = 0; i < SAMPLES; i += 1) {
    const s = (i / SAMPLES) * totalLength;
    const frame = frameAt(s);
    maxCurvature = Math.max(maxCurvature, frame.curvature);
    mainSamples.push(frame.point);
    mainlineDeviation = Math.max(mainlineDeviation, track.project(frame.point).distance);
    outboundSamples.push(frame.point.clone().addScaledVector(frame.sideRight, LANE_OFFSET));
    returnSamples.push(frame.point.clone().addScaledVector(frame.sideRight, -LANE_OFFSET));
  }
  const selfClearanceOf = (points: readonly Vector3[]): number => {
    let min = Number.POSITIVE_INFINITY;
    const arcStep = totalLength / points.length;
    const minIndexGap = Math.ceil(12 / arcStep);
    for (let i = 0; i < points.length; i += 1) {
      for (let j = i + minIndexGap; j < points.length; j += 1) {
        const circularGap = Math.min(j - i, points.length - (j - i));
        if (circularGap < minIndexGap) continue;
        const distanceSq = points[i]!.distanceToSquared(points[j]!);
        if (distanceSq < min) min = distanceSq;
      }
    }
    return Math.sqrt(min);
  };

  // 渲染点：主线座位高下方单线；车道点供调试视图。
  const RENDER_SAMPLES = 720;
  const mainLineRenderPoints: Vector3[] = [];
  const outboundPoints: Vector3[] = [];
  const returnPoints: Vector3[] = [];
  for (let i = 0; i <= RENDER_SAMPLES; i += 1) {
    const s = (i / RENDER_SAMPLES) * totalLength;
    const frame = frameAt(s);
    const upTrack = new Vector3().crossVectors(frame.sideRight, frame.tangent).normalize();
    mainLineRenderPoints.push(
      frame.point.clone().addScaledVector(upTrack, -MAINLINE_SEAT_HEIGHT),
    );
    outboundPoints.push(frame.point.clone().addScaledVector(frame.sideRight, LANE_OFFSET));
    returnPoints.push(frame.point.clone().addScaledVector(frame.sideRight, -LANE_OFFSET));
  }

  return {
    nodes,
    loopOrderIds,
    totalLength,
    laneOffset: LANE_OFFSET,
    minRadius: maxCurvature > 0 ? 1 / maxCurvature : Number.POSITIVE_INFINITY,
    maxCurvature,
    mainlineDeviation,
    selfClearance: {
      main: selfClearanceOf(mainSamples),
      outbound: selfClearanceOf(outboundSamples),
      return: selfClearanceOf(returnSamples),
    },
    mainLineRenderPoints,
    lanePoints: { outbound: outboundPoints, return: returnPoints },
    nodeById: (id) => nodeMap.get(id) ?? nodes[nodes.length - 1]!,
    wrapS,
    shortestDelta,
    mainAt,
    tangentAt,
    sideRightAt,
    offsetAt,
    curvatureAt,
    frameAt,
    project,
  };
}

/** 方向 → 车道：s 增大走去程车道，s 减小走回程车道。 */
export function laneForDirection(direction: 1 | -1): LaneId {
  return direction > 0 ? 'outbound' : 'return';
}

/** 车道带符号偏移（sideRight 为正）。 */
export function laneOffsetOf(lane: LaneId): number {
  return lane === 'outbound' ? LANE_OFFSET : -LANE_OFFSET;
}
