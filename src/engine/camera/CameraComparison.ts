import { Vector3 } from 'three';

import { clamp } from '../math/easing';
import {
  createOrbitLeg,
  createOrbitLegFromU,
  createOrbitPlan,
  splitLegAtNodes,
  type OrbitAnchor,
  type OrbitLeg,
  type OrbitPlan,
} from '../orbit/OrbitPlan';
import { OrbitSampler } from '../orbit/OrbitSampler';
import { createFilletedRoute } from '../orbit/RouteSmoothing';
import { toVector3 } from '../math/vector';
import { CAMERA_TUNING, type CameraTuning } from './CameraConfig';
import { CameraMotion } from './CameraMotion';
import {
  arrivalPoseAt,
  endLookAtFor,
  sampleLegGeometry,
  traceLeg,
  traceLegs,
  type LegTrace,
  type LegTraceSummary,
} from './CameraLegTrace';

/**
 * 三种方案的对照（M01-CAMERA-02 阶段三）。
 *
 * 四个变体，同一个量测口径：
 * - `baseline`：现状（单段、等速缓动、原始 Catmull-Rom 轨道）；
 * - `curveSpeed`：**方案 A** 曲率自适应速度——总时长不变，时间往急弯上挪；
 * - `segmented`：**方案 C** 分段穿越——在每个节点切成子航段，逐段各自配预算；
 * - `smoothedRoute`：**方案 B** 路线平滑——折角换成圆弧，星辰坐标不动。
 *
 * 全部指标来自 `traceLeg` / `traceLegs`：同一个控制器、同一个采样器，
 * 差别只有入参。因此「换方案之后哪里变了」可以被逐项指名，而不是靠观感。
 */

export type VariantKey = 'baseline' | 'curveSpeed' | 'segmented' | 'smoothedRoute';

export const VARIANT_LABELS: Record<VariantKey, string> = {
  baseline: '现状（单段 / 等速）',
  curveSpeed: 'A 曲率自适应速度',
  segmented: 'C 分段穿越',
  smoothedRoute: 'B 路线平滑（折角圆弧化）',
};

export type VariantMetrics = {
  /** 实际时长（秒，引擎时间）。 */
  duration: number;
  /** 几何算出来的基础时长。 */
  baseDuration: number;
  /** 是否撞到「因转身延长时长」的上限。 */
  capped: boolean;
  /** 实际飞了几段（C 会大于 1）。 */
  segments: number;
  /** 巡航窗口内视线误差峰 / 均值（度）。 */
  maxLookErrorCruiseDeg: number;
  meanLookErrorCruiseDeg: number;
  /** 全段视线误差峰（度）：包含出发 / 抵达融合。 */
  maxLookErrorDeg: number;
  /** 巡航窗口内「超过 40°」的最长连续时长（秒）。 */
  maxSustainedOver40Sec: number;
  /** 实际角速度峰（度 / 秒）。 */
  maxAngularSpeedDeg: number;
  /** 几何要求角速度峰（度 / 秒）。 */
  maxRequiredRateDeg: number;
  /** 相邻帧视线方向的最大跳变（度）：判「突然转头」。 */
  maxFrameStepDeg: number;
  /** 抵达末帧对齐幅度（度）。 */
  arrivalSnapDeg: number;
  /** 本段路程 ÷ 时长（世界单位 / 秒）。 */
  meanSpeed: number;
  /** 瞬时速度峰值（世界单位 / 秒）。 */
  maxSpeed: number;
  /** 相邻帧速度变化率峰值（世界单位 / 秒²）：判顿挫。 */
  maxSpeedStep: number;
};

export type LegSpec = {
  key: string;
  /** 起点星。 */
  from: string;
  /** 终点星。 */
  to: string;
  /** 09 用：先沿 `via` 飞到 `progress`，再改道到 `to`。 */
  via?: { to: string; progress: number };
};

