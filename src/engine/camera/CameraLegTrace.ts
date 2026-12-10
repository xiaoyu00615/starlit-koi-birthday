import { Quaternion, Vector3 } from 'three';

import { clamp } from '../math/easing';
import { forwardOf, lookRotation } from '../math/vector';
import type { OrbitLeg, OrbitPlan } from '../orbit/OrbitPlan';
import { OrbitSampler } from '../orbit/OrbitSampler';
import { CAMERA_TUNING, type CameraTuning } from './CameraConfig';
import {
  CameraMotion,
  DEVIATION_JOIN_WINDOW,
  MAX_MOTION_STEP,
  durationCeiling,
} from './CameraMotion';
import {
  createPathState,
  evaluatePathInto,
  type PathState,
} from './CameraPathEvaluation';
import { positionProgress, type SpeedProfile } from './CameraSpeedProfile';
import type { MotionPlan, MotionPlanExperiment, MotionStrategyId } from './CameraMotionPlan';
import { resolveLookAhead } from './CameraLookAhead';
import { quaternionAngleStable } from './CameraRotation';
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
  /**
   * **名义**帧时间（秒）= `帧号 ÷ fps`。
   *
   * 它保留旧口径（历史位姿指纹按它逐位对账），但**不是**引擎真正推进的时间：
   * `CameraMotion.update` 会把步长夹紧到 0.1 s，低帧率下两者会差出整倍。
   * 要「实际推进了多少」请用 `tActual`（A07 的判据对象）。
   */
  t: number;
  /** **真实**累计推进时间（秒）：`Σ 本帧实际步长`，夹紧之后的值。 */
  tActual: number;
  /** 引擎帧编号（0 = 起飞前那一刻）。浏览器证据用的也是这个编号。 */
  index: number;
  /** 第几段（多段连飞时从 0 开始）。单段恒为 0。 */
  legIndex: number;
  /** 段标识：`fromId→toId`。跨稿对账用它，不用编号。 */
  legId: string;
  /** **航段局部时间**（秒）：本段起飞以来的真实推进时间，A04 的判据对象。 */
  localT: number;
  /** 线性进度（时间进度）。 */
  raw: number;
  /** 位置进度（缓动后的 s）。 */
  eased: number;
  u: number | null;
  /** 摄像机位置 `P`。 */
  position: [number, number, number];
  /** 本帧轨道点 `R`（可见星轨上的点）。 */
  railPoint: [number, number, number];
  /** 本帧前视目标。 */
  lookTarget: [number, number, number];
  /** 伴轨偏移模长 `‖O‖`（设计值，不含偏离补偿）。 */
  offsetLength: number;
  /** 相邻帧伴轨偏移的变化量 `‖O_n − O_{n−1}‖`（世界单位）。 */
  offsetDelta: number;
  /** 起点偏离补偿的本帧施加量模长 `‖D‖`（已衰减）。 */
  deviationLength: number;
  /** 相邻帧偏离补偿的变化量 `‖D_n − D_{n−1}‖`。 */
  deviationDelta: number;
  /** 本帧位移 `‖P_n − P_{n−1}‖`（世界单位）。 */
  step: number;
  /** 本帧轨道点位移 `‖R_n − R_{n−1}‖`：与 `step` 对照就能看出「偏移走了多少」。 */
  railStep: number;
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
  /**
   * ⑤ 本帧**限速实际转过**的角（度）。
   *
   * 与 `angularSpeedDeg` 的区别：后者是「上一帧输出 → 本帧输出」的夹角，
   * 末帧还包含 ⑥ 的对齐量；这个只量 ⑤ 那一步。
   */
  limitedStepDeg: number;
  /** ⑤ 输出与 ④ 目标的夹角（度）：本帧被限速截掉的需求量。 */
  limitShortfallDeg: number;
  /** ⑤ 输出与抵达目标构图的夹角（度），**⑥ 执行之前**取样。 */
  preSnapResidualDeg: number;
  /** 本帧是否执行了 ⑥（末帧对齐）。 */
  snapped: boolean;
  /**
   * 本帧是否走了正常的 ⑤ 限速路径。
   *
   * `false` 只出现在一条路径上：`solve` 的「目标与镜头重合」早退
   * （抵达时构图偏移为零，视线落点恰好等于镜头位置）。那时 ⑤ 与 ⑥ 都不执行，
   * 末帧对齐改由 `CameraMotion` 的抵达分支完成——判据必须知道这件事，
   * 否则会把「没跑」读成「跑了但转角为零」。
   */
  stepped: boolean;
  /** 视线落点与镜头重合 ⇒ 求解器提前返回（等价 `!stepped`，但必须单独记）。 */
  degenerateLookTarget: boolean;
  /** 本帧执行了 ⑤ 限速器（早退帧为 false）。 */
  limiterExecuted: boolean;
  /** 本帧执行了 ⑥ 求解器内末帧对齐（早退帧为 false）。 */
  solverSnapExecuted: boolean;
  /** 本帧执行了 `CameraMotion` 抵达分支的对齐。 */
  motionSnapExecuted: boolean;
  /** 控制器本帧是否判定**已经**到达精确构图（R1-04：超预算时为 false）。 */
  arrivalReached: boolean;
  /** 控制器本帧是否**拒绝**了超预算的强制对齐（诊断量）。 */
  arrivalRefused: boolean;
  /** 求解器本帧收到的 `raw`（归一化时间进度）与步长：量测要能复算，不能靠猜。 */
  probeRaw: number;
  probeDelta: number;
  /** 限速前的目标朝向 `[x, y, z, w]`。 */
  demandQuaternion: [number, number, number, number];
  /** 限速后的朝向 `[x, y, z, w]`。 */
  limitedQuaternion: [number, number, number, number];
  /** 强制对齐后的朝向 `[x, y, z, w]`（非末帧与 `limited` 相同）。 */
  alignedQuaternion: [number, number, number, number];
  /**
   * 本帧**实际交付**的朝向 `[x, y, z, w]`。
   *
   * 它与 `alignedQuaternion` 通常相同，唯一例外是「目标与镜头重合」的早退帧：
   * 那时 `solve` 不执行 ⑥，对齐改由 `CameraMotion` 的抵达分支完成，`aligned`
   * 记的是早退前的输出。判据要用这个字段，不能用 `aligned` 去推。
   */
  outputQuaternion: [number, number, number, number];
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
  /** 抵达融合真正结束的进度（`< 1`）；`[outroSettleEnd, 1]` 是收尾窗口。 */
  outroSettleEnd: number;
  /** 收尾窗口时长（秒）。 */
  arrivalSettleSeconds: number;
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
  /**
   * 同上的**体内**版本：不含末帧。
   *
   * 为什么必须分开：抵达那一帧 `CameraMotion` 把 `speed` 置 0（镜头停了），
   * 于是 `maxSpeedStep` 里必然出现 `v / dt` 的尖峰，**它随帧率线性放大**
   * （60 fps 是 60v，240 fps 是 240v）。拿它做「帧率收敛」判据会得到
   * 「所有航段都不收敛」这种伪结论——RED 阶段实测 42/42 全红就是这么来的。
   * 判「有没有顿挫」要看飞行过程中的加减速，这个字段才是那个量。
   */
  maxAccelBody: number;
  /** 抵达那一帧的对齐幅度（度）。 */
  arrivalSnapDeg: number;
  /**
   * ⚠️ **`arrivalSnapDeg` 是结构性的 0**（F15）：`solve` 的 ⑥ 已经 `out.copy(endQuaternion)`，
   * `CameraMotion` 再量同一个对象与 `endQuaternion` 的夹角，只能得到 0。
   * 因此下面四个量取代它作判据，旧字段保留只为兼容既有测试与历史数据。
   */
  /** 末帧两帧之间的**整步**转角（度）。 */
  lastFrameAngleDeg: number;
  /** 末帧 ⑥ **之前**的残差（度）：真实「强制对齐补了多少」。 */
  preSnapResidualDeg: number;
  /** 末帧 ⑥ 实际补上的角（度）＝ `aligned` 与 `limited` 的夹角。 */
  snapCorrectionDeg: number;
  /** 末帧实际角速度（度 / 秒）＝ `lastFrameAngleDeg / dt`。 */
  lastFrameRateDeg: number;
  /** 出发融合结束后第一帧的**绝对**视线误差（度）：判据 #8 的直接来源。 */
  introResidualDeg: number;
  /**
   * 轨道参考速度峰（世界单位 / 秒）＝ **本段**弧长 × |Δ本段进度| / dt 的最大值。
   *
   * B00-2 修的是这里：旧写法乘的是 `Σ 所有段弧长`，而 `eased` 在段切换时
   * 从 1 跳回 0（每段各有自己的进度），于是「跨段那一帧」会算出一个
   * `Σarc / dt` 的假峰——多段连飞时这个数完全不是速度。
   * 现在跨段帧**不参与**该量的计算，段切换单独记（见 `maxLegBoundaryStep`）。
   */
  railPeakSpeed: number;
  /** 轨道点的**物理**速度峰（世界单位 / 秒）＝ `‖ΔR‖ / dt` 的最大值。 */
  railPeakSpeedPhysical: number;
  /** 段切换次数（多段连飞时 = 段数 − 1）。 */
  legBoundaries: number;
  /** 段切换那一帧的位移最大值（世界单位）：连续性要看它，不能混进速度。 */
  maxLegBoundaryStep: number;
  /** 镜头实际速度峰（世界单位 / 秒）＝ `|ΔP| / dt` 的最大值（**含抵达帧**）。 */
  cameraPeakSpeed: number;
  /** 曲率峰值（1 / 世界单位）与半径最小值（世界单位）。 */
  maxCurvature: number;
  minRadius: number;
  /** 采样帧数。 */
  frames: number;
  /** 本段（或多段之和）的计划时长：`DurationAdjustment.actual` 的合计（秒）。 */
  plannedDuration: number;
  /** 时长天花板 `Σ min(base×2.5, 8)`：判「计划时长本身有没有越界」的直接对照。 */
  ceiling: number;
  /**
   * 实测引擎时间与计划时长之差（秒）。
   *
   * `traceLegs` 跑到 `isTraveling` 变假为止，末帧 `t = N·dt`，
   * 而 `elapsed` 被夹到恰好 `plannedDuration`，所以
   * `measuredDuration − plannedDuration ∈ [0, 一帧]`。它**不是**天花板失效，
   * 是帧量化。A07 要求把「计划时长满足天花板」与「实测时长被帧量化」分开判。
   */
  frameQuantization: number;
  /** 参与连飞的段数。 */
  legs: number;
  /** 镜头实际走过的路径长度 `Σ‖ΔP‖`（世界单位）：**不是**轨道弧长。 */
  pathLength: number;
  /** 轨道点走过的长度 `Σ‖ΔR‖`：与 `pathLength` 对照可看出偏移贡献了多少路。 */
  railPathLength: number;
  /** 伴轨偏移变化速度峰 `max ‖ΔO‖/dt`（世界单位 / 秒）。 */
  offsetPeakSpeed: number;
  /** 起点偏离补偿变化速度峰 `max ‖ΔD‖/dt`（世界单位 / 秒）。 */
  deviationPeakSpeed: number;
  /** 单帧位移峰值（世界单位）：与 `cameraPeakSpeed` 同源，只是不除 dt。 */
  maxStep: number;
};

