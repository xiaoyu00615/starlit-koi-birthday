import { Quaternion, Vector3 } from 'three';

import { clamp, EASE_IN_OUT_CUBIC_PEAK_RATE } from '../math/easing';
import type { OrbitLeg } from '../orbit/OrbitPlan';
import type { LookField, MotionPathSource } from './MotionPathSource';
import { CAMERA_TUNING, type CameraTuning } from './CameraConfig';
import { resolveLookAhead, resolveLookFieldTarget, type LookAheadResult } from './CameraLookAhead';
import { analyzeLegDemandDetailed, type DemandAnalysis, type DemandIntegral } from './CameraMotionDemand';
import { createPathState, evaluatePathInto, JOIN_WINDOW, pathFingerprint } from './CameraPathEvaluation';
import { buildCappedProfile, buildSpeedProfile, positionProgress, type SpeedProfile } from './CameraSpeedProfile';
import {
  angleBetweenQuaternions,
  basisQuaternion,
  minimalArcRotation,
  orthonormalizeUp,
  quaternionAngleStable,
} from './CameraRotation';
import { angleBetweenDirections } from './CameraTelemetry';

/**
 * **运动计划**：一次飞行在起飞那一刻定下的全部时间性决定
 * （CAMERA-03-C-R1 / R1-02）。
 *
 * ## 为什么必须有这个对象
 *
 * C 阶段之前，「这一段飞多久、从哪一帧开始融合、时间怎么摊到空间上」是三处各算一半：
 * `CameraMotion.resolveWindows` 的转身预算、`durationCeiling` 的上界、
 * 速度剖面自己的 `meanWeight`。控制器既是**唯一执行者**又是**唯一决策者**，
 * 于是「候选策略到底改了哪一项」无法被独立复核——C06 的五个策略里
 * 有三个只是账本里的名字。
 *
 * 现在：**规划器是唯一权威入口**。它产出 `MotionPlan`（不可变），控制器只执行：
 *
 * - `duration.planned` → 本段时长；
 * - `windows` → 求解器的融合边界；
 * - `mapping.progressAt(raw)` → 本帧的空间进度。
 *
 * 控制器**不再**计算时长、窗口或另一份时间映射。要改策略只能换 `strategy`。
 *
 * ## 时间映射为什么必须在计划里
 *
 * 「时间密度积分出来的时长，事后又被乘一个缓动函数」等于把已经算好的速度分布
 * 重新揉一遍：弯上多给的时间会被缓动峰值吃掉，逐点速度约束立刻失效，
 * 而报告里看到的还是「计划时长」。所以缓动是**规划的一部分**：
 * `mapping` 就是最终执行的那条 `raw → q` 曲线，`confirm` 在这条曲线上验证。
 */

/** 时长上限的两条产品常量（`POLICY_PENDING`：未获授权不得改）。 */
export const TURN_DURATION_FACTOR = 2.5;
export const MAX_TURN_DURATION = 8;

/** 抵达收尾窗口（秒）上下界与比例。 */
export const MIN_ARRIVAL_SETTLE_SECONDS = 0.1;
export const MAX_ARRIVAL_SETTLE_SECONDS = 0.45;
export const ARRIVAL_SETTLE_OF_OUTRO = 0.25;

/** 出发收尾窗口（秒）：融合在 `introBlendEnd` 完成，之后是限速器收敛。 */
export const INTRO_SETTLE_SECONDS = 0.12;

/** 转身预算的采样点数（历史口径；V3/V4 不再用它定时长）。 */
export const TURN_BUDGET_SAMPLES = 32;

/** 巡航转向预算的取样区间（历史口径）。 */
export const CRUISE_BUDGET_FROM = 0.2;
export const CRUISE_BUDGET_TO = 0.65;

/** 融合窗口里角速度相对均值的峰值倍数（`smoothstep` 的导数峰值）。 */
const BLEND_PEAK_RATE = 1.5;
/** 峰值之上再留的余量：吸收阻尼滞后与逐帧离散。 */
const BLEND_TURN_MARGIN = 1.15;

/** 时长天花板的**唯一实现**：`min(base × 2.5, 8)`。 */
export function durationCeiling(base: number): number {
  return Math.min(base * TURN_DURATION_FACTOR, MAX_TURN_DURATION);
}

/** 转 `radians` 需要多少秒（均值 × 峰值倍数 × 余量）。 */
export function turnSeconds(radians: number, maxTurnRate: number): number {
  if (!(maxTurnRate > 0)) return 0;
  return (radians / maxTurnRate) * BLEND_PEAK_RATE * BLEND_TURN_MARGIN;
}

export type TurnBudget = {
  intro: number;
  outro: number;
  cruise: number;
  /** 中段「单步转角 × 步数」的最大值：**历史量测口径**，V3/V4 不再使用。 */
  steepest: number;
};

export type TurnBudgetWindow = {
  cruiseFrom: number;
  cruiseTo: number;
  outroFrom: number;
};

/**
 * 一段路要转多少角（历史口径，按整段四元数）。
 *
 * R1 之后它只服务 V0–V2（历史基线与 B 阶段几何），**不再**用于 V3/V4 定时长：
 * `steepest` 是「一步转角 × 步数」，不是连续上界（R1-01 已给出替代口径）。
 *
 * 与 C 阶段的实现逐行同源（同一 `minimalArcRotation` / `orthonormalizeUp` /
 * `basisQuaternion`），否则「V2 是否仍是基线」这句话无法自证。
 */
export function measureTurnBudget(
  sampler: MotionPathSource,
  leg: OrbitLeg,
  tuning: CameraTuning,
  startQuaternion: Quaternion,
  endQuaternion: Quaternion,
  endTravelDirection: Vector3,
  endForward: Vector3,
  steps: number = TURN_BUDGET_SAMPLES,
  window: TurnBudgetWindow = { cruiseFrom: CRUISE_BUDGET_FROM, cruiseTo: CRUISE_BUDGET_TO, outroFrom: 0.5 },
  lookField: LookField | null = null,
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

  const first = sampler.sample(leg, 0, tuning);
  if (lookField) {
    resolveLookFieldTarget(lookField, 0, first.position, 0, tuning, look.target, null);
    look.u = first.u;
    look.distance = look.target.distanceTo(first.position);
    look.requested = look.distance;
  } else {
    resolveLookAhead(sampler, leg, first.position, first.u, 0, tuning, look);
  }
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

    if (lookField) {
      resolveLookFieldTarget(lookField, s, sample.position, 0, tuning, look.target, null);
      look.u = sample.u;
      look.distance = look.target.distanceTo(sample.position);
      look.requested = look.distance;
    } else {
      resolveLookAhead(sampler, leg, sample.position, sample.u, 0, tuning, look);
    }
    desired.subVectors(look.target, sample.position);
    if (desired.lengthSq() < 1e-12) continue;
    desired.normalize();

    const step = angleBetweenDirections(forward, desired);
    if (s >= window.cruiseFrom && s <= window.cruiseTo) {
      cruise += step;
      steepest = Math.max(steepest, step * count);
    }

    minimalArcRotation(forward, desired, rotation);
    up.applyQuaternion(rotation);
    orthonormalizeUp(desired, up, up);
    forward.copy(desired);
    basisQuaternion(forward, up, basis);

    if (s < window.outroFrom) continue;
    outro = Math.max(outro, angleBetweenQuaternions(basis, endQuaternion));
  }

  return { intro, outro, cruise, steepest };
}

/** 策略身份（V0–V4；编号沿用 C 阶段候选表，实现已在 R1 统一到本模块）。 */
export type MotionStrategyId = 'V0' | 'V1' | 'V2' | 'V3' | 'V4';