export type ComparisonReport = {
  seed: number;
  fps: number;
  tuning: {
    cruiseSpeed: number;
    maxTurnRateDeg: number;
    lookAheadBase: number;
    maxChordDeg: number;
    arrivalDistance: number;
  };
  orbit: {
    totalLength: number;
    nodes: { id: string; u: number; arc: number }[];
    perNode: {
      id: string;
      turnDeg: number;
      minRadius: number;
    }[];
  };
  /** 方案 B 的几何代价：轨道让开星心多少、停靠位挪了多少。 */
  smoothing: {
    maxRadius: number;
    totalLength: number;
    starOffset: number[];
    stanceShift: number;
    railShift: number;
    corners: { index: number; turnDeg: number; radius: number; offset: number }[];
  } | null;
  legs: {
    key: string;
    description: string;
    arcLength: number;
    curvature: { samples: number; minRadius: number; maxCurvature: number };
    variants: Record<VariantKey, VariantMetrics>;
  }[];
};

const round = (value: number, digits = 2): number =>
  Number.isFinite(value) ? Number(value.toFixed(digits)) : -1;

function metricsOf(trace: LegTrace, segments: number, arcLength: number): VariantMetrics {
  const summary: LegTraceSummary = trace.summary;

  return {
    duration: round(summary.duration, 2),
    baseDuration: round(summary.baseDuration, 2),
    capped: summary.capped,
    segments,
    maxLookErrorCruiseDeg: round(summary.maxLookErrorCruiseDeg, 1),
    meanLookErrorCruiseDeg: round(summary.meanLookErrorCruiseDeg, 1),
    maxLookErrorDeg: round(summary.maxLookErrorDeg, 1),
    maxSustainedOver40Sec: round(summary.maxSustainedOverBudgetCruiseSec, 2),
    maxAngularSpeedDeg: round(summary.maxAngularSpeedDeg, 1),
    maxRequiredRateDeg: Math.round(summary.maxRequiredRateDeg),
    maxFrameStepDeg: round(summary.maxFrameStepDeg, 2),
    arrivalSnapDeg: round(summary.arrivalSnapDeg, 2),
    meanSpeed: round(summary.duration > 0 ? arcLength / summary.duration : 0, 2),
    maxSpeed: round(summary.maxSpeed, 2),
    maxSpeedStep: round(summary.maxSpeedStep, 1),
  };
}

/** 沿一段飞到指定进度，返回位姿（给「暂停后改道」用）。 */
function poseAtProgress(plan: OrbitPlan, leg: OrbitLeg, progress: number, tuning: CameraTuning) {
  const sampler = new OrbitSampler(plan, tuning);
  const motion = new CameraMotion({ sampler, tuning });
  const start = arrivalPoseAt(plan, leg.fromId, tuning);

  if (!start) {
    return null;
  }

  motion.setPose(start.position, start.quaternion, leg.kind === 'rail' ? leg.uFrom : null);
  const arrival = sampler.arrivalFrame(leg);
  motion.travelOrbit(
    leg,
    arrival ? endLookAtFor(arrival.railPoint, tuning) : start.position,
  );

  const dt = 1 / 60;
  for (let index = 0; index < 6000 && motion.getProgress() < progress; index += 1) {
    motion.update(dt);
  }

  return {
    position: motion.getPosition(),
    quaternion: motion.getQuaternion(),
    u: motion.currentRailU,
    progress: motion.getProgress(),
  };
}

