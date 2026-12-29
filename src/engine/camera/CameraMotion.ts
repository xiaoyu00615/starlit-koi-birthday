import { Quaternion, Vector3 } from 'three';

import { clamp } from '../math/easing';
import { forwardOf, lookRotation, sameHemisphere } from '../math/vector';
import type { OrbitLeg } from '../orbit/OrbitPlan';
import type { MotionPathSource, LookField } from './MotionPathSource';
import { CAMERA_TUNING, type CameraTuning } from './CameraConfig';
import { resolveLookAhead, resolveLookFieldTarget, type LookAheadResult, type LookAheadSettle } from './CameraLookAhead';
import type { SpeedProfile } from './CameraSpeedProfile';
import { CameraOrientationSolver, type OrientationProbe } from './CameraOrientation';
import { JOIN_WINDOW, createPathState, evaluatePathInto, type PathState } from './CameraPathEvaluation';
import {
  EPS_SNAP_RAD,
  canSnapToEnd,
  materializeLeg,
  planLegMotion,
  snapshotLeg,
  type MotionFeasibility,
  type MotionPlan,
  type MotionPlanExperiment,
  type MotionStrategyId,
  type TimeMapping,
} from './CameraMotionPlan';
import { CURRENT_POLICY, createPathPlan, type PathPlan } from './CameraPathPlan';
import { angleBetweenQuaternions } from './CameraRotation';

/**
 * 历史常量与量测函数的**兼容再导出**（CAMERA-03-C-R1 / R1-02）。
 *
 * 实现已经搬进 `CameraMotionPlan`（规划器是唯一权威）。这里保留同名导出，
 * 是因为量测侧（`CameraLegTrace`、若干套件）按旧路径引用——
 * 把引用改得到处都是只会增加一处抄错的机会，而「定义只有一份」才是要保证的事。
 */
export {
  ARRIVAL_SETTLE_OF_OUTRO,
  CRUISE_BUDGET_FROM,
  CRUISE_BUDGET_TO,
  INTRO_SETTLE_SECONDS,
  MAX_ARRIVAL_SETTLE_SECONDS,
  MAX_TURN_DURATION,
  TURN_BUDGET_SAMPLES,
  TURN_DURATION_FACTOR,
  durationCeiling,
  measureTurnBudget,
  turnSeconds,
} from './CameraMotionPlan';
export type { TurnBudget, TurnBudgetWindow } from './CameraMotionPlan';

export type MotionFrame = {
  /** 内部复用的向量，读取时请立即复制，不要长期持有。 */
  position: Vector3;
  quaternion: Quaternion;
  /** 0→1 的线性进度（按时间，不按弧长，便于断言单调）。 */
  progress: number;
  /** 本帧瞬时速度（世界单位 / 秒）。 */
  speed: number;
  traveling: boolean;
  /** 用户暂停：时钟冻结，位姿与剩余时间都保持不变。 */
  paused: boolean;
  /** 仅在这一帧为 true：刚刚完成一段位移。 */
  arrived: boolean;
  /**
   * 本帧是否**真的**抵达了精确构图（CAMERA-03-C-R1 / R1-04）。
   *
   * 与 `arrived` 的区别：`arrived` 是「时间到了」，`arrivalReached` 是
   * 「姿态也在预算内对齐了」。时长不够时两者会分开——那正是要如实报出来的情况。
   */
  arrivalReached: boolean;
  /** 本帧在轨道上的等弧长参数；不在主轨道上（入场段 / 全景机位）时为 null。 */
  railU: number | null;
  /**
   * 本帧「摄像机到金轨的真实距离」。
   * railU 为 null 时同样为 null —— 没有参考位置就不报距离，不伪造成 0。
   */
  railOffset: number | null;
};

/**
 * 求解分支标志（RED §IV）：回答「这一帧到底谁跑了」。
 *
 * 四个都要，缺一个就会把「没执行」读成「执行了但数值为零」：
 * - `degenerateLookTarget`：视线落点与镜头重合 ⇒ `solve` 提前返回；
 * - `limiterExecuted`：⑤ 限速器跑了（早退帧不跑）；
 * - `solverSnapExecuted`：⑥ 求解器内末帧对齐跑了（早退帧不跑）；
 * - `motionSnapExecuted`：`CameraMotion` 的抵达分支把位姿对齐到精确解。
 */
export type SolverFlags = {
  degenerateLookTarget: boolean;
  limiterExecuted: boolean;
  solverSnapExecuted: boolean;
  motionSnapExecuted: boolean;
};

export type CameraMotionOptions = {
  /** 减少动效模式：位移瞬时完成，但仍保证位姿合法。 */
  instant?: boolean;
  /** 轨道采样器：位置只能来自这里，不得由外部直接写坐标。 */
  sampler: MotionPathSource;
  /**
   * 隔离实验（Camera Lab）用的**前视方向场**。
   *
   * 生产为 `undefined`：前视沿金轨取（`resolveLookAhead`）。给了它，
   * 距离仍按速度给、段尾仍混向构图点，唯一变的是「朝哪看」——
   * 这正是 G4 / G5 的第二个自由度。
   */
  lookField?: LookField | null;
  /** 摄像机参数。省略时用 `CAMERA_TUNING`。 */
  tuning?: CameraTuning;
  /**
   * 曲率自适应速度的增益（方案 A）。0 = 关闭，沿用等速缓动。
   *
   * 它只**重新分配**本段的时间：总时长仍由时长预算决定，急弯处慢、直道处快。
   */
  speedShaping?: number;
  /**
   * 时间—位置映射的**策略身份**（CAMERA-03-C / C06）。
   *
   * - `'legacy'`（默认）：`easeInOutCubic`，或 `speedShaping>0` 时的
   *   「只在超限处加时间」映射（V0 / V1）。
   * - `'cap'`：按空间速度上限分配时间（V3）。它**不改时长**，只改分配。
   *
   * 默认必须是 `'legacy'`：C06 明令候选方案不得自动顶替基线。
   */
  shapingMode?: 'legacy' | 'cap';
  /** `'cap'` 模式的绝对速度上限（世界单位 / 秒，`POLICY_PENDING` 的参数）。 */
  capSpeed?: number;
  /**
   * 本段的**规划策略身份**（CAMERA-03-C-R1 / R1-07）。
   *
   * 默认 `'V2'`：B 阶段连续伴轨几何 + 历史时间映射，**就是当前生产线**
   * （C06 明令候选方案不得自动顶替基线）。
   */
  motionStrategy?: MotionStrategyId;
  /**
   * 规划实验开关（诊断与参数实验专用）。生产传 `undefined`。
   *
   * 它存在的唯一理由：R1-05 要把 L09 / L20 的回归按「时长 / 窗口 / 出发收尾 /
   * 抵达收尾 / 预算口径」逐项隔离。没有这个入口，所谓「归因」只能靠读代码猜。
   */
  motionExperiment?: MotionPlanExperiment;
};

