import { CatmullRomCurve3, CubicBezierCurve3, Vector3 } from 'three';

import type { OrbitLeg, OrbitPlan } from '../orbit/OrbitPlan';
import { OrbitSampler } from '../orbit/OrbitSampler';
import { buildArcTable, pointAtArc, tangentAtArc, type ArcTable } from '../orbit/ArcTable';
import { CAMERA_TUNING, type CameraTuning } from './CameraConfig';
import { createG10Track } from '../orbit/G10Track';
import { createG11Track } from '../orbit/G11Track';
import { CAMERA_CORE_LIMITS } from '../camera-core/limits';
import { createTrackNetwork } from '../camera-core/network';
import { buildRoute } from '../camera-core/route';
import { buildFigureEightRoute, createFigureEightNetwork } from '../camera-core/figureEight';

/**
 * 独立镜头路径候选（M01-CAMERA-03-C-R2 §4）。
 *
 * ## 三者分别在改什么
 *
 * | 候选 | 路径 | 前视方向 | 可见星轨 |
 * | --- | --- | --- | --- |
 * | **G2**（对照） | 金轨 + 伴轨偏移（现状） | 瞬时切向 | 不变 |
 * | **G4** | 在 G2 采样点上重建**等弧长样条** | 样条自身切向 | **不变** |
 * | **G5** | 同 G4，但重建时用更粗的控制点（更平） | **独立前视样条**，允许不等于路径切向 | **不变** |
 *
 * ## 为什么不是「删伴轨」或「移星辰」
 *
 * G2 的镜头位置是 `rail + offset`。两处缺陷都长在这条路径上，而不在星辰上：
 *
 * - **接缝**：可见星轨在 `fortune` 有一个曲率近奇点（曲率半径 ~1e-4，
 *   见 `docs/reports/M01-CAMERA-03-C-R2.md §5-①`），偏移方向恒等于瞬时切向，
 *   穿过它时一圈 3.2 世界单位的刚性偏移就要在极短弧内转 157°；
 * - **格子**：`‖dR/du‖` 在 320 格弧长表下摆动 +107%，那是采样误差（§5-②）。
 *
 * 两者都不是「星轨画错了」。所以 G4 / G5 **只重画镜头自己的那条线**：
 * 七颗星的坐标、访问顺序、可见星轨一个点都不动（`railAt` 直接读 `plan.curve`）。
 *
 * ## 端点契约（不满足就不是候选）
 *
 * 1. `q = 0` 的位置**严格等于**出发真实位姿（`plan.start.position`）；
 * 2. `q = 1` 的位置**严格等于**抵达构图（`sampler.arrivalFrame(leg).position`）；
 * 3. 两端的前视方向分别钉在出发朝向 / 抵达朝向（用虚拟控制点钉切向）；
 * 4. 内部节点只是**路过**：不产生停靠，不插入静止段（时间轴只有一条 q）。
 *
 * 速度不是路径的属性：这三个候选都只回答「第 q 个空间位置在哪里、朝哪里看」，
 * 时间映射仍由 `CameraMotionPlan` 决定（B01 的分离不能破坏）。
 */

export type PathCandidateId = 'G2' | 'G4' | 'G5' | 'G7' | 'G8' | 'G9' | 'G10' | 'G11' | 'G12' | 'G13' | 'G14' | 'G15' | 'G16' | 'G17' | 'G18' | 'G19' | 'G20' | 'G21';

/**
 * 构建版本标识（基线防呆）：Lab 面板与俯视图常驻显示，
 * 「现在飞的是哪一版」一眼可见，避免把旧基线/G2 截图当新候选。
 * 每轮候选迭代更新此串；正式默认仍由 DEFAULT_PATH_CANDIDATE_ID 决定。
 */
export const CAMERA_BUILD_TAG = 'G21 · 2027-01-01 · exp/m01-camera-g7';

/**
 * 正式默认摄影机候选（单一事实源）。
 *
 * 舞台初始值与 Camera Lab 面板初始值都读它：正式路径与 Lab 验证过的
 * 是同一套组装（见 `candidateMotionAssembly`），不是只换一个枚举值。
 * G2/G4/G5 保留为 Lab 对照。
 */
export const DEFAULT_PATH_CANDIDATE_ID: PathCandidateId = 'G7';

/** 候选的时间组装口径（正式路径与 Camera Lab 共用，禁止各写一份）。 */
export type CandidateMotionAssembly = {
  readonly baseDuration: number;
  readonly maxDurationSeconds: number;
  readonly speedShapingGain: number;
  /** G8 变速时间表（raw 时间比例 → 空间进度 q）；有它时计划层不再用转身预算顶时长。 */
  readonly timeTable?: CandidateTimeTable;
  /** G8 小融合窗口（方向场端点已对齐出发/抵达朝向，融合只做收尾）。 */
  readonly fusionWindows?: { readonly introEnd: number; readonly outroStart: number };
};

/** 候选自带的时间—空间映射表：times[i] 时刻（归一化）到达 positions[i]（空间进度）。 */
export type CandidateTimeTable = {
  readonly positions: readonly number[];
  readonly times: readonly number[];
};

/**
 * 把候选建议组装成计划层实验参数。
 *
 * 只有给出 `suggestedDuration` 的候选（G7）才有组装：基础时长按候选
 * 自身弧长+转向预算，绝对上限封住历史 steepest 估计器的虚高延长
 * （`min(12, max(4.5, sugg×1.9))`），曲率降速增益随候选启用
 * （G7 为 4.5，缺省时退回调用方的 tuning 值）。
 * 无建议时返回 `undefined`，调用方恢复生产口径（G2/G4/G5）。
 */
export function candidateMotionAssembly(
  candidate: Pick<
    CameraPathCandidate,
    'suggestedDuration' | 'speedShapingGain' | 'timeTable' | 'fusionWindows'
  >,
  fallbackSpeedShapingGain: number,
): CandidateMotionAssembly | undefined {
  if (!candidate.suggestedDuration) return undefined;
  if (candidate.timeTable) {
    // G8：时长就是速度剖面的积分结果。组装上限贴住建议值，
    // 不给历史转身预算（intro/outro/steepest）把时长顶长的空间——
    // 那正是 G7「近距离像在等、总时长偏长」的来源。
    return {
      baseDuration: candidate.suggestedDuration,
      maxDurationSeconds: candidate.suggestedDuration,
      speedShapingGain: candidate.speedShapingGain ?? 0,
      timeTable: candidate.timeTable,
      fusionWindows: candidate.fusionWindows,
    };
  }
  return {
    baseDuration: candidate.suggestedDuration,
    maxDurationSeconds: Math.min(12, Math.max(4.5, candidate.suggestedDuration * 1.9)),
    speedShapingGain: candidate.speedShapingGain ?? fallbackSpeedShapingGain,
  };
}

export type PathCandidateMeta = {
  readonly id: PathCandidateId;
  readonly label: string;
  readonly pathPolicy: string;
  readonly forwardPolicy: 'instant-tangent' | 'path-tangent' | 'look-field';
  /** 控制点间距（世界单位）；G2 为 0（不使用控制点）。 */
  readonly controlSpacing: number;
  readonly note: string;
};

/**
 * 端点契约（**显式**，不许自比较）。
 *
 * 复审指出的问题：旧测试拿「候选自己算出来的 q=0 点」当期望值去断言
 * 「q=0 等于起点」——两边是同一个数，永远成立。所以端点必须由候选**声明**，
 * 并且声明的是**它的来源**，让测试能拿独立算出来的真实位姿去对：
 *
 * - `startPosition`：q=0 的位置。`startSource = 'caller'` 表示它来自调用方
 *   给的真实位姿（G4 / G5 必须如此）；`'path-native'` 表示这条路径本身
 *   只能从金轨的段首起步（G2 的现状）。
 * - `endPosition`：q=1 的位置，来自**产品自己的**抵达构图（`arrivalFrame`）。
 * - `startTangent` / `endTangent`：**路径切向**，只说明「这条路朝哪走」。
 * - `orientationSource`：交付姿态的唯一来源是控制器的出发 / 抵达融合——
 *   候选**不产出姿态**，也不接受 `startForward` / `endForward` 这种
 *   「听起来像契约、实际没人实现」的入参。
 */
export type CandidateEndpoints = {
  readonly startPosition: Vector3;
  readonly endPosition: Vector3;
  readonly startSource: 'caller' | 'path-native';
  readonly startTangent: Vector3;
  readonly endTangent: Vector3;
  readonly orientationSource: 'controller-fusion';
};

export type CameraPathCandidate = {
  readonly meta: PathCandidateMeta;
  /** 路径弧长（世界单位）：速度预算用它，不用金轨弧长。 */
  readonly arcLength: number;
  /** 路径相对**可见星轨**的最大偏离（世界单位）：证明星轨没被改。 */
  readonly maxRailDeviation: number;
  /** 端点契约（见 `CandidateEndpoints`）：测试拿它跟独立算出的位姿对账。 */
  readonly endpoints: CandidateEndpoints;
  /**
   * **曲线指纹**（IF04）：16 个等分点位置的定点折叠。
   *
   * 它进 `MotionPathSource.pathSourceId` → 进 `pathFingerprint` → 进
   * `planSignature`。没有它，G4/G5 与 G2 的路径配置完全相同（同轨道、同 `u` 区间、
   * 同伴轨参数），会被审计成「同一份计划」。
   *
   * 同一条曲线同值：G4 与 G5 的路径本来就是同一条，指纹必须相同。
   */
  readonly curveFingerprint: number;
  readonly positionAt: (q: number, out?: Vector3) => Vector3;
  readonly forwardAt: (q: number, out?: Vector3) => Vector3;
  readonly railAt: (q: number, out?: Vector3) => Vector3;
  /**
   * 候选建议的本段基础时长（秒）。只有 G7 给：它的路径长度与金轨弧长
   * 无关，时长必须按**自己**的弧长定，否则长航段会按金轨的 100+u
   * 定时、却只飞 50u，短航段反之。调用方把它喂给计划层
   * `experiment.baseDuration`；省略 = 沿用 `leg.duration`（G2/G4/G5）。
   */
  readonly suggestedDuration?: number;
  /** 候选建议的曲率降速增益（G7 组装 CAMERA-02 方案 A）；省略 = 沿用 tuning。 */
  readonly speedShapingGain?: number;
  /** G8 变速时间表：速度剖面积分出的 raw→q 映射（见 candidateMotionAssembly）。 */
  readonly timeTable?: CandidateTimeTable;
  /** G8 融合窗口建议（raw 比例）。 */
  readonly fusionWindows?: { readonly introEnd: number; readonly outroStart: number };
  /** G8 剖面峰值速度（u/s，量测/测试用）。 */
  readonly peakSpeed?: number;
  /** G10/G11 沿轨路线信息（量测/测试/报告用；其它候选无此字段）。 */
  readonly trackRoute?: G10RouteInfo;
  /**
   * G11 停靠点覆盖：终点是轨道停靠点（双向同一停靠点），不是产品
   * 正/反镜像停靠位。舞台把它传给控制器作 finalPosition，否则
   * 控制器末帧会把镜头对齐回产品停靠位（瞬移）。其它候选无此字段。
   */
  readonly arrivalOverride?: {
    readonly position: Vector3;
    readonly travelDirection: Vector3;
  };
};

/** G10 一次飞行的沿轨路线事实：经过哪些中间站、偏离轨道多少、是否过冲反向。 */
export type G10RouteInfo = {
  /** 沿轨道顺序经过的中间站台 id（不含起点站与目标站）。 */
  readonly intermediateIds: readonly string[];
  /** 主轨段中心线偏离最大值（u；摄像机在轨道中心线上，应 ≈0）。 */
  readonly mainTrackDeviation: number;
  /** 全程中心线偏离最大值（u；含并线/进站段）。 */
  readonly maxTrackDeviation: number;
  /** 可见双轨线的座位偏移（u）：主轨段摄像机到可见线的恒定距离。 */
  readonly seatOffset: number;
  /** 沿轨道方向：+1 访问顺序方向，-1 沿线走回去。 */
  readonly direction: 1 | -1;
  /** 改道反向时是否先减速过冲再沿轨返回。 */
  readonly turnaround: boolean;
  /** 轨道总长（u）。 */
  readonly trackLength: number;
  /** G11 闭环轨道为 true（G10 开放链为 false/缺省）。 */
  readonly closedLoop?: boolean;
  /** G11 目标停靠距离（停靠点到目标星，u）。 */
  readonly dockDistance?: number;
  /** 沿轨道行进的主弧长（u；G11 为较短弧长）。 */
  readonly arcDistance?: number;
};

export type CandidateInput = {
  plan: OrbitPlan;
  leg: OrbitLeg;
  tuning?: CameraTuning;
  /**
   * 出发真实位姿（**必填**，不是停靠位、不是候选自己算的点）。
   *
   * 为什么必填：G4 / G5 的整条样条是从这个点起笔的。给 `null` 就等于
   * 「从金轨段首起步」，而金轨段首与真实位姿在反向航段上可以差一整个
   * 停靠偏移（7 u+）——那会让「q=0 等于出发位姿」变成一句自证的话。
   */
  startPosition: Vector3;
  /**
   * 出发真实朝向（单位向量，可选）。G7 用它决定起飞方向：路径从镜头
   * 正在看的方向自然出发，而不是一上来就横切。省略时退回「朝向终点」。
   */
  startForward?: Vector3;
  /**
   * 抵达构图的视线落点（可选）。G8 用它算抵达朝向并把方向场端点
   * 钉在出发/抵达朝向上，融合窗口不再集中拧头；省略时退回目标星方向。
   */
  endLookAt?: Vector3;
  /**
   * 出发瞬间的真实速度向量（可选，G10 改道用）。
   * 有它时 G10 继承速度：同向继续滑行，反向先沿轨减速过冲再返回，
   * 不瞬间调头；省略 = 从静止出发。
   */
  startVelocity?: Vector3;
};

/** `easeInOutCubic` 的导数峰值：峰值速度 = 平均速度 × 这个数。 */
export const EASE_PEAK_RATE = 3;

const DEFAULT_TUNING = CAMERA_TUNING;

/** G4 控制点间距：6 世界单位（≈ 一个 8 s 航段的中段步长的 100 倍）。 */
const G4_CONTROL_SPACING = 6;
/**
 * G5 的路径间距与 G4 相同。
 *
 * 试过更粗（11 u）：对折返型路径（`wish→encounter`）只有 5–6 个控制点，
 * centripetal Catmull-Rom 会在一个采样点之间把曲线**折回去**
 * （实测切向在 0.076 u 内反转 108°）。G5 的第二个自由度放在**前视方向场**上，
 * 不放在「让路径更粗」上——那样换来的不是平滑，是折角。
 */
const G5_CONTROL_SPACING = G4_CONTROL_SPACING;
/**
 * G5 的前视距离（世界单位）。
 *
 * 7.5 u ≈ 巡航 11.5 u/s 下 0.65 s 的路程：短到仍然「看着前方」，
 * 长到足以把一段弧的转向摊成一条弦，从而比瞬时切向更平。
 */
const G5_LOOK_DISTANCE = 7.5;

/**
 * G5 前视弦相对路径切向的偏离上限（弧度）。
 *
 * 25° 是「提前看向拐点」与「还在看前方」的分界：再大就会在发夹弯上
 * 出现镜头侧着飞甚至倒着看的读数。
 */
const G5_LOOK_MAX_DEVIATION = (25 * Math.PI) / 180;

function clamp01(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return value < 0 ? 0 : value > 1 ? 1 : value;
}

/**
 * 从 G2 路径上按弧长等距抽控制点。
 *
 * 抽点是**沿弧长**而不是沿 q：`q` 是进度，G2 的进度在金轨上是等 u，
 * 而 `‖dR/du‖` 摆动 107%（§5-②），沿 q 抽会把采样噪声原样带进样条。
 */
function sampleStations(
  sampler: OrbitSampler,
  leg: OrbitLeg,
  spacing: number,
  startPosition: Vector3,
): { points: Vector3[]; rail: Vector3[] } {
  const grain = 512;
  const positions: Vector3[] = [];
  const rails: Vector3[] = [];
  const lengths: number[] = [0];

  for (let index = 0; index <= grain; index += 1) {
    const q = index / grain;
    const sample = sampler.sample(leg, q);
    positions.push(sample.position.clone());
    rails.push(sample.rail.clone());
    if (index > 0) {
      lengths.push(lengths[index - 1]! + positions[index]!.distanceTo(positions[index - 1]!));
    }
  }
  const total = lengths[lengths.length - 1] ?? 0;
  const count = Math.max(2, Math.ceil(total / Math.max(0.5, spacing)));
  const points: Vector3[] = [];
  const railPoints: Vector3[] = [];

  for (let k = 0; k <= count; k += 1) {
    const target = (k / count) * total;
    let index = 0;
    while (index < lengths.length - 2 && lengths[index + 1]! < target) index += 1;
    const span = lengths[index + 1]! - lengths[index]!;
    const local = span > 1e-9 ? (target - lengths[index]!) / span : 0;
    points.push(positions[index]!.clone().lerp(positions[index + 1]!, local));
    railPoints.push(rails[index]!.clone().lerp(rails[index + 1]!, local));
  }

  // 端点契约：首尾控制点严格取自**调用方给的真实出发位姿**与产品自己的抵达构图。
  points[0] = startPosition.clone();
  points[points.length - 1] = sampler.arrivalFrame(leg)?.position.clone() ?? points[points.length - 1]!;

  return { points, rail: railPoints };
}

/** 用虚拟控制点把切向钉在端点方向上，然后建一条 centripetal Catmull-Rom。 */
function buildPinnedCurve(points: Vector3[], head: Vector3 | null, tail: Vector3 | null): CatmullRomCurve3 {
  const list: Vector3[] = [];
  const span = points[0]!.distanceTo(points[points.length - 1]!);
  const pin = Math.max(0.5, Math.min(6, span * 0.15));

  if (head) list.push(points[0]!.clone().addScaledVector(head, -pin));
  list.push(...points.map((point) => point.clone()));
  if (tail) list.push(points[points.length - 1]!.clone().addScaledVector(tail, pin));

  const curve = new CatmullRomCurve3(list, false, 'centripetal', 0.5);
  curve.arcLengthDivisions = 2048;
  curve.updateArcLengths();
  return curve;
}