/** 逐节点的折角与最小半径（沿**实际曲线**量，不看直线夹角）。 */
function nodeGeometry(plan: OrbitPlan, anchors: readonly OrbitAnchor[]): ComparisonReport['orbit']['perNode'] {
  const sampler = new OrbitSampler(plan, CAMERA_TUNING);
  const total = Math.max(1e-9, plan.totalLength);

  return anchors.map((anchor) => {
    const stance = plan.stances.get(anchor.id);

    if (!stance) {
      return { id: anchor.id, turnDeg: 0, minRadius: 0 };
    }

    const du = 0.6 / total;
    const before = sampler.tangentAt(clamp(stance.u - du, 0, 1), new Vector3());
    const after = sampler.tangentAt(clamp(stance.u + du, 0, 1), new Vector3());
    let minRadius = Number.POSITIVE_INFINITY;

    for (let k = -20; k <= 20; k += 1) {
      const u = clamp(stance.u + (k * 0.1) / total, 0, 1);
      const low = clamp(u - 0.05 / total, 0, 1);
      const high = clamp(u + 0.05 / total, 0, 1);
      const arc = (high - low) * total;
      if (arc < 1e-9) continue;
      const a = sampler.tangentAt(low, new Vector3());
      const b = sampler.tangentAt(high, new Vector3());
      const curvature = a.angleTo(b) / arc;
      if (curvature > 1e-9) minRadius = Math.min(minRadius, 1 / curvature);
    }

    return {
      id: anchor.id,
      turnDeg: round((before.angleTo(after) * 180) / Math.PI, 1),
      minRadius: round(minRadius, 2),
    };
  });
}

/** 轨道整体被挪动多少（方案 B 的构图代价）：在等弧长位置上取最大位移。 */
function railShift(base: OrbitPlan, smoothed: OrbitPlan): number {
  let max = 0;
  const a = new Vector3();
  const b = new Vector3();

  for (let index = 0; index <= 400; index += 1) {
    const u = index / 400;
    base.curve.getPointAt(u, a);
    smoothed.curve.getPointAt(u, b);
    max = Math.max(max, a.distanceTo(b));
  }

  return max;
}

function stanceShift(base: OrbitPlan, smoothed: OrbitPlan): number {
  let max = 0;

  for (const [id, stance] of base.stances) {
    const other = smoothed.stances.get(id);
    if (!other) continue;
    max = Math.max(max, stance.position.distanceTo(other.position));
  }

  return max;
}

export type ComparisonOptions = {
  seed: number;
  anchors: readonly OrbitAnchor[];
  legs: LegSpec[];
  tuning?: CameraTuning;
  /** 方案 A 的增益。 */
  speedGain?: number;
  /** 方案 B 的圆角半径上限。 */
  filletRadius?: number;
  fps?: number;
};