/**
 * **参考速度曲线**：同一空间位置上的「应当走多快」（CAMERA-03-C-R2 / E02）。
 *
 * ## 为什么必须有它
 *
 * 旧的 `POINTWISE_RELATIVE_CAP` 算的是 `v · (dθ/ds) / ω`，而 `v · dθ/ds` 就是
 * `dθ/dt` —— 这条判据**逐字等于** `ANGULAR_RATE_CAP` 除以同一个 `ω`。
 * 两条约束的数值永远相同，所以「相对速度」这一项从来没有独立判定过任何东西。
 *
 * 现在它比较的是：**候选在某个空间位置的速度** ÷ **参考在同位置的速度**。
 *
 * `match` 明确匹配语义（E02 要求）：
 * - `arc-fraction`：按**镜头路径的弧长比例**匹配。两条不同几何的路径在同一
 *   `q` 上的世界坐标速度不可比（`q` 是各自的归一化参数），所以只能按
 *   「走到全长的百分之几」对齐后再比**比值**，且比值的含义是
 *   「同一站位上，候选比参考快多少倍」，不是「谁的世界坐标更大」。
 * - `same-station`：同一条路径上按 `q` 直接对齐。
 */
export type SpeedReference = {
  readonly id: string;
  readonly match: 'arc-fraction' | 'same-station';
  /** 采样站位的弧长比例（0→1）。 */
  readonly arc: Float64Array;
  /** 该站位的参考速度（世界单位 / 秒）。 */
  readonly speed: Float64Array;
};

/** 在参考曲线上取某个弧长比例处的速度（线性插值，端点夹紧）。 */
export function referenceSpeedAt(reference: SpeedReference, arcFraction: number): number {
  const { arc, speed } = reference;
  const count = arc.length;
  if (count === 0) return 0;
  const target = clamp(Number.isFinite(arcFraction) ? arcFraction : 0, 0, 1);
  if (count === 1) return speed[0]!;
  let low = 0;
  let high = count - 1;
  while (low < high - 1) {
    const mid = (low + high) >> 1;
    if (arc[mid]! <= target) low = mid;
    else high = mid;
  }
  const span = arc[high]! - arc[low]!;
  const ratio = span > 1e-12 ? (target - arc[low]!) / span : 0;
  return speed[low]! + (speed[high]! - speed[low]!) * ratio;
}

/**
 * 时间映射：**实际执行**的那条 `raw → q`。
 *
 * `kind` 是审计字段：`legacy-ease` = 历史 `easeInOutCubic`（或曲率剖面）；
 * `table` = 由**需求积分的逐区间时间**累积归一化出来的表（E01）。
 * 两者都由计划持有，执行层不许另算。
 */
export type TimeMapping = {
  kind: 'legacy-ease' | 'table';
  /** 时间进度（0→1）→ 空间进度（0→1）。单调不减。 */
  progressAt: (raw: number) => number;
  /** `table` 模式的空间网格（q）；`legacy-ease` 时为 null。 */
  positions: Float64Array | null;
  /** `table` 模式的归一化时间网格，与 `positions` 等长。 */
  times: Float64Array | null;
  /**
   * 建表用的速度密度 `w(q) = dt/dq` 的积分（未归一化的总时长）。
   *
   * **它是秒**：由逐区间 `dt_i = max(Δθ/ω, Δs/v)` 累积而来（E01 之前的
   * 实现把它算成了 `Σ(dt/ds)·(1/count)`，量纲是 s/m，见报告 §E01）。
   */
  meanDensity: number;
};


/** 五类限制必须**分别**判定（R1-02）。 */
export type MotionConstraintKind =
  | 'ABSOLUTE_SPEED_CAP'
  | 'POINTWISE_RELATIVE_CAP'
  | 'ANGULAR_RATE_CAP'
  | 'DURATION_CAP'
  | 'ARRIVAL_CONSTRAINT';

export type MotionConstraint = {
  kind: MotionConstraintKind;
  /** 该约束的限额（单位随 kind：u/s、比例、rad/s、s、s）。 */
  limit: number;
  /** 实测最坏值。 */
  worst: number;
  /** 最坏值所在的空间进度（无法定位时为 -1）。 */
  at: number;
  satisfied: boolean;
  /** 超出比例（`worst / limit − 1`）。 */
  excess: number;
  /**
   * 判据的**比较语义**（E02 要求显式写出来）。
   *
   * `POINTWISE_RELATIVE_CAP` 必须说明「候选速度与谁比、按什么对齐」，
   * 否则不同几何之间比世界坐标速度这件事无法被复核。
   */
  reference?: string;
  /**
   * 该判据**是否真的执行了**（E02）。
   *
   * `APPLICABLE = false` 表示这一项没有可用的参考，因此**不参与**可行性裁决：
   * 既不算「满足」，也不算「违反」。旧实现把「没做」写成 `satisfied: true`，
   * 于是复审看到的是一条永远绿的空判据。
   */
  applicable?: boolean;
};

/** 可行性：**不得**在没有 confirm 的情况下报 `VERIFIED_FEASIBLE`。 */
export type MotionFeasibility = 'ESTIMATED' | 'VERIFIED_FEASIBLE' | 'INFEASIBLE' | 'UNRESOLVED_NUMERICS';

/** 航段的**不可变快照**（C00-1a）：只含值，不含任何外部可变引用。 */
export type LegSnapshot = {
  readonly fromId: string;
  readonly toId: string;
  readonly kind: 'rail' | 'entry';
  readonly uFrom: number | null;
  readonly uTo: number | null;
  readonly backward: boolean;
  readonly arcLength: number;
  readonly duration: number;
  /** 入场段的两个端点（值拷贝）；rail 段为 null。 */
  readonly from: readonly [number, number, number] | null;
  readonly to: readonly [number, number, number] | null;
  readonly arrivalU: number | null;
};

/** 把一段 leg 拍成不可变快照。 */
export function snapshotLeg(leg: OrbitLeg): LegSnapshot {
  return Object.freeze({
    fromId: leg.fromId,
    toId: leg.toId,
    kind: leg.kind,
    uFrom: leg.kind === 'rail' ? leg.uFrom : null,
    uTo: leg.kind === 'rail' ? leg.uTo : null,
    backward: leg.kind === 'rail' ? leg.backward : false,
    arcLength: leg.arcLength,
    duration: leg.duration,
    from:
      leg.kind === 'entry'
        ? (Object.freeze([leg.from.x, leg.from.y, leg.from.z]) as readonly [number, number, number])
        : null,
    to:
      leg.kind === 'entry'
        ? (Object.freeze([leg.to.x, leg.to.y, leg.to.z]) as readonly [number, number, number])
        : null,
    arrivalU: leg.kind === 'entry' ? leg.arrivalU : null,
  });
}

/**
 * 由快照还原一段可求值的 leg（每段飞行**只做一次**）。
 *
 * 快照是纯值；还原出的对象只属于本段计划，外部拿不到引用，因此不可被污染。
 * 这是 C00-1a 的关闭方式：不改公共 `OrbitLeg` 类型，只在相机内部隔离。
 */
export function materializeLeg(snapshot: LegSnapshot): OrbitLeg {
  if (snapshot.kind === 'entry') {
    return {
      kind: 'entry',
      fromId: snapshot.fromId,
      toId: snapshot.toId,
      from: new Vector3(...(snapshot.from ?? [0, 0, 0])),
      to: new Vector3(...(snapshot.to ?? [0, 0, 0])),
      arrivalU: snapshot.arrivalU ?? 0,
      arcLength: snapshot.arcLength,
      duration: snapshot.duration,
    };
  }
  return {
    kind: 'rail',
    fromId: snapshot.fromId,
    toId: snapshot.toId,
    uFrom: snapshot.uFrom ?? 0,
    uTo: snapshot.uTo ?? 0,
    backward: snapshot.backward,
    arcLength: snapshot.arcLength,
    duration: snapshot.duration,
  };
}