type BuiltPath = {
  curve: CatmullRomCurve3;
  table: ArcTable;
  /** 把「含虚拟端点的曲线参数」映射回「真实段 [qStart, qEnd] 上的 q」。 */
  qStart: number;
  qEnd: number;
  curveLength: number;
};

function buildPath(
  points: Vector3[],
  head: Vector3 | null,
  tail: Vector3 | null,
): BuiltPath {
  const curve = buildPinnedCurve(points, head, tail);
  const table = buildArcTable(curve, { cells: 4096 });

  // 首尾真实控制点在整个曲线弧长上的位置：虚拟段不算进 q。
  const totalPoints = points.length + (head ? 1 : 0) + (tail ? 1 : 0);
  const firstReal = head ? 1 : 0;
  const lastReal = (head ? 1 : 0) + points.length - 1;
  const sFirst = arcOfControlPoint(table, firstReal, totalPoints);
  const sLast = arcOfControlPoint(table, lastReal, totalPoints);

  const qStart = sFirst / table.total;
  const qEnd = sLast / table.total;

  return { curve, table, qStart, qEnd, curveLength: table.total };
}

/** 控制点 index 在曲线弧长上的位置（index 是「含虚拟端点」的下标）。 */
function arcOfControlPoint(table: ArcTable, index: number, totalPoints: number): number {
  const t = totalPoints > 1 ? index / (totalPoints - 1) : 0;
  // CatmullRomCurve3 的 getPoint(t) 在 t = i/(n-1) 处正好落在第 i 个控制点。
  return cumulativeArcAt(table, t);
}

/** 曲线参数 t 处的累计弧长（在弧长表上二分）。 */
function cumulativeArcAt(table: ArcTable, t: number): number {
  const { ts, ss } = table;
  const clamped = Math.min(1, Math.max(0, t));
  let low = 0;
  let high = ts.length - 1;
  while (low < high - 1) {
    const mid = (low + high) >> 1;
    if (ts[mid]! < clamped) low = mid;
    else high = mid;
  }
  const span = ts[high]! - ts[low]!;
  const local = span > 1e-12 ? (clamped - ts[low]!) / span : 0;
  return ss[low]! + (ss[high]! - ss[low]!) * local;
}

/**
 * 建一个镜头路径候选。
 *
 * 返回的对象是**纯空间函数**：`positionAt` / `forwardAt` / `railAt` 只依赖
 * 入参几何，不读时钟、不读上一帧、不含速度。
 */
export function createPathCandidate(id: PathCandidateId, input: CandidateInput): CameraPathCandidate {
  const tuning = input.tuning ?? DEFAULT_TUNING;
  const sampler = new OrbitSampler(input.plan, tuning);
  const leg = input.leg;
  const startPosition = input.startPosition.clone();
  const arrival = sampler.arrivalFrame(leg);

  // —— G2：现状（金轨 + 伴轨偏移；前视 = 瞬时前进方向）——
  if (id === 'G2') {
    let arcLength = 0;
    let railDeviation = 0;
    const grain = 1024;
    let previous: Vector3 | null = null;
    for (let index = 0; index <= grain; index += 1) {
      const sample = sampler.sample(leg, index / grain);
      const position = sample.position.clone();
      railDeviation = Math.max(railDeviation, position.distanceTo(sample.rail));
      if (previous) arcLength += position.distanceTo(previous);
      previous = position;
    }

    const tangentAtQ = (q: number): Vector3 => {
      const sample = sampler.sample(leg, q);
      const tangent = sample.tangent.clone();
      if (leg.kind === 'rail' && leg.backward) tangent.negate();
      return tangent.normalize();
    };
    const endpoints: CandidateEndpoints = {
      startPosition: sampler.sample(leg, 0).position.clone(),
      endPosition: arrival ? arrival.position.clone() : sampler.sample(leg, 1).position.clone(),
      startSource: 'path-native',
      startTangent: tangentAtQ(0),
      endTangent: tangentAtQ(1),
      orientationSource: 'controller-fusion',
    };

    const positionAt = (q: number, out = new Vector3()): Vector3 =>
      out.copy(sampler.sample(leg, clamp01(q)).position);
    return {
      meta: {
        id,
        label: 'G2 连续伴轨（对照）',
        pathPolicy: 'rail+companion',
        forwardPolicy: 'instant-tangent',
        controlSpacing: 0,
        note: '现状基线：位置 = 金轨点 + 伴轨偏移，前视 = 瞬时切向。',
      },
      arcLength,
      maxRailDeviation: railDeviation,
      endpoints,
      curveFingerprint: fingerprintPath(positionAt),
      positionAt,
      forwardAt: (q, out = new Vector3()) => {
        const sample = sampler.sample(leg, clamp01(q));
        return out.copy(sample.tangent).multiplyScalar(leg.kind === 'rail' && leg.backward ? -1 : 1).normalize();
      },
      railAt: (q, out = new Vector3()) => out.copy(sampler.sample(leg, clamp01(q)).rail),
    } satisfies CameraPathCandidate;
  }

  // —— G7：独立电影式路径（不采样金轨）——
  if (id === 'G7') {
    return createG7Candidate(input, sampler, leg, startPosition, arrival);
  }

  // —— G8：外圈转弯 + 变速剖面（Lab 实验候选，默认仍 G7）——
  if (id === 'G8') {
    return createG8Candidate(input, sampler, leg, startPosition, arrival);
  }

  // —— G9：全程外圈弧 + 边飞边转（Lab 实验候选，默认仍 G7，G8 v1 保留对照）——
  if (id === 'G9') {
    return createG9Candidate(input, sampler, leg, startPosition, arrival);
  }

  // —— G12：新摄影机核心（Lab 实验候选，默认仍 G7）——
  // 候选对象只暴露新核心路线几何（俯视图/量测/端点契约）；真正的
  // 时间剖面与观察方向由 CameraCoreController 执行，舞台对 G12
  // 绕开旧 CameraMotion 组装，不给 suggestedDuration/timeTable。
  if (id === 'G12' || id === 'G13' || id === 'G14' || id === 'G15' || id === 'G16' || id === 'G17' || id === 'G18' || id === 'G19' || id === 'G20' || id === 'G21') {
    return createG12Candidate(input, sampler, leg, startPosition, id);
  }

  // —— G10/G11：轨道候选（Lab 实验候选，默认仍 G7）——
  if (id === 'G10' || id === 'G11') {
    return createTrackCandidate(id, input, sampler, leg, startPosition, arrival);
  }

  // 控制点间距是**空间尺度**，不是路径长度的比例：短航段上也要能看见「圆过去」，
  // 否则一条 22 u 的段会被 11 u 间距压成直线（那就是「取消伴轨」，不是平滑）。
  const baseSpacing = id === 'G4' ? G4_CONTROL_SPACING : G5_CONTROL_SPACING;
  const rawPoints = sampleStations(sampler, leg, baseSpacing, startPosition);
  const rawLength = rawPoints.points.reduce(
    (sum, point, index) => (index === 0 ? 0 : sum + point.distanceTo(rawPoints.points[index - 1]!)),
    0,
  );
  const spacing = Math.min(baseSpacing, Math.max(2.5, rawLength / 4));
  const { points } = spacing < baseSpacing
    ? sampleStations(sampler, leg, spacing, startPosition)
    : rawPoints;
  // 端点朝向**不插虚拟控制点**：虚拟点会在端点附近造出一个新的锐弯
  // （实测 L07 的转向密度因此从 3 跳到 21 rad/u）。样条穿过首尾真实控制点
  // 就已经保证位置精确；朝向由控制器在出发 / 抵达窗口里收敛，不属于路径。
  //
  // 这也意味着**没有** `startForward` / `endForward` 入参：那会是一个
  // 「听起来像契约、实际没人实现」的假接口（复审 R2-REVIEW-FIX §3 点名）。
  const path = buildPath(points, null, null);

  // 前视方向场：G4 用路径切向；G5 用**前视弦**——朝路径前方 7.5 世界单位的一点看。
  //
  // 为什么不用「平滑切向向量」：对一条转过 180° 的路径做向量平均，和会趋近零，
  // 归一化之后方向随机（实测出现过前视与切向差 178° 的读数，等于倒着看）。
  // 前视弦没有这个毛病：`P(q + d) − P(q)` 在 d > 0 时恒不为零，连续、单调、
  // 天然平滑——它把一段弧的转向摊到整段弦上，这正是真实运镜里的「看前方」。
  //
  // 它**不等于**瞬时切向：急弯处弦会切到弯内侧，镜头提前一点点看向拐过去的方向。
  // 这就是 G5 相对 G4 多出来的那一个自由度，也是「允许偏离去星轨切向」的含义。

  const toWorldQ = (q: number): number => mapQ(path, clamp01(q));
  // 前视距离换算成 q 的增量（路径弧长是 `path.qEnd - path.qStart` 那一段）。
  const pathSpan = Math.max(1e-6, path.curveLength * (path.qEnd - path.qStart));
  const lookQ = id === 'G5' ? Math.min(0.25, G5_LOOK_DISTANCE / pathSpan) : 0;

  let railDeviation = 0;
  const grain = 1024;
  const scratch = new Vector3();
  for (let index = 0; index <= grain; index += 1) {
    const q = index / grain;
    pointAtArc(path.curve, path.table, toWorldQ(q), scratch);
    const rail = sampler.sample(leg, clamp01(q)).rail;
    railDeviation = Math.max(railDeviation, scratch.distanceTo(rail));
  }

  const forwardAt = (q: number, out = new Vector3()): Vector3 => {
    // 样条是**沿 q 建的**，它的切向已经是前进方向：反向航段在这里**不再取负**。
    // （G2 的 `sample.tangent` 是沿 +u 的金轨切向，所以那边必须取负。）
    const clamped = clamp01(q);
    const tangent = tangentAtArc(path.curve, path.table, toWorldQ(clamped), out);
    if (lookQ <= 0) return tangent;

    // G5：看向路径前方 `G5_LOOK_DISTANCE` 处的一点。
    //
    // 发夹弯上「前方 7.5 u」在空间上可能落在身后（实测弦与切向差 160°，
    // 等于倒着看）。所以前视距离**按偏离上限收缩**：弦与切向的夹角一旦超过
    // `G5_LOOK_MAX_DEVIATION`，就把距离减半再试。这样方向场的天花板是显式的，
    // 而不是「看运气」。
    const here = pointAtArc(path.curve, path.table, toWorldQ(clamped), new Vector3());
    const ahead = pointAtArc(
      path.curve,
      path.table,
      toWorldQ(Math.min(1, clamped + lookQ)),
      new Vector3(),
    );
    const chord = ahead.sub(here);
    const chordLength = chord.length();

    // ① 弦长权值：发夹弯上「前方 7.5 u」可能落回身后，弦长会趋近 0。
    //    用 `min(1, len / 0.5)` 连续地退回切向——**不能**写 `if (len < eps) return tangent`，
    //    那是一个开关，实测在 L20 上造出 28.6 rad/u 的方向跳变。
    const lengthWeight = Math.min(1, chordLength / 0.5);
    const raw = chordLength > 1e-9
      ? tangent.clone().lerp(chord.divideScalar(chordLength), lengthWeight).normalize()
      : tangent.clone();

    // ② 偏离上限：`w = min(1, cap / θ)` 是 θ 的连续函数，所以这里既把前视钉在
    //    25° 的锥内，又不会在阈值处跳变。
    const theta = raw.angleTo(tangent);
    if (theta <= G5_LOOK_MAX_DEVIATION) return out.copy(raw);
    const weight = G5_LOOK_MAX_DEVIATION / Math.max(theta, 1e-9);
    return out.copy(tangent).lerp(raw, weight).normalize();
  };

  const positionAtQ = (q: number, out = new Vector3()): Vector3 =>
    pointAtArc(path.curve, path.table, toWorldQ(q), out);
  const pathTangentAt = (q: number): Vector3 => {
    const step = 1e-4;
    const clamped = clamp01(q);
    const behind = positionAtQ(Math.max(0, clamped - step), new Vector3());
    const ahead = positionAtQ(Math.min(1, clamped + step), new Vector3());
    const tangent = ahead.sub(behind);
    if (tangent.lengthSq() < 1e-18) return new Vector3(0, 0, -1);
    return tangent.normalize();
  };
  const endpoints: CandidateEndpoints = {
    startPosition: startPosition.clone(),
    endPosition: arrival ? arrival.position.clone() : positionAtQ(1, new Vector3()),
    startSource: 'caller',
    startTangent: pathTangentAt(0),
    endTangent: pathTangentAt(1),
    orientationSource: 'controller-fusion',
  };

  return {
    meta: {
      id,
      label: id === 'G4' ? 'G4 等弧长样条（星轨不变）' : 'G5 样条 + 前视弦',
      pathPolicy: `spline(${spacing.toFixed(1)}u)`,
      forwardPolicy: id === 'G4' ? 'path-tangent' : 'look-field',
      controlSpacing: spacing,
      note:
        id === 'G4'
          ? '在 G2 采样点上重建等弧长样条：路径连续过渡，可见星轨一点不动，前视 = 样条切向。'
          : `路径更平（控制点 ${spacing.toFixed(1)}u），前视看向前方 ${G5_LOOK_DISTANCE}u 的点，允许偏离瞬时切向。`,
    },
    arcLength: path.curveLength * (path.qEnd - path.qStart),
    maxRailDeviation: railDeviation,
    endpoints,
    curveFingerprint: fingerprintPath(positionAtQ),
    positionAt: positionAtQ,
    forwardAt,
    railAt: (q, out = new Vector3()) => out.copy(sampler.sample(leg, clamp01(q)).rail),
  } satisfies CameraPathCandidate;
}

/**
 * G7 · 独立电影式摄影机路径（M01 摄影机穿越独立重构候选）。
 *
 * ## 与 G2/G4/G5 的根本区别
 *
 * G4/G5 的控制点是从 G2（金轨 + 伴轨偏移）上按弧长抽的，所以它们只是
 * 把金轨的折返低通了一遍，形状仍由洗牌访问顺序决定，时长仍按金轨弧长。
 * G7 **不采样金轨**：它只用三个真实量设计一条新弧线——
 *
 * 1. 出发真实位姿与朝向（起飞连续，不横切、不瞬移）；
 * 2. 目标星的抵达构图（`arrivalFrame`，端点契约与旧候选一致）；
 * 3. 金轨中点只用来决定「往哪一侧弯」，让弧线与可见星轨保持视觉呼应，
 *    但不被它的折角绑架。中间星辰不强制停靠、不强制经过。
 *
 * ## 三个系统在 G7 里的分工
 *
 * - A 可见星轨：完全不动，`railAt` 仍逐点读金轨（偏离可量测）；
 * - B 路径：一条 centripetal Catmull-Rom，控制点 = 出发点、起飞点
 *   （沿出发朝向）、两个带横移+抬升的弧中点、进近点（沿抵达方向）、
 *   抵达点。横移/抬升随航程缩放并封顶，总转向被几何本身压小，
 *   不需要靠限速器硬扛；
 * - C 观察方向：前视弦（看前方约 6u）随进度平滑让位给「看向目标星」，
 *   转弯前已经在看拐过去的方向，接近时视觉重心自然落到星上。
 *
 * ## 时间组装（G7 与旧候选的第二处区别）
 *
 * 路径变短之后若仍按金轨弧长定时，速度会被压得忽快忽慢。所以 G7
 * 同时给出 `suggestedDuration`（按自身弧长、目标均速随航程缓增，
 * 峰值速度 ≈ 3×均速仍在舒适区）与 `speedShapingGain`（组装
 * CAMERA-02 已证明有效但一直默认关闭的曲率降速）。调用方把两者
 * 喂给计划层。G7 已是正式默认（`DEFAULT_PATH_CANDIDATE_ID`），
 * 组装口径由 `candidateMotionAssembly` 单一事实源给出，正式与 Lab 共用。
 */
