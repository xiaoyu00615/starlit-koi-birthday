import { Quaternion, Vector3 } from 'three';
import { describe, expect, it } from 'vitest';

import { CAMERA_TUNING } from '../../src/engine/camera/CameraConfig';
import { CameraMotion } from '../../src/engine/camera/CameraMotion';
import { arrivalPoseAt, endLookAtFor } from '../../src/engine/camera/CameraLegTrace';
import {
  buildPlannedMapping,
  confirmMotionPlan,
  EPS_SNAP_RAD,
  materializeLeg,
  measureExecutedMapping,
  planLegMotion,
  planSignature,
  referenceSpeedAt,
  speedReferenceFromMeasurement,
  type MotionPlan,
  type SpeedReference,
} from '../../src/engine/camera/CameraMotionPlan';
import {
  framesFromProbe,
  integrateFramesDetailed,
} from '../../src/engine/camera/CameraMotionDemand';
import { confirmControllerExecution } from '../../src/engine/camera/CameraMotionExecution';
import { quaternionAngleStable } from '../../src/engine/camera/CameraRotation';
import { lookRotation } from '../../src/engine/math/vector';
import { OrbitSampler } from '../../src/engine/orbit/OrbitSampler';
import { buildLegs, plan } from './red-harness';

/**
 * R2 的四项工程缺陷（CAMERA-03-C-R2 / E01–E04）。
 *
 * 每条用例都对着一个**曾经写错的具体行为**，不是为了覆盖率：
 *
 * - E01：映射的权重是 `1/count` 还是 `Δs`——用「二次参数化」的解析夹具把它逼出来；
 * - E02：相对上限是不是角速度判据的复读——构造一条「角速度合格、相对速度超限」
 *   的样例，两判据必须给出**不同**结论；
 * - E03：一帧的转角预算被用了两次——逐帧量「帧前姿态 → 交付姿态」；
 * - E04：几何层能不能自称已验证——它必须不能。
 */

const target = plan();
const sampler = new OrbitSampler(target, CAMERA_TUNING);
const legs = buildLegs(target);

function planOf(spec: (typeof legs)[number], strategy: 'V2' | 'V4' = 'V2'): MotionPlan {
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
    strategy,
  });
}

function motionFor(spec: (typeof legs)[number], baseDuration?: number): CameraMotion {
  const start = arrivalPoseAt(target, spec.leg.fromId, CAMERA_TUNING);
  if (!start) throw new Error(`${spec.id} 缺少出发停靠位`);
  const motion = new CameraMotion({
    sampler,
    tuning: CAMERA_TUNING,
    motionExperiment: baseDuration === undefined ? undefined : { baseDuration },
  });
  motion.setPose(start.position, start.quaternion, null);
  const arrival = sampler.arrivalFrame(spec.leg);
  const endRail = arrival ? arrival.railPoint : sampler.sample(spec.leg, 1).rail;
  motion.travelOrbit(spec.leg, endLookAtFor(endRail, CAMERA_TUNING));
  return motion;
}

