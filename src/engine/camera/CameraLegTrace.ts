import { Vector3, type Quaternion } from 'three';

import { clamp } from '../math/easing';
import { forwardOf, lookRotation } from '../math/vector';
import type { OrbitLeg, OrbitPlan } from '../orbit/OrbitPlan';
import { OrbitSampler } from '../orbit/OrbitSampler';
import { CAMERA_TUNING, type CameraTuning } from './CameraConfig';
import { CameraMotion } from './CameraMotion';
import { positionProgress, type SpeedProfile } from './CameraSpeedProfile';
import { resolveLookAhead } from './CameraLookAhead';
import { angleBetweenDirections, rotationBetween } from './CameraTelemetry';

/**
 * 单段飞行的**可复现轨迹量测**。
 *
 * 为什么要有这个模块：M01 的验收数字全部来自「打开浏览器、点一下、逐帧采样」，
 * 那种做法能证明产品真的这样跑，但没法回答「换一条路线会怎样」「把时长改长
 * 0.3 秒会怎样」——每改一次都要重新录一遍，且两次采样不可能逐帧对齐。
 *
 * 这里用**同一个控制器**（`CameraMotion` + `OrbitSampler`）在 Node 里把一段飞行
 * 跑一遍，于是：
 * - 与产品同源：位置来自同一个采样器，朝向来自同一个求解器，时长来自同一份预算；
 * - 与浏览器无关：给定 `fps` 就得到唯一一条轨迹，30 / 60 / 120 可逐项对照；
 * - 可以问「如果」：换 tuning、换腿、换轨迹映射，都只是换个入参。
 *
 * 它不参与渲染，也不被应用代码 import —— 只给测试、探针与证据脚本用。
 */

/** 视线误差超过这个角度就算「看着别处」（度）。验收判据之一。 */
export const LOOK_ERROR_BUDGET_DEG = 40;

/** 曲率采样时用于有限差分的弧长步长（世界单位）。 */
const CURVATURE_STEP = 0.05;

const scratchA = new Vector3();
const scratchB = new Vector3();

export type LegGeometryPoint = {
  /** 段内位置进度 0→1（几何量，与时间无关）。 */
  s: number;
  /** 整条轨道的等弧长参数。 */
  u: number | null;
  /** 本点曲率（1 / 世界单位）；入场段恒为 0。 */
  curvature: number;
  /** 曲率半径（世界单位）；直线段为 `Infinity`。 */
  radius: number;
  /** 沿 u 增大方向的切向。 */
  tangent: [number, number, number];
  /** 本段实际前进方向（反向段已取负）。 */
  travel: [number, number, number];
  /** 相邻采样点之间切向转过的角度（度）——急弯在这里会出现尖峰。 */
  stepTurnDeg: number;
};

export type LegTraceFrame = {
  /** 引擎时间（秒）。 */
  t: number;
  /** 线性进度（时间进度）。 */
  raw: number;
  /** 位置进度（缓动后的 s）。 */
  eased: number;
  u: number | null;
  /** 摄像机位置。 */
  position: [number, number, number];
  /** 本帧轨道点（可见星轨上的点）。 */
  railPoint: [number, number, number];
  /** 本帧前视目标。 */
  lookTarget: [number, number, number];
  /** 视线误差：真实朝向 vs 前视目标（度）。 */
  lookErrorDeg: number;
  /** 航向误差：真实朝向 vs 前进方向（度）。 */
  headingErrorDeg: number;
  /** 本帧真实角速度（度 / 秒）。 */
  angularSpeedDeg: number;
  /**
   * 几何要求的角速度（度 / 秒）：把**理想轨迹**（不做阻尼、不限速）
   * 在 t 与 t+h 处的视线方向各算一次再相减。它与 `angularSpeedDeg` 之差
   * 就是控制器「跟不上」的量。
   */
  requiredRateDeg: number;
  /** 曲率（1 / 世界单位）。 */
  curvature: number;
  /** 本帧瞬时速度（世界单位 / 秒）。 */
  speed: number;
  /**
   * 本帧是否落在**巡航窗口**内（两端融合之外）。
   *
   * 每帧自己记，而不是事后按整段的窗口去切：分段穿越（方案 C）里每段各有
   * 自己的窗口，用第一段的窗口去切后几段会把融合段算成巡航，误差直接翻倍。
   */
  cruise: boolean;
};

