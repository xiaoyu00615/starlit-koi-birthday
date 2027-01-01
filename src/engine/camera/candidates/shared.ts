import { CatmullRomCurve3, Vector3 } from 'three';

import type { OrbitLeg, OrbitPlan } from '../../orbit/OrbitPlan';
import { type OrbitSampler } from '../../orbit/OrbitSampler';
import { buildArcTable, type ArcTable } from '../../orbit/ArcTable';
import { CAMERA_TUNING, type CameraTuning } from '../CameraConfig';
import type { PathCandidateMeta } from '../candidateMeta';

/**
 * 候选共享层（G22 模块化拆分自 CameraPathCandidates.ts）：
 * 类型、时间组装、采样/样条/指纹等共用工具。各候选构造器
 * 在同目录 g7/g8/g9/track/core 文件，互不 import。
 */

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

export const DEFAULT_TUNING = CAMERA_TUNING;

/** G4 控制点间距：6 世界单位（≈ 一个 8 s 航段的中段步长的 100 倍）。 */
export const G4_CONTROL_SPACING = 6;
/**
 * G5 的路径间距与 G4 相同。
 *
 * 试过更粗（11 u）：对折返型路径（`wish→encounter`）只有 5–6 个控制点，
 * centripetal Catmull-Rom 会在一个采样点之间把曲线**折回去**
 * （实测切向在 0.076 u 内反转 108°）。G5 的第二个自由度放在**前视方向场**上，
 * 不放在「让路径更粗」上——那样换来的不是平滑，是折角。
 */
export const G5_CONTROL_SPACING = G4_CONTROL_SPACING;
/**
 * G5 的前视距离（世界单位）。
 *
 * 7.5 u ≈ 巡航 11.5 u/s 下 0.65 s 的路程：短到仍然「看着前方」，
 * 长到足以把一段弧的转向摊成一条弦，从而比瞬时切向更平。
 */
export const G5_LOOK_DISTANCE = 7.5;

/**
 * G5 前视弦相对路径切向的偏离上限（弧度）。
 *
 * 25° 是「提前看向拐点」与「还在看前方」的分界：再大就会在发夹弯上
 * 出现镜头侧着飞甚至倒着看的读数。
 */
export const G5_LOOK_MAX_DEVIATION = (25 * Math.PI) / 180;

export function clamp01(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return value < 0 ? 0 : value > 1 ? 1 : value;
}

/**
 * 从 G2 路径上按弧长等距抽控制点。
 *
 * 抽点是**沿弧长**而不是沿 q：`q` 是进度，G2 的进度在金轨上是等 u，
 * 而 `‖dR/du‖` 摆动 107%（§5-②），沿 q 抽会把采样噪声原样带进样条。
 */
export function sampleStations(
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
export function buildPinnedCurve(points: Vector3[], head: Vector3 | null, tail: Vector3 | null): CatmullRomCurve3 {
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

export type BuiltPath = {
  curve: CatmullRomCurve3;
  table: ArcTable;
  /** 把「含虚拟端点的曲线参数」映射回「真实段 [qStart, qEnd] 上的 q」。 */
  qStart: number;
  qEnd: number;
  curveLength: number;
};

export function buildPath(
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
export function arcOfControlPoint(table: ArcTable, index: number, totalPoints: number): number {
  const t = totalPoints > 1 ? index / (totalPoints - 1) : 0;
  // CatmullRomCurve3 的 getPoint(t) 在 t = i/(n-1) 处正好落在第 i 个控制点。
  return cumulativeArcAt(table, t);
}

/** 曲线参数 t 处的累计弧长（在弧长表上二分）。 */
export function cumulativeArcAt(table: ArcTable, t: number): number {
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

export function clampRange(value: number, low: number, high: number): number {
  return Math.min(high, Math.max(low, value));
}

/** 单位向量球面插值（含近反向时的任意垂直轴处理）。 */
export function slerpDirection(from: Vector3, to: Vector3, weight: number): Vector3 {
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

export function routeArcLength(samples: readonly { point: Vector3 }[]): number {
  let total = 0;
  for (let index = 1; index < samples.length; index += 1) {
    total += samples[index]!.point.distanceTo(samples[index - 1]!.point);
  }
  return total;
}


/** 曲线指纹：位置函数的 16 点定点折叠（同一曲线同值，换线必变）。 */
export function fingerprintPath(positionAt: (q: number, out?: Vector3) => Vector3): number {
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
export function mapQ(path: BuiltPath, q: number): number {
  return path.qStart + (path.qEnd - path.qStart) * q;
}



/** 轨道候选共用的轨道接口（G10/G11）。 */
export type TrackLike = {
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
