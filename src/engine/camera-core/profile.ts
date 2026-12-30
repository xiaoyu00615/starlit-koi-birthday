import { Matrix4, Quaternion, Vector3 } from 'three';

import {
  bezierShapeMetrics,
  bezierTargetSpeedAt,
  buildBezierSegments,
  normalizeBezierShape,
  type BezierSegment,
  type BezierShapeMetrics,
  type BezierSpeedShape,
} from './bezier';
import type { CameraCoreLimits } from './limits';
import type { CameraRoute } from './route';

/**
 * G12 飞行计划：规划期固定步长模拟，播放期位姿是 elapsed 的确定函数。
 *
 * 构造性保证（对应丝滑规则 R1–R14）：
 * 1. **线运动**：切向加速度状态 a 由 jerk 上限驱动（S 曲线族），
 *    速度/加速度全程连续；速度上限曲线 v_allow(d) 由巡航/曲率/
 *    切向转角率/κ′ 侧向 jerk 四重限速 + 制动后向扫掠给出；
 *    切向加速度/jerk 预算按侧向占用动态扣减，向量合成守 R2/R3。
 *    末段（及过冲停住点）切换解析 S 曲线减速段：给定 (v,a) 与
 *    剩余距离解峰值减速度，精确以 v=a=0 抵达，无末帧阶跃。
 * 2. **观察方向**：期望方向场在**时间域**构造（直达转头按
 *    smootherstep 摊满整段时长 + 轨道前视偏向 + 目标星吸引，
 *    权重两端归零、端点精确），角速度/角加速度状态 jerk 受限
 *    追踪（前馈 + 临界阻尼反馈，无硬钳位）。装不进时长时先降
 *    偏向权重、再整体时间拉伸重规划，不末端补转、不原地等待。
 *    初版方向场按距离构造且星吸引权重末端不归零，端点有数度
 *    跳变，是角 jerk 尖峰与 settle 拉长的根因，本版已消除。
 * 3. **dt 鲁棒**：计划预模拟成表（240Hz），播放只按 elapsed
 *    插值（距离三次 Hermite + 四元数 slerp），帧率波动不改变
 *    轨迹（Fiedler 固定步长思想）。
 */

export type FlightPlanInput = {
  route: CameraRoute;
  startQuaternion: Quaternion;
  /** 抵达构图朝向（看向构图落点、水平滚转）。 */
  endQuaternion: Quaternion;
  /** 目标星位置（接近段渐进吸引）。 */
  targetStar: Vector3;
  initialSpeed: number;
  initialAccel: number;
  initialAngularVelocity: Vector3;
  initialAngularAccel: Vector3;
  limits: CameraCoreLimits;
  /**
   * G13 边飞边转：观察方向转头进度中「距离进度」的权重（0 = G12
   * 纯时间 smootherstep；0.65 = 转头主要跟随位移进度，起步慢时
   * 头不先转、巡航时边飞边转，消除「点击就瞄向下一个节点」）。
   */
  lookDistanceWeight?: number;
  /**
   * G14 转头进度指数（缺省 1 = G12/G13）：<1 时转头进度在出发段
   * 前移（w=smootherstep(progress^exp)，端点导数仍为零），点击后
   * 视角立刻开始平滑转动、画面不再近乎静止，但不瞬间瞄向目标。
   */
  lookProgressExponent?: number;
  /** 前视/星吸引偏向淡入时间常数（tau 单位；缺省 0.3，G14 0.12）。 */
  lookBiasFadeTau?: number;
  /**
   * 前视/星吸引偏向初始权重（缺省 1）。G16 沿节点路线飞行时
   * 停靠视线与切向夹角约 30°，偏向会让期望方向中途摆出数度
   * 再摆回、settle 拉长并触发时间拉伸（相邻段 3.1s→5.1s）；
   * G16 传 0，只用直达边飞边转（转头跟随距离进度）。
   */
  lookBiasScale?: number;
  /**
   * G17 节点间贝塞尔变速形状（缺省 = 现有 S 曲线剖面，旧候选
   * 行为不变）。给出时每两个节点之间一条 cubic-bezier 速度
   * 钟形作为目标速度上限，曲率限速包络取 min 后由 jerk 受限
   * 追踪交付（见 bezier.ts）。
   */
  bezier?: Partial<BezierSpeedShape>;
  /**
   * G18 路线前视观察（用户 2026-12-30 真机反馈：「往回飞的
   * 时候，为什么是以背后为轴心来旋转呢」）。复现量测（G17
   * 默认种子 07→01 全程回程）：期望方向只是 startForward→
   * endForward 直达 slerp（lookBiasScale=0，无路线前视），
   * 起终视线方向接近、整段头几乎不转，而身体沿回程车道
   * 反向平移——视线与行进切向夹角中段均值 100°、最大 171°，
   * 中点视线距出发星方向仅 31°、距目标星 94°，画面就是
   * 以身后出发星为轴心旋转。G18 期望方向改为**路线前方
   * 前视点**（pure-pursuit 式 lookahead：看向路线前方
   * lookahead 距离处的点，Coulter 1992 纯追踪几何）：
   * 出发段由停靠视线平滑转入前视方向，中段视觉中心恒在
   * 路线前方/目标方向，接近段再平滑转入抵达构图视线；
   * 两端与起终四元数精确一致，点击不突然瞄向。缺省关闭，
   * 旧候选方向场逐位不变。
   */
  lookAheadRoute?: boolean;
};

export type FlightSample = {
  t: number;
  d: number;
  speed: number;
  accel: number;
  position: Vector3;
  quaternion: Quaternion;
  angularVelocity: Vector3;
  angularAccel: Vector3;
  curvature: number;
};

