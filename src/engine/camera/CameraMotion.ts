import { Quaternion, Vector3 } from 'three';

import { clamp } from '../math/easing';
import { EASE_IN_OUT_CUBIC_PEAK_RATE } from '../math/easing';
import { forwardOf, lookRotation, sameHemisphere } from '../math/vector';
import type { OrbitLeg } from '../orbit/OrbitPlan';
import type { OrbitSampler } from '../orbit/OrbitSampler';
import { CAMERA_TUNING, type CameraTuning } from './CameraConfig';
import { resolveLookAhead, type LookAheadResult, type LookAheadSettle } from './CameraLookAhead';
import {
  buildCappedProfile,
  buildSpeedProfile,
  peakSpeedOf,
  positionProgress,
  type SpeedProfile,
} from './CameraSpeedProfile';
import { CameraOrientationSolver, type OrientationProbe } from './CameraOrientation';
import {
  createPathState,
  evaluatePathInto,
  type PathState,
} from './CameraPathEvaluation';
import { CURRENT_POLICY, createPathPlan, type PathPlan } from './CameraPathPlan';
import {
  angleBetweenQuaternions,
  basisQuaternion,
  minimalArcRotation,
  orthonormalizeUp,
} from './CameraRotation';
import { angleBetweenDirections } from './CameraTelemetry';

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
  sampler: OrbitSampler;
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
 * 单帧最大推进步长（秒）：一次卡顿把 `delta` 甩到几百毫秒时，只按这个步长推进。
 *
 * 它是**产品行为**（防甩飞），所以量测必须用同一个数：低帧率下「名义 1/fps」
 * 与「引擎实际推进」会差出整倍，帧预算、时长与角速度都跟着错。
 */
export const MAX_MOTION_STEP = 0.1;

/** 偏离补偿的衰减窗口：在这段进度里「起点偏差」抹平。 */
export const DEVIATION_JOIN_WINDOW = 0.45;

/**
 * 融合窗口里角速度相对平均值的峰值倍数。
 *
 * 窗口内的转向不是匀速的：`smoothstep` 的导数是钟形，峰值 1.5。
 * 只按「总角度 ÷ 角速度上限」给时长，峰值必然撞上限速——
 * 实测近天底抵达段需要 71.5°，按均值算 0.75 秒够，实际整段贴着 95°/s
 * 上限仍差 9.4°，只能靠末帧硬转补上。
 */
const BLEND_PEAK_RATE = 1.5;

/** 在峰值之上再留的余量：吸收阻尼滞后与逐帧离散带来的额外需求。 */
const BLEND_TURN_MARGIN = 1.15;

/** 因转向而延长的时长上限：基础时长的 2.5 倍。 */
export const TURN_DURATION_FACTOR = 2.5;

/** 因转向而延长的绝对上限（秒）：再长就成慢动作了。 */
export const MAX_TURN_DURATION = 8;

/**
 * 抵达收尾窗口（秒）：融合完成之后、末帧之前，目标恒等于终点构图。
 *
 * 它**从融合窗口之外另加**（不占用融合本身的角速度预算）。作用是把
 * 「末帧对齐」从一次补转降级为一次验证：限速器在这段时间里收敛到目标，
 * `stepTowards` 一旦发现 `angle <= maxAngle` 就精确返回目标，
 * 于是末帧的 `preSnapResidual` 是真正的 0。
 *
 * 下界 0.1 s ≈ 30 fps 三帧（留出至少一帧「已收敛」的余量）；
 * 上界 0.45 s：再长就成了「抵达前先定住」的观感，没有必要。
 */
export const MIN_ARRIVAL_SETTLE_SECONDS = 0.1;
export const MAX_ARRIVAL_SETTLE_SECONDS = 0.45;

/** 收尾时间相对抵达融合时长的比例：融合越久，收尾也按比例久一点。 */
const ARRIVAL_SETTLE_OF_OUTRO = 0.25;