/** 规划器的实验开关（只用于**诊断与参数实验**，生产默认全 undefined）。 */
export type MotionPlanExperiment = {
  /** 出发预算口径：`quaternion`（C03 起）/ `direction`（B 及以前）。 */
  introBudget?: 'quaternion' | 'direction';
  /** 抵达预算取样起点：`legacy` = 固定 0.5；`window` = 窗口的空间等价位置。 */
  outroSample?: 'legacy' | 'window';
  /** 出发收尾窗口：`on`（C03 起）/ `off`（B 及以前）。 */
  introSettle?: 'on' | 'off';
  /** 抵达收尾窗口：`on`（C04 起）/ `off`（C03 及以前）。 */
  outroSettle?: 'on' | 'off';
  /** 时长上限：`legacy` = 2.5×base / 8 s；`extended` = 12×base / 40 s（仅实验）。 */
  ceiling?: 'legacy' | 'extended';
  /**
   * **绝对**时长上限（秒），C-R2 §2 新增的实验参数。
   *
   * 它与 `baseDuration` 是两件事，不能互相代替：
   * - `baseDuration` 改的是「几何基线时长」，会同时把 `2.5×base` 这个上限抬高；
   * - `maxDurationSeconds` 只封顶，不改变基线，所以能单独观测
   *   「8 / 10 / 12 s 哪个上限下转身预算才装得下」。
   *
   * 给了它就**完全取代** `ceiling` 的两档常数（不是再取 min）。
   */
  maxDurationSeconds?: number;
  /** 基础时长候选（秒）：覆盖 `leg.duration`（R1-03 参数实验）。 */
  baseDuration?: number;
  /**
   * 候选自带变速时间表（G8 实验）：times[i]（归一化时间）到达
   * positions[i]（空间进度）。给了它，时长就是 `baseDuration`
   * （速度剖面积分），转身预算只量测报告、**不再顶时长**，
   * 时间映射直接用这张表。生产/G7 不传，行为逐位不变。
   */
  candidateTimeTable?: {
    readonly positions: readonly number[];
    readonly times: readonly number[];
  };
  /** 候选融合窗口（raw 比例，G8 小融合收尾）。 */
  candidateWindows?: { readonly introEnd: number; readonly outroStart: number };
};

export type MotionPlanInput = {
  sampler: MotionPathSource;
  leg: OrbitLeg;
  tuning?: CameraTuning;
  startQuaternion: Quaternion;
  endQuaternion: Quaternion;
  /** 终点机位（抵达位）。 */
  endPosition: Vector3;
  endTravelDirection: Vector3;
  endForward: Vector3;
  /** 终点构图的视线落点（段尾前视收敛目标）。 */
  endLookAt: Vector3;
  /** 起点偏离补偿（满额）。 */
  deviation?: Vector3 | null;
  strategy?: MotionStrategyId;
  /** 绝对速度上限（`POLICY_PENDING` 参数）。 */
  vMax?: number;
  /** 曲率自适应增益（V1）。 */
  speedShaping?: number;
  /** 配置版本号。 */
  revision?: number;
  experiment?: MotionPlanExperiment;
  /**
   * 判**相对速度**用的参考曲线（E02）。
   *
   * 只在对照实验里由调用方显式给出（例如「G4 相对 G2」）。生产为 `undefined`，
   * 此时相对上限标记为不适用，不参与可行性裁决——绝不悄悄算成「满足」。
   */
  relativeReference?: SpeedReference | null;
  /**
   * 前视**方向场**（G4 / G5 候选专用）。
   *
   * 生产为 `undefined`（瞬时前视）。给了它，需求积分、时间映射与控制器
   * 必须共用这一条方向场；`planSignature` 会把身份记进去，防止「计划说 A、
   * 执行 B」被审计成同一份计划。
   */
  lookField?: LookField | null;
};

export type MotionPlan = {
  readonly strategy: MotionStrategyId;
  readonly identity: {
    readonly fingerprint: number;
    readonly revision: number;
    readonly fromId: string;
    readonly toId: string;
    readonly kind: 'rail' | 'entry';
    readonly backward: boolean;
    readonly arcLength: number;
  };
  readonly leg: LegSnapshot;
  readonly start: { readonly position: Vector3; readonly quaternion: Quaternion; readonly railU: number | null };
  readonly end: {
    readonly position: Vector3;
    readonly quaternion: Quaternion;
    readonly lookAt: Vector3;
    readonly travelDirection: Vector3;
  };
  readonly windows: {
    readonly introEnd: number;
    readonly introBlendEnd: number;
    readonly outroStart: number;
    readonly outroSettleEnd: number;
  };
  readonly duration: {
    readonly base: number;
    readonly required: number;
    readonly planned: number;
    readonly ceiling: number;
    readonly capped: boolean;
    readonly limiting: 'none' | 'duration-ceiling' | 'turn-rate' | 'speed-budget';
    readonly reason: 'turn' | 'none';
    readonly arrivalSettleSeconds: number;
  };
  readonly mapping: TimeMapping;
  readonly speed: {
    readonly vMax: number;
    readonly shapingMode: 'legacy' | 'cap';
    readonly profile: SpeedProfile | null;
    readonly meanWeight: number;
    readonly shaped: boolean;
    readonly skipped: boolean;
    /** 实际使用的曲率降速增益（E04：复现计划要用它，不能靠调用方记）。 */
    readonly shapingGain: number;
  };
  /**
   * 规划时的实验开关回显（E04）。
   *
   * 「用计划自身的不可变配置重放一次」必须能拿到这些值；否则重放要猜参数，
   * 猜错就变成了「另一个计划的确认」。生产恒为 `{}`。
   */
  readonly experiment: Readonly<MotionPlanExperiment>;
  readonly demand: DemandIntegral;
  readonly turn: { readonly introDeg: number; readonly cruiseDeg: number; readonly outroDeg: number };
  readonly constraints: readonly MotionConstraint[];
  readonly feasibility: MotionFeasibility;
  /** 相对速度判据所用的参考曲线（无参考时为 null）。 */
  readonly reference: SpeedReference | null;
  /** 前视方向场身份（生产为 `rail`；候选为 `G4:path-tangent` / `G5:look-field`）。 */
  readonly lookFieldId: string;
  readonly notes: readonly string[];
};

/** 冻结一个 Vector3 的拷贝。 */
function frozenVector(source: Vector3): Vector3 {
  return Object.freeze(new Vector3().copy(source)) as Vector3;
}

/** 冻结一个四元数的拷贝。 */
function frozenQuaternion(source: Quaternion): Quaternion {
  return Object.freeze(new Quaternion().copy(source)) as Quaternion;
}

/** 逐点比较容差（不吸收真实越界：42 腿实测的越界差三个数量级）。 */
export const CONFIRM_TOLERANCE = 1e-3;

/**
 * 末帧精确对齐的数值容差（弧度）。
 *
 * **定义在这里**（而不是 `CameraMotion`）是为了让求解器与控制器引用**同一个数**：
 * 两处各自写一个 1e-6，改一处就会分叉，而它们必须同步——R1-04 的负对照正是
 * 在「求解器先无条件对齐、控制器再量残差」这条缝上被抓到的。`CameraMotion`
 * 仍然 `export` 它，历史引用面不变。
 */
export const EPS_SNAP_RAD = 1e-6;

/** 一个站位的执行速度（跨几何匹配与对照实验用）。 */
export type StationSpeed = { arc: Float64Array; speed: Float64Array; q: Float64Array };

export type PointwiseMeasurement = {
  peakSpeed: number;
  peakSpeedAt: number;
  /** 逐点相对上限的最大比值：**候选速度 ÷ 同一站位的参考速度**（E02）。 */
  peakRelative: number;
  peakRelativeAt: number;
  /** 该比值所用参考曲线的身份（无参考时为 `none`）。 */
  relativeReference: string;
  /** 相对上限是否**真的执行了**（没有参考时这条判据不参与裁决）。 */
  relativeApplicable: boolean;
  peakAngularRate: number;
  peakAngularAt: number;
  degenerateFrames: number;
  samples: number;
  /** 逐站位速度（`collect` 为 true 时填充）。 */
  stations?: StationSpeed;
};

/**
 * **同一把量具**：沿一条执行映射逐点量速度与角速度。
 *
 * `planLegMotion` 用 256 点、`confirmMotionPlan` 用 1024 点，但量的是同一件事：
 * `v = ‖ΔP‖ / (Δraw · T)`、`ω = Δθ / (Δraw · T)`。
 *
 * ## 相对速度（E02）
 *
 * 旧实现算 `v·(dθ/ds)/ω`：因为 `v·dθ/ds = dθ/dt`，它**逐字等于**角速度判据。
 * 现在算 `v(本站) / v_ref(同一弧长比例站位)`，参考来自**另一条路径的真实执行速度**
 * （或显式给定的参考曲线），与角速度、时长配额都无关。
 *
 * 没有参考时 `relativeApplicable = false`：这条判据**没有执行**，如实标记，
 * 不参与可行性裁决（把它算成「满足」等于把没做的事说成做完了）。
 */
