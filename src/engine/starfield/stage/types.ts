import type { PathCandidateId } from '../../camera/CameraPathCandidates';
import type { SolverFlags } from '../../camera/CameraMotion';
import type { StarNodeSpec } from '../../nodes/StarNodeConfig';
import type { QualityLevel } from '../StarfieldConfig';
import type { G22RouteInfo } from './g22Session';

/**
 * 舞台类型层（G22 模块化拆分自 StarfieldStage.ts）：
 * 状态/快照/指标/构造选项，舞台实现与装配层共用。
 */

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
  /** G22 每次抽到新线路+行星组合时通知装配层（介绍文案同步）。 */
  onG22RouteChange?: (info: G22RouteInfo) => void;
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