/**
 * 出发收尾窗口（秒）：出发融合在 `introEnd` **之前**就已完成，剩下的这点时间
 * 让限速器精确收敛到标架。
 *
 * 与抵达收尾同源（C04 / C03）：`smoothstep` 只在窗口末尾取到 1，所以
 * 「融合恰好在 `introEnd` 结束」等价于「`introEnd` 那一帧还差一点点」。
 * 判据 #8 量的正是那一帧的绝对视线误差——实测 `courage→departure` 96°。
 */
const INTRO_SETTLE_SECONDS = 0.12;

/**
 * 时长天花板的**唯一实现**：`min(base × 2.5, 8)`。
 *
 * 为什么要导出：量测与用例要判「计划时长本身有没有越过天花板」，
 * 而 2.5 与 8 这两个数一旦被抄到别处，抄错一次就再也没人对得上。
 * 交付报告里出现的 `2.5×base` 与 `8 s` 都指这里。
 */
export function durationCeiling(base: number): number {
  return Math.min(base * TURN_DURATION_FACTOR, MAX_TURN_DURATION);
}

/**
 * 巡航转向预算只统计这一段进度区间（见 `measureTurnBudget`）。
 *
 * 起点之前是出发窗口（由 `intro` 定时长），终点之后已经进入抵达融合
 * （由 `outro` 定时长）。两头都算进巡航，同一份转角会被要求两次，
 * 实测把普通航段从 3.4 秒顶到 8.5 秒、整段旅程慢两三倍。
 */
export const CRUISE_BUDGET_FROM = 0.2;
export const CRUISE_BUDGET_TO = 0.65;

/**
 * 转 `radians` 需要多少秒，且**不撞角速度上限**。
 *
 * `radians / maxTurnRate` 是均值口径；乘上峰值倍数才是瞬时口径。
 * 两个数相差 1.5 倍，正是「看起来够、实际不够」的来源。
 */
function turnSeconds(radians: number, maxTurnRate: number): number {
  if (!(maxTurnRate > 0)) return 0;
  return (radians / maxTurnRate) * BLEND_PEAK_RATE * BLEND_TURN_MARGIN;
}

/** 转向预算沿本段取多少个采样点（按进度等距，不是按弧长等距）。 */
export const TURN_BUDGET_SAMPLES = 32;

export type TurnBudget = {
  /**
   * 出发融合要转过的角（弧度）：从**起飞那一刻的真实姿态**到路径标架。
   *
   * 为什么按四元数算而不是按方向差算：`lookRotation`（终点构图）与
   * `basisQuaternion`（路径标架）的滚转来源不同——前者查世界向上，后者用
   * 平行传输的上方向。近天顶 / 近天底时两者能差几十度，只比方向会把这段
   * 「必须转的滚转」当成零。实测 `courage→departure` 出发残余 96°：
   * 预算只算了 0°（出发窗口压到 0.32 s），真实要转的滚转它根本没看见。
   */
  intro: number;
  /** 从路径标架转到目标构图的最大四元数夹角（弧度）。 */
  outro: number;
  /** 巡航中段累计转过的角度（弧度）。 */
  cruise: number;
  /** 中段里「单步转角 × 步数」的最大值（弧度）：最陡那一段的瞬时需求。 */
  steepest: number;
};

/**
 * 这一段路要转多少度：两个数，都按**整个四元数**算，不按方向夹角算。
 *
 * - `outro`：从路径标架转到目标构图。为什么不能只比方向——抵达构图的
 *   滚转由 `lookRotation` 定，飞行中的滚转来自平行传输标架，两者在近极点
 *   可以差几十度（实测 47°）。只算方向夹角会把这个差当成「零转角」，
 *   抵达窗口被压到 0.32 秒，95°/s 只够转 30°，剩下 17° 只能靠末帧硬转。
 * - `cruise`：巡航途中的**累计**转向。真实路线相邻航段方向差约 87°，
 *   跨多节点时累计 400° 以上；不把它算进时长，镜头只能一路滞后。
 *
 * **巡航天花板只统计中段。** 末段的快速转向不是巡航要跟的量：那一段的
 * 目标已经不是前视点了，而是抵达构图，控制器在那里做的是融合，预算在
 * `outro` 里另算。两处都算一遍会把同一份转角要求两次，实测把普通航段
 * 从 3.4 秒顶到 8.5 秒（触上限），旅程整体慢了两三倍。
 * 同理，开头那一段由 `intro` 负责，不从静止机位起算。
 *
 * 做法：沿本段取 `steps` 个采样点，按求解器**同一条规则**（最小弧搬运上方向）
 * 推出每个点的路径标架朝向，累加相邻方向的夹角，并取「标架 → 目标构图」
 * 的最大四元数夹角。
 *
 * **`steps` 是有代价的参数**：32 个采样点在 68 个世界单位的长段上等于每
 * 2.1 单位一个点，而真实航线在折角处的转弯半径只有 0.34——一步就能跨过
 * 整个急弯，最陡的那一步会被当成「一次转了 30°」。M01-CAMERA-02 的实测
 * 对照见 `docs/evidence/m01-camera-02/data/`：32 点与 1200 点给出的
 * `cruise` 差一倍以上。加采样点不改变任何产品行为，只是量得更准。
 */
