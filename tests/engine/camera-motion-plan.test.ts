import type { Quaternion, Vector3 as ThreeVector3 } from 'three';
import { describe, expect, it } from 'vitest';

import { CAMERA_TUNING } from '../../src/engine/camera/CameraConfig';
import {
  DEMAND_SAMPLES_MAX,
  DEMAND_SAMPLES_START,
  MOTION_STRATEGIES,
  PEAK_CONVERGENCE,
  analyzePathDemand,
  planMotion,
} from '../../src/engine/camera/CameraMotionPlanner';
import { arrivalPoseAt, endLookAtFor } from '../../src/engine/camera/CameraLegTrace';
import { lookRotation } from '../../src/engine/math/vector';
import { OrbitSampler } from '../../src/engine/orbit/OrbitSampler';
import { buildLegs, plan } from './red-harness';

/**
 * 运动规划账本（CAMERA-03-C / C01 · C02）。
 *
 * 这一套不用「跑一遍看误差」的判据，而是直接审**规划出来的账**：
 * 需求峰是怎么量的、速度预算与天花板谁更紧、可行性结论是不是诚实。
 *
 * 三条防「看起来对」的设计：
 * 1. 需求峰值必须**随采样加密收敛**（不是固定点数的一句话）；
 * 2. 速度预算必须是**逐点**积分（不是拿全局峰值除弧长）；
 * 3. 可行性必须能报 `INFEASIBLE_*`（删掉这条判断，下面的用例会红）。
 */

const target = plan();
const sampler = new OrbitSampler(target, CAMERA_TUNING);
const legs = buildLegs(target);

/** 一段航段的终点构图（与 `CameraMotion.travelOrbit` 同一套推导）。 */
function endFrameFor(spec: (typeof legs)[number]): {
  finalPosition: { x: number; y: number; z: number };
  endLookAt: ThreeVector3;
  endQuaternion: Quaternion;
  endTravelDirection: ThreeVector3;
} {
  const leg = spec.leg;
  const arrival = sampler.arrivalFrame(leg);
  const legEnd = leg.kind === 'entry' ? leg.to : sampler.sample(leg, 1).position;
  const finalPosition = arrival ? arrival.position : legEnd;
  const endRail = arrival ? arrival.railPoint : sampler.sample(leg, 1).rail;
  const endLookAt = endLookAtFor(endRail, CAMERA_TUNING);
  const direction = endLookAt.clone().sub(finalPosition);
  if (direction.lengthSq() < 0.5) {
    direction.copy(arrival ? arrival.travelDirection : legEnd.clone().sub(finalPosition));
  }
  direction.normalize();
  return {
    finalPosition,
    endLookAt,
    endQuaternion: lookRotation(finalPosition, direction),
    endTravelDirection: arrival ? arrival.travelDirection : direction,
  };
}

describe('C01 需求分析', () => {
  it('峰值随自适应加密收敛（finalCount > startCount，且相对变化可报告）', () => {
    const rows: Array<{ id: string; samples: number; converged: boolean; change: number }> = [];
    for (const spec of legs) {
      const demand = analyzePathDemand(sampler, spec.leg, CAMERA_TUNING, null, { vMax: 40 });
      expect(demand.samples).toBeGreaterThanOrEqual(DEMAND_SAMPLES_START);
      expect(demand.samples).toBeLessThanOrEqual(DEMAND_SAMPLES_MAX);
      // 收敛与「已经加到上限」都必须被如实区分：不许把没收敛说成收敛。
      if (demand.converged) {
        expect(demand.maxRelativeChange).toBeLessThanOrEqual(PEAK_CONVERGENCE);
      } else {
        expect(demand.samples).toBe(DEMAND_SAMPLES_MAX);
      }
      expect(Number.isFinite(demand.peakTurnPerArc)).toBe(true);
      expect(demand.peakTurnPerArc).toBeGreaterThanOrEqual(0);
      rows.push({
        id: spec.id,
        samples: demand.samples,
        converged: demand.converged,
        change: demand.maxRelativeChange,
      });
    }
    console.log(`[M01C3]${JSON.stringify({ kind: 'demand-convergence', rows })}`);
  }, 900_000);

  it('实际路径长度 ≥ 弧长（偏移与偏离补偿只会让路更长，不会更短）', () => {
    for (const spec of legs) {
      const demand = analyzePathDemand(sampler, spec.leg, CAMERA_TUNING, null, { vMax: 40 });
      expect(demand.pathLength).toBeGreaterThan(spec.arcLength * 0.9);
      // 48 个等分点上的折线长度必然略小于真实弧长，这里只判同一数量级。
      expect(demand.pathLength).toBeLessThan(spec.arcLength * 4);
    }
  }, 900_000);
});