/**
 * 一段飞行的**计划期账本**（A04 / A07 的直接证据）。
 *
 * 它回答「这一段按什么算的」：计划时长是延长后的实际值，天花板是
 * `min(base×2.5, 8)`，窗口与时序映射都是起飞那一刻定的。
 * 量测若要按「本段自己的」时间基准重算，必须从这里取，而不是从多段合计里反推。
 */
export type LegRunSummary = {
  legIndex: number;
  fromId: string;
  toId: string;
  /** 本段的实际计划时长（`DurationAdjustment.actual`）。 */
  plannedDuration: number;
  /** 本段的几何基础时长。 */
  baseDuration: number;
  /** 本段的天花板 `min(base×2.5, 8)`。 */
  ceiling: number;
  introEnd: number;
  outroStart: number;
  capped: boolean;
  /** 是否启用了曲率自适应时间映射。 */
  shaped: boolean;
  /** 抵达融合**真正结束**的进度（`< 1`）：之后是收尾窗口（C04）。 */
  outroSettleEnd: number;
  /** 收尾窗口时长（秒）。 */
  arrivalSettleSeconds: number;
  /** 本段实际推进的帧数。 */
  frames: number;
  /** 本段的物理弧长（世界单位）：**不是**「多段之和」，跨段量测必须按段取。 */
  arcLength: number;
  /** 本段的起点偏离补偿满额模长（`‖D‖`，段首那一刻）：0 表示起点就在轨道上。 */
  deviationFull: number;
  /** 同一份偏离的**向量**（满额，未按 `q` 衰减）：量测重算规划路径要用它。 */
  deviation: [number, number, number];
};

