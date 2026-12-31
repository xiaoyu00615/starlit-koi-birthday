import { PerspectiveCamera, Quaternion, Vector3 } from 'three';

import {
  candidateMotionAssembly,
  createPathCandidate,
  DEFAULT_PATH_CANDIDATE_ID,
  type CameraPathCandidate,
  type CandidateTimeTable,
  type PathCandidateId,
} from '../camera/CameraPathCandidates';
import { quaternionAngleStable } from '../camera/CameraRotation';
import { CameraRig } from '../camera/CameraRig';
import { CandidatePathSource, candidateLookField } from '../camera/MotionPathSource';
import {
  failedConstraints,
  mappingFingerprint,
  planSignature,
  type MotionFeasibility,
} from '../camera/CameraMotionPlan';
import { CameraMotion, type SolverFlags } from '../camera/CameraMotion';
import { CAMERA_TUNING, type CameraTuning } from '../camera/CameraConfig';
import {
  TuningTracker,
  type TuningSnapshot,
  type TuningState,
} from '../camera/CameraTuningState';
import { forwardOf, lookRotation } from '../math/vector';
import { IGNITION_SECONDS, type StarNodeSpec } from '../nodes/StarNodeConfig';
import { projectNodes, type ProjectedNode } from '../nodes/StarNodeInteraction';
import {
  createOrbitPlan,
  resolveArrivalFrame,
  segmentsCovering,
  type ArrivalFrame,
  type OrbitLeg,
  type OrbitPlan,
} from '../orbit/OrbitPlan';
import { createG11Track } from '../orbit/G11Track';
import { CameraCoreController } from '../camera-core/controller';
import { coverageNdc, fitOverviewPose, overviewDirectionFor } from '../camera-core/freeflight';
import type { FlightPlan } from '../camera-core/profile';
import { createTrackNetwork, type TrackNetwork } from '../camera-core/network';
import { createFigureEightNetwork } from '../camera-core/figureEight';
import {
  G13_DEFAULT_SEED,
  G21_DEFAULT_PATTERN_STYLE,
  generateStarPattern,
  type G21PatternStyle,
  type StarPattern,
} from '../camera-core/pattern';
import { serializeDebugSnapshot, type DebugSnapshot } from '../camera-core/debug';
import {
  G17_BEZIER_DEFAULT,
  normalizeBezierShape,
  type BezierSpeedShape,
} from '../camera-core/bezier';
import {
  G17_SPEED_FEEL_DEFAULT,
  SpeedFeelState,
  type SpeedFeelSettings,
} from '../camera-core/speedFeel';
import { CAMERA_CORE_LIMITS } from '../camera-core/limits';
import {
  G19_ENTRY_DEFAULT,
  G20_ENTRY_DEFAULT,
  entryRevealAt,
  normalizeEntrySettings,
  planEntrySequence,
  type EntrySequenceSettings,
} from '../camera-core/entrySequence';
import { planDirectFlight, type DirectFlightPlan } from '../camera-core/directFlight';
import {
  G19_RECESSION_DEFAULT,
  G20_RECESSION_DEFAULT,
  StarRecessionState,
  normalizeRecessionSettings,
  recessionGainFor,
  recessionStreakFor,
  type StarRecessionSettings,
} from '../camera-core/starRecession';
import { isAtNodeArrival, resolveTravelDecision } from '../orbit/leg-resolution';
import {
  angularSpeed,
  angleToTarget,
  headingError,
  velocityFollowError,
  readOrientation,
} from '../camera/CameraTelemetry';
import { OrbitSampler } from '../orbit/OrbitSampler';

import { ArrivalWindow } from './ArrivalWindow';
import {
  QUALITY_BUDGETS,
  detectQuality,
  readPalette,
  resolvePixelRatio,
  type QualityLevel,
} from './StarfieldConfig';
import { StarfieldLifecycle } from './StarfieldLifecycle';
import { createRenderer, supportsWebGL, type RendererHandle } from './StarfieldRenderer';
import { StarfieldScene } from './StarfieldScene';

export type StageStatus = 'ready' | 'unsupported' | 'context-lost';

/** G18 终局停留时长（秒）：抵达最后一颗星后停留再拉起。 */
export const G18_FINALE_HOLD_SECONDS = 2.2;

/**
 * 舞台自身的阶段机。
 *
 * 为什么不能只看 `CameraMotion.traveling`：位移结束到「祝福揭晓」之间还有
 * `IGNITION_SECONDS × 0.55 ≈ 0.52s` 的点亮动画。这段时间里 `traveling` 已经
 * 是 false，但旅程仍然是 `traveling` 阶段、HUD 仍然允许暂停。早期版本把
 * 三个不同的阶段混成一个布尔量，于是「点亮期间暂停」既不冻结动画、
 * 也不阻止抵达事件，最后可能卡在旅行中且已暂停。
 *
 * - `flying`   摄像机在飞（`motion.isTraveling`）
 * - `igniting` 摄像机已停、星体正在点亮、揭晓计时中（还没有 onArrive）
 * - `settled`  已发出 onArrive，等下一次 `travelTo`
 * - `idle`     既没飞也没有待揭晓的抵达（全景机位 / 刚重置）
 */
/**
 * 摄像机朝向的可测量快照（Camera Lab 与验收采样共用）。
 *
 * 角度字段一律以**度**给出，只有 `durationAdjustment` 内的角度也是度；
 * 这样面板、报告与断言读的是同一个数，不用在每处再乘 180/π。
 */
export type CameraSnapshot = {
  phase: StagePhase;
  traveling: boolean;
  paused: boolean;
  position: [number, number, number];
  /**
   * 实际渲染的四元数（**不是** forward/up 反推出来的）。
   *
   * 浏览器位姿证据要的是「屏幕上那一帧的完整姿态」，四元数是最小完备表示；
   * 用它算相邻帧转角可以避开 forward/up 在 pole 附近的奇异。
   */
  quaternion: [number, number, number, number];
  forward: [number, number, number];
  up: [number, number, number];
  lookTarget: [number, number, number];
  pathForward: [number, number, number];
  travelDirection: [number, number, number] | null;
  lookErrorDeg: number;
  headingErrorDeg: number | null;
  /** 渲染视线与相邻渲染帧位移的夹角。静止或重播落位时不定义。 */
  velocityErrorDeg: number | null;
  angularSpeedDeg: number | null;
  speed: number;
  progress: number;
  railU: number | null;
  /**
   * 本帧舞台推进的秒数（暂停 / 减少动效时为 0）。
   *
   * 与 `motionDelta` 分开：舞台的 `step` 还管点亮动画与呼吸缓动，控制器的
   * 步长只代表「这一帧位移走了多久」。位姿证据要能把两者对上，否则
   * 「暂停时画面冻结」无法与「控制器还在偷偷推进」区分开。
   */
  frameDelta: number;
  /** 本帧控制器**真正**推进的秒数（暂停、未飞行、已抵达时都是 0）。 */
  motionDelta: number;
  /**
   * 舞台的**帧序号**：每进入一次 `handleFrame` 自增（暂停时也自增）。
   *
   * 用途只有一个：让浏览器采样能回答「有没有重复帧 / 漏帧」。
   * 采样的 rAF 与引擎的 rAF 是**两条队列**，光看采样序号分不清
   * 「同一帧被采了两次」与「引擎真的少推进了一帧」。
   */
  frameIndex: number;
  /** 当前航段（`null` = 没在飞）；`kind` 区分轨道段与入场段。 */
  leg: { fromId: string; toId: string; kind: string } | null;
  /** 本帧的求解分支四标志（RED §IV：谁真的执行了）。 */
  solverFlags: SolverFlags;
  /**
   * **实际渲染参数**的版本号：每次 `setCameraTuning` 自增（`desired`）。
   *
   * 逐帧带上它，就能证明「舞台上此刻用的是哪份配置」——飞行中改参数会
   * 在时间轴上留下一个可辨的版本跳变，而不是靠事后猜。
   *
   * ⚠️ 它**不是**「这一段是按哪一版飞的」：那一个在 `planRevision` 里。
   * 两者在飞行中改参数之后必然不同（C00-2 / F23：配置值与版本身份必须原子对应，
   * 而且必须区分「渲染参数 / 轨道几何配置 / 运动计划配置」）。
   */
  tuningRevision: number;
  /**
   * **运动计划**的版本号（`CameraPathPlan.revision`）：起飞那一刻的配置版本。
   *
   * 没在飞时为 `null`（没有计划就没有版本，不伪造成 0）。
   */
  planRevision: number | null;
  /** 本段轨道几何使用的配置版本（与 `planRevision` 同源；分开只为口径完整）。 */
  geometryRevision: number | null;
  durationAdjustment: {
    base: number;
    actual: number;
    introTurnDeg: number;
    outroTurnDeg: number;
    cruiseTurnDeg: number;
    capped: boolean;
    reason: 'turn' | 'none';
  };
  arrivalSnapDeg: number;
  /**
   * 控制器自己的出发 / 抵达融合窗口（进度 0→1）。
   *
   * 验收要把「巡航段」切出来算跟随误差：写死 0.18–0.82 会把反向航段的
   * 180° 转身算进巡航，于是「跟不住」其实是「正在回头」。窗口由控制器给出，
   * 量测才与它自己的时序一致。
   */
  blendWindows: { introEnd: number; outroStart: number };
};

export type StagePhase = 'idle' | 'flying' | 'igniting' | 'settled';

export type StageMetrics = {
  fps: number;
  pixelRatio: number;
  quality: QualityLevel;
};

/** 供端到端与证据采集读取的位姿快照（纯数值，不含 three 对象）。 */
export type StagePoseSnapshot = {
  position: [number, number, number];
  quaternion: [number, number, number, number];
  /** 当前主轨道参数（0→1 等弧长）；入场段 / 全景机位为 null。 */
  railU: number | null;
  /**
   * **实际渲染的**摄像机到金轨的距离（含 CameraRig 的呼吸与指针偏移）。
   * railU 为 null 时同样为 null：没有参考位置就不报距离。
   */
  railOffset: number | null;
  /** 同一时刻「控制器位姿」到金轨的距离（不含 CameraRig）。 */
  railOffsetMotion: number | null;
  /** 金轨上对应点的世界坐标，供外部独立复算距离。 */
  railPoint: [number, number, number] | null;
  progress: number;
  /** 剩余飞行时间（秒）；飞行中暂停时不再减少，点亮中表示剩余揭晓时间。 */
  remaining: number;
  traveling: boolean;
  paused: boolean;
  /** 当前处在哪个阶段（flying / igniting / settled / idle）。 */
  phase: StagePhase;
  /** 当前高亮的轨段 id。入场段不在主轨上，这里为空。 */
  activeOrbit: string[];
  /** 入场引导线是否正在被走（此时 railU 为 null，但镜头确实在一条可见的线上）。 */
  entryActive: boolean;
  /**
   * 当前**画在屏幕上**的入场引导线端点（世界坐标）。
   * 首次入场途中改道后它会立刻指向新目标——验收就是拿它和镜头位置对账。
   */
  entryFrom: [number, number, number] | null;
  entryTo: [number, number, number] | null;
};

export type StarfieldStageOptions = {
  /** 画布挂载容器（由装配层提供，引擎不依赖路由）。 */
  host: HTMLElement;
  nodes: readonly StarNodeSpec[];
  reducedMotion: boolean;
  onArrive?: (nodeId: string) => void;
  onMetrics?: (metrics: StageMetrics) => void;
  onStatusChange?: (status: StageStatus) => void;
  /**
   * Camera Lab 候选变更通知（装配层用）：G18 入场门需要知道
   * 当前候选——切到 G18 时装配层把旅程重置回入场（idle），
   * 页面呈现入场界面，点击开始才飞第一颗星。引擎本身不持有
   * 旅程状态，只报告候选事实。
   */
  onCandidateChange?: (candidate: PathCandidateId) => void;
  /**
   * G20 终局状态通知（装配层用）：finaleState 变为 'overview'
   * = 终局完全拉起来并停稳，装配层此时才展示完成/重来选项
   * （抵达最后一颗时不早弹）。引擎只报告事实。
   */
  onFinaleStateChange?: (state: 'none' | 'pulling' | 'overview' | 'returning') => void;
};

/**
 * 三维舞台。
 *
 * 生命周期：create() → start() → …每帧… → dispose()。
 * 对外只暴露「前往某颗星 / 设置节点状态 / 报告屏幕坐标」，
 * 不暴露 three 对象，页面拿不到场景图也就无法绕过轨道规划改摄像机。
 *
 * 轨道契约：可见星轨与摄像机取位共用同一个 `OrbitPlan`，
 * 摄像机位置 = 轨道点 + 伴轨偏移，偏移上界见 `COMPANION.maxOffset`。
 */
export class StarfieldStage {
  private readonly options: StarfieldStageOptions;
  private readonly host: HTMLElement;
  private readonly canvas: HTMLCanvasElement;
  private readonly renderer: RendererHandle;
  private readonly scene: StarfieldScene;
  private readonly camera: PerspectiveCamera;
  private readonly rig: CameraRig;
  private readonly motion: CameraMotion;
  private readonly lifecycle: StarfieldLifecycle;
  private plan: OrbitPlan;
  /** 原布局计划（离开 G13 时还原；G13 图案只换 plan 不动原数据）。 */
  private readonly basePlan: OrbitPlan;

  private quality: QualityLevel;
  private pointerX = 0;
  private pointerY = 0;
  /**
   * 抵达揭晓窗口：自带**可冻结的时钟**，点亮动画与揭晓倒计时都读它。
   * 位移结束后 `motion.pause()` 已经没有东西可冻，暂停靠这里实现。
   */
  private readonly arrivalWindow = new ArrivalWindow();
  private disposed = false;

  private pendingArrival: string | null = null;