export function buildComparisonReport(options: ComparisonOptions): ComparisonReport {
  const tuning = options.tuning ?? CAMERA_TUNING;
  const fps = options.fps ?? 60;
  const speedGain = options.speedGain ?? 1;
  const filletRadius = options.filletRadius ?? 8;
  const anchors = options.anchors;
  const basePlan = createOrbitPlan(anchors, tuning);
  const smoothedPlan = createOrbitPlan(anchors, tuning, { smoothing: { maxRadius: filletRadius } });
  const filletRoute = createFilletedRoute(
    anchors.map((anchor) => toVector3(anchor.position)),
    { maxRadius: filletRadius },
  );

  const legs = options.legs.map((spec) => {
    const baseLeg = createOrbitLeg(basePlan, spec.from, spec.to, tuning);
    if (!baseLeg) throw new Error(`基线拿不到航段 ${spec.from} → ${spec.to}`);

    const smoothedLeg = createOrbitLeg(smoothedPlan, spec.from, spec.to, tuning);
    if (!smoothedLeg) throw new Error(`平滑轨道拿不到航段 ${spec.from} → ${spec.to}`);

    const start = spec.via
      ? poseAtProgress(
          basePlan,
          createOrbitLeg(basePlan, spec.from, spec.via.to, tuning)!,
          spec.via.progress,
          tuning,
        )
      : null;

    const redirectLeg = spec.via && start
      ? createOrbitLegFromU(basePlan, start.u ?? 0, spec.to, tuning)
      : null;

    const traceBaseline = spec.via && redirectLeg && start
      ? traceLeg(basePlan, redirectLeg, {
          fps,
          startPosition: start.position,
          startQuaternion: start.quaternion,
        })
      : traceLeg(basePlan, baseLeg, { fps });

    const traceCurveSpeed = spec.via && redirectLeg && start
      ? traceLeg(basePlan, redirectLeg, {
          fps,
          startPosition: start.position,
          startQuaternion: start.quaternion,
          speedShaping: speedGain,
        })
      : traceLeg(basePlan, baseLeg, { fps, speedShaping: speedGain });

    const segments = splitLegAtNodes(basePlan, baseLeg);
    const traceSegmented = traceLegs(basePlan, segments, { fps });

    // 方案 B 的改道：在平滑轨道上按同一个进度重算位姿。
    const smoothedStart = spec.via
      ? poseAtProgress(
          smoothedPlan,
          createOrbitLeg(smoothedPlan, spec.from, spec.via.to, tuning)!,
          spec.via.progress,
          tuning,
        )
      : null;
    const smoothedRedirect =
      spec.via && smoothedStart
        ? createOrbitLegFromU(smoothedPlan, smoothedStart.u ?? 0, spec.to, tuning)
        : null;

    const traceSmoothed =
      spec.via && smoothedRedirect && smoothedStart
        ? traceLeg(smoothedPlan, smoothedRedirect, {
            fps,
            startPosition: smoothedStart.position,
            startQuaternion: smoothedStart.quaternion,
          })
        : traceLeg(smoothedPlan, smoothedLeg, { fps });

    const arcLength = spec.via
      ? (redirectLeg?.arcLength ?? baseLeg.arcLength)
      : baseLeg.arcLength;
    const smoothedArc = spec.via
      ? (smoothedRedirect?.arcLength ?? smoothedLeg.arcLength)
      : smoothedLeg.arcLength;

    const geometry = sampleLegGeometry(new OrbitSampler(basePlan, tuning), baseLeg, 1200);
    let minRadius = Number.POSITIVE_INFINITY;
    let maxCurvature = 0;

    for (const point of geometry) {
      if (point.curvature > 1e-9) minRadius = Math.min(minRadius, point.radius);
      maxCurvature = Math.max(maxCurvature, point.curvature);
    }

    return {
      key: spec.key,
      description: spec.via
        ? `${spec.from} → ${spec.via.to} 飞 ${Math.round(spec.via.progress * 100)}% 后改道 → ${spec.to}`
        : `${spec.from} → ${spec.to}`,
      arcLength: round(arcLength, 2),
      curvature: {
        samples: geometry.length,
        minRadius: round(minRadius, 2),
        maxCurvature: round(maxCurvature, 3),
      },
      variants: {
        baseline: metricsOf(traceBaseline, 1, arcLength),
        curveSpeed: metricsOf(traceCurveSpeed, 1, arcLength),
        segmented: metricsOf(traceSegmented, segments.length, arcLength),
        smoothedRoute: metricsOf(traceSmoothed, 1, smoothedArc),
      } satisfies Record<VariantKey, VariantMetrics>,
    };
  });

  return {
    seed: options.seed,
    fps,
    tuning: {
      cruiseSpeed: tuning.cruiseSpeed,
      maxTurnRateDeg: round((tuning.orientation.maxTurnRate * 180) / Math.PI, 2),
      lookAheadBase: tuning.lookAhead.base,
      maxChordDeg: round((tuning.lookAhead.maxChord * 180) / Math.PI, 1),
      arrivalDistance: tuning.arrivalDistance,
    },
    orbit: {
      totalLength: round(basePlan.totalLength, 2),
      nodes: anchors.map((anchor) => {
        const stance = basePlan.stances.get(anchor.id)!;
        return {
          id: anchor.id,
          u: round(stance.u, 5),
          arc: round(stance.u * basePlan.totalLength, 2),
        };
      }),
      perNode: nodeGeometry(basePlan, anchors),
    },
    smoothing: {
      maxRadius: filletRadius,
      totalLength: round(smoothedPlan.totalLength, 2),
      starOffset: filletRoute.starOffset.map((value) => round(value, 2)),
      stanceShift: round(stanceShift(basePlan, smoothedPlan), 2),
      railShift: round(railShift(basePlan, smoothedPlan), 2),
      corners: filletRoute.corners.map((corner) => ({
        index: corner.index,
        turnDeg: round(corner.turnDeg, 1),
        radius: round(corner.radius, 2),
        offset: round(corner.offset, 2),
      })),
    },
    legs,
  };
}