/**
 * 巡航与抵达的**空间分界**（`measureTurnBudget` 的两个入参）。
 *
 * ## 为什么不能再用固定的 0.2 / 0.65
 *
 * 融合窗口是**时间**进度（`raw`），而转角需求是**空间**量。旧写法把
 * 「`raw ∈ [0.2, 0.65]` 算巡航、`raw ≥ 0.5` 算抵达」当成空间区间用，
 * 于是抵达预算在一个**错的位置**上取样：`outroStart = 0.4` 的那一段，
 * 抵达融合实际从空间进度 `easeInOutCubic(0.4) ≈ 0.35` 就开始了，
 * 而预算只从 0.5 看——少算了 0.15 个空间进度里的转角。
 *
 * `encounter→wish` 就是这条：预算估 103°，实际要转 161°；按 103° 给的
 * 抵达窗口装不下 161°，限速器一路贴着 95°/s 也追不上，末帧残差 53°。
 *
 * 现在两个分界由调用方按**时间窗口的空间等价位置**给出，并且迭代到自洽
 * （见 `resolveWindows`）。默认值保留旧行为，供外部/历史调用逐位对账。
 */
export type TurnBudgetWindow = {
  /** 巡航累计转角的取样区间起点（空间进度）。 */
  cruiseFrom: number;
  /** 巡航累计转角的取样区间终点（空间进度）。 */
  cruiseTo: number;
  /**
   * 抵达预算从哪个空间进度量起（默认 0.5，历史口径）。
   *
   * 它只能**单点收敛**，不能无限迭代：`outroStart` 越小 ⇒ 空间起点越早 ⇒
   * 需要的转角越大 ⇒ 时长越长 ⇒ `outroStart` 更小。这条正反馈会把一段
   * 1.5 秒的航段推到 40 秒（实测）。所以只做两轮：第一轮用历史值 0.5，
   * 第二轮用第一轮窗口的空间等价位置，然后**停**。
   */
  outroFrom: number;
};