/**
 * 一次飞行因为「转身需要时间」而延长时长的记录。
 *
 * 为什么要把这件事说出来：加入动态朝向后，短航段（收尾段 0.25s）上可能出现
 * 「位置几乎不动，却要转 90°」的情况。硬按 0.25 秒走完，只能靠末帧硬转，
 * 那正是要避免的。所以选择延长时长，并把「延长了多少、为什么」记下来。
 */
export type DurationAdjustment = {
  /** 几何算出来的基础时长。 */
  base: number;
  /** 实际使用的时长。 */
  actual: number;
  /** 出发融合所需的转向角（度）。 */
  introTurnDeg: number;
  /** 抵达融合所需的转向角（度）。 */
  outroTurnDeg: number;
  /** 巡航途中累计需要的转向角（度）。 */
  cruiseTurnDeg: number;
  /** 需求是否撞到时长的上限（撞上就意味着急弯处会有可测量的滞后）。 */
  capped: boolean;
  reason: 'turn' | 'none';
};

const EPS = 1e-9;

/**
 * 末帧精确对齐的数值容差（弧度）。
 *
 * 任务书要求**保留**这个值（`EPS_SNAP_RAD = 1e-6`）：它同时是 `#7` 的判据，
 * 也是「合法剩余预算」里唯一的常数项。放宽它就等于把「没转到」说成「转到了」。
 *
 * 定义已经下沉到 `CameraMotionPlan`（求解器与控制器必须引用同一个数），
 * 这里只做再导出，历史引用面不变。
 */
export { EPS_SNAP_RAD } from './CameraMotionPlan';

/**
 * 单帧最大推进步长（秒）：一次卡顿把 `delta` 甩到几百毫秒时，只按这个步长推进。
 *
 * 它是**产品行为**（防甩飞），所以量测必须用同一个数：低帧率下「名义 1/fps」
 * 与「引擎实际推进」会差出整倍，帧预算、时长与角速度都跟着错。
 */
export const MAX_MOTION_STEP = 0.1;

/**
 * 抵达收尾的**尾部预算**（秒，CAMERA-03-C-R2 / E03）。
 *
 * 时长用尽时姿态可能还差一点。旧行为是「拒绝补转 + 立刻停」，于是镜头停在
 * 一个没对准的位姿上，旅程既不报抵达、也没有任何可继续的通道——静默卡死。
 *
 * 现在允许在位置已经到达终点的前提下，**继续按每帧预算**收敛最多这么久；
 * 收敛到 `EPS_SNAP_RAD` 内才报抵达。用完还没到，就如实置
 * `arrivalStatus = 'exhausted'` 并停下（外部可以显式 `completeArrival()`）。
 */
export const ARRIVAL_TAIL_MAX_SECONDS = 0.5;

/** 抵达状态：旅程结束时到底发生了什么（E03 的「可恢复状态」）。 */
export type ArrivalStatus = 'none' | 'settling' | 'reached' | 'exhausted';

/** 偏离补偿的衰减窗口（值定义在 `CameraPathEvaluation`，见那里的说明）。 */
export const DEVIATION_JOIN_WINDOW = JOIN_WINDOW;

/**
 * 摄像机运动控制器。
 *
 * 三件事各自独立、又必须同源：
 * - **位置**来自 `OrbitSampler`（轨道 + 伴轨偏移），镜头永远贴着可见星轨飞；
 * - **朝向**来自 `CameraOrientationSolver`（动态前视 + 平行传输 + 有界角速度），
 *   这是 M01-CAMERA-01 的核心改动：不再插值「起点姿态 → 终点姿态」，
 *   而是每帧看向**路的前方**；
 * - **时间**由 `duration` 决定，必要时因为「转身需要时间」而延长（见 `DurationAdjustment`）。
 *
 * 起点永远是「当前位姿」：若它与轨道计划不一致，用一个在 45% 进度内衰减到 0
 * 的偏离量接上轨道——不会回起点，也不会瞬移。
 *
 * 暂停只冻结 elapsed：位姿、朝向、轨段、目标、剩余时间、尚未触发的抵达全部原样保留，
 * 连朝向求解器的标架与阻尼状态都停在原处（`update` 在 paused 分支直接返回）。
 */
export class CameraMotion {
  private readonly sampler: MotionPathSource;
  /** 本段覆盖的路径源（候选；`null` = 用 `sampler`）。 */
  private pathSource: MotionPathSource | null = null;
  /** 本段覆盖的前视方向场（候选；`null` = 沿金轨）。 */
  private lookField: LookField | null = null;
  private tuning: CameraTuning;
  private instant: boolean;
  private speedShaping: number;
  private shapingMode: 'legacy' | 'cap';
  private capSpeed: number;
  private speedProfile: SpeedProfile | null = null;
  /** 本段的降速被时长上限挡掉了（装不下急弯降速的时间）。 */
  private shapingSkipped = false;
  /** 本段的**不可变运动计划**（R1-02）：时长/窗口/映射的唯一来源。 */
  private plannedMotion: MotionPlan | null = null;
  /** 本段执行的时间—位置映射（= `motionPlan.mapping`）。 */
  private timeMapping: TimeMapping | null = null;
  /** 本段的规划策略身份（默认 V2 = 当前生产线）。 */
  private motionStrategy: MotionStrategyId = 'V2';
  /** 规划实验开关（生产为 undefined）。 */
  private motionExperiment: MotionPlanExperiment | undefined = undefined;
  /** 末帧是否**真的**抵达了精确构图（R1-04：超预算时不再强制对齐）。 */
  private arrivalReached = false;
  /** 末帧是否**拒绝**了超预算的强制对齐（诊断量）。 */
  private arrivalRefused = false;
  /** 抵达状态（E03）：`settling` 期间 `traveling` 仍为 true，位置已在终点。 */
  private arrivalStatus: ArrivalStatus = 'none';
  /** 收尾尾部已经用掉的秒数。 */
  private arrivalTailSeconds = 0;
  /** 最近一次抵达判定时「帧前姿态到终点构图」所需的转角（rad）。 */
  private arrivalResidualRad = 0;
  /** 最近一帧交付姿态相对帧前姿态转过的角（rad）：E03 的逐帧预算证据。 */
  private frameTurnRad = 0;
  /** 本帧帧前姿态（E03：预算必须按它算，不能按 ⑤ 之后算）。 */
  private readonly frameStartQuaternion = new Quaternion();

