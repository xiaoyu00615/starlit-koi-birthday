import { describe, expect, it } from 'vitest';

import { CAMERA_TUNING } from '../../src/engine/camera/CameraConfig';
import { arrivalPoseAt, endLookAtFor } from '../../src/engine/camera/CameraLegTrace';
import {
  DEMAND_CONVERGENCE,
  DEMAND_MAX_SAMPLES,
  DEMAND_START_SAMPLES,
} from '../../src/engine/camera/CameraMotionDemand';
import {
  durationCeiling,
  planLegMotion,
  turnSeconds,
  type MotionFeasibility,
  type MotionPlan,
} from '../../src/engine/camera/CameraMotionPlan';
import { lookRotation } from '../../src/engine/math/vector';
import { OrbitSampler } from '../../src/engine/orbit/OrbitSampler';
import { buildLegs, plan } from './red-harness';

/**
 * 运动规划账本（CAMERA-03-C / C01 · C02，R1-02 起改为审**唯一权威**规划器）。
 *
 * ## 为什么这个套件在 R1 里被重写
 *
 * C 阶段这里审的是 `CameraMotionPlanner.planMotion`——那是**第二套**口径：
 * 需求峰值用 32 点最陡区间外推（`steepest × 步数`），速度预算用它反推全局速度。
 * R1-01 已证明那不是任何连续区间的上界，R1-02 要求「规划器是唯一权威入口」。
 * 于是 `CameraMotionPlanner` 被删除，生产与量测统一走 `planLegMotion`：
 * 这里的每一句断言现在都直接落在**生产真正执行的那份计划**上。
 *
 * ## 三条防「看起来对」的判据（换成 R1 口径后更强）
 *
 * 1. 需求是**积分**且随采样加密收敛（不是固定点数的一句话）；
 * 2. 速度预算是**逐点**的（每个区间各自取更紧的那条限额，不是全局峰值除弧长）；
 * 3. 可行性五类限制分别入账，`VERIFIED_FEASIBLE` 只可能来自 `confirmMotionPlan`
 *    ——规划器自己最多报 `ESTIMATED`。
 */

const target = plan();
const sampler = new OrbitSampler(target, CAMERA_TUNING);
const legs = buildLegs(target);

type Entry = { spec: (typeof legs)[number]; plan: MotionPlan };

/** 与 `CameraMotion.travelOrbit` 同一套终点推导（量测不得另拼一份）。 */
function planOf(spec: (typeof legs)[number]): MotionPlan {
  const leg = spec.leg;
  const start = arrivalPoseAt(target, leg.fromId, CAMERA_TUNING);
  if (!start) throw new Error(`${spec.id} 缺少出发停靠位`);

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

  return planLegMotion({
    sampler,
    leg,
    tuning: CAMERA_TUNING,
    startQuaternion: start.quaternion,
    endQuaternion: lookRotation(finalPosition, direction),
    endPosition: finalPosition,
    endTravelDirection: arrival ? arrival.travelDirection : direction,
    endForward: direction,
    endLookAt,
  });
}

const entries: Entry[] = legs.map((spec) => ({ spec, plan: planOf(spec) }));

describe('C01 需求积分（R1-01 的可信量测）', () => {
  it('积分随自适应加密收敛，未收敛必须如实标记', () => {
    const rows: Array<{ id: string; samples: number; converged: boolean; change: number }> = [];
    for (const { spec, plan: motionPlan } of entries) {
      const { demand } = motionPlan;
      expect(demand.samples, `${spec.id} samples`).toBeGreaterThanOrEqual(DEMAND_START_SAMPLES);
      expect(demand.samples, `${spec.id} samples`).toBeLessThanOrEqual(DEMAND_MAX_SAMPLES);
      // 收敛与「已加到上限」必须被如实区分：不许把没收敛说成收敛。
      if (demand.converged) {
        expect(demand.maxRelativeChange, `${spec.id} change`).toBeLessThanOrEqual(DEMAND_CONVERGENCE);
      } else {
        expect(demand.samples, `${spec.id} 未收敛却没到上限`).toBe(DEMAND_MAX_SAMPLES);
        expect(motionPlan.feasibility).toBe('UNRESOLVED_NUMERICS');
      }
      expect(Number.isFinite(demand.peakDirectionPerCamera)).toBe(true);
      expect(demand.peakDirectionPerCamera).toBeGreaterThanOrEqual(0);
      // 两种口径都必须有值、都必须有限。
      //
      // 这里**不判** `requiredSeconds >= requiredSecondsDirection`：方向角是
      // 「只吃方向、不吃滚转」的下界，但四元数不可量的区间会被排除出积分
      // （计入 `invalidIntervals`），于是四元数口径**反而可能更小**
      // （实测 L23 0.743 < 0.762）。那是量测的诚实退化，不是「滚转能省时间」。
      expect(Number.isFinite(demand.requiredSeconds)).toBe(true);
      expect(Number.isFinite(demand.requiredSecondsDirection)).toBe(true);
      expect(demand.requiredSeconds).toBeGreaterThan(0);
      if (demand.invalidIntervals > 0) {
        expect(demand.complete, `${spec.id} 有退化区间却报 complete`).toBe(false);
      }
      rows.push({
        id: spec.id,
        samples: demand.samples,
        converged: demand.converged,
        change: demand.maxRelativeChange,
      });
    }
    console.log(`[M01C3]${JSON.stringify({ kind: 'demand-convergence', rows })}`);
  }, 900_000);

  it('镜头路径长度与轨道弧长同量级（内侧伴轨偏移可以略短，不得差出一个量级）', () => {
    // 为什么不是「≥ 弧长」：镜头骑在轨道**外侧偏移**上，弯道内侧的偏移路径
    // 比轨道本身短（实测 L19 = 0.905 × 弧长、L21 = 1.826 × 弧长）。
    // 断言只能卡「同量级」，把方向说死会得到一个假的物理前提。
    const ratios: Array<{ id: string; ratio: number }> = [];
    for (const { spec, plan: motionPlan } of entries) {
      const ratio = motionPlan.demand.cameraLength / motionPlan.demand.railLength;
      expect(ratio, `${spec.id} cameraLength 过短`).toBeGreaterThan(0.85);
      expect(ratio, `${spec.id} cameraLength 过长`).toBeLessThan(3);
      ratios.push({ id: spec.id, ratio: Number(ratio.toFixed(4)) });
    }
    console.log(`[M01C3]${JSON.stringify({ kind: 'camera-length-ratio', ratios })}`);
  }, 900_000);
});

