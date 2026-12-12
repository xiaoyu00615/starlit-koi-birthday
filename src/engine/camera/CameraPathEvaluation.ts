import { Vector3 } from 'three';

import { smoothstep } from '../math/easing';
import type { OrbitLeg } from '../orbit/OrbitPlan';
import type { MotionPathSource } from './MotionPathSource';
import type { CameraTuning } from './CameraConfig';

/**
 * 统一路径求值（CAMERA-03-A / A02）。
 *
 * ## 它解决什么
 *
 * 在这个模块之前，「镜头这一帧在哪」散落在三处：
 *
 * 1. `CameraMotion.update` 里现算 `sampler.sample(leg, eased)` 再加偏离补偿；
 * 2. `CameraLegTrace` 为了量速度，又按 `t` 反推一次位置（它调的是同一个采样器，
 *    但时间基准与 `CameraMotion` 不同源，见 A04）；
 * 3. `CameraSpeedProfile.peakSpeedOf` 为了估峰值，再按 `s` 采样一次
 *    （它还漏掉了偏离补偿——见 M-10 的 `NO_OP` 归因）。
 *
 * 三处都「调同一个采样器」，但**组合方式各写一遍**。任何一处漏项，量测就不再是
 * 产品的量。这个模块把组合方式收成**一份**：位置是 `(leg, q)` 的显式函数，
 * 给定同一份配置与同一个 `q`，只能得到同一个点。
 *
 * ## 五个必须分开的量
 *
 * | 记号 | 含义 | 本模块字段 |
 * | --- | --- | --- |
 * | `R` | 原始可见星轨上的点 | `rail` |
 * | `O` | 伴轨偏移（设计值，不含偏离补偿） | `offset` |
 * | `D` | 起点偏离补偿（已按 `join` 衰减） | `deviation` |
 * | `P` | 实际镜头位置 = `R + O + D` | `position` |
 * | `u` | 轨道等弧长参数；入场段为 `null` | `u` |
 *
 * 另有三个「进度」必须分清（历史上最容易混的一处）：
 *
 * - `q`：**航段归一化空间进度** `0→1`，等价于 `OrbitSampler.sample` 的第二参；
 * - `arc`：本段物理弧长 `q · arcLength`（世界单位）；
 * - `t`：**航段局部时间**（秒）。它不属于本模块——本模块是纯几何，不看时间。
 *
 * ## 契约（A02 的验收对象）
 *
 * 1. **纯**：不读 DOM / WebGL / React / `Math.random` / `Date.now` / `performance.now`，
 *    也不读任何「上一帧」状态。同一 `(leg, q, deviation)` 反复求值逐位相同。
 * 2. **无速度依赖**：入参里没有速度、没有时间、没有 `s(t)` 映射，
 *    因此不存在「速度依赖路径、路径又依赖瞬时速度」的循环。
 *    `CameraLookAhead` 需要速度——那是**朝向**的事，由调用方在拿到 `P` 之后自己算。
 * 3. **无隐藏默认**：`joinWindow` 必须显式给（`CameraMotion` 传 0.45），
 *    不在这里悄悄写死一个「和产品差不多」的数。
 * 4. **不改几何**：本模块只做组合，不新增偏移形态、不改任何默认参数。
 *    撤销本模块的收益只需让调用方继续自己组合——逐位等价。
 */

/**
 * 偏离补偿的衰减窗口：在这段进度里「起点偏差」抹平。
 *
 * 定义放在路径求值模块里而不是控制器里（CAMERA-03-C-R1 / C00-1a 的顺带收益）：
 * 需求分析、量测与控制器都要用同一个数，而控制器会 import 规划器——
 * 反向依赖会形成循环。这里没有依赖，所有消费者都能安全引用。
 */
export const JOIN_WINDOW = 0.45;

/**
 * 一次路径求值的完整状态（调用方持有、逐帧复用，避免分配）。
 *
 * 字段都是**本帧实算值**，不是设计常量：`offset` 会随 `edgeWeight` 收拢，
 * `deviation` 会随 `join` 衰减。
 */
export type PathState = {
  /** 原始可见星轨上的点 `R`。 */
  readonly rail: Vector3;
  /** 轨道切向（沿 `u` 增大方向；反向行程还要取负才是前进方向）。 */
  readonly tangent: Vector3;
  /** 本帧前进方向（反向段已取负；入场段等于 `to - from`）。 */
  readonly travel: Vector3;
  /** 伴轨偏移 `O = P_rail − R`（入场段恒为零向量）。 */
  readonly offset: Vector3;
  /** 起点偏离补偿的实际施加量 `D`（已按 `1−join` 衰减）。 */
  readonly deviation: Vector3;
  /** 实际镜头位置 `P = R + O + D`。 */
  readonly position: Vector3;
  /** 轨道等弧长参数；入场段为 `null`（没有主轨道参数，不伪造成 0）。 */
  u: number | null;
  /** 航段归一化空间进度 `q ∈ [0,1]`。 */
  q: number;
  /** 本段物理弧长（世界单位）：`arcLength` 是整段，`arc` 是本帧走到的位置。 */
  arcLength: number;
  /** 本帧走到的物理弧长位置 `q · arcLength`。 */
  arc: number;
  /** 伴轨偏移模长 `‖O‖`。 */
  offsetLength: number;
  /** 偏离补偿模长 `‖D‖`（未衰减的满额值见 `deviationFull`）。 */
  deviationLength: number;
  /** 未衰减的偏离满额模长 `‖起点 − 计划位‖`：量「接轨窗口里要抹掉多少」。 */
  deviationFull: number;
};