  private readonly position = new Vector3();
  private readonly quaternion = new Quaternion();
  private readonly previousPosition = new Vector3();

  private leg: OrbitLeg | null = null;
  private elapsed = 0;
  private duration = 0;
  private traveling = false;
  private paused = false;
  private speed = 0;
  /** 本帧真实速度向量（位置差分 / dt）；改道继承速度用，暂停/停下归零。 */
  private readonly velocity = new Vector3();
  private progress = 0;
  private railU: number | null = null;
  private railOffset: number | null = null;
  private arrivalSnap = 0;
  /** 本帧抵达分支是否执行了对齐（`motionSnapExecuted` 的来源，只写只读）。 */
  private motionSnapExecuted = false;
  /** 最近一帧实际推进的步长（秒）：记录用，取值已夹紧到 [0, 0.1]。 */
  private lastStep = 0;

  /**
   * 统一路径求值状态（CAMERA-03-A / A02）。
   *
   * 位置不再由本类「自己拼」`sample.position + deviation·残差`，而是交给
   * `CameraPathEvaluation`——量测要用同一个函数，才能保证「量的是产品」。
   */
  private readonly path: PathState = createPathState();

  /**
   * 本段的**计划期配置快照**：`travelOrbit` 那一刻的 tuning 引用，加上一个只增计数。
   *
   * 为什么必须单独存：`setTuning` 换的是**后续帧**的读值，而 `endQuaternion`、
   * `introEnd/outroStart`、时长上限都在起飞时定死。于是「本段生效的配置」与
   * 「舞台当前收到的配置」在飞行中改参数之后**不是同一份**（V-03 的根因）。
   * 这里如实把「起飞时那份」留下来，供 A09 的 effective 口径使用。
   */
  private plannedTuning: CameraTuning = CAMERA_TUNING;
  /** 本段生效配置的版本号（由舞台在分发时注入；未注入时为 0）。 */
  private plannedRevision = 0;
  /** 计划代数：每调用一次 `travelOrbit` 自增。用来证明「这一段是哪一次计划的」。 */
  private planGeneration = 0;

  /**
   * 本段的**不可变路径计划**（B01）。飞行中只读；换计划 = 换一个对象。
   *
   * 它存在的理由不是「缓存」，而是**边界**：哪些值在起飞那一刻定死了、
   * 哪些还允许变（只有渲染参数）。没有这条边界，B-03 那种
   * 「一半跟着滑块变、一半不变」的中间态就无法被审查。
   */
  private plan: PathPlan | null = null;

  private readonly startQuaternion = new Quaternion();
  private readonly endQuaternion = new Quaternion();
  private readonly finalPosition = new Vector3();
  private readonly lookTarget = new Vector3();

  private readonly orientation = new CameraOrientationSolver();
  private readonly lookAhead: LookAheadResult = {
    target: new Vector3(),
    u: null,
    distance: 0,
    requested: 0,
  };
  /**
   * 段尾前视收敛描述（C04）：每帧只改 `progress`，其余字段在起飞时定好。
   * 它让「前视目标 → 构图点 → 终点姿态」在段尾成为同一个几何事实。
   */
  private readonly lookAheadSettle: LookAheadSettle = {
    target: new Vector3(),
    from: 1,
    to: 1,
    progress: 0,
  };

  private introEnd = 0.18;
  /**
   * 出发融合**真正结束**的进度（`< introEnd`）。`introEnd` 是公开的窗口边界
   * （巡航从它之后开始），收尾在 `[introBlendEnd, introEnd]`。
   */
  private introBlendEnd = 0.18;
  private outroStart = 0.72;
  /**
   * 抵达融合**真正结束**的进度（`< 1`，C04）。见 `MIN_ARRIVAL_SETTLE_SECONDS`。
   * 它与 `outroStart` 一起定义「融合窗口」，`[outroSettleEnd, 1]` 是收尾窗口。
   */
  private outroSettleEnd = 1;
  /** 本段收尾窗口的时长（秒）：记录用，进计划与证据。 */
  private arrivalSettleSeconds = 0;
  /** 终点构图的视线落点：段尾前视收敛的目标，必须与 `endQuaternion` 同源。 */
  private readonly endLookAt = new Vector3();
  private adjustment: DurationAdjustment = {
    base: 0,
    actual: 0,
    introTurnDeg: 0,
    outroTurnDeg: 0,
    cruiseTurnDeg: 0,
    capped: false,
    reason: 'none',
  };

  /** 起点与轨道计划的差值，在 JOIN_WINDOW 内衰减到 0。 */
  private readonly deviation = new Vector3();
  private readonly scratchForward = new Vector3();
  private readonly scratchDirection = new Vector3();

  private readonly frame: MotionFrame = {
    position: this.position,
    quaternion: this.quaternion,
    progress: 0,
    speed: 0,
    traveling: false,
    paused: false,
    arrived: false,
    arrivalReached: false,
    railU: null,
    railOffset: null,
  };

  constructor(options: CameraMotionOptions) {
    this.instant = options.instant ?? false;
    this.tuning = options.tuning ?? CAMERA_TUNING;
    this.speedShaping = options.speedShaping ?? this.tuning.speedShaping ?? 0;
    this.shapingMode = options.shapingMode ?? 'legacy';
    this.capSpeed = options.capSpeed ?? 40;
    // 显式 `shapingMode: 'cap'` 是 C 阶段留下的「速度上限分配」开关（等价 V3）；
    // 否则按策略身份走，默认 V2 = 当前生产线。
    this.motionStrategy = options.motionStrategy ?? (this.shapingMode === 'cap' ? 'V3' : 'V2');
    this.motionExperiment = options.motionExperiment;
    this.sampler = options.sampler;
    this.lookField = options.lookField ?? null;
  }

  /**
   * 本帧真正在用的路径源：候选覆盖优先，否则退回构造时那份。
   *
   * 为什么是「覆盖」而不是「换采样器」：`OrbitSampler` 的引用还被场景、
   * 量测与快照持有；换掉它等于让「镜头走的路」与「场景画的路」分家。
   */
  private get active(): MotionPathSource {
    return this.pathSource ?? this.sampler;
  }