function createG7Candidate(
  input: CandidateInput,
  sampler: OrbitSampler,
  leg: OrbitLeg,
  startPosition: Vector3,
  arrival: ReturnType<OrbitSampler['arrivalFrame']>,
): CameraPathCandidate {
  const endPosition = arrival ? arrival.position.clone() : sampler.sample(leg, 1).position.clone();
  const targetStar = arrival ? arrival.railPoint.clone() : endPosition.clone();
  const travelDirection = arrival
    ? arrival.travelDirection.clone().normalize()
    : endPosition.clone().sub(startPosition).normalize();

  const chord = endPosition.clone().sub(startPosition);
  const distance = Math.max(1e-6, chord.length());
  const toEnd = chord.clone().divideScalar(distance);
  const up = new Vector3(0, 1, 0);

  // 起飞方向：出发朝向与「朝向终点」的加权混合。朝向与终点夹角越大，
  // 越不信任出发朝向（避免为了顺着旧朝向先绕一个大圈）；夹角小时
  // 几乎沿当前视线起飞，起飞即连续。
  const startForward = input.startForward?.clone().normalize() ?? toEnd.clone();
  const facing = startForward.dot(toEnd);
  const forwardWeight = Math.min(0.7, Math.max(0, (facing + 0.25) / 1.25) * 0.7);
  const departDirection = toEnd
    .clone()
    .lerp(startForward, forwardWeight)
    .normalize();
  // 进近方向：抵达方向与弦方向夹角过大时向弦方向收敛，避免进近点
  // 落到终点身后造出折返；最终姿态仍由控制器 outro 融合收敛。
  const approachDirection = toEnd
    .clone()
    .lerp(travelDirection, travelDirection.dot(toEnd) > 0.2 ? 0.85 : 0.35)
    .normalize();

  // 横移方向：垂直于弦、指向金轨中点所在的一侧（与星轨呼应但不贴合）。
  const railMid = sampler.sample(leg, 0.5).rail.clone();
  const midPoint = startPosition.clone().lerp(endPosition, 0.5);
  let side = new Vector3().crossVectors(toEnd, up);
  if (side.lengthSq() < 1e-6) side = new Vector3(1, 0, 0);
  side.normalize();
  if (railMid.clone().sub(midPoint).dot(side) < 0) side.negate();

  // 横移/抬升保持克制：第一版用两个弧中点 + 大横移，实测切向 S 形摆动、
  // 前视总转角 200°+。单段三次 Bezier 的切向转向单调得多，弧线感靠
  // 两个手柄的横移/抬升就够了。
  const bow = Math.min(5, distance * 0.1);
  const lift = Math.min(3.5, distance * 0.07);
  // 起飞/进近手柄长度严格按航程缩放：短航段（起终点只差几 u）若还用
  // 固定下限，手柄会比航程还长，曲线必然绕圈（实测反向相邻段绕出 390°）。
  const departLength = Math.min(13, distance * 0.32);
  const approachLength = Math.min(15, distance * 0.34);

  const handleStart = startPosition
    .clone()
    .addScaledVector(departDirection, departLength)
    .addScaledVector(side, bow * 0.4)
    .addScaledVector(up, lift * 0.55);
  const handleEnd = endPosition
    .clone()
    .addScaledVector(approachDirection, -approachLength)
    .addScaledVector(side, bow * 0.4)
    .addScaledVector(up, lift * 0.55 + Math.min(1, distance * 0.02));

  // 抵达侧不一致（直达方向与抵达构图的 travelDirection 近乎相反）时，
  // 单段 Bezier 可能在末段被迫掉头，绕目标星的进近弧则可能绕远路：
  // 全量 42 腿量测显示，固定往金轨中点一侧绕星会让 18 条航段切向
  // 总转角冲到 255–590°（绕星大半圈），这正是残余的「乱飞」来源。
  // 因此不再二选一写死，而是把三条候选曲线都建出来打分选最优：
  // 直达 Bezier、左绕进近弧、右绕进近弧。评分 = 弧长 + 转向惩罚
  // （切向总转角 × 22u/rad）+ 端点切向惩罚（起飞偏离出发朝向、
  // 进近偏离抵达方向各 × 30u/rad）。哪条真实几何更温和就飞哪条，
  // 端点契约三条都严格满足。
  const arrivalMismatch = travelDirection.dot(toEnd) < 0.3 && distance >= 14;
  const orbitRadius = 10.5;
  const arrivalOffsetDirection = endPosition.clone().sub(targetStar).normalize();
  const orbitCurve = (orbitSide: Vector3) => {
    const orbitDiagonal = orbitSide.clone().add(arrivalOffsetDirection).normalize();
    return new CatmullRomCurve3(
      [
        startPosition.clone(),
        handleStart.clone(),
        startPosition
          .clone()
          .lerp(endPosition, 0.45)
          .addScaledVector(orbitSide, bow * 0.7)
          .addScaledVector(up, lift),
        targetStar.clone().addScaledVector(orbitSide, orbitRadius).addScaledVector(up, 1.8),
        targetStar.clone().addScaledVector(orbitDiagonal, orbitRadius).addScaledVector(up, 1.2),
        endPosition
          .clone()
          .addScaledVector(travelDirection, -Math.min(11, distance * 0.22))
          .addScaledVector(up, 0.6),
        endPosition.clone(),
      ],
      false,
      'centripetal',
      0.5,
    );
  };
  const bezierCurve = () =>
    new CubicBezierCurve3(
      startPosition.clone(),
      handleStart.clone(),
      handleEnd.clone(),
      endPosition.clone(),
    );
  const scoreCurve = (candidateCurve: CatmullRomCurve3 | CubicBezierCurve3) => {
    candidateCurve.arcLengthDivisions = 1024;
    candidateCurve.updateArcLengths();
    const candidateTable = buildArcTable(candidateCurve, { cells: 1024 });
    const samples = 360;
    let previousTangent: Vector3 | null = null;
    let tangentTurn = 0;
    let firstTangent: Vector3 | null = null;
    let lastTangent: Vector3 | null = null;
    for (let index = 0; index <= samples; index += 1) {
      const tangent = tangentAtArc(candidateCurve, candidateTable, index / samples, new Vector3());
      if (tangent.lengthSq() < 1e-12) continue;
      tangent.normalize();
      firstTangent ??= tangent.clone();
      lastTangent = tangent.clone();
      if (previousTangent) tangentTurn += tangent.angleTo(previousTangent);
      previousTangent = tangent;
    }
    const startPenalty = firstTangent ? firstTangent.angleTo(startForward) : Math.PI;
    const endPenalty = lastTangent ? lastTangent.angleTo(travelDirection) : Math.PI;
    return {
      curve: candidateCurve,
      score: candidateTable.total + tangentTurn * 22 + (startPenalty + endPenalty) * 30,
    };
  };
  const curveOptions = arrivalMismatch
    ? [bezierCurve(), orbitCurve(side), orbitCurve(side.clone().negate())]
    : [bezierCurve()];
  const curve = curveOptions
    .map(scoreCurve)
    .sort((a, b) => a.score - b.score)[0]!.curve;
  curve.arcLengthDivisions = 2048;
  curve.updateArcLengths();
  const table = buildArcTable(curve, { cells: 4096 });
  const arcLength = table.total;

  const positionAtQ = (q: number, out = new Vector3()): Vector3 =>
    pointAtArc(curve, table, clamp01(q), out);

  let railDeviation = 0;
  const scratch = new Vector3();
  for (let index = 0; index <= 512; index += 1) {
    const q = index / 512;
    positionAtQ(q, scratch);
    railDeviation = Math.max(railDeviation, scratch.distanceTo(sampler.sample(leg, q).rail));
  }

  const lookDistance = Math.min(7, Math.max(2.5, arcLength * 0.18));
  const maxDeviation = (30 * Math.PI) / 180;
  const forwardAt = (q: number, out = new Vector3()): Vector3 => {
    const clamped = clamp01(q);
    const tangent = tangentAtArc(curve, table, clamped, new Vector3());
    const here = positionAtQ(clamped, new Vector3());
    const aheadQ = Math.min(1, clamped + lookDistance / Math.max(1e-6, arcLength));
    const chordAhead = positionAtQ(aheadQ, new Vector3()).sub(here);
    let base = tangent.clone();
    if (chordAhead.lengthSq() > 1e-9) {
      const raw = chordAhead.normalize();
      const theta = raw.angleTo(tangent);
      base = theta <= maxDeviation
        ? raw
        : tangent.clone().lerp(raw, maxDeviation / Math.max(theta, 1e-9)).normalize();
    }
    // 目标吸引：视觉重心从巡航中段起平滑移向目标星，抵达时正好看着它。
    // 窗口拉宽是为了不把转向压在最后三成路程里（实测会形成角速度尖峰）。
    const toTarget = targetStar.clone().sub(here);
    if (toTarget.lengthSq() > 1e-9) {
      const t = Math.min(1, Math.max(0, (clamped - 0.3) / 0.65));
      const weight = t * t * (3 - 2 * t) * 0.75;
      base.lerp(toTarget.normalize(), weight).normalize();
    }
    return out.copy(base);
  };

  // 前视方向场再做一层 q 域低通：原始方向（切向/前视弦/目标吸引三者
  // 混合）在局部仍可能转得比限速快，需求尖峰会变成航向滞后。预采样
  // 256 点做三角窗平均，方向场本身先平滑，控制器只负责执行。
  const fieldSamples: Vector3[] = [];
  const fieldCount = 256;
  const rawField: Vector3[] = [];
  for (let index = 0; index <= fieldCount; index += 1) {
    rawField.push(forwardAt(index / fieldCount, new Vector3()));
  }
  const fieldWindow = 44;
  for (let index = 0; index <= fieldCount; index += 1) {
    const sum = new Vector3();
    for (let offset = -fieldWindow; offset <= fieldWindow; offset += 1) {
      const at = Math.min(fieldCount, Math.max(0, index + offset));
      const weight = 1 - Math.abs(offset) / (fieldWindow + 1);
      sum.addScaledVector(rawField[at]!, weight);
    }
    fieldSamples.push(sum.lengthSq() > 1e-12 ? sum.normalize() : rawField[index]!.clone());
  }
  const smoothedForwardAt = (q: number, out = new Vector3()): Vector3 => {
    const scaled = clamp01(q) * fieldCount;
    const low = Math.floor(scaled);
    const high = Math.min(fieldCount, low + 1);
    return out
      .copy(fieldSamples[low]!)
      .lerp(fieldSamples[high]!, scaled - low)
      .normalize();
  };

  const pathTangentAt = (q: number): Vector3 => {
    const step = 1e-4;
    const clamped = clamp01(q);
    const behind = positionAtQ(Math.max(0, clamped - step), new Vector3());
    const ahead = positionAtQ(Math.min(1, clamped + step), new Vector3());
    const tangent = ahead.sub(behind);
    return tangent.lengthSq() < 1e-18 ? toEnd.clone() : tangent.normalize();
  };

  // 时长按自身弧长：目标均速随航程缓增（长航段巡航更快但不极端），
  // easeInOutCubic 峰值 = 3×均速，约 21–31 u/s。
  // 同时按前视方向场总转角给时长下限：全量 42 腿量测显示，短而
  // 转身多的航段（如 wish→eternity，弧长 7u 但方向场转 103°）只按
  // 弧长定时会让交付角速度整段贴 95°/s 上限。按 24°/s 的平均
  // 转向预算定时，峰值留给曲率降速与融合窗口吸收。
  let fieldTurn = 0;
  for (let index = 1; index < fieldSamples.length; index += 1) {
    fieldTurn += fieldSamples[index]!.angleTo(fieldSamples[index - 1]!);
  }
  const turnDuration = ((fieldTurn * 180) / Math.PI) / 24;
  const meanSpeed = Math.min(11, Math.max(6.2, 6 + arcLength * 0.05));
  const suggestedDuration = Math.min(
    10,
    Math.max(2.6, arcLength / meanSpeed, turnDuration),
  );

  return {
    meta: {
      id: 'G7',
      label: 'G7 电影式独立路径',
      pathPolicy: 'cinematic-spline',
      forwardPolicy: 'look-field',
      controlSpacing: 0,
      note: '不采样金轨：起飞顺出发朝向、弧线横移抬升、进近对齐抵达构图；时长按自身弧长并组装曲率降速。',
    },
    arcLength,
    maxRailDeviation: railDeviation,
    endpoints: {
      startPosition: startPosition.clone(),
      endPosition: endPosition.clone(),
      startSource: 'caller',
      startTangent: pathTangentAt(0),
      endTangent: pathTangentAt(1),
      orientationSource: 'controller-fusion',
    },
    curveFingerprint: fingerprintPath(positionAtQ),
    positionAt: positionAtQ,
    forwardAt: smoothedForwardAt,
    railAt: (q, out = new Vector3()) => out.copy(sampler.sample(leg, clamp01(q)).rail),
    suggestedDuration,
    speedShapingGain: 4.5,
  } satisfies CameraPathCandidate;
}


/**
 * G8 · 外圈转弯 + 变速运动（Lab 实验候选，正式默认仍 G7）。
 *
 * 针对鱼玖真机反馈（距离近时像在等、视角有时突然硬移、总时长偏长、
 * 整体太慢）与明确要求（变速运动、转弯在外圈拐）：
 *
 * 1. **外圈路径**：控制点向弦外侧膨出（bow 随航程与总转角放大），
 *    短航段也走一条外圈小弧，把转身摊到移动中完成，不原地拧；
 *    左右两侧 × 两种膨出量打分选优（弧长 + 切向转角 + 端点切向偏离
 *    + 离星太近惩罚），不固定绕一侧。
 * 2. **变速剖面**：速度由距离与曲率决定——巡航速度随弧长缓增，
 *    曲率限速 `v ≤ min(sqrt(aLat/κ), ωTangent/κ)`，加速度受限的
 *    前后向梯形剖面；`suggestedDuration` 是剖面积分，时间表随候选
 *    交给计划层，组装上限贴住建议值，绕开转身预算顶时长。
 * 3. **观察方向**：方向场端点严格钉在出发/抵达朝向，主体按
 *    **时间**均匀转头（slerp 参数 = 时间比例），中段轻微被路径
 *    前方/目标星吸引（偏离上限 35°、权重正弦包络、端点为零）。
 *    融合窗口只做小收尾，旋转不集中在 intro/outro。
 */