export function measureTurnBudget(
  sampler: OrbitSampler,
  leg: OrbitLeg,
  tuning: CameraTuning,
  startQuaternion: Quaternion,
  endQuaternion: Quaternion,
  endTravelDirection: Vector3,
  endForward: Vector3,
  steps: number = TURN_BUDGET_SAMPLES,
  window: TurnBudgetWindow = {
    cruiseFrom: CRUISE_BUDGET_FROM,
    cruiseTo: CRUISE_BUDGET_TO,
    outroFrom: 0.5,
  },
): TurnBudget {
  const up = new Vector3();
  const forward = new Vector3();
  const desired = new Vector3();
  const rotation = new Quaternion();
  const basis = new Quaternion();
  const look: LookAheadResult = { target: new Vector3(), u: null, distance: 0, requested: 0 };

  up.set(0, 1, 0).applyQuaternion(startQuaternion).normalize();
  forward.set(0, 0, -1).applyQuaternion(startQuaternion).normalize();
  orthonormalizeUp(forward, up, up);

  const count = Math.max(2, Math.round(steps));
  let intro = 0;
  let outro = angleBetweenDirections(endTravelDirection, endForward);
  let cruise = 0;
  let steepest = 0;

  // s = 0 的标架必须单独算：它是出发融合的**终点**（到达标架）与起点
  // （真实姿态）之间那段转角的另一端。循环从 1/count 起，直接跳过了它。
  const first = sampler.sample(leg, 0, tuning);
  resolveLookAhead(sampler, leg, first.position, first.u, 0, tuning, look);
  {
    const toLook = look.target.clone().sub(first.position);
    if (toLook.lengthSq() > 1e-12) {
      toLook.normalize();
      minimalArcRotation(forward, toLook, rotation);
      up.applyQuaternion(rotation);
      orthonormalizeUp(toLook, up, up);
      forward.copy(toLook);
    }
    basisQuaternion(forward, up, basis);
    intro = angleBetweenQuaternions(basis, startQuaternion);
  }

  for (let index = 1; index <= count; index += 1) {
    const s = index / count;
    const sample = sampler.sample(leg, s, tuning);

    resolveLookAhead(sampler, leg, sample.position, sample.u, 0, tuning, look);
    desired.subVectors(look.target, sample.position);

    if (desired.lengthSq() < 1e-12) continue;

    desired.normalize();
    const step = angleBetweenDirections(forward, desired);

    // 巡航预算只统计**真正在巡航的那段空间**：两头分别是出发与抵达融合。
    if (s >= window.cruiseFrom && s <= window.cruiseTo) {
      cruise += step;
      // 每单位进度上的转角：急弯处这一步会远大于平均值，
      // 而「会不会撞上角速度上限」只取决于最陡的那一段。
      steepest = Math.max(steepest, step * count);
    }

    minimalArcRotation(forward, desired, rotation);
    up.applyQuaternion(rotation);
    orthonormalizeUp(desired, up, up);
    forward.copy(desired);

    basisQuaternion(forward, up, basis);

    if (s < window.outroFrom) continue;

    // 抵达预算从**融合起点**量起：那一点到终点构图的四元数夹角，
    // 才是抵达窗口真正要转过的量（含滚转）。取窗口起点之后的最大值。
    outro = Math.max(outro, angleBetweenQuaternions(basis, endQuaternion));
  }

  return { intro, outro, cruise, steepest };
}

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
  private readonly sampler: OrbitSampler;
  private tuning: CameraTuning;
  private instant: boolean;
  private speedShaping: number;
  private shapingMode: 'legacy' | 'cap';
  private capSpeed: number;
  private speedProfile: SpeedProfile | null = null;
  /** 本段的降速被时长上限挡掉了（装不下急弯降速的时间）。 */
  private shapingSkipped = false;

  private readonly position = new Vector3();
  private readonly quaternion = new Quaternion();
  private readonly previousPosition = new Vector3();

  private leg: OrbitLeg | null = null;
  private elapsed = 0;
  private duration = 0;
  private traveling = false;
  private paused = false;
  private speed = 0;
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
    railU: null,
    railOffset: null,
  };

  constructor(options: CameraMotionOptions) {
    this.instant = options.instant ?? false;
    this.tuning = options.tuning ?? CAMERA_TUNING;
    this.speedShaping = options.speedShaping ?? this.tuning.speedShaping ?? 0;
    this.shapingMode = options.shapingMode ?? 'legacy';
    this.capSpeed = options.capSpeed ?? 40;
    this.sampler = options.sampler;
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
    this.sampler.tangentAt(this.railU, out);
    return this.leg.backward ? out.negate() : out;
  }

  /** 本帧瞬时速度（世界单位 / 秒）：位置差分，不含任何理想曲线。 */
  get currentSpeed(): number {
    return this.speed;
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
    return this.railU === null ? null : this.sampler.railPointAt(this.railU, out);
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
    this.railOffset = this.sampler.distanceToRail(railU, this.position);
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
  travelOrbit(leg: OrbitLeg, endLookAt: Vector3): number {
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
    // 早期 entry 段固定用 `stanceOf(leg.toId)`，而引导线端点写死第一颗星，
    // 改道后两者不是同一个点，最后一帧只能靠 `position.copy(finalPosition)` 瞬移。
    const arrival = this.sampler.arrivalFrame(leg, this.plannedTuning);
    // 终点构图的视线落点：`endQuaternion` 就是由「finalPosition → endLookAt」这
    // 一个方向构造的。段尾前视必须收敛到**同一个点**，否则前视、构图与最终姿态
    // 会各差一点点（C04 的退化链正是从这里开始）。
    this.endLookAt.copy(endLookAt);
    // 兜底终点：`arrivalFrame` 对合法航段恒有值，这里只是让类型收窄，
    // 顺便保证「万一没有」也不会落到 undefined 上。
    const legEnd =
      leg.kind === 'entry' ? leg.to : this.sampler.sample(leg, 1, this.plannedTuning).position;
    this.finalPosition.copy(arrival ? arrival.position : legEnd);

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
    const startSample = this.sampler.sample(leg, 0, this.plannedTuning);
    this.deviation.copy(this.position).sub(startSample.position);

    // 时间—位置映射要在算窗口之前定好：它决定了「不急弯降速时需要多长」，
    // 而窗口是按时长折算成进度的。
    this.speedProfile =
      this.shapingMode === 'cap'
        ? buildCappedProfile(this.sampler, leg, this.plannedTuning, { vMax: this.capSpeed })
        : buildSpeedProfile(this.sampler, leg, this.speedShaping, this.plannedTuning);
    this.shapingSkipped = this.shapingMode === 'cap' && this.speedProfile === null;
    this.resolveWindows(
      leg,
      arrival ? arrival.travelDirection : this.scratchDirection,
      this.speedProfile,
    );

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
      this.railU = leg.kind === 'entry' ? leg.arrivalU : leg.uTo;
      this.railOffset = this.sampler.distanceToRail(this.railU, this.position);
      this.deviation.set(0, 0, 0);
      return 0;
    }

    this.leg = leg;
    this.duration = Math.max(EPS, this.adjustment.actual);
    this.elapsed = 0;
    this.progress = 0;
    this.speed = 0;
    this.traveling = true;
    this.paused = false;

    this.plan = createPathPlan({
      leg,
      start: { position: startPosition, quaternion: this.startQuaternion, railU: startRailU },
      end: {
        position: this.finalPosition,
        quaternion: this.endQuaternion,
        lookAt: endLookAt,
        travelDirection: arrival ? arrival.travelDirection : this.scratchDirection,
        railU: arrival ? arrival.u : null,
      },
      deviation: this.deviation,
      tuning: this.plannedTuning,
      plan: this.sampler.orbitPlan,
      sampler: this.sampler,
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

  /**
   * 算两个融合窗口，并据此决定是否需要延长航段时长。
   *
   * 需要的转向角有两处：
   * - 出发：从当前真实视线转到本段前进方向；
   * - 抵达：从前进方向转到目标构图。
   *
   * 反向航段的出发转向是 180°——这不是缺陷，是「回头」这件事实。
   * 按 95°/s 算它需要约 1.9 秒；若基础时长不够，就把时长延长到够，
   * 而不是让末帧硬转过去。
   */
  private resolveWindows(
    leg: OrbitLeg,
    endTravelDirection: Vector3,
    profile: SpeedProfile | null,
  ): void {
    const { orientation } = this.plannedTuning;

    // 出发方向与出发角的**准确口径**在 `measureTurnBudget` 的 `intro` 里：
    // 它按四元数夹角算「真实姿态 → 出发窗口内的路径标架」，把滚转也包含进来。
    // 只比视线方向的旧写法在这里漏掉了整整一类需求：`courage→departure`
    // 出发残余实测 96°，而预算给的是 0（窗口被压到最小值 0.32 s）。
    const endForward = this.scratchDirection; // 已归一化：终点视线方向
    const base = leg.duration;
    // 上限不是「不想等」，而是「慢到爬也不行」：航段时长超过基础时长两倍半、
    // 或超过 8 秒之后，宁可让镜头在急弯处滞后，也不要让一次飞行变成慢动作。
    // 两条都是**上界**，所以取更紧的那一条。
    //
    // 旧写法是 `Math.max(base * FACTOR, Math.min(base, MAX))`：`Math.min(base, 8)`
    // 在第一项恒大于它（base 的倍数 ≥ 1）时毫无作用，于是第二项是死代码，
    // 8 秒这条约束从来没有生效过——源码写了、文档写了、测试却证明不了。
    const ceiling = durationCeiling(base);

    // —— 窗口 ↔ 时长 ↔ 转角需求：三者互相依赖，迭代到自洽（C03）——
    //
    // 窗口按时长折算成**时间**进度，而转角需求是**空间**量。于是：
    // 给定窗口 → 能量出端点在空间的哪里 → 得到该处的抵达转角 → 得到所需时长
    // → 时长又决定窗口。旧实现把这条链在每个环节上各拍一个常数
    // （`raw ≥ 0.5` 当空间界、`0.4` 当抵达窗口下限），实测在
    // `encounter→wish` 上少估了 58°（103° vs 161°），抵达残差 53°。
    //
    // 三轮足够：映射是单调的、每次修正都朝同一个方向（实测第 2 轮起变化 < 1e-3）。
    let from = positionProgress(profile, CRUISE_BUDGET_FROM);
    let to = positionProgress(profile, CRUISE_BUDGET_TO);
    // 抵达预算的取样起点：第一轮用历史口径 0.5，第二轮用第一轮窗口的
    // 空间等价位置。只做两轮——见 `TurnBudgetWindow.outroFrom` 的收敛说明。
    let outroFrom = 0.5;
    let budget: TurnBudget = { intro: 0, outro: 0, cruise: 0, steepest: 0 };
    let introSeconds = orientation.introMin;
    let requiredOutro = orientation.outroMin;
    let settleSeconds = MIN_ARRIVAL_SETTLE_SECONDS;
    let outroSeconds = requiredOutro + settleSeconds;
    let required = base;
    let actual = base;
    let intro = 0.18;
    let outro = 0.72;

    for (let pass = 0; pass < 2; pass += 1) {
      budget = this.measureTurnBudget(leg, endTravelDirection, endForward, {
        cruiseFrom: from,
        cruiseTo: to,
        outroFrom,
      });

      // 出发融合本身需要的时长：从真实姿态转到出发窗口内的标架（含滚转）。
      const requiredIntro = Math.min(
        orientation.introMax,
        Math.max(orientation.introMin, turnSeconds(budget.intro, orientation.maxTurnRate)),
      );
      // 出发收尾**另加**在融合之后：融合在 `introBlendEnd` 结束，之后到
      // `introEnd` 是限速器收敛到标架的时间（与抵达收尾同一套语义）。
      introSeconds = requiredIntro + INTRO_SETTLE_SECONDS;

      // 抵达融合本身需要的时长（按时长预算夹在 [outroMin, outroMax]）。
      requiredOutro = Math.min(
        orientation.outroMax,
        Math.max(orientation.outroMin, turnSeconds(budget.outro, orientation.maxTurnRate)),
      );
      // 收尾窗口**另加**在融合之后：它不参与「多少度 ÷ 多少秒」的角速度预算，
      // 只负责让限速器在末帧之前精确收敛（C04）。取融合时长的 25%，夹在
      // [0.1 s, 0.45 s] 之间。
      settleSeconds = Math.min(
        MAX_ARRIVAL_SETTLE_SECONDS,
        Math.max(MIN_ARRIVAL_SETTLE_SECONDS, requiredOutro * ARRIVAL_SETTLE_OF_OUTRO),
      );
      outroSeconds = requiredOutro + settleSeconds;

      // 巡航段本身也要转向：真实路线的相邻航段方向差约 87°，跨多节点时
      // 累计超过 400°。按 3.4 秒上限飞完，就是 150°/s 的均值、220°/s 的峰值
      // ——远超 95°/s 的上限，镜头只能一路滞后。
      // 所以时长还要被「这段路总共要转多少度」约束，而不是只看两端。
      // 均值口径不够：转角集中在急弯处，最陡那一段的瞬时率可能是均值的三四倍。
      // 这里用「最陡一段」定时长，并按 easing 导数峰值折算成瞬时口径。
      const steepestSeconds =
        (budget.steepest / orientation.maxTurnRate) * EASE_IN_OUT_CUBIC_PEAK_RATE;
      const cruiseSeconds = Math.max(
        turnSeconds(budget.cruise, orientation.maxTurnRate),
        steepestSeconds,
      );
      required = introSeconds + outroSeconds + Math.max(orientation.minCruise, cruiseSeconds);
      // ① 转身预算给出的时长：只保证「转得完」。
      actual = Math.max(base, Math.min(required, ceiling));

      // ② 曲率自适应速度（方案 A）再给一个**时长下限**。
      //
      // 「急弯降速、直道不变」在时间上是矛盾的：总时长固定的话，弯上多花的
      // 时间只能从直道挤——实测 encounter→eternity 的峰速从 51 涨到 65 单位/秒，
      // 撞穿既有判据（50）。所以正向的做法是让整段变长，而不是让直道变快。
      if (profile && this.shapingMode === 'legacy') {
        const floor = base * profile.meanWeight;

        if (floor > ceiling + 1e-9) {
          // 这段路的时长上限装不下「急弯降速」所需的额外时间。
          // 两个选项都不好：硬塞会把直道加速（实测峰速 51 → 65），
          // 超上限又会把 1.5 秒的短段拖成 9 秒的慢动作。
          // 按既有策略（宁可滞后，也不慢动作）选择**放弃本段降速**，
          // 并把这件事如实记在 `shapingSkipped` 上。
          if (pass === 0) {
            this.speedProfile = null;
            this.shapingSkipped = true;
          }
        } else {
          const referencePeak = peakSpeedOf(this.sampler, leg, null, actual);
          let shaped = Math.max(actual, floor);

          for (let attempt = 0; attempt < 2 && referencePeak > 1e-9; attempt += 1) {
            const shapedPeak = peakSpeedOf(this.sampler, leg, profile, shaped);
            if (shapedPeak <= referencePeak) break;
            shaped = Math.min(ceiling, shaped * (shapedPeak / referencePeak) * 1.02);
          }

          actual = Math.max(actual, shaped);
          if (pass === 0) this.shapingSkipped = false;
        }
      }

      // 窗口按实际时长折算成进度，并保证「出发窗口」永远早于「抵达窗口」。
      // 时长延长已经保证 introSeconds + outroSeconds + minCruise ≤ actual，
      // 所以这里两段不会相交；夹紧只是为了防御浮点边界。
      intro = clamp(introSeconds / Math.max(EPS, actual), 0.02, 0.6);
      // 抵达窗口的下限只做**防御**（0.05），不再是 0.4：那个常数会在
      // 「这一段大部分时间都在转向」时把抵达窗口偷偷砍短，正是 C04 的坑。
      outro = clamp(1 - outroSeconds / Math.max(EPS, actual), 0.05, 0.98);
      if (intro > outro - 0.02) {
        const middle = (intro + outro) / 2;
        intro = middle - 0.01;
        outro = middle + 0.01;
      }

      from = positionProgress(profile, intro);
      to = positionProgress(profile, outro);
      // 第二轮把抵达取样起点挪到「抵达融合真正开始的那个空间位置」，
      // 但不允许它反过来把时长推上去（只修正一次）。
      outroFrom = Math.min(0.5, to);
    }

    const outroTurn = budget.outro;

    // 收尾在进度上占 `settleSeconds / actual`，但绝不吃掉超过 30% 的抵达窗口
    // （极短航段上否则会出现「融合刚开始就已经收尾」）。收尾结束时目标恒等于
    // 终点构图，`[outroSettleEnd, 1]` 那一段的限速器只是在收敛——不是补转。
    const settleProgress = Math.min(
      Math.min(1, settleSeconds / Math.max(EPS, actual)),
      Math.max(0, (1 - outro) * 0.3),
    );

    this.introEnd = intro;
    // 出发收尾：进度上占 `INTRO_SETTLE_SECONDS / actual`，但不超过出发窗口的一半。
    const introSettleProgress = Math.min(
      Math.min(1, INTRO_SETTLE_SECONDS / Math.max(EPS, actual)),
      Math.max(0, intro * 0.5),
    );
    this.introBlendEnd = Math.max(0.005, intro - introSettleProgress);
    this.outroStart = outro;
    this.outroSettleEnd = Math.min(1, 1 - settleProgress);
    this.arrivalSettleSeconds = settleSeconds;
    this.adjustment = {
      base,
      actual,
      introTurnDeg: (budget.intro * 180) / Math.PI,
      outroTurnDeg: (outroTurn * 180) / Math.PI,
      cruiseTurnDeg: (budget.cruise * 180) / Math.PI,
      capped: required > ceiling + 1e-6,
      reason: actual > base + 1e-6 ? 'turn' : 'none',
    };
  }

  /**
   * 这一段路要转多少度：两个数，都按**整个四元数**算，不按方向夹角算。
   * 具体口径见模块级函数 `measureTurnBudget`。
   */
  private measureTurnBudget(
    leg: OrbitLeg,
    endTravelDirection: Vector3,
    endForward: Vector3,
    window?: TurnBudgetWindow,
  ): TurnBudget {
    return measureTurnBudget(
      this.sampler,
      leg,
      this.plannedTuning,
      this.startQuaternion,
      this.endQuaternion,
      endTravelDirection,
      endForward,
      TURN_BUDGET_SAMPLES,
      window,
    );
  }

  /** 暂停：冻结时钟，其余全部保留。 */
  pause(): void {
    if (!this.traveling || this.paused) {
      return;
    }
    this.paused = true;
    this.speed = 0;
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

    this.elapsed = Math.min(this.elapsed + dt, this.duration);
    const raw = this.duration > EPS ? this.elapsed / this.duration : 1;
    // 位置进度：等速时就是 `easeInOutCubic`；开了曲率自适应则把时间往急弯上挪。
    const eased = positionProgress(this.speedProfile, raw);
    this.progress = raw;

    // 位置求值走**唯一实现** `CameraPathEvaluation`：`P = R + O + D`。
    // 本类不再自己拼偏移与偏离补偿——那样量测就会各拼一遍，迟早分叉。
    const path = evaluatePathInto(
      this.path,
      this.sampler,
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
    this.lookAheadSettle.from = this.outroStart;
    this.lookAheadSettle.to = this.outroSettleEnd;
    this.lookAheadSettle.progress = raw;
    const look = resolveLookAhead(
      this.sampler,
      leg,
      this.position,
      this.railU,
      this.speed,
      this.plannedTuning,
      this.lookAhead,
      this.lookAheadSettle,
    );
    this.lookTarget.copy(look.target);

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

    const arrived = this.elapsed >= this.duration - 1e-9;

    if (arrived) {
      // 收尾对齐到精确解，避免累积误差让构图每段漂一点点。
      // 「对齐」不是「硬转」：末段阻尼已经把残差收敛到零，这里量出来的角度
      // 就是证据——它同时是测试判据（见 `arrivalSnapAngle`）。
      this.arrivalSnap = angleBetweenQuaternions(this.quaternion, this.endQuaternion);
      this.motionSnapExecuted = true;
      this.position.copy(this.finalPosition);
      this.quaternion.copy(this.endQuaternion);
      this.orientation.reset(this.endQuaternion);
      this.traveling = false;
      this.paused = false;
      this.progress = 1;
      this.speed = 0;
      this.railU = leg.kind === 'entry' ? leg.arrivalU : leg.uTo;
      // 抵达时镜头停在停靠位，离金轨仍是 arrivalDistance 量级——如实报出来。
      this.railOffset = this.sampler.distanceToRail(this.railU, this.finalPosition);
      this.deviation.set(0, 0, 0);
    }

    return this.emit(arrived);
  }

  private emit(arrived: boolean): MotionFrame {
    this.frame.progress = this.progress;
    this.frame.speed = this.speed;
    this.frame.traveling = this.traveling;
    this.frame.paused = this.paused;
    this.frame.arrived = arrived;
    this.frame.railU = this.railU;
    this.frame.railOffset = this.railOffset;
    return this.frame;
  }
}
