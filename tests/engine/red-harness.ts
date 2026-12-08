import type { Vector3 } from 'three';

import { CAMERA_TUNING } from '../../src/engine/camera/CameraConfig';
import { OrbitSampler } from '../../src/engine/orbit/OrbitSampler';
import { traceLeg, type LegTrace, type LegTraceOptions } from '../../src/engine/camera/CameraLegTrace';
import { createOrbitLeg, createOrbitPlan, type OrbitLeg, type OrbitPlan } from '../../src/engine/orbit/OrbitPlan';

/**
 * RED 阶段的**共用量测夹具**（不是测试文件本身：文件名不含 `.test`，vitest 不会单独收集它）。
 *
 * 它只做三件事，全部与产品同源：
 * 1. 用产品自己的 `createOrbitPlan` 建那条固定种子的路线；
 * 2. 用产品自己的 `createOrbitLeg` 枚举 **42 条有向航段**（7 个节点两两成对）；
 * 3. 用产品自己的 `traceLeg` 跑一遍，把每一帧的位姿、角度、速度原样交出去。
 *
 * 这里**不做判定**：阈值与判据留给各测试文件，免得「夹具顺手把结论也定了」。
 */

/** 固定种子 20260421 下的访问顺序（与 `journey.spec.ts` / `CameraRouteAcceptance` 同源）。 */
export const ROUTE = [
  ['departure', [0, 0, 0]],
  ['encounter', [7.6, 2.2, -11.5]],
  ['eternity', [0.4, -1.4, -63]],
  ['wish', [6.6, 4.1, -52]],
  ['fortune', [-6.4, 3.4, -21.5]],
  ['courage', [4.6, -2.7, -31.5]],
  ['guardian', [-8.8, 1.1, -41.5]],
] as const satisfies ReadonlyArray<readonly [string, readonly [number, number, number]]>;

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

let cachedPlan: OrbitPlan | null = null;

/** 建计划（缓存：42 条航段共用同一条轨道，重复建只是浪费时间）。 */
export function plan(): OrbitPlan {
  if (!cachedPlan) {
    cachedPlan = createOrbitPlan(
      ROUTE.map(([id, position]) => ({ id, position: position as unknown as [number, number, number] })),
      CAMERA_TUNING,
    );
  }
  return cachedPlan;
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
 * 见报告 §5.2 的对账表。
 */
export function buildLegs(): LegSpec[] {
  const built: LegSpec[] = [];
  const p = plan();
  let index = 0;

  for (const from of NODE_IDS) {
    for (const to of NODE_IDS) {
      if (from === to) continue;
      const leg = createOrbitLeg(p, from, to, CAMERA_TUNING);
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
export function stancePosition(nodeId: string): Vector3 {
  return plan().stances.get(nodeId)!.position.clone();
}

/** 某条有向航段的抵达位（终点）：判据 #2 的对照值。 */
export function arrivalPosition(leg: OrbitLeg): Vector3 {
  const sampler = new OrbitSampler(plan(), CAMERA_TUNING);
  const frame = sampler.arrivalFrame(leg);
  return frame ? frame.position.clone() : sampler.sample(leg, 1).position.clone();
}

/** 跑一条航段。`geometryPoints` 默认压到 2：只有 #10 需要几何，其余只吃时间序列。 */
export function runLeg(leg: OrbitLeg, options: LegTraceOptions = {}): LegTrace {
  return traceLeg(plan(), leg, { fps: 60, geometryPoints: 2, ...options });
}

/** 几何采样（判据 #10 与 #6 的物理宽度要用）。 */
export function sampler(): OrbitSampler {
  return new OrbitSampler(plan(), CAMERA_TUNING);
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