function createG8Candidate(
  input: CandidateInput,
  sampler: OrbitSampler,
  leg: OrbitLeg,
  startPosition: Vector3,
  arrival: ReturnType<OrbitSampler['arrivalFrame']>,
): CameraPathCandidate {
  const endPosition = arrival ? arrival.position.clone() : sampler.sample(leg, 1).position.clone();
  const targetStar = arrival ? arrival.railPoint.clone() : endPosition.clone();
  const chord = endPosition.clone().sub(startPosition);
  const distance = Math.max(1e-6, chord.length());
  const toEnd = chord.clone().divideScalar(distance);
  const up = new Vector3(0, 1, 0);
  const startForward = input.startForward?.clone().normalize() ?? toEnd.clone();
  const endForward = input.endLookAt
    ? input.endLookAt.clone().sub(endPosition).normalize()
    : targetStar.clone().sub(endPosition).normalize();
  const totalTurn = startForward.angleTo(endForward);
  const fromStar = startPosition.clone().addScaledVector(startForward, 7.2);

  let sideBase = new Vector3().crossVectors(toEnd, up);
  if (sideBase.lengthSq() < 1e-6) sideBase = new Vector3(1, 0, 0);
  sideBase.normalize();

  // 膨出量：航程越大外圈越宽；总转角越大（短航段大转身）越需要
  // 一条真正的外圈小弧把转身摊开，而不是贴着弦原地拧。
  const bowBase = Math.min(6.5, Math.max(3, distance * 0.085, totalTurn * 1.7));
  const lift = Math.min(4, Math.max(1.2, distance * 0.06));
  const departLength = Math.min(15, Math.max(3, distance * 0.34, totalTurn * 1.5));
  const approachLength = Math.min(15, Math.max(3, distance * 0.34));
  const facing = startForward.dot(toEnd);
  const departDirection = toEnd
    .clone()
    .lerp(startForward, Math.min(0.6, Math.max(0.2, (facing + 1) / 2.5)))
    .normalize();
  const approachDirection = toEnd.clone().lerp(endForward, 0.45).normalize();

  const buildCurve = (sideSign: number, bowScale: number) => {
    const side = sideBase.clone().multiplyScalar(sideSign);
    const bow = bowBase * bowScale;
    const curve = new CatmullRomCurve3(
      [
        startPosition.clone(),
        startPosition
          .clone()
          .addScaledVector(departDirection, departLength * 0.6)
          .addScaledVector(side, bow * 0.15)
          .addScaledVector(up, lift * 0.4),
        startPosition
          .clone()
          .lerp(endPosition, 0.5)
          .addScaledVector(side, bow)
          .addScaledVector(up, lift),
        endPosition
          .clone()
          .addScaledVector(approachDirection, -approachLength * 0.6)
          .addScaledVector(side, bow * 0.15)
          .addScaledVector(up, lift * 0.4),
        endPosition.clone(),
      ],
      false,
      'centripetal',
      0.5,
    );
    curve.arcLengthDivisions = 2048;
    curve.updateArcLengths();
    return curve;
  };

  const scoreCurve = (candidateCurve: CatmullRomCurve3) => {
    const candidateTable = buildArcTable(candidateCurve, { cells: 1024 });
    const samples = 360;
    let previousTangent: Vector3 | null = null;
    let tangentTurn = 0;
    let firstTangent: Vector3 | null = null;
    let lastTangent: Vector3 | null = null;
    let minStarDistance = Number.POSITIVE_INFINITY;
    for (let index = 0; index <= samples; index += 1) {
      const q = index / samples;
      const tangent = tangentAtArc(candidateCurve, candidateTable, q, new Vector3());
      if (tangent.lengthSq() > 1e-12) {
        tangent.normalize();
        firstTangent ??= tangent.clone();
        lastTangent = tangent.clone();
        if (previousTangent) tangentTurn += tangent.angleTo(previousTangent);
        previousTangent = tangent;
      }
      const point = pointAtArc(candidateCurve, candidateTable, q, new Vector3());
      minStarDistance = Math.min(
        minStarDistance,
        point.distanceTo(targetStar),
        point.distanceTo(fromStar),
      );
    }
    const startPenalty = firstTangent ? firstTangent.angleTo(startForward) : Math.PI;
    const endPenalty = lastTangent ? lastTangent.angleTo(endForward) : Math.PI;
    const proximityPenalty = Math.max(0, 5.5 - minStarDistance) * 6;
    return {
      curve: candidateCurve,
      score:
        candidateTable.total +
        tangentTurn * 32 +
        (startPenalty + endPenalty) * 10 +
        proximityPenalty,
    };
  };

  const curve = [1, -1]
    .flatMap((sign) => [0.55, 0.9].map((scale) => buildCurve(sign, scale)))
    .map(scoreCurve)
    .sort((a, b) => a.score - b.score)[0]!.curve;
  const table = buildArcTable(curve, { cells: 4096 });
  const arcLength = table.total;
  const positionAtQ = (q: number, out = new Vector3()): Vector3 =>
    pointAtArc(curve, table, clamp01(q), out);

  // —— 变速剖面：曲率限速 + 加速度受限梯形，前后向各扫一遍 ——
  const profileSamples = 512;
  const ds = arcLength / profileSamples;
  const tangents: Vector3[] = [];
  for (let index = 0; index <= profileSamples; index += 1) {
    tangents.push(tangentAtArc(curve, table, index / profileSamples, new Vector3()).normalize());
  }
  const curvature = new Float64Array(profileSamples + 1);
  for (let index = 0; index <= profileSamples; index += 1) {
    const low = Math.max(0, index - 4);
    const high = Math.min(profileSamples, index + 4);
    curvature[index] =
      tangents[low]!.angleTo(tangents[high]!) / Math.max(1e-9, (high - low) * ds);
  }
  const cruiseSpeed = Math.min(22, Math.max(15, 13 + arcLength * 0.17));
  const maxAccel = 11;
  const maxLateralAccel = 16;
  const maxTangentRate = 0.95;
  const speedLimit = new Float64Array(profileSamples + 1);
  for (let index = 0; index <= profileSamples; index += 1) {
    const kappa = Math.max(curvature[index]!, 1e-6);
    speedLimit[index] = Math.max(
      3.5,
      Math.min(cruiseSpeed, Math.sqrt(maxLateralAccel / kappa), maxTangentRate / kappa),
    );
  }
  // 限速曲线先平滑（±8 采样三角窗 ×2），避免速度剖面出现折角。
  for (let pass = 0; pass < 2; pass += 1) {
    const source = Float64Array.from(speedLimit);
    for (let index = 0; index <= profileSamples; index += 1) {
      let sum = 0;
      let weightSum = 0;
      for (let offset = -8; offset <= 8; offset += 1) {
        const at = Math.min(profileSamples, Math.max(0, index + offset));
        const weight = 1 - Math.abs(offset) / 9;
        sum += source[at]! * weight;
        weightSum += weight;
      }
      speedLimit[index] = sum / weightSum;
    }
  }
  const speeds = Float64Array.from(speedLimit);
  speeds[0] = 0;
  speeds[profileSamples] = 0;
  for (let index = 1; index <= profileSamples; index += 1) {
    speeds[index] = Math.min(
      speeds[index]!,
      Math.sqrt(speeds[index - 1]! ** 2 + 2 * maxAccel * ds),
    );
  }
  for (let index = profileSamples - 1; index >= 0; index -= 1) {
    speeds[index] = Math.min(
      speeds[index]!,
      Math.sqrt(speeds[index + 1]! ** 2 + 2 * maxAccel * ds),
    );
  }
  const cumulativeTime = new Float64Array(profileSamples + 1);
  for (let index = 1; index <= profileSamples; index += 1) {
    const meanSpeed = Math.max(0.35, (speeds[index - 1]! + speeds[index]!) / 2);
    cumulativeTime[index] = cumulativeTime[index - 1]! + ds / meanSpeed;
  }
  const profileDuration = cumulativeTime[profileSamples]!;
  const positions: number[] = [];
  const times: number[] = [];
  for (let index = 0; index <= profileSamples; index += 1) {
    positions.push(index / profileSamples);
    times.push(cumulativeTime[index]! / profileDuration);
  }
  const timeFractionAt = (q: number): number => {
    const scaled = clamp01(q) * profileSamples;
    const low = Math.floor(scaled);
    const high = Math.min(profileSamples, low + 1);
    return times[low]! + (times[high]! - times[low]!) * (scaled - low);
  };

  // —— 观察方向：端点钉死、按时间均匀转头、中段轻吸引 ——
  //
  // 滚转对齐：交付姿态的 up 由求解器平行传输决定，抵达构图的 up
  // 是世界 up 投影。方向路径选得不好，两者在抵达时差出上百度的
  // 滚转，只能在 outro 融合窗口里集中拧回来（G7 fortune 航段
  // 饱和的根源）。所以在 slerp 主体上加一个正弦包络的侧向绕行，
  // 网格搜索绕行量，模拟平行传输，选抵达滚转失配最小的一组；
  // 端点包络为零，出发/抵达方向严格不变。
  const lookDistance = Math.min(9, Math.max(3, arcLength * 0.15));
  const maxGuideDeviation = (25 * Math.PI) / 180;
  const slerpAxis = new Vector3().crossVectors(startForward, endForward);
  if (slerpAxis.lengthSq() < 1e-9) slerpAxis.crossVectors(startForward, up);
  if (slerpAxis.lengthSq() < 1e-9) slerpAxis.set(1, 0, 0);
  slerpAxis.normalize();
  const midDirection = startForward.clone().lerp(endForward, 0.5);
  if (midDirection.lengthSq() < 1e-9) midDirection.copy(startForward);
  midDirection.normalize();
  const detourAxisB = new Vector3().crossVectors(slerpAxis, midDirection).normalize();

  const baseDirectionAt = (u: number, detourA: number, detourB: number): Vector3 => {
    let base: Vector3;
    if (totalTurn < 1e-6) {
      base = startForward.clone();
    } else if (totalTurn > Math.PI - 1e-4) {
      base = startForward.clone().applyAxisAngle(slerpAxis, totalTurn * u);
    } else {
      const sinTotal = Math.sin(totalTurn);
      base = startForward
        .clone()
        .multiplyScalar(Math.sin((1 - u) * totalTurn) / sinTotal)
        .addScaledVector(endForward, Math.sin(u * totalTurn) / sinTotal)
        .normalize();
    }
    const envelope = Math.sin(Math.PI * clamp01(u));
    if (envelope > 1e-6 && (detourA !== 0 || detourB !== 0)) {
      base
        .addScaledVector(slerpAxis, detourA * envelope)
        .addScaledVector(detourAxisB, detourB * envelope)
        .normalize();
    }
    return base;
  };

  const fieldAt = (q: number, detourA: number, detourB: number, out = new Vector3()): Vector3 => {
    const clamped = clamp01(q);
    const base = baseDirectionAt(Math.pow(timeFractionAt(clamped), 1.2), detourA, detourB);
    const weight = 0.18 * Math.sin(Math.PI * clamped);
    if (weight > 1e-6) {
      const here = positionAtQ(clamped, new Vector3());
      const ahead = positionAtQ(
        Math.min(1, clamped + lookDistance / Math.max(1e-6, arcLength)),
        new Vector3(),
      );
      const guide = ahead.sub(here);
      const toTarget = targetStar.clone().sub(here);
      if (guide.lengthSq() > 1e-9 && toTarget.lengthSq() > 1e-9) {
        guide.normalize().multiplyScalar(0.6).addScaledVector(toTarget.normalize(), 0.4).normalize();
        const theta = guide.angleTo(base);
        const capped =
          theta <= maxGuideDeviation
            ? guide
            : base.clone().lerp(guide, maxGuideDeviation / Math.max(theta, 1e-9)).normalize();
        base.lerp(capped, weight).normalize();
      }
    }
    return out.copy(base);
  };

  const projectedUp = (direction: Vector3): Vector3 => {
    const projected = up.clone().addScaledVector(direction, -up.dot(direction));
    return projected.lengthSq() < 1e-9 ? new Vector3(0, 0, 1) : projected.normalize();
  };
  const desiredEndUp = projectedUp(endForward);
  let bestDetour = { a: 0, b: 0, score: Number.POSITIVE_INFINITY, rollMismatch: 0 };
  for (const a of [-0.7, -0.35, 0, 0.35, 0.7]) {
    for (const b of [-0.7, -0.35, 0, 0.35, 0.7]) {
      const steps = 96;
      let previous = fieldAt(0, a, b, new Vector3());
      const transportedUp = projectedUp(startForward);
      let turn = 0;
      let minY = previous.y;
      for (let index = 1; index <= steps; index += 1) {
        const direction = fieldAt(index / steps, a, b, new Vector3());
        turn += direction.angleTo(previous);
        minY = Math.min(minY, direction.y);
        const axis = new Vector3().crossVectors(previous, direction);
        const angle = previous.angleTo(direction);
        if (axis.lengthSq() > 1e-14 && angle > 1e-9) {
          transportedUp.applyAxisAngle(axis.normalize(), angle);
        }
        // 正交化（与求解器 orthonormalizeUp 同义）
        transportedUp.addScaledVector(direction, -transportedUp.dot(direction));
        if (transportedUp.lengthSq() > 1e-12) transportedUp.normalize();
        previous = direction;
      }
      const rollMismatch = transportedUp.angleTo(desiredEndUp);
      const verticalPenalty = Math.max(0, -0.82 - minY) * 6;
      const score = rollMismatch * 2.2 + turn * 0.55 + verticalPenalty;
      if (score < bestDetour.score) bestDetour = { a, b, score, rollMismatch };
    }
  }
  const forwardAt = (q: number, out = new Vector3()): Vector3 =>
    fieldAt(q, bestDetour.a, bestDetour.b, out);

  // 时长 = 剖面积分；若方向场总转角按目标平均角速度需要更久，
  // 整体等比放慢剖面（时间表形状不变），不靠计划层预算顶。
  let fieldTurn = 0;
  let previousForward = forwardAt(0, new Vector3());
  for (let index = 1; index <= 256; index += 1) {
    const forward = forwardAt(index / 256, new Vector3());
    fieldTurn += forward.angleTo(previousForward);
    previousForward = forward;
  }
  // 平均角速度预算含滚转修正量：交付总转角 ≈ 方向场转角 + 滚转失配，
  // 融合全程分布后峰值约为均值的 1.3–1.7 倍，故均值压到 ~46°/s。
  const targetMeanAngularRate = 0.64;
  const minDuration = Math.min(2.6, Math.max(2.0, 1.9 + arcLength * 0.01));
  const suggestedDuration = Math.min(
    8,
    Math.max(
      profileDuration,
      (fieldTurn + bestDetour.rollMismatch * 0.5) / targetMeanAngularRate,
      minDuration,
    ),
  );
  const peakSpeed =
    Math.max(...speeds) * (profileDuration / Math.max(1e-9, suggestedDuration));

  let railDeviation = 0;
  const scratch = new Vector3();
  for (let index = 0; index <= 512; index += 1) {
    const q = index / 512;
    positionAtQ(q, scratch);
    railDeviation = Math.max(railDeviation, scratch.distanceTo(sampler.sample(leg, q).rail));
  }

  const pathTangentAt = (q: number): Vector3 => {
    const step = 1e-4;
    const clamped = clamp01(q);
    const behind = positionAtQ(Math.max(0, clamped - step), new Vector3());
    const ahead = positionAtQ(Math.min(1, clamped + step), new Vector3());
    const tangent = ahead.sub(behind);
    return tangent.lengthSq() < 1e-18 ? toEnd.clone() : tangent.normalize();
  };

  return {
    meta: {
      id: 'G8',
      label: 'G8 外圈变速（实验）',
      pathPolicy: 'outer-arc-variable-speed',
      forwardPolicy: 'look-field',
      controlSpacing: 0,
      note: '实验候选（非默认）：外圈大半径转弯 + 距离/曲率变速剖面 + 方向场端点对齐、按时间均匀转头。',
    },
    arcLength,
    maxRailDeviation: railDeviation,
    endpoints: {
      startPosition: startPosition.clone(),
      endPosition: endPosition.clone(),
      startSource: 'caller',
      startTangent: pathTangentAt(0),
      endTangent: pathTangentAt(1),
      orientationSource: 'controller-fusion',
    },
    curveFingerprint: fingerprintPath(positionAtQ),
    positionAt: positionAtQ,
    forwardAt,
    railAt: (q, out = new Vector3()) => out.copy(sampler.sample(leg, clamp01(q)).rail),
    suggestedDuration,
    speedShapingGain: 0,
    timeTable: { positions, times },
    fusionWindows: { introEnd: 0.25, outroStart: 0.35 },
    peakSpeed,
  } satisfies CameraPathCandidate;
}

/**
 * G9 · 全程外圈弧 + 边飞边转（Lab 实验候选，正式默认仍 G7，G8 v1 保留对照）。
 *
 * 针对鱼玖飞 G8 v1 后的三条反馈：
 * 1. 「转弯后抄近道不对，要绕外圈」——v1 是中点膨出的 Catmull-Rom，
 *    偏移剖面窄峰：20% 弧长处偏移只有峰值的 ~45%（中位），转弯后切回弦线；
 *    曲率峰均比中位 3.2、10% 窗口转角比 2.9，转弯集中在局部。
 *    G9 路径改为**航向积分构造**（clothoid 式）：在弯曲平面内航向角
 *    `ψ(u) = a + b·cos(πu) + c·cos(2πu)`，曲率 `κ = |ψ'|/L` 是正弦形分布
 *    （两端为零、中段峰值仅为均值的 ~π/2 倍），切向转角随弧长均匀摊开；
 *    偏移剖面宽平台，全程留在外圈，不存在「先绕后切」。端点航向由
 *    出发/抵达方向在弯曲平面内的投影决定（钳制后），闭合条件
 *    （位移严格沿弦）用一维求解 c 满足；左右两侧 × 膨出量 × 平面倾角打分选优。
 *    因为航向是单位向量，弧长 s = L·u 严格成立，位置表即弧长表。
 * 2. 「突然抬头看下一个节点 / 边飞边转动视角」——v1 方向场 slerp 参数
 *    `τ^1.2` 起转慢、后段追赶，又有中段 guide 吸引与末段 settle 混向叠加，
 *    滚转绕行量过大时方向场速率峰值达均值 2.5 倍。G9 观察方向从出发起
 *    持续渐进：slerp 参数为双谐波部分摆线剖面
 *    `u(τ) = τ − (0.52/2π)·sin(2πτ) − (0.16/4π)·sin(4πτ)`，角速度剖面
 *    出发约 0.32 倍均值渐入、中段峰值约 1.36 倍、抵达前回落，
 *    角加速度与 jerk 全程解析有界；去掉 guide 吸引，滚转绕行包络改 sin²
 *    （端点导数为零）且搜索带峰值速率惩罚。
 * 3. 「不要求每个节点同一时间，把效果做好」——时长不再压向统一目标：
 *    取速度剖面积分与平均/峰值角速度、角加速度、俯仰速率预算最大值
 *    （峰值预算按方向场实测速率剖面反推）；时长被拉长时时间表向匀速
 *    压平，长航段长在持续滑行上，转弯中线速度不塌陷、不等待。
 */
