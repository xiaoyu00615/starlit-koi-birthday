import { describe, expect, it } from 'vitest';

import { CAMERA_TUNING } from '../../src/engine/camera/CameraConfig';
import { arrivalPoseAt, endLookAtFor } from '../../src/engine/camera/CameraLegTrace';
import {
  combineFeasibility,
  confirmControllerExecution,
  summarizeConfirmation,
  type ControllerExecutionReport,
} from '../../src/engine/camera/CameraMotionExecution';
import {
  measureExecutedMapping,
  materializeLeg,
  planLegMotion,
  planSignature,
  speedReferenceFromMeasurement,
  type MotionFeasibility,
  type MotionPlan,
  type SpeedReference,
} from '../../src/engine/camera/CameraMotionPlan';
import { createPathCandidate } from '../../src/engine/camera/CameraPathCandidates';
import { CandidatePathSource, candidateLookField } from '../../src/engine/camera/MotionPathSource';
import { lookRotation } from '../../src/engine/math/vector';
import { OrbitSampler } from '../../src/engine/orbit/OrbitSampler';
import { buildLegs, plan } from './red-harness';

/**
 * E04 复审修复（M01-CAMERA-03-C-R2-REVIEW-FIX §2）。
 *
 * 本轮把「错误报绿」的八条缝隙逐一钉死，每条都配一个**能真的变红**的断言：
 *
 * | 要求 | 断言在哪 |
 * | --- | --- |
 * | 实测速度 vs 计划 vMax | 「压到 2 s ⇒ 实测超预算」+「正常段不超」 |
 * | 有参考时复核相对速度 | ×0.5 参考 ⇒ FAIL；×2 参考 ⇒ PASS |
 * | 无参考 ⇒ `NOT_APPLICABLE` | 正常段 `relative.verdict` 与 `reference` |
 * | 几何 `INFEASIBLE` 不被覆盖 | `summarizeConfirmation` 取最坏层 |
 * | `UNRESOLVED_NUMERICS` 保留 | `combineFeasibility` 优先级 |
 * | 关键输出有限性 | 正常段 `nonFinite` 为空 |
 * | 复现失败禁判 `VERIFIED` | 候选计划不给方向场 ⇒ `reproducible=false` ⇒ `INFEASIBLE` |
 * | 浏览器层不升级 | 浏览器 `PASS` 不改变 `overall` |
 */

const target = plan();
const sampler = new OrbitSampler(target, CAMERA_TUNING);
const legs = buildLegs(target);

function findLeg(id: string) {
  const spec = legs.find((item) => item.id === id);
  if (!spec) throw new Error(`缺少航段 ${id}`);
  return spec;
}

function planOfLeg(spec: (typeof legs)[number], experiment?: { baseDuration?: number }): MotionPlan {
  const start = arrivalPoseAt(target, spec.leg.fromId, CAMERA_TUNING);
  if (!start) throw new Error(`${spec.id} 缺少出发停靠位`);
  const arrival = sampler.arrivalFrame(spec.leg);
  const legEnd = spec.leg.kind === 'entry' ? spec.leg.to : sampler.sample(spec.leg, 1).position;
  const finalPosition = arrival ? arrival.position : legEnd;
  const endRail = arrival ? arrival.railPoint : sampler.sample(spec.leg, 1).rail;
  const endLookAt = endLookAtFor(endRail, CAMERA_TUNING);
  const direction = endLookAt.clone().sub(finalPosition);
  if (direction.lengthSq() < 0.5) {
    direction.copy(arrival ? arrival.travelDirection : legEnd.clone().sub(finalPosition));
  }
  direction.normalize();

  return planLegMotion({
    sampler,
    leg: spec.leg,
    tuning: CAMERA_TUNING,
    startQuaternion: start.quaternion,
    endQuaternion: lookRotation(finalPosition, direction),
    endPosition: finalPosition,
    endTravelDirection: arrival ? arrival.travelDirection : direction,
    endForward: direction,
    endLookAt,
    experiment,
  });
}