/** 新建一组可复用的求值状态（每个控制器 / 每次量测各持一份）。 */
export function createPathState(): PathState {
  return {
    rail: new Vector3(),
    tangent: new Vector3(),
    travel: new Vector3(),
    offset: new Vector3(),
    deviation: new Vector3(),
    position: new Vector3(),
    u: null,
    q: 0,
    arcLength: 0,
    arc: 0,
    offsetLength: 0,
    deviationLength: 0,
    deviationFull: 0,
  };
}

/** 逐位复制一份状态（量测要留档时必须复制，不能持有复用对象）。 */
export function clonePathState(state: PathState): PathState {
  return {
    rail: state.rail.clone(),
    tangent: state.tangent.clone(),
    travel: state.travel.clone(),
    offset: state.offset.clone(),
    deviation: state.deviation.clone(),
    position: state.position.clone(),
    u: state.u,
    q: state.q,
    arcLength: state.arcLength,
    arc: state.arc,
    offsetLength: state.offsetLength,
    deviationLength: state.deviationLength,
    deviationFull: state.deviationFull,
  };
}

/**
 * 在 `out` 里求值：`P(q) = R(q) + O(q) + D(q)`。
 *
 * `deviation` 是**未衰减的满额向量**（起点与计划位的差），衰减由本函数按
 * `1 − smoothstep(0, joinWindow, q)` 完成——与 `CameraMotion` 原来的写法逐位相同。
 * 传 `null` 表示「没有接轨偏差」（起点就在轨道上）。
 *
 * @param joinWindow 偏离补偿的衰减窗口（航段进度）。必须显式给，见模块契约第 3 条。
 */
export function evaluatePathInto(
  out: PathState,
  sampler: MotionPathSource,
  leg: OrbitLeg,
  q: number,
  deviation: Vector3 | null,
  joinWindow: number,
  tuning?: CameraTuning,
): PathState {
  const clamped = Math.min(1, Math.max(0, Number.isFinite(q) ? q : 0));

  // 采样器返回的是**共享缓冲区**，必须当场复制：本函数返回后它会被下一次采样覆盖。
  // `tuning` 省略时用采样器当前那份；控制器飞行中必须传本段**冻结快照**（B02）。
  const sample = sampler.sample(leg, clamped, tuning);
  out.rail.copy(sample.rail);
  out.tangent.copy(sample.tangent);
  out.u = sample.u;
  out.q = clamped;
  out.arcLength = leg.arcLength;
  out.arc = leg.arcLength * clamped;

  // `O` 由定义给出，不由采样器内部字段给出：`P_rail = R + O`。
  out.offset.subVectors(sample.position, out.rail);
  out.offsetLength = out.offset.length();

  out.travel.copy(sample.tangent);
  if (leg.kind === 'rail' && leg.backward) {
    out.travel.negate();
  }

  out.deviation.set(0, 0, 0);
  out.deviationLength = 0;
  out.deviationFull = deviation ? deviation.length() : 0;

  out.position.copy(sample.position);

  if (deviation && out.deviationFull > 0) {
    // 衰减窗口与 `CameraMotion` 同口径：`smoothstep(0, 0.45, q)`。
    const residual = 1 - smoothstep(0, joinWindow, clamped);
    if (residual > 0) {
      out.deviation.copy(deviation).multiplyScalar(residual);
      out.deviationLength = out.deviation.length();
      out.position.add(out.deviation);
    }
  }

  return out;
}

/**
 * 三种「路径」，本模块只负责前两种，第三种归控制器（CAMERA-03-B / B00-1）。
 *
 * | 角色 | 定义 | 谁用 |
 * | --- | --- | --- |
 * | `reference` | `P_ref(q) = R(q) + O(q)`，不含起点偏离补偿 | 需求角速度、几何上界 |
 * | `planned` | `P_plan(q) = R(q) + O(q) + D(q)`，段首吸收真实位姿 | 控制器推进、逐帧量测 |
 * | `delivered` | 控制器**实际交付**给渲染的那一个位姿 | 位姿证据、末帧对齐 |
 *
 * 为什么要写成显式角色而不是「传不传 deviation」：A 阶段发现两处混用——
 * `peakSpeedOf` 估峰时漏了 `O` 的一半（只调 `sampler.sample(...).position`，
 * 没有 deviation），`requiredRateAt` 又明确传 `null` deviation 去算「这条路
 * 要求转多快」。两者都在算「镜头的路」，却各用了不同的路径。
 *
 * `delivered` **不在这里**：它只在控制器里存在（末帧对齐会把位姿改写成
 * `finalPosition`），任何在这里复算出来的值都只是它的近似。
 */