export type LegTraceSummary = {
  /** 实际时长（秒，引擎时间）。 */
  duration: number;
  /** 几何算出来的基础时长。 */
  baseDuration: number;
  /** 是否撞到「因转身延长时长」的上限。 */
  capped: boolean;
  /** 出发 / 抵达融合窗口（进度）。 */
  introEnd: number;
  outroStart: number;
  /** 全段视线误差。 */
  maxLookErrorDeg: number;
  meanLookErrorDeg: number;
  /** 巡航窗口内（两端融合之外）的视线误差。 */
  maxLookErrorCruiseDeg: number;
  meanLookErrorCruiseDeg: number;
  /** 视线误差 > 40° 的累计时长与最长连续时长（秒，全段）。 */
  overBudgetSec: number;
  maxSustainedOverBudgetSec: number;
  /** 同上，但只统计巡航窗口：两端融合本来就在转身，不算「跟丢」。 */
  overBudgetCruiseSec: number;
  maxSustainedOverBudgetCruiseSec: number;
  /** 全段真实角速度峰值（度 / 秒）。 */
  maxAngularSpeedDeg: number;
  /** 全段几何要求角速度峰值（度 / 秒）。 */
  maxRequiredRateDeg: number;
  /** 巡航窗口内航向误差峰 / 均值（度）。 */
  maxHeadingErrorCruiseDeg: number;
  meanHeadingErrorCruiseDeg: number;
  /** 相邻帧转角的最大值（度）：对照「一帧最多能转多少」看有没有突变。 */
  maxFrameStepDeg: number;
  /** 瞬时速度峰值（世界单位 / 秒）。 */
  maxSpeed: number;
  /** 相邻帧速度变化率峰值（世界单位 / 秒²）：判「有没有顿挫」。 */
  maxSpeedStep: number;
  /** 抵达那一帧的对齐幅度（度）。 */
  arrivalSnapDeg: number;
  /** 曲率峰值（1 / 世界单位）与半径最小值（世界单位）。 */
  maxCurvature: number;
  minRadius: number;
  /** 采样帧数。 */
  frames: number;
};

export type LegTrace = {
  summary: LegTraceSummary;
  frames: LegTraceFrame[];
  /** 几何采样（默认 1200 点，与时间无关）。 */
  geometry: LegGeometryPoint[];
};

export type LegTraceOptions = {
  /** 采样帧率，决定「一帧能转多少」。默认 60。 */
  fps?: number;
  tuning?: CameraTuning;
  /** 起始位姿；省略时取本段起点的停靠位（与舞台的「上一颗星」一致）。 */
  startPosition?: Vector3;
  startQuaternion?: Quaternion;
  /** 抵达构图的视线偏移；默认桌面偏移（与舞台一致）。 */
  lookOffset?: readonly [number, number, number];
  /** 几何采样点数。 */
  geometryPoints?: number;
  /** 曲率自适应速度增益（方案 A）。0 = 等速缓动。 */
  speedShaping?: number;
  /** 帧数上限，防止死循环。 */
  maxFrames?: number;
};

/** 抵达构图的视线落点：轨道点 + 构图偏移（与 `StarfieldStage.lookAtFor` 同一口径）。 */
export function endLookAtFor(
  railPoint: Vector3,
  tuning: CameraTuning = CAMERA_TUNING,
  offset: readonly [number, number, number] = tuning.desktopLookOffset,
): Vector3 {
  return railPoint.clone().add(new Vector3(offset[0], offset[1], offset[2]));
}

/** 某个节点正向抵达时的位姿（不含 CameraRig 的呼吸）：本段飞行的默认起点。 */
export function arrivalPoseAt(
  plan: OrbitPlan,
  nodeId: string,
  tuning: CameraTuning = CAMERA_TUNING,
  offset: readonly [number, number, number] = tuning.desktopLookOffset,
): { position: Vector3; quaternion: Quaternion } | null {
  const stance = plan.stances.get(nodeId);

  if (!stance) {
    return null;
  }

  const position = stance.position.clone();
  const direction = endLookAtFor(stance.lookAt, tuning, offset).sub(position).normalize();

  return { position, quaternion: lookRotation(position, direction) };
}

/**
 * 沿一段飞行取几何量（曲率、切向、前进方向）。
 *
 * 曲率用**相邻切向的夹角 ÷ 弧长**算，不用「三个控制点的夹角」——后者是
 * 节点间的直线夹角，与 centripetal Catmull-Rom 的实际弯曲完全不是一回事
 * （实测某段直线夹角 12°，曲线上却有 0.12 的曲率集中）。
 */