export function measureExecutedMapping(input: {
  sampler: MotionPathSource;
  leg: OrbitLeg;
  tuning: CameraTuning;
  mapping: TimeMapping;
  duration: number;
  deviation: Vector3 | null;
  endLookAt: Vector3;
  windows: { outroStart: number; outroSettleEnd: number };
  samples: number;
  reference?: SpeedReference | null;
  collect?: boolean;
  /** 前视方向场（候选专用）；省略时走金轨前视。 */
  lookField?: LookField | null;
}): PointwiseMeasurement {
  const count = Math.max(16, Math.round(input.samples));
  const reference = input.reference ?? null;
  const state = createPathState();
  const look = { target: new Vector3(), u: null as number | null, distance: 0, requested: 0 };
  const settle = {
    target: input.endLookAt,
    from: input.windows.outroStart,
    to: input.windows.outroSettleEnd,
    progress: 0,
  };

  let peakSpeed = 0;
  let peakSpeedAt = -1;
  let peakAngular = 0;
  let peakAngularAt = -1;
  let degenerate = 0;

  // 逐站位累计（弧长比例要等总长出来才能归一化，所以先记原始累积弧长）。
  const stationQ: number[] = [];
  const stationArc: number[] = [];
  const stationSpeed: number[] = [];

  let previousPosition: Vector3 | null = null;
  let previousDirection: Vector3 | null = null;
  let previousRaw = 0;
  let travelled = 0;

  for (let index = 0; index <= count; index += 1) {
    const raw = index / count;
    const q = input.mapping.progressAt(raw);
    const path = evaluatePathInto(state, input.sampler, input.leg, q, input.deviation, JOIN_WINDOW, input.tuning);
    settle.progress = q;
    if (input.lookField) {
      resolveLookFieldTarget(input.lookField, q, path.position, input.tuning.cruiseSpeed, input.tuning, look.target, settle);
      look.u = path.u;
    } else {
      resolveLookAhead(input.sampler, input.leg, path.position, path.u, input.tuning.cruiseSpeed, input.tuning, look, settle);
    }
    const direction = look.target.clone().sub(path.position);
    const valid = direction.lengthSq() > 1e-12;
    if (!valid) degenerate += 1;

    if (previousPosition) {
      const dt = Math.max(1e-12, (raw - previousRaw) * input.duration);
      const ds = previousPosition.distanceTo(path.position);
      const speed = ds / dt;
      travelled += ds;
      if (speed > peakSpeed) {
        peakSpeed = speed;
        peakSpeedAt = q;
      }

      if (previousDirection && valid && ds > 1e-9) {
        const angle = previousDirection.angleTo(direction.clone().normalize());
        const rate = angle / dt;
        if (rate > peakAngular) {
          peakAngular = rate;
          peakAngularAt = q;
        }
      }

      stationQ.push(q);
      stationArc.push(travelled);
      stationSpeed.push(speed);
    }

    previousPosition = path.position.clone();
    previousDirection = valid ? direction.clone().normalize() : null;
    previousRaw = raw;
  }

  // 归一化成弧长比例后再比：两条几何的 `q` 不可比，**弧长比例**才是同一站位。
  let peakRelative = 0;
  let peakRelativeAt = -1;
  if (reference && stationArc.length > 0) {
    const total = Math.max(1e-9, travelled);
    for (let index = 0; index < stationArc.length; index += 1) {
      const expected = referenceSpeedAt(reference, stationArc[index]! / total);
      if (!(expected > 1e-9)) continue;
      const relative = stationSpeed[index]! / expected;
      if (relative > peakRelative) {
        peakRelative = relative;
        peakRelativeAt = stationQ[index]!;
      }
    }
  }

  const measurement: PointwiseMeasurement = {
    peakSpeed,
    peakSpeedAt,
    peakRelative,
    peakRelativeAt,
    relativeReference: reference ? `${reference.id}/${reference.match}` : 'none',
    relativeApplicable: reference !== null && stationArc.length > 0,
    peakAngularRate: peakAngular,
    peakAngularAt,
    degenerateFrames: degenerate,
    samples: count,
  };

  if (input.collect) {
    const total = Math.max(1e-9, travelled);
    const arc = new Float64Array(stationArc.length);
    for (let index = 0; index < stationArc.length; index += 1) arc[index] = stationArc[index]! / total;
    measurement.stations = {
      arc,
      speed: new Float64Array(stationSpeed),
      q: new Float64Array(stationQ),
    };
  }

  return measurement;
}

/**
 * 由一次执行量测造**参考速度曲线**（E02 的跨几何基准）。
 *
 * 用途固定：把 G2（历史连续伴轨）的实际速度分布当作参考，去判 G4 / G5
 * 「在同一个弧长站位上是否比基准快」。
 */
export function speedReferenceFromMeasurement(
  measurement: PointwiseMeasurement,
  id: string,
  match: 'arc-fraction' | 'same-station' = 'arc-fraction',
): SpeedReference | null {
  const stations = measurement.stations;
  if (!stations || stations.arc.length === 0) return null;
  return Object.freeze({ id, match, arc: stations.arc, speed: stations.speed });
}

function constraintsFromMeasurement(
  measurement: PointwiseMeasurement,
  limits: { vMax: number; maxTurnRate: number; ceiling: number; planned: number; required: number },
): MotionConstraint[] {
  return [
    {
      kind: 'ABSOLUTE_SPEED_CAP',
      limit: limits.vMax,
      worst: measurement.peakSpeed,
      at: measurement.peakSpeedAt,
      satisfied: measurement.peakSpeed <= limits.vMax * (1 + CONFIRM_TOLERANCE),
      excess: measurement.peakSpeed / limits.vMax - 1,
    },
    {
      kind: 'POINTWISE_RELATIVE_CAP',
      limit: 1,
      worst: measurement.peakRelative,
      at: measurement.peakRelativeAt,
      satisfied: measurement.peakRelative <= 1 + CONFIRM_TOLERANCE,
      excess: measurement.peakRelative - 1,
      // 没有参考曲线时这条判据**没有执行**，如实写明，而不是悄悄算成「满足」。
      reference: measurement.relativeReference,
      applicable: measurement.relativeApplicable,
    },
    {
      kind: 'ANGULAR_RATE_CAP',
      limit: limits.maxTurnRate,
      worst: measurement.peakAngularRate,
      at: measurement.peakAngularAt,
      satisfied: measurement.peakAngularRate <= limits.maxTurnRate * (1 + CONFIRM_TOLERANCE),
      excess: measurement.peakAngularRate / limits.maxTurnRate - 1,
    },
    {
      kind: 'DURATION_CAP',
      limit: limits.ceiling,
      worst: limits.planned,
      at: -1,
      satisfied: limits.planned <= limits.ceiling + 1e-6,
      excess: limits.planned / limits.ceiling - 1,
    },
    {
      kind: 'ARRIVAL_CONSTRAINT',
      limit: limits.required,
      worst: limits.planned,
      at: -1,
      satisfied: limits.planned + 1e-6 >= limits.required,
      excess: limits.required / Math.max(1e-9, limits.planned) - 1,
    },
  ];
}

/**
 * **规划入口（唯一权威）**。
 *
 * V0–V2 用历史时间预算（转过身时长 + `easeInOutCubic` / 曲率剖面）；
 * V3 用速度上限分配的空间映射；V4 用四元数需求积分的联合映射。
 */