  /**
   * 换参数（Camera Lab 用）：只影响**后续帧**。
   *
   * 已经算好的 `endQuaternion` / 融合窗口不会重算——重算等于在飞行中途
   * 改变终点朝向，那就是一次瞬移。要立刻看见新构图就重播当前航段。
   */
  setTuning(tuning: CameraTuning): void {
    // 只换「后续帧要用的那份」（desired）。本段的计划、时长、窗口与几何
    // 一律按 `plannedTuning` 走——B-03 的修法就在这一行之后（见 `update`）。
    this.tuning = tuning;
  }

  /**
   * 注入本段配置的版本号（舞台在 `travelOrbit` 之前调用）。
   *
   * 版本号不参与求解，只进计划与证据：复审要能回答「这一段是第几版配置」。
   */
  setPlannedRevision(revision: number): void {
    this.plannedRevision = Number.isFinite(revision) ? revision : 0;
  }

  get isTraveling(): boolean {
    return this.traveling;
  }

  get isPaused(): boolean {
    return this.paused;
  }

  get durationSeconds(): number {
    return this.duration;
  }

  /** 剩余飞行时间：暂停时不再减少，恢复后从原处继续。 */
  get remainingSeconds(): number {
    return this.traveling ? Math.max(0, this.duration - this.elapsed) : 0;
  }

  /**
   * 最近一次抵达时，「末帧对齐」实际转过的角度（弧度）。
   *
   * 用途是把「有没有靠最后一帧硬转」变成可测量的数：真收敛时它应当远小于
   * 一帧的限速步长（95°/s ÷ 60fps ≈ 1.6°）。它大于这个量级，
   * 就说明抵达窗口的时长预算不够，而不是「对齐」。
   */
  get arrivalSnapAngle(): number {
    return this.arrivalSnap;
  }

  /**
   * 求解器的只读量测快照（RED 阶段新增）：`demand` / `limited` / `aligned`
   * 三个四元数与三个角度，回答「限速截掉了多少、⑥ 之前还剩多少」。
   *
   * 为什么不能由调用方自己算：`solve` 的 ⑥ 在 `raw ≥ 1-1e-9` 时会把输出
   * 覆盖成终点构图，之后量「与终点的夹角」必然趋于零。残差必须在 ⑥ **之前**取。
   */
  get orientationProbe(): OrientationProbe {
    return this.orientation.probe;
  }

  /**
   * 本帧的**求解分支**标志（RED §IV 要求显式记录）。
   *
   * 为什么不从 `orientationProbe` 直接读：调用方通常只关心「谁执行了」，
   * 而 `probe` 里还混着三组四元数。这里把四个布尔量单列，避免
   * 「读了快照却忘了看 `stepped`」这种误判——R2 就栽在这里。
   */
  get solverFlags(): SolverFlags {
    const probe = this.orientation.probe;
    return {
      degenerateLookTarget: probe.degenerateLookTarget,
      limiterExecuted: probe.limiterExecuted,
      solverSnapExecuted: probe.solverSnapExecuted,
      motionSnapExecuted: this.motionSnapExecuted,
    };
  }

  /** 当前正在飞的航段（`null` = 没在飞）。记录用，不参与求解。 */
  get currentLeg(): { fromId: string; toId: string; kind: string } | null {
    const leg = this.leg;
    return leg ? { fromId: leg.fromId, toId: leg.toId, kind: leg.kind } : null;
  }

  /** 最近一帧**真正推进**的时间步长（秒）：暂停 / 未飞行 / 已抵达时都是 0。 */
  get lastDelta(): number {
    return this.lastStep;
  }

  /**
   * 本帧的路径求值状态（只读）。
   *
   * `R / O / D / P` 四个量与 `u`、`q`、`arc` 一次给全，量测不必再自己拼一遍。
   * 返回的是**复用对象**：读取方要么当场复制，要么在下一帧之前用完。
   */
  get pathState(): PathState {
    return this.path;
  }

  /**
   * 本段的**起点偏离补偿满额向量**（`D`，未按 `q` 衰减）。
   *
   * 为什么不直接用 `pathState.deviation`：那是**本帧**的残值（已衰减）。
   * 量测要在「这条路上」重算任意 `q` 处的位姿，必须拿满额值 + `q` 重新衰减；
   * 用残值会得到一条被压扁的路（B00-1）。返回复用对象，读完即用。
   */
  get plannedDeviation(): Vector3 {
    return this.deviation;
  }

  /**
   * 本段的计划期配置快照（起飞时的 tuning 引用 + 只增代数）。
   *
   * 与 `tuning` 的区别：`tuning` 是「现在要用的」，`planned.tuning` 是
   * 「这段路的时长、窗口与终点构图是按哪一份算的」。飞行中改参数时两者会不同。
   */
  get planSnapshot(): { tuning: CameraTuning; generation: number } {
    return { tuning: this.plannedTuning, generation: this.planGeneration };
  }

  /**
   * 本段的**不可变路径计划**（B01）；没在飞或飞完时为 `null`。
   *
   * 只读。要改计划只能重新起飞——这就是「参数冻结」的可执行定义：
   * 飞行中唯一的合法变化是**渲染**参数，几何、前视、限速全部读这份计划。
   */
  get pathPlan(): PathPlan | null {
    return this.plan;
  }

  /**
   * 本段的**运动计划**（R1-02）：时长、窗口、时间映射、需求积分与约束账本。
   *
   * 它是控制器执行的那一份——不是「另一份描述」。量测与复审都应当读它，
   * 而不是从控制器字段反推。
   */
  get motionPlan(): MotionPlan | null {
    return this.plannedMotion;
  }

  /** 本段计划的可行性结论（未规划时为 null）。 */
  get motionFeasibility(): MotionFeasibility | null {
    return this.plannedMotion ? this.plannedMotion.feasibility : null;
  }

  /** 本段执行的时间—位置映射（未规划时为 null）。 */
  get activeTimeMapping(): TimeMapping | null {
    return this.timeMapping;
  }

  /** 末帧是否**真的**抵达精确构图（R1-04：超预算时不再强制对齐）。 */
  get didReachArrival(): boolean {
    return this.arrivalReached;
  }

  /** 末帧是否拒绝了超预算的强制对齐（诊断量）。 */
  get didRefuseArrivalSnap(): boolean {
    return this.arrivalRefused;
  }