describe('C02 速度预算必须是空间逐点的', () => {
  it('积分时长 ≥ 「整段按 V_max 走」的下界', () => {
    for (const { spec, plan: motionPlan } of entries) {
      const { demand } = motionPlan;
      const floor = demand.cameraLength / demand.vMax;
      expect(demand.requiredSeconds, `${spec.id} ${spec.pair}`).toBeGreaterThanOrEqual(
        floor * 0.95,
      );
    }
  }, 900_000);

  it('逐点积分 < 用峰值需求当唯一速度（否则就是把全局峰值当成逐点约束）', () => {
    let checked = 0;
    for (const { spec, plan: motionPlan } of entries) {
      const { demand } = motionPlan;
      const peak = demand.peakQuaternionPerCamera;
      if (!(peak > 0.3)) continue;
      checked += 1;
      // 「整段都按峰值需求限速」= 每一处都当作最弯的地方。
      const globalPeakBudget = (demand.cameraLength * peak) / demand.maxTurnRate;
      expect(
        demand.requiredSeconds,
        `${spec.id} ${spec.pair}：逐点 ${demand.requiredSeconds.toFixed(2)} s 对 全局峰值口径 ${globalPeakBudget.toFixed(2)} s`,
      ).toBeLessThan(globalPeakBudget * 0.6);
    }
    expect(checked).toBeGreaterThan(10);
  }, 900_000);

  it('V_max 越大，需求时长不增（单调性）', () => {
    for (const entry of entries.slice(0, 8)) {
      const { spec, plan: motionPlan } = entry;
      const base = {
        sampler,
        leg: spec.leg,
        tuning: CAMERA_TUNING,
        startQuaternion: motionPlan.start.quaternion,
        endQuaternion: motionPlan.end.quaternion,
        endPosition: motionPlan.end.position,
        endTravelDirection: motionPlan.end.travelDirection,
        endForward: motionPlan.end.lookAt.clone().sub(motionPlan.end.position).normalize(),
        endLookAt: motionPlan.end.lookAt,
      };
      const fastPlan = planLegMotion({ ...base, vMax: 80 });
      const slowPlan = planLegMotion({ ...base, vMax: 20 });
      expect(fastPlan.demand.requiredSeconds, `${spec.id} vMax 单调`).toBeLessThanOrEqual(
        slowPlan.demand.requiredSeconds + 1e-6,
      );
    }
  }, 900_000);
});