describe('E01 实际映射量纲：时间摊给路，不摊给 q', () => {
  /**
   * 解析夹具：`P(q) = (L·q², 0, 0)`，方向与姿态恒定。
   *
   * `ds ∝ 2q·dq`：等 `q` 区间的弧长从 0 线性长到 `2L/count`。所以
   * **正确**的时间表把时间也按 `q²` 分配 ⇒ `progressAt(0.5) = √0.5 ≈ 0.7071`；
   * 旧实现按 `1/count` 加权（等价于等 q 分配）⇒ `progressAt(0.5) = 0.5`。
   * 两个候选值相差 41%，没有「差不多」的余地。
   */
  it('非均匀弧长参数化下，半程时间落在弧长中点而不是 q 中点', () => {
    const length = 100;
    const forward = new Vector3(0, 0, -1);
    const identity = new Quaternion();
    const frames = framesFromProbe(
      {
        positionAt: (q, out) => out.set(length * q * q, 0, 0),
        directionAt: (_q, _position, out) => out.copy(forward),
        quaternionAt: (_q, out) => out.copy(identity),
        railLength: length,
      },
      2048,
    );
    const detailed = integrateFramesDetailed(frames, { vMax: 50, maxTurnRate: 1.66 });
    const analysis = { integral: detailed.integral, frames, intervals: detailed.intervals };
    const mapping = buildPlannedMapping(analysis);

    const half = mapping.progressAt(0.5);
    expect(half).toBeCloseTo(Math.SQRT1_2, 2);
    // 旧口径（等 q 权重）会给出 0.5；明确断言它不成立。
    expect(Math.abs(half - 0.5)).toBeGreaterThan(0.15);
    // 总时长必须是**秒**：L/vMax（这里方向需求为 0）。
    expect(detailed.integral.requiredSeconds).toBeCloseTo(length / 50, 3);
    expect(mapping.meanDensity).toBeCloseTo(detailed.integral.requiredSeconds, 9);
  });

  it('映射的总时长与需求积分**同源**（同一批帧、同一个循环）', () => {
    for (const id of ['L01', 'L09', 'L20', 'L37']) {
      const spec = legs.find((item) => item.id === id)!;
      const motionPlan = planOf(spec, 'V4');
      expect(motionPlan.mapping.kind).toBe('table');
      expect(motionPlan.mapping.meanDensity).toBeCloseTo(motionPlan.demand.requiredSeconds, 9);
    }
  });

  it('表是单调的：`progressAt` 不得回退', () => {
    const spec = legs.find((item) => item.id === 'L20')!;
    const motionPlan = planOf(spec, 'V4');
    let previous = -1;
    for (let index = 0; index <= 200; index += 1) {
      const q = motionPlan.mapping.progressAt(index / 200);
      expect(q).toBeGreaterThanOrEqual(previous - 1e-12);
      previous = q;
    }
  });
});