function createG9Candidate(
  input: CandidateInput,
  sampler: OrbitSampler,
  leg: OrbitLeg,
  startPosition: Vector3,
  arrival: ReturnType<OrbitSampler['arrivalFrame']>,
): CameraPathCandidate {
  const endPosition = arrival ? arrival.position.clone() : sampler.sample(leg, 1).position.clone();
  const targetStar = arrival ? arrival.railPoint.clone() : endPosition.clone();
  const chord = endPosition.clone().sub(startPosition);
  const distance = Math.max(1e-6, chord.length());
  const toEnd = chord.clone().divideScalar(distance);
  const up = new Vector3(0, 1, 0);
  const startForward = input.startForward?.clone().normalize() ?? toEnd.clone();
  const endForward = input.endLookAt
    ? input.endLookAt.clone().sub(endPosition).normalize()
    : targetStar.clone().sub(endPosition).normalize();
  const totalTurn = startForward.angleTo(endForward);
  const fromStar = startPosition.clone().addScaledVector(startForward, 7.2);

  let sideBase = new Vector3().crossVectors(toEnd, up);
  if (sideBase.lengthSq() < 1e-6) sideBase = new Vector3(1, 0, 0);
  sideBase.normalize();

  type ArcOption = {
    bend: Vector3;
    a: number;
    b: number;
    c: number;
    length: number;
    points: Vector3[];
    score: number;
  };

  const SAMPLES = 512;
  const buildArc = (
    sideSign: number,
    bowScale: number,
    tilt: number,
  ): ArcOption | null => {
    // 弯曲方向：弦的侧向 + 抬升倾角，投影到垂直于弦的平面内归一化。
    const bend = sideBase
      .clone()
      .multiplyScalar(sideSign * Math.cos(tilt))
      .addScaledVector(up, Math.sin(tilt));
    bend.addScaledVector(toEnd, -bend.dot(toEnd));
    if (bend.lengthSq() < 1e-9) return null;
    bend.normalize();

    // 端点航向目标：出发/抵达方向在弯曲平面内的投影角，钳制到外圈弧的
    // 合理区间——起飞航向必须朝外圈张开（ψ0>0），进近航向从外圈收回（ψ1<0），
    // 且给最小张开角保证短航段也真正绕外圈而不是贴弦滑行。
    const projectAngle = (direction: Vector3): number =>
      Math.atan2(direction.dot(bend), direction.dot(toEnd));
    const minOpen = Math.min(1.6, 0.30 + totalTurn * 0.16 + Math.max(0, 14 - distance) * 0.075);
    const psi0 = Math.min(
      1.78,
      Math.max(minOpen, Math.min(1.78, projectAngle(startForward))) * bowScale,
    );
    const psi1 = Math.max(
      -1.78,
      Math.min(-minOpen, Math.max(-1.78, projectAngle(endForward))) * bowScale,
    );
    const b = (psi0 - psi1) / 2;
    const mean = (psi0 + psi1) / 2;
    if (b < 0.08) return null;

    const psiAt = (u: number, c: number): number =>
      mean - c + b * Math.cos(Math.PI * u) + c * Math.cos(2 * Math.PI * u);
    const displacement = (c: number): { x: number; y: number } => {
      let x = 0;
      let y = 0;
      const grain = 256;
      for (let index = 0; index <= grain; index += 1) {
        const u = index / grain;
        const weight = index === 0 || index === grain ? 0.5 : 1;
        const psi = psiAt(u, c);
        x += weight * Math.cos(psi);
        y += weight * Math.sin(psi);
      }
      return { x: x / grain, y: y / grain };
    };

    // 闭合求解：找 c 使位移横向分量为零（位移严格沿弦、终点精确落位）。
    let bestC = 0;
    let bestAbsY = Number.POSITIVE_INFINITY;
    let bracket: [number, number] | null = null;
    let previousC = -0.9;
    let previousY = displacement(previousC).y;
    if (Math.abs(previousY) < bestAbsY) {
      bestAbsY = Math.abs(previousY);
      bestC = previousC;
    }
    for (let c = -0.85; c <= 0.9001; c += 0.05) {
      const y = displacement(c).y;
      if (Math.abs(y) < bestAbsY) {
        bestAbsY = Math.abs(y);
        bestC = c;
      }
      if (previousY === 0 || y === 0 || Math.sign(y) !== Math.sign(previousY)) {
        bracket = [previousC, c];
        break;
      }
      previousC = c;
      previousY = y;
    }
    let c = bestC;
    if (bracket) {
      let [low, high] = bracket;
      let lowY = displacement(low).y;
      for (let iteration = 0; iteration < 48; iteration += 1) {
        const mid = (low + high) / 2;
        const midY = displacement(mid).y;
        if (Math.sign(midY) === Math.sign(lowY)) {
          low = mid;
          lowY = midY;
        } else {
          high = mid;
        }
      }
      c = (low + high) / 2;
    }
    const disp = displacement(c);
    if (disp.x < 0.08 || Math.abs(disp.y) > 0.02) return null;
    const length = distance / disp.x;
    const a = mean - c;

    // 位置表：航向积分（梯形），s = L·u 严格弧长参数化。
    const points: Vector3[] = [];
    let integralX = 0;
    let integralY = 0;
    let previousCos = Math.cos(psiAt(0, c));
    let previousSin = Math.sin(psiAt(0, c));
    points.push(startPosition.clone());
    for (let index = 1; index <= SAMPLES; index += 1) {
      const u = index / SAMPLES;
      const psi = psiAt(u, c);
      const cos = Math.cos(psi);
      const sin = Math.sin(psi);
      integralX += ((previousCos + cos) / 2) * (1 / SAMPLES);
      integralY += ((previousSin + sin) / 2) * (1 / SAMPLES);
      previousCos = cos;
      previousSin = sin;
      points.push(
        startPosition
          .clone()
          .addScaledVector(toEnd, length * integralX)
          .addScaledVector(bend, length * integralY),
      );
    }
    points[SAMPLES] = endPosition.clone();

    // 打分：弧长 + 切向总转角 + 端点航向与出发/抵达朝向失配 + 曲率峰值
    // + 离星太近 − 外圈偏移奖励。短航段弧长权重降低：绕大外圈换取
    // 滑行速度与转身摊开，正是「绕外圈不会等待」的几何来源。
    let tangentTurn = 0;
    let peakCurvature = 0;
    let maxOffset = 0;
    let minStarDistance = Number.POSITIVE_INFINITY;
    for (let index = 0; index <= 256; index += 1) {
      const u = index / 256;
      const dPsi =
        -Math.PI * b * Math.sin(Math.PI * u) -
        2 * Math.PI * c * Math.sin(2 * Math.PI * u);
      tangentTurn += Math.abs(dPsi) / 256;
      peakCurvature = Math.max(peakCurvature, Math.abs(dPsi) / length);
      const point = points[Math.round(u * SAMPLES)]!;
      const rel = point.clone().sub(startPosition);
      maxOffset = Math.max(
        maxOffset,
        rel.addScaledVector(toEnd, -rel.dot(toEnd)).length(),
      );
      minStarDistance = Math.min(
        minStarDistance,
        point.distanceTo(targetStar),
        point.distanceTo(fromStar),
      );
    }
    const tangentOf = (psi: number): Vector3 =>
      toEnd.clone().multiplyScalar(Math.cos(psi)).addScaledVector(bend, Math.sin(psi));
    const startMismatch = tangentOf(psi0).angleTo(startForward);
    const endMismatch = tangentOf(psi1).angleTo(endForward);
    const proximityPenalty = Math.max(0, 5.5 - minStarDistance) * 6;
    // 曲率均匀度与偏移平台：抄近道的几何签名是偏移剖面窄峰 + 曲率集中，
    // 直接把这两项写进打分，而不是只调膨出量。
    const meanCurvature = tangentTurn / Math.max(1e-9, length);
    const curvatureUniformityPenalty =
      Math.max(0, peakCurvature / Math.max(1e-9, meanCurvature) - 1.7) * 6 + Math.abs(c) * 4;
    const offsetRatioAt = (u: number): number => {
      const point = points[Math.round(u * SAMPLES)]!;
      const rel = point.clone().sub(startPosition);
      const offset = rel.addScaledVector(toEnd, -rel.dot(toEnd)).length();
      return offset / Math.max(1e-9, maxOffset);
    };
    const plateauPenalty =
      (Math.max(0, 0.55 - offsetRatioAt(0.2)) + Math.max(0, 0.55 - offsetRatioAt(0.8))) * 14;
    const arcWeight = distance < 10 ? 0.2 : distance < 22 ? 0.65 : 1;
    // 滑行长度下限：弧太短时转身只能原地拧（等待感的来源），
    // 短航段宁可绕大外圈把弧长托到能滑行的量级。
    const desiredArc =
      distance < 16
        ? Math.min(10, Math.max(distance * 1.08, 3 + totalTurn * 2.4))
        : distance * 1.05;
    const glideShortfall = Math.max(0, desiredArc - length) * 6;
    const score =
      length * arcWeight +
      tangentTurn * 7 +
      (startMismatch + endMismatch) * 11 +
      Math.max(0, peakCurvature - 0.3) * 55 +
      proximityPenalty +
      curvatureUniformityPenalty +
      plateauPenalty +
      glideShortfall -
      Math.min(maxOffset, 8) * (distance < 14 ? 1.2 : 0.4);
    return { bend, a, b, c, length, points, score };
  };

  const options: ArcOption[] = [];
  for (const sign of [1, -1]) {
    for (const scale of [0.85, 1.1, 1.4]) {
      for (const tilt of [0.18, 0.45]) {
        const option = buildArc(sign, scale, tilt);
        if (option) options.push(option);
      }
    }
  }
  options.sort((x, y) => x.score - y.score);
  const arc = options[0]!;
  const arcLength = arc.length;
  const psiAt = (u: number): number =>
    arc.a + arc.b * Math.cos(Math.PI * u) + arc.c * Math.cos(2 * Math.PI * u);
  const tangentAtU = (u: number, out = new Vector3()): Vector3 => {
    const psi = psiAt(clamp01(u));
    return out
      .copy(toEnd)
      .multiplyScalar(Math.cos(psi))
      .addScaledVector(arc.bend, Math.sin(psi))
      .normalize();
  };
  const positionAtQ = (q: number, out = new Vector3()): Vector3 => {
    const scaled = clamp01(q) * SAMPLES;
    const low = Math.floor(scaled);
    const high = Math.min(SAMPLES, low + 1);
    return out.copy(arc.points[low]!).lerp(arc.points[high]!, scaled - low);
  };

  // —— 变速剖面：曲率限速 + 加速度受限梯形（与 G8 同构，参数更护滑行）——
  const profileSamples = 512;
  const ds = arcLength / profileSamples;
  const curvature = new Float64Array(profileSamples + 1);
  for (let index = 0; index <= profileSamples; index += 1) {
    const u = index / profileSamples;
    const dPsi =
      -Math.PI * arc.b * Math.sin(Math.PI * u) -
      2 * Math.PI * arc.c * Math.sin(2 * Math.PI * u);
    curvature[index] = Math.abs(dPsi) / arcLength;
  }
  const cruiseSpeed = Math.min(15.5, Math.max(11.5, 9.5 + arcLength * 0.12));
  const maxAccel = 14;
  const maxLateralAccel = 18;
  const maxTangentRate = 1.25;
  const speedLimit = new Float64Array(profileSamples + 1);
  for (let index = 0; index <= profileSamples; index += 1) {
    const kappa = Math.max(curvature[index]!, 1e-6);
    speedLimit[index] = Math.max(
      3.2,
      Math.min(cruiseSpeed, Math.sqrt(maxLateralAccel / kappa), maxTangentRate / kappa),
    );
  }
  for (let pass = 0; pass < 2; pass += 1) {
    const source = Float64Array.from(speedLimit);
    for (let index = 0; index <= profileSamples; index += 1) {
      let sum = 0;
      let weightSum = 0;
      for (let offset = -8; offset <= 8; offset += 1) {
        const at = Math.min(profileSamples, Math.max(0, index + offset));
        const weight = 1 - Math.abs(offset) / 9;
        sum += source[at]! * weight;
        weightSum += weight;
      }
      speedLimit[index] = sum / weightSum;
    }
  }
  const speeds = Float64Array.from(speedLimit);
  speeds[0] = 0;
  speeds[profileSamples] = 0;
  for (let index = 1; index <= profileSamples; index += 1) {
    speeds[index] = Math.min(
      speeds[index]!,
      Math.sqrt(speeds[index - 1]! ** 2 + 2 * maxAccel * ds),
    );
  }
  for (let index = profileSamples - 1; index >= 0; index -= 1) {
    speeds[index] = Math.min(
      speeds[index]!,
      Math.sqrt(speeds[index + 1]! ** 2 + 2 * maxAccel * ds),
    );
  }
  const cumulativeTime = new Float64Array(profileSamples + 1);
  for (let index = 1; index <= profileSamples; index += 1) {
    const meanSpeed = Math.max(0.35, (speeds[index - 1]! + speeds[index]!) / 2);
    cumulativeTime[index] = cumulativeTime[index - 1]! + ds / meanSpeed;
  }
  const profileDuration = cumulativeTime[profileSamples]!;
  const positions: number[] = [];
  const times: number[] = [];
  for (let index = 0; index <= profileSamples; index += 1) {
    positions.push(index / profileSamples);
    times.push(cumulativeTime[index]! / profileDuration);
  }
  const timeFractionAt = (q: number): number => {
    const scaled = clamp01(q) * profileSamples;
    const low = Math.floor(scaled);
    const high = Math.min(profileSamples, low + 1);
    return times[low]! + (times[high]! - times[low]!) * (scaled - low);
  };

  // —— 观察方向：出发起持续渐进、角速度余弦调制、滚转绕行对齐 ——
  const RATE_MODULATION = 0.52;
  const RATE_MODULATION_2 = 0.16;
  const slerpAxis = new Vector3().crossVectors(startForward, endForward);
  if (slerpAxis.lengthSq() < 1e-9) slerpAxis.crossVectors(startForward, up);
  if (slerpAxis.lengthSq() < 1e-9) slerpAxis.set(1, 0, 0);
  slerpAxis.normalize();
  const midDirection = startForward.clone().lerp(endForward, 0.5);
  if (midDirection.lengthSq() < 1e-9) midDirection.copy(startForward);
  midDirection.normalize();
  const detourAxisB = new Vector3().crossVectors(slerpAxis, midDirection).normalize();

  const fieldAt = (q: number, detourA: number, detourB: number, out = new Vector3()): Vector3 => {
    const tau = timeFractionAt(clamp01(q));
    // 角速度剖面 1 − a·cos(2πτ) − b·cos(4πτ)（部分摆线运动规律的双谐波版）：
    // 出发以约 0.32 倍均值渐入转动（避免起飞瞬间角加速度尖峰）、
    // 中段峰值约 1.36 倍均值、抵达前回落，全程无某一时刻突然抬头；
    // 角速度/角加速度/jerk 均为解析有界，时长再按实测剖面预算反推。
    const u =
      tau -
      (RATE_MODULATION / (2 * Math.PI)) * Math.sin(2 * Math.PI * tau) -
      (RATE_MODULATION_2 / (4 * Math.PI)) * Math.sin(4 * Math.PI * tau);
    let base: Vector3;
    if (totalTurn < 1e-6) {
      base = startForward.clone();
    } else if (totalTurn > Math.PI - 1e-4) {
      base = startForward.clone().applyAxisAngle(slerpAxis, totalTurn * u);
    } else {
      const sinTotal = Math.sin(totalTurn);
      base = startForward
        .clone()
        .multiplyScalar(Math.sin((1 - u) * totalTurn) / sinTotal)
        .addScaledVector(endForward, Math.sin(u * totalTurn) / sinTotal)
        .normalize();
    }
    // 滚转对齐绕行：sin² 包络，端点值与导数皆为零，不在起飞/抵达瞬间拧头。
    const envelope = Math.sin(Math.PI * clamp01(u)) ** 2;
    if (envelope > 1e-6 && (detourA !== 0 || detourB !== 0)) {
      base
        .addScaledVector(slerpAxis, detourA * envelope)
        .addScaledVector(detourAxisB, detourB * envelope)
        .normalize();
    }
    return out.copy(base);
  };

  const projectedUp = (direction: Vector3): Vector3 => {
    const projected = up.clone().addScaledVector(direction, -up.dot(direction));
    return projected.lengthSq() < 1e-9 ? new Vector3(0, 0, 1) : projected.normalize();
  };
  const desiredEndUp = projectedUp(endForward);
  let bestDetour = { a: 0, b: 0, score: Number.POSITIVE_INFINITY, rollMismatch: 0 };
  for (let a = -0.64; a <= 0.6401; a += 0.16) {
    for (let b = -0.64; b <= 0.6401; b += 0.16) {
      const steps = 96;
      let previous = fieldAt(0, a, b, new Vector3());
      const transportedUp = projectedUp(startForward);
      let turn = 0;
      let peakRate = 0;
      let minY = previous.y;
      let maxY = previous.y;
      for (let index = 1; index <= steps; index += 1) {
        const direction = fieldAt(index / steps, a, b, new Vector3());
        const stepTurn = direction.angleTo(previous);
        turn += stepTurn;
        const deltaTau =
          timeFractionAt(index / steps) - timeFractionAt((index - 1) / steps);
        if (deltaTau > 1e-9) peakRate = Math.max(peakRate, stepTurn / deltaTau);
        minY = Math.min(minY, direction.y);
        maxY = Math.max(maxY, direction.y);
        const axis = new Vector3().crossVectors(previous, direction);
        const angle = previous.angleTo(direction);
        if (axis.lengthSq() > 1e-14 && angle > 1e-9) {
          transportedUp.applyAxisAngle(axis.normalize(), angle);
        }
        transportedUp.addScaledVector(direction, -transportedUp.dot(direction));
        if (transportedUp.lengthSq() > 1e-12) transportedUp.normalize();
        previous = direction;
      }
      const rollMismatch = transportedUp.angleTo(desiredEndUp);
      const verticalPenalty =
        (Math.max(0, -0.82 - minY) + Math.max(0, maxY - 0.92)) * 6;
      // 绕行量过大时方向场速率出现尖峰（实测峰值达均值 2.5 倍，
      // 正是「突然抬头」的来源），峰值速率与绕行量都进打分。
      const ratePenalty = Math.max(0, peakRate - turn * 1.9) * 1.5;
      const score =
        rollMismatch * 2.6 +
        turn * 0.9 +
        verticalPenalty +
        ratePenalty +
        (a * a + b * b) * 0.35;
      if (score < bestDetour.score) bestDetour = { a, b, score, rollMismatch };
    }
  }
  const forwardAt = (q: number, out = new Vector3()): Vector3 =>
    fieldAt(q, bestDetour.a, bestDetour.b, out);

  // 时长预算（效果优先、不凑统一时长）：剖面 / 平均角速度 / 角加速度 /
  // 俯仰速率四者取大。长必须长在滑行上：剖面形状不变、整体等比放慢，
  // 转弯中线速度由曲率限速下限与外圈弧长共同托住。
  let fieldTurn = 0;
  let pitchVariation = 0;
  let peakFieldRate = 0;
  let peakPitchRate = 0;
  let peakFieldAccel = 0;
  let previousRate = 0;
  let previousForward = forwardAt(0, new Vector3());
  let previousPitch = Math.asin(Math.max(-1, Math.min(1, previousForward.y)));
  for (let index = 1; index <= 256; index += 1) {
    const forward = forwardAt(index / 256, new Vector3());
    const stepTurn = forward.angleTo(previousForward);
    fieldTurn += stepTurn;
    const pitch = Math.asin(Math.max(-1, Math.min(1, forward.y)));
    pitchVariation += Math.abs(pitch - previousPitch);
    const deltaTau = timeFractionAt(index / 256) - timeFractionAt((index - 1) / 256);
    if (deltaTau > 1e-9) {
      const rate = stepTurn / deltaTau;
      peakFieldRate = Math.max(peakFieldRate, rate);
      peakPitchRate = Math.max(peakPitchRate, Math.abs(pitch - previousPitch) / deltaTau);
      if (index > 1) {
        peakFieldAccel = Math.max(
          peakFieldAccel,
          Math.abs(rate - previousRate) / deltaTau,
        );
      }
      previousRate = rate;
    }
    previousPitch = pitch;
    previousForward = forward;
  }
  const effectiveTurn = fieldTurn + bestDetour.rollMismatch * 0.6;
  const MEAN_ANGULAR_RATE = 0.42;
  const MAX_ANGULAR_ACCEL = 0.38;
  const MEAN_PITCH_RATE = 0.32;
  // 峰值预算直接按方向场实测速率剖面反推（rad/τ → 秒），
  // 给融合/阻尼留出余量：交付峰值目标 ≤55°/s，方向场峰值先压到 ~45°/s。
  const MAX_PEAK_ANGULAR_RATE = 0.65;
  const MAX_PEAK_PITCH_RATE = 0.52;
  const suggestedDuration = Math.min(
    14,
    Math.max(
      profileDuration,
      effectiveTurn / MEAN_ANGULAR_RATE,
      Math.sqrt((effectiveTurn * 2 * Math.PI * RATE_MODULATION) / MAX_ANGULAR_ACCEL),
      Math.sqrt(peakFieldAccel / MAX_ANGULAR_ACCEL),
      peakFieldRate / MAX_PEAK_ANGULAR_RATE,
      pitchVariation / MEAN_PITCH_RATE,
      peakPitchRate / MAX_PEAK_PITCH_RATE,
      2.4,
    ),
  );
  // 时长被转角预算拉长时，把时间表向匀速压平：均速不变，但两端
  // 不再长时间低于 1u/s（等待感），长航段长在持续滑行上。
  // 观察方向按 τ 设计、经时间表反演，压平不改变转头剖面。
  const stretch = suggestedDuration / Math.max(1e-9, profileDuration);
  const flatten = Math.min(0.55, Math.max(0, (stretch - 1) * 0.55));
  if (flatten > 0) {
    for (let index = 0; index <= profileSamples; index += 1) {
      times[index] = times[index]! * (1 - flatten) + positions[index]! * flatten;
    }
  }
  let peakSpeed = 0;
  for (let index = 1; index <= profileSamples; index += 1) {
    const deltaTau = times[index]! - times[index - 1]!;
    if (deltaTau > 1e-12) {
      peakSpeed = Math.max(
        peakSpeed,
        ((positions[index]! - positions[index - 1]!) * arcLength) /
          (deltaTau * suggestedDuration),
      );
    }
  }

  let railDeviation = 0;
  const scratch = new Vector3();
  for (let index = 0; index <= 512; index += 1) {
    const q = index / 512;
    positionAtQ(q, scratch);
    railDeviation = Math.max(railDeviation, scratch.distanceTo(sampler.sample(leg, q).rail));
  }

  return {
    meta: {
      id: 'G9',
      label: 'G9 全程外圈·边飞边转（实验）',
      pathPolicy: 'clothoid-outer-arc',
      forwardPolicy: 'look-field',
      controlSpacing: 0,
      note: '实验候选（非默认）：航向积分外圈弧全程不抄近道 + 余弦调制角速度边飞边转，时长以效果为准。',
    },
    arcLength,
    maxRailDeviation: railDeviation,
    endpoints: {
      startPosition: startPosition.clone(),
      endPosition: endPosition.clone(),
      startSource: 'caller',
      startTangent: tangentAtU(0),
      endTangent: tangentAtU(1),
      orientationSource: 'controller-fusion',
    },
    curveFingerprint: fingerprintPath(positionAtQ),
    positionAt: positionAtQ,
    forwardAt,
    railAt: (q, out = new Vector3()) => out.copy(sampler.sample(leg, clamp01(q)).rail),
    suggestedDuration,
    speedShapingGain: 0,
    timeTable: { positions, times },
    fusionWindows: { introEnd: 0.08, outroStart: 0.5 },
    peakSpeed,
  } satisfies CameraPathCandidate;
}