  /** 抵达状态（E03）：`none` / `settling` / `reached` / `exhausted`。 */
  get currentArrivalStatus(): ArrivalStatus {
    return this.arrivalStatus;
  }

  /** 收尾尾部已经用掉的秒数（E03：证明「可恢复」是有界的）。 */
  get arrivalTailDuration(): number {
    return this.arrivalTailSeconds;
  }

  /** 抵达判定时「帧前姿态 → 终点构图」的转角（rad）：真实要补的角。 */
  get arrivalResidualAngle(): number {
    return this.arrivalResidualRad;
  }

  /** 最近一帧交付姿态相对帧前姿态转过的角（rad）：必须 ≤ 一帧预算。 */
  get lastFrameTurnAngle(): number {
    return this.frameTurnRad;
  }

  /**
   * 显式完成抵达（E03 的可恢复通道）。
   *
   * 只在 `arrivalStatus === 'exhausted'` 时有意义：把姿态**直接**对齐到终点构图
   * 并结束行程。它是外部（舞台 / 交互层）在「尾部预算用完仍未对准」时
   * 做出的**显式决策**，不是控制器偷偷补一帧——所以它返回跳过的角度，
   * 让调用方知道这次对齐超出了多少预算。
   */
  completeArrival(): number {
    if (!this.arrivalReached && this.arrivalStatus !== 'exhausted') {
      return 0;
    }
    const skipped = angleBetweenQuaternions(this.quaternion, this.endQuaternion);
    this.quaternion.copy(this.endQuaternion);
    this.orientation.reset(this.endQuaternion);
    this.position.copy(this.finalPosition);
    this.arrivalReached = true;
    this.arrivalRefused = false;
    this.arrivalStatus = 'reached';
    this.traveling = false;
    this.paused = false;
    this.speed = 0;
    return skipped;
  }

  /**
   * 本段的融合窗口（进度位置）：出发段是「从当前真实视角转到航向」，
   * 抵达段是「从航向转到目标构图」。中间那段才是真正的巡航。
   *
   * 验收要用它来定义「巡航窗口」——写死 0.18～0.82 会把反向航段的
   * 180° 转身算进方向跟随里，那是构图融合，不是跟随。
   */
  get blendWindows(): { introEnd: number; outroStart: number; outroSettleEnd: number } {
    return {
      introEnd: this.introEnd,
      outroStart: this.outroStart,
      outroSettleEnd: this.outroSettleEnd,
    };
  }

  /** 本段收尾窗口时长（秒）：`[outroSettleEnd, 1]` 在时间轴上的长度。 */
  get arrivalSettleDuration(): number {
    return this.arrivalSettleSeconds;
  }

  get currentRailU(): number | null {
    return this.railU;
  }

  /** 本帧动态前视目标（Camera Lab 画点用）。 */
  get lookAheadTarget(): Vector3 {
    return this.lookTarget;
  }

  /** 本帧路径标架的前方向（与「实际视线」对照可看出转向滞后）。 */
  get pathForward(): Vector3 {
    return this.orientation.pathForward;
  }

  /** 本次飞行因为转身而延长时长的记录；没有延长时为 `reason: 'none'`。 */
  /**
   * 本帧的**前进方向**（世界单位向量）：主轨段取切向，反向取负。
   *
   * 入场 / 收尾段没有轨道参数，返回 null —— 没有切向就不报切向，
   * 不拿「起点到终点的方向」冒充。
   */
  travelDirection(out: Vector3 = new Vector3()): Vector3 | null {
    if (this.leg === null || this.railU === null || this.leg.kind !== 'rail') {
      return null;
    }
    this.active.tangentAt(this.railU, out);
    return this.leg.backward ? out.negate() : out;
  }

  /** 本帧瞬时速度（世界单位 / 秒）：位置差分，不含任何理想曲线。 */
  get currentSpeed(): number {
    return this.speed;
  }

  /** 本帧真实速度向量（拷贝）：G10 改道继承速度/过冲反向用。 */
  getVelocity(): Vector3 {
    return this.velocity.clone();
  }

  get durationAdjustment(): DurationAdjustment {
    return this.adjustment;
  }

  /**
   * 本帧摄像机到金轨的**真实距离**（不是伴轨偏移的设计值）。
   * railU 为 null 时返回 null。
   */
  getRailOffset(): number | null {
    return this.railOffset;
  }

  /** 伴轨偏移的验收上界（跟随 tuning）。 */
  getMaxCompanionOffset(): number {
    return this.tuning.arrivalDistance + this.tuning.arrivalRise;
  }

  /**
   * 当前轨道参数处的金轨点；没有轨道参数（入场段 / 全景机位）时返回 null。
   * 供上层用**实际渲染的**摄像机位置复算贴轨距离。
   */
  railPoint(out: Vector3): Vector3 | null {
    return this.railU === null ? null : this.active.railPointAt(this.railU, out);
  }

  getProgress(): number {
    return this.progress;
  }

  getPosition(): Vector3 {
    return this.position.clone();
  }

  getQuaternion(): Quaternion {
    return this.quaternion.clone();
  }

  /**
   * 直接落位（首帧、恢复进度、降级模式）。
   *
   * railU 给出时必须同时算出**真实**的贴轨距离：抵达停靠位离金轨是
   * `arrivalDistance` 量级，不是 0。早期这里硬写 0，等于伪造了一个
   * 「镜头就在金轨上」的距离。
   */
  setPose(position: Vector3, quaternion: Quaternion, railU: number | null = null): void {
    this.position.copy(position);
    this.previousPosition.copy(position);
    this.quaternion.copy(quaternion);
    this.traveling = false;
    this.paused = false;
    this.leg = null;
    this.speed = 0;
    this.progress = 1;
    this.railU = railU;
    this.railOffset = this.active.distanceToRail(railU, this.position);
    this.deviation.set(0, 0, 0);
    this.orientation.reset(quaternion);
    forwardOf(quaternion, this.scratchForward);
    this.lookTarget.copy(position).addScaledVector(this.scratchForward, this.tuning.lookAhead.base);
  }

  setInstant(instant: boolean): void {
    this.instant = instant;
  }

  /**
   * 换曲率自适应速度的增益（Camera Lab / 方案对照用）。
   *
   * 只对**下一段**生效：本段的密度曲线已经在 `travelOrbit` 里算好并缓存，
   * 中途换增益等于在飞行途中改变时间映射，位置会跳。
   */
  setSpeedShaping(gain: number): void {
    this.speedShaping = Number.isFinite(gain) ? Math.max(0, gain) : 0;
  }

