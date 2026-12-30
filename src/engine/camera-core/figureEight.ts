import { Vector3 } from 'three';

import { stoppingDistance, type CameraCoreLimits } from './limits';
import type { DockNode, DockSide, LaneId, TrackNetwork } from './network';
import { mergePiece, type CameraRoute, type PieceBuilder, type RoutePiece } from './route';
import type { OrbitPlan } from '../orbit/OrbitPlan';

/**
 * G16 八字回程（用户 2026-12-30 确认：「不要外部的圈……就按八字
 * 回程做」）。与 G12–G15 外圈方案的根本区别：
 *
 * - **唯一主线 = 连接 01–07 的节点路线本身**（脊线），常显；
 *   没有包住七星的外圈大环。正式画面一根线，调试视图多线。
 * - **相机沿路线本身逐星飞行**：去程走脊线一侧车道 01→07，
 *   终点不掉头，经交叉帽（crossing cap）交叉到对面车道，
 *   回程沿另一侧反方向 07→01，起点再交叉接回——全程单向
 *   八字环循环。跨节点沿环连续经过中间星，不抄近道、不直冲。
 * - 停靠点去/回程分开（各在对应车道、星前 lead 处），构图看星。
 *
 * ## 几何构造与参考依据
 *
 * 1. **脊线：夹持三次样条（clamped cubic spline，C2）**穿过七星，
 *    弦长参数化、端点切向取端弦方向。方案研究
 *    （`G16-方案研究.md` §3.2）对比了 centripetal Catmull-Rom
 *    （Yuksel, Schaefer & Keyser 2011，段内无尖点但仅 C1、
 *    曲率在节点可跳变）与夹持三次样条（C2、曲率连续）：
 *    默认种子量测样条 Rmin≈20.2u、长 73.2u、弦偏差 ≤0.57u，
 *    优于 Catmull（Rmin≈16.7u），且曲率连续对沿线飞行与
 *    曲率限速更友好，故定版样条。图案生成沿用 G15 无尖角
 *    硬约束（内角 ≥128° 等），脊线因此无尖角。
 * 2. **相机环：周期三次样条（periodic cubic spline，C2）**穿过
 *    密集控制点：去程车道点（脊线右侧 δ + 座高 h，沿脊线
 *    每 ~2.4u 一点，两端各延长 lead 供终点星停靠构图）、
 *    终点交叉帽点（半圆弧采样）、回程车道点（左侧 δ）、
 *    起点交叉帽点。整环 C2 ⇒ 曲率处处连续，交叉处无尖角、
 *    不打结（自交检查见 metrics.selfClearance）。
 * 3. **交叉帽半径的几何上限**：横向位移 2δ 的凸 U 弯
 *    Rmin ≤ δ（半圆取等号）；曲率连续过渡（clothoid 思想，
 *    κ 渐入渐出，Scheuer & Fraichard 1996 连续曲率判据）
 *    必然使 Rmin < δ。本实现由周期样条自然平滑，实测
 *    Rmin≈0.83δ。曾量测大半径回转环（R=5 泪滴/棒棒糖环）：
 *    帽长 ~36u、宽 ~13u、耗时 ~10s，属外部大环观感，
 *    与用户要求相悖，否决。δ=2.9 是贴线（距脊线 ~3.1u）
 *    与帽半径（Rmin≈2.4u）之间的量化折中，帽内靠曲率
 *    限速 v≤√(a_lat/κ) 与切向转角率上限自动减速。
 * 4. **车道偏移合法性**：offset 曲线曲率 κ_d=κ/(1−δκ)
 *    （Farouki & Neff 1990），脊线 κmax≈0.05/u、δκ≈0.15，
 *    远离尖点奇点；非相邻段净空生成时实测。
 * 5. **弧长参数化**：Simpson 积分表 + 五次 Hermite 反演（C2），
 *    与 network.ts 同法；位姿是 elapsed 的确定函数（R10）。
 *
 * 行进语义：八字环是轨道本身。去程沿去程车道 01→07、终点
 * 交叉帽换到回程车道 07→01、起点交叉帽接回，完整旅程单向
 * 循环。任意点击按沿线最短路径规划：目标在前方走去程车道、
 * 在后方走回程车道；需要换道时在前方（或后方）最近的星处
 * 经交叉段（与端点交叉帽同构造，绕星前/星后交叉到对面
 * 车道）换道后沿线返回——不原地掉头、不抄近道、不绕大半圈。
 * 严格单向（反向相邻绕环 105–154u、13–19s）量测后否决：
 * 与用户「返回沿同一条线走回、不要绕半圆」相悖。
 */

/** 车道横向偏移 δ（u）：脊线到每条车道的距离。 */
export const G16_LANE_OFFSET = 2.9;
/** 座高 h（u）：相机在脊线上方的高度，脚下主线可见。 */
export const G16_SEAT_HEIGHT = 1.05;
/** 停靠提前量 lead（u）：停靠位在星前沿车道 lead 处。 */
export const G16_DOCK_LEAD = 5.2;

const WORLD_UP = new Vector3(0, 1, 0);

function clamp(value: number, low: number, high: number): number {
  return Math.min(high, Math.max(low, value));
}

// ——— 三次样条（夹持 / 周期），弦长参数化，解析一/二阶导数 ———

type CubicSpline = {
  knots: readonly number[];
  totalParam: number;
  eval: (u: number) => { point: Vector3; deriv: Vector3; second: Vector3 };
};

function solveTridiagonal(
  a: readonly number[],
  b: readonly number[],
  c: readonly number[],
  d: readonly Vector3[],
): Vector3[] {
  const n = b.length;
  const cp = new Array<number>(n).fill(0);
  const dp: Vector3[] = [];
  cp[0] = c[0]! / b[0]!;
  dp.push(d[0]!.clone().divideScalar(b[0]!));
  for (let i = 1; i < n; i += 1) {
    const m = b[i]! - a[i]! * cp[i - 1]!;
    cp[i] = i < n - 1 ? c[i]! / m : 0;
    dp.push(d[i]!.clone().addScaledVector(dp[i - 1]!, -a[i]!).divideScalar(m));
  }
  const x: Vector3[] = new Array(n);
  x[n - 1] = dp[n - 1]!.clone();
  for (let i = n - 2; i >= 0; i -= 1) {
    x[i] = dp[i]!.clone().addScaledVector(x[i + 1]!, -cp[i]!);
  }
  return x;
}