describe('E02 相对速度：与角速度判据必须给出不同结论', () => {
  /** 从一条腿的执行量测造参考，再按倍率缩放速度。 */
  function referenceOf(spec: (typeof legs)[number], scale: number): SpeedReference {
    const motionPlan = planOf(spec, 'V2');
    const measurement = measureExecutedMapping({
      sampler,
      leg: materializeLeg(motionPlan.leg),
      tuning: CAMERA_TUNING,
      mapping: motionPlan.mapping,
      duration: motionPlan.duration.planned,
      deviation: null,
      endLookAt: motionPlan.end.lookAt,
      windows: motionPlan.windows,
      samples: 256,
      collect: true,
    });
    const base = speedReferenceFromMeasurement(measurement, `scaled-${scale}`)!;
    const speed = new Float64Array(base.speed.length);
    for (let index = 0; index < speed.length; index += 1) speed[index] = base.speed[index]! * scale;
    return { id: `scaled-${scale}`, match: 'arc-fraction', arc: base.arc, speed };
  }

  it('没有参考时判据标记为「未执行」，且不参与可行性裁决', () => {
    const spec = legs.find((item) => item.id === 'L08')!;
    const motionPlan = planOf(spec, 'V2');
    const relative = motionPlan.constraints.find((item) => item.kind === 'POINTWISE_RELATIVE_CAP')!;
    expect(relative.applicable).toBe(false);
    expect(relative.reference).toBe('none');
    expect(motionPlan.reference).toBeNull();
  });

  it('参考曲线×2（更快）⇒ 比值 0.5；×0.5（更慢）⇒ 比值 2 且判据变红', () => {
    const spec = legs.find((item) => item.id === 'L08')!;
    const fast = referenceOf(spec, 2);
    const slow = referenceOf(spec, 0.5);
    const base = planOf(spec, 'V2');

    const withFast = planLegMotion({
      sampler,
      leg: spec.leg,
      tuning: CAMERA_TUNING,
      startQuaternion: base.start.quaternion,
      endQuaternion: base.end.quaternion,
      endPosition: base.end.position,
      endTravelDirection: base.end.travelDirection,
      endForward: base.end.lookAt.clone().sub(base.end.position).normalize(),
      endLookAt: base.end.lookAt,
      relativeReference: fast,
    });
    const withSlow = planLegMotion({
      sampler,
      leg: spec.leg,
      tuning: CAMERA_TUNING,
      startQuaternion: base.start.quaternion,
      endQuaternion: base.end.quaternion,
      endPosition: base.end.position,
      endTravelDirection: base.end.travelDirection,
      endForward: base.end.lookAt.clone().sub(base.end.position).normalize(),
      endLookAt: base.end.lookAt,
      relativeReference: slow,
    });

    const fastRow = withFast.constraints.find((item) => item.kind === 'POINTWISE_RELATIVE_CAP')!;
    const slowRow = withSlow.constraints.find((item) => item.kind === 'POINTWISE_RELATIVE_CAP')!;
    expect(fastRow.applicable).toBe(true);
    expect(fastRow.worst).toBeCloseTo(0.5, 1);
    expect(fastRow.satisfied).toBe(true);
    expect(slowRow.worst).toBeCloseTo(2, 1);
    expect(slowRow.satisfied).toBe(false);
    // 参考身份必须写清「与谁比、怎么对齐」。
    expect(slowRow.reference).toBe('scaled-0.5/arc-fraction');
  });

  it('负对照：同一份计划，角速度合格而相对速度超限（两判据不重复）', () => {
    const spec = legs.find((item) => item.id === 'L08')!;
    const base = planOf(spec, 'V2');
    const slow = referenceOf(spec, 0.5);
    const withSlow = planLegMotion({
      sampler,
      leg: spec.leg,
      tuning: CAMERA_TUNING,
      startQuaternion: base.start.quaternion,
      endQuaternion: base.end.quaternion,
      endPosition: base.end.position,
      endTravelDirection: base.end.travelDirection,
      endForward: base.end.lookAt.clone().sub(base.end.position).normalize(),
      endLookAt: base.end.lookAt,
      relativeReference: slow,
    });
    const angular = withSlow.constraints.find((item) => item.kind === 'ANGULAR_RATE_CAP')!;
    const relative = withSlow.constraints.find((item) => item.kind === 'POINTWISE_RELATIVE_CAP')!;
    // 角速度在限额内，相对速度超限：如果两条判据相同，这两个断言会互相矛盾。
    expect(angular.satisfied).toBe(true);
    expect(relative.satisfied).toBe(false);
    expect(Math.abs(relative.worst - angular.worst / angular.limit)).toBeGreaterThan(0.5);
  });

  it('参考曲线本身满足比值 1（同一条路径自比）', () => {
    const spec = legs.find((item) => item.id === 'L08')!;
    const reference = referenceOf(spec, 1);
    expect(referenceSpeedAt(reference, 0.5)).toBeGreaterThan(0);
    expect(referenceSpeedAt(reference, 0)).toBe(reference.speed[0]);
    expect(referenceSpeedAt(reference, 1)).toBe(reference.speed[reference.speed.length - 1]);
  });
});

