import { Vector3 } from 'three';

import { clamp, easeInOutCubic } from '../math/easing';
import type { OrbitLeg } from '../orbit/OrbitPlan';
import type { LookField, MotionPathSource } from './MotionPathSource';
import { CAMERA_TUNING, type CameraTuning } from './CameraConfig';
import { resolveLookAhead, resolveLookFieldTarget } from './CameraLookAhead';
import { createPathState, evaluatePathInto } from './CameraPathEvaluation';

/**
 * 曲率自适应速度（M01-CAMERA-02 的方案 A）。
 *
 * 想法很简单：**总时长不变，把时间挪到急弯上**。直道上少花一点、折角处多花一点，
 * 于是整段飞行不会变慢，而镜头在最需要的地方有余量。
 *
 * 实现是一次**单调重参数化**：位置进度 `s` 不再是 `easeInOutCubic(raw)`，
 * 而是 `warp(easeInOutCubic(raw))`，其中 `warp` 是「时间密度」的累积分布的逆。
 *
 * **密度是物理量，不是启发式的 `κ̂²`。** 沿轨道以速度 `v` 走，曲率 `κ` 处
 * 视线方向的角速度需求就是 `v·κ`；要让它不超过 `maxTurnRate`，该处的速度
 * 必须降到 `maxTurnRate / κ`。于是时间密度
 *
 * ```
 * w(s) = 1 + gain · max(0, κ(s)·v_cruise / maxTurnRate - 1)
 * ```
 *
 * 即「需求超出上限多少倍，就在这里多花多少倍时间」。用 `κ̂²` 归一化的旧写法
 * 与这个量纲无关：实测同一段路 08，旧写法只把误差峰从 126.8° 压到 115.2°，
 * 而物理密度能把它压到 30° 以内——差别不在参数，在量纲。
 *
 * 三条设计约束：
 * 1. **帧率无关**：`warp` 只是 `raw` 的函数，不看 delta；30/60/120fps 同解。
 * 2. **首尾速度仍为零**：外层保留 `easeInOutCubic`，起停的加减速不受影响。
 * 3. **退化安全**：直段上需求不超过上限，`warp` 退化成恒等映射。
 *
 * 已知边界：它只**重新分配**时间。当折角要求的时间超过整段总时长时
 * （`docs/evidence/m01-camera-02/data/corner-time-budget.json`），
 * 再好的调度也追不上——那是几何问题，不是调度问题。
 */

export type SpeedProfile = {
  /** 等距的位置进度（0→1），第 i 项就是 i / PROFILE_SAMPLES。 */
  positions: Float64Array;
  /** 走到该位置时已经花掉的时间比例（0→1，单调递增）。 */
  cumulativeTime: Float64Array;
  /** 曲率峰值（1 / 世界单位），用于报告。 */
  maxCurvature: number;
  /** 需求角速度相对上限的峰值倍数（>1 表示按巡航速度走必然跟不上）。 */
  maxDemand: number;
  /**
   * 时间密度的积分均值 `∫w ds`。
   *
   * 它同时是**时长倍数**：直道保持原速，只有急弯降速，于是整段要花的时间
   * 正好是原来的 `meanWeight` 倍。把它乘上基础时长就是「不改变任何一处
   * 瞬时速度」所需要的最短时长。不给够这个时长，直道就只能被加速——
   * 实测 encounter→eternity 会从 51 单位/秒涨到 65，撞穿既有的峰速判据。
   */
  meanWeight: number;
};

/** 曲率密度曲线的采样点数。512 点：折角宽度只有 0.9 个世界单位，256 点会取不到峰。 */
const PROFILE_SAMPLES = 512;

/** 曲率有限差分的弧长步长（世界单位）。 */
const CURVATURE_STEP = 0.05;

/** 求「前视方向转角率」时在进度上取的差分步长。 */
const DIRECTION_STEP = 0.002;

/**
 * 生成一条密度曲线并积分成 `s → t` 映射。
 *
 * 返回 null 表示「这段路没有可用的曲率信息」（入场段 / 全直），调用方应当
 * 退回线性缓动——生成的映射若处处相同，多走一次二分查找没有意义。
 *
 * @param gain 需求超限倍数的额外放大系数。1 = 纯物理口径；<1 更保守，>1 更激进。
 */