export type FlightPlan = {
  route: CameraRoute;
  duration: number;
  /** 抵达后观察方向收敛时间（目标 ≤0.3s）。 */
  settleSeconds: number;
  timeScale: number;
  biasScale: number;
  peakSpeed: number;
  /** 速度-时间曲线（调试可视化）：交付速度 vs 贝塞尔目标速度。 */
  speedCurve: ReadonlyArray<{
    t: number;
    distance: number;
    speed: number;
    targetSpeed: number;
  }>;
  /** G17 贝塞尔分段与形状指标（非贝塞尔剖面为 null）。 */
  bezier: {
    shape: BezierSpeedShape;
    segments: readonly BezierSegment[];
    metrics: BezierShapeMetrics;
  } | null;
  peakOmega: number;
  arrivalAngleError: number;
  samples: readonly FlightSample[];
  poseAt: (elapsed: number, position: Vector3, quaternion: Quaternion) => void;
  stateAt: (elapsed: number) => {
    distance: number;
    speed: number;
    accel: number;
    angularVelocity: Vector3;
    angularAccel: Vector3;
    progress: number;
  };
  forwardAtDistance: (distance: number, out: Vector3) => Vector3;
};

const SIM_DT = 1 / 240;
const WORLD_UP = new Vector3(0, 1, 0);

function clamp(value: number, low: number, high: number): number {
  return Math.min(high, Math.max(low, value));
}

function smootherstep(u: number): number {
  const x = clamp(u, 0, 1);
  return x * x * x * (x * (x * 6 - 15) + 10);
}

/**
 * 方向球面插值。不能用 nlerp：转角接近 180° 时 nlerp 角速度在
 * 中段集中放大数十倍（实测期望角速度尖峰导致交付 ω 达 83°/s）；
 * slerp 角速度对权重恒定，摊满整段时长。
 */
function nlerpDirection(from: Vector3, to: Vector3, weight: number, out: Vector3): Vector3 {
  const w = clamp(weight, 0, 1);
  if (w <= 0) return out.copy(from);
  if (w >= 1) return out.copy(to);
  const angle = from.angleTo(to);
  if (angle < 1e-9) return out.copy(from);
  const sinAngle = Math.sin(angle);
  if (sinAngle < 1e-6) {
    // 近反向：绕任意垂直轴转。
    const axis = new Vector3().crossVectors(from, WORLD_UP);
    if (axis.lengthSq() < 1e-12) axis.set(1, 0, 0);
    return out.copy(from).applyAxisAngle(axis.normalize(), angle * w).normalize();
  }
  const a = Math.sin((1 - w) * angle) / sinAngle;
  const b = Math.sin(w * angle) / sinAngle;
  return out.copy(from).multiplyScalar(a).addScaledVector(to, b).normalize();
}

function forwardOf(quaternion: Quaternion, out: Vector3): Vector3 {
  return out.set(0, 0, -1).applyQuaternion(quaternion).normalize();
}

function basisQuaternion(forward: Vector3, out: Quaternion, upHint: Vector3 = WORLD_UP): Quaternion {
  const z = forward.clone().negate();
  const x = new Vector3().crossVectors(upHint, z);
  if (x.lengthSq() < 1e-12) x.set(1, 0, 0);
  x.normalize();
  const y = new Vector3().crossVectors(z, x).normalize();
  return out.setFromRotationMatrix(new Matrix4().makeBasis(x, y, z)).normalize();
}

function quaternionLog(q: Quaternion, out: Vector3): Vector3 {
  let { x, y, z, w } = q;
  if (w < 0) { x = -x; y = -y; z = -z; w = -w; }
  const s = Math.sqrt(Math.max(0, 1 - w * w));
  if (s < 1e-9) return out.set(x * 2, y * 2, z * 2);
  const angle = 2 * Math.acos(clamp(w, -1, 1));
  return out.set(x / s, y / s, z / s).multiplyScalar(angle);
}

function quaternionExp(rotation: Vector3, out: Quaternion): Quaternion {
  const angle = rotation.length();
  if (angle < 1e-12) {
    return out.set(rotation.x / 2, rotation.y / 2, rotation.z / 2, 1).normalize();
  }
  const s = Math.sin(angle / 2) / angle;
  return out.set(rotation.x * s, rotation.y * s, rotation.z * s, Math.cos(angle / 2));
}

function clampVectorMagnitude(v: Vector3, max: number): Vector3 {
  const length = v.length();
  if (length > max && length > 1e-12) v.multiplyScalar(max / length);
  return v;
}

/** 软饱和：|x| 大时渐近 cap，小信号近恒等（无硬钳位折角）。 */
function softClampVector(v: Vector3, cap: number): Vector3 {
  const length = v.length();
  if (length < 1e-12) return v;
  const scaled = cap * Math.tanh(length / cap);
  return v.multiplyScalar(scaled / length);
}

// ——— 速度上限曲线 ———

type Allowance = {
  distances: Float64Array;
  allowance: Float64Array;
  curvature: Float64Array;
  curvatureRate: Float64Array;
  at: (d: number) => number;
  slopeAt: (d: number) => number;
  curvatureAt: (d: number) => number;
  curvatureRateAt: (d: number) => number;
};

