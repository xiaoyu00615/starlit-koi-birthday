import { describe, expect, it } from 'vitest';

import { CAMERA_TUNING } from '../../src/engine/camera/CameraConfig';
import {
  confirmMotionPlan,
  failedConstraints,
  planLegMotion,
  type MotionPlan,
} from '../../src/engine/camera/CameraMotionPlan';
import { OrbitSampler } from '../../src/engine/orbit/OrbitSampler';
import type { OrbitLeg } from '../../src/engine/orbit/OrbitPlan';
import { buildLegs, plan, runLeg } from './red-harness';

/**
 * R1-03：**参数化实验**——速度预算 × 时长预算（M01-CAMERA-03-C-R1）。
 *
 * ## 它测什么
 *
 * 速度预算 `vMax ∈ {40, 50, 60, 80} u/s` × 时长预算 `base ∈ {6, 8, 10, 12} s`
 * 共 16 个组合，在 **42 条有向航段**上各规划一次，并用 `confirmMotionPlan`
 * **独立复核**（不是拿规划自报的数字）。逐格输出：
 *
 * - `feasibility` 四档计数；
 * - 失败约束的**种类与条数**（五类分别判，不用单一全局峰值一票否决）；
 * - 速度峰 / 角速度峰 / 时长区间 / 被 `DURATION_CAP` 压住的条数。
 *
 * ## 它不改什么
 *
 * **不冻结产品配置**：正式默认仍是 `base = leg.duration`（几何基线时长）、
 * `vMax = 40`（`POLICY_PENDING`，**未获授权**）。10 s / 12 s 只是**实验区间**，
 * 不写成正式上限，也不用来宣称「调大就好了」——那需要授权。
 *
 * ## 为什么用 V4
 *
 * V3/V4 的时长来自需求积分（R1-01/R1-02 的可信量测）；V0–V2 的时长来自历史
 * 转身预算（`steepest × 步数` 外推），后者在 `ceiling: 'extended'` 下会直接
 * 饱和到 40 s（实测 10 条腿全部撞 40 s），不适合当参数扫描的载体。V4 是唯一
 * 同时消费几何、时间与完整四元数朝向的策略。
 */

const legs = buildLegs();
const basePlan = plan();
const V_MAXES = [40, 50, 60, 80];
const BASES = [6, 8, 10, 12];

/** 每条腿的**真实起手 / 抵达位姿**：由 `runLeg` 解析一次，全实验复用。 */
const poses = new Map<string, MotionPlan>();
for (const spec of legs) {
  poses.set(spec.id, runLeg(spec.leg).plan!);
}

function planWith(leg: OrbitLeg, id: string, vMax: number, baseDuration: number | undefined): MotionPlan {
  const pose = poses.get(id)!;
  return planLegMotion({
    sampler: new OrbitSampler(basePlan, CAMERA_TUNING),
    leg,
    tuning: CAMERA_TUNING,
    startQuaternion: pose.start.quaternion.clone(),
    endQuaternion: pose.end.quaternion.clone(),
    endPosition: pose.end.position.clone(),
    endTravelDirection: pose.end.travelDirection.clone(),
    endForward: pose.end.travelDirection.clone(),
    endLookAt: pose.end.lookAt.clone(),
    deviation: null,
    strategy: 'V4',
    vMax,
    experiment: baseDuration === undefined ? undefined : { baseDuration },
  });
}

describe('R1-03 速度预算 × 时长预算参数矩阵', () => {
  it('16 个组合 × 42 条航段：可行性、失败约束、峰值、时长', () => {
    const cells: Array<Record<string, unknown>> = [];

    for (const vMax of V_MAXES) {
      for (const base of BASES) {
        const sampler = new OrbitSampler(basePlan, CAMERA_TUNING);
        const counts = { VERIFIED_FEASIBLE: 0, INFEASIBLE: 0, UNRESOLVED_NUMERICS: 0, ESTIMATED: 0 };
        let capped = 0;
        const conflicts: Record<string, number> = {};
        const peakSpeeds: number[] = [];
        const peakRates: number[] = [];
        const durations: number[] = [];

        for (const spec of legs) {
          const built = planWith(spec.leg, spec.id, vMax, base);
          const confirmed = confirmMotionPlan(built, {
            sampler,
            tuning: CAMERA_TUNING,
            deviation: null,
          });
          counts[confirmed.feasibility] += 1;
          if (built.duration.capped) capped += 1;
          for (const kind of failedConstraints(confirmed.constraints)) {
            conflicts[kind] = (conflicts[kind] ?? 0) + 1;
          }
          peakSpeeds.push(confirmed.peakSpeed);
          peakRates.push((confirmed.peakAngularRate * 180) / Math.PI);
          durations.push(built.duration.planned);
        }

        cells.push({
          vMax,
          base,
          ...counts,
          capped,
          conflicts,
          peakSpeedMax: Number(Math.max(...peakSpeeds).toFixed(3)),
          peakRateMaxDeg: Number(Math.max(...peakRates).toFixed(2)),
          durationMin: Number(Math.min(...durations).toFixed(3)),
          durationMax: Number(Math.max(...durations).toFixed(3)),
        });
      }
    }

    console.log('[R103]' + JSON.stringify({ legs: legs.length, cells }));
    expect(cells.length).toBe(V_MAXES.length * BASES.length);
    expect(cells.every((cell) => typeof cell.VERIFIED_FEASIBLE === 'number')).toBe(true);
  }, 900_000);

  it('默认参数没有被这次实验改动（`base = 几何基线`、`vMax = 40`）', () => {
    const rows: Array<Record<string, number | string>> = [];
    for (const spec of legs.slice(0, 6)) {
      const built = planWith(spec.leg, spec.id, 40, undefined);
      rows.push({
        id: spec.id,
        legDuration: Number(spec.leg.duration.toFixed(4)),
        planBase: Number(built.duration.base.toFixed(4)),
        vMax: built.speed.vMax,
      });
      // `base` 必须等于航段自己的几何基线时长：实验不许把它写死成 8 / 10。
      expect(built.duration.base).toBeCloseTo(spec.leg.duration, 9);
      expect(built.speed.vMax).toBe(40);
    }
    console.log('[R103-DEFAULTS]' + JSON.stringify(rows));
  }, 300_000);
});