  /**
   * 最近一次「已经揭晓」的节点。
   *
   * `ArrivalWindow` 揭晓之后就不再暴露节点 id（`pendingNode` 变 null），
   * 但舞台需要它来判断「用户又点了同一颗已经抵达的星」——那种情况必须
   * 什么都不做：不重置揭晓、不再排一次倒计时、不点亮第二遍。
   */
  private arrivedNode: string | null = null;
  private readonly railProbe = new Vector3();
  private readonly sampler: OrbitSampler;
  private lastTravel: { fromId: string; toId: string } | null = null;
  /** 测试台的循环设置；null 表示不循环。 */
  private labLoop: { fromId: string; toId: string } | null = null;
  /**
   * 镜头路径候选：初始值即正式默认（`DEFAULT_PATH_CANDIDATE_ID`，G7）。
   *
   * Camera Lab 可经 `setPathCandidate` 切到 G2/G4/G5/G8 对照；切回默认或传
   * `null` 都回到正式默认。下一段航段的 `travelOrbit` 会拿到一个
   * `CandidatePathSource`，于是**真控制器**走候选曲线，而不是只画一条线。
   */
  private pathCandidate: PathCandidateId = DEFAULT_PATH_CANDIDATE_ID;
  /** G12 新摄影机核心（仅 G12 候选时驱动舞台；默认 G7 不受影响）。 */
  private readonly core = new CameraCoreController();
  /** 开发者调试视图期望开关（Camera Lab 常驻；仅 G12/G13 时真正显示多线）。 */
  private debugViewEnabled = false;
  /** G13 图案种子（预览包固定种子，Lab 可切换）。 */
  private g13Seed = G13_DEFAULT_SEED;
  private g13Pattern: StarPattern | null = null;
  /** 当前图案变体：G15 无尖角图案与 G13/G14 旧图案同种子不同几何，互切须重建。 */
  private patternVariant: 'g13' | 'g15' | 'g17' | 'g18' | 'g20' | 'g21' | null = null;
  /** G21 图案方案（四方案探索，Lab 可切换；未定版）。 */
  private g21PatternStyle: G21PatternStyle = G21_DEFAULT_PATTERN_STYLE;
  /** G17 贝塞尔变速形状（Lab 可调；改形状作废预规划、下一段生效）。 */
  private bezierShape: BezierSpeedShape = { ...G17_BEZIER_DEFAULT };
  /** G17 速度感开关（FOV/banking/星尘，Lab 可开关对比）。 */
  private speedFeelSettings: SpeedFeelSettings = { ...G17_SPEED_FEEL_DEFAULT };
  private readonly speedFeel = new SpeedFeelState();
  /** 基础 FOV（构造时相机值）；G17 呼吸在此之上叠加、离开自动回落。 */
  private baseFov = CAMERA_TUNING.fov;
  private visitedIds: readonly string[] = [];
  /** G13 终局状态：none → pulling（拉远中）→ overview（全景停留）→ returning（拉回中）。 */
  private finaleState: 'none' | 'pulling' | 'overview' | 'returning' = 'none';
  private finaleDone = false;
  private finaleDockNodeId: string | null = null;
  private finaleReturnTarget: string | null = null;
  private freeFlightPurpose: 'finale' | 'return-pullback' | 'entry' | 'direct' | null = null;
  /** G20 最近一段飞行模式（验收/调试读数）：direct 直飞 / line 沿线。 */
  private lastTravelMode: 'direct' | 'line' | 'entry' | 'finale' | null = null;
  private lastDirectPlan: DirectFlightPlan | null = null;
  /** G20 积分后退：上一帧相机位置（传送跳变时重置偏移）。 */
  private recessionPrevCamera: Vector3 | null = null;
  /** G19 入场设置（时长 6–9s 等，Lab 可调）。 */
  private entrySettings: EntrySequenceSettings = { ...G19_ENTRY_DEFAULT };
  /** G19 星空后退设置（默认克制，Lab 开关+强度）。 */
  private recessionSettings: StarRecessionSettings = { ...G19_RECESSION_DEFAULT };
  private readonly recessionState = new StarRecessionState();
  /**
   * G19 显现阶段：empty 空星空（七星/主线隐藏）→ entering
   * 点击后 dolly 前移首星渐入 → journey 逐星渐次显现。
   * 非 G19 不使用（显现恒全开）。
   */
  private g19Phase: 'empty' | 'entering' | 'journey' = 'empty';
  private g19LineReveal = 0;
  private readonly g19NodeReveal = new Map<string, number>();
  /**
   * G18 终局停留：抵达最后一颗星后先停留再拉起（旧行为揭晓
   * 完成约 0.52s 就拉走，用户「没真正飞到最后」的一部分）。
   * 记录 settled 时刻（舞台时钟），满 G18_FINALE_HOLD_SECONDS
   * 才触发 playFinale；其它候选不等待，行为不变。
   */
  private finaleSettledAt: number | null = null;
  /**
   * G14 点击预规划缓存：停靠静止时分片预先规划到各星的飞行，
   * 点击命中缓存即零规划延迟出发。key 绑定起点位姿/种子/横竖屏，
   * 位姿一变整表作废重算（绝不拿旧起点计划硬套）。
   */
  private preplanCache = new Map<string, FlightPlan>();
  private preplanKey = '';
  private preplanTimer: ReturnType<typeof setTimeout> | null = null;
  /** 本段建出来的候选（只读引用：俯视轨迹图与读数用）。 */
  private lastCandidate: CameraPathCandidate | null = null;
  /**
   * 本段的**交付量测**（每段归零）。
   *
   * IF03 / IF04 把它从「控制器自报的 `currentSpeed`」改成「相邻**交付位姿**之差
   * ÷ 真实步长」：
   *
   * - 量测控制器求解完成的位姿，渲染后的视线与位移夹角单独统计。
   * - 速度不由 `currentSpeed` 给出：`currentSpeed` 会在暂停 / 收尾 / 抵达对齐时
   *   被归零，用它取峰值会漏计（复审 §4 点名的那条缝）；
   * - 授权传送（`snapTo` / 重播落位）单独记成 `landing`，并把基线重置——
   *   传送**本身**不计入飞行速度，但**传送之后的每一帧**都计入，包括首帧。
   */
  private readonly labTrace = {
    frames: 0,
    seconds: 0,
    previous: new Vector3(),
    previousQuaternion: new Quaternion(),
    hasPrevious: false,
    maxSpeed: 0,
    maxAngular: 0,
    firstFlight: null as null | {
      speed: number;
      step: number;
      /** 第一个真正推进的帧**交付**的位置（IF03 要求单独捕获的那一个点）。 */
      position: [number, number, number];
    },
    /** 授权落位：`snapTo` 前后各一个位置（`frame` 用来说明它属于哪一段）。 */
    landing: null as null | {
      from: [number, number, number];
      to: [number, number, number];
      distance: number;
      frame: number;
    },
    /** 本段起始帧号：落位早于它就不算本段的。 */
    segmentStart: 0,
    /** 飞行途中的异常位移（不是授权传送）：距离 / 步长 / 折算速度 / 进度。 */
    flightTeleports: [] as Array<{ distance: number; step: number; impliedSpeed: number; progress: number }>,
  };
  /** 防止「零时长航段」在循环里立刻自我重入。 */
  private labLoopGuard = false;
  /** 朝向快照用的临时量：每帧最多读一次，复用不分配。 */
  private readonly travelProbe = new Vector3();
  private readonly projectProbe = new Vector3();
  private readonly previousQuaternion = new Quaternion();
  private readonly renderedPrevious = new Vector3();
  private velocityErrorDeg: number | null = null;
  /**
   * 本帧的角速度（弧度 / 秒），由渲染循环算好，快照只读不写。
   *
   * 为什么不在 `getCameraSnapshot()` 里现算：那个方法会被**面板**和**验收采样**
   * 各调一次，频率还不一样。现算等于「用上一次调用以来的转角 ÷ 单帧时长」——
   * 面板每两帧才重绘一次，就会把两帧的转角摊到一帧上，读数被放大成两倍。
   * 实测因此读出 175°/s，而控制器全程贴着 95°/s 上限、从未越界。
   * 读数本身是指标的一部分，所以它必须和「推进了多少时间」同源。
   */
  private frameAngularSpeed: number | null = null;
  /** 最近一帧舞台推进的秒数（暂停为 0）：位姿快照的 `frameDelta`。 */
  private frameStep = 0;
  /** 舞台帧序号：只增，快照只读（观测用，不参与任何决策）。 */
  private frameIndex = 0;
  /** 配置读取契约（A09）：`desired / pending / effective` 的唯一实现。 */
  private readonly tuningTracker = new TuningTracker();
  /**
   * 用户**请求**的参数（`setCameraTuning` 换的就是它）。
   *
   * 注意它不等于「本段生效的参数」：时长、融合窗口与终点构图在 `travelOrbit`
   * 那一刻就定死了，之后换 tuning 只影响后续帧的读值。三者的区分见
   * `getTuningState()`（CAMERA-03-A / A09）。
   */
  private tuning: CameraTuning = CAMERA_TUNING;

  private lastMetricsAt = 0;
  private width = 1;
  private height = 1;

  private constructor(
    options: StarfieldStageOptions,
    canvas: HTMLCanvasElement,
    renderer: RendererHandle,
    scene: StarfieldScene,
    quality: QualityLevel,
    plan: OrbitPlan,
  ) {
    this.options = options;
    this.host = options.host;
    this.canvas = canvas;
    this.renderer = renderer;
    this.scene = scene;
    this.quality = quality;
    this.plan = plan;
    this.basePlan = plan;

    const size = this.measure();

    this.camera = new PerspectiveCamera(
      CAMERA_TUNING.fov,
      size.width / Math.max(size.height, 1),
      CAMERA_TUNING.near,
      CAMERA_TUNING.far,
    );

    this.rig = new CameraRig(this.camera);
    this.sampler = new OrbitSampler(plan);
    this.motion = new CameraMotion({
      instant: options.reducedMotion,
      sampler: this.sampler,
    });

    // 初始位姿：全景机位，且不在轨道上（railU = null）。
    this.motion.setPose(
      plan.overview.position.clone(),
      lookRotation(
        plan.overview.position,
        new Vector3().subVectors(plan.overview.lookAt, plan.overview.position).normalize(),
      ),
      null,
    );

    this.lifecycle = new StarfieldLifecycle({
      quality,
      onFrame: this.handleFrame,
      onQualityChange: this.handleQualityChange,
    });

    this.resize();

    canvas.addEventListener('webglcontextlost', this.handleContextLost, false);
  }

  static create(options: StarfieldStageOptions): StarfieldStage | null {
    if (!supportsWebGL()) {
      options.onStatusChange?.('unsupported');
      return null;
    }

    const canvas = document.createElement('canvas');
    canvas.className = 'memoria-stage-canvas';
    canvas.setAttribute('aria-hidden', 'true');
    canvas.dataset.stage = 'starfield';
    options.host.appendChild(canvas);

    const palette = readPalette();
    const quality = StarfieldStage.resolveInitialQuality(options.reducedMotion);
    const budget = QUALITY_BUDGETS[quality];
    const pixelRatio = resolvePixelRatio(window.devicePixelRatio || 1, quality, budget);

    const renderer = createRenderer(canvas, palette, {
      antialias: quality === 'high',
      pixelRatio,
    });

    if (!renderer) {
      canvas.remove();
      options.onStatusChange?.('unsupported');
      return null;
    }

    // 计划在这里生成一次：之后场景画它、摄像机贴着它飞，都是同一份几何。
    const plan = createOrbitPlan(
      options.nodes.map((node) => ({ id: node.id, position: node.position })),
      CAMERA_TUNING,
    );

    const scene = new StarfieldScene({ palette, budget, nodes: options.nodes, plan });
    scene.setQuality(quality);

    const stage = new StarfieldStage(options, canvas, renderer, scene, quality, plan);

    stage.resize();
    options.onStatusChange?.('ready');
    return stage;
  }

  private static resolveInitialQuality(reducedMotion: boolean): QualityLevel {
    const coarse = typeof window.matchMedia === 'function'
      ? window.matchMedia('(pointer: coarse)').matches
      : false;

    return detectQuality({
      devicePixelRatio: window.devicePixelRatio || 1,
      hardwareConcurrency: navigator.hardwareConcurrency ?? 4,
      coarsePointer: coarse,
      reducedMotion,
      minViewportSide: Math.min(window.innerWidth, window.innerHeight),
    });
  }

  private measure(): { width: number; height: number } {
    const width = this.host.clientWidth || window.innerWidth;
    const height = this.host.clientHeight || window.innerHeight;
    return { width: Math.max(1, width), height: Math.max(1, height) };
  }

  start(): void {
    this.lifecycle.start();
  }

  stop(): void {
    this.lifecycle.stop();
  }

  /**
   * 换摄像机参数（**只允许开发模式的 Camera Lab 调用**）。
   *
   * 不重建轨道计划：计划里的停靠位几何不会变。需要几何重建的参数由面板
   * 明确标注「刷新后生效」，并存进本地存储，下次创建舞台时生效。
   */
  setCameraTuning(tuning: CameraTuning): void {
    // 顺序是**先登记、再分发**（B00-4）：`install` 会深冻结一份拷贝并给出版本号，
    // 之后所有下游拿到的都是这份不可变拷贝。反过来（先分发原对象）会让
    // 「本段生效值」重新变成活引用，B-03 就回来了。
    const revision = this.tuningTracker.install(tuning);
    const installed = this.tuningTracker.desiredTuning;
    void revision;

    this.tuning = installed;
    this.motion.setTuning(installed);
    this.sampler.setTuning(installed);
    // 曲率自适应速度的增益只对**下一段**生效：本段的密度曲线在起飞时已算好，
    // 中途换等于在飞行途中改时间映射，位置会跳。
    this.motion.setSpeedShaping(installed.speedShaping);
  }

  /** 最近一次飞行的起止（Camera Lab 用来重播这一段）。 */
  getLastTravel(): { fromId: string; toId: string } | null {
    return this.lastTravel;
  }

  /**
   * **用户请求**的 18 个可调参数（`desired`）。
   *
   * 命名曾经是 `getEffectiveTuning`，但它读的是 `setCameraTuning` 装进来的那份，
   * 也就是**请求值**，不是「本段生效值」——飞行中改参数后两者会不同。
   * A09 把契约拆成 `desired / pending / effective` 三档，见 `getTuningState()`。
   */
  getDesiredTuning(): TuningSnapshot {
    return this.tuningTracker.desired();
  }

  /**
   * **本段生效**的 18 个可调参数（`effective`）。
   *
   * 来源是 `CameraMotion.planSnapshot`：`travelOrbit` 那一刻抓的 tuning 引用；
   * 本段的时长、融合窗口与终点构图都是按它算的。
   *
   * 没在飞的时候 `generation = 0`：没有「本段」，此时如实退化为 `desired`，
   * 而不是伪造成「有一段生效配置」。
   */
  getEffectiveTuning(): TuningSnapshot & { generation: number } {
    return this.tuningTracker.effective(this.motion.planSnapshot);
  }

  /**
   * 配置读取契约（A09）：`desired / pending / effective` 一次说清。
   *
   * - `desired`：用户最后一次请求的；
   * - `effective`：**本段**计划时真正使用的；
   * - `pending`：两者不是同一版 ⇒ 新配置要等下一次 `travelOrbit` 才生效。
   *
   * 本阶段只建立**读取**契约；参数冻结策略、过渡动画与 Camera Lab UI 重构
   * 留给后续阶段，不在这里拍板。
   */
  getTuningState(): TuningState {
    return this.tuningTracker.state(this.motion.planSnapshot);
  }

  /**
   * 重播一段：先落位到起点，再起飞。
   *
   * 只给 Camera Lab 用。`snapTo` 是唯一允许瞬移的入口，所以重播的起点
   * 一定是某个节点的停靠位——不是「上次停在半路的那个点」。
   * `fromId` 为 `overview` 时回到全景机位。
   */
  replayTravel(fromId: string, toId: string): void {
    if (fromId === 'overview') {
      this.showOverview();
    } else {
      this.snapTo(fromId);
    }
    this.arrivalWindow.reset();
    this.arrivedNode = null;
    this.travelTo(toId);
    // travelTo 从 u 构段。重播保留原节点名，不能将 u:0.1234 传给 snapTo。
    this.lastTravel = { fromId, toId };
  }

  /**
   * 播放指定航段（Camera Lab 的「起点 → 终点」选择）。
   *
   * 返回 false 表示这对端点构不成一段：id 不认识，或起止相同。
   * 方向不需要调用方指定——两颗星在轨道上的前后关系唯一决定它是正向还是反向，
   * 让调用方再传一次方向，迟早会出现「按钮说反向、实际飞正向」。
   */
  playSegment(fromId: string, toId: string): boolean {
    if (fromId === toId) {
      return false;
    }
    if (fromId !== 'overview' && !this.plan.stances.has(fromId)) {
      return false;
    }
    if (!this.plan.stances.has(toId)) {
      return false;
    }

    this.replayTravel(fromId, toId);
    return true;
  }

  /**
   * 这对端点会走哪个方向。
   *
   * 方向完全由两颗星在轨道上的前后关系决定（`uTo < uFrom` 即反向），
   * 面板只负责把它如实显示出来——不在 UI 里再判一次，避免两处判断不一致。
   */
  getSegmentDirection(fromId: string, toId: string): 'forward' | 'backward' | null {
    const from = this.plan.stances.get(fromId);
    const to = this.plan.stances.get(toId);

    if (!from || !to || fromId === toId) {
      return null;
    }

    return to.u < from.u ? 'backward' : 'forward';
  }

  /**
   * 循环播放设置：一段飞完立刻重飞，直到 `setLabLoop(null)`。
   *
   * 循环时不展示揭晓动画（每圈都等一次揭晓就没法看镜头了），
   * 也不改变旅程进度——回调用的是同一条 `onArrive`，旅程状态机自己会拒绝
   * 「不在飞行的抵达」。
   */
  setLabLoop(leg: { fromId: string; toId: string } | null): void {
    this.labLoop = leg && leg.fromId !== leg.toId ? { ...leg } : null;
  }

  getLabLoop(): { fromId: string; toId: string } | null {
    return this.labLoop ? { ...this.labLoop } : null;
  }