function buildAllowance(
  route: CameraRoute,
  limits: CameraCoreLimits,
  bezier?: { segments: readonly BezierSegment[]; shape: BezierSpeedShape },
): Allowance {
  const length = Math.max(route.length, 1e-6);
  const STEP = 0.1;
  const count = Math.max(16, Math.ceil(length / STEP));
  const distances = new Float64Array(count + 1);
  const rawKappa = new Float64Array(count + 1);
  for (let i = 0; i <= count; i += 1) {
    distances[i] = (i / count) * length;
    rawKappa[i] = route.curvatureAt(distances[i]!) * 1.04;
  }
  // 曲率平滑（±0.75u 均值与峰值混合，防限速锯齿）。
  const ds = length / count;
  const window = Math.max(1, Math.round(0.75 / ds));
  const curvature = new Float64Array(count + 1);
  for (let i = 0; i <= count; i += 1) {
    let sum = 0;
    let peak = 0;
    let n = 0;
    for (let k = -window; k <= window; k += 1) {
      const at = clamp(i + k, 0, count);
      sum += rawKappa[at]!;
      peak = Math.max(peak, rawKappa[at]!);
      n += 1;
    }
    curvature[i] = Math.max(sum / n, peak * 0.92);
  }
  const curvatureRate = new Float64Array(count + 1);
  const rateWindow = Math.max(1, Math.round(0.3 / ds));
  for (let i = 0; i <= count; i += 1) {
    const low = clamp(i - rateWindow, 0, count);
    const high = clamp(i + rateWindow, 0, count);
    curvatureRate[i] = Math.abs(rawKappa[high]! - rawKappa[low]!)
      / Math.max(1e-9, distances[high]! - distances[low]!);
  }
  const allowance = new Float64Array(count + 1);
  for (let i = 0; i <= count; i += 1) {
    const kappa = Math.max(curvature[i]!, 1e-4);
    allowance[i] = Math.min(
      limits.cruiseSpeed,
      Math.sqrt(limits.maxLateralAccel / kappa),
      limits.maxTangentRate / kappa,
      // 侧向 jerk 预算：v³|κ′| ≤ 16u/s³（向量上限 19.5 内留切向份额）。
      Math.cbrt(11 / Math.max(curvatureRate[i]!, 1e-5)),
      // G17 贝塞尔钟形目标上限（节点段变速形状；弯道仍由上面
      // 的曲率限速压得更低，峰值不会冲进弯道/交叉帽）。
      bezier
        ? bezierTargetSpeedAt(bezier.segments, bezier.shape, distances[i]!)
        : Number.POSITIVE_INFINITY,
    );
  }
  allowance[count] = 0;
  for (const stop of route.stopDistances) {
    const index = clamp(Math.round((stop / length) * count), 0, count);
    allowance[index] = 0;
  }
  // 双向扫掠：弯道里侧向加速度占用向量预算，切向制动/加速
  // 能力随之下降——扫掠必须用预算扣减后的有效加速度，否则
  // 入弯刹不住、侧向超标（实测 accel 7.6、jerk 35）。
  // 末端停车距离约束保留（解析减速段贴合）。
  const brakeA = limits.maxAccel * 0.94;
  const brakeB = (limits.maxAccel * limits.maxAccel) / (2 * limits.maxJerk);
  for (let i = count - 1; i >= 0; i -= 1) {
    const remaining = length - distances[i]!;
    const reachable = -brakeB + Math.sqrt(brakeB * brakeB + 2 * brakeA * remaining);
    allowance[i] = Math.min(allowance[i]!, Math.max(reachable, 0));
  }
  const effectiveTangential = (speed: number, kappa: number): number => {
    const lateral = speed * speed * kappa;
    return clamp(
      Math.sqrt(Math.max(2.2 ** 2, limits.maxAccelVector ** 2 - lateral ** 2)),
      2.2,
      limits.maxAccel * 0.92,
    );
  };
  for (let pass = 0; pass < 3; pass += 1) {
    for (let i = count - 1; i >= 0; i -= 1) {
      const brake = effectiveTangential(allowance[i + 1]!, curvature[i]!) * 0.8;
      const reachable = Math.sqrt(allowance[i + 1]! ** 2 + 2 * brake * ds);
      if (allowance[i]! > reachable) allowance[i] = reachable;
    }
    for (let i = 0; i < count; i += 1) {
      const accel = effectiveTangential(allowance[i]!, curvature[i + 1]!) * 0.85;
      const reachable = Math.sqrt(allowance[i]! ** 2 + 2 * accel * ds);
      if (allowance[i + 1]! > reachable) allowance[i + 1] = reachable;
    }
  }
  const interp = (table: Float64Array, d: number): number => {
    const clamped = clamp(d, 0, length);
    const index = Math.min(count - 1, Math.floor((clamped / length) * count));
    const span = Math.max(1e-9, distances[index + 1]! - distances[index]!);
    const u = (clamped - distances[index]!) / span;
    return table[index]! + (table[index + 1]! - table[index]!) * u;
  };
  return {
    distances,
    allowance,
    curvature,
    curvatureRate,
    at: (d) => interp(allowance, d),
    slopeAt: (d) => {
      const h = 0.3;
      const lo = Math.max(0, d - h);
      const hi = Math.min(length, d + h);
      return (interp(allowance, hi) - interp(allowance, lo)) / Math.max(1e-9, hi - lo);
    },
    curvatureAt: (d) => interp(curvature, d),
    curvatureRateAt: (d) => interp(curvatureRate, d),
  };
}

// ——— 解析 S 曲线减速段（末段/停住点）———

type DecelSegment = { duration: number; ap: number; evalAt: (tau: number) => { distance: number; speed: number; accel: number } };

/**
 * jerk 受限减速：a 由 a0 以 ±J 到 −Ap、保持、再以 +J 回到 0，
 * 速度恰好归零。给定剩余距离解 Ap（二分，距离对 Ap 单调递减）。
 * 返回 null 表示距离小于最小停车距离（Ap=Amax 仍停不住）。
 */
function decelDistance(
  v0: number,
  a0: number,
  Ap: number,
  J: number,
): { distance: number; hold: number; t1: number; j1: number } {
  const t1 = Math.abs(a0 + Ap) / J;
  const j1 = a0 > -Ap ? -J : J;
  const dv1 = ((a0 - Ap) / 2) * t1;
  const dv3 = (-Ap * Ap) / (2 * J);
  const hold = (v0 + dv1 + dv3) / Ap;
  let distance = 0;
  let v = v0;
  let a = a0;
  const integrate = (duration: number, jerk: number) => {
    distance += v * duration + 0.5 * a * duration * duration
      + (jerk * duration ** 3) / 6;
    v += a * duration + 0.5 * jerk * duration * duration;
    a += jerk * duration;
  };
  integrate(t1, j1);
  integrate(Math.max(0, hold), 0);
  integrate(Ap / J, J);
  return { distance, hold, t1, j1 };
}