export function buildSpeedProfile(
  sampler: MotionPathSource,
  leg: OrbitLeg,
  gain: number,
  tuning: CameraTuning = CAMERA_TUNING,
  lookField: LookField | null = null,
): SpeedProfile | null {
  if (!(gain > 0) || leg.kind !== 'rail') {
    return null;
  }

  const total = Math.max(1e-9, sampler.totalLength);
  const s = new Float64Array(PROFILE_SAMPLES + 1);
  const density = new Float64Array(PROFILE_SAMPLES + 1);
  const demands = new Float64Array(PROFILE_SAMPLES + 1);
  // 需求角速度 ÷ 上限：>1 就说明这个位置按巡航速度走，镜头一定跟不上。
  const demandDivisor = Math.max(1e-6, tuning.orientation.maxTurnRate);
  let maxCurvature = 0;
  let maxDemand = 0;

  const curvatureAt = (u: number): number => {
    const du = CURVATURE_STEP / total;
    const low = clamp(u - du, 0, 1);
    const high = clamp(u + du, 0, 1);
    const arc = Math.abs(high - low) * total;
    if (arc < 1e-9) return 0;
    return sampler.tangentAt(low).angleTo(sampler.tangentAt(high)) / arc;
  };

  // 需求角速度按**前视方向的真实转角率**算，不按 κ·v：
  // 两者在折角附近能差一倍——镜头跟的是前视点，不是切线。前视距离被弦角
  // 限幅之后，方向的变化率比曲率还陡。
  const look = { target: new Vector3(), u: null as number | null, distance: 0, requested: 0 };
  const directionAt = (progress: number, out: Vector3): boolean => {
    const u = leg.uFrom + (leg.uTo - leg.uFrom) * clamp(progress, 0, 1);
    const position = sampler.sample(leg, clamp(progress, 0, 1)).position;
    if (lookField) {
      resolveLookFieldTarget(lookField, clamp(progress, 0, 1), position, tuning.cruiseSpeed, tuning, look.target, null);
    } else {
      resolveLookAhead(sampler, leg, position, u, tuning.cruiseSpeed, tuning, look);
    }
    out.subVectors(look.target, position);
    if (out.lengthSq() < 1e-12) return false;
    out.normalize();
    return true;
  };

  const before = new Vector3();
  const after = new Vector3();

  for (let index = 0; index <= PROFILE_SAMPLES; index += 1) {
    const progress = index / PROFILE_SAMPLES;
    s[index] = progress;
    density[index] = curvatureAt(leg.uFrom + (leg.uTo - leg.uFrom) * progress);
    maxCurvature = Math.max(maxCurvature, density[index]!);

    const low = progress - DIRECTION_STEP;
    const high = progress + DIRECTION_STEP;
    let demand = 0;

    if (directionAt(low, before) && directionAt(high, after)) {
      // 每单位**弧长**转过的角度 × 巡航速度 = 角速度需求（弧度 / 秒）。
      const arc = Math.abs(high - low) * leg.arcLength;
      const perUnitArc = arc > 1e-9 ? before.angleTo(after) / arc : 0;
      demand = (perUnitArc * tuning.cruiseSpeed) / demandDivisor;
    }

    demands[index] = demand;
    maxDemand = Math.max(maxDemand, demand);
  }

  if (!(maxCurvature > 1e-9) && !(maxDemand > 1e-9)) {
    return null;
  }

  const cumulative = new Float64Array(PROFILE_SAMPLES + 1);
  let acc = 0;

  const weightAt = (index: number): number => 1 + gain * Math.max(0, (demands[index] ?? 0) - 1);

  for (let index = 0; index <= PROFILE_SAMPLES; index += 1) {
    if (index > 0) {
      acc += ((weightAt(index - 1) + weightAt(index)) / 2) * (1 / PROFILE_SAMPLES);
    }
    cumulative[index] = acc;
  }

  const span = cumulative[PROFILE_SAMPLES] ?? 0;
  if (!(span > 1e-9)) {
    return null;
  }

  for (let index = 0; index <= PROFILE_SAMPLES; index += 1) {
    cumulative[index] = (cumulative[index] ?? 0) / span;
  }

  return {
    positions: s,
    cumulativeTime: cumulative,
    maxCurvature,
    maxDemand,
    meanWeight: span,
  };
}