export function sampleLegGeometry(
  sampler: OrbitSampler,
  leg: OrbitLeg,
  count = 1200,
): LegGeometryPoint[] {
  const points: LegGeometryPoint[] = [];
  const steps = Math.max(2, count);
  const total = Math.max(1e-9, sampler.totalLength);
  let previousTangent: Vector3 | null = null;

  for (let index = 0; index <= steps; index += 1) {
    const s = index / steps;
    const sample = sampler.sample(leg, s);
    const u = sample.u;
    const tangent = sample.tangent.clone();
    const travel = leg.kind === 'rail' && leg.backward ? tangent.clone().negate() : tangent.clone();

    let curvature = 0;

    if (u !== null) {
      const du = CURVATURE_STEP / total;
      const low = clamp(u - du, 0, 1);
      const high = clamp(u + du, 0, 1);
      sampler.tangentAt(low, scratchA);
      sampler.tangentAt(high, scratchB);
      const arc = Math.abs(high - low) * total;
      curvature = arc > 1e-9 ? angleBetweenDirections(scratchA, scratchB) / arc : 0;
    }

    points.push({
      s,
      u,
      curvature,
      radius: curvature > 1e-9 ? 1 / curvature : Number.POSITIVE_INFINITY,
      tangent: [tangent.x, tangent.y, tangent.z],
      travel: [travel.x, travel.y, travel.z],
      stepTurnDeg:
        previousTangent === null ? 0 : (angleBetweenDirections(previousTangent, tangent) * 180) / Math.PI,
    });

    previousTangent = tangent;
  }

  return points;
}

/**
 * 把一段飞行跑一遍，逐帧记录「看了哪、朝了哪、差多少、转多快」。
 *
 * 与产品的唯一差别是**没有 CameraRig 的呼吸与指针视差**：那些是渲染层的
 * 毫米级抖动，量测朝向时应当排除。位置、时长、融合窗口、限速全部同源。
 */
export function traceLeg(
  plan: OrbitPlan,
  leg: OrbitLeg,
  options: LegTraceOptions = {},
): LegTrace {
  return traceLegs(plan, [leg], options);
}

/**
 * 连飞多段（方案 C「分段穿越」）：每段各自算时长与融合窗口，位姿从头接管。
 *
 * 段与段之间**没有停顿**——上一段的末帧就是下一段的首帧，`travelOrbit` 用
 * 当前位姿当起点，所以衔接处不会瞬移。每一段的终点构图是该段目标星，
 * 于是折角变成「转过去看这颗星、再从它转向新航向」，而不是一次 151° 的硬拐。
 */