function solveDecel(
  v0: number,
  a0: number,
  remaining: number,
  limits: CameraCoreLimits,
  jerkCap: number,
): DecelSegment | null {
  const J = Math.max(4, Math.min(limits.maxJerk, jerkCap));
  // 可行 Ap 上限：hold≥0。v 小而 a 已很负时 Ap=Amax 会让速度
  // 穿零（不可行），最大可行 Ap 在 hold=0 边界，距离最短。
  let apMax = limits.maxAccel;
  if (decelDistance(v0, a0, apMax, J).hold < 0) {
    let lo = 0.05;
    let hi = apMax;
    for (let i = 0; i < 48; i += 1) {
      const mid = (lo + hi) / 2;
      if (decelDistance(v0, a0, mid, J).hold >= 0) lo = mid;
      else hi = mid;
    }
    apMax = lo;
  }
  const atMax = decelDistance(v0, a0, apMax, J);
  if (atMax.distance > remaining + 1e-9) return null;
  let lo = 0.05;
  let hi = apMax;
  for (let i = 0; i < 48; i += 1) {
    const mid = (lo + hi) / 2;
    const probe = decelDistance(v0, a0, mid, J);
    if (probe.hold < 0 || probe.distance > remaining) lo = mid;
    else hi = mid;
  }
  const Ap = (lo + hi) / 2;
  const seg = decelDistance(v0, a0, Ap, J);
  const hold = Math.max(0, seg.hold);
  const t3 = Ap / J;
  const duration = seg.t1 + hold + t3;
  const evalAt = (tau: number) => {
    let distance = 0;
    let v = v0;
    let a = a0;
    let left = clamp(tau, 0, duration);
    const phases: Array<[number, number]> = [[seg.t1, seg.j1], [hold, 0], [t3, J]];
    for (const [phaseDuration, jerk] of phases) {
      const step = Math.min(left, phaseDuration);
      distance += v * step + 0.5 * a * step * step + (jerk * step ** 3) / 6;
      v += a * step + 0.5 * jerk * step * step;
      a += jerk * step;
      left -= step;
      if (left <= 0) break;
    }
    return { distance, speed: Math.max(0, v), accel: a };
  };
  return { duration, ap: Ap, evalAt };
}

/** 最小停车距离（最大可行 Ap 的解析减速段距离）。 */
function minStoppingDistance(
  v0: number,
  a0: number,
  limits: CameraCoreLimits,
  jerkCap: number,
): number {
  const J = Math.max(4, Math.min(limits.maxJerk, jerkCap));
  let apMax = limits.maxAccel;
  if (decelDistance(v0, a0, apMax, J).hold < 0) {
    let lo = 0.05;
    let hi = apMax;
    for (let i = 0; i < 48; i += 1) {
      const mid = (lo + hi) / 2;
      if (decelDistance(v0, a0, mid, J).hold >= 0) lo = mid;
      else hi = mid;
    }
    apMax = lo;
  }
  return decelDistance(v0, a0, apMax, J).distance;
}

// ——— 线运动模拟 ———

type LinearSample = {
  t: number;
  d: number;
  speed: number;
  accel: number;
  /** 贝塞尔目标速度（非贝塞尔剖面为 allowance 上限）。 */
  targetSpeed: number;
};

function simulateLinear(
  input: FlightPlanInput,
  limits: CameraCoreLimits,
): {
  samples: LinearSample[];
  duration: number;
  peakSpeed: number;
  allowance: Allowance;
  bezier: FlightPlan['bezier'];
} {
  const { route } = input;
  const bezierShape = input.bezier ? normalizeBezierShape(input.bezier) : null;
  const bezierSegments = bezierShape
    ? buildBezierSegments({
      routeLength: route.length,
      gateDistances: route.gateDistances,
      shape: bezierShape,
      initialSpeed: Math.max(0, input.initialSpeed),
      accelBudget: limits.maxAccel * 0.95,
      maxPeak: limits.cruiseSpeed,
    })
    : null;
  const allowance = buildAllowance(
    route,
    limits,
    bezierShape && bezierSegments
      ? { segments: bezierSegments, shape: bezierShape }
      : undefined,
  );
  const targetSpeedAt = (d: number): number => (bezierShape && bezierSegments
    ? bezierTargetSpeedAt(bezierSegments, bezierShape, d)
    : allowance.at(d));
  const samples: LinearSample[] = [];
  let t = 0;
  let d = 0;
  let v = Math.max(0, input.initialSpeed);
  let a = clamp(input.initialAccel, -limits.maxAccel, limits.maxAccel);
  let peakSpeed = v;
  samples.push({ t, d, speed: v, accel: a, targetSpeed: targetSpeedAt(d) });

  const stops = [...route.stopDistances, route.length].sort((x, y) => x - y);
  let stopIndex = 0;
  let decel: { segment: DecelSegment; t0: number; d0: number; target: number } | null = null;
  const maxSteps = Math.ceil(45 / SIM_DT);

  for (let step = 0; step < maxSteps; step += 1) {
    const target = stops[stopIndex]!;
    const remaining = target - d;

    if (!decel && v > 0.03 && remaining > 0) {
      const kappa = allowance.curvatureAt(d);
      const kappaRate = allowance.curvatureRateAt(d);
      const lateralJerk = Math.abs(2 * v * a * kappa + v ** 3 * kappaRate);
      const jerkCap = clamp(
        Math.sqrt(Math.max(36, limits.maxJerkVector ** 2 - lateralJerk ** 2)),
        6,
        limits.maxJerk,
      );
      const minStop = minStoppingDistance(v, a, limits, jerkCap);
      // G17 末段更晚切解析减速：贝塞尔钟形尾巴本身已是完整
      // 减速，提前切换会把尾巴拉成爬行（近距离像等待）。
      const decelFactor = input.bezier ? 1.45 : 1.9;
      const decelApFloor = input.bezier ? 0.42 : 0.6;
      if (remaining <= minStop * decelFactor + 0.06) {
        const segment = solveDecel(v, a, remaining, limits, jerkCap);
        // Ap 过小 = 长尾爬行（近距离像等待），推迟触发；
        // remaining 已贴近最小停车距离时必须接受。
        if (segment && (segment.ap >= limits.maxAccel * decelApFloor
          || remaining <= minStop * 1.6 + 0.03)) {
          decel = { segment, t0: t, d0: d, target };
        }
      }
    }

    if (decel) {
      const tau = t + SIM_DT - decel.t0;
      if (tau >= decel.segment.duration) {
        t = decel.t0 + decel.segment.duration;
        d = decel.target;
        v = 0;
        a = 0;
        samples.push({ t, d, speed: v, accel: a, targetSpeed: targetSpeedAt(d) });
        decel = null;
        stopIndex += 1;
        if (stopIndex >= stops.length) break;
        continue;
      }
      const state = decel.segment.evalAt(tau);
      t += SIM_DT;
      d = decel.d0 + state.distance;
      v = state.speed;
      a = state.accel;
      peakSpeed = Math.max(peakSpeed, v);
      samples.push({ t, d, speed: v, accel: a, targetSpeed: targetSpeedAt(d) });
      continue;
    }

    if (remaining < 0.02 && v < 0.25) {
      // 末端爬行守卫：解析段未触发时直接精确落位（速度阶跃 ≤0.25
      // 只可能出现在改道异常态，正常航段由解析减速段收尾）。
      t += SIM_DT;
      d = target;
      v = 0;
      a = 0;
      samples.push({ t, d, speed: v, accel: a, targetSpeed: targetSpeedAt(d) });
      stopIndex += 1;
      if (stopIndex >= stops.length) break;
      continue;
    }

    // 速度上限追踪（前馈斜率 + 反馈），预算动态扣减。
    const kappa = allowance.curvatureAt(d);
    const kappaRate = allowance.curvatureRateAt(d);
    const lateralAccel = v * v * kappa;
    const accelCap = Math.min(
      limits.maxAccel,
      Math.sqrt(Math.max(4, limits.maxAccelVector ** 2 - lateralAccel ** 2)),
    );
    const lateralJerk = Math.abs(2 * v * a * kappa + v ** 3 * kappaRate);
    const jerkCap = clamp(
      Math.sqrt(Math.max(36, limits.maxJerkVector ** 2 - lateralJerk ** 2)),
      6,
      limits.maxJerk,
    );
    // jerk 向量 Frenet 分解：切向分量 = j_tan − v³κ²（向心加速度
    // 随切向旋转），法向分量 = 2vκa + v³κ′。预算按此扣减。
    const rotationJerk = v ** 3 * kappa * kappa;
    // G17 贝塞尔目标在出发点/速度门处为门速（静止出发为 0），
    // 只看当前点会死锁在原地（目标 0 → 不加速）；前视一段
    // 距离取钟形上升段目标，出发即动。旧剖面保持原前视口径。
    const lookahead = input.bezier
      ? clamp(v * 0.18, 0.9, 3.0)
      : v * 0.18;
    const vAllow = allowance.at(d + lookahead);
    // G17 追踪增益更高：紧跟贝塞尔钟形（峰值对比不被追踪滞后
    // 削平），加速度/jerk 仍由预算封顶，不产生顿挫。
    const gain = input.bezier
      ? (vAllow < v ? 3.4 : 2.6)
      : (vAllow < v ? 2.6 : 1.5);
    let aDesired = gain * (vAllow - v) + 0.35 * v * allowance.slopeAt(d);
    aDesired = clamp(aDesired, -accelCap, accelCap);
    a += clamp(
      aDesired - a,
      Math.max(-limits.maxJerk, rotationJerk - jerkCap) * SIM_DT,
      Math.min(limits.maxJerk, rotationJerk + jerkCap) * SIM_DT,
    );
    v = Math.max(0, v + a * SIM_DT);
    d += v * SIM_DT;
    t += SIM_DT;
    peakSpeed = Math.max(peakSpeed, v);
    if (d >= route.length) {
      d = route.length;
      samples.push({ t, d, speed: v, accel: a, targetSpeed: targetSpeedAt(d) });
      break;
    }
    samples.push({ t, d, speed: v, accel: a, targetSpeed: targetSpeedAt(d) });
  }

  return {
    samples,
    duration: t,
    peakSpeed,
    allowance,
    bezier: bezierShape && bezierSegments
      ? {
        shape: bezierShape,
        segments: bezierSegments,
        metrics: bezierShapeMetrics(bezierShape),
      }
      : null,
  };
}