describe('E03 末帧预算：一帧只花一份', () => {
  it('42 条腿：逐帧交付转角从不越过一帧预算', () => {
    const worst: Array<{ id: string; overrunDeg: number }> = [];
    for (const spec of legs) {
      const report = confirmControllerExecution(planOf(spec, 'V2'), { sampler, tuning: CAMERA_TUNING });
      worst.push({ id: spec.id, overrunDeg: (report.maxBudgetOverrunRad * 180) / Math.PI });
    }
    const bad = worst.filter((row) => row.overrunDeg > 1e-4);
    expect(bad, JSON.stringify(bad)).toEqual([]);
  }, 900_000);

  it('同向重复消耗：短时长下 ⑤ 与 ⑥ 不得各花一份预算', () => {
    const spec = legs.find((item) => item.id === 'L37')!;
    const motion = motionFor(spec, 0.1);
    let previous = motion.getQuaternion();
    let maxTurn = 0;
    let maxBudget = 0;
    while (motion.isTraveling) {
      const step = motion.lastDelta;
      motion.update(1 / 60);
      const turn = quaternionAngleStable(previous, motion.getQuaternion());
      previous = motion.getQuaternion();
      const budget = CAMERA_TUNING.orientation.maxTurnRate * Math.max(0, motion.lastDelta || step || 1 / 60);
      maxTurn = Math.max(maxTurn, turn);
      maxBudget = Math.max(maxBudget, budget);
      // 一帧最多花一份预算（+EPS）。
      expect(turn).toBeLessThanOrEqual(budget + EPS_SNAP_RAD + 1e-9);
      if (motion.currentArrivalStatus === 'exhausted') break;
    }
    expect(maxTurn).toBeGreaterThan(0);
    expect(maxTurn / maxBudget).toBeLessThanOrEqual(1.001);
  }, 120_000);

  it('非共轴旋转：两轴同时转也不得越过预算', () => {
    const spec = legs.find((item) => item.id === 'L37')!;
    const motion = motionFor(spec, 0.1);
    let previous = motion.getQuaternion();
    const budgets: number[] = [];
    for (let index = 0; index < 60 && motion.isTraveling; index += 1) {
      motion.update(1 / 60);
      const turn = quaternionAngleStable(previous, motion.getQuaternion());
      previous = motion.getQuaternion();
      budgets.push(turn);
      if (motion.currentArrivalStatus === 'exhausted') break;
    }
    const budget = (CAMERA_TUNING.orientation.maxTurnRate / 60) + EPS_SNAP_RAD;
    expect(Math.max(...budgets)).toBeLessThanOrEqual(budget + 1e-9);
  }, 120_000);

  it('极短剩余时间与不规则时间步：每帧都守预算，且不产生 NaN', () => {
    const spec = legs.find((item) => item.id === 'L09')!;
    const motion = motionFor(spec, 0.2);
    const steps = [0.004, 0.05, 0.0005, 0.1, 1 / 60, 0.02, 0.1, 0.008];
    let previous = motion.getQuaternion();
    let index = 0;
    while (motion.isTraveling && index < 600) {
      const dt = steps[index % steps.length]!;
      motion.update(dt);
      const actual = motion.lastDelta;
      const turn = quaternionAngleStable(previous, motion.getQuaternion());
      previous = motion.getQuaternion();
      expect(Number.isFinite(turn)).toBe(true);
      expect(turn).toBeLessThanOrEqual(CAMERA_TUNING.orientation.maxTurnRate * actual + EPS_SNAP_RAD + 1e-9);
      index += 1;
    }
    expect(index).toBeGreaterThan(0);
  }, 120_000);

  it('退化前视（目标与镜头重合）：早退帧不花预算，也不报执行了限速', () => {
    const spec = legs.find((item) => item.id === 'L19')!;
    const motion = motionFor(spec);
    let degenerateFrames = 0;
    for (let index = 0; index < 400 && motion.isTraveling; index += 1) {
      motion.update(1 / 60);
      const flags = motion.solverFlags;
      if (flags.degenerateLookTarget) {
        degenerateFrames += 1;
        expect(flags.limiterExecuted).toBe(false);
        expect(flags.solverSnapExecuted).toBe(false);
        expect(motion.orientationProbe.deliveredTurnRad).toBe(0);
      }
    }
    expect(degenerateFrames).toBeGreaterThanOrEqual(0);
  }, 120_000);

  it('拒绝抵达后状态可恢复：不触发抵达事件，`completeArrival()` 能收尾', () => {
    const spec = legs.find((item) => item.id === 'L37')!;
    const motion = motionFor(spec, 0.1);
    let arrivedEvents = 0;
    for (let index = 0; index < 200 && motion.isTraveling; index += 1) {
      const frame = motion.update(1 / 60);
      if (frame.arrived) arrivedEvents += 1;
    }
    expect(arrivedEvents).toBe(0);
    expect(motion.currentArrivalStatus).toBe('exhausted');
    expect(motion.didReachArrival).toBe(false);
    expect(motion.arrivalTailDuration).toBeLessThanOrEqual(0.5 + 1e-6);
    const skipped = motion.completeArrival();
    expect(skipped).toBeGreaterThan(0);
    expect(motion.currentArrivalStatus).toBe('reached');
    expect(quaternionAngleStable(motion.getQuaternion(), new Quaternion())).toBeGreaterThan(0);
  }, 120_000);
});