export function traceLegs(
  plan: OrbitPlan,
  legs: OrbitLeg[],
  options: LegTraceOptions = {},
): LegTrace {
  const fps = options.fps ?? 60;
  const tuning = options.tuning ?? CAMERA_TUNING;
  const offset = options.lookOffset ?? tuning.desktopLookOffset;
  const sampler = new OrbitSampler(plan, tuning);
  const motion = new CameraMotion({ sampler, tuning, speedShaping: options.speedShaping ?? 0 });
  const firstLeg = legs[0]!;

  const start = resolveStart(plan, firstLeg, tuning, offset, options);
  motion.setPose(start.position, start.quaternion, start.u);

  const arrival = sampler.arrivalFrame(firstLeg);
  const endRail = arrival ? arrival.railPoint : sampler.sample(firstLeg, 1).rail;
  const endLookAt = endLookAtFor(endRail, tuning, offset);

  motion.travelOrbit(firstLeg, endLookAt);

  const windows = motion.blendWindows;
  const adjustment = motion.durationAdjustment;
  const frames: LegTraceFrame[] = [];
  const dt = 1 / Math.max(1, fps);
  const maxFrames = options.maxFrames ?? Math.ceil((adjustment.actual + 1) * fps) + 8;

  // 需求角速度用更细的步长算：60fps 的步长会把急弯的峰值抹平
  // （实测峰 2152°/s 在 1/60 步长下只读到 640）。
  const demandStep = 1 / 240;

  let previousQuaternion: Quaternion | null = null;
  let guard = 0;
  let activeLeg: OrbitLeg = firstLeg;

  const push = (t: number, raw: number): void => {
    const position = motion.getPosition();
    const quaternion = motion.getQuaternion();
    const railU = motion.currentRailU;
    const railPoint = new Vector3();
    const hasRail = motion.railPoint(railPoint) !== null;
    const lookTarget = motion.lookAheadTarget.clone();
    const forward = forwardOf(quaternion, new Vector3());
    const travelDirection = motion.travelDirection(new Vector3());

    const lookError = angleBetweenDirections(forward, lookTarget.clone().sub(position).normalize());
    const headingError =
      travelDirection === null ? 0 : angleBetweenDirections(forward, travelDirection);

    const angular =
      previousQuaternion === null ? 0 : rotationBetween(previousQuaternion, quaternion) / dt;
    previousQuaternion = quaternion;

    const activeWindows = motion.blendWindows;

    frames.push({
      t,
      raw,
      eased: easedOf(activeLeg, railU),
      u: railU,
      position: [position.x, position.y, position.z],
      railPoint: hasRail ? [railPoint.x, railPoint.y, railPoint.z] : [position.x, position.y, position.z],
      lookTarget: [lookTarget.x, lookTarget.y, lookTarget.z],
      lookErrorDeg: (lookError * 180) / Math.PI,
      headingErrorDeg: (headingError * 180) / Math.PI,
      angularSpeedDeg: (angular * 180) / Math.PI,
      requiredRateDeg: requiredRateAt(
        sampler,
        activeLeg,
        tuning,
        Math.max(1e-6, activeLeg.duration),
        t + dt * 0.5,
        demandStep,
        motion.activeSpeedProfile,
      ),
      curvature: curvatureAt(sampler, railU),
      speed: motion.currentSpeed,
      cruise: raw > activeWindows.introEnd && raw < activeWindows.outroStart,
    });
  };

  push(0, 0);

  let legIndex = 0;

  while (legIndex < legs.length && guard < maxFrames) {
    while (motion.isTraveling && guard < maxFrames) {
      guard += 1;
      motion.update(dt);
      push(guard * dt, motion.getProgress());
    }

    legIndex += 1;
    const next = legs[legIndex];

    if (!next || guard >= maxFrames) {
      break;
    }

    // 接上下一段：起点就是此刻的位姿（`travelOrbit` 自己取），终点构图换下一颗星。
    activeLeg = next;
    const nextArrival = sampler.arrivalFrame(next);
    const nextRail = nextArrival ? nextArrival.railPoint : sampler.sample(next, 1).rail;
    motion.travelOrbit(next, endLookAtFor(nextRail, tuning, offset));
  }

  const geometry = legs.flatMap((item) =>
    sampleLegGeometry(sampler, item, options.geometryPoints ?? 1200),
  );
  const summary = summarize(frames, geometry, {
    duration: frames.length > 0 ? (frames[frames.length - 1]?.t ?? 0) : adjustment.actual,
    baseDuration: adjustment.base,
    capped: adjustment.capped,
    introEnd: windows.introEnd,
    outroStart: windows.outroStart,
    arrivalSnapDeg: (motion.arrivalSnapAngle * 180) / Math.PI,
    fps,
  });

  return { summary, frames, geometry };
}

function resolveStart(
  plan: OrbitPlan,
  leg: OrbitLeg,
  tuning: CameraTuning,
  offset: readonly [number, number, number],
  options: LegTraceOptions,
): { position: Vector3; quaternion: Quaternion; u: number | null } {
  if (options.startPosition && options.startQuaternion) {
    return {
      position: options.startPosition.clone(),
      quaternion: options.startQuaternion.clone(),
      u: leg.kind === 'rail' ? leg.uFrom : null,
    };
  }

  const pose = arrivalPoseAt(plan, leg.fromId, tuning, offset);

  if (pose) {
    return { ...pose, u: leg.kind === 'rail' ? leg.uFrom : null };
  }

  // 没有「上一颗星」（入场段 / 从任意位置起飞）：沿本段起点朝前看。
  const sample = plan.curve.getPointAt(leg.kind === 'rail' ? leg.uFrom : 0, new Vector3());
  const from = leg.kind === 'entry' ? leg.from.clone() : sample;
  const to = leg.kind === 'entry' ? leg.to.clone() : sample;
  const direction = new Vector3().subVectors(to, from);
  const forward = direction.lengthSq() < 1e-9 ? new Vector3(0, 0, -1) : direction.normalize();

  return {
    position: from,
    quaternion: lookRotation(from, forward),
    u: leg.kind === 'rail' ? leg.uFrom : null,
  };
}