// ——— 观察方向模拟 ———

function simulateOrientation(
  input: FlightPlanInput,
  linear: LinearSample[],
  duration: number,
  biasScale: number,
  limits: CameraCoreLimits,
): {
  quaternions: Quaternion[];
  omegas: Vector3[];
  alphas: Vector3[];
  settleSeconds: number;
  peakOmega: number;
  peakAlpha: number;
  arrivalAngleError: number;
} {
  const { route } = input;
  const startForward = forwardOf(input.startQuaternion, new Vector3());
  const endForward = forwardOf(input.endQuaternion, new Vector3());

  const linearAt = (time: number): LinearSample => {
    if (time <= 0) return linear[0]!;
    if (time >= duration) return linear[linear.length - 1]!;
    const index = Math.min(linear.length - 2, Math.floor(time / SIM_DT));
    const a = linear[index]!;
    const b = linear[index + 1]!;
    const span = Math.max(1e-9, b.t - a.t);
    const u = clamp((time - a.t) / span, 0, 1);
    const u2 = u * u;
    const u3 = u2 * u;
    return {
      t: time,
      d: a.d * (2 * u3 - 3 * u2 + 1) + a.speed * span * (u3 - 2 * u2 + u)
        + b.d * (-2 * u3 + 3 * u2) + b.speed * span * (u3 - u2),
      speed: a.speed + (b.speed - a.speed) * u,
      accel: a.accel + (b.accel - a.accel) * u,
      targetSpeed: a.targetSpeed + (b.targetSpeed - a.targetSpeed) * u,
    };
  };

  /**
   * 期望前方向：直达转头 + 前视偏向 + 星吸引，端点精确。
   * G12 转头进度 = 时间 smootherstep；G13（lookDistanceWeight>0）
   * 转头进度 = 时间/距离混合进度再 smootherstep——位移起步慢时
   * 转头同步慢，巡航加速时边飞边转，点击瞬间不先瞄向目标。
   */
  const desiredForward = (time: number, out: Vector3): Vector3 => {
    const tau = duration > 0 ? clamp(time / duration, 0, 1) : 1;
    const { d } = linearAt(time);
    const distanceWeight = clamp(input.lookDistanceWeight ?? 0, 0, 1);
    const progress = distanceWeight > 0 && route.length > 1e-9
      ? (1 - distanceWeight) * tau + distanceWeight * clamp(d / route.length, 0, 1)
      : tau;
    const exponent = input.lookProgressExponent ?? 1;
    const shaped = exponent === 1 ? progress : Math.pow(progress, exponent);
    const direct = nlerpDirection(
      startForward, endForward, smootherstep(shaped), new Vector3(),
    );
    if (input.lookAheadRoute) {
      // G18 路线前视：前视距离随路线长度缩放（短段 6u、长段
      // 上限 14u，约 1.5–2.5s 提前量）；前视点取路线前方点，
      // 接近终点时自然收敛到停靠位方向，再由 endBlend 转入
      // 抵达构图视线（看星）。权重窗两端导数归零（smootherstep），
      // 出发不突然瞄向、抵达不末端补转。
      if (tau <= 0) return out.copy(startForward);
      if (tau >= 1) return out.copy(endForward);
      const lookahead = clamp(route.length * 0.18, 5, 11);
      // 前视方向取前方半个前视距离处的路线切向：弦方向在
      // 交叉帽内会奇异快速翻转（实测期望角速度峰值 77°/s），
      // 切向旋转率 = v·κ 均匀有界，且视觉中心仍在路线前方。
      const aheadDir = route.tangentAt(
        Math.min(route.length, d + lookahead * 0.5),
        new Vector3(),
      ).normalize();
      // 单层混合：直达转头（start→end 单调 slerp）与路线
      // 前方切向按 sin 窗混合，两端归零精确。权重按航段长度
      // 自适应：短段直达转头本就贴切向，权重小（0.3）避免
      // 末段追赶不收敛；长回程权重升到 0.65，把视觉中心
      // 拉到路线前方。长航段若锚定出发视线，视线会整段
      // 滞后切向约 75°（实测），直达锚定随进度自然推进。
      const aheadBase = 0.3 + 0.35 * Math.min(1, Math.max(0, (route.length - 15) / 50));
      const aheadWeight = aheadBase * Math.sin(Math.PI * tau) ** 2;
      return nlerpDirection(direct, aheadDir, aheadWeight, out);
    }
    if (biasScale <= 0 || tau <= 0 || tau >= 1) return out.copy(direct);
    const frame = route.frameAt(d);
    // 偏向目标与直达方向近反向时 slerp 小权重也会剧烈摆动，
    // 夹角 >~100° 平滑淡出偏向（实测 159° 转头航段 ω 尖峰 77°/s）。
    const fade = (target: Vector3): number => smootherstep((2.25 - direct.angleTo(target)) / 0.55);
    // G13 偏向在出发段淡入，避免点击瞬间方向场先被前视/星吸引拽走。
    const biasFadeIn = (input.lookDistanceWeight ?? 0) > 0
      ? smootherstep(tau / (input.lookBiasFadeTau ?? 0.3))
      : 1;
    const aheadWeight = 0.12 * biasScale * biasFadeIn
      * Math.sin(Math.PI * tau) ** 2 * fade(frame.tangent);
    const blended = nlerpDirection(direct, frame.tangent, aheadWeight, new Vector3());
    const position = frame.position;
    const starDirection = input.targetStar.clone().sub(position);
    if (starDirection.lengthSq() < 1e-9) return out.copy(blended);
    starDirection.normalize();
    const starWeight = 0.3 * biasScale * biasFadeIn
      * smootherstep((tau - 0.32) / 0.46)
      * (1 - smootherstep((tau - 0.88) / 0.12))
      * fade(starDirection);
    return nlerpDirection(blended, starDirection, starWeight, out);
  };


  const q = input.startQuaternion.clone();
  const omega = input.initialAngularVelocity.clone();
  const alpha = input.initialAngularAccel.clone();
  clampVectorMagnitude(alpha, limits.maxAngularAccel);

  const quaternions: Quaternion[] = [q.clone()];
  const omegas: Vector3[] = [omega.clone()];
  const alphas: Vector3[] = [alpha.clone()];
  let peakOmega = omega.length();
  let peakAlpha = alpha.length();
  let arrivalAngleError = 0;
  let settleSeconds = 0;

  // G18 前视方向场转头量大，追踪带宽略降抑制角速度过冲；
  // 角加速度/jerk 仍由 softClamp 与限速封顶。
  const omegaN = input.lookAheadRoute ? 3.4 : 3.8;
  const kp = omegaN * omegaN;
  const kd = 2 * omegaN;
  const totalSteps = Math.ceil((duration + 1.5) / SIM_DT);

  // 期望四元数表预计算一次；前馈角速度/角加速度由表中心差分
  // （±2 步平滑），避免每步重复求值方向场。
  // 期望四元数表：up 沿期望前方向平行传输（投影搬运），不用逐帧
  // 世界 up 基——直达转头接近 180° 时前方向过竖直，世界 up 基
  // 退化翻滚（实测 ω 尖峰 78°/s）。终点滚转差摊满全程校正，
  // 两端与起终四元数精确一致。
  const desiredTable: Quaternion[] = [];
  {
    const forwards: Vector3[] = [];
    for (let step = 0; step <= totalSteps; step += 1) {
      const time = Math.min(step * SIM_DT, duration);
      forwards.push(time <= 0
        ? startForward.clone()
        : time >= duration
          ? endForward.clone()
          : desiredForward(time, new Vector3()));
    }
    const ups: Vector3[] = [];
    let up = new Vector3(0, 1, 0).applyQuaternion(input.startQuaternion).normalize();
    for (let step = 0; step <= totalSteps; step += 1) {
      const forward = forwards[step]!;
      up = up.clone().addScaledVector(forward, -up.dot(forward));
      if (up.lengthSq() < 1e-10) {
        up = new Vector3(1, 0, 0).addScaledVector(forward, -forward.x);
        if (up.lengthSq() < 1e-10) up.set(0, 0, 1).addScaledVector(forward, -forward.z);
      }
      up.normalize();
      ups.push(up.clone());
    }
    const transportedEnd = basisQuaternion(endForward, new Quaternion(), ups[totalSteps]!);
    const rollError = quaternionLog(
      input.endQuaternion.clone().multiply(transportedEnd.invert()),
      new Vector3(),
    ).dot(endForward);
    for (let step = 0; step <= totalSteps; step += 1) {
      const tau = duration > 0 ? clamp((step * SIM_DT) / duration, 0, 1) : 1;
      const correction = new Quaternion().setFromAxisAngle(
        forwards[step]!,
        rollError * smootherstep(tau),
      );
      desiredTable.push(
        correction.multiply(basisQuaternion(forwards[step]!, new Quaternion(), ups[step]!)),
      );
    }
    desiredTable[0] = input.startQuaternion.clone();
  }
  const feedforwardTable: Vector3[] = [];
  for (let step = 0; step <= totalSteps; step += 1) {
    const lo = Math.max(0, step - 2);
    const hi = Math.min(totalSteps, step + 2);
    feedforwardTable.push(hi === lo
      ? new Vector3()
      : quaternionLog(
        desiredTable[hi]!.clone().multiply(desiredTable[lo]!.clone().invert()),
        new Vector3(),
      ).divideScalar((hi - lo) * SIM_DT));
  }
  const feedforwardAt = (step: number): Vector3 => feedforwardTable[step]!;

  for (let step = 1; step <= totalSteps; step += 1) {
    const time = step * SIM_DT;
    const desired = desiredTable[step]!.clone();
    const feedforward = feedforwardAt(step);
    const alphaFeedforward = feedforwardAt(Math.min(totalSteps, step + 2)).clone()
      .sub(feedforwardAt(Math.max(0, step - 2)))
      .divideScalar(4 * SIM_DT)
      .multiplyScalar(1.0);
    clampVectorMagnitude(alphaFeedforward, limits.maxAngularAccel * 0.5);

    const error = quaternionLog(desired.multiply(q.clone().invert()), new Vector3());
    const alphaDesired = error.multiplyScalar(kp)
      .addScaledVector(feedforward.clone().sub(omega), kd)
      .add(alphaFeedforward);
    softClampVector(alphaDesired, limits.maxAngularAccel);
    const deltaAlpha = alphaDesired.sub(alpha);
    clampVectorMagnitude(deltaAlpha, limits.maxAngularJerk * SIM_DT);
    alpha.add(deltaAlpha);
    omega.addScaledVector(alpha, SIM_DT);
    q.premultiply(quaternionExp(omega.clone().multiplyScalar(SIM_DT), new Quaternion()))
      .normalize();
    peakOmega = Math.max(peakOmega, omega.length());
    peakAlpha = Math.max(peakAlpha, alpha.length());
    quaternions.push(q.clone());
    omegas.push(omega.clone());
    alphas.push(alpha.clone());

    if (Math.abs(time - duration) < SIM_DT / 2) {
      arrivalAngleError = q.angleTo(input.endQuaternion);
    }
    if (time >= duration) {
      settleSeconds = time - duration;
      const angleError = q.angleTo(input.endQuaternion);
      // 严格收敛才截断：ω/α 残差足够小，截断阶跃不放大角 jerk。
      if ((angleError < 0.002 && omega.length() < 0.0012 && alpha.length() < 0.012)
        || settleSeconds > 1.5) {
        break;
      }
    }
  }

  return {
    quaternions,
    omegas,
    alphas,
    settleSeconds,
    peakOmega,
    peakAlpha,
    arrivalAngleError,
  };
}