  /**
   * 换下一段的计划实验参数（Camera Lab 候选组装用，如 G7 按自身弧长
   * 给 `baseDuration`）。只对下一段生效；传 `undefined` 恢复生产口径。
   */
  setMotionExperiment(experiment: MotionPlanExperiment | undefined): void {
    this.motionExperiment = experiment;
  }

  get currentSpeedShaping(): number {
    return this.speedShaping;
  }

  /**
   * 本段用的时间—位置映射（方案 A）；未启用时为 null。
   *
   * 量测模块要用它算「理想轨迹」的需求角速度：开了曲率自适应之后，
   * 若还按 `easeInOutCubic` 反推理想位置，就会与真实轨迹错位，
   * 需求角速度会被算成 0（实测整段折角都是 0）。
   */
  get activeSpeedProfile(): SpeedProfile | null {
    return this.speedProfile;
  }

  /** 本段是否因为时长上限装不下而降速被跳过（诊断用）。 */
  get isShapingSkipped(): boolean {
    return this.shapingSkipped;
  }

  /**
   * 沿轨道飞一段。
   * 返回本段实际时长（秒），即时模式返回 0。
   */
  travelOrbit(
    leg: OrbitLeg,
    endLookAt: Vector3,
    override?: {
      pathSource?: MotionPathSource | null;
      lookField?: LookField | null;
      /**
       * G11 停靠点覆盖（Lab 实验候选）：终点是轨道停靠点而非产品
       * 正/反镜像停靠位。缺省时行为与既有一字不差。
       */
      arrivalOverride?: { position: Vector3; travelDirection: Vector3 };
    },
  ): number {
    // 隔离实验（Camera Lab）可以给这一段换一条镜头路径 / 一条前视方向场。
    // 生产调用方不传第三个参数，`active` 就退回构造时那份采样器——
    // **G2 的行为一个字都不变**。
    this.pathSource = override?.pathSource ?? null;
    this.lookField = override?.lookField ?? null;

    // —— C00-1a：先拍快照，再用本段私有的还原对象求值 ——
    //
    // 外部（舞台 / Camera Lab / 测试）持有的 `leg` 是一个可变对象。旧实现整段
    // 飞行都在读它，于是「飞行途中有人改了 leg 的某个字段」会悄悄改变正在飞的
    // 几何。这里在起飞那一刻拍值快照，还原出的对象只属于本段。
    const plannedLeg = materializeLeg(snapshotLeg(leg));

    this.startQuaternion.copy(this.quaternion);
    this.orientation.reset(this.startQuaternion);
    // 起点位姿先在**任何改写之前**留一份：计划里的 `start` 必须是「起飞那一刻
    // 屏幕上/世界里真实的位姿」，不是「按计划算出来的位姿」。
    const startPosition = this.position.clone();
    const startRailU = this.railU;

    // 计划期配置快照：本段的时长、融合窗口与终点构图全部按**这一刻**的 tuning 定。
    // 之后 `setTuning` 改的只是后续帧的读值，不会重算它们（重算等于飞行中改终点）。
    this.plannedTuning = this.tuning;
    this.planGeneration += 1;

    // 终点与朝向都必须与这一段**自己的**终点同源：
    // - rail 段：抵达机位（反向时是镜像位，由 `arrivalFrame` 给出）；
    // - entry 段：这一段的 `to`。
    const arrival = this.active.arrivalFrame(plannedLeg, this.plannedTuning);
    // 终点构图的视线落点：`endQuaternion` 就是由「finalPosition → endLookAt」这
    // 一个方向构造的。段尾前视必须收敛到**同一个点**，否则前视、构图与最终姿态
    // 会各差一点点（C04 的退化链正是从这里开始）。
    this.endLookAt.copy(endLookAt);
    // 兜底终点：`arrivalFrame` 对合法航段恒有值，这里只是让类型收窄，
    // 顺便保证「万一没有」也不会落到 undefined 上。
    const legEnd =
      plannedLeg.kind === 'entry'
        ? plannedLeg.to
        : this.active.sample(plannedLeg, 1, this.plannedTuning).position;
    this.finalPosition.copy(
      override?.arrivalOverride
        ? override.arrivalOverride.position
        : arrival
          ? arrival.position
          : legEnd,
    );

    this.scratchDirection.subVectors(endLookAt, this.finalPosition);
    if (this.scratchDirection.lengthSq() < 0.5) {
      // 视线落点几乎与机位重合（极端构图）：退回「朝向前进方向」。
      this.scratchDirection.copy(
        arrival
          ? arrival.travelDirection
          : this.scratchDirection.subVectors(legEnd, this.position),
      );
    }
    this.scratchDirection.normalize();
    this.endQuaternion
      .copy(lookRotation(this.finalPosition, this.scratchDirection))
      .normalize();
    sameHemisphere(this.startQuaternion, this.endQuaternion);

    // 起点偏差：正常情况下为 0（摄像机就停在上一个节点的停靠位）。
    const startSample = this.active.sample(plannedLeg, 0, this.plannedTuning);
    this.deviation.copy(this.position).sub(startSample.position);

    // —— 唯一权威规划入口（R1-02）——
    //
    // 时长、窗口、时间映射、速度剖面、可行性、约束账本全部由这里给出。
    // 控制器**不再**自己算任何一份时长或窗口：这就是「不许两套口径」的可执行定义。
    const motionPlan = planLegMotion({
      // IF01：本段**有效**路径源（候选覆盖优先）。这里若还写 `this.sampler`，
      // 计划（时长 / 映射 / 指纹 / 需求积分）就是按金轨算的，而控制器
      // 执行的是候选——「计划说 A、执行 B」，正是复审要关的那条缝。
      sampler: this.active,
      leg: plannedLeg,
      tuning: this.plannedTuning,
      startQuaternion: this.startQuaternion,
      endQuaternion: this.endQuaternion,
      endPosition: this.finalPosition,
      endTravelDirection: override?.arrivalOverride
        ? override.arrivalOverride.travelDirection
        : arrival
          ? arrival.travelDirection
          : this.scratchDirection,
      endForward: this.scratchDirection,
      endLookAt,
      deviation: this.deviation,
      strategy: this.motionStrategy,
      vMax: this.capSpeed,
      speedShaping: this.speedShaping,
      revision: this.plannedRevision,
      experiment: this.motionExperiment,
      lookField: this.lookField,
    });

    this.plannedMotion = motionPlan;
    this.timeMapping = motionPlan.mapping;
    this.speedProfile = motionPlan.speed.profile;
    this.shapingSkipped = motionPlan.speed.skipped;
    this.introEnd = motionPlan.windows.introEnd;
    this.introBlendEnd = motionPlan.windows.introBlendEnd;
    this.outroStart = motionPlan.windows.outroStart;
    this.outroSettleEnd = motionPlan.windows.outroSettleEnd;
    this.arrivalSettleSeconds = motionPlan.duration.arrivalSettleSeconds;
    this.adjustment = {
      base: motionPlan.duration.base,
      actual: motionPlan.duration.planned,
      introTurnDeg: motionPlan.turn.introDeg,
      outroTurnDeg: motionPlan.turn.outroDeg,
      cruiseTurnDeg: motionPlan.turn.cruiseDeg,
      capped: motionPlan.duration.capped,
      reason: motionPlan.duration.reason,
    };

    if (this.instant) {
      this.position.copy(this.finalPosition);
      this.previousPosition.copy(this.finalPosition);
      this.quaternion.copy(this.endQuaternion);
      this.orientation.reset(this.endQuaternion);
      this.lookTarget.copy(this.finalPosition).addScaledVector(this.scratchDirection, this.tuning.lookAhead.base);
      this.leg = null;
      this.traveling = false;
      this.paused = false;
      this.progress = 1;
      this.speed = 0;
      this.duration = 0;
      this.elapsed = 0;
      this.railU = plannedLeg.kind === 'entry' ? plannedLeg.arrivalU : plannedLeg.uTo;
      this.railOffset = this.active.distanceToRail(this.railU, this.position);
      this.deviation.set(0, 0, 0);
      return 0;
    }

    this.leg = plannedLeg;
    this.duration = Math.max(EPS, this.adjustment.actual);
    this.elapsed = 0;
    this.progress = 0;
    this.speed = 0;
    this.traveling = true;
    this.paused = false;
    this.arrivalReached = false;
    this.arrivalRefused = false;
    this.arrivalStatus = 'none';
    this.arrivalTailSeconds = 0;
    this.arrivalResidualRad = 0;
    this.frameTurnRad = 0;

    this.plan = createPathPlan({
      leg: plannedLeg,
      start: { position: startPosition, quaternion: this.startQuaternion, railU: startRailU },
      end: {
        position: this.finalPosition,
        quaternion: this.endQuaternion,
        lookAt: endLookAt,
        travelDirection: override?.arrivalOverride
          ? override.arrivalOverride.travelDirection
          : arrival
            ? arrival.travelDirection
            : this.scratchDirection,
        railU: arrival ? arrival.u : null,
      },
      deviation: this.deviation,
      tuning: this.plannedTuning,
      plan: this.active.orbitPlan,
      sampler: this.active,
      windows: {
        introEnd: this.introEnd,
        outroStart: this.outroStart,
        outroSettleEnd: this.outroSettleEnd,
      },
      duration: {
        base: this.adjustment.base,
        actual: this.adjustment.actual,
        capped: this.adjustment.capped,
        reason: this.adjustment.reason,
      },
      speedShaping: {
        gain: this.speedShaping,
        applied: this.speedProfile !== null,
        skipped: this.shapingSkipped,
      },
      policy: CURRENT_POLICY,
      revision: this.plannedRevision,
    });

    return this.duration;
  }