  /**
   * 切换镜头路径候选（Camera Lab 对照用；`null` = 回到正式默认 G7）。
   *
   * 只影响**下一段**航段，不重建场景、不动当前位置——它换的是
   * 「这一段镜头自己走哪条线」，可见星轨一个点都不动。
   */
  setPathCandidate(id: PathCandidateId | null): void {
    const next = id ?? DEFAULT_PATH_CANDIDATE_ID;
    const wasCore = this.isCore;
    const willCore = next === 'G12' || next === 'G13' || next === 'G14' || next === 'G15' || next === 'G16' || next === 'G17' || next === 'G18' || next === 'G19' || next === 'G20' || next === 'G21';
    const wasPattern = this.isPattern;
    const willPattern = next === 'G13' || next === 'G14' || next === 'G15' || next === 'G16' || next === 'G17' || next === 'G18' || next === 'G19' || next === 'G20' || next === 'G21';
    this.clearPreplan();
    if (next !== 'G14' && next !== 'G15' && next !== 'G16' && next !== 'G17' && next !== 'G18' && next !== 'G19' && next !== 'G20' && next !== 'G21') this.scene.setFinaleBoost(false);
    // 离开图案候选：还原原布局几何，图案只在 G13/G14 生效
    // （G13↔G14 互切保留同一图案，只换剖面/线条/终局构图）。
    if (wasPattern && !willPattern) {
      this.restoreBaseGeometry();
    }
    // 新核心与旧控制器切换时同步真实位姿/速度：切换本身不移动镜头。
    if (wasCore && !willCore) {
      this.motion.setPose(
        this.core.getPosition(),
        this.core.getQuaternion(),
        this.motion.currentRailU,
      );
      this.core.stop();
    }
    if (willCore && !wasCore) {
      this.core.setInstant(this.options.reducedMotion);
      this.core.inheritState(
        this.motion.getPosition(),
        this.motion.getQuaternion(),
        this.motion.isTraveling && !this.motion.isPaused
          ? this.motion.getVelocity()
          : new Vector3(),
      );
      this.motion.stop();
    }
    this.pathCandidate = next;
    // 进入图案候选：生成/应用随机图案（星辰+金轨+主线+停靠协调更新）。
    // G14↔G15 互切图案变体不同（旧交替 vs 无尖角），须重建几何；
    // G13↔G14 同变体保留同一图案，只换剖面/线条/终局构图。
    const nextVariant = next === 'G21' ? 'g21' : next === 'G20' ? 'g20' : next === 'G18' || next === 'G19' ? 'g18' : next === 'G17' ? 'g17' : next === 'G15' || next === 'G16' ? 'g15' : willPattern ? 'g13' : null;
    if (willPattern && (!wasPattern || this.patternVariant !== nextVariant)) {
      this.applyG13Pattern();
    } else if (willCore) {
      this.core.setNetwork(this.activeNetwork());
    }
    // G13 鼠标视差温和模式：飞行中平滑淡出、不叠加突变。
    this.rig.setGentleSway(next === 'G13' || next === 'G14' || next === 'G15' || next === 'G16' || next === 'G17' || next === 'G18' || next === 'G19' || next === 'G20' || next === 'G21');
    if (this.pathCandidate === 'G2') this.lastCandidate = null;
    // G10/G11 双轨、G12/G13 单主线：淡入常显（未点击时也可见），金轨
    // 高亮/入场线抑制，切换本身不移动镜头、不跳亮线条。
    const trackMode: 'G10' | 'G11' | 'G12' | 'G13' | 'G14' | 'G15' | 'G16' | 'G17' | 'G18' | 'G19' | 'G20' | 'G21' | null =
      this.pathCandidate === 'G10'
      || this.pathCandidate === 'G11'
      || this.pathCandidate === 'G12'
      || this.pathCandidate === 'G13'
      || this.pathCandidate === 'G14'
      || this.pathCandidate === 'G15'
      || this.pathCandidate === 'G16'
      || this.pathCandidate === 'G17'
      || this.pathCandidate === 'G18'
      || this.isEntryCandidate
        ? (this.pathCandidate as 'G10' | 'G11' | 'G12' | 'G13' | 'G14' | 'G15' | 'G16' | 'G17' | 'G18' | 'G19' | 'G20' | 'G21')
        : null;
    this.scene.setTrackMode(trackMode);
    this.schedulePreplan();
    this.scene.setDebugView(this.debugViewEnabled && this.isCore, this.activeNetwork());
    if (trackMode) {
      this.scene.clearActiveOrbit();
      this.scene.setEntryActive(false);
      this.applyTrailIntensity(0.28, 0.86);
    }
    // G18 入场门（用户反馈：入场界面没有、视角在画面中、直接
    // 飞到第二颗星）：切到 G18 即回到入场构图（星旋全景 +
    // 第一颗星在前景），并通知装配层把旅程重置回 idle 呈现
    // 入场界面；点击开始才飞第一颗星。其它候选切换不移动镜头，
    // 行为不变。舞台重建恢复 G18 时装配层随后 snap/travel
    // 接线会覆盖此位姿（中途进度不丢，见 JourneyStage）。
    if (next === 'G20' || next === 'G21') {
      // G20/G21 默认：入场前移参数 + 星空后退加强（Lab 仍可调；
      // 切回 G19 恢复克制默认，互为对照）。
      this.entrySettings = { ...G20_ENTRY_DEFAULT };
      this.recessionSettings = { ...G20_RECESSION_DEFAULT };
      this.recessionState.reset();
      this.recessionPrevCamera = null;
    } else if (next === 'G19') {
      this.entrySettings = { ...G19_ENTRY_DEFAULT };
      this.recessionSettings = { ...G19_RECESSION_DEFAULT };
      this.recessionState.reset();
      this.recessionPrevCamera = null;
    }
    if (next === 'G18' || next === 'G19' || next === 'G20' || next === 'G21') {
      this.showOverview();
    }
    if (next !== 'G19' && next !== 'G20' && next !== 'G21') {
      // 离开 G19/G20：显现全开、后退关闭，旧候选画面逐位恢复。
      this.g19Phase = 'empty';
      this.g19LineReveal = 1;
      this.g19NodeReveal.clear();
      this.applyRevealToScene();
      this.recessionState.reset();
    }
    this.options.onCandidateChange?.(next);
  }

  /** 应用 G13 图案几何（种子确定性；同种子同图案）。 */
  private applyG13Pattern(): void {
    const orderedIds = this.basePlan.anchors.map((anchor) => anchor.id);
    const variant = this.isG21 ? 'g21' : this.isG20 ? 'g20' : this.pathCandidate === 'G18' || this.isEntryCandidate ? 'g18' : this.pathCandidate === 'G17' ? 'g17' : this.pathCandidate === 'G15' || this.pathCandidate === 'G16' ? 'g15' : 'g13';
    const pattern = generateStarPattern(this.g13Seed, orderedIds, this.tuning, variant, this.g21PatternStyle);
    this.patternVariant = variant;
    this.g13Pattern = pattern;
    this.plan = pattern.plan;
    const specs = this.options.nodes.map((node) => {
      const position = pattern.positions.get(node.id)!;
      return {
        ...node,
        position: position.toArray() as [number, number, number],
      };
    });
    this.scene.rebuildGeometry(pattern.plan, specs);
    this.scene.nodeRenderer.setVisited(this.visitedIds);
    if (this.arrivedNode) this.scene.nodeRenderer.setFocus(this.arrivedNode);
    this.core.setNetwork(this.activeNetwork());
    this.scene.setDebugView(this.debugViewEnabled && this.isCore, this.activeNetwork());
    this.setFinaleState('none');
    this.freeFlightPurpose = null;
    this.finaleReturnTarget = null;
  }

  private restoreBaseGeometry(): void {
    this.plan = this.basePlan;
    this.g13Pattern = null;
    this.patternVariant = null;
    this.scene.rebuildGeometry(this.basePlan, this.options.nodes);
    this.scene.nodeRenderer.setVisited(this.visitedIds);
    if (this.arrivedNode) this.scene.nodeRenderer.setFocus(this.arrivedNode);
    this.setFinaleState('none');
    this.freeFlightPurpose = null;
    this.finaleReturnTarget = null;
  }

  /** G13 图案种子切换（Lab 调试；非 G13 时只记种子，切入时生效）。 */
  setG13Seed(seed: number): void {
    this.g13Seed = Math.trunc(seed);
    this.finaleDone = false;
    if (this.isPattern) {
      this.core.stop();
      this.applyG13Pattern();
      this.scene.setTrackMode(this.pathCandidate === 'G21' ? 'G21' : this.pathCandidate === 'G20' ? 'G20' : this.isEntryCandidate ? 'G19' : this.pathCandidate === 'G18' ? 'G18' : this.pathCandidate === 'G17' ? 'G17' : this.pathCandidate === 'G16' ? 'G16' : this.pathCandidate === 'G15' ? 'G15' : this.pathCandidate === 'G14' ? 'G14' : 'G13');
      this.scene.setDebugView(this.debugViewEnabled, this.activeNetwork());
      this.showOverview();
      this.schedulePreplan();
    }
  }

  /**
   * G21 图案方案切换（Lab 四方案对比；未定版）。
   * 当前是 G21 时立即重建图案几何并回空星空入场，
   * 装配层负责同步重置旅程进度（与切候选同口径）。
   */
  setG21PatternStyle(style: G21PatternStyle): void {
    this.g21PatternStyle = style;
    this.finaleDone = false;
    if (this.isG21) {
      this.applyG13Pattern();
      this.scene.setTrackMode('G21');
      this.scene.setDebugView(this.debugViewEnabled, this.activeNetwork());
      this.showOverview();
      this.schedulePreplan();
    }
  }

  getG21PatternStyle(): G21PatternStyle {
    return this.g21PatternStyle;
  }

  getG13Info(): {
    pathCandidate: PathCandidateId;
    patternVariant: 'g13' | 'g15' | 'g17' | 'g18' | 'g20' | 'g21' | null;
    patternStyle: G21PatternStyle;
    aesthetics: StarPattern['aesthetics'] | null;
    seed: number;
    finaleState: string;
    metrics: StarPattern['metrics'] | null;
    positions: Record<string, [number, number, number]> | null;
  } {
    return {
      pathCandidate: this.pathCandidate,
      patternVariant: this.patternVariant,
      patternStyle: this.g21PatternStyle,
      seed: this.g13Seed,
      finaleState: this.finaleState,
      metrics: this.g13Pattern?.metrics ?? null,
      aesthetics: this.g13Pattern?.aesthetics ?? null,
      positions: this.g13Pattern
        ? Object.fromEntries(
          [...this.g13Pattern.positions.entries()].map(([id, point]) => [
            id,
            point.toArray() as [number, number, number],
          ]),
        )
        : null,
    };
  }

  /** 预规划起点 key：位姿/种子/横竖屏任一变化即整表作废。 */
  private preplanPoseKey(): string {
    const position = this.core.getPosition();
    const quaternion = this.core.getQuaternion();
    const round = (value: number) => value.toFixed(4);
    return [
      this.pathCandidate,
      this.bezierShape.x1, this.bezierShape.x2,
      this.bezierShape.gateFraction, this.bezierShape.peakScale,
      this.g13Seed,
      this.camera.aspect < 1 ? 'portrait' : 'landscape',
      round(position.x), round(position.y), round(position.z),
      round(quaternion.x), round(quaternion.y), round(quaternion.z), round(quaternion.w),
    ].join('|');
  }

  private clearPreplan(): void {
    if (this.preplanTimer !== null) {
      clearTimeout(this.preplanTimer);
      this.preplanTimer = null;
    }
    this.preplanCache.clear();
    this.preplanKey = '';
  }

  /**
   * G14 点击预规划：停靠静止时分片（每片一颗星、setTimeout 让出
   * 主线程）预先规划到各星的飞行。用户读祝福/看星图的时间里算完，
   * 点击命中缓存直接出发——规划冻结不再堵在点击与移动之间。
   * 飞行中/非 G14/无图案时不做；位姿变化整表作废。
   */
  private schedulePreplan(): void {
    if (!this.isG14Plus || !this.g13Pattern || this.core.isTraveling
      || this.disposed) {
      return;
    }
    const key = this.preplanPoseKey();
    if (key === this.preplanKey && this.preplanCache.size > 0) return;
    this.clearPreplan();
    this.preplanKey = key;
    const network = this.activeNetwork();
    const queue = network.nodes
      .map((node) => node.id)
      .filter((id) => id !== this.arrivedNode);
    const step = () => {
      this.preplanTimer = null;
      if (this.disposed || !this.isG14Plus || this.core.isTraveling
        || this.preplanKey !== key || this.preplanPoseKey() !== key) {
        return;
      }
      const targetId = queue.shift();
      if (!targetId) return;
      const stance = this.plan.stances.get(targetId);
      const targetNode = network.nodeById(targetId);
      if (stance) {
        this.preplanCache.set(targetId, this.core.planTravel({
          network,
          targetStationId: targetId,
          // G18 抵达视线看星体中心：世界构图偏移在近停靠
          // （距星约 3.4u）时会把视线拽偏到与切向约 87°，
          // 末段大转头；星体居中也正是「真正抵达」的构图。
          endLookAt: this.pathCandidate === 'G18' || this.isEntryCandidate
            ? targetNode.star.clone()
            : this.lookAtFor(stance.lookAt),
          targetStar: targetNode.star.clone(),
          profile: this.isG20Family ? 'g20' : this.isEntryCandidate ? 'g19' : this.pathCandidate === 'G18' ? 'g18' : this.pathCandidate === 'G17' ? 'g17' : this.pathCandidate === 'G16' ? 'g16' : 'g14',
          bezierShape: this.bezierShape,
        }));
      }
      if (queue.length > 0) {
        this.preplanTimer = setTimeout(step, 0);
      }
    };
    this.preplanTimer = setTimeout(step, 0);
  }

  /** 预规划状态（验收用：已缓存目标与 key 是否与当前位姿一致）。 */
  getPreplanInfo(): { cachedIds: string[]; keyMatchesPose: boolean } {
    return {
      cachedIds: [...this.preplanCache.keys()],
      keyMatchesPose: this.preplanKey !== '' && this.preplanKey === this.preplanPoseKey(),
    };
  }

  private setFinaleState(state: 'none' | 'pulling' | 'overview' | 'returning'): void {
    if (this.finaleState === state) return;
    this.finaleState = state;
    this.options.onFinaleStateChange?.(state);
  }

  /**
   * 终局拉远：平滑拉到能看全部星轨的全景构图并停留。
   * 访问满七星后自动触发（handleFrame 检查），Lab 也可手动触发。
   * 返回 false = 当前不在图案候选或正在飞行（调用方下一帧重试，
   * 不再像 G13 那样先置 finaleDone 导致失败后永不触发）。
   * G14 构图：垂直图案长轴 + 抬高 42°（见 overviewDirectionFor），
   * 主线/金轨 ribbon 增亮；G13 保留原方向对照。
   */
  playFinale(): boolean {
    if (!this.isPattern || !this.g13Pattern || this.core.isTraveling) return false;
    const pattern = this.g13Pattern;
    const points: Vector3[] = [...pattern.positions.values()];
    if (this.pathCandidate === 'G16' || this.pathCandidate === 'G17' || this.pathCandidate === 'G18' || this.isEntryCandidate) {
      // G16/G17 终局构图只含脊线+七星（无外圈），全轨张开。
      points.push(...createFigureEightNetwork(pattern.plan).spinePoints);
    } else {
      for (let i = 0; i <= 24; i += 1) {
        points.push(pattern.plan.curve.getPointAt(i / 24, new Vector3()));
        points.push(
          pattern.network.mainAt((i / 24) * pattern.network.totalLength, new Vector3()),
        );
      }
    }
    const isG14 = this.isG14Plus;
    let pose: ReturnType<typeof fitOverviewPose>;
    if (isG14) {
      const anchorId = this.basePlan.anchors[0]?.id;
      const overview = overviewDirectionFor({
        points,
        currentPosition: this.core.getPosition(),
        aspect: this.camera.aspect,
        anchor: anchorId ? pattern.positions.get(anchorId) : undefined,
        fovDeg: this.camera.fov,
      });
      pose = fitOverviewPose({
        points,
        fovDeg: this.camera.fov,
        aspect: this.camera.aspect,
        viewDirection: overview.direction,
        margin: 0.88,
        upHint: overview.upHint ?? undefined,
      });
    } else {
      // G13 原构图（对照保留）：方向取当前机位一侧并抬高。
      const center = new Vector3();
      points.forEach((point) => center.add(point));
      center.divideScalar(points.length);
      const viewDirection = this.core.getPosition().sub(center);
      viewDirection.y += Math.max(12, viewDirection.length() * 0.45);
      if (viewDirection.lengthSq() < 1e-6) viewDirection.set(0.32, 0.52, 1);
      pose = fitOverviewPose({
        points,
        fovDeg: this.camera.fov,
        aspect: this.camera.aspect,
        viewDirection: viewDirection.normalize(),
        margin: 0.9,
      });
    }
    this.finaleDockNodeId = this.arrivedNode ?? this.lastTravel?.toId ?? null;
    this.setFinaleState('pulling');
    this.finaleDone = true;
    this.freeFlightPurpose = 'finale';
    this.lastTravelMode = 'finale';
    this.pendingArrival = null;
    this.clearPreplan();
    if (isG14) this.scene.setFinaleBoost(true);
    this.resetLabBaseline();
    const duration = this.core.travelFree({
      endPosition: pose.position,
      endQuaternion: pose.quaternion,
      minDuration: isG14 ? 3.6 : 3.2,
      shapeWarp: isG14 ? 0.35 : undefined,
      // G14 终局拉起距离更远（侧方全景），加速度/jerk 预算适度
      // 提高避免拉起拖到 9s+；峰值速度仍受巡航上限约束。
      limits: isG14
        ? { ...CAMERA_CORE_LIMITS, maxAccel: 8.6, maxJerk: 30 }
        : undefined,
    });
    if (duration === 0) {
      this.setFinaleState('overview');
      this.freeFlightPurpose = null;
    }
    return true;
  }