/** 速度曲线降采样到 ≤161 点（调试可视化/导出，不丢峰值形状）。 */
function downsampleSpeedCurve(
  samples: readonly LinearSample[],
): FlightPlan['speedCurve'] {
  if (samples.length <= 161) {
    return samples.map((sample) => ({
      t: sample.t,
      distance: sample.d,
      speed: sample.speed,
      targetSpeed: sample.targetSpeed,
    }));
  }
  const curve: Array<{
    t: number;
    distance: number;
    speed: number;
    targetSpeed: number;
  }> = [];
  for (let i = 0; i <= 160; i += 1) {
    const sample = samples[Math.round((i / 160) * (samples.length - 1))]!;
    curve.push({
      t: sample.t,
      distance: sample.d,
      speed: sample.speed,
      targetSpeed: sample.targetSpeed,
    });
  }
  return curve;
}

export function planFlight(input: FlightPlanInput): FlightPlan {
  const { route, limits } = input;
  if (route.length < 1e-6) {
    const sample: FlightSample = {
      t: 0,
      d: 0,
      speed: 0,
      accel: 0,
      position: route.positionAt(0, new Vector3()),
      quaternion: input.endQuaternion.clone(),
      angularVelocity: new Vector3(),
      angularAccel: new Vector3(),
      curvature: route.curvatureAt(0),
    };
    return {
      route,
      duration: 0,
      settleSeconds: 0,
      timeScale: 1,
      biasScale: 1,
      peakSpeed: 0,
      speedCurve: [{ t: 0, distance: 0, speed: 0, targetSpeed: 0 }],
      bezier: null,
      peakOmega: 0,
      arrivalAngleError: 0,
      samples: [sample],
      poseAt: (_elapsed, position, quaternion) => {
        position.copy(sample.position);
        quaternion.copy(sample.quaternion);
      },
      stateAt: () => ({
        distance: 0,
        speed: 0,
        accel: 0,
        angularVelocity: new Vector3(),
        angularAccel: new Vector3(),
        progress: 1,
      }),
      forwardAtDistance: (_d, out) => forwardOf(input.endQuaternion, out),
    };
  }

  // 线运动先行定总时长，观察方向在时间域摊满；装不进时降偏向/拉伸。
  let timeScale = 1;
  let biasScale = input.lookBiasScale ?? 1;
  let linearResult = simulateLinear(input, limits);
  let orientation = simulateOrientation(
    input, linearResult.samples, linearResult.duration, biasScale, limits,
  );
  // G18 前视模式不做时间拉伸：拉伸把相邻反向拖到 12–18s、
  // 长航段拖到 28s（实测），正是用户否决的等待感；角速度
  // 峰值与 settle 尾巴如实量测报告（U 弯转头 inherent，
  // settle 在点亮/终局停留期内收敛）。其余候选拉伸不变。
  for (let attempt = 0; attempt < (input.lookAheadRoute ? 0 : 6); attempt += 1) {
    // G13 settle 尾巴更严：抵达后停住等朝向收敛就是「等一会」。
    const settleBudget = (input.lookDistanceWeight ?? 0) > 0 ? 0.32 : 0.55;
    const needsFix = orientation.settleSeconds > settleBudget
      || orientation.peakOmega > limits.maxAngularSpeed * 0.9
      || orientation.peakAlpha > limits.maxAngularAccel * 1.05
      || orientation.arrivalAngleError > 0.02;
    if (!needsFix) break;
    if (biasScale > 0.3 && !input.lookAheadRoute) {
      biasScale *= 0.5;
    } else {
      // G18 前视方向场不吃 biasScale，降偏向无意义；拉伸步长
      // 细化到 1.08，避免一次拉过头把航段拖长。
      timeScale *= input.lookAheadRoute ? 1.08 : 1.14;
      const scaledLimits = {
        ...limits,
        cruiseSpeed: limits.cruiseSpeed / timeScale,
        maxAccel: limits.maxAccel / (timeScale * timeScale),
        maxJerk: limits.maxJerk / (timeScale ** 3),
        maxLateralAccel: limits.maxLateralAccel / (timeScale * timeScale),
        maxAccelVector: limits.maxAccelVector / (timeScale * timeScale),
        maxJerkVector: limits.maxJerkVector / (timeScale ** 3),
        maxTangentRate: limits.maxTangentRate / timeScale,
      };
      linearResult = simulateLinear(
        { ...input, initialSpeed: input.initialSpeed / timeScale, initialAccel: input.initialAccel / (timeScale * timeScale) },
        scaledLimits,
      );
    }
    orientation = simulateOrientation(
      input, linearResult.samples, linearResult.duration, biasScale, limits,
    );
  }

  // G18 前视 settle 尾巴截断：视线收敛尾巴最长计入 0.6s
  // （点亮动画期内），不让抵达事件等头完全静止；截断时
  // 朝向残差如实保留在末样本，下一段从真实朝向出发。
  const duration = linearResult.duration
    + (input.lookAheadRoute
      ? Math.min(orientation.settleSeconds, 0.6)
      : orientation.settleSeconds);
  const samples: FlightSample[] = [];
  const totalSteps = Math.max(
    linearResult.samples.length,
    orientation.quaternions.length,
  );
  for (let i = 0; i < totalSteps; i += 1) {
    const linear = linearResult.samples[Math.min(i, linearResult.samples.length - 1)]!;
    const t = i * SIM_DT;
    const d = t >= linearResult.duration ? route.length : linear.d;
    samples.push({
      t: Math.min(t, duration),
      d,
      speed: t >= linearResult.duration ? 0 : linear.speed,
      accel: t >= linearResult.duration ? 0 : linear.accel,
      position: route.positionAt(d, new Vector3()),
      quaternion: orientation.quaternions[Math.min(i, orientation.quaternions.length - 1)]!.clone(),
      angularVelocity: orientation.omegas[Math.min(i, orientation.omegas.length - 1)]!.clone(),
      angularAccel: orientation.alphas[Math.min(i, orientation.alphas.length - 1)]!.clone(),
      curvature: linearResult.allowance.curvatureAt(d),
    });
    if (t >= duration) break;
  }
  // 末样本精确落位（位置构造性精确；朝向残差如实保留不硬钉）。
  const last = samples[samples.length - 1]!;
  last.t = duration;
  last.d = route.length;
  last.speed = 0;
  last.accel = 0;
  last.position.copy(route.positionAt(route.length, new Vector3()));

  const sampleAt = (elapsed: number): { a: FlightSample; b: FlightSample; u: number } => {
    const clamped = clamp(elapsed, 0, duration);
    let low = 0;
    let high = samples.length - 1;
    while (low < high - 1) {
      const mid = (low + high) >> 1;
      if (samples[mid]!.t < clamped) low = mid;
      else high = mid;
    }
    const a = samples[low]!;
    const b = samples[Math.min(high, samples.length - 1)]!;
    const span = Math.max(1e-9, b.t - a.t);
    return { a, b, u: clamp((clamped - a.t) / span, 0, 1) };
  };

  const startForward = forwardOf(input.startQuaternion, new Vector3());
  const endForward = forwardOf(input.endQuaternion, new Vector3());

  return {
    route,
    duration,
    settleSeconds: orientation.settleSeconds,
    timeScale,
    biasScale,
    peakSpeed: linearResult.peakSpeed,
    speedCurve: downsampleSpeedCurve(linearResult.samples),
    bezier: linearResult.bezier,
    peakOmega: orientation.peakOmega,
    arrivalAngleError: orientation.arrivalAngleError,
    samples,
    poseAt: (elapsed, position, quaternion) => {
      if (elapsed <= 0) {
        position.copy(samples[0]!.position);
        quaternion.copy(samples[0]!.quaternion);
        return;
      }
      if (elapsed >= duration) {
        position.copy(last.position);
        quaternion.copy(last.quaternion);
        return;
      }
      const { a, b, u } = sampleAt(elapsed);
      const dt = Math.max(1e-9, b.t - a.t);
      // 五次 Hermite（d/速度/加速度端点匹配）使交付位置 C2，
      // 三次插值的加速度结点跳变会放大 jerk 有限差分。
      const u2 = u * u;
      const u3 = u2 * u;
      const u4 = u3 * u;
      const u5 = u4 * u;
      const d = a.d * (1 - 10 * u3 + 15 * u4 - 6 * u5)
        + b.d * (10 * u3 - 15 * u4 + 6 * u5)
        + a.speed * dt * (u - 6 * u3 + 8 * u4 - 3 * u5)
        + b.speed * dt * (-4 * u3 + 7 * u4 - 3 * u5)
        + a.accel * dt * dt * (0.5 * u2 - 1.5 * u3 + 1.5 * u4 - 0.5 * u5)
        + b.accel * dt * dt * (0.5 * u3 - u4 + 0.5 * u5);
      route.positionAt(clamp(d, 0, route.length), position);
      quaternion.copy(a.quaternion).slerp(b.quaternion, u);
    },
    stateAt: (elapsed) => {
      const { a, b, u } = sampleAt(elapsed);
      return {
        distance: a.d + (b.d - a.d) * u,
        speed: a.speed + (b.speed - a.speed) * u,
        accel: a.accel + (b.accel - a.accel) * u,
        angularVelocity: a.angularVelocity.clone().lerp(b.angularVelocity, u),
        angularAccel: a.angularAccel.clone().lerp(b.angularAccel, u),
        progress: duration > 0 ? clamp(elapsed / duration, 0, 1) : 1,
      };
    },
    forwardAtDistance: (distance, out) => nlerpDirection(
      startForward,
      endForward,
      smootherstep(route.length > 0 ? distance / route.length : 1),
      out,
    ),
  };
}