/**
 * G10 · 轨道过山车（Lab 实验候选，正式默认仍 G7，G9/G8 保留对照）。
 *
 * 针对鱼玖飞 G9 后的三条反馈：
 * 1. 「那根线能不能一直展示出来」——全局轨道线在 G10 模式下常显
 *    （渲染层 `OrbitRenderer` 双轨线，淡入后恒定亮度，不依赖点击）；
 * 2. 「开始的时候也会突然调动视角」——出发方向场端点钉在当前真实朝向，
 *    并线段从当前位姿连续加速，轨道线淡入不跳变（见舞台/Rig 的配套改动）；
 * 3. 「跨节点也要跟着线走回去，就跟过山车一样跟着轨道走」——飞行路线
 *    是全局轨道（`G10Track`，访问顺序开放链）的一段子弧：跨节点沿轨
 *    顺序经过中间站台，返回沿同一条线走回去，不直奔目标抄近道。
 *
 * 方向规则：按轨道弧长顺序走（目标站台 s 大于当前位置就正向、小于就
 * 反向），不按「最短回环」——轨道是开放链没有回环，端点就是首/末站。
 * 进出站：站台 = 正向停靠位；反向抵达仍落产品自己的镜像停靠位
 * （端点契约不变），最后一段是平滑进站并线，偏离量如实量测报告。
 * 改道：继承当前速度，同向继续滑行；反向先沿轨减速过冲到停车点，
 * 再沿轨加速返回，视角在减速/加速全程平滑转过去，不瞬间调头。
 *
 * 观察方向：看向轨道前方一点（pure-pursuit 式前视弦）+ 方向场扩散
 * 平滑 + 转角率钳制，边飞边转；接近目标时渐进吸引到目标星构图，
 * 端点严格钉在出发/抵达朝向。滚转由求解器平行传输（无 Frenet 扭转），
 * 本轮不叠加 banking（滚转舒适度未验证，克制优先）。
 *
 * 变速：沿轨道弧长曲率限速 `v ≤ min(cruise, √(aLat/κ), ωTangent/κ,
 * ωLook/λ)`（λ = 方向场转角率），加速度受限前后向扫掠，弯道减速、
 * 直道加速，全程移动不等待；时长逐段由剖面积分决定，可长可短。
 */
type TrackLike = {
  readonly stations: readonly {
    readonly id: string;
    readonly position: Vector3;
    readonly star: Vector3;
    readonly s: number;
    readonly dockDistance?: number;
  }[];
  readonly totalLength: number;
  readonly seatHeight: number;
  readonly railHalfGauge: number;
  readonly pointAt: (s: number, out?: Vector3) => Vector3;
  readonly tangentAt: (s: number, out?: Vector3) => Vector3;
  readonly project: (position: Vector3) => { s: number; distance: number; point: Vector3 };
  readonly shortestDelta?: (fromS: number, toS: number) => number;
};