  /** 终局全景覆盖量测（验收：七星+全轨投影包围盒占比）。 */
  getFinaleCoverage(): ReturnType<typeof coverageNdc> | null {
    if (!this.g13Pattern) return null;
    const pattern = this.g13Pattern;
    const points: Vector3[] = [...pattern.positions.values()];
    if (this.pathCandidate === 'G16' || this.pathCandidate === 'G17' || this.pathCandidate === 'G18' || this.isEntryCandidate) {
      points.push(...createFigureEightNetwork(pattern.plan).spinePoints);
    } else {
      for (let i = 0; i <= 48; i += 1) {
        points.push(pattern.plan.curve.getPointAt(i / 48, new Vector3()));
        points.push(
          pattern.network.mainAt((i / 48) * pattern.network.totalLength, new Vector3()),
        );
      }
    }
    return coverageNdc({
      points,
      position: this.camera.position.clone(),
      quaternion: this.camera.quaternion.clone(),
      fovDeg: this.camera.fov,
      aspect: this.camera.aspect,
    });
  }

  getPathCandidate(): PathCandidateId {
    return this.pathCandidate;
  }

  private get isG20(): boolean {
    return this.pathCandidate === 'G20';
  }

  private get isG21(): boolean {
    return this.pathCandidate === 'G21';
  }

  /**
   * G20 飞行管线家族（G20/G21 共用入场前移/图案剖面/积分
   * 后退/首星迎面变大）。注意：完成后直飞只属 G20 本身
   * （isG20 精确判断），G21 简化流程明确不直飞。
   */
  private get isG20Family(): boolean {
    return this.pathCandidate === 'G20' || this.pathCandidate === 'G21';
  }

  /** 空星空入场候选（G19/G20/G21 共用入场/显现/后退管线）。 */
  private get isEntryCandidate(): boolean {
    return this.pathCandidate === 'G19' || this.pathCandidate === 'G20' || this.pathCandidate === 'G21';
  }

  /** 新核心驱动（G12 原布局 / G13/G14 随机图案共用同一控制器）。 */
  private get isCore(): boolean {
    return this.pathCandidate === 'G12'
      || this.pathCandidate === 'G13'
      || this.pathCandidate === 'G14'
      || this.pathCandidate === 'G15'
      || this.pathCandidate === 'G16'
      || this.pathCandidate === 'G17'
      || this.pathCandidate === 'G18'
      || this.isEntryCandidate;
  }

  /** 当前候选的相机网络：G16/G17/G18 八字网络（G18 终点近停靠），其余外圈网络。 */
  private activeNetwork(): TrackNetwork {
    if (this.pathCandidate === 'G16' || this.pathCandidate === 'G17' || this.pathCandidate === 'G18' || this.isEntryCandidate) {
      return createFigureEightNetwork(this.plan, {
        terminalDock: this.pathCandidate === 'G18' || this.isEntryCandidate,
      });
    }
    return this.g13Pattern?.network ?? createTrackNetwork(this.plan, this.tuning);
  }

  /** G14 行为集（终局拉起/ribbon/出发即动）：G15 在此之上只换无尖角图案。 */
  private get isG14Plus(): boolean {
    return this.pathCandidate === 'G14'
      || this.pathCandidate === 'G15'
      || this.pathCandidate === 'G16'
      || this.pathCandidate === 'G17'
      || this.pathCandidate === 'G18'
      || this.isEntryCandidate;
  }

  private get isG13(): boolean {
    return this.pathCandidate === 'G13';
  }

  /** 随机图案候选（G13/G14 共用图案几何与终局流程）。 */
  private get isPattern(): boolean {
    return this.pathCandidate === 'G13' || this.pathCandidate === 'G14' || this.pathCandidate === 'G15' || this.pathCandidate === 'G16' || this.pathCandidate === 'G17' || this.pathCandidate === 'G18' || this.isEntryCandidate;
  }

  /** 当前驱动位姿的控制器位置（G12 = 新核心，其它 = 旧 motion）。 */
  private activePosition(): Vector3 {
    return this.isCore ? this.core.getPosition() : this.motion.getPosition();
  }

  private activeQuaternion(): Quaternion {
    return this.isCore ? this.core.getQuaternion() : this.motion.getQuaternion();
  }

  private activeTraveling(): boolean {
    return this.isCore ? this.core.isTraveling : this.motion.isTraveling;
  }

  /** 开发者调试视图开关（常驻 Camera Lab；非 G12 时只记期望，切到 G12 生效）。 */
  setCameraDebugView(enabled: boolean): void {
    this.debugViewEnabled = enabled;
    this.scene.setDebugView(enabled && this.isCore, this.activeNetwork());
    this.applyRevealToScene();
  }

  isCameraDebugViewEnabled(): boolean {
    return this.debugViewEnabled;
  }

  /** G12 实时调试快照（非 G12 返回 null，不伪装新核心数据）。 */
  getCameraDebugSnapshot(): DebugSnapshot | null {
    if (!this.isCore) return null;
    this.core.setNetwork(this.activeNetwork());
    const snapshot = this.core.getDebugSnapshot(this.pathCandidate);
    snapshot.speedFeel = {
      fovDeg: this.camera.fov,
      fovDeltaDeg: this.speedFeel.fovDeltaDeg,
      bankDeg: this.speedFeel.bankDeg,
      dustFlow: this.speedFeel.dustFlow,
      speedNorm: this.speedFeel.norm,
    };
    return snapshot;
  }

  /** G17 贝塞尔形状（Lab 可调；改形状作废预规划，下一段生效）。 */
  setBezierShape(shape: Partial<BezierSpeedShape>): void {
    this.bezierShape = normalizeBezierShape({ ...this.bezierShape, ...shape });
    this.clearPreplan();
    this.schedulePreplan();
  }

  getBezierShape(): BezierSpeedShape {
    return { ...this.bezierShape };
  }

  /** G17 速度感开关（FOV/banking/星尘，Lab 对比用）。 */
  setSpeedFeelSettings(settings: Partial<SpeedFeelSettings>): void {
    this.speedFeelSettings = { ...this.speedFeelSettings, ...settings };
  }

  getSpeedFeelSettings(): SpeedFeelSettings {
    return { ...this.speedFeelSettings };
  }

  /** G17 速度感实时量（验收/Lab 读数）。 */
  getSpeedFeelState(): {
    fovDeg: number;
    fovDeltaDeg: number;
    bankDeg: number;
    dustFlow: number;
    speedNorm: number;
    shape: BezierSpeedShape;
    settings: SpeedFeelSettings;
  } {
    return {
      fovDeg: this.camera.fov,
      fovDeltaDeg: this.speedFeel.fovDeltaDeg,
      bankDeg: this.speedFeel.bankDeg,
      dustFlow: this.speedFeel.dustFlow,
      speedNorm: this.speedFeel.norm,
      shape: this.getBezierShape(),
      settings: this.getSpeedFeelSettings(),
    };
  }

  /** G12 调试快照 JSON 文本（下载/复制共用；非 G12 返回 null）。 */
  getCameraDebugSnapshotJson(): string | null {
    const snapshot = this.getCameraDebugSnapshot();
    return snapshot ? serializeDebugSnapshot(snapshot) : null;
  }

  /**
   * 本段候选的路径覆盖（`undefined` = 走 G2 金轨伴轨路径）。
   *
   * 正式默认 G7 与 Lab 切换走同一条组装路径，保证验证过的参数口径
   * （suggestedDuration / 曲率降速 / 时长上限）在正式路径同样生效。
   * 只有 rail 段才换：入场 / 收尾是直线段，它本来就没有「另一条曲线」可言，
   * 换过去只会让候选在改道段失去产品自己的入场几何。
   */
  private candidatePathOverride(
    leg: OrbitLeg,
    startPosition: Vector3,
    endLookAt?: Vector3,
    startVelocity?: Vector3,
  ):
    | {
        pathSource: CandidatePathSource;
        lookField: ReturnType<typeof candidateLookField>;
        suggestedDuration?: number;
        speedShapingGain?: number;
        timeTable?: CandidateTimeTable;
        fusionWindows?: { readonly introEnd: number; readonly outroStart: number };
        arrivalOverride?: { position: Vector3; travelDirection: Vector3 };
      }
    | undefined {
    this.lastCandidate = null;
    const id = this.pathCandidate;
    // G10/G11 连入场段也接管：从全景机位并入轨道再沿轨走，
    // 否则第一次点击仍是旧直线入场、视角在开始时突然调动。
    if (id === 'G2' || id === 'G12' || id === 'G13' || id === 'G14' || id === 'G15' || id === 'G16' || id === 'G17' || id === 'G18' || id === 'G19' || id === 'G20' || id === 'G21' || (leg.kind !== 'rail' && id !== 'G10' && id !== 'G11')) {
      return undefined;
    }
    const candidate = createPathCandidate(id, {
      plan: this.plan,
      leg,
      tuning: this.tuning,
      startPosition: startPosition.clone(),
      // G7/G8 起飞方向取镜头此刻的真实朝向（改道时同样成立）。
      startForward: forwardOf(this.motion.getQuaternion(), new Vector3()),
      // G8 用抵达视线落点钉方向场端点；G7 忽略。
      endLookAt: endLookAt?.clone(),
      // G10/G11 改道继承真实速度（同向继续、反向减速过冲）；其它候选忽略。
      startVelocity: startVelocity?.clone(),
    });
    this.lastCandidate = candidate;
    return {
      pathSource: new CandidatePathSource(candidate, this.sampler),
      lookField: candidateLookField(candidate),
      suggestedDuration: candidate.suggestedDuration,
      speedShapingGain: candidate.speedShapingGain,
      timeTable: candidate.timeTable,
      fusionWindows: candidate.fusionWindows,
      // G11 停靠点覆盖：控制器终点与候选终点同源，不末帧对齐瞬移。
      arrivalOverride: candidate.arrivalOverride
        ? {
            position: candidate.arrivalOverride.position.clone(),
            travelDirection: candidate.arrivalOverride.travelDirection.clone(),
          }
        : undefined,
    };
  }

  /**
   * 每段起飞前清量测与基线（旧基线会把落位算成首帧速度）。
   *
   * **不动** `landing`：`replayTravel` 是先 `snapTo`（记录落位）再 `travelTo`
   * （这里归零），如果这里把落位也清掉，证据里就永远读不到「落位了多少」。
   * 落位是否属于本段，由 `landing.frame >= segmentStart` 判定。
   */
  private resetLabBaseline(): void {
    const trace = this.labTrace;
    trace.frames = 0;
    trace.seconds = 0;
    trace.hasPrevious = true;
    trace.maxSpeed = 0;
    trace.maxAngular = 0;
    trace.firstFlight = null;
    trace.flightTeleports.length = 0;
    trace.segmentStart = this.frameIndex;
    trace.previous.copy(this.activePosition());
    trace.previousQuaternion.copy(this.activeQuaternion());
    this.velocityErrorDeg = null;
    if (trace.landing?.frame === this.frameIndex) {
      this.renderedPrevious.copy(trace.previous);
      this.previousQuaternion.copy(trace.previousQuaternion);
    } else {
      this.renderedPrevious.copy(this.camera.position);
    }
  }

  /** 全部清空（含落位）：换段 / 重新开始时用。 */
  private resetLabTrace(): void {
    this.resetLabBaseline();
    this.labTrace.landing = null;
  }

  /**
   * 记录一次**授权落位**（重播 `snapTo` / 回到全景）。
   *
   * 落位本身不是飞行：把「落位前 → 落位后」的位移单独记一条，然后把基线作废。
   * 这样「传送」与「飞行」在读数里是两件事，谁都没有被悄悄抹掉。
   */
  private markLanding(from: Vector3): void {
    const to = this.activePosition();
    this.labTrace.landing = {
      from: from.toArray() as [number, number, number],
      to: to.toArray() as [number, number, number],
      distance: from.distanceTo(to),
      frame: this.frameIndex,
    };
    this.labTrace.hasPrevious = false;
  }

  /**
   * IF04：交付量测。**不读** `currentSpeed`——它会在暂停 / 收尾 / 抵达对齐时归零，
   * 用它取峰值会漏计。这里只用「相邻两帧真正交付的位姿」与「这一帧真的走了多久」。
   */
  private recordDelivery(step: number): void {
    const trace = this.labTrace;
    const position = this.activePosition();
    const quaternion = this.activeQuaternion();

    if (step <= 0) {
      // 冻结帧：位置与朝向都没动，既不算帧也不动基线。
      return;
    }

    if (!trace.hasPrevious) {
      trace.previous.copy(position);
      trace.previousQuaternion.copy(quaternion);
      trace.hasPrevious = true;
      return;
    }

    const distance = position.distanceTo(trace.previous);
    const turned = quaternionAngleStable(trace.previousQuaternion, quaternion);
    const speed = distance / step;
    const angular = turned / step;

    if (Number.isFinite(speed)) {
      if (trace.firstFlight === null) {
        trace.firstFlight = { speed, step, position: position.toArray() as [number, number, number] };
      }
      if (speed > trace.maxSpeed) trace.maxSpeed = speed;
      const vMax = this.isCore
        ? CAMERA_CORE_LIMITS.cruiseSpeed
        : this.motion.motionPlan?.speed.vMax ?? null;
      const progress = this.isCore ? this.core.getProgress() : this.motion.getProgress();
      // 飞行途中的「大跳」：折算速度超过计划上限 1.5 倍，且还没到收尾段。
      // 这不是判据、不参与任何决策，只是一条**证据**：有就记下来。
      if (vMax !== null && speed > vMax * 1.5 && progress < 0.999) {
        trace.flightTeleports.push({
          distance,
          step,
          impliedSpeed: speed,
          progress,
        });
      }
    }
    if (Number.isFinite(angular) && angular > trace.maxAngular) trace.maxAngular = angular;

    trace.frames += 1;
    trace.seconds += step;
    trace.previous.copy(position);
    trace.previousQuaternion.copy(quaternion);
  }

  /**
   * 本段真实执行读数（Camera Lab 用）：全部来自 `CameraMotion` 的实测量，
   * 不是从计划反推。
   */
  getLabMetrics(): {
    pathId: PathCandidateId;
    candidate: {
      arcLength: number;
      maxRailDeviation: number;
      pathLength: number;
      forwardPolicy: string;
    } | null;
    planSeconds: number;
    remainingSeconds: number;
    progress: number;
    /** 控制器自报速度（诊断用）。峰值看 `maxSpeed`，不要用这个取峰值。 */
    speed: number;
    /** **独立量测**的峰值速度：相邻交付位置之差 ÷ 真实步长。 */
    maxSpeed: number;
    /** **独立量测**的峰值角速度：相邻交付姿态夹角 ÷ 真实步长。 */
    maxAngularRate: number;
    frames: number;
    seconds: number;
    arrivalStatus: string;
    feasibility: MotionFeasibility | null;
    vMax: number | null;
    speedRatio: number | null;
    delivered: {
      position: [number, number, number];
      quaternion: [number, number, number, number];
    };
    firstFlight: { speed: number; step: number; position: [number, number, number] } | null;
    landing: {
      from: [number, number, number];
      to: [number, number, number];
      distance: number;
      frame: number;
    } | null;
    flightTeleports: Array<{ distance: number; step: number; impliedSpeed: number; progress: number }>;
    identity: {
      planSignature: string;
      planFingerprint: number;
      mappingFingerprint: number;
      lookFieldId: string;
      revision: number;
      strategy: string;
      candidateArcLength: number | null;
      railArcLength: number | null;
    } | null;
    failedConstraints: string[];
  } {
    const plan = this.isCore ? null : this.motion.motionPlan;
    const position = this.activePosition();
    const quaternion = this.activeQuaternion();
    const candidate = this.lastCandidate;

    return {
      pathId: this.pathCandidate,
      candidate: candidate
        ? {
            arcLength: candidate.arcLength,
            maxRailDeviation: candidate.maxRailDeviation,
            pathLength: candidate.arcLength,
            forwardPolicy: candidate.meta.forwardPolicy,
          }
        : null,
      planSeconds: this.isCore
        ? this.core.durationSeconds
        : plan ? plan.duration.planned : this.motion.durationSeconds,
      remainingSeconds: this.isCore ? this.core.remainingSeconds : this.motion.remainingSeconds,
      progress: this.isCore ? this.core.getProgress() : this.motion.getProgress(),
      speed: this.isCore ? this.core.currentSpeed : this.motion.currentSpeed,
      maxSpeed: this.labTrace.maxSpeed,
      maxAngularRate: this.labTrace.maxAngular,
      frames: this.labTrace.frames,
      seconds: this.labTrace.seconds,
      arrivalStatus: this.isCore ? this.core.phase : this.motion.currentArrivalStatus,
      feasibility: plan ? plan.feasibility : null,
      vMax: this.isCore ? CAMERA_CORE_LIMITS.cruiseSpeed : plan ? plan.speed.vMax : null,
      speedRatio: this.isCore
        ? this.labTrace.maxSpeed / CAMERA_CORE_LIMITS.cruiseSpeed
        : plan && plan.speed.vMax > 0 ? this.labTrace.maxSpeed / plan.speed.vMax : null,
      delivered: {
        position: [position.x, position.y, position.z],
        quaternion: [quaternion.x, quaternion.y, quaternion.z, quaternion.w],
      },
      firstFlight: this.labTrace.firstFlight,
      landing:
        this.labTrace.landing && this.labTrace.landing.frame >= this.labTrace.segmentStart
          ? this.labTrace.landing
          : null,
      flightTeleports: this.labTrace.flightTeleports.slice(0, 8),
      identity: plan
        ? {
            planSignature: planSignature(plan),
            planFingerprint: plan.identity.fingerprint,
            mappingFingerprint: mappingFingerprint(plan.mapping),
            lookFieldId: plan.lookFieldId,
            revision: plan.identity.revision,
            strategy: plan.strategy,
            candidateArcLength: candidate ? candidate.arcLength : null,
            railArcLength: this.motion.currentLeg ? plan.identity.arcLength : null,
          }
        : null,
      failedConstraints: plan ? failedConstraints(plan.constraints) : [],
    };
  }