export type LegTrace = {
  summary: LegTraceSummary;
  frames: LegTraceFrame[];
  /** 几何采样（默认 1200 点，与时间无关）。 */
  geometry: LegGeometryPoint[];
  /** 每段的计划期账本，与 `frame.legIndex` 对齐。 */
  legRuns: LegRunSummary[];
  /**
   * 首段的**不可变计划**（R1-02「规划器是唯一权威入口」的证据载体）。
   *
   * 量测要能回答「时长 / 窗口 / 映射 / 可行性到底是规划给的，还是控制器自己又算了一遍」，
   * 就只能把规划本身带出来。多段连飞时首段之外的计划见 `legRuns`，
   * 完整计划由调用方逐段取（`CameraMotion.motionPlan`）。
   */
  plan: MotionPlan | null;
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
  /** 时间—位置映射策略身份（C06）：`'legacy'` = 基线/方案 A，`'cap'` = 速度上限分配。 */
  shapingMode?: 'legacy' | 'cap';
  /** `'cap'` 模式的绝对速度上限（世界单位 / 秒）。 */
  capSpeed?: number;
  /** 运动规划策略身份（V0…V4）。省略时由控制器按 `shapingMode` 自选。 */
  motionStrategy?: MotionStrategyId;
  /** 规划期实验开关（R1-03 / R1-05 隔离实验用）。生产路径不传。 */
  motionExperiment?: MotionPlanExperiment;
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
  const motion = new CameraMotion({
    sampler,
    tuning,
    speedShaping: options.speedShaping ?? 0,
    shapingMode: options.shapingMode,
    capSpeed: options.capSpeed,
    motionStrategy: options.motionStrategy,
    motionExperiment: options.motionExperiment,
  });
  const firstLeg = legs[0]!;

  const start = resolveStart(plan, firstLeg, tuning, offset, options);
  motion.setPose(start.position, start.quaternion, start.u);

  const arrival = sampler.arrivalFrame(firstLeg);
  const endRail = arrival ? arrival.railPoint : sampler.sample(firstLeg, 1).rail;
  const endLookAt = endLookAtFor(endRail, tuning, offset);

  motion.travelOrbit(firstLeg, endLookAt);

  const frames: LegTraceFrame[] = [];
  const dt = 1 / Math.max(1, fps);
  // 帧预算必须按**所有段**的时长算，不能只看首段。
  //
  // 早先写的是 `ceil((adjustment.actual + 1) * fps) + 8`：单段没问题，
  // 但方案 C 的分段穿越（`splitLegAtNodes` 给出 6 段）会在第二段中途被截断，
  // 末帧停在半路。RED 阶段实测：departure→guardian 切段后只剩 230 帧，
  // 末帧落在 u=0.147，离抵达位 23.6 u——看起来像「切段导致不收敛」，
  // 其实只是量测长度不够。
  //
  // 每段最多延长到 `min(2.5×base, 8s)`（`durationCeiling`），所以帧预算必须
  // 按** ceilings 之和**算，而不是按几何基础时长。早先写 `max(base*3, base+1)`：
  // 2.5× 的倍数落在 3× 之内看着够用，但只要产品参数（`TURN_DURATION_FACTOR` /
  // `MAX_TURN_DURATION`）被调整，预算就会**先把量测截断**，看起来像「不收敛」。
  // 这是量测契约的一部分：帧预算只能是计划时长的上界，不能是另一套估计。
  const frameBudgetSeconds = legs.reduce(
    (sum, item) =>
      sum +
      Math.max(
        durationCeiling(item.duration) + 1,
        // 实验开关可以把上限放宽（`ceiling: 'extended'`）或改基础时长；量测预算
        // 必须跟着放开，否则「不收敛」只是被帧数截断的假象。
        options.motionExperiment ? item.duration * 12 + 41 : 0,
      ),
    1,
  );
  // 帧预算按**引擎实际步长**算，不是名义 `1/fps`：`update` 会把步长夹到
  // `MAX_MOTION_STEP`（0.1 s），fps < 10 时一帧只推进 0.1 s，需要的帧数更多。
  // 用名义步长会把低帧率的量测**截断**在半路（看起来像「不收敛」）。
  const engineStep = Math.min(dt, MAX_MOTION_STEP);
  const maxFrames = options.maxFrames ?? Math.ceil(frameBudgetSeconds / engineStep) + 8;

  // 需求角速度用更细的步长算：60fps 的步长会把急弯的峰值抹平
  // （实测峰 2152°/s 在 1/60 步长下只读到 640）。
  const demandStep = 1 / 240;

  // —— 每段的计划期账本（A04 / A07）——
  //
  // 每段自己的**计划时长 / 基础时长 / 时间映射 / 融合窗口**都在起飞那一刻记下来。
  // 量测必须用这一段自己的时间基准：早先传的是「多段全局累计 t + 基础时长」，
  // 第 2 段起 `raw = t / base` 立刻大于 1 并被夹到 1，需求角速度整段读成末值。
  const runs: LegRun[] = [];
  let engineTime = 0;
  let activeRun: LegRun = beginRun(motion, firstLeg, 0, 0);
  runs.push(activeRun);

  // 首帧：`motion.pathState` 还没被推进过，用采样器在 q=0 处的几何（R、O）
  // 加**实际起点位姿**反解偏离补偿 D，与 `CameraMotion.travelOrbit` 的定义一致。
  const initialState = evaluatePathInto(
    createPathState(),
    sampler,
    firstLeg,
    0,
    null,
    DEVIATION_JOIN_WINDOW,
  );
  const startPosition = motion.getPosition();
  initialState.deviation.copy(startPosition).sub(initialState.position);
  initialState.deviationLength = initialState.deviation.length();
  initialState.deviationFull = initialState.deviationLength;
  initialState.position.copy(startPosition);

  let previousQuaternion: Quaternion | null = null;
  let previousTime = 0;
  let guard = 0;
  let index = 0;
  let hasPrevious = false;
  const previousPosition = new Vector3();
  const previousRail = new Vector3();
  const previousOffset = new Vector3();
  const previousDeviation = new Vector3();

  const push = (path: PathState, raw: number): void => {
    // 位置取**实际交付**的值（`CameraMotion` 的 position），不是路径求值的副本：
    // 抵达那一帧控制器会把位姿对齐到 `finalPosition`，两者可能差 1 ulp。
    // 量测要记录「屏幕上那一帧在哪」，所以以交付值为准；
    // `R / O / D` 仍来自路径求值——它们是几何量，不受末帧对齐影响。
    const delivered = motion.getPosition();
    const quaternion = motion.getQuaternion();
    const lookTarget = motion.lookAheadTarget.clone();
    const forward = forwardOf(quaternion, new Vector3());
    const travelDirection = motion.travelDirection(new Vector3());
    const deg = (radians: number): number => (radians * 180) / Math.PI;

    const toTarget = lookTarget.clone().sub(delivered);
    const lookError = toTarget.lengthSq() < 1e-18 ? 0 : angleBetweenDirections(forward, toTarget.normalize());
    const headingError =
      travelDirection === null ? 0 : angleBetweenDirections(forward, travelDirection);

    // 角速度必须除**这一帧真正推进的时间**，不是名义 `1/fps`：
    // 低帧率下 `update` 会把步长夹到 0.1 s（fps=5 名义 0.2 s），除 nominal 会把
    // 角速度少报一半。60 fps 及以上时两者逐位相同。
    const frameSeconds = hasPrevious ? engineTime - previousTime : dt;
    const angular =
      previousQuaternion === null || !(frameSeconds > 1e-9)
        ? 0
        : rotationBetween(previousQuaternion, quaternion) / frameSeconds;
    previousQuaternion = quaternion;
    previousTime = engineTime;

    // 四个「这一帧走了多少」的量分开记：位移、轨道位移、偏移变化、偏离补偿变化。
    // 只报位移会看不出「多出来的路是偏移走的还是偏离补偿走的」（A03）。
    const step = hasPrevious ? delivered.distanceTo(previousPosition) : 0;
    const railStep = hasPrevious ? path.rail.distanceTo(previousRail) : 0;
    const offsetDelta = hasPrevious ? path.offset.distanceTo(previousOffset) : 0;
    const deviationDelta = hasPrevious ? path.deviation.distanceTo(previousDeviation) : 0;

    previousPosition.copy(delivered);
    previousRail.copy(path.rail);
    previousOffset.copy(path.offset);
    previousDeviation.copy(path.deviation);
    hasPrevious = true;

    const probe = motion.orientationProbe;
    const flags = motion.solverFlags;

    frames.push({
      t: index * dt,
      tActual: engineTime,
      index,
      legIndex: activeRun.index,
      legId: `${activeRun.leg.fromId}→${activeRun.leg.toId}`,
      localT: engineTime - activeRun.startEngineTime,
      raw,
      eased: path.q,
      u: path.u,
      position: [delivered.x, delivered.y, delivered.z],
      railPoint: [path.rail.x, path.rail.y, path.rail.z],
      lookTarget: [lookTarget.x, lookTarget.y, lookTarget.z],
      offsetLength: path.offsetLength,
      offsetDelta,
      deviationLength: path.deviationLength,
      deviationDelta,
      step,
      railStep,
      lookErrorDeg: (lookError * 180) / Math.PI,
      headingErrorDeg: (headingError * 180) / Math.PI,
      angularSpeedDeg: (angular * 180) / Math.PI,
      requiredRateDeg: requiredRateAt(
        sampler,
        activeRun.leg,
        activeRun.plannedTuning,
        activeRun.plannedDuration,
        raw,
        demandStep,
        activeRun.profile,
        activeRun.deviation.vector,
      ),
      curvature: curvatureAt(sampler, path.u),
      speed: motion.currentSpeed,
      cruise: raw > activeRun.introEnd && raw < activeRun.outroStart,
      limitedStepDeg: deg(probe.limitedStepRad),
      limitShortfallDeg: deg(probe.limitShortfallRad),
      preSnapResidualDeg: deg(probe.preSnapResidualRad),
      snapped: probe.snapped,
      stepped: probe.stepped,
      degenerateLookTarget: flags.degenerateLookTarget,
      limiterExecuted: flags.limiterExecuted,
      solverSnapExecuted: flags.solverSnapExecuted,
      motionSnapExecuted: flags.motionSnapExecuted,
      // R1-04 / C00-4a：抵达是**条件判定**，不是一个由 `traveling=false` 推出来的事实。
      // 量测必须拿到控制器自己的结论，否则「拒绝了强制对齐」会被读成「已经抵达」。
      arrivalReached: motion.didReachArrival,
      arrivalRefused: motion.didRefuseArrivalSnap,
      probeRaw: probe.raw,
      probeDelta: probe.delta,
      demandQuaternion: [probe.demand.x, probe.demand.y, probe.demand.z, probe.demand.w],
      limitedQuaternion: [probe.limited.x, probe.limited.y, probe.limited.z, probe.limited.w],
      alignedQuaternion: [probe.aligned.x, probe.aligned.y, probe.aligned.z, probe.aligned.w],
      outputQuaternion: [quaternion.x, quaternion.y, quaternion.z, quaternion.w],
    });
  };

  push(initialState, 0);
  index = 1;

  let legIndex = 0;

  while (legIndex < legs.length && guard < maxFrames) {
    while (motion.isTraveling && guard < maxFrames) {
      guard += 1;
      motion.update(dt);
      // 引擎时间按**真正推进了多少**累加，不是 `帧号 ÷ 名义 fps`。
      // `CameraMotion.update` 会把步长夹紧到 0.1 s：fps=5 时名义步长 0.2 s，
      // 80 帧就是「16 s」，而引擎里其实只走了 8 s——这正是 A07 要分开的两个时间。
      engineTime += motion.lastDelta;
      push(motion.pathState, motion.getProgress());
      index += 1;
    }

    legIndex += 1;
    const next = legs[legIndex];

    if (!next || guard >= maxFrames) {
      break;
    }

    // 接上下一段：起点就是此刻的位姿（`travelOrbit` 自己取），终点构图换下一颗星。
    const nextArrival = sampler.arrivalFrame(next);
    const nextRail = nextArrival ? nextArrival.railPoint : sampler.sample(next, 1).rail;
    motion.travelOrbit(next, endLookAtFor(nextRail, tuning, offset));
    activeRun = beginRun(motion, next, runs.length, engineTime);
    runs.push(activeRun);
  }

  const geometry = legs.flatMap((item) =>
    sampleLegGeometry(sampler, item, options.geometryPoints ?? 1200),
  );

  const plannedDuration = runs.reduce((sum, run) => sum + run.plannedDuration, 0);
  // 实测时长取**真实推进时间**：低帧率下名义 `帧号 ÷ fps` 会把它放大整倍。
  const measuredDuration =
    frames.length > 0 ? (frames[frames.length - 1]!.tActual ?? 0) : plannedDuration;

  const legRuns: LegRunSummary[] = runs.map((run) => ({
    legIndex: run.index,
    fromId: run.leg.fromId,
    toId: run.leg.toId,
    plannedDuration: run.plannedDuration,
    baseDuration: run.baseDuration,
    ceiling: durationCeiling(run.baseDuration),
    introEnd: run.introEnd,
    outroStart: run.outroStart,
    outroSettleEnd: run.outroSettleEnd,
    arrivalSettleSeconds: run.arrivalSettleSeconds,
    capped: run.capped,
    shaped: run.profile !== null,
    frames: frames.filter((frame) => frame.legIndex === run.index).length,
    arcLength: run.leg.arcLength,
    deviationFull: run.deviation.full,
    deviation: [run.deviation.vector.x, run.deviation.vector.y, run.deviation.vector.z],
  }));

  const summary = summarize(frames, geometry, {
    duration: measuredDuration,
    plannedDuration,
    ceiling: runs.reduce((sum, run) => sum + durationCeiling(run.baseDuration), 0),
    baseDuration: runs[0]!.baseDuration,
    capped: runs.some((run) => run.capped),
    introEnd: runs[0]!.introEnd,
    outroStart: runs[0]!.outroStart,
    outroSettleEnd: runs[0]!.outroSettleEnd,
    arrivalSettleSeconds: runs[0]!.arrivalSettleSeconds,
    arrivalSnapDeg: (motion.arrivalSnapAngle * 180) / Math.PI,
    fps,
    legArcLengths: legs.map((item) => item.arcLength),
    legs: runs.length,
    planGeneration: motion.planSnapshot.generation,
  });

  return { summary, frames, geometry, legRuns, plan: motion.motionPlan };
}