  /** 暂停：冻结时钟，其余全部保留。 */
  pause(): void {
    if (!this.traveling || this.paused) {
      return;
    }
    this.paused = true;
    this.speed = 0;
    this.velocity.set(0, 0, 0);
  }

  /** 恢复：从冻结的那一帧继续，不重建曲线、不回起点。 */
  resume(): void {
    if (!this.traveling || !this.paused) {
      return;
    }
    this.paused = false;
  }

  /** 中断位移，停在当前位姿。 */
  stop(): void {
    this.traveling = false;
    this.paused = false;
    this.leg = null;
    this.speed = 0;
    this.velocity.set(0, 0, 0);
    // 覆盖只对「这一段」有效：停下之后再 `setPose` / `railPoint` 必须回到
    // 构造时那份采样器，否则候选路径会在段外继续影响读数。
    this.pathSource = null;
  }

  /**
   * 推进一帧。
   * delta 为秒；异常值（NaN / 负数 / 超大）一律夹紧，防止一次卡顿把镜头甩出去。
   */
  update(delta: number): MotionFrame {
    const dt = Number.isFinite(delta) ? clamp(delta, 0, MAX_MOTION_STEP) : 0;

    this.previousPosition.copy(this.position);
    // 每帧先清零：抵达对齐只在**本帧**成立，跨帧沿用会把「上一帧到过」
    // 读成「这一帧还在对齐」。
    this.motionSnapExecuted = false;
    // 步长同样先清零：只有真的推进一步（不是暂停、不是没在飞）才作数。
    // 语义必须是「本帧走了多久」，否则「暂停冻结」在看板上会被读成
    // 「还在按 16.7ms 推进」。
    this.lastStep = 0;

    if (!this.traveling || this.leg === null) {
      this.speed = 0;
      return this.emit(false);
    }

    if (this.paused) {
      // 冻结：位置、朝向、elapsed、轨段、目标全部不动。
      // 朝向求解器的标架与阻尼状态也一并停住——恢复后从同一帧接着走。
      this.speed = 0;
      return this.emit(false);
    }

    this.lastStep = dt;

    const leg = this.leg;
    // E03：帧前真实姿态必须在任何求解之前留一份。抵达判定与逐帧预算都以它为起点。
    this.frameStartQuaternion.copy(this.quaternion);

    // 时钟**不再夹到 duration**（E03）：收尾尾部要继续推进，否则每帧都停在
    // `elapsed === duration` 上，姿态永远差最后一点、而且没有任何推进。
    this.elapsed += dt;
    const raw = this.duration > EPS ? Math.min(1, this.elapsed / this.duration) : 1;
    // 位置进度**只**来自计划里的映射（R1-02）：控制器不再自己组合缓动与剖面。
    // 没有计划（异常路径）时才退回 `easeInOutCubic`——那是防御，不是第二套口径。
    const eased = this.timeMapping ? this.timeMapping.progressAt(raw) : clamp(raw, 0, 1);
    this.progress = raw;

    // 位置求值走**唯一实现** `CameraPathEvaluation`：`P = R + O + D`。
    // 本类不再自己拼偏移与偏离补偿——那样量测就会各拼一遍，迟早分叉。
    const path = evaluatePathInto(
      this.path,
      this.active,
      leg,
      eased,
      this.deviation,
      DEVIATION_JOIN_WINDOW,
      this.plannedTuning,
    );

    this.position.copy(path.position);
    this.railU = path.u;
    // 真实距离：不是「伴轨偏移的设计值」，而是本帧镜头到轨道点的实际距离。
    // 接轨（起点与计划不一致）的窗口里这个数会偏大，这正是复审想看到的。
    this.railOffset = path.u === null ? null : this.position.distanceTo(path.rail);

    // 动态前视：看向「路的前方」，而不是插值两端机位。
    // 段尾（抵达融合窗口内）混向构图点：否则末帧的前视目标会与镜头位置重合，
    // 求解器早退、姿态被硬拷成终点构图（C04 的退化链）。
    this.lookAheadSettle.target.copy(this.endLookAt);
    // G8 候选：抵达融合提前全程分布滚转修正，但前视 settle 仍只在
    // 末段混向构图点，两者解耦；生产/G7 仍用 outroStart。
    this.lookAheadSettle.from = this.motionExperiment?.candidateTimeTable
      ? Math.max(this.outroStart, this.outroSettleEnd - 0.14)
      : this.outroStart;
    this.lookAheadSettle.to = this.outroSettleEnd;
    this.lookAheadSettle.progress = raw;
    if (this.lookField) {
      // 方向场：方向来自候选，距离仍按本帧速度给，段尾仍混向构图点。
      resolveLookFieldTarget(
        this.lookField,
        eased,
        this.position,
        this.speed,
        this.plannedTuning,
        this.lookTarget,
        this.lookAheadSettle,
      );
    } else {
      const look = resolveLookAhead(
        this.active,
        leg,
        this.position,
        this.railU,
        this.speed,
        this.plannedTuning,
        this.lookAhead,
        this.lookAheadSettle,
      );
      this.lookTarget.copy(look.target);
    }

    this.orientation.solve(
      {
        position: this.position,
        lookTarget: this.lookTarget,
        startQuaternion: this.startQuaternion,
        endQuaternion: this.endQuaternion,
        raw,
        // 求解器用**收尾后的边界**：融合在 `introBlendEnd` 就已完成，
        // 之后是收敛段。公开窗口 `introEnd` 仍报给量测与巡航切分。
        introEnd: this.introBlendEnd,
        outroStart: this.outroStart,
        outroEnd: this.outroSettleEnd,
        delta: dt,
        tuning: this.plannedTuning.orientation,
      },
      this.quaternion,
    );

    this.speed = dt > 0 ? this.position.distanceTo(this.previousPosition) / dt : 0;
    if (dt > 0) {
      this.velocity.copy(this.position).sub(this.previousPosition).divideScalar(dt);
    } else {
      this.velocity.set(0, 0, 0);
    }
    // 逐帧交付转角（E03 证据）：帧前姿态 → 本帧求解输出。
    this.frameTurnRad = angleBetweenQuaternions(this.frameStartQuaternion, this.quaternion);

    const atEnd = this.elapsed >= this.duration - 1e-9;

    if (atEnd) {
      // —— R1-04 / E03：只在**合法剩余预算内**才允许精确对齐 ——
      //
      // 旧实现无条件 `copy(endQuaternion)`：只要时长不够，它就把「还差 100°」
      // 变成一次零时长硬转——预算外补转，而报告里看到的是「已抵达」。
      // R1 把守卫加在这里，但量的是 **⑤ 之后**的姿态：求解器 ⑥ 已经朝目标转过
      // 一次，残差因此变小，守卫必然放行 → 一帧的转角可以是 `2 × ω·Δt`（E03）。
      // 现在一律以**帧前真实姿态**为起点：`residualRad` 就是「这一帧走到终点
      // 构图实际需要转多少」，与交付姿态的整段转角是同一个量。
      const snap = canSnapToEnd(
        this.frameStartQuaternion,
        this.endQuaternion,
        this.plannedTuning.orientation.maxTurnRate,
        dt,
        EPS_SNAP_RAD,
      );
      this.arrivalSnap = snap.residualRad;
      this.arrivalResidualRad = snap.residualRad;

      if (snap.allowed) {
        this.quaternion.copy(this.endQuaternion);
        this.orientation.reset(this.endQuaternion);
        this.arrivalReached = true;
        this.arrivalRefused = false;
        this.arrivalStatus = 'reached';
        this.motionSnapExecuted = true;
        this.traveling = false;
        this.paused = false;
      } else if (this.arrivalTailSeconds + dt <= ARRIVAL_TAIL_MAX_SECONDS) {
        // 位置已经走到终点，只差姿态：**保持 traveling**，下一帧继续按预算收敛。
        // 这不是「静默卡死」——它有界（`ARRIVAL_TAIL_MAX_SECONDS`）且可观测
        // （`arrivalStatus === 'settling'`），并且不会触发抵达事件。
        this.arrivalTailSeconds += dt;
        this.arrivalStatus = 'settling';
        this.arrivalReached = false;
        this.arrivalRefused = false;
      } else {
        this.arrivalStatus = 'exhausted';
        this.arrivalRefused = true;
        this.arrivalReached = false;
        this.traveling = false;
        this.paused = false;
      }

      this.position.copy(this.finalPosition);
      this.progress = 1;
      this.speed = 0;
      this.railU = leg.kind === 'entry' ? leg.arrivalU : leg.uTo;
      // 抵达时镜头停在停靠位，离金轨仍是 arrivalDistance 量级——如实报出来。
      this.railOffset = this.active.distanceToRail(this.railU, this.finalPosition);
      if (this.arrivalStatus !== 'settling') this.deviation.set(0, 0, 0);
    }

    // `arrived` 只在**真的**抵达精确构图时为 true：拒绝对齐的那一帧
    // 不许触发「抵达」业务事件（否则外部会把一次未完成的行程当成完成）。
    return this.emit(atEnd && this.arrivalReached);
  }

  private emit(arrived: boolean): MotionFrame {
    this.frame.progress = this.progress;
    this.frame.speed = this.speed;
    this.frame.traveling = this.traveling;
    this.frame.paused = this.paused;
    this.frame.arrived = arrived;
    this.frame.arrivalReached = this.arrivalReached;
    this.frame.railU = this.railU;
    this.frame.railOffset = this.railOffset;
    return this.frame;
  }
}