function splineEval(
  points: readonly Vector3[],
  knots: readonly number[],
  secondDerivs: readonly Vector3[],
  periodic: boolean,
  u: number,
): { point: Vector3; deriv: Vector3; second: Vector3 } {
  const n = points.length;
  const segments = periodic ? n : n - 1;
  const total = knots[segments]!;
  let uu = periodic ? ((u % total) + total) % total : clamp(u, 0, total);
  if (uu >= total) uu = total - 1e-12;
  let i = 0;
  while (i < segments - 1 && knots[i + 1]! < uu) i += 1;
  const h = knots[i + 1]! - knots[i]!;
  const A = (knots[i + 1]! - uu) / h;
  const B = (uu - knots[i]!) / h;
  const p0 = points[i]!;
  const p1 = points[(i + 1) % n]!;
  const m0 = secondDerivs[i]!;
  const m1 = secondDerivs[(i + 1) % n]!;
  const point = p0.clone().multiplyScalar(A).addScaledVector(p1, B)
    .addScaledVector(m0, ((A ** 3 - A) * h * h) / 6)
    .addScaledVector(m1, ((B ** 3 - B) * h * h) / 6);
  const deriv = p1.clone().sub(p0).divideScalar(h)
    .addScaledVector(m0, (-(3 * A * A - 1) * h) / 6)
    .addScaledVector(m1, ((3 * B * B - 1) * h) / 6);
  const second = m0.clone().multiplyScalar(A).addScaledVector(m1, B);
  return { point, deriv, second };
}

function chordKnots(points: readonly Vector3[], periodic: boolean): number[] {
  const knots = [0];
  const segments = periodic ? points.length : points.length - 1;
  for (let i = 1; i <= segments; i += 1) {
    knots.push(knots[i - 1]! + points[i % points.length]!.distanceTo(points[i - 1]!));
  }
  return knots;
}

/** 夹持三次样条：端点一阶导数指定（脊线用端弦方向）。 */
function clampedSpline(
  points: readonly Vector3[],
  startDeriv: Vector3,
  endDeriv: Vector3,
): CubicSpline {
  const n = points.length;
  const knots = chordKnots(points, false);
  const h = knots.slice(1).map((k, i) => k - knots[i]!);
  const a = new Array<number>(n).fill(0);
  const b = new Array<number>(n).fill(0);
  const c = new Array<number>(n).fill(0);
  const d: Vector3[] = points.map(() => new Vector3());
  b[0] = 2 * h[0]!;
  c[0] = h[0]!;
  d[0] = points[1]!.clone().sub(points[0]!).divideScalar(h[0]!).sub(startDeriv).multiplyScalar(6);
  for (let i = 1; i < n - 1; i += 1) {
    a[i] = h[i - 1]!;
    b[i] = 2 * (h[i - 1]! + h[i]!);
    c[i] = h[i]!;
    d[i] = points[i + 1]!.clone().sub(points[i]!).divideScalar(h[i]!)
      .sub(points[i]!.clone().sub(points[i - 1]!).divideScalar(h[i - 1]!))
      .multiplyScalar(6);
  }
  a[n - 1] = h[n - 2]!;
  b[n - 1] = 2 * h[n - 2]!;
  d[n - 1] = endDeriv.clone()
    .sub(points[n - 1]!.clone().sub(points[n - 2]!).divideScalar(h[n - 2]!))
    .multiplyScalar(6);
  const secondDerivs = solveTridiagonal(a, b, c, d);
  return {
    knots,
    totalParam: knots[n - 1]!,
    eval: (u) => splineEval(points, knots, secondDerivs, false, u),
  };
}

/** 周期三次样条：循环三对角（Sherman–Morrison），整环 C2。 */
function periodicSpline(points: readonly Vector3[]): CubicSpline {
  const n = points.length;
  const knots = chordKnots(points, true);
  const h = knots.slice(1).map((k, i) => k - knots[i]!);
  const a = new Array<number>(n).fill(0);
  const b = new Array<number>(n).fill(0);
  const c = new Array<number>(n).fill(0);
  const d: Vector3[] = [];
  for (let i = 0; i < n; i += 1) {
    const hm = h[(i - 1 + n) % n]!;
    const hp = h[i]!;
    a[i] = hm;
    b[i] = 2 * (hm + hp);
    c[i] = hp;
    d.push(
      points[(i + 1) % n]!.clone().sub(points[i]!).divideScalar(hp)
        .sub(points[i]!.clone().sub(points[(i - 1 + n) % n]!).divideScalar(hm))
        .multiplyScalar(6),
    );
  }
  const alpha = a[0]!;
  const beta = c[n - 1]!;
  const gamma = -b[0]!;
  const bb = [...b];
  bb[0] = b[0]! - gamma;
  bb[n - 1] = b[n - 1]! - (alpha * beta) / gamma;
  const aa = [...a];
  aa[0] = 0;
  const cc = [...c];
  cc[n - 1] = 0;
  const uVec: Vector3[] = points.map((_, i) => new Vector3(
    i === 0 ? gamma : i === n - 1 ? beta : 0, 0, 0,
  ));
  const y = solveTridiagonal(aa, bb, cc, d);
  const z = solveTridiagonal(aa, bb, cc, uVec);
  const vy = y[0]!.clone().addScaledVector(y[n - 1]!, alpha / gamma);
  const vz = z[0]!.x + (alpha / gamma) * z[n - 1]!.x;
  const factor = vy.divideScalar(1 + vz);
  const secondDerivs = y.map((yi, i) => yi.clone().addScaledVector(factor, -z[i]!.x));
  return {
    knots,
    totalParam: knots[n]!,
    eval: (u) => splineEval(points, knots, secondDerivs, true, u),
  };
}

// ——— 弧长参数化包装：Simpson 表 + 五次 Hermite 反演（C2）———

type ArcSpline = {
  length: number;
  frameAt: (s: number) => {
    point: Vector3;
    tangent: Vector3;
    sideRight: Vector3;
    curvatureVector: Vector3;
    curvature: number;
  };
  pointAt: (s: number, out: Vector3) => Vector3;
  /** 参数 u 处的弧长（结点定位用）。 */
  arcAtParam: (u: number) => number;
};

