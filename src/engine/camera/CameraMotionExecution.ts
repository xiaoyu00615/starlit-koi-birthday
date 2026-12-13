import type { Quaternion, Vector3 } from 'three';

import { CAMERA_TUNING, type CameraTuning } from './CameraConfig';
import { CameraMotion, type ArrivalStatus } from './CameraMotion';
import {
  EPS_SNAP_RAD,
  materializeLeg,
  planSignature,
  referenceSpeedAt,
  type MotionFeasibility,
  type MotionPlan,
} from './CameraMotionPlan';
import type { LookField, MotionPathSource } from './MotionPathSource';
import { quaternionAngleStable } from './CameraRotation';

/**
 * **三层执行确认**（CAMERA-03-C-R2 / E04；R2-REVIEW-FIX §2 收口）。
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
 * ## 复审（R2-REVIEW-FIX）关掉的那几个「错误报绿」
 *
 * 1. 只量了「计划说 vMax 是多少」，没量「控制器实际跑到多少」——现在实测
 *    `delivery.maxSpeed` 必须 ≤ 计划 `vMax`；
 * 2. 计划带 `reference` 时，几何层按**计划映射**算比值，控制器层却从未复核
 *    ——现在用**实际逐帧速度**按弧长比例与参考曲线比；
 * 3. 没参考时旧代码把这一项「跳过」了——现在显式 `NOT_APPLICABLE`，
 *    既不判满足也不判违反；
 * 4. `summarizeConfirmation` 直接 `overall = controller.feasibility`，
 *    几何层 `INFEASIBLE` 会被控制器层 `VERIFIED_FEASIBLE` 覆盖——现在按
 *    最坏一层合并；
 * 5. `UNRESOLVED_NUMERICS` 在汇总里被丢掉——现在优先级最高；
 * 6. 只查了两个量是不是 NaN——现在最大速度、角速度、四元数残差、单帧转角、
 *    预算超额、抵达残差、时长全部查；
 * 7. 计划复现失败还会（因为 reasons 为空时）判 `VERIFIED_FEASIBLE` 的缝隙
 *    ——现在 `reproducible === false` 直接 `INFEASIBLE`；
 * 8. 浏览器层只能提证据，不得提升任何结论。
 *
 * ## 为什么必须「用计划自身的配置重放」
 *
 * 如果确认方自己拼一份 tuning / 策略 / 上限，它确认的就是**另一个计划**。
 * 这里从 `plan` 回显的 `speed.vMax`、`strategy`、`experiment`、`speed.shapingGain`、
 * `lookFieldId` 重建控制器，并用 `planSignature` 比对重建出来的计划与原计划
 * 是否逐字段相同。不同 ⇒ `reproducible = false` ⇒ 直接判不可验证
 * （不是「差不多就行」）。
 */

/** 一层确认的结论。 */
export type LayerVerdict = 'PASS' | 'FAIL' | 'NOT_RUN';

/** 相对速度在**控制器层**的复核结论。 */
export type RelativeSpeedVerdict = 'PASS' | 'FAIL' | 'NOT_APPLICABLE';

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
    /** 前视方向场身份（`rail` = 生产路径）。 */
    lookFieldId: string;
    /** 路径源身份（`sampler` = 金轨 + 伴轨；候选为 `G4` / `G5`）。 */
    pathId: string;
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
  /** 实测最大速度（世界单位/秒）：控制器自报的 `currentSpeed`。 */
  maxSpeed: number;
  /**
   * **独立量测**（IF04）：只用「相邻交付位置 / 姿态」与真实步长算出来的一套读数。
   *
   * `maxSpeed` 与它并列而不是替代：`currentSpeed` 在暂停、收尾、抵达对齐时会归零，
   * 用它取峰值会漏计；两个数不一致本身就是一条线索。
   */
  delivery: {
    /** 第一帧的速度（**计入**预算，不排除）。`NaN` = 没有跑到任何一帧。 */
    firstFrameSpeed: number;
    /** 第一帧真实推进的秒数。 */
    firstFrameStep: number;
    maxSpeed: number;
    maxAngularRate: number;
  };
  /** 实测最大速度 ÷ 计划 vMax（>1 即超绝对速度预算）。 */
  speedRatio: number;
  /** 实际执行是否在绝对速度预算内。 */
  speedOverBudget: boolean;
  /**
   * 相对速度复核（**实际执行结果**，不是计划映射）：
   * `peak` 是「本帧速度 ÷ 同一弧长比例站位上的参考速度」的最大值。
   */
  relative: {
    verdict: RelativeSpeedVerdict;
    peak: number;
    atFrame: number;
    atArcFraction: number;
    reference: string;
    samples: number;
  };
  arrivalStatus: ArrivalStatus;
  /** 抵达残差（rad）。 */
  arrivalResidualRad: number;
  /** 末位姿与计划终点的偏差。 */
  finalPositionError: number;
  finalQuaternionErrorRad: number;
  /** 非有限输出名（非空 ⇒ `UNRESOLVED_NUMERICS`）。 */
  nonFinite: string[];
  feasibility: MotionFeasibility;
  reasons: string[];
};