export function planLegMotion(input: MotionPlanInput): MotionPlan {
  const tuning = input.tuning ?? CAMERA_TUNING;
  const strategy = input.strategy ?? 'V2';
  const experiment = input.experiment ?? {};
  const leg = input.leg;
  const base = experiment.baseDuration ?? leg.duration;
  // 三个来源的优先级：显式绝对上限 > 实验档位 > 历史口径。
  // 绝对上限**不再乘 base**：`baseDuration` 与「上限」是两个自由度（C-R2 §2）。
  const absoluteCeiling =
    typeof experiment.maxDurationSeconds === 'number' && experiment.maxDurationSeconds > 0
      ? experiment.maxDurationSeconds
      : null;
  const ceiling =
    absoluteCeiling ??
    (experiment.ceiling === 'extended' ? Math.min(base * 12, 40) : durationCeiling(base));
  const vMax = Math.max(1e-3, input.vMax ?? 40);
  const notes: string[] = [];
  const { orientation } = tuning;

  // V0 = 「固定历史原始几何与时间算法」。它的身份由**三处**共同决定
  // （固定窗口、跳过两轮自洽、无收尾窗口）。三处各自写一遍
  // `strategy === 'V0'` 时，变异探针必须同时改三处才能验证「V0 是否真的独立」——
  // 第一版 `R1-NC7` 只改两处就判了 `SURVIVED`，而那是探针打不全，不是判据没力。
  // 收成一个开关之后，「V0 退回 V2」是一处变异就能证明的事。
  const legacyV0 = strategy === 'V0';
  const shapingMode: 'legacy' | 'cap' = strategy === 'V3' || strategy === 'V4' ? 'cap' : 'legacy';
  // V0 是「历史原始时间算法」：不带曲率降速；V1/V2 沿用当前生产口径
  // （`speedShaping > 0` 时才建剖面）。这样 V0 与 V2 在执行上真正不同，
  // 而不是同一份代码换两个名字。
  // 三个历史口径的**降速身份**必须分开，否则它们只是同一份计划的三个标签：
  // - `V0` 历史原始算法：**从不**降速；
  // - `V1` 需求自适应降速：**强制**打开曲率降速（增益不足 1 时取 1）；
  // - `V2` G2 连续伴轨基线：**只**按调用方传入的增益（生产默认 0 ⇒ 不降速）。
  const requestedGain = input.speedShaping ?? tuning.speedShaping ?? 0;
  const shapingGain = legacyV0 ? 0 : strategy === 'V1' ? Math.max(1, requestedGain) : requestedGain;
  const profile =
    shapingMode === 'cap'
      ? buildCappedProfile(input.sampler, leg, tuning, { vMax })
      : buildSpeedProfile(input.sampler, leg, shapingGain, tuning);

  let windows = { introEnd: 0.18, introBlendEnd: 0.18, outroStart: 0.72, outroSettleEnd: 1 };
  let planned = base;
  let required = base;
  let capped = false;
  let arrivalSettleSeconds = 0;
  let turn = { introDeg: 0, cruiseDeg: 0, outroDeg: 0 };
  let skipped = false;
  let effectiveProfile = profile;

  /**
   * V3 / V4 的**唯一**需求分析（E01）。
   *
   * 时长、窗口与时间表全部由它推出：窗口影响 `Q(q)` 的融合，融合影响 `dθ`，
   * 所以推出来的窗口要**再量一次**需求。循环两遍即收敛（差异 ≤ 1% 就停），
   * 这样「时长说需要 20 s、表却按 18 s 摊」不会发生。
   */
  let candidateAnalysis: DemandAnalysis | null = null;
  let candidateMapping: TimeMapping | null = null;
  const candidateTable =
    experiment.candidateTimeTable &&
    experiment.candidateTimeTable.positions.length >= 2 &&
    experiment.candidateTimeTable.positions.length ===
      experiment.candidateTimeTable.times.length
      ? experiment.candidateTimeTable
      : null;

  if (candidateTable && strategy === 'V2') {
    // —— G8 候选变速剖面：时长 = 剖面积分（baseDuration），不被转身预算顶长 ——
    planned = Math.min(base, ceiling > 0 ? Math.max(ceiling, base) : base);
    required = planned;
    capped = false;
    effectiveProfile = null;
    const introEnd = clamp(experiment.candidateWindows?.introEnd ?? 0.16, 0.02, 0.45);
    const outroStart = clamp(
      experiment.candidateWindows?.outroStart ?? 0.82,
      introEnd + 0.1,
      0.97,
    );
    const outroSettleEnd = 0.96;
    windows = {
      introEnd,
      introBlendEnd: Math.max(0.005, introEnd * 0.8),
      outroStart,
      outroSettleEnd,
    };
    arrivalSettleSeconds = (1 - outroSettleEnd) * planned;
    const budget = measureTurnBudget(
      input.sampler,
      leg,
      tuning,
      input.startQuaternion,
      input.endQuaternion,
      input.endTravelDirection,
      input.endForward,
      TURN_BUDGET_SAMPLES,
      { cruiseFrom: CRUISE_BUDGET_FROM, cruiseTo: CRUISE_BUDGET_TO, outroFrom: 0.5 },
      input.lookField ?? null,
    );
    turn = {
      introDeg: (budget.intro * 180) / Math.PI,
      cruiseDeg: (budget.cruise * 180) / Math.PI,
      outroDeg: (budget.outro * 180) / Math.PI,
    };
    candidateMapping = createCandidateTableMapping(candidateTable, planned);
    notes.push('候选变速时间表（G8）：时长为速度剖面积分，转身预算只报告不顶时长。');
  } else if (strategy === 'V3' || strategy === 'V4') {
    const demandInput = (w: { introEnd: number; outroStart: number; outroSettleEnd: number }) => ({
      sampler: input.sampler,
      leg,
      tuning,
      deviation: input.deviation ?? null,
      startQuaternion: input.startQuaternion,
      endQuaternion: input.endQuaternion,
      lookField: input.lookField ?? null,
      introEnd: w.introEnd,
      outroStart: w.outroStart,
      outroSettleEnd: w.outroSettleEnd,
      settleTarget: input.endLookAt,
    });
    const options = { vMax, maxTurnRate: orientation.maxTurnRate };

    /** 由需求积分推时长与窗口。 */
    const derive = (probe: DemandIntegral) => {
      const demandSeconds = strategy === 'V4' ? probe.requiredSeconds : probe.requiredSecondsDirection;
      const introSeconds = clamp(demandSeconds * 0.12, orientation.introMin, orientation.introMax);
      const outroSeconds = clamp(demandSeconds * 0.18, orientation.outroMin, orientation.outroMax);
      const settleSeconds = Math.min(
        MAX_ARRIVAL_SETTLE_SECONDS,
        Math.max(MIN_ARRIVAL_SETTLE_SECONDS, outroSeconds * ARRIVAL_SETTLE_OF_OUTRO),
      );
      const req = Math.max(base * 0.35, demandSeconds) + settleSeconds;
      const plan = Math.max(Math.min(base, ceiling), Math.min(req, ceiling));
      const cap = req > ceiling + 1e-6;
      const settleOut = plan < req ? settleSeconds * (plan / Math.max(1e-9, req)) : settleSeconds;
      const introEnd = clamp(introSeconds / Math.max(1e-9, plan), 0.02, 0.6);
      const outroFrom = clamp(1 - (outroSeconds + settleOut) / Math.max(1e-9, plan), 0.05, 0.98);
      return {
        required: req,
        planned: plan,
        capped: cap,
        arrivalSettle: settleOut,
        introSeconds,
        outroSeconds,
        windows: {
          introEnd,
          introBlendEnd: Math.max(
            0.005,
            introEnd - Math.min(INTRO_SETTLE_SECONDS / Math.max(1e-9, plan), introEnd * 0.5),
          ),
          outroStart: outroFrom,
          outroSettleEnd: Math.min(1, 1 - settleOut / Math.max(1e-9, plan)),
        },
      };
    };

    let analysis = analyzeLegDemandDetailed(
      demandInput({ introEnd: 0.18, outroStart: 0.72, outroSettleEnd: 0.9 }),
      options,
    );
    let derived = derive(analysis.integral);

    for (let pass = 0; pass < 2; pass += 1) {
      const before = derived.required;
      const next = analyzeLegDemandDetailed(demandInput(derived.windows), options);
      const nextDerived = derive(next.integral);
      analysis = next;
      derived = nextDerived;
      if (Math.abs(nextDerived.required - before) <= Math.max(0.01, before * 0.01)) break;
    }

    candidateAnalysis = analysis;
    required = derived.required;
    planned = derived.planned;
    capped = derived.capped;
    arrivalSettleSeconds = derived.arrivalSettle;
    windows = derived.windows;

    const budget = measureTurnBudget(
      input.sampler,
      leg,
      tuning,
      input.startQuaternion,
      input.endQuaternion,
      input.endTravelDirection,
      input.endForward,
      TURN_BUDGET_SAMPLES,
      { cruiseFrom: CRUISE_BUDGET_FROM, cruiseTo: CRUISE_BUDGET_TO, outroFrom: 0.5 },
        input.lookField ?? null,
    );
    turn = {
      introDeg: (budget.intro * 180) / Math.PI,
      cruiseDeg: (budget.cruise * 180) / Math.PI,
      outroDeg: (budget.outro * 180) / Math.PI,
    };
    if (!analysis.integral.complete) {
      notes.push(`需求分析有 ${analysis.integral.invalidIntervals} 个退化区间：时长只是下界。`);
    }
    if (capped) {
      notes.push(
        `需求 ${required.toFixed(2)} s 超出时长上限 ${ceiling.toFixed(2)} s：映射被压缩 ${(
          (1 - planned / required) * 100
        ).toFixed(1)}%，必须由 confirm 逐点复核。`,
      );
    }
  } else {
    // —— V0 / V1 / V2：历史时间预算（保留 C03 之后的算法与两轮窗口自洽）——
    const easeOf = (value: number): number => positionProgress(profile, value);
    let from = easeOf(CRUISE_BUDGET_FROM);
    let to = easeOf(CRUISE_BUDGET_TO);
    let outroFrom = 0.5;
    let budget: TurnBudget = { intro: 0, outro: 0, cruise: 0, steepest: 0 };
    let introSeconds = orientation.introMin;
    let outroSeconds = orientation.outroMin;
    let settleSeconds = MIN_ARRIVAL_SETTLE_SECONDS;
    let intro = 0.18;
    let outro = 0.72;

    // —— V0 的身份：**固定历史窗口 + 固定基础时长** ——
    //
    // R1-07 要求 V0 与 V2 是「真正独立可执行」的两个对照，而不是同一份代码
    // 换两个名字。两轮窗口自洽与转身延长是 G2 之后才有的，所以 V0 不跑它们：
    // 时长恒为 `base`、窗口恒为 0.18/0.72、无收尾窗口、无降速剖面。
    // 这份「不延长、不自洽」正是历史原始算法，也是 42 条腿大量偏红的来源。
    if (legacyV0) {
      required = base;
      planned = base;
      capped = false;
      settleSeconds = 0;
      const budgetV0 = measureTurnBudget(
        input.sampler,
        leg,
        tuning,
        input.startQuaternion,
        input.endQuaternion,
        input.endTravelDirection,
        input.endForward,
        TURN_BUDGET_SAMPLES,
        { cruiseFrom: CRUISE_BUDGET_FROM, cruiseTo: CRUISE_BUDGET_TO, outroFrom: 0.5 },
          input.lookField ?? null,
      );
      turn = {
        introDeg: (budgetV0.intro * 180) / Math.PI,
        cruiseDeg: (budgetV0.cruise * 180) / Math.PI,
        outroDeg: (budgetV0.outro * 180) / Math.PI,
      };
      notes.push('V0：固定历史窗口 0.18/0.72 + 固定基础时长，无转身延长、无收尾窗口、无降速。');
    }

    for (let pass = 0; legacyV0 === false && pass < 2; pass += 1) {
      budget = measureTurnBudget(
        input.sampler,
        leg,
        tuning,
        input.startQuaternion,
        input.endQuaternion,
        input.endTravelDirection,
        input.endForward,
        TURN_BUDGET_SAMPLES,
        { cruiseFrom: from, cruiseTo: to, outroFrom },
        // 方向场必须一起进预算：G4/G5 的末段朝向是按**自己那条前视**收敛的，
        // 拿金轨的 `endTravelDirection` 估 outro，会把 153° 的转身估成 29°，
        // 于是时长按旧前视定、控制器按新前视转——末段必然「exhausted」。
        input.lookField ?? null,
      );

      const introRadians =
        experiment.introBudget === 'direction'
          ? angleBetweenDirections(input.endTravelDirection, input.endForward)
          : budget.intro;
      const requiredIntro = Math.min(
        orientation.introMax,
        Math.max(orientation.introMin, turnSeconds(introRadians, orientation.maxTurnRate)),
      );
      introSeconds = requiredIntro + (experiment.introSettle === 'off' ? 0 : INTRO_SETTLE_SECONDS);

      const requiredOutro = Math.min(
        orientation.outroMax,
        Math.max(orientation.outroMin, turnSeconds(budget.outro, orientation.maxTurnRate)),
      );
      settleSeconds =
        experiment.outroSettle === 'off'
          ? 0
          : Math.min(
              MAX_ARRIVAL_SETTLE_SECONDS,
              Math.max(MIN_ARRIVAL_SETTLE_SECONDS, requiredOutro * ARRIVAL_SETTLE_OF_OUTRO),
            );
      outroSeconds = requiredOutro + settleSeconds;

      const steepestSeconds = (budget.steepest / orientation.maxTurnRate) * EASE_IN_OUT_CUBIC_PEAK_RATE;
      const cruiseSeconds = Math.max(turnSeconds(budget.cruise, orientation.maxTurnRate), steepestSeconds);
      required = introSeconds + outroSeconds + Math.max(orientation.minCruise, cruiseSeconds);
      planned = Math.max(base, Math.min(required, ceiling));

      if (profile && shapingMode === 'legacy') {
        const floor = base * profile.meanWeight;
        if (floor > ceiling + 1e-9) {
          if (pass === 0) {
            effectiveProfile = null;
            skipped = true;
          }
        } else {
          planned = Math.max(planned, Math.min(ceiling, floor));
        }
      }

      intro = clamp(introSeconds / Math.max(1e-9, planned), 0.02, 0.6);
      outro = clamp(1 - outroSeconds / Math.max(1e-9, planned), 0.05, 0.98);
      if (intro > outro - 0.02) {
        const middle = (intro + outro) / 2;
        intro = middle - 0.01;
        outro = middle + 0.01;
      }

      from = positionProgress(profile, intro);
      to = positionProgress(profile, outro);
      outroFrom = experiment.outroSample === 'legacy' ? 0.5 : Math.min(0.5, to);
    }

    const settleProgress =
      legacyV0 || experiment.outroSettle === 'off'
        ? 0
        : Math.min(
            Math.min(1, settleSeconds / Math.max(1e-9, planned)),
            Math.max(0, (1 - outro) * 0.3),
          );
    const introSettleProgress =
      legacyV0 || experiment.introSettle === 'off'
        ? 0
        : Math.min(
            Math.min(1, INTRO_SETTLE_SECONDS / Math.max(1e-9, planned)),
            Math.max(0, intro * 0.5),
          );

    windows = {
      introEnd: intro,
      introBlendEnd: Math.max(0.005, intro - introSettleProgress),
      outroStart: outro,
      outroSettleEnd: Math.min(1, 1 - settleProgress),
    };
    arrivalSettleSeconds = settleSeconds;
    capped = required > ceiling + 1e-6;
    turn = {
      introDeg: (budget.intro * 180) / Math.PI,
      cruiseDeg: (budget.cruise * 180) / Math.PI,
      outroDeg: (budget.outro * 180) / Math.PI,
    };
    if (skipped) notes.push('本段装不下曲率降速所需的额外时间：已放弃降速（`shapingSkipped`）。');
    if (capped) {
      notes.push(
        `转身预算需要 ${required.toFixed(2)} s，天花板 ${ceiling.toFixed(2)} s（base ${base.toFixed(2)} s）。`,
      );
    }
    if (experiment.introBudget === 'direction') notes.push('实验：出发预算按方向角（不含滚转）。');
    if (experiment.outroSample === 'legacy') notes.push('实验：抵达预算取样起点固定 0.5。');
    if (experiment.introSettle === 'off') notes.push('实验：无出发收尾窗口。');
    if (experiment.outroSettle === 'off') notes.push('实验：无抵达收尾窗口。');
  }

  // —— 需求分析的**唯一**一份（E01）——
  //
  // 时间表只允许由这份 `analysis` 建；`demand` 是同一对象的积分视图。
  // 之前是「先按一套密度建表、再另算一份积分」，两份数据可以互相矛盾。
  const analysis =
    candidateAnalysis ??
    analyzeLegDemandDetailed(
      {
        sampler: input.sampler,
        leg,
        tuning,
        deviation: input.deviation ?? null,
        startQuaternion: input.startQuaternion,
        endQuaternion: input.endQuaternion,
        introEnd: windows.introEnd,
        outroStart: windows.outroStart,
        outroSettleEnd: windows.outroSettleEnd,
        settleTarget: input.endLookAt,
        lookField: input.lookField ?? null,
      },
      { vMax, maxTurnRate: orientation.maxTurnRate },
    );
  const demand = analysis.integral;

  const mapping =
    candidateMapping ??
    (strategy === 'V3' || strategy === 'V4'
      ? buildPlannedMapping(analysis)
      : createLegacyMapping(effectiveProfile));

  const relativeReference = input.relativeReference ?? null;
  const measurement = measureExecutedMapping({
    sampler: input.sampler,
    leg,
    tuning,
    mapping,
    duration: planned,
    deviation: input.deviation ?? null,
    endLookAt: input.endLookAt,
    windows,
    samples: 256,
    reference: relativeReference,
    lookField: input.lookField ?? null,
  });

  const constraints = constraintsFromMeasurement(measurement, {
    vMax,
    maxTurnRate: orientation.maxTurnRate,
    ceiling,
    planned,
    required,
  });

  let feasibility: MotionFeasibility = 'ESTIMATED';
  if (!demand.complete || !demand.converged) {
    feasibility = 'UNRESOLVED_NUMERICS';
    if (!demand.converged) {
      notes.push(
        `需求积分未收敛：${demand.samples} 点仍有 ${(demand.maxRelativeChange * 100).toFixed(3)}% 变化。`,
      );
    }
  } else if (capped || constraints.some((item) => item.applicable !== false && !item.satisfied)) {
    feasibility = 'INFEASIBLE';
  }

  const limiting: MotionPlan['duration']['limiting'] = capped
    ? 'duration-ceiling'
    : constraints.some((item) => item.kind === 'ANGULAR_RATE_CAP' && !item.satisfied)
      ? 'turn-rate'
      : constraints.some(
            (item) =>
              item.applicable !== false &&
              (item.kind === 'ABSOLUTE_SPEED_CAP' || item.kind === 'POINTWISE_RELATIVE_CAP') &&
              !item.satisfied,
          )
        ? 'speed-budget'
        : 'none';

  return Object.freeze({
    strategy,
    identity: Object.freeze({
      fingerprint: pathFingerprint(input.sampler, leg, tuning.companion, {
        distance: tuning.arrivalDistance,
        rise: tuning.arrivalRise,
      }),
      revision: input.revision ?? 0,
      fromId: leg.fromId,
      toId: leg.toId,
      kind: leg.kind,
      backward: leg.kind === 'rail' ? leg.backward : false,
      arcLength: leg.arcLength,
    }),
    leg: snapshotLeg(leg),
    start: Object.freeze({
      position: frozenVector(input.sampler.sample(leg, 0, tuning).position),
      quaternion: frozenQuaternion(input.startQuaternion),
      railU: leg.kind === 'rail' ? leg.uFrom : null,
    }),
    end: Object.freeze({
      position: frozenVector(input.endPosition),
      quaternion: frozenQuaternion(input.endQuaternion),
      lookAt: frozenVector(input.endLookAt),
      travelDirection: frozenVector(input.endTravelDirection),
    }),
    windows: Object.freeze({ ...windows }),
    duration: Object.freeze({
      base,
      required,
      planned,
      ceiling,
      capped,
      limiting,
      reason: planned > base + 1e-6 ? 'turn' : 'none',
      arrivalSettleSeconds,
    }),
    mapping,
    speed: Object.freeze({
      vMax,
      shapingMode,
      profile: effectiveProfile,
      meanWeight: effectiveProfile ? effectiveProfile.meanWeight : 1,
      shaped: effectiveProfile !== null,
      skipped,
      shapingGain,
    }),
    experiment: Object.freeze({ ...experiment }),
    demand,
    turn: Object.freeze(turn),
    constraints: Object.freeze(constraints),
    feasibility,
    reference: relativeReference,
    lookFieldId: input.lookField ? input.lookField.id : 'rail',
    notes: Object.freeze(notes),
  });
}

