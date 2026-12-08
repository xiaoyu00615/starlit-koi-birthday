import type { Vector3 } from 'three';

import { CAMERA_TUNING } from '../../src/engine/camera/CameraConfig';
import { OrbitSampler } from '../../src/engine/orbit/OrbitSampler';
import { traceLeg, type LegTrace, type LegTraceOptions } from '../../src/engine/camera/CameraLegTrace';
import { createOrbitLeg, createOrbitPlan, type OrbitLeg, type OrbitPlan } from '../../src/engine/orbit/OrbitPlan';
import { adjacentPairsForSeed, anchorsForSeed, orderForSeed } from '../fixtures/journey-orbit';

/**
 * RED 阶段的**共用量测夹具**（不是测试文件本身：文件名不含 `.test`，vitest 不会单独收集它）。
 *
 * 它只做三件事，全部与产品同源：
 * 1. 用产品自己的 `createOrbitPlan` 建路线（锚点由 `createJourneyOrder(seed)` 派生）；
 * 2. 用产品自己的 `createOrbitLeg` 枚举 **42 条有向航段**（7 个节点两两成对）；
 * 3. 用产品自己的 `traceLeg` 跑一遍，把每一帧的位姿、角度、速度原样交出去。
 *
 * 这里**不做判定**：阈值与判据留给各测试文件，免得「夹具顺手把结论也定了」。
 */

/**
 * 基准种子：`docs/plans/M01-CAMERA-03-RED-MATRIX.md §1` 指定的固定种子。
 *
 * 42 条有向航段的编号以这个种子的访问顺序为准（`L01 = departure→encounter`）。
 * 换种子会换顺序 → 换曲线，因此编号也必须随之重排，见 `buildLegsForSeed`。
 */
export const BASELINE_SEED = 20260421;

/**
 * 基准种子的访问顺序（**从生产 `createJourneyOrder` 派生**，不再手抄坐标）。
 *
 * 保留 `ROUTE` 这个名字是为了兼容既有引用；它现在是派生结果而不是数据源。
 */
export const ROUTE: ReadonlyArray<readonly [string, readonly [number, number, number]]> =
  anchorsForSeed(BASELINE_SEED).map(
    (anchor) => [anchor.id, anchor.position] as const,
  );

export const NODE_IDS: readonly string[] = ROUTE.map(([id]) => id);

/** 角速度硬上界（度 / 秒）：`maxTurnRate × 180/π`，**不是** 95 加一个拍出来的容差。 */
export const OMEGA_DEG = (CAMERA_TUNING.orientation.maxTurnRate * 180) / Math.PI;

/**
 * 浮点相对容差。
 *
 * 复审冻结值原为 `1e-9`，并写明「仅允许依据独立数值实验校准」。
 * RED 阶段的定标实验（`camera-precision.test.ts`）给出实测上确界
 * **7.98e-6**，出现在「剩余角 / 步长 ≈ 1.5」时：
 *
 * - 那一段的 `angleTo` 在 `dot → 1` 附近导数发散，`maxAngle / angle` 带上
 *   相对误差，于是 `slerp` 实际转过的角比标称值大几个 ppm；
 * - 剩余角 ≥ 2 倍步长时误差回落到 1e-12（纯浮点），说明它**不是**控制余量，
 *   而是「目标几乎就在眼前」时求交的精度损失。
 *
 * 因此取 `1e-5`（实测上确界向上取整到一档），并保留实验出处。
 * 它**不吸收**真正的越界：42 条腿里越界的那些是 185–6120°/s，差三个数量级。
 */
export const EPS_FLOAT = 1e-5;

/** `preSnapResidual` 的初始验收阈值（任务 B 冻结值）：1e-6 rad。 */
export const EPS_SNAP_RAD = 1e-6;

export const DEG_PER_RAD = 180 / Math.PI;

const planCache = new Map<number, OrbitPlan>();

/** 某个种子的轨道计划（缓存：同一种子的 42 条航段共用同一条轨道）。 */
export function planForSeed(seed: number): OrbitPlan {
  const cached = planCache.get(seed);

  if (cached) {
    return cached;
  }

  const built = createOrbitPlan(anchorsForSeed(seed), CAMERA_TUNING);
  planCache.set(seed, built);
  return built;
}