/** 复现容差：重建计划的签名必须逐字段相同，所以这里只留浮点余量。 */
const REPLAY_TOLERANCE = 1e-9;

/** 与 `CameraMotionPlan.CONFIRM_TOLERANCE` 同量级：吸收逐帧离散，不吸收真实越界。 */
const BUDGET_TOLERANCE = 1e-3;

/**
 * **完整控制器确认**：真的把控制器跑一遍，量它交付了什么。
 *
 * 单帧推进固定为 `1/fps`（默认 60），步长与生产一致（`CameraMotion` 内部
 * 仍会把步长夹到 `MAX_MOTION_STEP`）。
 */
export function confirmControllerExecution(
  plan: MotionPlan,
  context: {
    sampler: MotionPathSource;
    /**
     * **舞台构造控制器时用的那份采样器**（IF02）。
     *
     * 场景里 `CameraMotion` 永远是用原始 `OrbitSampler` 建的，候选只通过
     * `travelOrbit` 的第三个参数覆盖进来。省略它就等于「把候选当构造参数」——
     * 那是**测试夹具**的接法，与真实页面不同，也正是 143.94 u/s 藏身的地方。
     */
    baseSampler?: MotionPathSource;
    tuning?: CameraTuning;
    fps?: number;
    /** 候选路径的前视方向场（计划里带 `lookFieldId !== 'rail'` 时必须给）。 */
    lookField?: LookField | null;
    /** 路径源身份（审计用；默认取 `sampler`）。 */
    pathId?: string;
  },
): ControllerExecutionReport {
  const tuning = context.tuning ?? CAMERA_TUNING;
  const fps = Math.max(1, context.fps ?? 60);
  const dt = 1 / fps;
  const lookField = context.lookField ?? null;
  const leg = materializeLeg(plan.leg);

  const motion = new CameraMotion({
    // 给了 `baseSampler` 就照舞台来：控制器拿金轨建，候选从 `travelOrbit` 覆盖。
    sampler: context.baseSampler ?? context.sampler,
    tuning,
    motionStrategy: plan.strategy,
    capSpeed: plan.speed.vMax,
    speedShaping: plan.speed.shapingGain,
    motionExperiment: plan.experiment,
    lookField,
  });

  motion.setPose(plan.start.position, plan.start.quaternion, plan.start.railU);
  motion.travelOrbit(leg, plan.end.lookAt, { pathSource: context.sampler, lookField });

  const rebuilt = motion.motionPlan;
  const signature = planSignature(plan);
  const rebuiltSignature = rebuilt ? planSignature(rebuilt) : 'none';
  const reproducible = rebuiltSignature === signature;

  const reasons: string[] = [];
  if (!reproducible) {
    // 复现失败 ⇒ 这次跑的不是被确认的那份计划。**不许**因为「跑完没崩」就判可行。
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
  // 交付量测（IF04）：与 `currentSpeed` 无关的第二套读数。
  let deliveryMaxSpeed = 0;
  let deliveryMaxAngular = 0;
  let firstFrameSpeed = Number.NaN;
  let firstFrameStep = 0;
  const deliveryAnchor = motion.getPosition().clone();
  const deliveryAnchorQuaternion = motion.getQuaternion().clone();
  let previousProgress = 0;
  let progressRegressions = 0;

  // 逐帧实测速度与累计路径弧长：相对速度必须按**实际执行**复核，
  // 不能拿计划映射再算一遍（那还是几何层）。
  const frameArc: number[] = [];
  const frameSpeed: number[] = [];
  let travelled = 0;

  // 帧数上界：计划时长 + 收尾尾部再留 1 秒；用完还没停就如实报「未终止」。
  const maxFrames = Math.ceil((plan.duration.planned + 1.5) * fps) + 8;

  while (motion.isTraveling && frames < maxFrames) {
    motion.update(dt);
    frames += 1;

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

    // IF04：**独立**量测。位置与姿态都在 `update` 改写完之后读，
    // 速度 = 相邻交付位置之差 ÷ 这一帧真实推进的秒数（不用 `currentSpeed`）。
    const delivered = motion.getPosition();
    const deliveredQuaternion = motion.getQuaternion();
    const moved = delivered.distanceTo(deliveryAnchor);
    const actualSpeed = step > 0 ? moved / step : 0;
    const actualTurn = quaternionAngleStable(deliveryAnchorQuaternion, deliveredQuaternion);
    if (frames === 1) {
      firstFrameSpeed = actualSpeed;
      firstFrameStep = step;
    }
    deliveryMaxSpeed = Math.max(deliveryMaxSpeed, actualSpeed);
    deliveryMaxAngular = Math.max(deliveryMaxAngular, step > 0 ? actualTurn / step : 0);
    deliveryAnchor.copy(delivered);
    deliveryAnchorQuaternion.copy(deliveredQuaternion);
    travelled += moved;
    frameArc.push(travelled);
    frameSpeed.push(actualSpeed);

    const progress = motion.getProgress();
    if (progress + 1e-9 < previousProgress) progressRegressions += 1;
    previousProgress = progress;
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

  // —— 绝对速度预算：量**实际执行**，不是量计划里的那个数 ——
  const vMax = plan.speed.vMax;
  const speedRatio = vMax > 1e-9 ? deliveryMaxSpeed / vMax : Number.POSITIVE_INFINITY;
  const speedOverBudget = !(deliveryMaxSpeed <= vMax * (1 + BUDGET_TOLERANCE));

  // —— 相对速度复核：实际逐帧速度 ÷ 同一弧长比例站位的参考速度 ——
  const reference = plan.reference;
  const relative: ControllerExecutionReport['relative'] = {
    verdict: 'NOT_APPLICABLE',
    peak: 0,
    atFrame: -1,
    atArcFraction: 0,
    reference: reference ? `${reference.id}/${reference.match}` : 'none',
    samples: 0,
  };
  if (reference) {
    const total = Math.max(1e-9, travelled);
    let peak = 0;
    let atFrame = -1;
    let atFraction = 0;
    let samples = 0;
    for (let index = 0; index < frameArc.length; index += 1) {
      const fraction = frameArc[index]! / total;
      if (!(fraction > 1e-6 && fraction < 1 - 1e-6)) continue;
      const expected = referenceSpeedAt(reference, fraction);
      if (!(expected > 1e-9)) continue;
      samples += 1;
      const ratio = frameSpeed[index]! / expected;
      if (ratio > peak) {
        peak = ratio;
        atFrame = index + 1;
        atFraction = fraction;
      }
    }
    relative.peak = peak;
    relative.atFrame = atFrame;
    relative.atArcFraction = atFraction;
    relative.samples = samples;
    relative.verdict = samples === 0 ? 'NOT_APPLICABLE' : peak <= 1 + BUDGET_TOLERANCE ? 'PASS' : 'FAIL';
  }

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
  if (Math.max(maxAngularRate, deliveryMaxAngular) > maxTurnRate * (1 + BUDGET_TOLERANCE)) {
    reasons.push(`角速度峰值 ${Math.max(maxAngularRate, deliveryMaxAngular).toFixed(4)} rad/s 超上限 ${maxTurnRate}。`);
  }
  if (speedOverBudget) {
    reasons.push(
      `实测最大速度 ${deliveryMaxSpeed.toFixed(4)} 超计划 vMax ${vMax.toFixed(4)}（×${speedRatio.toFixed(3)}）。`,
    );
  }
  if (relative.verdict === 'FAIL') {
    reasons.push(
      `实测相对速度 ${relative.peak.toFixed(4)} 超参考（弧长比例 ${relative.atArcFraction.toFixed(
        3,
      )}，第 ${relative.atFrame} 帧）。`,
    );
  }
  if (finalPositionError > 1e-3) {
    reasons.push(`末位置偏差 ${finalPositionError.toFixed(6)}。`);
  }
  if (arrivalStatus === 'reached' && finalQuaternionErrorRad > EPS_SNAP_RAD * 10) {
    reasons.push(`末姿态残差 ${finalQuaternionErrorRad.toExponential(3)} rad。`);
  }

  // —— 有限性：每一个要进结论的数都要查 ——
  const nonFinite: string[] = [];
  const checkFinite = (name: string, value: number): void => {
    if (!Number.isFinite(value)) nonFinite.push(name);
  };
  checkFinite('deliveryMaxSpeed', deliveryMaxSpeed);
  checkFinite('deliveryMaxAngular', deliveryMaxAngular);
  checkFinite('maxSpeed', maxSpeed);
  checkFinite('maxAngularRate', maxAngularRate);
  checkFinite('maxFrameTurnRad', maxFrameTurnRad);
  checkFinite('maxBudgetOverrunRad', maxBudgetOverrunRad === -Infinity ? 0 : maxBudgetOverrunRad);
  checkFinite('arrivalResidualRad', arrivalResidualRad);
  checkFinite('finalPositionError', finalPositionError);
  checkFinite('finalQuaternionErrorRad', finalQuaternionErrorRad);
  checkFinite('seconds', frames / fps);
  checkFinite('speedRatio', speedRatio);
  if (nonFinite.length > 0) {
    reasons.push(`非有限输出：${nonFinite.join(', ')}。`);
  }

  let feasibility: MotionFeasibility;
  if (nonFinite.length > 0) feasibility = 'UNRESOLVED_NUMERICS';
  else if (!reproducible) feasibility = 'INFEASIBLE';
  else if (reasons.length > 0) feasibility = 'INFEASIBLE';
  else feasibility = 'VERIFIED_FEASIBLE';

  return {
    layer: 'controller',
    signature,
    reproducible,
    config: {
      strategy: plan.strategy,
      vMax,
      shapingGain: plan.speed.shapingGain,
      experiment: JSON.stringify(plan.experiment),
      fps,
      lookFieldId: plan.lookFieldId,
      pathId: context.pathId ?? 'sampler',
    },
    frames,
    seconds: frames / fps,
    maxAngularRate,
    maxAngularFrame,
    maxBudgetOverrunRad: maxBudgetOverrunRad === -Infinity ? 0 : maxBudgetOverrunRad,
    maxFrameTurnRad,
    frameBudgetRad: budget,
    maxSpeed,
    /**
     * 独立量测（IF04）：相邻**交付**位置之差 ÷ 真实步长。
     *
     * 与 `maxSpeed` 并列而不是取代它：`maxSpeed` 是控制器自报的 `currentSpeed`，
     * 会在暂停 / 收尾 / 抵达对齐时归零，用它取峰值会漏计。两个数不一样就是线索。
     */
    delivery: {
      firstFrameSpeed,
      firstFrameStep,
      maxSpeed: deliveryMaxSpeed,
      maxAngularRate: deliveryMaxAngular,
    },
    speedRatio,
    speedOverBudget,
    relative,
    arrivalStatus,
    arrivalResidualRad,
    finalPositionError,
    finalQuaternionErrorRad,
    nonFinite,
    feasibility,
    reasons,
  };
}

/**
 * 三层汇总（写进证据的那一份）。
 *
 * `overall` 的规则只有一条：**取最坏的一层**。
 *
 * | 组合 | 结论 | 理由 |
 * | --- | --- | --- |
 * | 任一层 `INFEASIBLE` | `INFEASIBLE` | 不可行比「数值拿不准」更硬 |
 * | 任一层 `UNRESOLVED_NUMERICS` | `UNRESOLVED_NUMERICS` | 拿不准就不能说可行 |
 * | 两层都 `VERIFIED_FEASIBLE` | `VERIFIED_FEASIBLE` | 几何层实际最多 `ESTIMATED`，所以这条只在测试里出现 |
 * | 其余 | `ESTIMATED` | 只证明了「没发现坏」 |
 *
 * 浏览器层**不在**这个函数里参与裁决：它只回答「渲染管线跑过、位姿序列拿到了」。
 * 把它算进 `overall` 就等于「画面能播 = 运动可行」，那正是 R1 的错误。
 */
export type ThreeLayerConfirmation = {
  geometry: { feasibility: MotionFeasibility; reasons: string[] };
  controller: ControllerExecutionReport;
  browser: { verdict: LayerVerdict; note: string };
  overall: MotionFeasibility;
  /** 合并时被压下去的那几层（审计用）：例如几何层 INFEASIBLE 压掉了控制器层的 VERIFIED。 */
  downgradedBy: MotionFeasibility[];
};

/** 可行性合并：`INFEASIBLE` > `UNRESOLVED_NUMERICS` > `ESTIMATED` > `VERIFIED_FEASIBLE`。 */
export function combineFeasibility(layers: readonly MotionFeasibility[]): MotionFeasibility {
  if (layers.includes('INFEASIBLE')) return 'INFEASIBLE';
  if (layers.includes('UNRESOLVED_NUMERICS')) return 'UNRESOLVED_NUMERICS';
  if (layers.length > 0 && layers.every((item) => item === 'VERIFIED_FEASIBLE')) return 'VERIFIED_FEASIBLE';
  return 'ESTIMATED';
}

export function summarizeConfirmation(
  geometry: { feasibility: MotionFeasibility; reasons: string[] },
  controller: ControllerExecutionReport,
  browser: { verdict: LayerVerdict; note: string } = { verdict: 'NOT_RUN', note: '未采集浏览器证据' },
): ThreeLayerConfirmation {
  const overall = combineFeasibility([geometry.feasibility, controller.feasibility]);
  const downgradedBy: MotionFeasibility[] = [];
  if (controller.feasibility === 'VERIFIED_FEASIBLE' && overall !== 'VERIFIED_FEASIBLE') {
    // 显式记下「控制器说可行、但被几何层的坏结论压住」——这正是复审要看的证据。
    downgradedBy.push(geometry.feasibility);
  }
  return { geometry, controller, browser, overall, downgradedBy };
}