  /**
   * 俯视轨迹图（Camera Lab 的内嵌小图）：XZ 平面上的可见星轨、候选路径、
   * 星辰与镜头。
   *
   * 它是**补充**，不是替代：主画布本来就是真实场景里的摄像机视角。
   * 两者并排看，才能回答「镜头在这条线上的哪里、朝哪看」。
   */
  getPlanView(): {
    rail: Array<[number, number]>;
    path: Array<[number, number]> | null;
    stars: Array<{ id: string; x: number; y: number }>;
    camera: { x: number; y: number; fx: number; fy: number };
  } {
    const rail: Array<[number, number]> = [];
    const point = new Vector3();
    const steps = 160;
    let path: Array<[number, number]> | null = null;
    if (this.pathCandidate === 'G16' || this.pathCandidate === 'G17' || this.pathCandidate === 'G18' || this.isEntryCandidate) {
      // G16/G17 俯视图：脊线（穿七星）+ 完整八字环（去/回车道+交叉帽），
      // 用户可直接核对无外圈、八字路线穿七星。
      const figureEight = createFigureEightNetwork(this.plan);
      for (const spinePoint of figureEight.spinePoints) {
        rail.push([spinePoint.x, spinePoint.z]);
      }
      path = [
        ...figureEight.lanePoints.outbound,
        ...figureEight.lanePoints.return,
      ].map((lanePoint) => [lanePoint.x, lanePoint.z] as [number, number]);
    } else {
      for (let index = 0; index <= steps; index += 1) {
        this.plan.curve.getPointAt(index / steps, point);
        rail.push([point.x, point.z]);
      }
      const candidate = this.lastCandidate;
      path = candidate
        ? Array.from({ length: steps + 1 }, (_, index) => {
            const at = candidate.positionAt(index / steps, new Vector3());
            return [at.x, at.z] as [number, number];
          })
        : null;
    }

    const stars = this.plan.anchors.map((anchor) => ({
      id: anchor.id,
      x: anchor.position[0],
      y: anchor.position[2],
    }));

    const position = this.activePosition();
    const forward = forwardOf(this.activeQuaternion(), new Vector3());

    return {
      rail,
      path,
      stars,
      camera: { x: position.x, y: position.z, fx: forward.x, fy: forward.z },
    };
  }

  /** 停止测试台的播放：停表 + 取消循环，位姿留在当前帧（不瞬移）。 */
  stopLabPlayback(): void {
    this.labLoop = null;
    if (this.isCore) {
      this.core.stop();
      this.motion.setPose(
        this.core.getPosition(),
        this.core.getQuaternion(),
        this.motion.currentRailU,
      );
    }
    this.motion.stop();
    this.arrivalWindow.reset();
    this.pendingArrival = null;
    // 停表 = 这一段结束了：读数（含落位）全部清空，免得面板继续展示上一段的数。
    this.resetLabTrace();
  }

  /**
   * 用**当前参数**重建上一次的航段：从它的起点重新飞一遍。
   *
   * 为什么需要它：`setCameraTuning` 只影响后续帧（改终点朝向就是一次瞬移），
   * 所以调完「停靠距离」「巡航速度」这类参数后，唯一能看到效果的办法是重飞。
   * 这里只重飞，不动旅程状态、不动路线。
   */
  rebuildLastTravel(): boolean {
    const last = this.lastTravel;
    if (!last) {
      return false;
    }
    this.replayTravel(last.fromId, last.toId);
    return true;
  }

  /** 视口尺寸（Camera Lab 的 2D 叠加层要按这个比例画）。 */
  getViewport(): { width: number; height: number } {
    return { width: this.width, height: this.height };
  }

  /**
   * 世界坐标 → 屏幕像素（Camera Lab 叠加层用）。
   *
   * 与 `getScreenNodes()` 同一条投影路径，所以叠加层画出来的点与星点重合。
   * 落在相机背后的点返回 null——不做「背后翻折」，那是另一种假象。
   */
  projectWorldPoint(point: readonly [number, number, number]): [number, number] | null {
    this.camera.updateMatrixWorld();
    this.camera.matrixWorldInverse.copy(this.camera.matrixWorld).invert();

    const world = this.projectProbe.set(point[0], point[1], point[2]);
    // 相机看向 -Z：视图空间 z 必须为负，否则这个点在身后（投影会翻折到屏幕上）。
    if (world.clone().applyMatrix4(this.camera.matrixWorldInverse).z > -this.camera.near) {
      return null;
    }

    world.project(this.camera);
    return [((world.x + 1) / 2) * this.width, ((1 - world.y) / 2) * this.height];
  }

  getFps(): number {
    return this.lifecycle.fps;
  }

  getCanvas(): HTMLCanvasElement {
    return this.canvas;
  }

  getQuality(): QualityLevel {
    return this.quality;
  }

  /**
   * 星轨亮度：轨道模式（G10/G11）下恒定（轨道线常显、金轨不跳亮），
   * 避免点击瞬间线条突然变亮；其它模式保持原有 idle/active 变化
   * （渲染层已做不透明度阻尼，变化是渐变的）。
   */
  private applyTrailIntensity(idle: number, active: number): void {
    if (
      this.pathCandidate === 'G10'
      || this.pathCandidate === 'G11'
      || this.pathCandidate === 'G12'
      || this.pathCandidate === 'G13'
      || this.pathCandidate === 'G14'
      || this.pathCandidate === 'G15'
      || this.pathCandidate === 'G16'
      || this.pathCandidate === 'G17'
      || this.pathCandidate === 'G18'
      || this.isEntryCandidate
    ) {
      this.scene.setTrailIntensity(0.28, 0.86);
    } else {
      this.scene.setTrailIntensity(idle, active);
    }
  }

  /** 轨道线状态（验收用：常显/不透明度/总长/站台顺序）。 */
  getTrackSnapshot(): ReturnType<StarfieldScene['getTrackState']> & { pathId: PathCandidateId } {
    return { pathId: this.pathCandidate, ...this.scene.getTrackState() };
  }

  /** 回到全景机位（首页 / 重新开始）。 */
  showOverview(): void {
    // 全景机位不在主轨道上（它在轨道起点之外），所以 railU 置空：
    // 下一次出发必须走「入场引导线」，而不是零长度轨段。
    const beforeLanding = this.activePosition().clone();
    this.motion.setPose(this.overviewPose(), this.overviewQuaternion(), null);
    if (this.isCore) this.core.setPose(this.overviewPose(), this.overviewQuaternion());
    this.markLanding(beforeLanding);
    this.scene.nodeRenderer.setFocus(null);
    this.applyTrailIntensity(0.24, 0.86);
    this.scene.clearActiveOrbit();
    this.scene.setEntryActive(false);
    // 回到全景机位：引导线也回到「全景机位 → 第一颗星」的默认形状，
    // 不留上一次改道画出来的那条斜线。
    this.scene.resetEntryLine();
    this.pendingArrival = null;
    this.arrivedNode = null;
    this.arrivalWindow.reset();
    // 重开旅程必须重置终局状态机（2026-12-29 真机故障：重走
    // 01–07 不触发拉远）。旧实现 finaleState 卡在 overview/pulling，
    // 终局触发要求 state==='none' 永不成立；且首段 travelTo 会误入
    // 「终局全景返回拉回」飞向旧停靠位。showOverview 是重开/回首页
    // 的统一入口，在此完整复位，每次完整走完都能再次触发拉远。
    this.setFinaleState('none');
    this.finaleDone = false;
    this.finaleDockNodeId = null;
    this.finaleReturnTarget = null;
    this.freeFlightPurpose = null;
    this.finaleSettledAt = null;
    this.scene.setFinaleBoost(false);
    if (!this.isCore) this.core.stop();
    this.recessionState.reset();
    this.recessionPrevCamera = null;
    // G19/G20 重开回空星空：七星与主线重新隐藏，等点击开始再渐入。
    if (this.isEntryCandidate) {
      this.g19Phase = 'empty';
      this.g19LineReveal = 0;
      this.g19NodeReveal.clear();
      for (const anchor of this.basePlan.anchors) {
        this.g19NodeReveal.set(anchor.id, 0);
      }
      this.applyRevealToScene();
    }
    this.schedulePreplan();
  }

  /**
   * G18 入场构图：相机在星旋外侧、第一颗星停靠位后上方，
   * 视线落在第一颗星与星旋中心之间——入场界面下整条星旋
   * 主线与七颗星可读，第一颗星在前景，点击开始平滑并线
   * 飞入第一颗星停靠位。非 G18 用原全景机位，行为不变。
   */
  private g18EntryPose(): { position: Vector3; quaternion: Quaternion } | null {
    if (this.isEntryCandidate) return this.g19EntryPose();
    if (this.pathCandidate !== 'G18' || !this.g13Pattern) return null;
    const network = createFigureEightNetwork(this.plan, { terminalDock: true });
    const first = network.nodes[0]!;
    const centroid = new Vector3();
    for (const node of network.nodes) centroid.add(node.star);
    centroid.divideScalar(network.nodes.length);
    const position = first.outbound.position.clone()
      .addScaledVector(first.tangent, -17)
      .add(new Vector3(0, 8.5, 0))
      .addScaledVector(first.sideRight, 5);
    const lookAt = first.star.clone().multiplyScalar(0.5)
      .addScaledVector(centroid, 0.5);
    const direction = lookAt.sub(position).normalize();
    return { position, quaternion: lookRotation(position, direction) };
  }

  /** 入场构图事实（验收/Lab 读数；G18/G19 有效，其余返回 null）。 */
  getEntryInfo(): {
    position: [number, number, number];
    firstStarId: string;
    distanceToFirstStar: number;
    finaleHoldSeconds: number;
  } | null {
    const entry = this.g18EntryPose();
    if (!entry || !this.g13Pattern) return null;
    const firstId = this.basePlan.anchors[0]!.id;
    const firstStar = this.g13Pattern.positions.get(firstId)!;
    return {
      position: entry.position.toArray() as [number, number, number],
      firstStarId: firstId,
      distanceToFirstStar: entry.position.distanceTo(firstStar),
      finaleHoldSeconds: G18_FINALE_HOLD_SECONDS,
    };
  }

  /**
   * G19 空星空入场机位：第一颗星停靠位后方远处（默认后退
   * 44u+抬高 11u+侧移 9u），视线偏离首星约 12°——首星在
   * 入场时隐藏，点击后 dolly 前移中渐亮并滑入画面中心。
   * 相机真实平移约 46u 到 01 停靠位（不是变焦）。
   */
  private g19EntryPose(): { position: Vector3; quaternion: Quaternion } | null {
    if (!this.isEntryCandidate || !this.g13Pattern) return null;
    const network = createFigureEightNetwork(this.plan, { terminalDock: true });
    const first = network.nodes[0]!;
    const settings = this.entrySettings;
    const position = first.outbound.position.clone()
      .addScaledVector(first.tangent, -settings.dollyDistance)
      .add(new Vector3(0, settings.rise, 0))
      .addScaledVector(first.sideRight, settings.lateral);
    const lookAt = first.star.clone()
      .addScaledVector(first.sideRight, 10)
      .add(new Vector3(0, 5, 0));
    const direction = lookAt.sub(position).normalize();
    return { position, quaternion: lookRotation(position, direction) };
  }

  /** G19 入场设置（Lab 可调；时长夹在 6–9s）。 */
  setEntrySettings(settings: Partial<EntrySequenceSettings>): void {
    this.entrySettings = normalizeEntrySettings({ ...this.entrySettings, ...settings });
    if (this.isEntryCandidate && this.g19Phase === 'empty') {
      this.showOverview();
    }
  }

  getEntrySettings(): EntrySequenceSettings {
    return { ...this.entrySettings };
  }

  /** G19 星空后退设置（Lab 开关+强度，实时生效）。 */
  setRecessionSettings(settings: Partial<StarRecessionSettings>): void {
    this.recessionSettings = normalizeRecessionSettings({
      ...this.recessionSettings,
      ...settings,
    });
  }

  getRecessionSettings(): StarRecessionSettings {
    return { ...this.recessionSettings };
  }

  /**
   * G19 入场/显现/后退事实（验收与 Lab 读数；非 G19 返回 null）。
   */
  getEntrySequenceState(): {
    phase: 'empty' | 'entering' | 'journey';
    progress: number;
    durationSeconds: number;
    firstStarId: string;
    firstStarReveal: number;
    lineReveal: number;
    nodeReveal: Record<string, number>;
    distanceToFirstStar: number;
    cameraPosition: [number, number, number];
    recession: {
      settings: StarRecessionSettings;
      speedNorm: number;
      gains: Record<string, number>;
      streaks: Record<string, number>;
    };
  } | null {
    if (!this.isEntryCandidate || !this.g13Pattern) return null;
    const firstId = this.basePlan.anchors[0]!.id;
    const firstStar = this.g13Pattern.positions.get(firstId)!;
    const layers = ['far', 'bright', 'mid', 'dust'] as const;
    return {
      phase: this.g19Phase,
      progress: this.g19Phase === 'entering' ? this.core.getProgress() : this.g19Phase === 'journey' ? 1 : 0,
      durationSeconds: this.entrySettings.durationSeconds,
      firstStarId: firstId,
      firstStarReveal: this.g19NodeReveal.get(firstId) ?? 0,
      lineReveal: this.g19LineReveal,
      nodeReveal: Object.fromEntries(this.g19NodeReveal),
      distanceToFirstStar: this.camera.position.distanceTo(firstStar),
      cameraPosition: this.camera.position.toArray() as [number, number, number],
      recession: {
        settings: this.getRecessionSettings(),
        speedNorm: this.recessionState.speedNorm,
        gains: Object.fromEntries(layers.map((layer) => [
          layer,
          recessionGainFor(layer, this.recessionSettings, this.recessionState.speedNorm),
        ])),
        streaks: Object.fromEntries(layers.map((layer) => [
          layer,
          recessionStreakFor(layer, this.recessionSettings, this.recessionState.speedNorm),
        ])),
      },
    };
  }

  /** G20/G21 事实（验收/Lab 读数；非 G20/G21 返回 null）。 */
  getG20State(): {
    candidate: PathCandidateId;
    patternStyle: G21PatternStyle;
    finaleState: string;
    lastTravelMode: string | null;
    visitedCount: number;
    direct: {
      duration: number;
      chordLength: number;
      pathLength: number;
      arcChordRatio: number;
      peakSpeed: number;
      peakOmegaDeg: number;
      maxHeadingErrorDeg: number;
      turnDeg: number;
    } | null;
    recessionOffsets: Record<string, { x: number; y: number; z: number }>;
    pattern: ReturnType<StarfieldStage['getG13Info']>;
  } | null {
    if (!this.isG20Family) return null;
    const plan = this.lastDirectPlan;
    return {
      candidate: this.pathCandidate,
      patternStyle: this.g21PatternStyle,
      finaleState: this.finaleState,
      lastTravelMode: this.lastTravelMode,
      visitedCount: this.visitedIds.length,
      direct: plan ? {
        duration: plan.duration,
        chordLength: plan.chordLength,
        pathLength: plan.pathLength,
        arcChordRatio: plan.arcChordRatio,
        peakSpeed: plan.peakSpeed,
        peakOmegaDeg: plan.peakOmegaDeg,
        maxHeadingErrorDeg: plan.maxHeadingErrorDeg,
        turnDeg: plan.turnDeg,
      } : null,
      recessionOffsets: JSON.parse(JSON.stringify(this.recessionState.offsets)) as Record<string, { x: number; y: number; z: number }>,
      pattern: this.getG13Info(),
    };
  }