function referenceOf(spec: (typeof legs)[number], scale: number): SpeedReference {
  const motionPlan = planOfLeg(spec);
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

/** 用给定参考曲线重建同一段计划（只改相对速度判据的参考）。 */
function planWithReference(spec: (typeof legs)[number], reference: SpeedReference): MotionPlan {
  const base = planOfLeg(spec);
  return planLegMotion({
    sampler,
    leg: spec.leg,
    tuning: CAMERA_TUNING,
    startQuaternion: base.start.quaternion,
    endQuaternion: base.end.quaternion,
    endPosition: base.end.position,
    endTravelDirection: base.end.travelDirection,
    endForward: base.end.lookAt.clone().sub(base.end.position).normalize(),
    endLookAt: base.end.lookAt,
    relativeReference: reference,
  });
}

describe('§2-1 实测速度必须与计划 vMax 比（不是只量计划里的数）', () => {
  it('正常航段：实测峰值在 vMax 之内，且报告如实给出比值', () => {
    const spec = findLeg('L08');
    const motionPlan = planOfLeg(spec);
    const report = confirmControllerExecution(motionPlan, { sampler });
    expect(report.reproducible).toBe(true);
    expect(report.maxSpeed).toBeGreaterThan(1);
    expect(report.maxSpeed).toBeLessThanOrEqual(motionPlan.speed.vMax * (1 + 1e-3));
    expect(report.speedOverBudget).toBe(false);
    expect(report.speedRatio).toBeCloseTo(report.maxSpeed / motionPlan.speed.vMax, 9);
  });

  it('负对照：把时长压到 2 s ⇒ 实测速度必然超预算，且被报告标出来', () => {
    const spec = findLeg('L08');
    const base = planOfLeg(spec);
    // base 0.8 s ⇒ 天花板 min(2.0, 8) = 2.0 s；需求的转身/速度账本远大于它。
    const squeezed = planOfLeg(spec, { baseDuration: 0.8 });
    expect(squeezed.duration.planned).toBeLessThan(base.duration.planned);
    const report = confirmControllerExecution(squeezed, { sampler });
    expect(report.speedOverBudget).toBe(true);
    expect(report.speedRatio).toBeGreaterThan(1);
    expect(report.reasons.some((item) => item.includes('超计划 vMax'))).toBe(true);
    // 不可行的计划在其自身层面也必须自报不可行（不是只有控制器知道）。
    expect(squeezed.feasibility).toBe('INFEASIBLE');
  });
});

describe('§2-2 / §2-3 相对速度：有参考必须复核，没参考必须 NOT_APPLICABLE', () => {
  it('没有参考曲线 ⇒ verdict 是 NOT_APPLICABLE，且不参与裁决', () => {
    const spec = findLeg('L08');
    const motionPlan = planOfLeg(spec);
    expect(motionPlan.reference).toBeNull();
    const report = confirmControllerExecution(motionPlan, { sampler });
    expect(report.relative.verdict).toBe('NOT_APPLICABLE');
    expect(report.relative.reference).toBe('none');
    expect(report.relative.samples).toBe(0);
    // 「未执行」不许变成「违反」：它不能出现在 reasons 里。
    expect(report.reasons.some((item) => item.includes('相对速度'))).toBe(false);
  });

  it('参考×0.5（更慢）⇒ 实测相对速度 ≈2 ⇒ FAIL；参考×2 ⇒ PASS', () => {
    const spec = findLeg('L08');
    const slow = planWithReference(spec, referenceOf(spec, 0.5));
    const fast = planWithReference(spec, referenceOf(spec, 2));

    const slowReport = confirmControllerExecution(slow, { sampler });
    expect(slowReport.relative.verdict).toBe('FAIL');
    expect(slowReport.relative.peak).toBeGreaterThan(1.5);
    expect(slowReport.relative.samples).toBeGreaterThan(8);
    expect(slowReport.reasons.some((item) => item.includes('相对速度'))).toBe(true);

    const fastReport = confirmControllerExecution(fast, { sampler });
    expect(fastReport.relative.verdict).toBe('PASS');
    expect(fastReport.relative.peak).toBeLessThan(1);
  });

  it('角速度合格而相对速度超限：控制器层的两条判据给出不同结论', () => {
    const spec = findLeg('L08');
    const slow = planWithReference(spec, referenceOf(spec, 0.5));
    const report = confirmControllerExecution(slow, { sampler });
    expect(report.maxAngularRate).toBeLessThanOrEqual(CAMERA_TUNING.orientation.maxTurnRate * (1 + 1e-3));
    expect(report.relative.verdict).toBe('FAIL');
  });
});

describe('§2-4 / §2-5 / §2-8 汇总：取最坏层，浏览器不升级', () => {
  const geom = (feasibility: MotionFeasibility) => ({ feasibility, reasons: [] });

  function fakeController(feasibility: MotionFeasibility): ControllerExecutionReport {
    const spec = findLeg('L08');
    const motionPlan = planOfLeg(spec);
    const real = confirmControllerExecution(motionPlan, { sampler });
    return { ...real, feasibility };
  }

  it('几何 INFEASIBLE 不得被控制器 VERIFIED_FEASIBLE 覆盖', () => {
    const summary = summarizeConfirmation(geom('INFEASIBLE'), fakeController('VERIFIED_FEASIBLE'), {
      verdict: 'PASS',
      note: '浏览器通过',
    });
    expect(summary.overall).toBe('INFEASIBLE');
    expect(summary.downgradedBy).toContain('INFEASIBLE');
  });

  it('UNRESOLVED_NUMERICS 在汇总里保留（且压得住 VERIFIED）', () => {
    expect(combineFeasibility(['VERIFIED_FEASIBLE', 'UNRESOLVED_NUMERICS'])).toBe('UNRESOLVED_NUMERICS');
    const summary = summarizeConfirmation(geom('ESTIMATED'), fakeController('UNRESOLVED_NUMERICS'), {
      verdict: 'PASS',
      note: '浏览器通过',
    });
    expect(summary.overall).toBe('UNRESOLVED_NUMERICS');
  });

  it('浏览器层 PASS 不能把 ESTIMATED 抬成 VERIFIED', () => {
    const summary = summarizeConfirmation(geom('ESTIMATED'), fakeController('ESTIMATED'), {
      verdict: 'PASS',
      note: '位姿序列已采集',
    });
    expect(summary.overall).toBe('ESTIMATED');
    expect(summary.browser.verdict).toBe('PASS');
  });

  it('整个正常航段上，控制器层的结论没有被非有限量拖累', () => {
    const spec = findLeg('L08');
    const report = confirmControllerExecution(planOfLeg(spec), { sampler });
    expect(report.nonFinite).toEqual([]);
    expect(report.feasibility).not.toBe('UNRESOLVED_NUMERICS');
    expect(Number.isFinite(report.maxSpeed)).toBe(true);
    expect(Number.isFinite(report.maxAngularRate)).toBe(true);
    expect(Number.isFinite(report.finalQuaternionErrorRad)).toBe(true);
    expect(Number.isFinite(report.arrivalResidualRad)).toBe(true);
    expect(Number.isFinite(report.maxBudgetOverrunRad)).toBe(true);
  });
});

describe('§2-6 / §2-7 计划复现与签名', () => {
  it('候选计划（带方向场）在缺方向场复现时判 INFEASIBLE，绝不 VERIFIED', () => {
    const spec = findLeg('L08');
    const start = arrivalPoseAt(target, spec.leg.fromId, CAMERA_TUNING)!;
    const candidate = createPathCandidate('G4', {
      plan: target,
      leg: spec.leg,
      startPosition: start.position,
    });
    const source = new CandidatePathSource(candidate, sampler);
    const field = candidateLookField(candidate);
    const arrival = sampler.arrivalFrame(spec.leg);
    const endPosition = arrival ? arrival.position : source.sample(spec.leg, 1).position;
    const endRail = arrival ? arrival.railPoint : source.sample(spec.leg, 1).rail;
    const endLookAt = endLookAtFor(endRail, CAMERA_TUNING);
    const direction = endLookAt.clone().sub(endPosition).normalize();
    const planWithField = planLegMotion({
      sampler: source,
      leg: spec.leg,
      tuning: CAMERA_TUNING,
      startQuaternion: start.quaternion,
      endQuaternion: lookRotation(endPosition, direction),
      endPosition,
      endTravelDirection: arrival ? arrival.travelDirection : direction,
      endForward: direction,
      endLookAt,
      lookField: field,
    });
    expect(planWithField.lookFieldId).toBe('G4:path-tangent');

    // 不传方向场 ⇒ 重建出来的是另一份计划（`rail`），必须报复现失败。
    const missing = confirmControllerExecution(planWithField, { sampler: source, pathId: 'G4' });
    expect(missing.reproducible).toBe(false);
    expect(missing.feasibility).toBe('INFEASIBLE');
    expect(missing.reasons.some((item) => item.includes('重建的计划与给定计划不同'))).toBe(true);

    // 传了方向场 ⇒ 应当复现成功（证明上面的失败是「缺件」而非「候选不可确认」）。
    const withField = confirmControllerExecution(planWithField, { sampler: source, pathId: 'G4', lookField: field });
    expect(withField.reproducible).toBe(true);
  });

  it('计划签名覆盖时长与方向场身份：任一被篡改都会改变签名', () => {
    const spec = findLeg('L08');
    const base = planOfLeg(spec);
    const stretched: MotionPlan = { ...base, duration: { ...base.duration, planned: base.duration.planned + 0.5 } };
    const relabeled: MotionPlan = { ...base, lookFieldId: 'G5:look-field' };
    expect(planSignature(stretched)).not.toBe(planSignature(base));
    expect(planSignature(relabeled)).not.toBe(planSignature(base));
  });
});