/**
 * 把「时间进度」换成「位置进度」。
 *
 * 二分查找而不是线性扫描：这个函数每帧都要被调一次，而 256 项的线性扫描
 * 在 120fps 下也没问题——但二分更短、更容易证明单调。
 */
export function warpProgress(profile: SpeedProfile, eased: number): number {
  const target = clamp(eased, 0, 1);
  const times = profile.cumulativeTime;
  const positions = profile.positions;
  let low = 0;
  let high = times.length - 1;

  while (low < high) {
    const mid = (low + high) >> 1;
    if ((times[mid] ?? 0) < target) {
      low = mid + 1;
    } else {
      high = mid;
    }
  }

  if (low === 0) {
    return positions[0] ?? 0;
  }

  const previousTime = times[low - 1] ?? 0;
  const currentTime = times[low] ?? 1;
  const span = currentTime - previousTime;
  const ratio = span > 1e-12 ? (target - previousTime) / span : 0;
  const previousPosition = positions[low - 1] ?? 0;
  const currentPosition = positions[low] ?? 1;

  return previousPosition + (currentPosition - previousPosition) * ratio;
}

/**
 * **速度预算驱动的时—空映射**（CAMERA-03-C / C02，候选 V3）。
 *
 * ## 与 `buildSpeedProfile` 的区别（不是同一条曲线换个系数）
 *
 * `buildSpeedProfile` 的密度是 `1 + gain·max(0, demand − 1)`：**只在需求超限
 * 的地方加时间**，其余地方等速。它隐含「时长必须按 `meanWeight` 变长」，
 * 于是时长天花板装不下就只能整段放弃（`shapingSkipped`）——42 条腿里 25 条
 * 栽在这里。
 *
 * 本函数改成**直接按空间速度上限分配时间**：
 *
 * ```
 * cap(s) = maxTurnRate / |dθ/ds|(s) / safety      // 该位置允许的最大速度
 * w(s)   = max(1/V_max, 1/cap(s))                 // 走单位弧长要多少时间
 * ```
 *
 * 于是「任何位置的实际速度 ≤ cap(s)」是一条**逐点**约束，而不是全局峰值比较。
 * 时长不变的前提下，弯上多花的时间从直道来——直道因此跑到 `V_max`。
 * 这就是 C02 要求的「在相同空间位置比较候选速度与参考速度」。
 *
 * ## 已知代价
 *
 * 直道速度升到 `V_max`（实测 36 → 40 u/s 量级）。它撞的是 `#12 绝对速度`
 * ——那一条本来就是 `POLICY_PENDING`（`V_max` 未授权）。所以本函数把
 * `capSpeed` / `demandAtCap` 一并返回，让报告能直接说清「要授权多少」。
 */
export function buildCappedProfile(
  sampler: MotionPathSource,
  leg: OrbitLeg,
  tuning: CameraTuning = CAMERA_TUNING,
  options: { vMax?: number; safety?: number } = {},
): (SpeedProfile & { capSpeed: number; demandAtCap: number }) | null {
  if (leg.kind !== 'rail') {
    return null;
  }

  const vMax = Math.max(1e-3, options.vMax ?? 40);
  const safety = clamp(options.safety ?? 1.15, 1, 4);
  const demandDivisor = Math.max(1e-6, tuning.orientation.maxTurnRate);
  const look = { target: new Vector3(), u: null as number | null, distance: 0, requested: 0 };

  const directionAt = (progress: number, out: Vector3): boolean => {
    const q = clamp(progress, 0, 1);
    const u = leg.uFrom + (leg.uTo - leg.uFrom) * q;
    const position = sampler.sample(leg, q).position;
    resolveLookAhead(sampler, leg, position, u, tuning.cruiseSpeed, tuning, look);
    out.subVectors(look.target, position);
    if (out.lengthSq() < 1e-12) return false;
    out.normalize();
    return true;
  };

  const positions = new Float64Array(PROFILE_SAMPLES + 1);
  const density = new Float64Array(PROFILE_SAMPLES + 1);
  const before = new Vector3();
  const after = new Vector3();
  const floorDensity = 1 / vMax;
  let maxDemand = 0;
  let peakPerArc = 0;

  for (let index = 0; index <= PROFILE_SAMPLES; index += 1) {
    const progress = index / PROFILE_SAMPLES;
    positions[index] = progress;

    const low = progress - DIRECTION_STEP;
    const high = progress + DIRECTION_STEP;
    let perArc = 0;

    if (directionAt(low, before) && directionAt(high, after)) {
      const arc = Math.abs(high - low) * leg.arcLength;
      perArc = arc > 1e-9 ? before.angleTo(after) / arc : 0;
    }

    peakPerArc = Math.max(peakPerArc, perArc);
    const demandRatio = (perArc / demandDivisor) * safety;
    maxDemand = Math.max(maxDemand, demandRatio);
    density[index] = Math.max(floorDensity, (perArc * safety) / demandDivisor);
  }

  const cumulative = new Float64Array(PROFILE_SAMPLES + 1);
  let acc = 0;
  for (let index = 0; index <= PROFILE_SAMPLES; index += 1) {
    if (index > 0) {
      acc += ((density[index - 1]! + density[index]!) / 2) * (1 / PROFILE_SAMPLES);
    }
    cumulative[index] = acc;
  }

  const span = cumulative[PROFILE_SAMPLES] ?? 0;
  if (!(span > 1e-9)) {
    return null;
  }
  for (let index = 0; index <= PROFILE_SAMPLES; index += 1) {
    cumulative[index] = (cumulative[index] ?? 0) / span;
  }

  return {
    positions,
    cumulativeTime: cumulative,
    maxCurvature: peakPerArc,
    maxDemand,
    meanWeight: span,
    capSpeed: vMax,
    demandAtCap: maxDemand,
  };
}