/** 传入的 u 落在本段什么位置（0→1）；入场段没有主轨道参数，返回 NaN。 */
function easedOf(leg: OrbitLeg, u: number | null): number {
  if (u === null || leg.kind !== 'rail') {
    return Number.NaN;
  }
  const low = Math.min(leg.uFrom, leg.uTo);
  const high = Math.max(leg.uFrom, leg.uTo);
  const span = high - low;

  if (span < 1e-9) {
    return 0;
  }

  // 反向段：u 从大到小，进度是 (high - u) / span。
  const value = leg.backward ? (high - u) / span : (u - low) / span;

  return clamp(value, 0, 1);
}

function curvatureAt(sampler: OrbitSampler, u: number | null): number {
  if (u === null) {
    return 0;
  }

  const total = Math.max(1e-9, sampler.totalLength);
  const du = CURVATURE_STEP / total;
  const low = clamp(u - du, 0, 1);
  const high = clamp(u + du, 0, 1);
  const arc = Math.abs(high - low) * total;

  if (arc < 1e-9) {
    return 0;
  }

  sampler.tangentAt(low, scratchA);
  sampler.tangentAt(high, scratchB);

  return angleBetweenDirections(scratchA, scratchB) / arc;
}

/**
 * 时刻 `t` 处「理想轨迹」的视线方向变化率（度 / 秒）。
 *
 * 理想轨迹 = 不做阻尼、不限速，位置就是 `sampler.sample(leg, ease(t))`，
 * 朝向就是「看向本帧前视目标」。这个数回答的是「这条路要求镜头转多快」，
 * 与实际角速度无关；两者之差才是控制器跟不上的量。
 *
 * 用 `demandStep`（默认 1/240 秒）而不是帧步长：60fps 的步长会把急弯的
 * 峰值抹平——实测同一处需求峰在 1/60 步长下只读到 640°/s，在 1/240 下是 2152°/s。
 */
function requiredRateAt(
  sampler: OrbitSampler,
  leg: OrbitLeg,
  tuning: CameraTuning,
  duration: number,
  t: number,
  demandStep: number,
  profile: SpeedProfile | null,
): number {
  const before = idealLookDirection(sampler, leg, tuning, duration, t, profile);
  const after = idealLookDirection(sampler, leg, tuning, duration, t + demandStep, profile);

  if (before === null || after === null) {
    return 0;
  }

  return (angleBetweenDirections(before, after) * 180) / Math.PI / demandStep;
}

/**
 * 理想轨迹在 `t` 时刻的视线方向（单位向量）。
 *
 * 位置取自采样器、前视目标取自同一个 `resolveLookAhead`，所以这里量到的
 * 就是「几何要求」，不掺任何控制器的滞后。
 */
function idealLookDirection(
  sampler: OrbitSampler,
  leg: OrbitLeg,
  tuning: CameraTuning,
  duration: number,
  t: number,
  profile: SpeedProfile | null,
): Vector3 | null {
  const clamped = clamp(t, 0, Math.max(1e-9, duration));
  const raw = clamped / Math.max(1e-9, duration);
  const eased = positionProgress(profile, raw);
  const sample = sampler.sample(leg, eased);
  const position = sample.position.clone();

  // 速度用同一段轨迹的有限差分：前视距离依赖它，别处给不出更准的值。
  const probeRaw = clamp(raw + 1e-3, 0, 1);
  const probe = sampler.sample(leg, positionProgress(profile, probeRaw));
  const probeSeconds = Math.max(1e-6, (probeRaw - raw) * duration);
  const speed = position.distanceTo(probe.position) / probeSeconds;

  const look = resolveLookAhead(sampler, leg, position, sample.u, speed, tuning);
  const direction = new Vector3().subVectors(look.target, position);

  return direction.lengthSq() < 1e-12 ? null : direction.normalize();
}