  /** 把当前显现状态写进场景（调试视图开启时全显，开发者不剧透限制）。 */
  private applyRevealToScene(): void {
    if (!this.isEntryCandidate) {
      const all = new Map(this.basePlan.anchors.map((anchor) => [anchor.id, 1]));
      this.scene.setNodeReveal(all);
      this.scene.setSpineReveal(1);
      return;
    }
    if (this.debugViewEnabled) {
      const all = new Map(this.basePlan.anchors.map((anchor) => [anchor.id, 1]));
      this.scene.setNodeReveal(all);
      this.scene.setSpineReveal(1);
      return;
    }
    this.scene.setNodeReveal(new Map(this.g19NodeReveal));
    this.scene.setSpineReveal(this.g19LineReveal);
  }

  /**
   * G19 显现推进（每帧）：entering 按入场编排直接给值；
   * journey 按已访问/目标星算目标显现并阻尼逼近（星逐颗
   * 渐亮、主线逐段生长，终局/回程全显）；empty 保持隐藏。
   */
  private updateG19Reveal(delta: number): void {
    if (!this.isEntryCandidate || !this.g13Pattern) return;
    const order = this.basePlan.anchors.map((anchor) => anchor.id);
    if (this.g19Phase === 'empty') {
      this.g19LineReveal = 0;
      for (const id of order) this.g19NodeReveal.set(id, 0);
      this.applyRevealToScene();
      return;
    }
    const network = createFigureEightNetwork(this.plan, { terminalDock: true });
    if (this.g19Phase === 'entering') {
      const reveal = entryRevealAt(this.core.getProgress(), this.isG20Family ? 'g20' : 'g19');
      const firstSegment = order.length > 1
        ? network.starSpineS(order[1]!) / Math.max(1e-9, network.spineLength)
        : 1;
      for (const id of order) this.g19NodeReveal.set(id, 0);
      this.g19NodeReveal.set(order[0]!, reveal.firstStar);
      this.g19LineReveal = reveal.line * 6 * firstSegment;
      this.applyRevealToScene();
      return;
    }
    // journey：显现到已访问/当前目标为止，下一颗极淡提示。
    let revealIndex = 0;
    for (const id of this.visitedIds) {
      revealIndex = Math.max(revealIndex, order.indexOf(id));
    }
    const targetId = this.pendingArrival ?? this.arrivedNode ?? this.lastTravel?.toId;
    if (targetId) revealIndex = Math.max(revealIndex, order.indexOf(targetId));
    const finale = this.finaleState !== 'none' || this.visitedIds.length >= 7;
    if (finale) revealIndex = order.length - 1;
    const blend = delta > 0 ? 1 - Math.exp(-delta * 1.5) : 0;
    order.forEach((id, index) => {
      const target = index <= revealIndex ? 1 : index === revealIndex + 1 ? 0.16 : 0;
      const current = this.g19NodeReveal.get(id) ?? 0;
      this.g19NodeReveal.set(id, current + (target - current) * blend);
    });
    const spineS = (index: number) => network.starSpineS(order[Math.min(index, order.length - 1)]!)
      / Math.max(1e-9, network.spineLength);
    // 主线生长到下一颗星再探出一段：入场结束时已长满首段，
    // 抵达后只继续生长、绝不回缩。
    const lineTarget = finale
      ? 1
      : Math.min(1, spineS(Math.min(revealIndex + 1, order.length - 1))
        + (revealIndex < order.length - 2
          ? (spineS(revealIndex + 2) - spineS(revealIndex + 1)) * 0.3
          : 0));
    this.g19LineReveal += (lineTarget - this.g19LineReveal)
      * (delta > 0 ? 1 - Math.exp(-delta * 1.1) : 0);
    this.applyRevealToScene();
  }

  private overviewPose(): Vector3 {
    return this.g18EntryPose()?.position ?? this.plan.overview.position.clone();
  }

  private overviewQuaternion(): Quaternion {
    const entry = this.g18EntryPose();
    if (entry) return entry.quaternion;
    const overview = this.plan.overview;
    const direction = new Vector3().subVectors(this.lookAtFor(overview.lookAt), overview.position).normalize();
    return lookRotation(overview.position, direction);
  }

  /**
   * 前往一颗星。
   *
   * 起点永远是「镜头此刻的位置」：
   * - 已经在主轨道上（`railU` 有值）→ 从当前 u 取到目标的 u；
   * - 不在主轨道上（全景机位 / 入场途中）→ 从当前位姿起一条新的入场引导线。
   *
   * 两种情况都不会回起点、不会瞬移，也不需要为「任意两颗星」再造一条曲线。
   */
  travelTo(nodeId: string, intent?: 'direct' | 'line'): void {
    const stance = this.plan.stances.get(nodeId);

    if (!stance) {
      return;
    }

    // G21 简化流程（用户 2027-01-01）：只能一直向前走——
    // 只允许飞向「下一颗未访问星」（入场飞第一颗同理），
    // 回上一个、跳星、完成后点星自由探索/直飞一律不执行。
    // 引擎层守卫与 UI 层删入口双保险；想对照旧玩法切回
    // G20 等旧候选（Lab 调试保留）。
    if (this.isG21) {
      const order = this.basePlan.anchors.map((anchor) => anchor.id);
      const targetIndex = order.indexOf(nodeId);
      const maxVisitedIndex = this.visitedIds.reduce(
        (max, id) => Math.max(max, order.indexOf(id)), -1,
      );
      if (targetIndex !== maxVisitedIndex + 1) {
        return;
      }
    }

    const endLookAt = this.pathCandidate === 'G18' || this.isEntryCandidate
      ? (this.g13Pattern?.positions.get(nodeId)?.clone() ?? this.lookAtFor(stance.lookAt))
      : this.lookAtFor(stance.lookAt);
    const pose = {
      position: this.activePosition(),
      quaternion: this.activeQuaternion(),
    };

    // 重复选择同一颗已经揭晓的星：什么都不该发生。
    // 旧实现会 `arrivalWindow.reset()` 再 `arm()`，等于把祝福第二次弹出来。
    //
    // 判据要**两侧都试**：抵达后 `currentRailU` 恰好等于 `stance.u`，
    // 「目标在哪一侧」这个判断会翻回 false。若只比对正向抵达位，从反方向
    // 飞来的镜头会被判成「没到」，进而重放一次揭晓——这正是本次改动
    // 引入的新风险，所以交给 `isAtNodeArrival` 两侧都比。
    if (
      this.arrivedNode === nodeId &&
      this.arrivalWindow.phase === 'settled' &&
      !this.activeTraveling() &&
      this.isAtNodeArrival(nodeId, pose)
    ) {
      this.scene.nodeRenderer.setFocus(nodeId);
      return;
    }

    this.pendingArrival = nodeId;
    this.arrivedNode = null;
    this.arrivalWindow.reset();
    this.scene.nodeRenderer.setFocus(nodeId);
    this.applyTrailIntensity(0.3, 0.92);

    if (this.isCore) {
      // G12/G13 新核心接管：单主线常显、不点亮金轨/入场线；路线车道决定
      // 停靠位，改道继承核心当前线/角速度与加速度（不瞬移、不调头）。
      this.scene.clearActiveOrbit();
      this.scene.setEntryActive(false);
      const network = this.activeNetwork();
      // 终局拉远中用户点星 = 明确打断终局：取消拉远直接飞目标，
      // 不再像 G13 那样状态机悬空（finaleState 卡在 pulling）。
      if (this.isPattern && this.finaleState === 'pulling') {
        this.setFinaleState('none');
        this.freeFlightPurpose = null;
        this.scene.setFinaleBoost(false);
      }
      // G20 完成后直飞（用户 2026-12-31）：旅程完成后点击任意
      // 节点，直接转到对应方向角度飞过去停靠，不先拉回、不绕
      // 八字线。前一个/后一个按钮传 intent='line' 走普通沿线
      // 飞行（下方八字/贝塞尔），与直飞明确区分。第一遍
      // （未走满七星）点击仍沿线，保留八字旅程。
      if (
        this.isG20
        && intent !== 'line'
        && this.visitedIds.length >= 7
        && this.finaleState !== 'pulling'
      ) {
        const targetNode = network.nodeById(nodeId);
        const dockPosition = targetNode.outbound.position.clone();
        // 已停靠在该节点构图上：不重飞（重复点击无事发生）。
        if (this.core.getPosition().distanceTo(dockPosition) > 0.01) {
          this.setFinaleState('none');
          this.finaleReturnTarget = null;
          this.freeFlightPurpose = 'direct';
          this.lastTravelMode = 'direct';
          this.lastTravel = { fromId: this.arrivedNode ?? 'overview', toId: nodeId };
          this.scene.setFinaleBoost(false);
          this.clearPreplan();
          this.resetLabBaseline();
          const plan = planDirectFlight({
            startPosition: this.core.getPosition(),
            startQuaternion: this.core.getQuaternion(),
            targetStar: targetNode.star.clone(),
            dockPosition,
          });
          this.lastDirectPlan = plan;
          const directDuration = this.core.travelEntry(plan);
          if (directDuration === 0) {
            this.freeFlightPurpose = null;
            this.completeArrival(nodeId);
          }
          return;
        }
        this.pendingArrival = null;
        this.arrivedNode = nodeId;
        return;
      }
      // 终局全景后返回：先平滑拉回视角到停靠节点，再沿已有
      // 线路（回程车道）走回去，不直接冲着目标过去。
      // （G20 全景点击已在上方直飞分支处理；此处为旧候选行为，
      // 以及 G20 前/后一个 intent='line' 时的普通沿线返回。）
      if (this.isPattern && this.finaleState === 'overview' && this.finaleDockNodeId && this.visitedIds.length >= 7) {
        const dockNode = network.nodeById(this.finaleDockNodeId);
        const dockStance = this.plan.stances.get(this.finaleDockNodeId);
        const dockLookAt = dockStance
          ? this.lookAtFor(dockStance.lookAt)
          : dockNode.star.clone();
        const dockPosition = this.pathCandidate === 'G16' || this.pathCandidate === 'G17' || this.pathCandidate === 'G18' || this.isEntryCandidate
          ? dockNode.outbound.position.clone()
          : dockNode.mainPosition.clone();
        const dockDirection = dockLookAt.sub(dockPosition).normalize();
        this.setFinaleState('returning');
        this.finaleReturnTarget = nodeId;
        this.freeFlightPurpose = 'return-pullback';
        this.pendingArrival = null;
        this.scene.setFinaleBoost(false);
        this.resetLabBaseline();
        const pullDuration = this.core.travelFree({
          endPosition: dockPosition,
          endQuaternion: lookRotation(dockPosition, dockDirection),
          minDuration: 2.6,
          shapeWarp: this.isG14Plus ? 0.35 : undefined,
        });
        if (pullDuration === 0) {
          this.setFinaleState('none');
          this.freeFlightPurpose = null;
          this.finaleReturnTarget = null;
          this.travelTo(nodeId);
        }
        return;
      }
      // G18 入场飞行：入场构图（星旋外侧）→ 第一颗星停靠位
      // 用自由飞行平滑进入。沿八字环规划会先投影到最近环点，
      // 星旋臂间距离近、投影可能落到回程车道，路线绕环一周
      // （实测计划时长 45s）；入场本就是环外进入，自由飞行
      // minimum-jerk 位姿剖面端点静止、构图精确看第一颗星。
      if (
        (this.pathCandidate === 'G18' || this.isEntryCandidate)
        && this.visitedIds.length === 0
        && nodeId === this.basePlan.anchors[0]?.id
        && !this.core.isTraveling
        && this.finaleState === 'none'
        && (!this.isEntryCandidate || this.g19Phase === 'empty')
      ) {
        const firstNode = network.nodeById(nodeId);
        const dockPosition = firstNode.outbound.position.clone();
        const dockDirection = firstNode.star.clone().sub(dockPosition).normalize();
        this.lastTravel = { fromId: 'overview', toId: nodeId };
        this.resetLabBaseline();
        if (this.isEntryCandidate) {
          // G19 入场 dolly：空星空机位真实向前平移约 46u，
          // cubic-bezier 变速（默认 8.4s），首星渐入、主线
          // 逐段生长（updateG19Reveal 按进度编排）。
          this.g19Phase = 'entering';
          this.freeFlightPurpose = 'entry';
          this.lastTravelMode = 'entry';
          const plan = planEntrySequence({
            startPosition: this.core.getPosition(),
            startQuaternion: this.core.getQuaternion(),
            endPosition: dockPosition,
            endQuaternion: lookRotation(dockPosition, dockDirection),
            durationSeconds: this.entrySettings.durationSeconds,
            variant: this.isG20Family ? 'g20' : 'g19',
          });
          const entryDuration = this.core.travelEntry(plan);
          if (entryDuration === 0) {
            this.freeFlightPurpose = null;
            this.g19Phase = 'journey';
            this.completeArrival(nodeId);
          }
          return;
        }
        const entryDuration = this.core.travelFree({
          endPosition: dockPosition,
          endQuaternion: lookRotation(dockPosition, dockDirection),
          minDuration: 3.8,
          shapeWarp: 0.35,
        });
        if (entryDuration === 0) {
          this.completeArrival(nodeId);
        }
        return;
      }
      // G19 入场途中改道去别的星：结束入场编排，按旅程显现。
      if (this.isEntryCandidate && this.g19Phase !== 'journey') {
        this.g19Phase = 'journey';
        if (this.freeFlightPurpose === 'entry') this.freeFlightPurpose = null;
      }
      const targetNode = network.nodeById(nodeId);
      const fromId = this.arrivedNode ?? this.lastTravel?.toId ?? 'overview';
      this.lastCandidate = createPathCandidate(
        this.pathCandidate === 'G21' ? 'G21' : this.pathCandidate === 'G20' ? 'G20' : this.isEntryCandidate ? 'G19' : this.pathCandidate === 'G18' ? 'G18' : this.pathCandidate === 'G17' ? 'G17' : this.pathCandidate === 'G16' ? 'G16' : this.pathCandidate === 'G15' ? 'G15' : this.pathCandidate === 'G14' ? 'G14' : this.isG13 ? 'G13' : 'G12', {
        plan: this.plan,
        leg: {
          kind: 'rail',
          fromId,
          toId: nodeId,
          uFrom: 0,
          uTo: stance.u,
          backward: false,
          arcLength: 0,
          duration: 0,
        },
        tuning: this.tuning,
        startPosition: pose.position.clone(),
        startForward: forwardOf(pose.quaternion, new Vector3()),
        endLookAt: endLookAt.clone(),
        startVelocity: this.core.isTraveling && !this.core.isPaused
          ? this.core.getVelocity()
          : undefined,
      });
      this.lastTravel = { fromId, toId: nodeId };
      this.resetLabBaseline();
      // G14 预规划命中：起点位姿 key 一致才用，点击零规划延迟。
      const precomputedPlan = this.isG14Plus
        && !this.core.isTraveling
        && this.preplanKey === this.preplanPoseKey()
        ? this.preplanCache.get(nodeId)
        : undefined;
      this.clearPreplan();
      this.lastTravelMode = 'line';
      const duration = this.core.travelTo({
        network,
        targetStationId: nodeId,
        endLookAt,
        targetStar: targetNode.star.clone(),
        profile: this.isG20Family ? 'g20' : this.isEntryCandidate ? 'g19' : this.pathCandidate === 'G18' ? 'g18' : this.pathCandidate === 'G17' ? 'g17' : this.pathCandidate === 'G16' ? 'g16' : this.isG14Plus ? 'g14' : this.isG13 ? 'g13' : 'g12',
        bezierShape: this.bezierShape,
        precomputedPlan,
      });
      if (duration === 0) {
        this.completeArrival(nodeId);
      }
      return;
    }

    // 改道速度继承（G10/G11 用）：必须在 stop() 清速度之前捕获真实速度向量。
    const startVelocity =
      this.motion.isTraveling && !this.motion.isPaused
        ? this.motion.getVelocity()
        : undefined;

    // 改道 = 作废旧任务。`stop()` 只停时间轴（保留当前位姿与 railU），
    // 位置一点不动；但它让上一段飞行不再具备「抵达」的资格。
    // 少了这一句，暂停中改道会出现「UI 说已抵达、按继续镜头却继续飞旧目标」。
    this.motion.stop();

    const decision = resolveTravelDecision(
      this.plan,
      this.motion.currentRailU,
      nodeId,
      pose,
      endLookAt,
    );

    if (!decision) {
      return;
    }

    if (decision.kind === 'arrive') {
      // 只有位姿真的就在抵达位上（位置 ≤1e-3、朝向 ≤0.02rad）才走到这里，
      // 所以下面这次对齐的幅度是有界的、肉眼不可见的——不是「无条件 snapTo」。
      // 用 `frame` 而不是 `stance`：反向抵达时位置在星星的另一侧。
      this.applyArrivalFrame(decision.frame);
      this.completeArrival(nodeId);
      return;
    }

    const leg = decision.leg;
    this.lastTravel = { fromId: leg.fromId, toId: nodeId };

    if (this.pathCandidate === 'G10' || this.pathCandidate === 'G11') {
      // 轨道模式：轨道线已常显，不再点亮金轨段/入场线——点击瞬间无新线出现。
      this.scene.clearActiveOrbit();
      this.scene.setEntryActive(false);
    } else if (leg.kind === 'entry') {
      // 入场段不在主轨道的参数区间里，所以没有任何主轨段需要高亮；
      // 取而代之的是把引导线本身抬亮——观众看到的那条路就是镜头在走的路。
      // 改道时这条线也要跟着换终点，否则「画的线」与「飞的线」分家。
      // 短途收尾段同样是入场形状，因此也画出来，保持「线即路径」。
      this.scene.clearActiveOrbit();
      this.scene.setEntryLine(leg.from, leg.to);
      this.scene.setEntryActive(true);
    } else {
      this.scene.setEntryActive(false);
      const covered = segmentsCovering(this.plan, leg.uFrom, leg.uTo);
      if (covered.length > 0) {
        this.scene.setActiveOrbit(leg.uFrom, leg.uTo);
      } else {
        this.scene.clearActiveOrbit();
      }
    }

    // F23：计划版本必须**在起飞这一刻**注入。旧实现从未调用
    // `setPlannedRevision`，于是每一段的 `plan.revision` 恒为 0——
    // 「这一段是第几版配置」这个问题在证据里根本答不出来。
    this.motion.setPlannedRevision(this.tuningTracker.desiredRevision);
    // 交付量测每段归零：它回答的是「这一段真实跑到多少」。
    // 先记落位后的真实位姿，第一步就有可供差分的起点。
    this.resetLabBaseline();
    const override = this.candidatePathOverride(leg, pose.position, endLookAt, startVelocity);
    // 候选组装（正式默认 G7 与 Lab 共用同一口径）：时长按候选自身弧长、
    // 曲率降速随候选启用、绝对上限封住 steepest 虚高延长；
    // 无组装（G2/G4/G5 / 入场段）时恢复生产口径。
    const assembly = override
      ? candidateMotionAssembly(override, this.tuning.speedShaping)
      : undefined;
    if (assembly) {
      this.motion.setMotionExperiment({
        baseDuration: assembly.baseDuration,
        maxDurationSeconds: assembly.maxDurationSeconds,
        candidateTimeTable: assembly.timeTable,
        candidateWindows: assembly.fusionWindows,
      });
      this.motion.setSpeedShaping(assembly.speedShapingGain);
    } else {
      this.motion.setMotionExperiment(undefined);
      this.motion.setSpeedShaping(this.tuning.speedShaping);
    }
    const duration = this.motion.travelOrbit(leg, endLookAt, {
      pathSource: override?.pathSource,
      lookField: override?.lookField,
      arrivalOverride: override?.arrivalOverride,
    });

    if (duration === 0) {
      this.completeArrival(nodeId);
    }
  }