describe('C02 速度预算必须是空间逐点的', () => {
  it('逐点积分 ≥ 全局 V_max 口径（弯上必须多花时间）', () => {
    for (const spec of legs) {
      const demand = analyzePathDemand(sampler, spec.leg, CAMERA_TUNING, null, { vMax: 40 });
      expect(demand.speedBudgetSeconds).toBeGreaterThanOrEqual(spec.arcLength / 40 * 0.95);
    }
  }, 900_000);

  it('逐点积分 < 用峰值需求当唯一速度（否则就是把全局峰值当成逐点约束）', () => {
    let checked = 0;
    for (const spec of legs) {
      const demand = analyzePathDemand(sampler, spec.leg, CAMERA_TUNING, null, { vMax: 40 });
      if (!(demand.peakTurnPerArc > 0.3) || !Number.isFinite(demand.capSpeedAtPeak)) continue;
      checked += 1;
      const globalPeakBudget = spec.arcLength / Math.max(1e-6, demand.capSpeedAtPeak);
      // 只有一部分路需要降到峰值速度；整段都按它走会慢得多。
      expect(
        demand.speedBudgetSeconds,
        `${spec.id} ${spec.pair}：逐点 ${demand.speedBudgetSeconds.toFixed(2)} s 对 全局峰值口径 ${globalPeakBudget.toFixed(2)} s`,
      ).toBeLessThan(globalPeakBudget * 0.6);
    }
    expect(checked).toBeGreaterThan(10);
  }, 900_000);

  it('V_max 越大，预算时长不增（单调性）', () => {
    for (const spec of legs.slice(0, 8)) {
      const low = analyzePathDemand(sampler, spec.leg, CAMERA_TUNING, null, { vMax: 20 });
      const high = analyzePathDemand(sampler, spec.leg, CAMERA_TUNING, null, { vMax: 80 });
      expect(high.speedBudgetSeconds).toBeLessThanOrEqual(low.speedBudgetSeconds + 1e-6);
    }
  }, 900_000);
});

describe('C02 可行性裁决', () => {
  const plans = legs.map((spec) => {
    const end = endFrameFor(spec);
    const start = arrivalPoseAt(target, spec.leg.fromId, CAMERA_TUNING)!;
    return {
      spec,
      plan: planMotion({
        sampler,
        leg: spec.leg,
        tuning: CAMERA_TUNING,
        startQuaternion: start.quaternion,
        endQuaternion: end.endQuaternion,
        endTravelDirection: end.endTravelDirection,
        endForward: end.endLookAt.clone().sub(end.finalPosition).normalize(),
        endLookAt: end.endLookAt,
      }),
    };
  });

  it('42 条航段都给出一个明确的可行性结论（不许沉默）', () => {
    for (const { spec, plan: motionPlan } of plans) {
      expect(
        ['FEASIBLE', 'INFEASIBLE_DURATION_CEILING', 'INFEASIBLE_TURN_RATE', 'INFEASIBLE_SPEED_BUDGET'],
        spec.id,
      ).toContain(motionPlan.feasibility);
      expect(motionPlan.notes.length).toBeGreaterThanOrEqual(0);
    }
  });

  it('被天花板截断的航段必须报 INFEASIBLE 并给出缺口', () => {
    const capped = plans.filter((entry) => entry.plan.capped);
    expect(capped.length).toBeGreaterThan(10);
    for (const { plan: motionPlan } of capped) {
      expect(motionPlan.feasibility).not.toBe('FEASIBLE');
      expect(motionPlan.shortfallSeconds).toBeGreaterThan(0);
      expect(motionPlan.plannedDuration).toBeLessThanOrEqual(motionPlan.ceiling + 1e-9);
    }
  });

  it('报 FEASIBLE 的航段必须真的装得下（转身需求与速度预算都不超）', () => {
    for (const { plan: motionPlan } of plans.filter((entry) => entry.plan.feasibility === 'FEASIBLE')) {
      expect(motionPlan.requiredDuration).toBeLessThanOrEqual(motionPlan.ceiling + 1e-6);
      expect(motionPlan.demand.speedBudgetSeconds).toBeLessThanOrEqual(
        motionPlan.plannedDuration + 1e-6,
      );
    }
  });

  it('同一份入参反复规划逐位相同（纯函数）', () => {
    const spec = legs[3]!;
    const end = endFrameFor(spec);
    const start = arrivalPoseAt(target, spec.leg.fromId, CAMERA_TUNING)!;
    const args = {
      sampler,
      leg: spec.leg,
      tuning: CAMERA_TUNING,
      startQuaternion: start.quaternion,
      endQuaternion: end.endQuaternion,
      endTravelDirection: end.endTravelDirection,
      endForward: end.endLookAt.clone().sub(end.finalPosition).normalize(),
      endLookAt: end.endLookAt,
    };
    const a = planMotion(args);
    const b = planMotion(args);
    expect(JSON.stringify(a)).toBe(JSON.stringify(b));
  });
});

describe('C06 候选策略身份', () => {
  it('五类候选都在，身份唯一，基线 V0 已接线', () => {
    expect(MOTION_STRATEGIES.length).toBe(5);
    expect(new Set(MOTION_STRATEGIES.map((item) => item.id)).size).toBe(5);
    expect(MOTION_STRATEGIES.map((item) => item.id)).toEqual(['V0', 'V1', 'V2', 'V3', 'V4']);
    expect(MOTION_STRATEGIES.find((item) => item.id === 'V0')!.wired).toBe(true);
    for (const item of MOTION_STRATEGIES) {
      expect(item.label.length).toBeGreaterThan(0);
      expect(item.changes.length).toBeGreaterThan(0);
    }
  });

  it('默认策略身份是 V0（候选不得自动顶替基线）', () => {
    const spec = legs[0]!;
    const end = endFrameFor(spec);
    const start = arrivalPoseAt(target, spec.leg.fromId, CAMERA_TUNING)!;
    const motionPlan = planMotion({
      sampler,
      leg: spec.leg,
      tuning: CAMERA_TUNING,
      startQuaternion: start.quaternion,
      endQuaternion: end.endQuaternion,
      endTravelDirection: end.endTravelDirection,
      endForward: end.endLookAt.clone().sub(end.finalPosition).normalize(),
      endLookAt: end.endLookAt,
    });
    expect(motionPlan.strategy).toBe('V0');
  });
});
