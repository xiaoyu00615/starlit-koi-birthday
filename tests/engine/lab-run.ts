import { CAMERA_TUNING, type CameraTuning } from '../../src/engine/camera/CameraConfig';
import { arrivalPoseAt, endLookAtFor } from '../../src/engine/camera/CameraLegTrace';
import {
  confirmControllerExecution,
  type ControllerExecutionReport,
} from '../../src/engine/camera/CameraMotionExecution';
import {
  planLegMotion,
  type MotionPlan,
  type MotionPlanExperiment,
} from '../../src/engine/camera/CameraMotionPlan';
import { createPathCandidate, type PathCandidateId } from '../../src/engine/camera/CameraPathCandidates';
import {
  CandidatePathSource,
  candidateLookField,
  type LookField,
  type MotionPathSource,
} from '../../src/engine/camera/MotionPathSource';
import { lookRotation } from '../../src/engine/math/vector';
import type { OrbitLeg, OrbitPlan } from '../../src/engine/orbit/OrbitPlan';
import { OrbitSampler } from '../../src/engine/orbit/OrbitSampler';

/**
 * **一条候选的真实控制器运行**（非测试文件：`tests/engine` 里的共用夹具）。
 *
 * 它把「建候选 → 建采样源 → 建计划 → 真控制器执行 → 三层确认」收成一次调用，
 * 让单元测试、有限回归与证据生成器跑的是**同一段代码**。
 *
 * 为什么不能各写一份：只要测试里自己拼一遍，报告里的数字与实验台看到的
 * 就可能不是同一件事——C-R2 已经因为「量测各拼一遍」栽过一次。
 */
export type CandidateRun = {
  id: PathCandidateId;
  sampling: MotionPathSource;
  lookField: LookField | null;
  plan: MotionPlan;
  report: ControllerExecutionReport;
  /** 候选路径弧长（G2 为沿路累计弧长）。 */
  candidateArcLength: number | null;
  maxRailDeviation: number | null;
};

export type RunInput = {
  orbitPlan: OrbitPlan;
  leg: OrbitLeg;
  id: PathCandidateId;
  tuning?: CameraTuning;
  experiment?: MotionPlanExperiment;
  /** 绝对速度上限（世界单位 / 秒）。默认 40（与 `planLegMotion` 一致）。 */
  vMax?: number;
  fps?: number;
};

export function buildCandidateRun(input: RunInput): CandidateRun {
  const tuning = input.tuning ?? CAMERA_TUNING;
  const base = new OrbitSampler(input.orbitPlan, tuning);
  const start = arrivalPoseAt(input.orbitPlan, input.leg.fromId, tuning);
  if (!start) throw new Error(`缺少 ${input.leg.fromId} 的出发停靠位`);
  const arrival = base.arrivalFrame(input.leg);
  const endPosition = arrival ? arrival.position : base.sample(input.leg, 1, tuning).position.clone();
  const endRail = arrival ? arrival.railPoint : base.sample(input.leg, 1, tuning).rail.clone();
  const endLookAt = endLookAtFor(endRail, tuning);
  const direction = endLookAt.clone().sub(endPosition);
  if (direction.lengthSq() < 0.5) {
    direction.copy(arrival ? arrival.travelDirection : endPosition.clone().sub(start.position));
  }
  direction.normalize();

  let sampling: MotionPathSource = base;
  let lookField: LookField | null = null;
  let candidateArcLength: number | null = null;
  let maxRailDeviation: number | null = null;

  if (input.id !== 'G2') {
    const candidate = createPathCandidate(input.id, {
      plan: input.orbitPlan,
      leg: input.leg,
      tuning,
      startPosition: start.position,
    });
    sampling = new CandidatePathSource(candidate, base);
    lookField = candidateLookField(candidate);
    candidateArcLength = candidate.arcLength;
    maxRailDeviation = candidate.maxRailDeviation;
  }

  const plan = planLegMotion({
    sampler: sampling,
    leg: input.leg,
    tuning,
    startQuaternion: start.quaternion,
    endQuaternion: lookRotation(endPosition, direction),
    endPosition,
    endTravelDirection: arrival ? arrival.travelDirection : direction,
    endForward: direction,
    endLookAt,
    vMax: input.vMax,
    experiment: input.experiment,
    lookField,
  });

  const report = confirmControllerExecution(plan, {
    sampler: sampling,
    // IF02：**照舞台的接法**——控制器用金轨建，候选从 `travelOrbit` 覆盖进来。
    // 上一轮这里是「把候选当构造参数」，与真实页面不同，接线错了也测不出来。
    baseSampler: base,
    tuning,
    fps: input.fps,
    lookField,
    pathId: input.id,
  });

  return { id: input.id, sampling, lookField, plan, report, candidateArcLength, maxRailDeviation };
}