/** 便捷封装：把线性进度直接换成位置进度。 */
export function positionProgress(
  profile: SpeedProfile | null,
  raw: number,
): number {
  const eased = clamp(easeInOutCubic(clamp(raw, 0, 1)), 0, 1);
  return profile ? warpProgress(profile, eased) : eased;
}

/**
 * 按给定映射跑一遍位置，返回瞬时速度峰值（世界单位 / 秒）。
 *
 * 为什么要现算而不是解析求导：镜头的实际位置 = 轨道点 + 伴轨偏移，而偏移在
 * 折角处会绕着轨道点扫过去——那段「镜头自己走的路」比轨道长得多，瞬时速度
 * 的峰值几乎全部来自它（实测某段轨道均速 8.5，峰速 207）。只对轨道弧长求导
 * 会低估计一个数量级，判不出「会不会冲出去」。
 *
 * 采样点不多（默认 96）：这里只用来定一个时长下限，不需要高精度。
 *
 * ## B00-1：位置必须走统一求值，且要能带上起点偏离补偿
 *
 * 旧实现直接取 `sampler.sample(leg, eased).position`——那是 `R + O`，
 * 也就是**参考路径**。而 `deviation`（接轨补偿）在段首会额外走一段路，
 * 那段路的峰值不在参考路径上。两者之差正是「估峰偏低、于是时长给得太短」
 * 的来源之一（F02 / M-10 的 `NO_OP` 归因）。
 *
 * `deviation` 默认 `null`：**默认行为逐位不变**，因为「规划器改用完整路径」
 * 会改变时长（`resolveWindows` 拿它当又一条时长下限），那属于产品行为变更，
 * 按 B00-1 的要求隔离在候选接口后面，不在这里擅自接线。
 */
export function peakSpeedOf(
  sampler: MotionPathSource,
  leg: OrbitLeg,
  profile: SpeedProfile | null,
  duration: number,
  samples = 96,
  deviation: Vector3 | null = null,
  joinWindow = 0,
): number {
  if (!(duration > 1e-9)) return Number.POSITIVE_INFINITY;

  const dt = duration / samples;
  const path = createPathState();
  let hasPrevious = false;
  let previousX = 0;
  let previousY = 0;
  let previousZ = 0;
  let peak = 0;

  for (let index = 0; index <= samples; index += 1) {
    const raw = index / samples;
    const eased = positionProgress(profile, raw);
    const state = evaluatePathInto(path, sampler, leg, eased, deviation, joinWindow);
    const { x, y, z } = state.position;

    if (hasPrevious) {
      peak = Math.max(peak, Math.hypot(x - previousX, y - previousY, z - previousZ) / dt);
    }
    previousX = x;
    previousY = y;
    previousZ = z;
    hasPrevious = true;
  }

  return peak;
}