function createTrackCandidate(
  id: 'G10' | 'G11',
  input: CandidateInput,
  sampler: OrbitSampler,
  leg: OrbitLeg,
  startPosition: Vector3,
  arrival: ReturnType<OrbitSampler['arrivalFrame']>,
): CameraPathCandidate {
  const tuning = input.tuning ?? DEFAULT_TUNING;
  const closed = id === 'G11';
  const track: TrackLike = closed
    ? createG11Track(input.plan, tuning)
    : createG10Track(input.plan, tuning);
  const targetStation =
    track.stations.find((station) => station.id === leg.toId) ??
    track.stations[track.stations.length - 1]!;
  // G11 终点 = 轨道停靠点（双向同一停靠点，无 peel）；
  // G10 终点 = 产品抵达构图（正向站台 / 反向镜像停靠位）。
  const endPosition = closed
    ? targetStation.position.clone()
    : arrival
      ? arrival.position.clone()
      : sampler.sample(leg, 1).position.clone();
  const targetStar = targetStation.star.clone();
  const startForward =
    input.startForward?.clone().normalize() ??
    targetStar.clone().sub(startPosition).normalize();
  const endForward = input.endLookAt
    ? input.endLookAt.clone().sub(endPosition).normalize()
    : targetStar.clone().sub(endPosition).normalize();
  const velocity = input.startVelocity?.clone() ?? new Vector3();
  const speed0 = velocity.length();

  const projection = track.project(startPosition);
  const startStation = track.stations.find(
    (station) => station.position.distanceTo(startPosition) < 0.02,
  );
  const s0 = startStation ? startStation.s : projection.s;
  const distToTrack = startStation ? 0 : projection.distance;
  const tangent0 = track.tangentAt(s0, new Vector3());
  const vAlong = velocity.dot(tangent0);

  // 方向规则：G10 按开放链弧长顺序；G11 闭环走较短弧
  // （targetS 为展开坐标，可超出 [0, L)，pointAt 内部折回）。
  let direction: 1 | -1;
  let targetS: number;
  if (closed) {
    const delta = track.shortestDelta!(s0, targetStation.s);
    direction = delta >= 0 ? 1 : -1;
    targetS = s0 + delta;
  } else if (Math.abs(targetStation.s - s0) > 0.05) {
    direction = targetStation.s > s0 ? 1 : -1;
    targetS = targetStation.s;
  } else {
    direction = endPosition.distanceTo(targetStation.position) < 0.02 ? 1 : -1;
    targetS = targetStation.s;
  }
  const initialArcDistance = Math.abs(targetS - s0);

  // 进站并线起点：终点就是站台（正向抵达 / G11 停靠点）时不并线；否则提前 peel。
  const endIsStation = endPosition.distanceTo(targetStation.position) < 0.02;
  const peelLength = endIsStation
    ? 0
    : clampRange(endPosition.distanceTo(targetStation.position) * 0.95, 8, 16);
  let peelStartS = closed
    ? targetS
    : clampRange(targetStation.s - direction * peelLength, 0, track.totalLength);

  type RouteSample = { point: Vector3; sourceS: number | null };
  const samples: RouteSample[] = [];
  const pushSample = (point: Vector3, sourceS: number | null) => {
    const last = samples[samples.length - 1];
    if (last && last.point.distanceToSquared(point) < 1e-12) return;
    samples.push({ point: point.clone(), sourceS });
  };
  const pushTrackPiece = (fromS: number, toS: number) => {
    const span = Math.abs(toS - fromS);
    const steps = Math.max(1, Math.ceil(span / 0.25));
    for (let index = 0; index <= steps; index += 1) {
      const s = fromS + ((toS - fromS) * index) / steps;
      pushSample(track.pointAt(s, new Vector3()), s);
    }
  };
  const pushQuinticPiece = (p0: Vector3, p1: Vector3, m0: Vector3, m1: Vector3) => {
    const chord = p0.distanceTo(p1);
    const steps = Math.max(8, Math.ceil(chord / 0.25));
    for (let index = 0; index <= steps; index += 1) {
      const u = index / steps;
      const u2 = u * u;
      const u3 = u2 * u;
      const u4 = u3 * u;
      const u5 = u4 * u;
      const point = p0
        .clone()
        .multiplyScalar(1 - 10 * u3 + 15 * u4 - 6 * u5)
        .addScaledVector(m0, u - 6 * u3 + 8 * u4 - 3 * u5)
        .addScaledVector(p1, 10 * u3 - 15 * u4 + 6 * u5)
        .addScaledVector(m1, -4 * u3 + 7 * u4 - 3 * u5);
      pushSample(point, null);
    }
  };

  let turnaround = false;
  let turnaroundArc = -1;
  let initialSpeed = 0;
  let mainStartS = s0;

  const brakeDistance = (vAlong * vAlong) / (2 * (closed ? 7.5 : 5.5));
  const needsOvershoot =
    distToTrack < 0.6 &&
    speed0 > 0.8 &&
    Math.abs(vAlong) > 0.8 &&
    (vAlong * direction < 0 ||
      // G11 同向但刹不住：先过冲停靠点减速停车，再沿轨走回（不绕整圈）。
      (closed && brakeDistance > initialArcDistance + 2));
  if (needsOvershoot) {
    // 反向改道：先沿当前方向减速过冲到停车点，再沿轨返回。
    const sTurn = closed
      ? s0 + Math.sign(vAlong) * brakeDistance
      : clampRange(s0 + Math.sign(vAlong) * brakeDistance, 0, track.totalLength);
    if (Math.abs(sTurn - s0) > 0.8) {
      turnaround = true;
      initialSpeed = Math.abs(vAlong);
      pushTrackPiece(s0, sTurn);
      turnaroundArc = routeArcLength(samples);
      mainStartS = sTurn;
      if (closed) {
        // 停车后速度为零，方向可自由选：从停车点走较短弧到停靠点。
        const delta = track.shortestDelta!(sTurn, targetStation.s);
        direction = delta >= 0 ? 1 : -1;
        targetS = sTurn + delta;
        peelStartS = targetS;
      }
    }
  }

  if (!turnaround && distToTrack > 0.05) {
    // 并线：从当前位姿（全景 / 镜像停靠位 / 轨道外）平滑汇入轨道。
    const mergeLength = clampRange(distToTrack * 1.4, 7, 20);
    let sJoin: number;
    if (closed) {
      // 并线点不越过目标停靠点（短弧时直接汇入停靠点）。
      sJoin = s0 + direction * Math.min(mergeLength, initialArcDistance);
    } else {
      sJoin = clampRange(s0 + direction * mergeLength, 0, track.totalLength);
      // 并线点不越过进站并线起点（短路线时直接汇入进站段）。
      if (direction > 0) sJoin = Math.min(sJoin, Math.max(s0, peelStartS));
      else sJoin = Math.max(sJoin, Math.min(s0, peelStartS));
    }
    const joinPoint = track.pointAt(sJoin, new Vector3());
    const chord = startPosition.distanceTo(joinPoint);
    const departDirection =
      speed0 > 0.8 ? velocity.clone().divideScalar(speed0) : startForward.clone();
    pushQuinticPiece(
      startPosition,
      joinPoint,
      departDirection.multiplyScalar(chord * 0.85),
      track.tangentAt(sJoin, new Vector3()).multiplyScalar(direction * chord * 0.85),
    );
    mainStartS = sJoin;
    if (speed0 > 0.8) {
      const mergeTangent = samples.length > 1
        ? samples[1]!.point.clone().sub(samples[0]!.point).normalize()
        : startForward;
      initialSpeed = clampRange(velocity.dot(mergeTangent), 0, speed0);
    }
  } else if (!turnaround) {
    initialSpeed = speed0 > 0.8 ? clampRange(vAlong * direction, 0, speed0) : 0;
  }

  // 主轨段：沿轨道顺序经过中间站台，不抄近道。
  if (!closed) {
    if (direction > 0) peelStartS = Math.max(peelStartS, Math.min(mainStartS, targetStation.s));
    else peelStartS = Math.min(peelStartS, Math.max(mainStartS, targetStation.s));
  }
  pushTrackPiece(mainStartS, peelStartS);
  // 退化路线（已在目标停靠点）：保证采样表至少两点，后续重采样不越界。
  if (samples.length < 2) pushSample(endPosition, targetS);

  if (!endIsStation) {
    const peelPoint = track.pointAt(peelStartS, new Vector3());
    const chord = peelPoint.distanceTo(endPosition);
    pushQuinticPiece(
      peelPoint,
      endPosition,
      track.tangentAt(peelStartS, new Vector3()).multiplyScalar(direction * chord * 0.85),
      endForward.clone().multiplyScalar(chord * 0.85),
    );
  }
  // 端点严格精确（采样表首尾钉死）。
  samples[0] = { point: startPosition.clone(), sourceS: samples[0]?.sourceS ?? null };
  samples[samples.length - 1] = {
    point: endPosition.clone(),
    sourceS: samples[samples.length - 1]?.sourceS ?? null,
  };

  const intermediateIds = closed
    ? track.stations
        .filter((station) => station.id !== targetStation.id)
        .filter((station) => !startStation || station.id !== startStation.id)
        .map((station) => ({
          id: station.id,
          rep: mainStartS + track.shortestDelta!(mainStartS, station.s),
        }))
        .filter(({ rep }) =>
          direction > 0
            ? rep > mainStartS + 0.05 && rep < targetS - 0.05
            : rep < mainStartS - 0.05 && rep > targetS + 0.05,
        )
        .sort((a, b) => (direction > 0 ? a.rep - b.rep : b.rep - a.rep))
        .map((station) => station.id)
    : track.stations
        .filter((station) => {
          if (station.id === targetStation.id) return false;
          if (startStation && station.id === startStation.id) return false;
          const low = Math.min(mainStartS, targetStation.s, s0);
          const high = Math.max(mainStartS, targetStation.s, s0);
          return station.s > low + 0.05 && station.s < high - 0.05;
        })
        .sort((a, b) => (direction > 0 ? a.s - b.s : b.s - a.s))
        .map((station) => station.id);

  // —— 等弧长重采样（ds=0.25）——
  const rawCumulative: number[] = [0];
  for (let index = 1; index < samples.length; index += 1) {
    rawCumulative.push(
      rawCumulative[index - 1]! + samples[index]!.point.distanceTo(samples[index - 1]!.point),
    );
  }
  const routeLength = Math.max(0.5, rawCumulative[rawCumulative.length - 1]!);
  const DS = 0.25;
  const count = Math.max(8, Math.round(routeLength / DS));
  const points: Vector3[] = [];
  const sourceSList: (number | null)[] = [];
  {
    let cursor = 0;
    for (let index = 0; index <= count; index += 1) {
      const target = (index / count) * routeLength;
      while (cursor < rawCumulative.length - 2 && rawCumulative[cursor + 1]! < target) {
        cursor += 1;
      }
      const span = rawCumulative[cursor + 1]! - rawCumulative[cursor]!;
      const local = span > 1e-12 ? (target - rawCumulative[cursor]!) / span : 0;
      points.push(samples[cursor]!.point.clone().lerp(samples[cursor + 1]!.point, local));
      const a = samples[cursor]!.sourceS;
      const b = samples[cursor + 1]!.sourceS;
      sourceSList.push(a !== null && b !== null ? a + (b - a) * local : null);
    }
  }
  points[0] = startPosition.clone();
  points[count] = endPosition.clone();
  const ds = routeLength / count;
  const tangents: Vector3[] = points.map((_, index) => {
    const low = points[Math.max(0, index - 2)]!;
    const high = points[Math.min(count, index + 2)]!;
    const tangent = high.clone().sub(low);
    return tangent.lengthSq() < 1e-18 ? startForward.clone() : tangent.normalize();
  });
  const curvature = new Float64Array(count + 1);
  for (let index = 0; index <= count; index += 1) {
    const low = Math.max(0, index - 4);
    const high = Math.min(count, index + 4);
    curvature[index] = tangents[low]!.angleTo(tangents[high]!) / Math.max(1e-9, (high - low) * ds);
  }

  // —— 变速剖面（先于方向场）：沿弧长曲率限速 + 加速度受限扫掠 ——
  // v ≤ min(cruise, √(aLat/κ), ωTangent/κ)：弯道减速、直道加速；
  // 方向场的转头速率随后按时间域预算整体拉伸时长，不靠原地等待。
  const cruiseSpeed = clampRange(16 + routeLength * 0.05, 16.5, 22);
  const maxAccel = 10;
  const speedLimit = new Float64Array(count + 1);
  for (let index = 0; index <= count; index += 1) {
    const kappa = Math.max(curvature[index]!, 1e-4);
    speedLimit[index] = Math.max(
      3.0,
      Math.min(cruiseSpeed, Math.sqrt(30 / kappa), 1.6 / kappa),
    );
  }
  for (let pass = 0; pass < 2; pass += 1) {
    const source = Float64Array.from(speedLimit);
    for (let index = 0; index <= count; index += 1) {
      let sum = 0;
      let weightSum = 0;
      for (let offset = -8; offset <= 8; offset += 1) {
        const at = Math.min(count, Math.max(0, index + offset));
        const weight = 1 - Math.abs(offset) / 9;
        sum += source[at]! * weight;
        weightSum += weight;
      }
      speedLimit[index] = sum / weightSum;
    }
  }
  const speeds = Float64Array.from(speedLimit);
  const turnaroundIndex =
    turnaround && turnaroundArc > 0 ? Math.round(turnaroundArc / ds) : -1;
  speeds[count] = 0;
  for (let index = count - 1; index >= 0; index -= 1) {
    speeds[index] = Math.min(speeds[index]!, Math.sqrt(speeds[index + 1]! ** 2 + 2 * maxAccel * ds));
  }
  if (turnaroundIndex > 0 && turnaroundIndex < count) {
    speeds[turnaroundIndex] = 0;
    for (let index = turnaroundIndex - 1; index >= 0; index -= 1) {
      speeds[index] = Math.min(
        speeds[index]!,
        Math.sqrt(speeds[index + 1]! ** 2 + 2 * maxAccel * ds),
      );
    }
  }
  speeds[0] = initialSpeed;
  for (let index = 1; index <= count; index += 1) {
    const accelCap = Math.sqrt(speeds[index - 1]! ** 2 + 2 * maxAccel * ds);
    const brakeFloor = Math.sqrt(Math.max(0, speeds[index - 1]! ** 2 - 2 * maxAccel * ds));
    speeds[index] = Math.max(Math.min(speeds[index]!, accelCap), Math.min(brakeFloor, accelCap));
    if (index === turnaroundIndex) speeds[index] = 0;
  }
  speeds[count] = 0;
  const times = new Float64Array(count + 1);
  for (let index = 1; index <= count; index += 1) {
    const meanSpeed = Math.max(0.3, (speeds[index - 1]! + speeds[index]!) / 2);
    times[index] = times[index - 1]! + ds / meanSpeed;
  }
  const profileDuration = Math.max(0.5, times[count]!);

  // —— 观察方向场：前视弦为基 + 时间域端点修正（余弦窗）——
  // 基方向看向轨道前方一点（pure-pursuit 前视弦，边飞边转）；
  // 出发/抵达朝向与基方向的差用四元数修正按时间分数 τ 的余弦窗
  // 分布到全程（与 G9 同族：角速度余弦调制、端点导数为零）。
  // 反向出发时基方向与当前朝向近反向——修正轴取世界 up 的垂直分量
  // （绕竖直轴回头），避免近反向 slerp 轴不稳定造成的拧头尖峰。
  const lookahead = clampRange(routeLength * 0.2, 7, 13);
  const baseField: Vector3[] = [];
  for (let index = 0; index <= count; index += 1) {
    const s = index * ds;
    const aheadIndex = Math.min(count, Math.round((s + lookahead) / ds));
    const toAhead = points[aheadIndex]!.clone().sub(points[index]!);
    baseField.push(
      toAhead.lengthSq() > 1e-9 ? toAhead.normalize() : tangents[index]!.clone(),
    );
  }
  // 限速跟踪（头部式）：方向场从当前真实朝向出发，以受限角速度
  // 追踪基方向（轨道前方），出发/抵达两端角速度上限余弦渐入渐出。
  // 直接把端点修正四元数叠到旋转的基方向上会让方向走出额外一圈
  // （实测相邻反向总转角 317°，直达只需 135°）；跟踪式只转必要的角，
  // 弯道里视角自然切内圈平滑，不拧头、不突然调视角。
  // 时长迭代：剖面时长装不下必要转角时（短航段反向要回头 135°），
  // 先把时间轴等比拉长再积分方向场——长在滑行上，而不是末端跳变补转。
  let timeScale = 1;
  let field: Vector3[] = [];
  for (let attempt = 0; attempt < 6; attempt += 1) {
    const scaledDuration = profileDuration * timeScale;
    field = [startForward.clone()];
    let current = startForward.clone();
    // 二阶跟踪状态：角速度向量（轴×速率），变化率受限——
    // 角加速度从构造上有界，不靠事后拉伸时长压尖峰。
    let omegaVector = new Vector3();
    for (let index = 1; index <= count; index += 1) {
      const scaledTime = times[index]! * timeScale;
      const tau = times[index]! / profileDuration;
      const dt = Math.max(1e-9, (times[index]! - times[index - 1]!) * timeScale);
      // 目标：基方向，末段渐进吸引到抵达构图朝向。
      // G11 停靠朝向与轨道切向近垂直（看向环内星辰），吸引须更早开始，
      // 否则末段要把视角从轨道前方大角度拧回环内（峰值角速度来源）。
      const endWeightStart = closed ? 0.2 : 0.35;
      const endWeightSpan = closed ? 0.6 : 0.5;
      const endWeight =
        tau <= endWeightStart
          ? 0
          : tau >= endWeightStart + endWeightSpan
            ? 1
            : 0.5 * (1 - Math.cos((Math.PI * (tau - endWeightStart)) / endWeightSpan));
      // 目标 = 直达转头（G9 余弦调制 slerp）与轨道前视的混合：
      // 纯跟轨道切向会把每段弯道的总转角全转一遍（实测 280°），
      // 混合后视角仍偏向轨道前方、弯道切内圈，总转角接近直达量级。
      const directU =
        tau -
        (0.52 / (2 * Math.PI)) * Math.sin(2 * Math.PI * tau) -
        (0.16 / (4 * Math.PI)) * Math.sin(4 * Math.PI * tau);
      const direct = slerpDirection(startForward, endForward, directU);
      // G11 基方向权重更低：停靠朝向看向环内，轨道前视只作偏向参考，
      // 权重过高会让视角先转到轨道方向再转回星辰，多转一圈冤枉角。
      const blendedGoal = slerpDirection(direct, baseField[index]!, closed ? (turnaround ? 0.1 : 0.25) : 0.5);
      const goal =
        endWeight > 0
          ? slerpDirection(blendedGoal, endForward, endWeight)
          : blendedGoal;
      const rampIn = Math.min(1, scaledTime / 2.8);
      const rampOut = Math.min(1, Math.max(0, (scaledDuration - scaledTime) / 1.6));
      let omegaMax = (closed ? 0.84 : 0.95) * Math.sin((Math.PI / 2) * Math.min(rampIn, Math.max(rampOut, 0.45)));
      // 截止感知：剩余转角必须能在剩余时间内转完，否则末端钉死会跳变。
      const remaining = Math.max(0.15, scaledDuration - scaledTime);
      if (tau > 0.45) {
        const required = (current.angleTo(endForward) / remaining) * 1.7;
        omegaMax = Math.max(omegaMax, Math.min(required, 1.2));
      }
      const angle = current.angleTo(goal);
      const axis = new Vector3().crossVectors(current, goal);
      const desiredOmega =
        angle > 1e-9 && axis.lengthSq() > 1e-14
          ? axis.normalize().multiplyScalar(Math.min(omegaMax, 2.0 * angle))
          : new Vector3();
      const alphaMax = 1.1 * (0.35 + 0.65 * Math.min(1, scaledTime / 1.5));
      const deltaOmega = desiredOmega.clone().sub(omegaVector);
      const deltaLength = deltaOmega.length();
      const maxDelta = alphaMax * dt;
      if (deltaLength > maxDelta && deltaLength > 1e-12) {
        deltaOmega.multiplyScalar(maxDelta / deltaLength);
      }
      omegaVector = omegaVector.clone().add(deltaOmega);
      const rate = omegaVector.length();
      if (rate > 1e-9) {
        current = current
          .clone()
          .applyAxisAngle(omegaVector.clone().divideScalar(rate), rate * dt)
          .normalize();
      }
      field.push(current.clone());
    }
    const residual = field[count]!.angleTo(endForward);
    if (residual < (closed && turnaround ? 0.22 : 0.1) || timeScale > 3.2) break;
    timeScale *= 1 + Math.min(0.8, residual * 0.55);
  }
  if (timeScale !== 1) {
    for (let index = 0; index <= count; index += 1) {
      times[index]! *= timeScale;
      speeds[index]! /= timeScale;
    }
  }
  const fieldDuration = profileDuration * timeScale;
  field[0] = startForward.clone();
  // 末端残差分布修正：把跟踪剩余的小角度摊到最后 20% 时间里转完，
  // 端点精确且不跳变（直接钉死会在最后一格形成角加速度尖峰）。
  {
    const residualAngle = field[count]!.angleTo(endForward);
    const residualAxis = new Vector3().crossVectors(field[count]!, endForward);
    if (residualAngle > 1e-9 && residualAxis.lengthSq() > 1e-14) {
      residualAxis.normalize();
      for (let index = 0; index <= count; index += 1) {
        const tau = times[index]! / fieldDuration;
        if (tau <= 0.8) continue;
        const local = Math.min(1, (tau - 0.8) / 0.2);
        const weight = local * local * (3 - 2 * local);
        field[index] = field[index]!
          .clone()
          .applyAxisAngle(residualAxis, residualAngle * weight)
          .normalize();
      }
    }
  }
  field[count] = endForward.clone();

  // 滚转对齐绕行（与 G9 同手法）：方向场只给前方向，滚转由求解器
  // 平行传输；若传输到终点的 up 与抵达构图 up 差很多，outro 融合
  // 会在中途把滚转差一次补回来（实测角速度饱和的来源）。给方向场
  // 加 sin² 包络的小绕行（端点值与导数皆零），搜索使滚转差最小的绕行量。
  {
    const worldUp = new Vector3(0, 1, 0);
    const projectedUp = (direction: Vector3): Vector3 => {
      const projected = worldUp.clone().addScaledVector(direction, -worldUp.dot(direction));
      return projected.lengthSq() < 1e-9 ? new Vector3(0, 0, 1) : projected.normalize();
    };
    const detourAxisA = new Vector3().crossVectors(startForward, endForward);
    if (detourAxisA.lengthSq() < 1e-9) detourAxisA.crossVectors(startForward, worldUp);
    if (detourAxisA.lengthSq() < 1e-9) detourAxisA.set(1, 0, 0);
    detourAxisA.normalize();
    const midDirection = field[Math.floor(count / 2)]!.clone();
    const detourAxisB = new Vector3().crossVectors(detourAxisA, midDirection).normalize();
    const desiredEndUp = projectedUp(endForward);
    const applyDetour = (a: number, b: number): Vector3[] =>
      field.map((direction, index) => {
        const tau = times[index]! / fieldDuration;
        const envelope = Math.sin(Math.PI * Math.min(1, Math.max(0, tau))) ** 2;
        if (envelope < 1e-6 || (a === 0 && b === 0)) return direction.clone();
        return direction
          .clone()
          .addScaledVector(detourAxisA, a * envelope)
          .addScaledVector(detourAxisB, b * envelope)
          .normalize();
      });
    let best = { a: 0, b: 0, score: Number.POSITIVE_INFINITY };
    for (let a = -0.64; a <= 0.6401; a += 0.16) {
      for (let b = -0.64; b <= 0.6401; b += 0.16) {
        const candidateField = applyDetour(a, b);
        const transportedUp = projectedUp(startForward);
        let previous = candidateField[0]!.clone();
        let turn = 0;
        const step = Math.max(1, Math.floor(count / 128));
        for (let index = step; index <= count; index += step) {
          const direction = candidateField[index]!;
          turn += direction.angleTo(previous);
          const axis = new Vector3().crossVectors(previous, direction);
          const angle = previous.angleTo(direction);
          if (axis.lengthSq() > 1e-14 && angle > 1e-9) {
            transportedUp.applyAxisAngle(axis.normalize(), angle);
          }
          transportedUp.addScaledVector(direction, -transportedUp.dot(direction));
          if (transportedUp.lengthSq() > 1e-12) transportedUp.normalize();
          previous = direction.clone();
        }
        const rollMismatch = transportedUp.angleTo(desiredEndUp);
        const score = rollMismatch * 2.6 + turn * 0.35 + (a * a + b * b) * 0.35;
        if (score < best.score) best = { a, b, score };
      }
    }
    if (best.a !== 0 || best.b !== 0) {
      const detoured = applyDetour(best.a, best.b);
      for (let index = 0; index <= count; index += 1) field[index] = detoured[index]!;
      field[0] = startForward.clone();
      field[count] = endForward.clone();
    }
  }

  // 角速度/角加速度预算：方向场实测峰值超限就整体等比放慢
  // （剖面形状不变、长在滑行上），与 G9 的时长预算同口径。
  let peakOmega = 0;
  let peakAlpha = 0;
  {
    // 均匀 τ 网格量测（与 G9 同口径）：弧长采样在低速段 dt 极小，
    // 逐采样差分会把采样抖动放大成假的角加速度尖峰。
    const grid = 256;
    const fieldAtTau = (tau: number): Vector3 => {
      const target = tau * fieldDuration;
      let low = 0;
      let high = count;
      while (low < high - 1) {
        const mid = (low + high) >> 1;
        if (times[mid]! < target) low = mid;
        else high = mid;
      }
      const span = Math.max(1e-9, times[high]! - times[low]!);
      return slerpDirection(field[low]!, field[high]!, (target - times[low]!) / span);
    };
    let previous = fieldAtTau(0);
    let previousOmega = 0;
    for (let index = 1; index <= grid; index += 1) {
      const current = fieldAtTau(index / grid);
      const dt = fieldDuration / grid;
      const omega = current.angleTo(previous) / dt;
      peakOmega = Math.max(peakOmega, omega);
      if (index > 1) peakAlpha = Math.max(peakAlpha, Math.abs(omega - previousOmega) / dt);
      previousOmega = omega;
      previous = current;
    }
  }
  const stretch = clampRange(
    Math.max(peakOmega / (closed ? 0.82 : 1.0), Math.sqrt(peakAlpha / (closed ? 1.15 : 1.3))),
    1,
    2.4,
  );
  const duration = fieldDuration * stretch;
  for (let index = 0; index <= count; index += 1) {
    times[index]! *= stretch;
    speeds[index]! /= stretch;
  }
  // 时长被转角拉长时把时间表向匀速压平（与 G9 同手法）：均速不变，
  // 但出发/抵达两端不再长时间低于 1u/s——长在持续滑行上，不靠等待。
  const totalScale = duration / Math.max(1e-9, profileDuration);
  const flatten = Math.min(0.65, Math.max(0, (totalScale - 1) * 0.6));
  if (flatten > 0) {
    for (let index = 0; index <= count; index += 1) {
      times[index] = times[index]! * (1 - flatten) + (index / count) * duration * flatten;
    }
  }
  const positions: number[] = [];
  const timeFractions: number[] = [];
  for (let index = 0; index <= count; index += 1) {
    positions.push(index / count);
    timeFractions.push(times[index]! / duration);
  }
  if (positions[positions.length - 1] !== 1) {
    positions.push(1);
    timeFractions.push(1);
  }
  const peakSpeed = Math.max(...speeds);

  // —— 偏离量测：主轨段应 ≈0（中心线），并线/进站段如实报告 ——
  let mainTrackDeviation = 0;
  let maxTrackDeviation = 0;
  for (let index = 0; index <= count; index += 2) {
    const deviation = track.project(points[index]!).distance;
    maxTrackDeviation = Math.max(maxTrackDeviation, deviation);
    if (sourceSList[index] !== null) {
      mainTrackDeviation = Math.max(mainTrackDeviation, deviation);
    }
  }

  const positionAtQ = (q: number, out = new Vector3()): Vector3 => {
    const scaled = clamp01(q) * count;
    const index = Math.min(count - 1, Math.floor(scaled));
    const u = scaled - index;
    const u2 = u * u;
    const u3 = u2 * u;
    return out
      .copy(points[index]!)
      .multiplyScalar(2 * u3 - 3 * u2 + 1)
      .addScaledVector(tangents[index]!, (u3 - 2 * u2 + u) * ds)
      .addScaledVector(points[index + 1]!, -2 * u3 + 3 * u2)
      .addScaledVector(tangents[index + 1]!, (u3 - u2) * ds);
  };
  const forwardAt = (q: number, out = new Vector3()): Vector3 => {
    const scaled = clamp01(q) * count;
    const index = Math.min(count - 1, Math.floor(scaled));
    return out.copy(slerpDirection(field[index]!, field[index + 1]!, scaled - index));
  };

  let railDeviation = 0;
  const scratch = new Vector3();
  for (let index = 0; index <= 256; index += 1) {
    const q = index / 256;
    positionAtQ(q, scratch);
    railDeviation = Math.max(railDeviation, scratch.distanceTo(sampler.sample(leg, q).rail));
  }

  return {
    meta: closed
      ? {
          id: 'G11',
          label: 'G11 少弯折轨道（实验）',
          pathPolicy: 'outer-loop-track',
          forwardPolicy: 'look-field',
          controlSpacing: 0,
          note: '实验候选（非默认）：大外圈缓弯闭环包络七星，停靠点双向一致，沿较短弧行进、返回沿线走回。',
        }
      : {
          id: 'G10',
          label: 'G10 轨道过山车（实验）',
          pathPolicy: 'global-track-roller-coaster',
          forwardPolicy: 'look-field',
          controlSpacing: 0,
          note: '实验候选（非默认）：平滑外圈轨道常显，沿轨经过中间站、返回沿线走回，弯道减速直道加速。',
        },
    arcLength: routeLength,
    maxRailDeviation: railDeviation,
    endpoints: {
      startPosition: startPosition.clone(),
      endPosition: endPosition.clone(),
      startSource: 'caller',
      startTangent: tangents[0]!.clone(),
      endTangent: tangents[count]!.clone(),
      orientationSource: 'controller-fusion',
    },
    curveFingerprint: fingerprintPath(positionAtQ),
    positionAt: (q, out = new Vector3()) => {
      if (q <= 0) return out.copy(startPosition);
      if (q >= 1) return out.copy(endPosition);
      return positionAtQ(q, out);
    },
    forwardAt,
    railAt: (q, out = new Vector3()) => out.copy(sampler.sample(leg, clamp01(q)).rail),
    suggestedDuration: duration,
    speedShapingGain: 0,
    timeTable: { positions, times: timeFractions },
    fusionWindows: { introEnd: 0.08, outroStart: 0.5 },
    peakSpeed,
    trackRoute: {
      intermediateIds,
      mainTrackDeviation,
      maxTrackDeviation,
      seatOffset: Math.hypot(track.seatHeight, track.railHalfGauge),
      direction,
      turnaround,
      trackLength: track.totalLength,
      closedLoop: closed,
      dockDistance: targetStation.dockDistance,
      arcDistance: initialArcDistance,
    },
    arrivalOverride: closed
      ? {
          position: endPosition.clone(),
          travelDirection: track
            .tangentAt(targetS, new Vector3())
            .multiplyScalar(direction)
            .normalize(),
        }
      : undefined,
  } satisfies CameraPathCandidate;
}