/** 候选变速时间表映射（G8）：raw 时间比例 → 空间进度，表内线性插值。 */
export function createCandidateTableMapping(
  table: { readonly positions: readonly number[]; readonly times: readonly number[] },
  durationSeconds: number,
): TimeMapping {
  const positions = Float64Array.from(table.positions);
  const times = Float64Array.from(table.times);
  return Object.freeze({
    kind: 'table' as const,
    progressAt: (raw: number) => {
      const target = clamp(raw, 0, 1);
      let low = 0;
      let high = times.length - 1;
      while (low < high - 1) {
        const mid = (low + high) >> 1;
        if (times[mid]! < target) low = mid;
        else high = mid;
      }
      const span = times[high]! - times[low]!;
      const local = span > 1e-12 ? (target - times[low]!) / span : 0;
      return positions[low]! + (positions[high]! - positions[low]!) * clamp(local, 0, 1);
    },
    positions,
    times,
    meanDensity: durationSeconds,
  });
}

/** 历史时间映射：与 `positionProgress` 逐位相同（V0–V2 的基线）。 */
export function createLegacyMapping(profile: SpeedProfile | null): TimeMapping {
  return Object.freeze({
    kind: 'legacy-ease' as const,
    progressAt: (raw: number) => positionProgress(profile, raw),
    positions: null,
    times: null,
    meanDensity: 1,
  });
}