/**
 * 一段的**起点偏离补偿**快照（B00-1）。
 *
 * 需求角速度要在「镜头真正会走的那条路」上量。接轨窗口里镜头不在参考路径上，
 * 两条路的视线方向差得出来——所以段首那一刻的满额 `D` 必须留在这里，
 * 而不是每帧从控制器要（那会拿到已衰减的值，且多段连飞时还可能拿错段）。
 */
type LegDeviation = {
  vector: Vector3;
  /** 满额模长 `‖D‖`；0 表示起点就在计划位上。 */
  full: number;
};

/** 一段的计划期账本：起飞那一刻读一次，之后只读。 */
type LegRun = {
  leg: OrbitLeg;
  deviation: LegDeviation;
  /** 第几段（0 起）。 */
  index: number;
  /** 本段起飞时的真实引擎时间（秒）。 */
  startEngineTime: number;
  /** 本段的**实际计划时长**（`DurationAdjustment.actual`，不是基础时长）。 */
  plannedDuration: number;
  /** 本段的几何基础时长。 */
  baseDuration: number;
  /** 本段的时间—位置映射（未启用曲率自适应时为 null）。 */
  profile: SpeedProfile | null;
  /** 本段生效的那份参数（起飞快照，不是「现在舞台收到的」）。 */
  plannedTuning: CameraTuning;
  introEnd: number;
  outroStart: number;
  outroSettleEnd: number;
  arrivalSettleSeconds: number;
  capped: boolean;
};