  /**
   * 暂停穿梭。
   *
   * 三件事分开做，而不是一律 `motion.pause()`：
   * - 位移中：冻结 `elapsed`（位姿、轨段、目标、剩余时间全部保留）；
   * - 点亮中：冻结舞台时钟 —— 点亮动画停在当前亮度、揭晓倒计时停住、
   *   尚未触发的 `onArrive` 留在队列里；
   * - 已揭晓：没有可暂停的东西，什么也不做（HUD 也不会给出这个按钮）。
   */
  pauseTravel(): void {
    if (this.isCore && this.core.isTraveling) {
      this.core.pause();
      return;
    }
    if (this.motion.isTraveling) {
      this.motion.pause();
      return;
    }

    this.arrivalWindow.pause();
  }

  /** 恢复：从冻结的那一帧继续，不重建曲线、不回起点、不重放点亮。 */
  resumeTravel(): void {
    if (this.isCore && this.core.isPaused) {
      this.core.resume();
      return;
    }
    if (this.motion.isPaused) {
      this.motion.resume();
      return;
    }

    this.arrivalWindow.resume();
  }

  /** 是否处于暂停态（位移中或点亮中都算）。 */
  isPaused(): boolean {
    return this.arrivalWindow.isPaused
      || (this.isCore ? this.core.isPaused : this.motion.isPaused);
  }

  /** 当前阶段：flying / igniting / settled / idle。 */
  getStagePhase(): StagePhase {
    const arrival = this.arrivalWindow.phase;
    if (arrival !== 'idle') {
      return arrival;
    }
    return this.activeTraveling() ? 'flying' : 'idle';
  }

  /**
   * 剩余时间（秒）。
   * 位移中 = 剩余飞行时间；点亮中 = 剩余揭晓倒计时；其余为 0。
   * 暂停时两者都不减少。
   */
  getRemainingSeconds(): number {
    if (this.isCore && this.core.isTraveling) {
      return this.core.remainingSeconds;
    }
    if (this.motion.isTraveling) {
      return this.motion.remainingSeconds;
    }
    return this.arrivalWindow.remainingSeconds();
  }

  setVisited(ids: readonly string[]): void {
    this.visitedIds = [...ids];
    if (this.isEntryCandidate && ids.length > 0 && this.g19Phase === 'empty') {
      this.g19Phase = 'journey';
    }
    if (ids.length < 7) {
      // 访问进度被重置（重开）时终局状态一并复位，不依赖
      // showOverview 是否被调用到（双保险，见 showOverview）。
      this.finaleDone = false;
      if (this.finaleState !== 'returning') {
        this.setFinaleState('none');
        this.freeFlightPurpose = null;
        this.scene.setFinaleBoost(false);
      }
    }
    this.scene.nodeRenderer.setVisited(ids);
  }

  /**
   * 直接落位到某颗星（刷新恢复 / 深链进入）。
   * 这是唯一允许「瞬移」的入口，且只用于初始化，不参与任何交互过程。
   */
  snapTo(nodeId: string): void {
    const stance = this.plan.stances.get(nodeId);

    if (!stance) {
      return;
    }

    // 刷新恢复没有「从哪边来」的信息，沿用正向抵达位（与 `plan.stances` 同一个点，
    // 也与首次入场走同一条路径），保证深链进入的构图与飞过去时一致。
    const frame = resolveArrivalFrame(this.plan, nodeId, false);

    if (!frame) {
      return;
    }

    const beforeLanding = this.activePosition().clone();
    if (this.isCore) {
      // G12 落位到主线停靠点（出发时横向平滑过渡到车道）。
      const network = this.activeNetwork();
      const node = network.nodeById(nodeId);
      const dockPosition = this.pathCandidate === 'G16' || this.pathCandidate === 'G17' || this.pathCandidate === 'G18' || this.isEntryCandidate
        ? node.outbound.position.clone()
        : node.mainPosition.clone();
      const direction = this.lookAtFor(stance.lookAt).sub(dockPosition).normalize();
      const quaternion = lookRotation(dockPosition, direction);
      this.core.setPose(dockPosition.clone(), quaternion);
      this.motion.setPose(dockPosition.clone(), quaternion, stance.u);
    } else {
      this.applyArrivalFrame(frame);
    }
    // 落位与飞行分开记：距离单独一条，飞行基线作废（首帧不会把传送算成速度）。
    this.markLanding(beforeLanding);
    this.scene.nodeRenderer.setFocus(nodeId);
    this.scene.nodeRenderer.ignite(nodeId, this.arrivalWindow.now);
    this.applyTrailIntensity(0.24, 0.86);
    this.scene.clearActiveOrbit();
    this.scene.setEntryActive(false);
    // 刷新恢复没有「刚走过的那条入场线」，引导线回到默认形状。
    this.scene.resetEntryLine();
    this.pendingArrival = null;
    // 刷新恢复后同样视为「已抵达」：再次点击同一颗星不该重放揭晓。
    this.arrivedNode = nodeId;
    if (this.isEntryCandidate) {
      // 深链/刷新恢复直接落位：显现到该星为止，不回空星空。
      this.g19Phase = 'journey';
      const order = this.basePlan.anchors.map((anchor) => anchor.id);
      const index = order.indexOf(nodeId);
      order.forEach((id, i) => this.g19NodeReveal.set(id, i <= index ? 1 : i === index + 1 ? 0.16 : 0));
      this.applyRevealToScene();
    }
    // 直接落位 + 直接点亮：没有点亮动画、没有倒计时，但阶段要如实报「已抵达」，
    // 否则刷新恢复后 `getStagePhase()` 会说 idle，而镜头明明停在一颗亮星旁。
    this.arrivalWindow.markSettled(nodeId);
  }

  setHovered(nodeId: string | null): void {
    this.scene.nodeRenderer.setHovered(nodeId);
  }

  setPointer(normalizedX: number, normalizedY: number): void {
    this.pointerX = Math.max(-1, Math.min(1, normalizedX));
    this.pointerY = Math.max(-1, Math.min(1, normalizedY));
  }

  getScreenNodes(): ProjectedNode[] {
    return projectNodes(this.camera, this.scene.nodeRenderer.getAnchors(), this.width, this.height);
  }

  /**
   * 实际写进 PerspectiveCamera 的位姿快照。
   * 注意读的是 `camera` 而不是 `motion`：验收要的是「屏幕上真正渲染的位姿」，
   * 包含 CameraRig 的呼吸与指针偏移。`railOffset` 因此也用 `camera.position`
   * 去量，而 `railOffsetMotion` 保留控制器视角，两者之差就是 Rig 的位移。
   */
  getPoseSnapshot(): StagePoseSnapshot {
    const railPoint = this.motion.railPoint(this.railProbe);
    const entry = this.scene.getEntryLineEndpoints();

    return {
      position: [this.camera.position.x, this.camera.position.y, this.camera.position.z],
      quaternion: [
        this.camera.quaternion.x,
        this.camera.quaternion.y,
        this.camera.quaternion.z,
        this.camera.quaternion.w,
      ],
      railU: this.motion.currentRailU,
      railOffset: railPoint ? this.camera.position.distanceTo(railPoint) : null,
      railOffsetMotion: this.motion.getRailOffset(),
      railPoint: railPoint ? [railPoint.x, railPoint.y, railPoint.z] : null,
      progress: this.isCore ? this.core.getProgress() : this.motion.getProgress(),
      remaining: this.getRemainingSeconds(),
      traveling: this.activeTraveling(),
      paused: this.isPaused(),
      phase: this.getStagePhase(),
      activeOrbit: this.scene.getActiveOrbit(),
      entryActive: this.scene.isEntryOrbitActive(),
      entryFrom: entry.from,
      entryTo: entry.to,
    };
  }

  /**
   * 摄像机朝向的**可测量快照**：Camera Lab 面板与验收采样共用同一套数。
   *
   * 与 `getPoseSnapshot()` 分开的原因很简单——那个快照是「镜头在哪」，
   * 这个是「镜头朝哪、偏了多少」；把两者塞进一个对象会让每条断言都得
   * 先排除一半字段。数值口径全部来自 `CameraTelemetry`，不在舞台里另算一套。
   */
  getCameraSnapshot(): CameraSnapshot {
    const position = this.camera.position;
    const quaternion = this.camera.quaternion;
    const reading = readOrientation(position, quaternion);
    const coreVelocity = this.isCore ? this.core.getVelocity() : null;
    const travel = this.isCore
      ? (coreVelocity && coreVelocity.lengthSq() > 1e-9
        ? this.travelProbe.copy(coreVelocity).normalize()
        : null)
      : this.motion.travelDirection(this.travelProbe);
    const lookTarget = this.isCore
      ? position.clone().addScaledVector(reading.forward, 10)
      : this.motion.lookAheadTarget;
    const lookError = angleToTarget(reading.forward, position, lookTarget);
    // 只读渲染循环算好的值（见 `frameAngularSpeed`）：这个方法是幂等的，
    // 面板调多少次都不会把「多久转了多少」摊错。
    const angular = this.frameAngularSpeed;

    return {
      phase: this.getStagePhase(),
      traveling: this.activeTraveling(),
      paused: this.isPaused(),
      position: [position.x, position.y, position.z],
      quaternion: [quaternion.x, quaternion.y, quaternion.z, quaternion.w],
      forward: [reading.forward.x, reading.forward.y, reading.forward.z],
      up: [reading.up.x, reading.up.y, reading.up.z],
      lookTarget: [lookTarget.x, lookTarget.y, lookTarget.z],
      pathForward: this.isCore
        ? [reading.forward.x, reading.forward.y, reading.forward.z]
        : [
          this.motion.pathForward.x,
          this.motion.pathForward.y,
          this.motion.pathForward.z,
        ],
      travelDirection: travel ? [travel.x, travel.y, travel.z] : null,
      lookErrorDeg: (lookError * 180) / Math.PI,
      velocityErrorDeg: this.velocityErrorDeg,
      headingErrorDeg:
        travel === null ? null : (headingError(reading.forward, travel) * 180) / Math.PI,
      angularSpeedDeg: angular === null ? null : (angular * 180) / Math.PI,
      speed: this.isCore ? this.core.currentSpeed : this.motion.currentSpeed,
      progress: this.isCore ? this.core.getProgress() : this.motion.getProgress(),
      railU: this.motion.currentRailU,
      frameDelta: this.frameStep,
      motionDelta: this.isCore ? this.core.lastDelta : this.motion.lastDelta,
      frameIndex: this.frameIndex,
      leg: this.isCore
        ? (this.lastTravel
          ? { fromId: this.lastTravel.fromId, toId: this.lastTravel.toId, kind: 'rail' }
          : null)
        : this.motion.currentLeg,
      solverFlags: this.isCore
        ? {
          degenerateLookTarget: false,
          limiterExecuted: false,
          solverSnapExecuted: false,
          motionSnapExecuted: false,
        }
        : this.motion.solverFlags,
      tuningRevision: this.tuningTracker.desiredRevision,
      planRevision: this.isCore
        ? null
        : this.motion.pathPlan ? this.motion.pathPlan.revision : null,
      geometryRevision: this.isCore
        ? null
        : this.motion.pathPlan ? this.motion.pathPlan.revision : null,
      durationAdjustment: this.isCore
        ? {
          base: this.core.durationSeconds,
          actual: this.core.durationSeconds,
          introTurnDeg: 0,
          outroTurnDeg: 0,
          cruiseTurnDeg: 0,
          capped: false,
          reason: 'none' as const,
        }
        : this.motion.durationAdjustment,
      arrivalSnapDeg: this.isCore ? 0 : (this.motion.arrivalSnapAngle * 180) / Math.PI,
      blendWindows: this.isCore
        ? { introEnd: 0, outroStart: 1 }
        : this.motion.blendWindows,
    };
  }

  /**
   * 入场引导线的完整几何（顶点 + 端点 + 长度）。
   *
   * 与 `getPoseSnapshot()` 分开：这条折线有 65 个顶点，逐帧采样时不该复制它；
   * 只有证据采集与单点验收才需要整条线。
   */
  getEntrySnapshot(): {
    active: boolean;
    from: [number, number, number];
    to: [number, number, number];
    length: number;
    points: [number, number, number][];
  } {
    const { from, to } = this.scene.getEntryLineEndpoints();
    const dx = to[0] - from[0];
    const dy = to[1] - from[1];
    const dz = to[2] - from[2];

    return {
      active: this.scene.isEntryOrbitActive(),
      from,
      to,
      length: Math.hypot(dx, dy, dz),
      points: this.scene.getEntryLinePoints(),
    };
  }