function summarize(
  frames: LegTraceFrame[],
  geometry: LegGeometryPoint[],
  meta: {
    duration: number;
    baseDuration: number;
    capped: boolean;
    introEnd: number;
    outroStart: number;
    arrivalSnapDeg: number;
    fps: number;
  },
): LegTraceSummary {
  const dt = 1 / Math.max(1, meta.fps);
  let maxLook = 0;
  let sumLook = 0;
  let cruiseMax = 0;
  let cruiseSum = 0;
  let cruiseCount = 0;
  let headingMax = 0;
  let headingSum = 0;
  let headingCount = 0;
  let overBudget = 0;
  let runOver = 0;
  let maxRunOver = 0;
  let overBudgetCruise = 0;
  let runOverCruise = 0;
  let maxRunOverCruise = 0;
  let maxAngular = 0;
  let maxRequired = 0;
  let maxFrameStep = 0;
  let maxSpeed = 0;
  let maxSpeedStep = 0;
  let previousSpeed = 0;
  let previousForward: Vector3 | null = null;

  for (const frame of frames) {
    if (Number.isFinite(frame.lookErrorDeg)) {
      maxLook = Math.max(maxLook, frame.lookErrorDeg);
      sumLook += frame.lookErrorDeg;

      if (frame.lookErrorDeg > LOOK_ERROR_BUDGET_DEG) {
        overBudget += dt;
        runOver += dt;
        maxRunOver = Math.max(maxRunOver, runOver);
      } else {
        runOver = 0;
      }
    }

    const inCruiseForBudget = frame.cruise;

    if (inCruiseForBudget && Number.isFinite(frame.lookErrorDeg)) {
      if (frame.lookErrorDeg > LOOK_ERROR_BUDGET_DEG) {
        overBudgetCruise += dt;
        runOverCruise += dt;
        maxRunOverCruise = Math.max(maxRunOverCruise, runOverCruise);
      } else {
        runOverCruise = 0;
      }
    }

    if (Number.isFinite(frame.angularSpeedDeg)) {
      maxAngular = Math.max(maxAngular, frame.angularSpeedDeg);
    }

    if (Number.isFinite(frame.requiredRateDeg)) {
      maxRequired = Math.max(maxRequired, frame.requiredRateDeg);
    }

    if (Number.isFinite(frame.speed)) {
      maxSpeed = Math.max(maxSpeed, frame.speed);
      maxSpeedStep = Math.max(maxSpeedStep, Math.abs(frame.speed - previousSpeed) / dt);
      previousSpeed = frame.speed;
    }

    const inCruise = frame.cruise;

    if (inCruise) {
      if (Number.isFinite(frame.lookErrorDeg)) {
        cruiseMax = Math.max(cruiseMax, frame.lookErrorDeg);
        cruiseSum += frame.lookErrorDeg;
        cruiseCount += 1;
      }
      if (Number.isFinite(frame.headingErrorDeg)) {
        headingMax = Math.max(headingMax, frame.headingErrorDeg);
        headingSum += frame.headingErrorDeg;
        headingCount += 1;
      }
    }

    const position = new Vector3(frame.position[0], frame.position[1], frame.position[2]);
    const direction = new Vector3(
      frame.lookTarget[0],
      frame.lookTarget[1],
      frame.lookTarget[2],
    )
      .sub(position)
      .normalize();

    if (previousForward) {
      maxFrameStep = Math.max(
        maxFrameStep,
        (angleBetweenDirections(previousForward, direction) * 180) / Math.PI,
      );
    }
    previousForward = direction;
  }

  let maxCurvature = 0;

  for (const point of geometry) {
    maxCurvature = Math.max(maxCurvature, point.curvature);
  }

  return {
    duration: meta.duration,
    baseDuration: meta.baseDuration,
    capped: meta.capped,
    introEnd: meta.introEnd,
    outroStart: meta.outroStart,
    maxLookErrorDeg: maxLook,
    meanLookErrorDeg: frames.length > 0 ? sumLook / frames.length : 0,
    maxLookErrorCruiseDeg: cruiseMax,
    meanLookErrorCruiseDeg: cruiseCount > 0 ? cruiseSum / cruiseCount : 0,
    overBudgetSec: overBudget,
    maxSustainedOverBudgetSec: maxRunOver,
    overBudgetCruiseSec: overBudgetCruise,
    maxSustainedOverBudgetCruiseSec: maxRunOverCruise,
    maxAngularSpeedDeg: maxAngular,
    maxRequiredRateDeg: maxRequired,
    maxHeadingErrorCruiseDeg: headingMax,
    meanHeadingErrorCruiseDeg: headingCount > 0 ? headingSum / headingCount : 0,
    maxFrameStepDeg: maxFrameStep,
    maxSpeed,
    maxSpeedStep,
    arrivalSnapDeg: meta.arrivalSnapDeg,
    maxCurvature,
    minRadius: maxCurvature > 1e-9 ? 1 / maxCurvature : Number.POSITIVE_INFINITY,
    frames: frames.length,
  };
}