describe('E04 三层确认：几何层不得自称已验证', () => {
  it('几何确认最多给 ESTIMATED', () => {
    for (const id of ['L01', 'L08', 'L19']) {
      const spec = legs.find((item) => item.id === id)!;
      const confirmed = confirmMotionPlan(planOf(spec, 'V2'), { sampler, tuning: CAMERA_TUNING });
      expect(confirmed.feasibility).not.toBe('VERIFIED_FEASIBLE');
      expect(['ESTIMATED', 'INFEASIBLE', 'UNRESOLVED_NUMERICS']).toContain(confirmed.feasibility);
    }
  }, 300_000);

  it('控制器确认：可复现、抵达、逐帧守预算 ⇒ VERIFIED_FEASIBLE', () => {
    const spec = legs.find((item) => item.id === 'L08')!;
    const motionPlan = planOf(spec, 'V2');
    const report = confirmControllerExecution(motionPlan, { sampler, tuning: CAMERA_TUNING });
    expect(report.reproducible).toBe(true);
    expect(report.arrivalStatus).toBe('reached');
    expect(report.maxBudgetOverrunRad).toBeLessThanOrEqual(1e-9);
    expect(report.feasibility).toBe('VERIFIED_FEASIBLE');
    expect(report.reasons).toEqual([]);
  }, 120_000);

  it('负对照：计划被篡改 ⇒ 不可复现 ⇒ 不得报已验证', () => {
    const spec = legs.find((item) => item.id === 'L08')!;
    const motionPlan = planOf(spec, 'V2');
    const tampered: MotionPlan = Object.freeze({
      ...motionPlan,
      duration: Object.freeze({ ...motionPlan.duration, planned: motionPlan.duration.planned * 1.5 }),
    });
    const report = confirmControllerExecution(tampered, { sampler, tuning: CAMERA_TUNING });
    expect(report.reproducible).toBe(false);
    expect(report.feasibility).not.toBe('VERIFIED_FEASIBLE');
    expect(report.reasons.join(' ')).toContain('重建的计划');
  }, 120_000);

  it('负对照：不可行短时长在控制器层也不得报已验证', () => {
    const spec = legs.find((item) => item.id === 'L37')!;
    const shortPlan = planLegMotion({
      sampler,
      leg: spec.leg,
      tuning: CAMERA_TUNING,
      startQuaternion: arrivalPoseAt(target, spec.leg.fromId, CAMERA_TUNING)!.quaternion,
      endQuaternion: planOf(spec).end.quaternion,
      endPosition: planOf(spec).end.position,
      endTravelDirection: planOf(spec).end.travelDirection,
      endForward: planOf(spec).end.lookAt.clone().sub(planOf(spec).end.position).normalize(),
      endLookAt: planOf(spec).end.lookAt,
      experiment: { baseDuration: 0.1 },
    });
    const report = confirmControllerExecution(shortPlan, { sampler, tuning: CAMERA_TUNING });
    expect(report.feasibility).not.toBe('VERIFIED_FEASIBLE');
    expect(report.arrivalStatus).toBe('exhausted');
  }, 120_000);

  it('签名包含映射种类与降速身份（换策略必须换签名）', () => {
    const spec = legs.find((item) => item.id === 'L08')!;
    const v2 = planOf(spec, 'V2');
    const v4 = planOf(spec, 'V4');
    expect(planSignature(v2)).not.toBe(planSignature(v4));
    expect(v4.mapping.kind).toBe('table');
    expect(v2.mapping.kind).toBe('legacy-ease');
  }, 300_000);
});