export type PathRole = 'reference' | 'planned';

/** 理想参考路径 `R + O`（不含起点偏离补偿）：几何要求用它。 */
export function referencePathInto(
  out: PathState,
  sampler: MotionPathSource,
  leg: OrbitLeg,
  q: number,
  joinWindow: number = 0,
  tuning?: CameraTuning,
): PathState {
  return evaluatePathInto(out, sampler, leg, q, null, joinWindow, tuning);
}

/**
 * 实际规划路径 `R + O + D`：控制器推进与逐帧量测用它。
 *
 * `deviation` 传 `null` 时与 `referencePathInto` 逐位相同——这不是巧合，
 * 而是「没有接轨偏差时两条路重合」这件事本身。
 */
export function plannedPathInto(
  out: PathState,
  sampler: MotionPathSource,
  leg: OrbitLeg,
  q: number,
  deviation: Vector3 | null,
  joinWindow: number,
  tuning?: CameraTuning,
): PathState {
  return evaluatePathInto(out, sampler, leg, q, deviation, joinWindow, tuning);
}

/**
 * 分配式便捷封装（测试与一次性求值用）。
 *
 * 逐帧路径**不要**用它：每次都会新建一组 `Vector3`，60 fps 下是每秒数百个临时对象。
 */
export function evaluatePath(
  sampler: MotionPathSource,
  leg: OrbitLeg,
  q: number,
  deviation: Vector3 | null,
  joinWindow: number,
): PathState {
  return evaluatePathInto(createPathState(), sampler, leg, q, deviation, joinWindow);
}

/**
 * 航段进度 `q` 与轨道参数 `u` 的互相换算。
 *
 * 两者是**线性**关系：`u = uFrom + (uTo − uFrom)·q`。写成函数而不是让各处自己乘，
 * 是因为这个式子在某处被写错过（把 `|uTo − uFrom|` 当跨度，反向段就得不到 `q=1`）。
 */
export function uAtProgress(leg: OrbitLeg, q: number): number | null {
  if (leg.kind !== 'rail') {
    return null;
  }
  return leg.uFrom + (leg.uTo - leg.uFrom) * Math.min(1, Math.max(0, q));
}

/** `u` 反解 `q`；落在段外时夹紧。入场段没有 `u`，返回 `NaN`（不伪造 0）。 */
export function progressAtU(leg: OrbitLeg, u: number | null): number {
  if (u === null || leg.kind !== 'rail') {
    return Number.NaN;
  }
  const low = Math.min(leg.uFrom, leg.uTo);
  const high = Math.max(leg.uFrom, leg.uTo);
  const span = high - low;
  if (span < 1e-9) {
    return 0;
  }
  const value = leg.backward ? (high - u) / span : (u - low) / span;
  return Math.min(1, Math.max(0, value));
}

/**
 * 路径配置指纹：把「这份路径配置」压成一个可比较的数。
 *
 * 用途只有一个——**证明两次求值用的是同一份配置**。它不是哈希（不做抗碰撞），
 * 也不需要：它只需在同一进程内区分「换了 leg / 换了 tuning / 换了轨道」。
 *
 * 组成：轨道总弧长、本段 `uFrom/uTo`、伴轨偏移的五个参数、抵达构图的两个距离。
 * 这些恰好就是「同一份路径配置」的全部自由度（A02 的契约第 1 条）。
 */
/** 把路径身份串折成一个数（只用于 `pathFingerprint` 的组成项）。 */
function pathSourceHash(id: string): number {
  let hash = 0;
  for (let index = 0; index < id.length; index += 1) {
    hash = (Math.imul(hash, 31) + id.charCodeAt(index)) >>> 0;
  }
  return hash % 1_000_003;
}

export function pathFingerprint(
  sampler: MotionPathSource,
  leg: OrbitLeg,
  companion: {
    edge: number;
    midPullBack: number;
    midRise: number;
    midLateral: number;
  },
  arrival: { distance: number; rise: number },
): number {
  const parts = [
    // 路径身份（IF04）：G4 / G5 的轨道、`u` 区间、伴轨参数与 G2 完全相同，
    // 只有镜头自己那条线不同。少了这一项，两份不同的计划会撞成同一个指纹。
    pathSourceHash(sampler.pathSourceId),
    sampler.totalLength,
    leg.arcLength,
    leg.kind === 'rail' ? leg.uFrom : 0,
    leg.kind === 'rail' ? leg.uTo : 0,
    leg.kind === 'rail' && leg.backward ? 1 : 0,
    companion.edge,
    companion.midPullBack,
    companion.midRise,
    companion.midLateral,
    arrival.distance,
    arrival.rise,
  ];

  // 定点累加：同一组输入顺序下逐位可复现；乘数与模都是 2 的幂附近的大素数，
  // 保证「改一个参数就会变」，又不引入浮点累积误差。
  let fingerprint = 2166136261;
  for (const part of parts) {
    const scaled = Math.round(part * 1e6);
    fingerprint = (Math.imul(fingerprint, 16777619) ^ (scaled & 0x7fffffff)) >>> 0;
  }
  return fingerprint;
}