  /** 轨道参数（供证据采集：可见轨段、入场引导线端点、速度语义参数）。 */
  getOrbitSnapshot(): {
    totalLength: number;
    segments: { id: string; uStart: number; uEnd: number; length: number }[];
    maxOffset: number;
    /** 当前**画在屏幕上**的入场引导线（改道后会变）。 */
    entry: { from: [number, number, number]; to: [number, number, number]; length: number };
    /** 计划里的默认引导线（全景机位 → 第一颗星），用于对照。 */
    entryDefault: {
      from: [number, number, number];
      to: [number, number, number];
      length: number;
    };
    tuning: {
      cruiseSpeed: number;
      maxMeanSpeed: number;
      minDuration: number;
      maxDuration: number;
      arrivalDistance: number;
      arrivalRise: number;
    };
  } {
    const liveEntry = this.scene.getEntryLineEndpoints();
    const dx = liveEntry.to[0] - liveEntry.from[0];
    const dy = liveEntry.to[1] - liveEntry.from[1];
    const dz = liveEntry.to[2] - liveEntry.from[2];

    return {
      totalLength: this.plan.totalLength,
      segments: this.plan.segments.map((segment) => ({
        id: segment.id,
        uStart: segment.uStart,
        uEnd: segment.uEnd,
        length: segment.length,
      })),
      maxOffset: this.motion.getMaxCompanionOffset(),
      entry: {
        from: liveEntry.from,
        to: liveEntry.to,
        length: Math.hypot(dx, dy, dz),
      },
      entryDefault: {
        from: [this.plan.entry.from.x, this.plan.entry.from.y, this.plan.entry.from.z],
        to: [this.plan.entry.to.x, this.plan.entry.to.y, this.plan.entry.to.z],
        length: this.plan.entry.length,
      },
      // A09：报**用户请求的**那份（V-03：早期这里写死 `CAMERA_TUNING` 常量，
      // 于是 Camera Lab 改过参数之后面板仍显示默认值）。只读，不改任何行为；
      // 「本段生效值」请看 `getTuningState().effective`。
      tuning: {
        cruiseSpeed: this.tuning.cruiseSpeed,
        maxMeanSpeed: this.tuning.maxMeanSpeed,
        minDuration: this.tuning.minDuration,
        maxDuration: this.tuning.maxDuration,
        arrivalDistance: this.tuning.arrivalDistance,
        arrivalRise: this.tuning.arrivalRise,
      },
    };
  }

  /** 视口变化：重算投影、像素比与点云尺寸补偿。 */
  resize(): void {
    if (this.disposed) {
      return;
    }

    const { width, height } = this.measure();
    this.width = width;
    this.height = height;

    const budget = QUALITY_BUDGETS[this.quality];
    const pixelRatio = resolvePixelRatio(window.devicePixelRatio || 1, this.quality, budget);

    this.rig.resize(width, height);
    this.renderer.setSize(width, height, pixelRatio);
    this.scene.setViewport(pixelRatio, height, width);
  }

  dispose(): void {
    if (this.disposed) {
      return;
    }
    this.disposed = true;
    this.clearPreplan();

    this.canvas.removeEventListener('webglcontextlost', this.handleContextLost, false);
    this.lifecycle.dispose();
    this.scene.dispose();
    this.renderer.dispose();
    this.canvas.remove();
  }

  /**
   * 构图偏移：竖屏 / 桌面的视线落点不同。
   *
   * 参数是**轨道落点**而不是停靠位——因为抵达位会随方向换到星星两侧，
   * 视线落点却始终是那颗星本身。两者分开之后，反向抵达不需要另算一套构图。
   */
  private lookAtFor(railPoint: Vector3): Vector3 {
    const portrait = this.camera.aspect < 1;
    const offset = portrait ? CAMERA_TUNING.portraitLookOffset : CAMERA_TUNING.desktopLookOffset;

    return railPoint.clone().add(new Vector3(offset[0], offset[1], offset[2]));
  }

  /** 把镜头直接放到某个抵达位（位置 + 朝向 + 轨道参数三者同源）。 */
  private applyArrivalFrame(frame: ArrivalFrame): void {
    const direction = new Vector3().subVectors(this.lookAtFor(frame.railPoint), frame.position).normalize();
    const quaternion = lookRotation(frame.position, direction);
    this.motion.setPose(frame.position, quaternion, frame.u);
  }

  /**
   * 位姿是否停在这颗星的抵达位上——**两个方向都试**。
   *
   * 实现在 `leg-resolution.isAtNodeArrival`（纯提取，逻辑不变）：舞台要 WebGL
   * 才能构造，守卫留在私有方法里就测不到，而「只试正向」正是一个真实退化。
   */
  private isAtNodeArrival(
    nodeId: string,
    pose: { position: Vector3; quaternion: Quaternion },
  ): boolean {
    const stance = this.plan.stances.get(nodeId);

    if (!stance) {
      return false;
    }

    if (isAtNodeArrival(this.plan, nodeId, this.lookAtFor(stance.lookAt), pose)) {
      return true;
    }
    // G12 主线停靠点与去/回车道停靠位都是抵达位：重复点击不重飞。
    if (this.isCore) {
      const node = this.activeNetwork().nodeById(nodeId);
      for (const dock of [node.mainPosition, node.outbound.position, node.return.position]) {
        if (pose.position.distanceTo(dock) <= 1e-3) {
          const direction = this.lookAtFor(stance.lookAt).sub(dock).normalize();
          const expected = lookRotation(dock, direction);
          if (expected.angleTo(pose.quaternion) <= 0.02) return true;
        }
      }
      return false;
    }
    // G11 停靠点也是抵达位（双向同一停靠点）：重复点击同一颗星不重飞。
    if (this.pathCandidate === 'G11') {
      const station = createG11Track(this.plan, this.tuning).stations.find(
        (item) => item.id === nodeId,
      );
      if (station && pose.position.distanceTo(station.position) <= 1e-3) {
        const direction = this.lookAtFor(stance.lookAt)
          .sub(station.position)
          .normalize();
        const expected = lookRotation(station.position, direction);
        return expected.angleTo(pose.quaternion) <= 0.02;
      }
    }
    return false;
  }

  private completeArrival(nodeId: string): void {
    if (this.isEntryCandidate) this.g19Phase = 'journey';
    this.pendingArrival = null;
    this.arrivedNode = nodeId;
    this.scene.nodeRenderer.ignite(nodeId, this.arrivalWindow.now);
    this.applyTrailIntensity(0.24, 0.86);
    this.scene.nodeRenderer.setFocus(nodeId);
    this.scene.clearActiveOrbit();
    this.scene.setEntryActive(false);

    // 文字不早于「星体最亮」出现：等点亮动画走完一半再通知上层。
    // 时刻按**可冻结的舞台时钟**记账，所以暂停时它走不完——
    // 「点亮期间暂停不会提前揭晓」是这条时钟的机制，不是靠 HUD 藏按钮。
    this.arrivalWindow.arm(nodeId, IGNITION_SECONDS * 0.55);
    // G14：抵达即开始预规划下一段（读祝福期间算完，点击零等待）。
    this.schedulePreplan();

    // 测试台循环：这一圈飞完立刻重飞。放在这里而不是 `handleFrame` 里轮询，
    // 是为了让「抵达」只有一个入口——轮询会多出一条只在循环时存在的路径。
    const loop = this.labLoop;
    if (loop && loop.toId === nodeId && !this.labLoopGuard) {
      this.labLoopGuard = true;
      this.replayTravel(loop.fromId, loop.toId);
      this.labLoopGuard = false;
    }
  }

  private handleFrame = (delta: number): void => {
    if (this.disposed) {
      return;
    }

    // 冻结判定发生在推进任何时钟之前：暂停期间舞台时间、点亮动画、
    // 揭晓倒计时、呼吸 / 缓动一律不动，画面就是同一帧。
    const frozen = this.isPaused();
    const step = frozen ? 0 : delta;
    this.frameStep = step;
    this.frameIndex += 1;
    const announce = this.arrivalWindow.advance(delta, frozen);

    const frame = this.isCore ? this.core.update(delta) : this.motion.update(delta);
    if (this.debugViewEnabled && this.isCore) {
      this.scene.updateDebug(
        this.core.getPosition(),
        forwardOf(this.core.getQuaternion(), new Vector3()),
        this.core.getVelocity(),
      );
    }


    this.rig.apply(frame, {
      delta: step,
      elapsed: this.arrivalWindow.now,
      pointerX: this.pointerX,
      pointerY: this.pointerY,
      reducedMotion: this.options.reducedMotion,
    });

    // G17 速度感：FOV 呼吸 + banking 压弯 + 星尘流速，全部由
    // 真实交付速度/侧向加速度驱动、阻尼+变化率封顶（见
    // speedFeel.ts 量化上限）。只在 G17 飞行中生效；停靠/终局/
    // 切走候选时平滑回落到基础 FOV 与水平滚转，不跳变。
    // banking 只滚转不改视线：绕相机本地 Z 轴（视线轴）旋转，
    // 向右转（侧向加速度为正）时上方向向右倾（本地 Z 负角）。
    {
      const flight = this.isCore ? this.core.getFlightState() : null;
      const active = (this.pathCandidate === 'G17'
        || this.pathCandidate === 'G18'
        || this.isEntryCandidate)
        && !this.options.reducedMotion
        && !!flight?.traveling;
      this.speedFeel.update({
        delta: step,
        speed: flight?.speed ?? 0,
        peakSpeed: flight?.peakSpeed ?? 0,
        signedLateralAccel: flight?.signedLateralAccel ?? 0,
        settings: this.speedFeelSettings,
        active,
      });
      // G19 入场 FOV 呼吸叠加（中段最宽），总增宽封顶 7°。
      const entryFov = this.isEntryCandidate && this.g19Phase === 'entering'
        && !this.options.reducedMotion
        ? entryRevealAt(this.core.getProgress(), this.isG20Family ? 'g20' : 'g19').fovDeltaDeg
        : 0;
      const targetFov = this.baseFov
        + Math.min(7, this.speedFeel.fovDeltaDeg + entryFov);
      if (Math.abs(this.camera.fov - targetFov) > 0.005) {
        this.camera.fov = targetFov;
        this.camera.updateProjectionMatrix();
      }
      if (Math.abs(this.speedFeel.bankDeg) > 0.01) {
        const bank = new Quaternion().setFromAxisAngle(
          new Vector3(0, 0, 1),
          (-this.speedFeel.bankDeg * Math.PI) / 180,
        );
        this.camera.quaternion.multiply(bank);
      }
      this.scene.setDustFlow(this.speedFeel.dustFlow);
      // G19/G20 星空后退：真实速度驱动四层视差+拖尾；非入场候选关闭。
      // G20 改积分偏移（∫相机位移×增益）：星尘严格向后退，
      // 不再有 −camPos×Δgain 伪平移（入场向后跑的机制之一）。
      this.recessionState.update(
        step,
        flight?.speed ?? 0,
        this.isEntryCandidate && !this.options.reducedMotion,
      );
      if (this.isG20Family && !this.options.reducedMotion) {
        if (this.recessionPrevCamera) {
          const delta = this.camera.position.clone().sub(this.recessionPrevCamera);
          if (delta.length() > 5) {
            // 传送（snap/重开/切候选）：偏移清零不继承跳变。
            this.recessionState.reset();
          } else if (step > 0) {
            this.recessionState.advance(delta, this.recessionSettings);
          }
        }
        this.recessionPrevCamera = this.camera.position.clone();
      }
      this.scene.setStarRecession({
        cameraPosition: this.camera.position,
        settings: this.isEntryCandidate
          ? this.recessionSettings
          : { ...this.recessionSettings, enabled: false },
        speedNorm: this.recessionState.speedNorm,
        offsets: this.isG20Family ? this.recessionState.offsets : undefined,
      });
      // G20 入场首星迎面变大（sqrt 距离补偿）；其余关闭。
      this.scene.setApproachGrow(
        this.isG20Family && this.g19Phase === 'entering'
          ? (this.basePlan.anchors[0]?.id ?? null)
          : null,
      );
      this.updateG19Reveal(step);
    }

    this.scene.update(this.arrivalWindow.now, step, this.camera.position);

    // 角速度在这里算，因为它需要「这一帧推进了多少时间」——那个量只有渲染
    // 循环知道。暂停时 step 为 0，读数是 null 而不是 0°/s：没走时间就没有速度。
    this.frameAngularSpeed = angularSpeed(
      this.previousQuaternion,
      this.camera.quaternion,
      step,
    );
    this.previousQuaternion.copy(this.camera.quaternion);

    // 完成位姿求解后立即量测。循环重播会同步重置基线，必须在此之后触发。
    const advanced = this.isCore ? this.core.lastDelta : this.motion.lastDelta;
    this.recordDelivery(advanced);
    if (advanced > 0) {
      const angle = velocityFollowError(
        forwardOf(this.camera.quaternion, this.travelProbe), this.renderedPrevious, this.camera.position,
      );
      this.velocityErrorDeg = angle === null ? null : angle * 180 / Math.PI;
      this.renderedPrevious.copy(this.camera.position);
    } else if (!frozen) {
      this.velocityErrorDeg = null;
    }
    if (frame.arrived && this.freeFlightPurpose === 'entry') {
      this.freeFlightPurpose = null;
      if (this.isEntryCandidate) this.g19Phase = 'journey';
      if (this.pendingArrival) this.completeArrival(this.pendingArrival);
    } else if (frame.arrived && this.freeFlightPurpose === 'direct') {
      this.freeFlightPurpose = null;
      if (this.pendingArrival) this.completeArrival(this.pendingArrival);
    } else if (frame.arrived && this.freeFlightPurpose === 'finale') {
      this.setFinaleState('overview');
      this.freeFlightPurpose = null;
    } else if (frame.arrived && this.freeFlightPurpose === 'return-pullback') {
      const target = this.finaleReturnTarget;
      this.setFinaleState('none');
      this.freeFlightPurpose = null;
      this.finaleReturnTarget = null;
      if (target) {
        this.arrivedNode = this.finaleDockNodeId;
        this.travelTo(target);
      }
    } else if (frame.arrived && this.pendingArrival) {
      this.completeArrival(this.pendingArrival);
    }
    // 终局自动拉远：七星访问满、揭晓完成且停靠静止时触发。
    // finaleDone 只在 playFinale 成功后置位；失败（正飞行等）
    // 下一帧自动重试，不再一次失败永不拉起。
    if (
      this.isPattern
      && !this.finaleDone
      && this.finaleState === 'none'
      && this.visitedIds.length >= 7
      && this.arrivedNode
      && !this.core.isTraveling
      && this.arrivalWindow.phase === 'settled'
    ) {
      // G18 终局停留：先在最后一颗星停靠位停留
      // G18_FINALE_HOLD_SECONDS 让抵达成立，再拉起全景；
      // 停留期间点星/改道会清掉 arrivedNode/visited 条件，
      // 不会误拉。其它候选立即拉起，行为不变。
      if (this.pathCandidate === 'G18' || this.isEntryCandidate) {
        if (this.finaleSettledAt === null) {
          this.finaleSettledAt = this.arrivalWindow.now;
        } else if (this.arrivalWindow.now - this.finaleSettledAt >= G18_FINALE_HOLD_SECONDS) {
          this.finaleSettledAt = null;
          this.playFinale();
        }
      } else {
        this.playFinale();
      }
    } else if (this.finaleSettledAt !== null && this.finaleState === 'none'
      && (this.visitedIds.length < 7 || !this.arrivedNode)) {
      this.finaleSettledAt = null;
    }

    if (announce !== null) {
      this.options.onArrive?.(announce);
    }

    this.renderer.renderer.render(this.scene.root, this.camera);

    const now = this.arrivalWindow.now;
    if (now - this.lastMetricsAt > 1) {
      this.lastMetricsAt = now;
      this.options.onMetrics?.({
        fps: this.lifecycle.fps,
        pixelRatio: this.renderer.renderer.getPixelRatio(),
        quality: this.quality,
      });
    }
  };

  private handleQualityChange = (level: QualityLevel): void => {
    this.quality = level;
    this.scene.setQuality(level);

    const budget = QUALITY_BUDGETS[level];
    const pixelRatio = resolvePixelRatio(window.devicePixelRatio || 1, level, budget);
    this.renderer.setPixelRatio(pixelRatio);
    this.scene.setViewport(pixelRatio, this.height, this.width);
  };

  private handleContextLost = (event: Event): void => {
    // 阻止默认行为，浏览器才会在之后触发 restored；这里不自动恢复，
    // 交由装配层卸载并重建（重新走一次能力探测与预算评估更稳）。
    event.preventDefault();
    this.lifecycle.stop();
    this.options.onStatusChange?.('context-lost');
  };
}