function arcLengthSpline(spline: CubicSpline, periodic: boolean, segments = 1024): ArcSpline {
  const total = spline.totalParam;
  const du = total / segments;
  const cum = new Float64Array(segments + 1);
  const speedAt = (u: number): number => Math.max(1e-9, spline.eval(u).deriv.length());
  for (let i = 0; i < segments; i += 1) {
    const u0 = i * du;
    cum[i + 1] = cum[i]! + (du / 6) * (speedAt(u0) + 4 * speedAt(u0 + du / 2) + speedAt(u0 + du));
  }
  const length = cum[segments]!;
  const wrapS = (s: number): number => {
    if (!periodic) return clamp(s, 0, length);
    const wrapped = s % length;
    return wrapped < 0 ? wrapped + length : wrapped;
  };
  const paramDeriv = new Float64Array(segments + 1);
  const paramSecond = new Float64Array(segments + 1);
  for (let i = 0; i <= segments; i += 1) {
    const { deriv, second } = spline.eval(i * du);
    const speed = Math.max(1e-9, deriv.length());
    paramDeriv[i] = 1 / speed;
    paramSecond[i] = -deriv.dot(second) / (speed ** 4);
  }
  const paramAtS = (s: number): number => {
    const target = wrapS(s);
    let low = 0;
    let high = segments;
    while (low < high - 1) {
      const mid = (low + high) >> 1;
      if (cum[mid]! < target) low = mid;
      else high = mid;
    }
    const h = Math.max(1e-12, cum[high]! - cum[low]!);
    const u = (target - cum[low]!) / h;
    const u2 = u * u;
    const u3 = u2 * u;
    const u4 = u3 * u;
    const u5 = u4 * u;
    return low * du * (1 - 10 * u3 + 15 * u4 - 6 * u5)
      + high * du * (10 * u3 - 15 * u4 + 6 * u5)
      + paramDeriv[low]! * h * (u - 6 * u3 + 8 * u4 - 3 * u5)
      + paramDeriv[high]! * h * (-4 * u3 + 7 * u4 - 3 * u5)
      + paramSecond[low]! * h * h * (0.5 * u2 - 1.5 * u3 + 1.5 * u4 - 0.5 * u5)
      + paramSecond[high]! * h * h * (0.5 * u3 - u4 + 0.5 * u5);
  };
  const frameAt = (s: number) => {
    const { point, deriv, second } = spline.eval(paramAtS(s));
    const speed = Math.max(1e-9, deriv.length());
    const tangent = deriv.clone().divideScalar(speed);
    const curvatureVector = second.clone()
      .addScaledVector(deriv, -deriv.dot(second) / (speed * speed))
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
  return {
    length,
    frameAt,
    pointAt: (s, out) => out.copy(frameAt(s).point),
    arcAtParam: (u) => {
      const target = periodic ? ((u % total) + total) % total : clamp(u, 0, total);
      const index = clamp(Math.floor(target / du), 0, segments - 1);
      const u0 = index * du;
      const partial = ((target - u0) / 6)
        * (speedAt(u0) + 4 * speedAt((u0 + target) / 2) + speedAt(target));
      return cum[index]! + partial;
    },
  };
}

// ——— G16 网络 ———

export type FigureEightMetrics = {
  spineLength: number;
  spineMinRadius: number;
  spineMaxCurvature: number;
  /** 脊线与金轨（Catmull-Rom）采样最大偏差（u）。 */
  spineDeviationFromGold: number;
  loopLength: number;
  loopMinRadius: number;
  loopMaxCurvature: number;
  /** 环总曲率（rad）：单向环拓扑下限 2π，超出部分为弯折代价。 */
  loopTotalCurvature: number;
  /** 曲率连续性：相邻 0.1u 采样 κ 最大跳变（1/u）。 */
  maxCurvatureJump01: number;
  laneOffset: number;
  laneSpacing: number;
  seatHeight: number;
  dockLead: number;
  dockDistanceMin: number;
  dockDistanceMax: number;
  /** 车道段（不含帽/延长）距脊线距离范围（u）。 */
  laneSpineDistanceMin: number;
  laneSpineDistanceMax: number;
  /** 交叉帽顶点切向与脊线端切向夹角（度，≈90 = 正交交叉）。 */
  crossingAngleStartDeg: number;
  crossingAngleEndDeg: number;
  /** 非相邻段（弧间隔 >15u）最小距离：自交检查（>0 = 不打结）。 */
  selfClearance: number;
  controlPointCount: number;
};

export type FigureEightNetwork = TrackNetwork & {
  kind: 'figure-eight';
  /** G18 终点近停靠是否生效（07 去程/01 回程距端点星约 3.4u）。 */
  terminalDock: boolean;
  metrics: FigureEightMetrics;
  spineLength: number;
  spinePoints: readonly Vector3[];
  /** 脊线弧长 s 处点（开放链，s∈[0,spineLength]）。 */
  spineAt: (s: number, out: Vector3) => Vector3;
  /** 相机环弧长 s 处点/切向/曲率（闭环，单向）。 */
  loopFrameAt: (s: number) => ReturnType<ArcSpline['frameAt']>;
  /** 星在脊线上的弧长坐标。 */
  starSpineS: (id: string) => number;
  /** 停靠位在相机环上的弧长坐标（去/回分开）。 */
  dockArc: (id: string, lane: LaneId) => number;
  /** 沿环向前距离（单向，∈[0,loopLength)）。 */
  forwardDelta: (fromS: number, toS: number) => number;
  /** 环弧长 s 处带符号横向偏移近似（去程 +, 回程 −, 帽内余弦过渡）。 */
  signedOffsetAtLoopArc: (s: number) => number;
  /** 投影到脊线：弧长坐标 + 带符号横向偏移（路线规划判前后用）。 */
  projectSpine: (position: Vector3) => { s: number; lateralOffset: number; distance: number };
  /**
   * 中间星交叉换道段：从 fromLane 车道绕星前（去→回）或星后
   * （回→去）交叉到对面车道。与端点交叉帽同构造（半圆弧采样
   * + 车道点，夹持样条 C2）。entryArc/exitArc 为环上接续点。
   */
  crossover: (starId: string, fromLane: LaneId) => {
    piece: PieceBuilder;
    entryArc: number;
    exitArc: number;
    length: number;
  };
};

/**
 * G18 终点停靠（用户 2026-12-30 真机反馈：「点击最后一颗而不是
 * 真正飞到了最后一颗，后面还有一颗」）。复现量测（G17 默认种子）：
 * 07 去程停靠在脊线 s=75.0、星在 s=80.1——相机停在最后一颗星
 * 前 5.1u、距星 6.03u 从未更近，脊线与交叉帽还在星后继续，
 * 终局又在抵达后约 0.52s 就拉走，于是「没真正到最后」。
 * G18 终点近停靠：07 去程停靠脊线 s=spineLength-1.4（距星
 * 约 3.4u，G17 为 6.03u；脊线在星处终止、构图以 07 为终点），
 * 01 回程停靠对称 s=+1.4。曾量测越过星体停靠（s=+2.6 回望）：
 * 抵达视线与切向夹角约 132°，末段大转头、角速度峰值 72–93°/s
 * 并触发时间拉伸到 9–10s，与「以背后为轴心」同类问题，否决。
 * 中间星停靠不变（星前 lead，逐星经过语义保留）。旧候选不传
 * 此选项，停靠几何逐位不变。
 */
export const G18_TERMINAL_LEAD = 1.4;

export type FigureEightOptions = {
  /** G18：终点/起点近停靠（见 G18_TERMINAL_LEAD）。 */
  terminalDock?: boolean;
};

const figureEightCache = new WeakMap<OrbitPlan, Map<string, FigureEightNetwork>>();

export function createFigureEightNetwork(
  plan: OrbitPlan,
  options: FigureEightOptions = {},
): FigureEightNetwork {
  const key = options.terminalDock ? 'terminal' : 'standard';
  let byKey = figureEightCache.get(plan);
  if (!byKey) {
    byKey = new Map();
    figureEightCache.set(plan, byKey);
  }
  const cached = byKey.get(key);
  if (cached) return cached;
  const network = buildFigureEightNetwork(plan, options);
  byKey.set(key, network);
  return network;
}

export function isFigureEightNetwork(
  network: TrackNetwork,
): network is FigureEightNetwork {
  return (network as FigureEightNetwork).kind === 'figure-eight';
}

function buildFigureEightNetwork(
  plan: OrbitPlan,
  options: FigureEightOptions = {},
): FigureEightNetwork {
  const stars = plan.anchors.map((anchor) => new Vector3(...anchor.position));
  const ids = plan.anchors.map((anchor) => anchor.id);
  const delta = G16_LANE_OFFSET;
  const seat = G16_SEAT_HEIGHT;
  const lead = G16_DOCK_LEAD;

  // 脊线：夹持三次样条穿七星，端切向 = 端弦方向。
  const startDir = stars[1]!.clone().sub(stars[0]!).normalize();
  const endDir = stars[stars.length - 1]!.clone()
    .sub(stars[stars.length - 2]!).normalize();
  const spineSpline = clampedSpline(stars, startDir, endDir);
  const spine = arcLengthSpline(spineSpline, false, 512);
  const spineLength = spine.length;
  const starS = stars.map((_, i) => spine.arcAtParam(spineSpline.knots[i]!));

  const spineFrame = (s: number) => spine.frameAt(clamp(s, 0, spineLength));
  /** 车道点：脊线弧长 s（可越界延长）+ 横向 sign·δ + 座高。 */
  const lanePoint = (s: number, sign: 1 | -1): Vector3 => {
    if (s < 0) {
      const f = spineFrame(0);
      const up = new Vector3().crossVectors(f.sideRight, f.tangent).normalize();
      return f.point.clone().addScaledVector(f.tangent, s)
        .addScaledVector(f.sideRight, sign * delta).addScaledVector(up, seat);
    }
    if (s > spineLength) {
      const f = spineFrame(spineLength);
      const up = new Vector3().crossVectors(f.sideRight, f.tangent).normalize();
      return f.point.clone().addScaledVector(f.tangent, s - spineLength)
        .addScaledVector(f.sideRight, sign * delta).addScaledVector(up, seat);
    }
    const f = spineFrame(s);
    const up = new Vector3().crossVectors(f.sideRight, f.tangent).normalize();
    return f.point.clone().addScaledVector(f.sideRight, sign * delta)
      .addScaledVector(up, seat);
  };

  // 相机环控制点：去程车道 → 终点交叉帽 → 回程车道 → 起点交叉帽。
  const control: Vector3[] = [];
  const laneSamples = (sign: 1 | -1): Vector3[] => {
    const marks = new Set<number>([-lead, spineLength + lead]);
    for (let s = -lead; s <= spineLength + lead; s += 2.4) marks.add(s);
    starS.forEach((s) => {
      marks.add(s);
      marks.add(clamp(s - lead, -lead, spineLength + lead));
      marks.add(clamp(s + lead, -lead, spineLength + lead));
    });
    const sorted = [...marks].sort((a, b) => a - b)
      .filter((s, i, arr) => i === 0 || s - arr[i - 1]! > 0.35);
    const points = sorted.map((s) => lanePoint(s, sign));
    return sign > 0 ? points : points.reverse();
  };
  const outboundCtrl = laneSamples(1);
  const returnCtrl = laneSamples(-1);
  const endFrame = spineFrame(spineLength);
  const endUp = new Vector3().crossVectors(endFrame.sideRight, endFrame.tangent).normalize();
  const endCapCenter = endFrame.point.clone()
    .addScaledVector(endFrame.tangent, lead).addScaledVector(endUp, seat);
  const endCap: Vector3[] = [];
  for (let i = 1; i < 8; i += 1) {
    const phi = (i / 8) * Math.PI;
    endCap.push(endCapCenter.clone()
      .addScaledVector(endFrame.sideRight, delta * Math.cos(phi))
      .addScaledVector(endFrame.tangent, delta * Math.sin(phi)));
  }
  const startFrame = spineFrame(0);
  const startUp = new Vector3().crossVectors(startFrame.sideRight, startFrame.tangent).normalize();
  const startCapCenter = startFrame.point.clone()
    .addScaledVector(startFrame.tangent, -lead).addScaledVector(startUp, seat);
  const startCap: Vector3[] = [];
  for (let i = 1; i < 8; i += 1) {
    const phi = (i / 8) * Math.PI;
    startCap.push(startCapCenter.clone()
      .addScaledVector(startFrame.sideRight, -delta * Math.cos(phi))
      .addScaledVector(startFrame.tangent, -delta * Math.sin(phi)));
  }
  control.push(...outboundCtrl, ...endCap, ...returnCtrl, ...startCap);

  const loopSpline = periodicSpline(control);
  const loop = arcLengthSpline(loopSpline, true, 1536);
  const loopLength = loop.length;
  const wrapS = (s: number): number => {
    const wrapped = s % loopLength;
    return wrapped < 0 ? wrapped + loopLength : wrapped;
  };
  const forwardDelta = (fromS: number, toS: number): number => wrapS(toS - fromS);
  const shortestDelta = (fromS: number, toS: number): number => {
    const deltaS = forwardDelta(fromS, toS);
    return deltaS > loopLength / 2 ? deltaS - loopLength : deltaS;
  };

  // 投影到环：粗采样 + 黄金分割精修（与 network.ts 同法）。
  const COARSE = 720;
  const coarsePoints: Vector3[] = [];
  for (let i = 0; i < COARSE; i += 1) {
    coarsePoints.push(loop.pointAt((i / COARSE) * loopLength, new Vector3()));
  }
  const projectLoop = (position: Vector3) => {
    let bestIndex = 0;
    let bestDistanceSq = Number.POSITIVE_INFINITY;
    for (let i = 0; i < COARSE; i += 1) {
      const distanceSq = coarsePoints[i]!.distanceToSquared(position);
      if (distanceSq < bestDistanceSq) {
        bestDistanceSq = distanceSq;
        bestIndex = i;
      }
    }
    const window = (2.2 / COARSE) * loopLength;
    let lo = (bestIndex / COARSE) * loopLength - window;
    let hi = (bestIndex / COARSE) * loopLength + window;
    const probe = new Vector3();
    const distSqAt = (s: number): number => loop.pointAt(s, probe).distanceToSquared(position);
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
    const point = loop.pointAt(s, new Vector3());
    return { s, distance: point.distanceTo(position), point };
  };

  // 停靠位：去程在星前 lead（脊线 s−lead 的车道点投影到环），
  // 回程在星后 lead（回程行进方向的星前）。位置取环上精确点。
  const dockArcs = new Map<string, Record<LaneId, number>>();
  const nodes: DockNode[] = stars.map((star, index) => {
    const id = ids[index]!;
    // G18 终点停靠：最后一颗去程越过星体停在脊线终点之后，
    // 第一颗回程对称越过起点；其余停靠与 G16/G17 逐位一致。
    const outboundS = options.terminalDock && index === stars.length - 1
      ? spineLength - G18_TERMINAL_LEAD
      : starS[index]! - lead;
    const returnS = options.terminalDock && index === 0
      ? G18_TERMINAL_LEAD
      : starS[index]! + lead;
    const outboundArc = projectLoop(lanePoint(outboundS, 1)).s;
    const returnArc = projectLoop(lanePoint(returnS, -1)).s;
    dockArcs.set(id, { outbound: outboundArc, return: returnArc });
    const frame = spineFrame(starS[index]!);
    const makeSide = (lane: LaneId, arc: number, offset: number): DockSide => {
      const position = loop.pointAt(arc, new Vector3());
      return {
        lane,
        position,
        lookDirection: star.clone().sub(position).normalize(),
        dockDistance: position.distanceTo(star),
        offset,
      };
    };
    return {
      id,
      index,
      star: star.clone(),
      s: outboundArc,
      mainPosition: star.clone(),
      tangent: frame.tangent.clone(),
      sideRight: frame.sideRight.clone(),
      outbound: makeSide('outbound', outboundArc, delta),
      return: makeSide('return', returnArc, -delta),
    };
  });
  const nodeMap = new Map(nodes.map((node) => [node.id, node]));


  // 中间星交叉换道段（缓存）：绕星前/星后半圆交叉到对面车道。
  const crossoverCache = new Map<string, ReturnType<FigureEightNetwork['crossover']>>();
  const crossover = (starId: string, fromLane: LaneId) => {
    const key = `${starId}:${fromLane}`;
    const cached = crossoverCache.get(key);
    if (cached) return cached;
    const index = ids.indexOf(starId);
    const sStar = starS[index]!;
    const blend = 3.6;
    let controlPoints: Vector3[];
    let startDeriv: Vector3;
    let endDeriv: Vector3;
    if (fromLane === 'outbound') {
      // 帽框架取帽中心处（sStar+lead）脊线框架：帽端点与车道点
      // 重合、切向与车道一致；用星处框架会有 ~15° 切向差。
      const capFrame = spineFrame(sStar + lead);
      const capUp = new Vector3().crossVectors(capFrame.sideRight, capFrame.tangent).normalize();
      const center = capFrame.point.clone().addScaledVector(capUp, seat);
      controlPoints = [];
      // 两端用环上采样点 + 环切向夹持：接缝位置/切向精确连续，
      // 否则 0.4° 切向差在 5.6u/s 下就是 jerk 尖峰（实测）。
      const entryBaseArc = projectLoop(lanePoint(sStar + lead - blend, 1)).s;
      for (let da = -4.8; da < 0; da += 1.2) {
        controlPoints.push(loop.pointAt(entryBaseArc + da, new Vector3()));
      }
      for (let ds = -blend; ds <= 0; ds += 1.2) {
        controlPoints.push(lanePoint(sStar + lead + ds, 1));
      }
      for (let i = 1; i < 8; i += 1) {
        const phi = (i / 8) * Math.PI;
        controlPoints.push(center.clone()
          .addScaledVector(capFrame.sideRight, delta * Math.cos(phi))
          .addScaledVector(capFrame.tangent, delta * Math.sin(phi)));
      }
      for (let ds = 0; ds >= -blend; ds -= 1.2) {
        controlPoints.push(lanePoint(sStar + lead + ds, -1));
      }
      const exitBaseArc = projectLoop(lanePoint(sStar + lead - blend, -1)).s;
      for (let da = 1.2; da <= 4.8; da += 1.2) {
        controlPoints.push(loop.pointAt(exitBaseArc + da, new Vector3()));
      }
      startDeriv = loop.frameAt(entryBaseArc - 4.8).tangent.clone();
      endDeriv = loop.frameAt(exitBaseArc + 4.8).tangent.clone();
    } else {
      const capFrame = spineFrame(sStar - lead);
      const capUp = new Vector3().crossVectors(capFrame.sideRight, capFrame.tangent).normalize();
      const center = capFrame.point.clone().addScaledVector(capUp, seat);
      controlPoints = [];
      const entryBaseArc = projectLoop(lanePoint(sStar - lead + blend, -1)).s;
      for (let da = -4.8; da < 0; da += 1.2) {
        controlPoints.push(loop.pointAt(entryBaseArc + da, new Vector3()));
      }
      for (let ds = blend; ds >= 0; ds -= 1.2) {
        controlPoints.push(lanePoint(sStar - lead + ds, -1));
      }
      for (let i = 1; i < 8; i += 1) {
        const phi = (i / 8) * Math.PI;
        controlPoints.push(center.clone()
          .addScaledVector(capFrame.sideRight, -delta * Math.cos(phi))
          .addScaledVector(capFrame.tangent, -delta * Math.sin(phi)));
      }
      for (let ds = 0; ds <= blend; ds += 1.2) {
        controlPoints.push(lanePoint(sStar - lead + ds, 1));
      }
      const exitBaseArc = projectLoop(lanePoint(sStar - lead + blend, 1)).s;
      for (let da = 1.2; da <= 4.8; da += 1.2) {
        controlPoints.push(loop.pointAt(exitBaseArc + da, new Vector3()));
      }
      startDeriv = loop.frameAt(entryBaseArc - 4.8).tangent.clone();
      endDeriv = loop.frameAt(exitBaseArc + 4.8).tangent.clone();
    }
    const spline = arcLengthSpline(
      clampedSpline(controlPoints, startDeriv, endDeriv),
      false,
      256,
    );
    const piece: PieceBuilder = {
      kind: 'lane',
      length: spline.length,
      stopAtEnd: false,
      evalAt: (d, out) => out.copy(spline.frameAt(d).point),
      tangentAt: (d, out) => out.copy(spline.frameAt(d).tangent),
      curvatureAt: (d) => spline.frameAt(d).curvature,
      offsetAt: (d) => {
        const sign = fromLane === 'outbound' ? 1 : -1;
        return sign * delta * Math.cos((d / spline.length) * Math.PI);
      },
      frameAt: (d) => {
        const f = spline.frameAt(d);
        return {
          position: f.point,
          tangent: f.tangent,
          curvatureVector: f.curvatureVector,
          curvature: f.curvature,
        };
      },
    };
    const result = {
      piece,
      entryArc: projectLoop(controlPoints[0]!).s,
      exitArc: projectLoop(controlPoints[controlPoints.length - 1]!).s,
      length: spline.length,
    };
    crossoverCache.set(key, result);
    return result;
  };

  const projectSpine = (position: Vector3) => {
    let bestS = 0;
    let bestDistanceSq = Number.POSITIVE_INFINITY;
    const steps = 360;
    for (let i = 0; i <= steps; i += 1) {
      const s = (i / steps) * spineLength;
      const point = spine.pointAt(s, new Vector3());
      const distanceSq = point.distanceToSquared(position);
      if (distanceSq < bestDistanceSq) {
        bestDistanceSq = distanceSq;
        bestS = s;
      }
    }
    const frame = spineFrame(bestS);
    return {
      s: bestS,
      lateralOffset: position.clone().sub(frame.point).dot(frame.sideRight),
      distance: Math.sqrt(bestDistanceSq),
    };
  };

  // 环弧长区段划分（带符号偏移近似 + 调试车道分色）：
  // 去程段 [startCapApex, endCapApex]，回程段为其余。
  const endCapApexArc = projectLoop(
    endCapCenter.clone().addScaledVector(endFrame.tangent, delta),
  ).s;
  const startCapApexArc = projectLoop(
    startCapCenter.clone().addScaledVector(startFrame.tangent, -delta),
  ).s;
  const signedOffsetAtLoopArc = (s: number): number => {
    const fromStart = forwardDelta(startCapApexArc, s);
    const outboundSpan = forwardDelta(startCapApexArc, endCapApexArc);
    const capHalf = (Math.PI * delta) / 2;
    if (fromStart <= outboundSpan) {
      // 去程段：两端帽内余弦过渡。
      const edge = Math.min(fromStart, outboundSpan - fromStart);
      return delta * Math.sin(clamp(edge / capHalf, 0, 1) * (Math.PI / 2));
    }
    const fromEnd = fromStart - outboundSpan;
    const returnSpan = loopLength - outboundSpan;
    const edge = Math.min(fromEnd, returnSpan - fromEnd);
    return -delta * Math.sin(clamp(edge / capHalf, 0, 1) * (Math.PI / 2));
  };

  // —— 量测 ——
  const SAMPLES = 1440;
  let spineMaxCurvature = 0;
  const spinePoints: Vector3[] = [];
  for (let i = 0; i <= SAMPLES / 2; i += 1) {
    const frame = spineFrame((i / (SAMPLES / 2)) * spineLength);
    spineMaxCurvature = Math.max(spineMaxCurvature, frame.curvature);
    if (i % 2 === 0) spinePoints.push(frame.point);
  }
  let spineDeviationFromGold = 0;
  const goldPoints: Vector3[] = [];
  for (let i = 0; i <= 400; i += 1) {
    goldPoints.push(plan.curve.getPointAt(i / 400, new Vector3()));
  }
  for (const point of spinePoints) {
    let best = Number.POSITIVE_INFINITY;
    for (const gold of goldPoints) best = Math.min(best, point.distanceTo(gold));
    spineDeviationFromGold = Math.max(spineDeviationFromGold, best);
  }
  let loopMaxCurvature = 0;
  let loopTotalCurvature = 0;
  let maxCurvatureJump01 = 0;
  let prevCurvature: number | null = null;
  const loopSamples: Vector3[] = [];
  const jumpStep = Math.max(1, Math.round(0.1 / (loopLength / SAMPLES)));
  const curvatureSamples: number[] = [];
  for (let i = 0; i < SAMPLES; i += 1) {
    const frame = loop.frameAt((i / SAMPLES) * loopLength);
    loopSamples.push(frame.point);
    curvatureSamples.push(frame.curvature);
    loopMaxCurvature = Math.max(loopMaxCurvature, frame.curvature);
    loopTotalCurvature += frame.curvature * (loopLength / SAMPLES);
    if (prevCurvature !== null && i % jumpStep === 0) {
      maxCurvatureJump01 = Math.max(
        maxCurvatureJump01,
        Math.abs(frame.curvature - prevCurvature),
      );
    }
    if (i % jumpStep === 0) prevCurvature = frame.curvature;
  }
  const arcStep = loopLength / SAMPLES;
  const minIndexGap = Math.ceil(15 / arcStep);
  let selfClearanceSq = Number.POSITIVE_INFINITY;
  for (let i = 0; i < SAMPLES; i += 2) {
    for (let j = i + minIndexGap; j < SAMPLES; j += 2) {
      const circularGap = Math.min(j - i, SAMPLES - (j - i));
      if (circularGap < minIndexGap) continue;
      selfClearanceSq = Math.min(
        selfClearanceSq,
        loopSamples[i]!.distanceToSquared(loopSamples[j]!),
      );
    }
  }
  // 车道间距与车道段距脊线距离。
  let laneSpacing = Number.POSITIVE_INFINITY;
  const outboundSamples: Vector3[] = [];
  const returnSamples: Vector3[] = [];
  for (let s = 2; s < spineLength - 2; s += 1.2) {
    outboundSamples.push(loop.pointAt(projectLoop(lanePoint(s, 1)).s, new Vector3()));
    returnSamples.push(loop.pointAt(projectLoop(lanePoint(s, -1)).s, new Vector3()));
  }
  for (const out of outboundSamples) {
    for (const ret of returnSamples) {
      laneSpacing = Math.min(laneSpacing, out.distanceTo(ret));
    }
  }
  let laneSpineDistanceMin = Number.POSITIVE_INFINITY;
  let laneSpineDistanceMax = 0;
  for (const point of [...outboundSamples, ...returnSamples]) {
    let best = Number.POSITIVE_INFINITY;
    for (const spinePoint of spinePoints) {
      best = Math.min(best, point.distanceTo(spinePoint));
    }
    laneSpineDistanceMin = Math.min(laneSpineDistanceMin, best);
    laneSpineDistanceMax = Math.max(laneSpineDistanceMax, best);
  }
  const crossingAngle = (apexArc: number, spineTangent: Vector3): number => {
    const tangent = loop.frameAt(apexArc).tangent;
    return (tangent.angleTo(spineTangent) * 180) / Math.PI;
  };
  const dockDistances = nodes.flatMap((node) => [
    node.outbound.dockDistance,
    node.return.dockDistance,
  ]);

  const metrics: FigureEightMetrics = {
    spineLength,
    spineMinRadius: spineMaxCurvature > 0 ? 1 / spineMaxCurvature : Number.POSITIVE_INFINITY,
    spineMaxCurvature,
    spineDeviationFromGold,
    loopLength,
    loopMinRadius: loopMaxCurvature > 0 ? 1 / loopMaxCurvature : Number.POSITIVE_INFINITY,
    loopMaxCurvature,
    loopTotalCurvature,
    maxCurvatureJump01,
    laneOffset: delta,
    laneSpacing,
    seatHeight: seat,
    dockLead: lead,
    dockDistanceMin: Math.min(...dockDistances),
    dockDistanceMax: Math.max(...dockDistances),
    laneSpineDistanceMin,
    laneSpineDistanceMax,
    crossingAngleStartDeg: crossingAngle(startCapApexArc, startFrame.tangent),
    crossingAngleEndDeg: crossingAngle(endCapApexArc, endFrame.tangent),
    selfClearance: Math.sqrt(selfClearanceSq),
    controlPointCount: control.length,
  };

  // 调试车道分色：去程半环（起点帽顶点→终点帽顶点）、回程半环。
  const lanePointsOf = (fromArc: number, toArc: number): Vector3[] => {
    const span = forwardDelta(fromArc, toArc);
    const count = Math.max(16, Math.round(span / 0.5));
    return Array.from({ length: count + 1 }, (_, i) => (
      loop.pointAt(fromArc + (i / count) * span, new Vector3())
    ));
  };

  const project = (position: Vector3) => {
    const projection = projectLoop(position);
    return {
      s: projection.s,
      distance: projection.distance,
      point: projection.point,
      lateralOffset: signedOffsetAtLoopArc(projection.s),
    };
  };

  return {
    kind: 'figure-eight',
    terminalDock: options.terminalDock === true,
    metrics,
    spineLength,
    spinePoints,
    nodes,
    loopOrderIds: [...ids],
    totalLength: loopLength,
    laneOffset: delta,
    minRadius: metrics.loopMinRadius,
    maxCurvature: loopMaxCurvature,
    mainlineDeviation: spineDeviationFromGold,
    selfClearance: {
      main: metrics.selfClearance,
      outbound: metrics.selfClearance,
      return: metrics.selfClearance,
    },
    mainLineRenderPoints: spinePoints,
    lanePoints: {
      outbound: lanePointsOf(startCapApexArc, endCapApexArc),
      return: lanePointsOf(endCapApexArc, startCapApexArc),
    },
    nodeById: (id) => nodeMap.get(id) ?? nodes[nodes.length - 1]!,
    wrapS,
    shortestDelta,
    mainAt: (s, out) => loop.pointAt(s, out),
    tangentAt: (s, out) => out.copy(loop.frameAt(s).tangent),
    sideRightAt: (s, out) => out.copy(loop.frameAt(s).sideRight),
    offsetAt: (s, _offset, out) => loop.pointAt(s, out),
    curvatureAt: (s) => loop.frameAt(s).curvature,
    frameAt: (s) => loop.frameAt(s),
    project,
    spineAt: (s, out) => spine.pointAt(s, out),
    loopFrameAt: (s) => loop.frameAt(s),
    starSpineS: (id) => starS[ids.indexOf(id)] ?? 0,
    dockArc: (id, lane) => dockArcs.get(id)?.[lane] ?? 0,
    forwardDelta,
    signedOffsetAtLoopArc,
    projectSpine,
    crossover,
  };
}

// ——— G16 路线：沿八字环/交叉段的最短沿线路径 ———

export type FigureEightRouteInput = {
  network: FigureEightNetwork;
  targetStationId: string;
  startPosition: Vector3;
  startForward: Vector3;
  startVelocity: Vector3;
  startAccel: Vector3;
  limits: CameraCoreLimits;
};

function loopPiece(
  network: FigureEightNetwork,
  startArc: number,
  length: number,
): PieceBuilder {
  return {
    kind: 'lane',
    length,
    stopAtEnd: false,
    evalAt: (d, out) => out.copy(network.loopFrameAt(startArc + d).point),
    tangentAt: (d, out) => out.copy(network.loopFrameAt(startArc + d).tangent),
    curvatureAt: (d) => network.loopFrameAt(startArc + d).curvature,
    offsetAt: (d) => network.signedOffsetAtLoopArc(startArc + d),
    frameAt: (d) => {
      const frame = network.loopFrameAt(startArc + d);
      return {
        position: frame.point,
        tangent: frame.tangent,
        curvatureVector: frame.curvatureVector,
        curvature: frame.curvature,
      };
    },
  };
}

type RouteOption = {
  lane: LaneId;
  /** 沿线总长（不含环外并线）。 */
  length: number;
  /** 环上行进段（弧长起点 + 长度），交叉段在两段之间。 */
  loopSegments: Array<{ startArc: number; length: number }>;
  crossoverPiece: PieceBuilder | null;
  crossoverStarId: string | null;
};

export function buildFigureEightRoute(input: FigureEightRouteInput): CameraRoute {
  const { network, limits } = input;
  const targetNode = network.nodeById(input.targetStationId);
  const startPosition = input.startPosition.clone();
  const velocity = input.startVelocity.clone();
  const speed0 = velocity.length();
  const projection = network.project(startPosition);
  const startArc = projection.s;
  const distToLoop = projection.distance;
  const brakeDistance = stoppingDistance(speed0, limits) * 1.05 + 0.3;
  const loopLength = network.totalLength;

  // 候选沿线路径：环向前到去/回停靠位；或在前方/后方最近星处
  // 交叉换道后沿环到对面停靠位。取最短者（速度高停不住的
  // 过短候选排除；全过短则绕环一周）。完整旅程自然单向：
  // 去程目标选去程车道、终点目标选经交叉帽的回程车道。
  const options: RouteOption[] = [];
  for (const lane of ['outbound', 'return'] as LaneId[]) {
    const forward = network.forwardDelta(startArc, network.dockArc(targetNode.id, lane));
    options.push({
      lane,
      length: forward,
      loopSegments: [{ startArc, length: forward }],
      crossoverPiece: null,
      crossoverStarId: null,
    });
  }
  const currentOffset = network.signedOffsetAtLoopArc(startArc);
  const currentLane: LaneId = currentOffset >= 0 ? 'outbound' : 'return';
  const oppositeLane: LaneId = currentLane === 'outbound' ? 'return' : 'outbound';
  // 交叉星：沿当前车道行进方向前方、入口距离足够刹车/转弯的
  // 最近星（终点星交叉即端点交叉帽，环向前候选已覆盖，跳过）。
  const crossoverCandidates = network.nodes
    .filter((node) => (currentLane === 'outbound'
      ? node.index < network.nodes.length - 1
      : node.index > 0))
    .map((node) => {
      const cross = network.crossover(node.id, currentLane);
      return { node, cross, entryForward: network.forwardDelta(startArc, cross.entryArc) };
    })
    .filter(({ entryForward }) => entryForward > Math.max(0.8, brakeDistance) && entryForward < loopLength / 2)
    .sort((a, b) => a.entryForward - b.entryForward);
  const nearestCrossover = crossoverCandidates[0];
  if (nearestCrossover && distToLoop < 6) {
    const { node, cross, entryForward } = nearestCrossover;
    const exitForward = network.forwardDelta(
      cross.exitArc,
      network.dockArc(targetNode.id, oppositeLane),
    );
    options.push({
      lane: oppositeLane,
      length: entryForward + cross.length + exitForward,
      loopSegments: [
        { startArc, length: entryForward },
        { startArc: cross.exitArc, length: exitForward },
      ],
      crossoverPiece: cross.piece,
      crossoverStarId: node.id,
    });
  }
  const viable = options.filter(
    (option) => speed0 <= 0.8 || option.length >= brakeDistance || option.length < 0.05,
  );
  const chosen = (viable.length > 0 ? viable : options)
    .sort((a, b) => a.length - b.length)[0]!;
  const lane = chosen.lane;
  const targetPosition = targetNode[lane].position.clone();
  const turnaround = chosen.crossoverPiece !== null;

  const builders: PieceBuilder[] = [];
  const nearLoop = distToLoop < 0.9;
  if (!nearLoop) {
    // 并线：环外出发（全景/终局拉回位）平滑汇入环上前方一点，
    // 再沿环/交叉段走；汇入点不越过第一段终点。
    const firstSegment = chosen.loopSegments[0]!;
    const mergeArc = clamp(distToLoop * 1.4, 7, 20);
    const joinForward = Math.min(mergeArc, Math.max(0, firstSegment.length - 1.5));
    const joinArc = startArc + joinForward;
    const joinFrame = network.loopFrameAt(joinArc);
    const chord = Math.max(0.5, startPosition.distanceTo(joinFrame.point));
    const departDirection = speed0 > 0.8
      ? velocity.clone().divideScalar(speed0)
      : input.startForward.clone().normalize();
    const mScale = chord * 0.85;
    builders.push(mergePiece(
      startPosition,
      joinFrame.point.clone(),
      departDirection.multiplyScalar(mScale),
      joinFrame.tangent.clone().multiplyScalar(mScale),
      input.startAccel.clone().multiplyScalar((mScale * mScale) / Math.max(1, speed0 * speed0)),
      joinFrame.curvatureVector.clone().multiplyScalar(mScale * mScale),
    ));
    const remainingFirst = firstSegment.length - joinForward;
    if (remainingFirst > 1e-6) {
      builders.push(loopPiece(network, joinArc, remainingFirst));
    }
    if (chosen.crossoverPiece) builders.push(chosen.crossoverPiece);
    const secondSegment = chosen.loopSegments[1];
    if (secondSegment && secondSegment.length > 1e-6) {
      builders.push(loopPiece(network, secondSegment.startArc, secondSegment.length));
    }
  } else {
    const firstSegment = chosen.loopSegments[0]!;
    if (firstSegment.length > 1e-6) {
      builders.push(loopPiece(network, firstSegment.startArc, firstSegment.length));
    }
    if (chosen.crossoverPiece) builders.push(chosen.crossoverPiece);
    const secondSegment = chosen.loopSegments[1];
    if (secondSegment && secondSegment.length > 1e-6) {
      builders.push(loopPiece(network, secondSegment.startArc, secondSegment.length));
    }
  }

  if (builders.length === 0 || builders.every((piece) => piece.length < 1e-6)) {
    builders.length = 0;
    const frame = network.loopFrameAt(network.dockArc(targetNode.id, lane));
    builders.push({
      kind: 'lane',
      length: 0,
      stopAtEnd: false,
      evalAt: (_d, out) => out.copy(targetPosition),
      tangentAt: (_d, out) => out.copy(frame.tangent),
      curvatureAt: () => frame.curvature,
      offsetAt: () => network.signedOffsetAtLoopArc(network.dockArc(targetNode.id, lane)),
      frameAt: () => ({
        position: targetPosition.clone(),
        tangent: frame.tangent.clone(),
        curvatureVector: frame.curvatureVector.clone(),
        curvature: frame.curvature,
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

  // 中间星：环段经过的停靠位所属星 + 交叉星，按行进顺序。
  const intermediateIds: string[] = [];
  const passed: Array<{ id: string; order: number }> = [];
  let orderBase = 0;
  for (const segment of chosen.loopSegments) {
    for (const node of network.nodes) {
      if (node.id === targetNode.id) continue;
      for (const side of ['outbound', 'return'] as LaneId[]) {
        const forward = network.forwardDelta(segment.startArc, network.dockArc(node.id, side));
        if (forward > 0.05 && forward < segment.length - 0.05) {
          passed.push({ id: node.id, order: orderBase + forward });
        }
      }
    }
    orderBase += segment.length + (chosen.crossoverPiece?.length ?? 0);
  }
  if (chosen.crossoverStarId && chosen.crossoverStarId !== targetNode.id) {
    passed.push({
      id: chosen.crossoverStarId,
      order: chosen.loopSegments[0]!.length + (chosen.crossoverPiece?.length ?? 0) / 2,
    });
  }
  passed.sort((a, b) => a.order - b.order);
  for (const item of passed) {
    if (!intermediateIds.includes(item.id)) intermediateIds.push(item.id);
  }
  // G17 速度门：每个中间星首次经过的路线弧长。passed.order 是
  // 环段坐标；并线出发时路线坐标 = 环坐标 − joinForward + 并线长。
  const gateShift = nearLoop
    ? 0
    : (builders[0]?.length ?? 0)
      - Math.min(
        clamp(distToLoop * 1.4, 7, 20),
        Math.max(0, chosen.loopSegments[0]!.length - 1.5),
      );
  const gateDistances: number[] = [];
  const gatedIds = new Set<string>();
  for (const item of passed) {
    if (gatedIds.has(item.id)) continue;
    gatedIds.add(item.id);
    const gate = item.order + gateShift;
    if (gate > 2.5 && gate < length - 2.5) gateDistances.push(gate);
  }
  gateDistances.sort((a, b) => a - b);

  let maxMainOffset = 0;
  for (let i = 0; i <= 100; i += 1) {
    const { piece, local } = pieceAt((i / 100) * length);
    const offset = piece.offsetAt(local);
    if (Number.isFinite(offset)) {
      maxMainOffset = Math.max(maxMainOffset, Math.abs(offset));
    }
  }

  return {
    pieces,
    length,
    direction: lane === 'outbound' ? 1 : -1,
    lane,
    turnaround,
    targetNode,
    targetPosition,
    intermediateIds,
    gateDistances,
    laneDeviation: 0,
    maxMainOffset,
    startDistanceToMain: distToLoop,
    startTangent: tangentAt(0, new Vector3()),
    endTangent: tangentAt(length, new Vector3()),
    positionAt,
    tangentAt,
    curvatureAt: (distance) => {
      const { piece, local } = pieceAt(distance);
      return piece.curvatureAt(local);
    },
    offsetAt: (distance) => {
      const { piece, local } = pieceAt(distance);
      const offset = piece.offsetAt(local);
      return Number.isFinite(offset)
        ? offset
        : network.project(positionAt(distance, new Vector3())).lateralOffset;
    },
    isMergeAt: (distance) => pieceAt(distance).piece.kind === 'merge',
    frameAt: (distance) => {
      const { piece, local } = pieceAt(distance);
      return piece.frameAt(local);
    },
    stopDistances: [],
    samplePoints: (count) => Array.from(
      { length: count + 1 },
      (_, i) => positionAt((i / count) * length, new Vector3()),
    ),
  };
}