/**
 * 由**需求分析的逐区间时间**建执行映射（CAMERA-03-C-R2 / E01）。
 *
 * ## 旧实现错在哪
 *
 * 旧 `buildPlannedMapping` 每个采样点算 `w = max(1/vMax, (dθ/ds)/ω)`（单位 s/m），
 * 然后按 `Σ w·(1/count)` 累积——把 `w` 当成了 `dt/dq`。等 `q` 区间不等弧长，
 * 于是：
 *
 * 1. **量纲错**：`w` 是「每米多少秒」，加权却用「每格 1/count」，积分出来不是秒；
 * 2. **分布错**：把「这一段要走多远」从时间分配里抹掉了，镜头路径弧长密度
 *    变化 1.4–3 倍的航段上，时间被均匀摊到 `q` 而不是摊到路上；
 * 3. **口径错**：只吃方向角、不吃完整四元数（滚转需求看不见）。
 *
 * 现在映射只在 `DemandAnalysis.intervals.seconds` 上做**累积 + 归一化**。
 * 那张表就是需求积分本身（同一个循环产出），所以「需求对、映射错」在结构上
 * 不可能发生：没有第二份密度曲线可以写错。
 *
 * 归一化到计划时长会把表整体拉伸（撞天花板时），实际速度按 `required/planned`
 * 等比放大——那不是错误，是必须被逐点复核的事实。
 */