/** 基准种子的计划。既有调用点的默认值。 */
export function plan(): OrbitPlan {
  return planForSeed(BASELINE_SEED);
}

export type LegSpec = {
  /** 稳定 ID：`L01`…`L42`，顺序见 `buildLegs()`。 */
  id: string;
  fromId: string;
  toId: string;
  /** 人读得到的名字，例如 `wish→departure`。跨稿对账用**这个名字**，不用 ID。 */
  pair: string;
  leg: OrbitLeg;
  backward: boolean;
  arcLength: number;
  /** 几何基线时长（未含转身延长）。 */
  baseDuration: number;
};

/**
 * 42 条有向航段。
 *
 * 编号规则（本稿固定，写进报告 §5）：**外层按出发节点在 `ROUTE` 里的顺序，
 * 内层按目标节点的同一顺序跳过自身**。于是 `L01 = departure→encounter`、
 * `L07 = encounter→departure`，以此类推。
 *
 * ⚠️ 这套编号**不保证**与 R1 普查稿的 `L-xx` 一一对应：R1 的脚本没有入库，
 * 编号无法复原。因此所有跨稿对账一律用 `pair` 名字（如「`wish→departure`」），
 * 见报告 §5.2 的对账表。R1 的 `L-08 encounter→wish` 在本稿是 `L09`——
 * 这一点在 §6.2 的「101.99° 身份核对」里逐条验过。
 */
export function buildLegs(target: OrbitPlan = plan(), seed = BASELINE_SEED): LegSpec[] {
  const built: LegSpec[] = [];
  const order = seed === BASELINE_SEED ? NODE_IDS : orderForSeed(seed).map((id) => String(id));
  let index = 0;

  for (const from of order) {
    for (const to of order) {
      if (from === to) continue;
      const leg = createOrbitLeg(target, from, to, CAMERA_TUNING);
      if (!leg) continue;
      index += 1;
      built.push({
        id: `L${String(index).padStart(2, '0')}`,
        fromId: from,
        toId: to,
        pair: `${from}→${to}`,
        leg,
        backward: leg.kind === 'rail' ? leg.backward : false,
        arcLength: leg.arcLength,
        baseDuration: leg.duration,
      });
    }
  }

  return built;
}

/** 某条有向航段的停靠位（起点）：判据 #1 的对照值。 */
export function stancePosition(nodeId: string, target: OrbitPlan = plan()): Vector3 {
  return target.stances.get(nodeId)!.position.clone();
}

/** 某条有向航段的抵达位（终点）：判据 #2 的对照值。 */
export function arrivalPosition(leg: OrbitLeg, target: OrbitPlan = plan()): Vector3 {
  const probe = new OrbitSampler(target, CAMERA_TUNING);
  const frame = probe.arrivalFrame(leg);
  return frame ? frame.position.clone() : probe.sample(leg, 1).position.clone();
}

/** 跑一条航段。`geometryPoints` 默认压到 2：只有 #10 需要几何，其余只吃时间序列。 */
export function runLeg(
  leg: OrbitLeg,
  options: LegTraceOptions = {},
  target: OrbitPlan = plan(),
): LegTrace {
  return traceLeg(target, leg, { fps: 60, geometryPoints: 2, ...options });
}

/** 几何采样（判据 #10 与 #6 的物理宽度要用）。 */
export function sampler(target: OrbitPlan = plan()): OrbitSampler {
  return new OrbitSampler(target, CAMERA_TUNING);
}

/**
 * 某个种子下旅程**实际会飞**的 6 条相邻航段（`order[i] → order[i+1]`）。
 *
 * 为什么只用相邻段：换种子改的是「顺序」，而顺序决定锚点排列 → 决定曲线。
 * 同一种子里，同一个有向对的几何与「它是不是相邻」无关，R-01 已覆盖 42 对；
 * 这里补的是「换种子之后几何变了」这**一个自由度**，不是 210 条矩阵。
 */