/** 一条运行的扁平记录（证据 JSON 的一行）。 */
export type RunRow = {
  seed: number;
  leg: string;
  pair: string;
  backward: boolean;
  path: PathCandidateId;
  duration: number;
  required: number;
  capped: boolean;
  planFeasibility: string;
  controllerFeasibility: string;
  arrivalStatus: string;
  finalQuatDeg: number;
  finalPositionError: number;
  residualDeg: number;
  maxSpeed: number;
  /** 独立量测：首帧速度（计入预算，不排除）。 */
  firstFrameSpeed: number;
  /** 独立量测：逐帧「交付位置差 ÷ 真实步长」的峰值。 */
  deliveryMaxSpeed: number;
  /** 独立量测：逐帧「交付姿态差 ÷ 真实步长」的峰值（°/s）。 */
  deliveryMaxAngularDeg: number;
  vMax: number;
  speedOverBudget: boolean;
  maxAngularDeg: number;
  budgetOverrunRad: number;
  relative: string;
  relativePeak: number;
  reproducible: boolean;
  frames: number;
  candidateArcLength: number | null;
  maxRailDeviation: number | null;
};

export function toRow(seed: number, legId: string, pair: string, backward: boolean, run: CandidateRun): RunRow {
  const r = run.report;
  return {
    seed,
    leg: legId,
    pair,
    backward,
    path: run.id,
    duration: Number(run.plan.duration.planned.toFixed(4)),
    required: Number(run.plan.duration.required.toFixed(4)),
    capped: run.plan.duration.capped,
    planFeasibility: run.plan.feasibility,
    controllerFeasibility: r.feasibility,
    arrivalStatus: r.arrivalStatus,
    finalQuatDeg: Number(((r.finalQuaternionErrorRad * 180) / Math.PI).toFixed(4)),
    finalPositionError: Number(r.finalPositionError.toExponential(3)),
    residualDeg: Number(((r.arrivalResidualRad * 180) / Math.PI).toFixed(4)),
    maxSpeed: Number(r.maxSpeed.toFixed(3)),
    firstFrameSpeed: Number.isFinite(r.delivery.firstFrameSpeed)
      ? Number(r.delivery.firstFrameSpeed.toFixed(3))
      : -1,
    deliveryMaxSpeed: Number(r.delivery.maxSpeed.toFixed(3)),
    deliveryMaxAngularDeg: Number(((r.delivery.maxAngularRate * 180) / Math.PI).toFixed(3)),
    vMax: Number(run.plan.speed.vMax.toFixed(3)),
    speedOverBudget: r.speedOverBudget,
    maxAngularDeg: Number(((r.maxAngularRate * 180) / Math.PI).toFixed(3)),
    budgetOverrunRad: Number(r.maxBudgetOverrunRad.toExponential(3)),
    relative: r.relative.verdict,
    relativePeak: Number(r.relative.peak.toFixed(4)),
    reproducible: r.reproducible,
    frames: r.frames,
    candidateArcLength: run.candidateArcLength === null ? null : Number(run.candidateArcLength.toFixed(3)),
    maxRailDeviation: run.maxRailDeviation === null ? null : Number(run.maxRailDeviation.toFixed(3)),
  };
}

/** 汇总一行记录的关键指标。 */
export function summarizeRows(rows: readonly RunRow[]): {
  runs: number;
  capped: number;
  planInfeasible: number;
  controllerVerified: number;
  controllerInfeasible: number;
  exhausted: number;
  notReached: number;
  speedOverBudget: number;
  worstFinalQuatDeg: number;
  worstAngularDeg: number;
  worstBudgetOverrunRad: number;
  byPath: Record<string, { runs: number; capped: number; verified: number; worstFinalQuatDeg: number }>;
} {
  const byPath: Record<string, { runs: number; capped: number; verified: number; worstFinalQuatDeg: number }> = {};
  let capped = 0;
  let planInfeasible = 0;
  let verified = 0;
  let infeasible = 0;
  let exhausted = 0;
  let notReached = 0;
  let speedOverBudget = 0;
  let worstFinal = 0;
  let worstAngular = 0;
  let worstOverrun = 0;

  for (const row of rows) {
    const bucket = (byPath[row.path] ??= { runs: 0, capped: 0, verified: 0, worstFinalQuatDeg: 0 });
    bucket.runs += 1;
    if (row.capped) {
      capped += 1;
      bucket.capped += 1;
    }
    if (row.planFeasibility === 'INFEASIBLE') planInfeasible += 1;
    if (row.controllerFeasibility === 'VERIFIED_FEASIBLE') {
      verified += 1;
      bucket.verified += 1;
    }
    if (row.controllerFeasibility === 'INFEASIBLE') infeasible += 1;
    if (row.arrivalStatus === 'exhausted') exhausted += 1;
    if (row.arrivalStatus !== 'reached') notReached += 1;
    if (row.speedOverBudget) speedOverBudget += 1;
    worstFinal = Math.max(worstFinal, row.finalQuatDeg);
    bucket.worstFinalQuatDeg = Math.max(bucket.worstFinalQuatDeg, row.finalQuatDeg);
    worstAngular = Math.max(worstAngular, row.maxAngularDeg);
    worstOverrun = Math.max(worstOverrun, row.budgetOverrunRad);
  }

  return {
    runs: rows.length,
    capped,
    planInfeasible,
    controllerVerified: verified,
    controllerInfeasible: infeasible,
    exhausted,
    notReached,
    speedOverBudget,
    worstFinalQuatDeg: Number(worstFinal.toFixed(4)),
    worstAngularDeg: Number(worstAngular.toFixed(3)),
    worstBudgetOverrunRad: Number(worstOverrun.toExponential(3)),
    byPath,
  };
}