describe('C02 可行性裁决', () => {
  const VALID: readonly MotionFeasibility[] = [
    'ESTIMATED',
    'VERIFIED_FEASIBLE',
    'INFEASIBLE',
    'UNRESOLVED_NUMERICS',
  ];

  it('42 条航段都给出明确结论，且五类限制分别入账', () => {
    for (const { spec, plan: motionPlan } of entries) {
      expect(VALID, `${spec.id} 可行性结论缺失`).toContain(motionPlan.feasibility);
      const kinds = motionPlan.constraints.map((item) => item.kind).sort();
      expect(kinds, `${spec.id} 五类限制必须分别判定`).toEqual([
        'ABSOLUTE_SPEED_CAP',
        'ANGULAR_RATE_CAP',
        'ARRIVAL_CONSTRAINT',
        'DURATION_CAP',
        'POINTWISE_RELATIVE_CAP',
      ]);
      // 没有 confirm 就报 VERIFIED_FEASIBLE 是禁止的（R1-02）。
      expect(motionPlan.feasibility, `${spec.id} 未验证却报已验证`).not.toBe('VERIFIED_FEASIBLE');
    }
  });

  it('被天花板截断的航段必须给出非「可行」结论，且计划时长不越过天花板', () => {
    const capped = entries.filter((entry) => entry.plan.duration.capped);
    expect(capped.length).toBeGreaterThan(10);
    for (const { spec, plan: motionPlan } of capped) {
      // 截断 + 需求积分不可量（L23 有退化区间）时，两条诚实结论都合法；
      // 非法的是「截断了还报 ESTIMATED」。
      expect(['INFEASIBLE', 'UNRESOLVED_NUMERICS'], `${spec.id} 截断却报可行`).toContain(
        motionPlan.feasibility,
      );
      expect(motionPlan.duration.planned, `${spec.id} planned > ceiling`).toBeLessThanOrEqual(
        motionPlan.duration.ceiling + 1e-9,
      );
      expect(motionPlan.duration.required, `${spec.id} 截断却没有缺口`).toBeGreaterThan(
        motionPlan.duration.ceiling + 1e-6,
      );
      expect(motionPlan.duration.limiting, `${spec.id} 限制来源`).toBe('duration-ceiling');
    }
  });

  it('报 ESTIMATED 的航段必须真的装得下（五类限制全部满足）', () => {
    const estimated = entries.filter((entry) => entry.plan.feasibility === 'ESTIMATED');
    expect(estimated.length).toBeGreaterThan(0);
    for (const { spec, plan: motionPlan } of estimated) {
      expect(motionPlan.duration.capped, `${spec.id} 未截断`).toBe(false);
      for (const item of motionPlan.constraints) {
        expect(item.satisfied, `${spec.id} ${item.kind} ${item.worst} > ${item.limit}`).toBe(true);
      }
    }
  });

  it('同一份入参反复规划逐位相同（纯函数，含时间映射）', () => {
    const spec = legs[3]!;
    const entry = entries[3]!;
    const args = {
      sampler,
      leg: spec.leg,
      tuning: CAMERA_TUNING,
      startQuaternion: entry.plan.start.quaternion,
      endQuaternion: entry.plan.end.quaternion,
      endPosition: entry.plan.end.position,
      endTravelDirection: entry.plan.end.travelDirection,
      endForward: entry.plan.end.lookAt.clone().sub(entry.plan.end.position).normalize(),
      endLookAt: entry.plan.end.lookAt,
    };
    const a = planLegMotion(args);
    const b = planLegMotion(args);
    for (let index = 0; index <= 16; index += 1) {
      expect(a.mapping.progressAt(index / 16)).toBe(b.mapping.progressAt(index / 16));
    }
    expect(a.identity.fingerprint).toBe(b.identity.fingerprint);
    expect(a.duration.planned).toBe(b.duration.planned);
    expect(a.windows).toEqual(b.windows);
    expect(a.constraints.map((item) => [item.kind, item.worst])).toEqual(
      b.constraints.map((item) => [item.kind, item.worst]),
    );
  });
});

describe('C06 策略身份与默认值', () => {
  it('规划器默认给生产基线 V2（不得自动升到候选 V4）', () => {
    expect(entries[0]!.plan.strategy).toBe('V2');
  });

  it('五类策略都能真的规划出来（身份唯一性由 `camera-c-r1-strategies` 负责）', () => {
    const spec = legs[0]!;
    const entry = entries[0]!;
    const planned: string[] = [];
    for (const strategy of ['V0', 'V1', 'V2', 'V3', 'V4'] as const) {
      const motionPlan = planLegMotion({
        sampler,
        leg: spec.leg,
        tuning: CAMERA_TUNING,
        startQuaternion: entry.plan.start.quaternion,
        endQuaternion: entry.plan.end.quaternion,
        endPosition: entry.plan.end.position,
        endTravelDirection: entry.plan.end.travelDirection,
        endForward: entry.plan.end.lookAt.clone().sub(entry.plan.end.position).normalize(),
        endLookAt: entry.plan.end.lookAt,
        strategy,
      });
      expect(motionPlan.strategy).toBe(strategy);
      // 五条都必须是**可执行**的计划：有映射、有时长、有五类限制。
      expect(motionPlan.mapping.kind).toMatch(/^(legacy-ease|table)$/u);
      expect(motionPlan.duration.planned).toBeGreaterThan(0);
      expect(motionPlan.constraints.length).toBe(5);
      planned.push(strategy);
    }
    expect(planned).toEqual(['V0', 'V1', 'V2', 'V3', 'V4']);
  });

  it('天花板与 180° 转身预算仍是产品常量（未被 R1 悄悄放宽）', () => {
    // base 4 s：2.5×4 = 10 > 8 ⇒ 必须恰好停在 8。
    expect(durationCeiling(4)).toBe(8);
    // base 2 s：2.5×2 = 5 < 8 ⇒ 按比例。
    expect(durationCeiling(2)).toBe(5);
    expect(turnSeconds(Math.PI, CAMERA_TUNING.orientation.maxTurnRate)).toBeCloseTo(
      (Math.PI / CAMERA_TUNING.orientation.maxTurnRate) * 1.5 * 1.15,
      9,
    );
  });
});