export function buildPlannedMapping(analysis: DemandAnalysis): TimeMapping {
  const frames = analysis.frames;
  const intervals = analysis.intervals;
  const count = Math.max(1, intervals.count);
  const positions = new Float64Array(frames.length);
  const times = new Float64Array(frames.length);

  for (let index = 0; index < frames.length; index += 1) positions[index] = frames[index]!.q;

  let acc = 0;
  times[0] = 0;
  for (let index = 0; index < count; index += 1) {
    acc += intervals.seconds[index]!;
    times[index + 1] = acc;
  }
  const meanDensity = acc;
  for (let index = 0; index < times.length; index += 1) {
    times[index] = meanDensity > 1e-12 ? times[index]! / meanDensity : index / count;
  }

  return Object.freeze({
    kind: 'table' as const,
    progressAt: (raw: number) => {
      const target = clamp(raw, 0, 1);
      // 空表 / 单点：没有可插值的东西，直接给端点，绝不返回 NaN。
      if (times.length < 2) return positions[0] ?? 0;
      let low = 0;
      let high = times.length - 1;
      while (low < high) {
        const mid = (low + high) >> 1;
        if ((times[mid] ?? 0) < target) low = mid + 1;
        else high = mid;
      }
      if (low === 0) return positions[0] ?? 0;
      const previousTime = times[low - 1] ?? 0;
      const currentTime = times[low] ?? 1;
      const delta = currentTime - previousTime;
      // 退化区间会让两个时间点重合：停在原处是物理事实，不要回退到别的区间。
      if (!(delta > 1e-12)) return positions[low] ?? 1;
      const ratio = (target - previousTime) / delta;
      const previousPosition = positions[low - 1] ?? 0;
      const currentPosition = positions[low] ?? 1;
      return previousPosition + (currentPosition - previousPosition) * ratio;
    },
    positions,
    times,
    meanDensity,
  });
}

/** `confirm` 的结论：只有在**独立复算**全部通过时才可能 `VERIFIED_FEASIBLE`。 */
export type ConfirmResult = {
  feasibility: MotionFeasibility;
  constraints: readonly MotionConstraint[];
  peakSpeed: number;
  peakAngularRate: number;
  samples: number;
  reasons: string[];
};

/**
 * **独立最终确认**（R1-02 的 `confirm`）。
 *
 * 它不信任 `planLegMotion` 的任何结论：拿 `plan.mapping` 与 `plan.leg` 重新采样，
 * 逐点算 `‖dP‖/dt` 与 `dθ/dt`，再与五条限额比。这就是「时间密度积分出来的时长
 * 被压缩到上限之后，必须重新验证」的那一步。
 */
export function confirmMotionPlan(
  plan: MotionPlan,
  context: {
    sampler: MotionPathSource;
    tuning?: CameraTuning;
    deviation?: Vector3 | null;
    samples?: number;
    lookField?: LookField | null;
  },
): ConfirmResult {
  const tuning = context.tuning ?? CAMERA_TUNING;
  const leg = materializeLeg(plan.leg);
  const measurement = measureExecutedMapping({
    sampler: context.sampler,
    leg,
    tuning,
    mapping: plan.mapping,
    duration: plan.duration.planned,
    deviation: context.deviation ?? null,
    endLookAt: plan.end.lookAt,
    windows: plan.windows,
    samples: context.samples ?? 1024,
    reference: plan.reference,
    lookField: context.lookField ?? null,
  });
  const constraints = constraintsFromMeasurement(measurement, {
    vMax: plan.speed.vMax,
    maxTurnRate: tuning.orientation.maxTurnRate,
    ceiling: plan.duration.ceiling,
    planned: plan.duration.planned,
    required: plan.duration.required,
  });

  const reasons: string[] = [];
  let feasibility: MotionFeasibility;

  if (measurement.degenerateFrames > 0 || !plan.demand.complete || !plan.demand.converged) {
    feasibility = 'UNRESOLVED_NUMERICS';
    reasons.push(
      `数值不可用：退化帧 ${measurement.degenerateFrames}，需求 complete=${plan.demand.complete}，converged=${plan.demand.converged}。`,
    );
  } else if (constraints.some((item) => item.applicable !== false && !item.satisfied)) {
    feasibility = 'INFEASIBLE';
    for (const item of constraints) {
      if (item.applicable !== false && !item.satisfied) {
        reasons.push(
          `${item.kind}：实测 ${item.worst.toFixed(4)} 超限 ${item.limit.toFixed(4)}（q=${item.at.toFixed(3)}，+${(
            item.excess * 100
          ).toFixed(1)}%）。`,
        );
      }
    }
  } else {
    // **几何层到此为止**（CAMERA-03-C-R2 / E04）。
    //
    // 这里量的是「沿计划的时间表重采样之后，速度/角速度/时长账本自洽」，
    // 用的是**前视方向的差分**——它看不见限速器、阻尼与末帧对齐。
    // R1 在这一层直接给 `VERIFIED_FEASIBLE`，等于用「映射自洽」冒充「执行已验证」。
    // 现在最多 `ESTIMATED`；`VERIFIED_FEASIBLE` 只能由
    // `confirmControllerExecution`（真的把控制器跑一遍）给出。
    feasibility = 'ESTIMATED';
    reasons.push('几何映射自洽（速度/角速度/时长账本）；执行层需 confirmControllerExecution 复核。');
  }

  return {
    feasibility,
    constraints: Object.freeze(constraints),
    peakSpeed: measurement.peakSpeed,
    peakAngularRate: measurement.peakAngularRate,
    samples: measurement.samples,
    reasons,
  };
}

/** 只读的末帧抵达判定：合法剩余预算内才允许精确对齐（R1-04）。 */
export function canSnapToEnd(
  current: Quaternion,
  endQuaternion: Quaternion,
  maxTurnRate: number,
  delta: number,
  epsRad: number,
): { allowed: boolean; residualRad: number; budgetRad: number } {
  const residualRad = quaternionAngleStable(current, endQuaternion);
  const budgetRad = Math.max(0, maxTurnRate) * Math.max(0, delta) + epsRad;
  return { allowed: residualRad <= budgetRad, residualRad, budgetRad };
}

/** 供报告使用：把约束折成「哪几条没满足」。 */
export function failedConstraints(constraints: readonly MotionConstraint[]): MotionConstraintKind[] {
  return constraints.filter((item) => !item.satisfied).map((item) => item.kind);
}

/**
 * 时间映射指纹（IF04）：把 `progressAt` 在固定网格上的取值折成一个 32 位整数。
 *
 * 为什么需要它：`planSignature` 记的是「时长 / 窗口 / 剖面身份」，但**没有**记
 * 「时间→空间的这条曲线」。两个时长相同的计划可以有完全不同的映射（比如剖面
 * 换了增益），执行起来位置节奏完全不同，签名却一样。量测要能回答「我量的是
 * 哪一条映射」，就必须能对映射本身取指纹。
 *
 * 实现是纯函数：同一份映射恒得同一个数，跨进程一致（不依赖 `Math.random`、
 * 不依赖时间）。网格取 16 个等分点足够——映射是单调分段插值，任何真实差异都会
 * 在若干个点上露出 1e-6 以上的差。
 */
export function mappingFingerprint(mapping: TimeMapping | null): number {
  if (!mapping) return 0;
  let hash = 2166136261;
  const push = (value: number): void => {
    const scaled = Math.round(value * 1e9);
    hash = (Math.imul(hash, 16777619) ^ (scaled & 0x7fffffff)) >>> 0;
  };
  for (let index = 0; index <= 16; index += 1) {
    push(mapping.progressAt(index / 16));
  }
  push(mapping.meanDensity);
  return hash;
}

/** 把一个计划折成可比较的指纹串（证明执行的是同一份计划）。 */
export function planSignature(plan: MotionPlan): string {
  return [
    plan.strategy,
    plan.identity.fingerprint,
    plan.identity.revision,
    plan.duration.planned.toFixed(6),
    plan.windows.introEnd.toFixed(6),
    plan.windows.outroStart.toFixed(6),
    plan.windows.outroSettleEnd.toFixed(6),
    plan.mapping.kind,
    // 降速身份必须进签名：`V1`（强制自适应降速）与 `V2`（生产基线，默认不降速）
    // 在时长与窗口上可以完全相同，唯一差别就是**有没有那条剖面**。
    // 不把它写进签名，两个策略就会被审计成「同一份计划」——R1-07 明令禁止。
    plan.speed.shaped ? `shaped:${plan.speed.meanWeight.toFixed(6)}` : 'flat',
    plan.demand.requiredSeconds.toFixed(6),
    // 方向场身份同样必须进签名：G4（路径切向）与 G5（前视弦）可以在时长、
    // 窗口、映射上完全相同，唯一差别就是「看向哪」。不写进签名，
    // 两份不同的计划会被审计成同一份。
    plan.lookFieldId,
  ].join('|');
}