function createG12Candidate(
  input: CandidateInput,
  sampler: OrbitSampler,
  leg: OrbitLeg,
  startPosition: Vector3,
  id: 'G12' | 'G13' | 'G14' | 'G15' | 'G16' | 'G17' | 'G18' | 'G19' | 'G20' | 'G21' = 'G12',
): CameraPathCandidate {
  const tuning = input.tuning ?? DEFAULT_TUNING;
  // G16/G17 八字网络（脊线+双车道+交叉帽）；其余为外圈网络。
  const figureEight = id === 'G16' || id === 'G17' || id === 'G18' || id === 'G19' || id === 'G20' || id === 'G21'
    ? createFigureEightNetwork(input.plan, { terminalDock: id === 'G18' || id === 'G19' || id === 'G20' || id === 'G21' })
    : null;
  const network = figureEight ?? createTrackNetwork(input.plan, tuning);
  const targetNode = network.nodeById(leg.toId);
  const startForward = input.startForward?.clone().normalize()
    ?? targetNode.star.clone().sub(startPosition).normalize();
  const routeInput = {
    targetStationId: leg.toId,
    startPosition: startPosition.clone(),
    startForward,
    startVelocity: input.startVelocity?.clone() ?? new Vector3(),
    startAccel: new Vector3(),
    limits: CAMERA_CORE_LIMITS,
  };
  const route = figureEight
    ? buildFigureEightRoute({ network: figureEight, ...routeInput })
    : buildRoute({ network, ...routeInput });
  const endLookAt = input.endLookAt?.clone() ?? targetNode.star.clone();
  const endForward = endLookAt.sub(route.targetPosition).normalize();
  const positionAt = (q: number, out = new Vector3()): Vector3 => {
    if (q <= 0) return out.copy(startPosition);
    if (q >= 1) return out.copy(route.targetPosition);
    return route.positionAt(clamp01(q) * route.length, out);
  };
  let railDeviation = 0;
  const scratch = new Vector3();
  for (let index = 0; index <= 256; index += 1) {
    const q = index / 256;
    positionAt(q, scratch);
    railDeviation = Math.max(railDeviation, scratch.distanceTo(sampler.sample(leg, q).rail));
  }
  const dockSide = route.lane === 'outbound' ? targetNode.outbound : targetNode.return;
  return {
    meta: {
      id,
      label: id === 'G21'
        ? 'G21 单向前行·终局展示·进入登录（实验）'
        : id === 'G20'
        ? 'G20 完成后直飞·入场前移（实验）'
        : id === 'G19'
        ? 'G19 空星空入场·首星渐入（实验）'
        : id === 'G18'
        ? 'G18 关键逻辑修复·星旋入场（实验）'
        : id === 'G17'
          ? 'G17 贝塞尔变速·大角度速度感（实验）'
        : id === 'G16'
          ? 'G16 八字回程·沿节点路线（实验）'
        : id === 'G15'
          ? 'G15 无尖角图案·终局拉起（实验）'
        : id === 'G14'
          ? 'G14 终局拉起·出发即动（实验）'
        : id === 'G13'
          ? 'G13 随机图案·边飞边转（实验）'
          : 'G12 新摄影机核心（实验）',
      pathPolicy: id === 'G21'
        ? 'forward-only-finale-login'
        : id === 'G20'
        ? 'figure-eight-direct-after-complete'
        : id === 'G19'
        ? 'figure-eight-empty-sky-entry'
        : id === 'G18'
        ? 'figure-eight-spiral-entry'
        : id === 'G17'
          ? 'figure-eight-bezier-speed'
        : id === 'G16'
          ? 'figure-eight-node-route'
        : id === 'G12' ? 'dual-lane-mainline-core' : 'dual-lane-random-pattern-core',
      forwardPolicy: 'look-field',
      controlSpacing: 0,
      note: id === 'G21'
        ? '实验候选（非默认）：简化流程——只能向前逐星走（无上一个/回程/自由探索/完成后直飞），到 07 拉起完整展示，hover 节点看信息，终局有「进入登录」；图案四方案探索（圆相/北斗/锦鲤/旋涡，Lab 可切换，未定版）；空星空入场前移/单主线/贝塞尔变速/节点介绍常显/终局拉起保留 G20。正式默认仍 G7。'
        : id === 'G20'
        ? '实验候选（非默认）：G19 空星空入场/星旋/八字回程/贝塞尔变速保留；完成后点击任意节点直接转到对应方向直飞停靠，前一个/后一个按钮普通沿线飞行；抵达最后一颗不早弹完成/重来，终局完全拉起停稳后才展示选项；节点介绍抵达后常显直到离开；入场前移感修复（星空后退积分偏移、首星迎面变大、FOV 微收窄、星尘径向后退加强）。正式默认仍 G7。'
        : id === 'G19'
        ? '实验候选（非默认）：空星空入场（开始不展示完整星轨/七星，只有背景星尘+文案；点击开始相机真实向前 dolly 约 8.4s，首星渐亮渐大进入视野、主线逐段生长，抵达 01）；星空后退底层（四层视差+速度拖尾，Lab 可调、默认克制）；G18 星旋/终点真抵达/回程前视/贝塞尔变速/八字回程全部保留。正式默认仍 G7。'
        : id === 'G18'
        ? '实验候选（非默认）：G17 贝塞尔变速/速度感/八字回程保留；入场界面+入场构图（切 G18 重置旅程到入场，点击开始才飞第一颗星）；终点近停靠贴近最后一颗星、终局停留后拉起；对数螺旋星旋图案（航向总转角默认种子 209°、24 种子中位 226°）；回程路线前视观察（视觉中心在路线前方，不以身后为轴心）。正式默认仍 G7。'
        : id === 'G17'
        ? '实验候选（非默认）：G16 八字回程保留；每两个节点之间一条 cubic-bezier 速度钟形完成完整变速，FOV/banking/星尘速度感可开关；图案加大弯曲。正式默认仍 G7。'
        : id === 'G16'
        ? '实验候选（非默认）：无外圈，唯一主线=连接01–07的节点路线常显；去程沿路线一侧、终点交叉到对面车道回程、起点再交叉接回（八字环），反向点击在星处交叉换道沿线返回。正式默认仍 G7。'
        : id === 'G15'
          ? '实验候选（非默认）：G14 全部行为 + 无尖角随机图案（谐波脊线+内角/曲率硬约束，金轨不再小角度折返）。正式默认仍 G7。'
        : id === 'G14'
          ? '实验候选（非默认）：G13 随机图案 + 终局垂直长轴抬高拉起（全轨张开）+ ribbon 主线远距离可见 + 出发即动（预规划+更高 jerk 预算）。正式默认仍 G7。'
        : id === 'G13'
          ? '实验候选（非默认）：七顶点种子随机图案（金轨/主线/停靠随图案生成）+ 边飞边转 + 距离缩放限速（近短时不冲刺）+ 终局拉远全景、沿回程车道返回。正式默认仍 G7。'
          : '实验候选（非默认）：正式画面只有一根主线常显；去/回双车道为内部概念（返回走回程车道），jerk 受限 S 曲线 + 角量受限观察方向，开发者调试视图在 Camera Lab 常驻可开关。',
    },
    arcLength: route.length,
    maxRailDeviation: railDeviation,
    endpoints: {
      startPosition: startPosition.clone(),
      endPosition: route.targetPosition.clone(),
      startSource: 'caller',
      startTangent: route.startTangent.clone(),
      endTangent: route.endTangent.clone(),
      orientationSource: 'controller-fusion',
    },
    curveFingerprint: fingerprintPath(positionAt),
    positionAt,
    forwardAt: (q, out = new Vector3()) => {
      const u = clamp01(q);
      const weight = u * u * u * (u * (u * 6 - 15) + 10);
      return out.copy(slerpDirection(startForward, endForward, weight));
    },
    railAt: (q, out = new Vector3()) => out.copy(sampler.sample(leg, clamp01(q)).rail),
    trackRoute: {
      intermediateIds: route.intermediateIds,
      mainTrackDeviation: route.laneDeviation,
      maxTrackDeviation: route.maxMainOffset,
      seatOffset: network.laneOffset,
      direction: route.direction,
      turnaround: route.turnaround,
      trackLength: network.totalLength,
      closedLoop: true,
      dockDistance: dockSide.dockDistance,
      arcDistance: route.length,
    },
    arrivalOverride: {
      position: route.targetPosition.clone(),
      travelDirection: route.endTangent.clone(),
    },
  } satisfies CameraPathCandidate;
}

function clampRange(value: number, low: number, high: number): number {
  return Math.min(high, Math.max(low, value));
}

/** 单位向量球面插值（含近反向时的任意垂直轴处理）。 */
function slerpDirection(from: Vector3, to: Vector3, weight: number): Vector3 {
  const clamped = clamp01(weight);
  if (clamped <= 0) return from.clone().normalize();
  if (clamped >= 1) return to.clone().normalize();
  const angle = from.angleTo(to);
  if (angle < 1e-9) return from.clone().normalize();
  const axis = new Vector3().crossVectors(from, to);
  if (axis.lengthSq() < 1e-12) {
    axis.crossVectors(from, new Vector3(0, 1, 0));
    if (axis.lengthSq() < 1e-12) axis.set(1, 0, 0);
  }
  return from.clone().applyAxisAngle(axis.normalize(), angle * clamped).normalize();
}

function routeArcLength(samples: readonly { point: Vector3 }[]): number {
  let total = 0;
  for (let index = 1; index < samples.length; index += 1) {
    total += samples[index]!.point.distanceTo(samples[index - 1]!.point);
  }
  return total;
}


/** 曲线指纹：位置函数的 16 点定点折叠（同一曲线同值，换线必变）。 */
function fingerprintPath(positionAt: (q: number, out?: Vector3) => Vector3): number {
  let hash = 2166136261;
  const probe = new Vector3();
  for (let index = 0; index <= 16; index += 1) {
    positionAt(index / 16, probe);
    for (const value of [probe.x, probe.y, probe.z]) {
      const scaled = Math.round(value * 1e4);
      hash = (Math.imul(hash, 16777619) ^ (scaled & 0x7fffffff)) >>> 0;
    }
  }
  return hash;
}

/** 把「候选自己的 q ∈ [0,1]」映射到「曲线弧长比例」。 */
function mapQ(path: BuiltPath, q: number): number {
  return path.qStart + (path.qEnd - path.qStart) * q;
}

/** 三个候选的身份（证据与 UI 共用的唯一清单）。 */
export const PATH_CANDIDATES: readonly PathCandidateMeta[] = [
  {
    id: 'G2',
    label: 'G2 连续伴轨（对照）',
    pathPolicy: 'rail+companion',
    forwardPolicy: 'instant-tangent',
    controlSpacing: 0,
    note: '历史基线（Lab 对照）。',
  },
  {
    id: 'G4',
    label: 'G4 等弧长样条（星轨不变）',
    pathPolicy: `spline(${G4_CONTROL_SPACING}u)`,
    forwardPolicy: 'path-tangent',
    controlSpacing: G4_CONTROL_SPACING,
    note: '只改镜头自身路径。',
  },
  {
    id: 'G5',
    label: 'G5 样条 + 前视弦',
    pathPolicy: `spline(${G5_CONTROL_SPACING}u)`,
    forwardPolicy: 'look-field',
    controlSpacing: G5_CONTROL_SPACING,
    note: '路径与前视方向同时优化。',
  },
  {
    id: 'G7',
    label: 'G7 电影式独立路径',
    pathPolicy: 'cinematic-spline',
    forwardPolicy: 'look-field',
    controlSpacing: 0,
    note: '正式默认。不采样金轨：独立弧线 + 自身弧长定时长 + 曲率降速 + 目标吸引前视。',
  },
  {
    id: 'G8',
    label: 'G8 外圈变速（实验）',
    pathPolicy: 'outer-arc-variable-speed',
    forwardPolicy: 'look-field',
    controlSpacing: 0,
    note: '实验候选（非默认）：外圈大半径转弯 + 距离/曲率变速剖面 + 方向场端点对齐、按时间均匀转头。',
  },
  {
    id: 'G9',
    label: 'G9 全程外圈·边飞边转（实验）',
    pathPolicy: 'clothoid-outer-arc',
    forwardPolicy: 'look-field',
    controlSpacing: 0,
    note: '实验候选（非默认）：航向积分外圈弧全程不抄近道 + 余弦调制角速度边飞边转，时长以效果为准。',
  },
  {
    id: 'G10',
    label: 'G10 轨道过山车（实验）',
    pathPolicy: 'global-track-roller-coaster',
    forwardPolicy: 'look-field',
    controlSpacing: 0,
    note: '实验候选（非默认）：平滑外圈轨道常显，沿轨经过中间站、返回沿线走回，弯道减速直道加速。',
  },
  {
    id: 'G11',
    label: 'G11 少弯折轨道（实验）',
    pathPolicy: 'outer-loop-track',
    forwardPolicy: 'look-field',
    controlSpacing: 0,
    note: '实验候选（非默认）：大外圈缓弯闭环包络七星（总曲率约 G10 一半、转弯不反向），停靠点双向一致，沿较短弧行进。',
  },
  {
    id: 'G12',
    label: 'G12 新摄影机核心（实验）',
    pathPolicy: 'dual-lane-mainline-core',
    forwardPolicy: 'look-field',
    controlSpacing: 0,
    note: '实验候选（非默认）：单主线常显 + 内部去/回双车道（返回走回程车道）+ jerk 受限新核心；开发者调试视图常驻 Camera Lab。正式默认仍 G7。',
  },
  {
    id: 'G13',
    label: 'G13 随机图案·边飞边转（实验）',
    pathPolicy: 'dual-lane-random-pattern-core',
    forwardPolicy: 'look-field',
    controlSpacing: 0,
    note: '实验候选（非默认）：七顶点种子随机图案 + 边飞边转（鼠标视差平滑淡出）+ 距离缩放限速（近短时、远可慢）+ 终局拉远全景、沿已有线路返回。正式默认仍 G7。',
  },
  {
    id: 'G14',
    label: 'G14 终局拉起·出发即动（实验）',
    pathPolicy: 'dual-lane-random-pattern-core',
    forwardPolicy: 'look-field',
    controlSpacing: 0,
    note: '实验候选（非默认）：G13 随机图案 + 终局垂直长轴抬高 42° 拉起（全轨张开、竖屏星链竖置）+ ribbon 主线/金轨远距离可见 + 出发即动（点击预规划、转头进度前移）。正式默认仍 G7。',
  },
  {
    id: 'G15',
    label: 'G15 无尖角图案·终局拉起（实验）',
    pathPolicy: 'dual-lane-random-pattern-core',
    forwardPolicy: 'look-field',
    controlSpacing: 0,
    note: '实验候选（非默认）：G14 全部行为（终局拉起/ribbon/出发即动）+ 无尖角随机图案：低频谐波脊线生成，顶点内角≥128°、金轨 2u 转角≤30°、金轨最小半径≥4u、主线最小半径≥11u 硬约束。正式默认仍 G7。',
  },
  {
    id: 'G16',
    label: 'G16 八字回程·沿节点路线（实验）',
    pathPolicy: 'figure-eight-node-route',
    forwardPolicy: 'look-field',
    controlSpacing: 0,
    note: '实验候选（非默认）：无外部大圈，唯一主线=连接01–07的节点路线（C2样条脊线）常显；相机沿路线本身逐星飞行，去程一侧、终点交叉到对面车道回程、起点再交叉接回成八字环；无尖角图案/终局拉起/出发即动/调试多线保留。正式默认仍 G7。',
  },
  {
    id: 'G17',
    label: 'G17 贝塞尔变速·大角度速度感（实验）',
    pathPolicy: 'figure-eight-bezier-speed',
    forwardPolicy: 'look-field',
    controlSpacing: 0,
    note: '实验候选（非默认）：G16 八字回程保留；每两个节点之间一条 cubic-bezier 速度钟形完成完整变速（出发加速/中段达峰/接近减速，中间星降速过站，形状 Lab 可调，调试视图显示速度-时间曲线）；FOV 随速度呼吸（≤+6°）+ banking 压弯（≤5.5°）+ 星尘流速（≤2.2 倍）可开关；图案加大 S 弯与高低起伏（最大弦转角中位约 57° vs G15 约 25°，内角下限 112° 守无尖点）。正式默认仍 G7。',
  },
  {
    id: 'G18',
    label: 'G18 关键逻辑修复·星旋入场（实验）',
    pathPolicy: 'figure-eight-spiral-entry',
    forwardPolicy: 'look-field',
    controlSpacing: 0,
    note: '实验候选（非默认）：修复 G17 五个关键逻辑问题——入场界面缺失（切 G18 回到入场构图+入场界面，点击开始飞第一颗星，不再直飞第二颗）；终点近停靠贴近最后一颗星且终局停留后拉起（真正抵达最后）；对数螺旋星旋图案（俯视星系旋臂，航向总转角默认种子 209°、24 种子中位 226° vs G17 摆幅 94°，内角≥108°守无尖点）；回程路线前视观察（视觉中心在路线前方，不以身后为轴心旋转）。贝塞尔变速/FOV/banking/星尘/八字回程/单主线保留。正式默认仍 G7。',
  },
  {
    id: 'G19',
    label: 'G19 空星空入场·首星渐入（实验）',
    pathPolicy: 'figure-eight-empty-sky-entry',
    forwardPolicy: 'look-field',
    controlSpacing: 0,
    note: '实验候选（非默认）：开始是空星空（不展示完整星轨/七星全貌，只有背景星尘+入场文案/开始按钮）；点击开始相机真实向前 dolly-in 约 8.4s（cubic-bezier 变速、边飞边转、文案淡出、FOV 呼吸），第一颗星渐渐进入视野（远到近、暗到亮、小到大、光晕渐强），主线自首星逐段生长，抵达 01 停靠；后续星/线随旅程渐次显现、终局全显。星空后退底层提前实现（远/亮/中/近四层视差增益+速度驱动拖尾+wrap 回收，Lab 开关与强度滑杆，默认克制，正式飞行可复用）。G18 星旋图案/终点真抵达/终局停留/回程前视/贝塞尔变速/八字回程/单主线保留。正式默认仍 G7。',
  },
  {
    id: 'G20',
    label: 'G20 完成后直飞·入场前移（实验）',
    pathPolicy: 'figure-eight-direct-after-complete',
    forwardPolicy: 'look-field',
    controlSpacing: 0,
    note: '实验候选（非默认）：完成后点击任意节点直接转到对应方向角度直飞过去停靠看星（不绕八字线）；前一个/后一个使用普通沿线飞行（八字/贝塞尔）；到最后一个节点不早展示完成/重来一遍，等终局完全拉起来停稳后再展示选项；节点介绍到节点后一直展示直到离开；入场明确向前穿梭（星尘向后退、首星迎面变大、视差方向修正）。空星空入场/单主线/八字回程第一遍/贝塞尔变速/速度感/星旋/终局拉起重走/调试多线保留。正式默认仍 G7。',
  },
  {
    id: 'G21',
    label: 'G21 单向前行·终局展示·进入登录（实验）',
    pathPolicy: 'forward-only-finale-login',
    forwardPolicy: 'look-field',
    controlSpacing: 0,
    note: '实验候选（非默认）：降低工作量简化流程——只能一直向前逐星走，不能回上一个节点，无自由探索、无完成后直飞；最后拉起完整展示全图，鼠标经过（移动端点按）哪个节点展示哪个节点信息；终局有「进入登录」选项，登录前端完整流程（本地模拟、未接后端）后进入后续内容/游戏入口骨架。图案改为四方案设计探索（圆相一笔/北斗勺形/锦鲤双弧/旋涡星系臂，Lab 可切换对比，未定版）。空星空入场前移/单主线/贝塞尔变速/速度感/节点介绍常显/终局拉起保留。正式默认仍 G7。',
  },
];

export const PATH_CANDIDATE_IDS: readonly PathCandidateId[] = ['G2', 'G4', 'G5', 'G7', 'G8', 'G9', 'G10', 'G11', 'G12', 'G13', 'G14', 'G15', 'G16', 'G17', 'G18', 'G19', 'G20', 'G21'];