export function buildRouteLegs(seed: number): LegSpec[] {
  const target = planForSeed(seed);
  const built: LegSpec[] = [];

  adjacentPairsForSeed(seed).forEach((pair, index) => {
    const leg = createOrbitLeg(target, pair.fromId, pair.toId, CAMERA_TUNING);
    if (!leg) return;
    built.push({
      id: `S${String(seed).padStart(8, '0')}-R${String(index + 1).padStart(2, '0')}`,
      fromId: pair.fromId,
      toId: pair.toId,
      pair: `${pair.fromId}→${pair.toId}`,
      leg,
      backward: leg.kind === 'rail' ? leg.backward : false,
      arcLength: leg.arcLength,
      baseDuration: leg.duration,
    });
  });

  return built;
}

/** 一条航段的「实测巡航窗口」：按帧 `cruise` 标志取 `raw` 与 `u` 的极值。 */
export function cruiseWindow(trace: LegTrace): {
  rawFrom: number;
  rawTo: number;
  uFrom: number | null;
  uTo: number | null;
  frames: number;
} {
  const cruise = trace.frames.filter((frame) => frame.cruise);
  if (cruise.length === 0) {
    return { rawFrom: Number.NaN, rawTo: Number.NaN, uFrom: null, uTo: null, frames: 0 };
  }

  const rawValues = cruise.map((frame) => frame.raw);
  const us = cruise.map((frame) => frame.u).filter((u): u is number => u !== null);

  return {
    rawFrom: Math.min(...rawValues),
    rawTo: Math.max(...rawValues),
    uFrom: us.length > 0 ? Math.min(...us) : null,
    uTo: us.length > 0 ? Math.max(...us) : null,
    frames: cruise.length,
  };
}

/**
 * 窗口内的「折角档位」——按实测最小曲率半径分两档。
 *
 * 分界 2.0 世界单位取自 PRE §2.5 的实测：锐角航段的半径在 0.29–1.58，
 * 缓角航段 ≥ 5.8，中间没有样本，所以分界值怎么取都不改变判定。
 */
export function cornerClass(minRadius: number): 'sharp' | 'gentle' | 'none' {
  if (!Number.isFinite(minRadius)) return 'none';
  if (minRadius < 1.0) return 'sharp';
  if (minRadius < 2.0) return 'sharp';
  return 'gentle';
}

/** 相邻档位的相对差（判据 #14 用）。 */
export function relativeDiff(a: number, b: number): number {
  const scale = Math.max(Math.abs(a), Math.abs(b), 1e-12);
  return Math.abs(a - b) / scale;
}

/** 等弧长网格：`Δs ≤ 1/1024`（判据 #13 的取样口径）。 */
export const SPATIAL_GRID = 1024;

/**
 * 固定采样 vs 逐帧的峰值对照（任务 C 第 9 项）。
 *
 * 「固定 N 点」= 在 `s ∈ [0,1]` 上等分 N 个位置、按 `ease` 反解时间再算速度；
 * 「逐帧」= 每帧的 `|ΔP|/dt`。两者不是同一个量，前者是后者的欠采样估计。
 */
export function fixedSamplePeakSpeed(trace: LegTrace, samples: number): number {
  const frames = trace.frames;
  if (frames.length < 2) return 0;
  const duration = frames[frames.length - 1]!.t;
  const dt = duration / Math.max(1, frames.length - 1);

  // 用已有帧序列做线性插值——不引入第二套运动学，避免「拿另一条曲线证明这条曲线」。
  const sampleAt = (t: number): [number, number, number] => {
    const clamped = Math.min(Math.max(t, 0), duration);
    const rawIndex = clamped / dt;
    const low = Math.min(frames.length - 1, Math.floor(rawIndex));
    const high = Math.min(frames.length - 1, low + 1);
    const alpha = rawIndex - low;
    const a = frames[low]!.position;
    const b = frames[high]!.position;
    return [a[0] + (b[0] - a[0]) * alpha, a[1] + (b[1] - a[1]) * alpha, a[2] + (b[2] - a[2]) * alpha];
  };

  const step = duration / Math.max(1, samples - 1);
  let peak = 0;

  for (let index = 0; index < samples; index += 1) {
    const t0 = index * step;
    const t1 = Math.min(duration, t0 + step);
    if (t1 <= t0) continue;
    const p0 = sampleAt(t0);
    const p1 = sampleAt(t1);
    const distance = Math.hypot(p1[0] - p0[0], p1[1] - p0[1], p1[2] - p0[2]);
    peak = Math.max(peak, distance / (t1 - t0));
  }

  return peak;
}
