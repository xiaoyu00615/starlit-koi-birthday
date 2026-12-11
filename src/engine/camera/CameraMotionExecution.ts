import type { Quaternion, Vector3 } from 'three';

import type { OrbitSampler } from '../orbit/OrbitSampler';
import { CAMERA_TUNING, type CameraTuning } from './CameraConfig';
import { CameraMotion, type ArrivalStatus } from './CameraMotion';
import {
  EPS_SNAP_RAD,
  materializeLeg,
  planSignature,
  type MotionFeasibility,
  type MotionPlan,
} from './CameraMotionPlan';
import { quaternionAngleStable } from './CameraRotation';

/**
 * **三层执行确认**（CAMERA-03-C-R2 / E04）。
 *
 * ## 为什么要分三层
 *
 * R1 只有一层：`confirmMotionPlan` 沿计划的时间表重采样，量 `‖ΔP‖/Δt` 与
 * **前视方向的差分**。它证明的是「这条映射在几何上讲得通」，不是
 * 「控制器真的会这么走」。两者之间隔着三件事：
 *
 * 1. **限速器**（`CameraOrientationSolver` ⑤）会把每帧转角截到 `ω·Δt`；
 * 2. **阻尼**（③）会让姿态滞后于目标；
 * 3. **末帧对齐**（⑥）与抵达分支会改写交付姿态。
 *
 * 于是「几何映射确认 = 已验证可行」是一句空话：R1 的 `VERIFIED_FEASIBLE` 全部
 * 来自那一层，而它连四元数都没看过。现在三层分开，且**只有第二层**能给出
 * `VERIFIED_FEASIBLE`：
 *
 * | 层 | 谁做 | 能证明什么 | 允许的结论 |
 * | --- | --- | --- | --- |
 * | `geometry` | `confirmMotionPlan` | 映射的速度/角速度/时长账本自洽 | 最多 `ESTIMATED` |
 * | `controller` | 本模块 | 真实控制器逐帧执行、姿态与抵达都成立 | 可给 `VERIFIED_FEASIBLE` |
 * | `browser` | Playwright | 渲染管线里的位姿序列 | 只作验收证据，**永不**升级可行性 |
 *
 * ## 为什么必须「用计划自身的配置重放」
 *
 * 如果确认方自己拼一份 tuning / 策略 / 上限，它确认的就是**另一个计划**。
 * 这里从 `plan` 回显的 `speed.vMax`、`strategy`、`experiment`、`speed.shapingGain`
 * 重建控制器，并用 `planSignature` 比对重建出来的计划与原计划是否逐字段相同。
 * 不同 ⇒ `reproducible = false` ⇒ 直接判不可验证（不是「差不多就行」）。
 */

/** 一层确认的结论。 */
export type LayerVerdict = 'PASS' | 'FAIL' | 'NOT_RUN';

export type ControllerExecutionReport = {
  layer: 'controller';
  /** 被确认的计划签名。 */
  signature: string;
  /** 用计划自身配置重建出的计划是否与之逐字段相同。 */
  reproducible: boolean;
  /** 复现时使用的配置（审计用）。 */
  config: {
    strategy: string;
    vMax: number;
    shapingGain: number;
    experiment: string;
    fps: number;
  };
  frames: number;
  seconds: number;
  /** 逐帧最大角速度（rad/s）与所在帧。 */
  maxAngularRate: number;
  maxAngularFrame: number;
  /** 逐帧「交付转角 − 一帧预算」的最大值（rad）：> EPS 即超预算。 */
  maxBudgetOverrunRad: number;
  /** 逐帧最大交付转角（rad）与预算（rad）。 */
  maxFrameTurnRad: number;
  frameBudgetRad: number;
  /** 实测最大速度（世界单位/秒）。 */
  maxSpeed: number;
  arrivalStatus: ArrivalStatus;
  /** 抵达残差（rad）。 */
  arrivalResidualRad: number;
  /** 末位姿与计划终点的偏差。 */
  finalPositionError: number;
  finalQuaternionErrorRad: number;
  feasibility: MotionFeasibility;
  reasons: string[];
};

/** 复现容差：重建计划的签名必须逐字段相同，所以这里只留浮点余量。 */
const REPLAY_TOLERANCE = 1e-9;

/**
 * **完整控制器确认**：真的把控制器跑一遍，量它交付了什么。
 *
 * 单帧推进固定为 `1/fps`（默认 60），步长与生产一致（`CameraMotion` 内部
 * 仍会把步长夹到 `MAX_MOTION_STEP`）。
 */