/**
 * 起飞后立刻读一次本段的计划参数。
 *
 * 必须**在 `travelOrbit` 之后**调用：时长、窗口、时间映射都是那次调用算出来的。
 * 提前读会拿到上一段的值（或全零），这是 A04 那类时间基准错位的同一种病。
 */
function beginRun(
  motion: CameraMotion,
  leg: OrbitLeg,
  index: number,
  startTime: number,
): LegRun {
  const windows = motion.blendWindows;
  const deviation = motion.plannedDeviation.clone();
  return {
    leg,
    deviation: { vector: deviation, full: deviation.length() },
    index,
    startEngineTime: startTime,
    plannedDuration: motion.durationSeconds,
    baseDuration: motion.durationAdjustment.base,
    profile: motion.activeSpeedProfile,
    plannedTuning: motion.planSnapshot.tuning,
    introEnd: windows.introEnd,
    outroStart: windows.outroStart,
    outroSettleEnd: windows.outroSettleEnd,
    arrivalSettleSeconds: motion.arrivalSettleDuration,
    capped: motion.durationAdjustment.capped,
  };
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

/**
 * 两个四元数之间的夹角（度），入参是 `[x, y, z, w]` 元组。
 *
 * **A06 起改用数值稳定式**（`quaternionAngleStable`：半角 `atan2`），
 * 不再用 `2·acos|dot|`：后者在 0 与 180° 两端导数发散，而 `preSnapResidual`
 * 的判据恰好是 1e-6 rad，正落在它的不稳定区。
 *
 * 只改量测：生产侧（时长预算、限速、末帧对齐）仍用 `angleBetweenQuaternions`。
 */
const tupleA = new Quaternion();
const tupleB = new Quaternion();

/** `[x, y, z, w]` → 夹角（度），走数值稳定式。 */
function quaternionAngleDeg(
  a: readonly [number, number, number, number],
  b: readonly [number, number, number, number],
): number {
  tupleA.set(a[0], a[1], a[2], a[3]);
  tupleB.set(b[0], b[1], b[2], b[3]);
  return (quaternionAngleStable(tupleA, tupleB) * 180) / Math.PI;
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
 * 某个**航段局部进度** `raw` 处「理想轨迹」的视线方向变化率（度 / 秒）。
 *
 * 理想轨迹 = 不做阻尼、不限速，位置就是 `sampler.sample(leg, s(raw, profile))`，
 * 朝向就是「看向本帧前视目标」。这个数回答的是「这条路要求镜头转多快」，
 * 与实际角速度无关；两者之差才是控制器跟不上的量。
 *
 * ## A04：时间基准只用**这一段自己的**
 *
 * 入参是 `raw`（本段归一化时间进度 0→1）与 `duration`（本段的**实际计划时长**，
 * 即 `DurationAdjustment.actual`），不是「多段累计秒数」也不是「几何基础时长」。
 *
 * 旧写法传的是 `t / base`：多段连飞时 `t` 是全局累计，第 2 段起 `raw > 1`
 * 立刻被夹到 1（需求角速度整段读成末值）；单段时 `base ≤ actual`，于是
 * `raw` 又系统性偏大，量到的不是这一帧在曲线上的位置。两种错位都只影响量测，
 * 但量测错了就没法判「控制器跟不跟得上」。
 *
 * ## 为什么用中心差分
 *
 * 中心差分 `(dir(raw−h) → dir(raw+h))` 的截断误差是 `O(h²)`，前向差分是 `O(h)`；
 * 分母取**两点的真实时间跨度**（而不是标称 `demandStep`），端点上被夹紧之后
 * 跨度自然变小，比值仍然成立，不会凭空放大成峰。
 *
 * `demandStep` 取 1/240 秒：60fps 的步长会把急弯的峰值抹平
 * （实测同一处需求峰在 1/60 步长下只读到 640°/s，在 1/240 下是 2152°/s）。
 */
function requiredRateAt(
  sampler: OrbitSampler,
  leg: OrbitLeg,
  tuning: CameraTuning,
  duration: number,
  raw: number,
  demandStep: number,
  profile: SpeedProfile | null,
  deviation: Vector3 | null = null,
): number {
  const safeDuration = Math.max(1e-6, duration);
  const halfRaw = (demandStep * 0.5) / safeDuration;
  const beforeRaw = clamp(raw - halfRaw, 0, 1);
  const afterRaw = clamp(raw + halfRaw, 0, 1);
  const seconds = (afterRaw - beforeRaw) * safeDuration;

  if (!(seconds > 1e-9)) {
    return 0;
  }

  const before = idealLookDirection(sampler, leg, tuning, safeDuration, beforeRaw, profile, deviation);
  const after = idealLookDirection(sampler, leg, tuning, safeDuration, afterRaw, profile, deviation);

  if (before === null || after === null) {
    return 0;
  }

  return (angleBetweenDirections(before, after) * 180) / Math.PI / seconds;
}

/**
 * 理想轨迹在**本段进度 `raw`** 处的视线方向（单位向量）。
 *
 * 位置取自采样器、前视目标取自同一个 `resolveLookAhead`，所以这里量到的
 * 就是「几何要求」，不掺任何控制器的滞后。
 */
function idealLookDirection(
  sampler: OrbitSampler,
  leg: OrbitLeg,
  tuning: CameraTuning,
  duration: number,
  raw: number,
  profile: SpeedProfile | null,
  deviation: Vector3 | null = null,
): Vector3 | null {
  const clamped = clamp(raw, 0, 1);
  const eased = positionProgress(profile, clamped);
  // 位置走**与产品同一个**求值函数。`deviation` 是本段**起飞那一刻**的满额值：
  // `evaluatePathInto` 会按 `q` 自己衰减它，所以这里传满额、不传「当前残值」。
  //
  // B00-1 之前这里恒传 `null`，等于在**参考路径**上量需求；接轨窗口里镜头其实
  // 走在另一条路上（段首要抹掉最多 7 个单位），那段的需求角速度因此被低估。
  const sample = evaluatePathInto(demandPath, sampler, leg, eased, deviation, DEVIATION_JOIN_WINDOW);
  const position = sample.position.clone();

  // 速度用同一段轨迹的有限差分：前视距离依赖它，别处给不出更准的值。
  const probeRaw = clamp(clamped + 1e-3, 0, 1);
  const probe = evaluatePathInto(
    demandProbe,
    sampler,
    leg,
    positionProgress(profile, probeRaw),
    deviation,
    DEVIATION_JOIN_WINDOW,
  );
  const probeSeconds = Math.max(1e-6, (probeRaw - clamped) * duration);
  const speed = position.distanceTo(probe.position) / probeSeconds;

  const look = resolveLookAhead(sampler, leg, position, sample.u, speed, tuning);
  const direction = new Vector3().subVectors(look.target, position);

  return direction.lengthSq() < 1e-12 ? null : direction.normalize();
}

/** 需求角速度求值用的两份复用状态（每帧最多各用一次）。 */
const demandPath = createPathState();
const demandProbe = createPathState();

function summarize(
  frames: LegTraceFrame[],
  geometry: LegGeometryPoint[],
  meta: {
    duration: number;
    plannedDuration: number;
    ceiling: number;
    baseDuration: number;
    capped: boolean;
    introEnd: number;
    outroStart: number;
    outroSettleEnd: number;
    arrivalSettleSeconds: number;
    arrivalSnapDeg: number;
    fps: number;
    /** 逐段弧长（世界单位），下标与 `frame.legIndex` 对齐：跨段量测按段取。 */
    legArcLengths: readonly number[];
    /** 参与连飞的段数。 */
    legs: number;
    /** 最后一次 `travelOrbit` 的计划代数（A09 的 effective 版本号来源）。 */
    planGeneration: number;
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

  // —— R2/RED 新增：四个抵达量 + 出发绝对残余 + 两个速度峰 ——
  //
  // lastFrameAngle 用 `angularSpeedDeg · 本帧真实步长` 而不是再存一份四元数：
  // `angularSpeedDeg` 本身就是 `rotationBetween(上一帧, 本帧) / 步长`，
  // 两者相乘**恒等**于那个夹角，不是近似（避免「减一个限速步长」的推导）。
  const last = frames.length > 0 ? frames[frames.length - 1] : undefined;
  const lastStepSeconds =
    frames.length > 1 ? last!.tActual - frames[frames.length - 2]!.tActual : dt;
  const lastFrameAngleDeg = last ? last.angularSpeedDeg * lastStepSeconds : 0;
  const preSnapResidualDeg = last ? last.preSnapResidualDeg : 0;
  const snapCorrectionDeg = last
    ? quaternionAngleDeg(last.limitedQuaternion, last.outputQuaternion)
    : 0;

  const introFrame = frames.find((frame) => frame.raw >= meta.introEnd - 1e-9);
  const introResidualDeg = introFrame ? introFrame.lookErrorDeg : Number.NaN;

  let maxAccelBody = 0;

  for (let index = 1; index < frames.length - 1; index += 1) {
    const previous = frames[index - 1]!;
    const current = frames[index]!;
    const seconds = Math.max(1e-9, current.tActual - previous.tActual);
    if (Number.isFinite(previous.speed) && Number.isFinite(current.speed)) {
      maxAccelBody = Math.max(maxAccelBody, Math.abs(current.speed - previous.speed) / seconds);
    }
  }

  let railPeakSpeed = 0;
  let railPeakSpeedPhysical = 0;
  let legBoundaries = 0;
  let maxLegBoundaryStep = 0;
  let cameraPeakSpeed = 0;
  let offsetPeakSpeed = 0;
  let deviationPeakSpeed = 0;
  let maxStep = 0;
  let pathLength = 0;
  let railPathLength = 0;

  for (let index = 1; index < frames.length; index += 1) {
    const previous = frames[index - 1]!;
    const current = frames[index]!;
    // 步长一律取**这一帧真实的引擎时间差**：`dt` 只是名义值，低帧率下会被夹紧。
    const seconds = Math.max(1e-9, current.tActual - previous.tActual);

    // 段切换帧单独记：`eased` 会从上一段的 1 跳回本段的 0，两者不是同一个进度，
    // 相减得到「差一整段」——它既不是速度也不是跳变（位置是连续的）。
    // 旧写法正是把这一帧当速度算，于是多段连飞时 `railPeakSpeed ≈ Σarc/dt`。
    if (current.legIndex !== previous.legIndex) {
      legBoundaries += 1;
      maxLegBoundaryStep = Math.max(maxLegBoundaryStep, current.step);
      railPeakSpeedPhysical = Math.max(railPeakSpeedPhysical, current.railStep / seconds);
      continue;
    }

    const legArc = meta.legArcLengths[current.legIndex] ?? 0;
    const easedStep = Math.abs(current.eased - previous.eased);
    if (Number.isFinite(easedStep)) {
      railPeakSpeed = Math.max(railPeakSpeed, (easedStep * legArc) / seconds);
    }
    railPeakSpeedPhysical = Math.max(railPeakSpeedPhysical, current.railStep / seconds);

    // 位移、轨道位移、偏移变化、偏离补偿变化：四个量分开记。
    // 「原始星轨长度」不等于「镜头路径长度」——本段两者都在这里算出来，供报告对照。
    maxStep = Math.max(maxStep, current.step);
    pathLength += current.step;
    railPathLength += current.railStep;
    cameraPeakSpeed = Math.max(cameraPeakSpeed, current.step / seconds);
    offsetPeakSpeed = Math.max(offsetPeakSpeed, current.offsetDelta / seconds);
    deviationPeakSpeed = Math.max(deviationPeakSpeed, current.deviationDelta / seconds);
  }

  return {
    duration: meta.duration,
    baseDuration: meta.baseDuration,
    capped: meta.capped,
    introEnd: meta.introEnd,
    outroStart: meta.outroStart,
    outroSettleEnd: meta.outroSettleEnd,
    arrivalSettleSeconds: meta.arrivalSettleSeconds,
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
    maxAccelBody,
    arrivalSnapDeg: meta.arrivalSnapDeg,
    lastFrameAngleDeg,
    preSnapResidualDeg,
    snapCorrectionDeg,
    lastFrameRateDeg: lastFrameAngleDeg / Math.max(1e-9, lastStepSeconds),
    introResidualDeg,
    railPeakSpeed,
    railPeakSpeedPhysical,
    legBoundaries,
    maxLegBoundaryStep,
    cameraPeakSpeed,
    maxCurvature,
    minRadius: maxCurvature > 1e-9 ? 1 / maxCurvature : Number.POSITIVE_INFINITY,
    frames: frames.length,
    plannedDuration: meta.plannedDuration,
    ceiling: meta.ceiling,
    frameQuantization: meta.duration - meta.plannedDuration,
    legs: meta.legs,
    pathLength,
    railPathLength,
    offsetPeakSpeed,
    deviationPeakSpeed,
    maxStep,
  };
}