export function confirmControllerExecution(
  plan: MotionPlan,
  context: { sampler: OrbitSampler; tuning?: CameraTuning; fps?: number },
): ControllerExecutionReport {
  const tuning = context.tuning ?? CAMERA_TUNING;
  const fps = Math.max(1, context.fps ?? 60);
  const dt = 1 / fps;
  const leg = materializeLeg(plan.leg);

  const motion = new CameraMotion({
    sampler: context.sampler,
    tuning,
    motionStrategy: plan.strategy,
    capSpeed: plan.speed.vMax,
    speedShaping: plan.speed.shapingGain,
    motionExperiment: plan.experiment,
  });

  motion.setPose(plan.start.position, plan.start.quaternion, plan.start.railU);
  motion.travelOrbit(leg, plan.end.lookAt);

  const rebuilt = motion.motionPlan;
  const signature = planSignature(plan);
  const rebuiltSignature = rebuilt ? planSignature(rebuilt) : 'none';
  const reproducible = rebuiltSignature === signature;

  const reasons: string[] = [];
  if (!reproducible) {
    reasons.push(`重建的计划与给定计划不同：${rebuiltSignature} ≠ ${signature}。`);
  }

  const maxTurnRate = tuning.orientation.maxTurnRate;
  const budget = maxTurnRate * dt;

  let frames = 0;
  let maxAngularRate = 0;
  let maxAngularFrame = -1;
  let maxBudgetOverrunRad = -Infinity;
  let maxFrameTurnRad = 0;
  let maxSpeed = 0;
  let previousProgress = 0;
  let progressRegressions = 0;

  // 帧数上界：计划时长 + 收尾尾部再留 1 秒；用完还没停就如实报「未终止」。
  const maxFrames = Math.ceil((plan.duration.planned + 1.5) * fps) + 8;

  while (motion.isTraveling && frames < maxFrames) {
    motion.update(dt);
    frames += 1;

    const probe = motion.orientationProbe;
    const turn = motion.lastFrameTurnAngle;
    const step = motion.lastDelta;
    if (turn > maxFrameTurnRad) maxFrameTurnRad = turn;
    // 逐帧预算必须与**实际推进的步长**比：卡顿帧的 `lastDelta` 会被夹到 0.1 s，
    // 拿名义 1/60 去比会把合法的一帧判成超预算。
    const overrun = turn - (maxTurnRate * Math.max(0, step) + EPS_SNAP_RAD);
    if (overrun > maxBudgetOverrunRad) maxBudgetOverrunRad = overrun;

    const rate = step > 1e-9 ? turn / step : 0;
    if (rate > maxAngularRate) {
      maxAngularRate = rate;
      maxAngularFrame = frames;
    }
    if (motion.currentSpeed > maxSpeed) maxSpeed = motion.currentSpeed;

    const progress = motion.getProgress();
    if (progress + 1e-9 < previousProgress) progressRegressions += 1;
    previousProgress = progress;
    void probe;
  }

  const terminated = !motion.isTraveling;
  if (!terminated) reasons.push(`控制器在 ${frames} 帧内没有结束（计划 ${plan.duration.planned.toFixed(2)} s）。`);
  if (progressRegressions > 0) reasons.push(`进度回退 ${progressRegressions} 帧：时间映射非单调。`);

  const finalPosition = motion.getPosition();
  const finalQuaternion = motion.getQuaternion() as Quaternion;
  const finalPositionError = finalPosition.distanceTo(plan.end.position as Vector3);
  const finalQuaternionErrorRad = quaternionAngleStable(finalQuaternion, plan.end.quaternion);
  const arrivalStatus = motion.currentArrivalStatus;
  const arrivalResidualRad = motion.arrivalResidualAngle;

  if (arrivalStatus !== 'reached') {
    reasons.push(`抵达状态 ${arrivalStatus}（残差 ${((arrivalResidualRad * 180) / Math.PI).toFixed(3)}°）。`);
  }
  if (maxBudgetOverrunRad > REPLAY_TOLERANCE) {
    reasons.push(
      `单帧转角超过预算 ${(maxBudgetOverrunRad * 180).toFixed(4)}°（最大交付 ${
        (maxFrameTurnRad * 180) / Math.PI
      }°，预算 ${(budget * 180) / Math.PI}°）。`,
    );
  }
  if (maxAngularRate > maxTurnRate * (1 + 1e-3)) {
    reasons.push(`角速度峰值 ${maxAngularRate.toFixed(4)} rad/s 超上限 ${maxTurnRate}。`);
  }
  if (finalPositionError > 1e-3) {
    reasons.push(`末位置偏差 ${finalPositionError.toFixed(6)}。`);
  }
  if (arrivalStatus === 'reached' && finalQuaternionErrorRad > EPS_SNAP_RAD * 10) {
    reasons.push(`末姿态残差 ${finalQuaternionErrorRad.toExponential(3)} rad。`);
  }

  const nan = !Number.isFinite(maxAngularRate) || !Number.isFinite(finalPositionError);
  let feasibility: MotionFeasibility;
  if (nan) feasibility = 'UNRESOLVED_NUMERICS';
  else if (reasons.length > 0) feasibility = 'INFEASIBLE';
  else feasibility = 'VERIFIED_FEASIBLE';

  return {
    layer: 'controller',
    signature,
    reproducible,
    config: {
      strategy: plan.strategy,
      vMax: plan.speed.vMax,
      shapingGain: plan.speed.shapingGain,
      experiment: JSON.stringify(plan.experiment),
      fps,
    },
    frames,
    seconds: frames / fps,
    maxAngularRate,
    maxAngularFrame,
    maxBudgetOverrunRad: maxBudgetOverrunRad === -Infinity ? 0 : maxBudgetOverrunRad,
    maxFrameTurnRad,
    frameBudgetRad: budget,
    maxSpeed,
    arrivalStatus,
    arrivalResidualRad,
    finalPositionError,
    finalQuaternionErrorRad,
    feasibility,
    reasons,
  };
}

/**
 * 三层汇总（写进证据的那一份）。
 *
 * `overall` 的规则只有一条：**控制器层没有 `VERIFIED_FEASIBLE` 就不是已验证**。
 * 几何层通过只算「映射自洽」，浏览器层通过只算「渲染管线没出错」。
 */
export type ThreeLayerConfirmation = {
  geometry: { feasibility: MotionFeasibility; reasons: string[] };
  controller: ControllerExecutionReport;
  browser: { verdict: LayerVerdict; note: string };
  overall: MotionFeasibility;
};

export function summarizeConfirmation(
  geometry: { feasibility: MotionFeasibility; reasons: string[] },
  controller: ControllerExecutionReport,
  browser: { verdict: LayerVerdict; note: string } = { verdict: 'NOT_RUN', note: '未采集浏览器证据' },
): ThreeLayerConfirmation {
  return {
    geometry,
    controller,
    browser,
    overall: controller.feasibility,
  };
}
