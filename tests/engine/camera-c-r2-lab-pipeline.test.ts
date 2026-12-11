import { Vector3 } from 'three';
import { describe, expect, it } from 'vitest';

import { CAMERA_TUNING } from '../../src/engine/camera/CameraConfig';
import { arrivalPoseAt, endLookAtFor } from '../../src/engine/camera/CameraLegTrace';
import { CameraMotion } from '../../src/engine/camera/CameraMotion';
import {
  confirmControllerExecution,
  summarizeConfirmation,
} from '../../src/engine/camera/CameraMotionExecution';
import { planLegMotion, type MotionPlan } from '../../src/engine/camera/CameraMotionPlan';
import { createPathCandidate, type PathCandidateId } from '../../src/engine/camera/CameraPathCandidates';
import {
  CandidatePathSource,
  candidateLookField,
  type LookField,
  type MotionPathSource,
} from '../../src/engine/camera/MotionPathSource';
import { lookRotation } from '../../src/engine/math/vector';
import { OrbitSampler } from '../../src/engine/orbit/OrbitSampler';
import { buildLegs, plan } from './red-harness';

/**
 * C-R2-REVIEW-FIX §4：G4 / G5 **真的**走一遍
 * `CameraMotion → CameraMotionDemand → CameraMotionPlan → CameraOrientation`。
 *
 * 这里不画线、不估算：每一行都是控制器逐帧执行后的实测。三道必须证明的事：
 *
 * 1. **候选参与的是整条链**：位置来自候选曲线，需求积分与时间映射仍是同一份
 *    逐区间数据（`plan.lookFieldId` 与 `planSignature` 可审计）；
 * 2. **候选不是「另一条假轨道」**：同一段上 G4/G5 的采样位置确实与 G2 不同，
 *    而抵达构图、星辰坐标、可见星轨一个都没动；
 * 3. **真实控制器能跑完**：抵达状态、末位置误差、角速度与速度预算都在报告里，
 *    并且暂停 / 恢复 / 改道都在同一条链上成立。
 */

const target = plan();
const baseSampler = new OrbitSampler(target, CAMERA_TUNING);
const legs = buildLegs(target);

function findLeg(pair: string) {
  const spec = legs.find((item) => item.pair === pair);
  if (!spec) throw new Error(`缺少航段 ${pair}`);
  return spec;
}

type Run = {
  id: PathCandidateId;
  plan: MotionPlan;
  sampling: MotionPathSource;
  lookField: LookField | null;
};

function buildRun(spec: (typeof legs)[number], id: PathCandidateId): Run {
  const start = arrivalPoseAt(target, spec.leg.fromId, CAMERA_TUNING);
  if (!start) throw new Error(`${spec.id} 缺少出发位姿`);
  const arrival = baseSampler.arrivalFrame(spec.leg);
  const endPosition = arrival ? arrival.position : baseSampler.sample(spec.leg, 1).position.clone();
  const endRail = arrival ? arrival.railPoint : baseSampler.sample(spec.leg, 1).rail.clone();
  const endLookAt = endLookAtFor(endRail, CAMERA_TUNING);
  const direction = endLookAt.clone().sub(endPosition);
  if (direction.lengthSq() < 0.5) {
    direction.copy(arrival ? arrival.travelDirection : endPosition.clone().sub(start.position));
  }
  direction.normalize();

  if (id === 'G2') {
    return {
      id,
      sampling: baseSampler,
      lookField: null,
      plan: planLegMotion({
        sampler: baseSampler,
        leg: spec.leg,
        tuning: CAMERA_TUNING,
        startQuaternion: start.quaternion,
        endQuaternion: lookRotation(endPosition, direction),
        endPosition,
        endTravelDirection: arrival ? arrival.travelDirection : direction,
        endForward: direction,
        endLookAt,
      }),
    };
  }

  const candidate = createPathCandidate(id, {
    plan: target,
    leg: spec.leg,
    tuning: CAMERA_TUNING,
    startPosition: start.position,
  });
  const sampling = new CandidatePathSource(candidate, baseSampler);
  const lookField = candidateLookField(candidate);
  return {
    id,
    sampling,
    lookField,
    plan: planLegMotion({
      sampler: sampling,
      leg: spec.leg,
      tuning: CAMERA_TUNING,
      startQuaternion: start.quaternion,
      endQuaternion: lookRotation(endPosition, direction),
      endPosition,
      endTravelDirection: arrival ? arrival.travelDirection : direction,
      endForward: direction,
      endLookAt,
      lookField,
    }),
  };
}

describe('§4 G4/G5 走真实控制器：位置来自候选，时间仍由同一份需求积分给出', () => {
  it('同一条航段上三个候选的计划身份与采样几何确实不同（不是换名字）', () => {
    const spec = findLeg('departure→encounter');
    const g2 = buildRun(spec, 'G2');
    const g4 = buildRun(spec, 'G4');
    const g5 = buildRun(spec, 'G5');

    expect(g2.plan.lookFieldId).toBe('rail');
    expect(g4.plan.lookFieldId).toBe('G4:path-tangent');
    expect(g5.plan.lookFieldId).toBe('G5:look-field');

    // 路径确实换了：中点位置差至少 0.1 世界单位。
    const mid2 = g2.sampling.sample(spec.leg, 0.5).position.clone();
    const mid4 = g4.sampling.sample(spec.leg, 0.5).position.clone();
    const mid5 = g5.sampling.sample(spec.leg, 0.5).position.clone();
    expect(mid4.distanceTo(mid2)).toBeGreaterThan(0.1);
    expect(mid5.distanceTo(mid2)).toBeGreaterThan(0.1);
    // G5 与 G4 是**同一条路径**（第二个自由度在前视方向场）——采样位置必须重合。
    expect(mid5.distanceTo(mid4)).toBeLessThan(1e-9);

    // 端点一个不动：三个候选的计划终点都落在产品自己的抵达构图上。
    for (const run of [g2, g4, g5]) {
      const end = run.sampling.sample(spec.leg, 1).position.clone();
      expect(end.distanceTo(g2.plan.end.position)).toBeLessThan(0.02);
    }
  });

  it('G4 / G5 由真实控制器执行到抵达：位置、姿态、预算都成立', () => {
    for (const pair of ['departure→encounter', 'encounter→departure', 'encounter→wish']) {
      const spec = findLeg(pair);
      for (const id of ['G4', 'G5'] as const) {
        const run = buildRun(spec, id);
        const report = confirmControllerExecution(run.plan, {
          sampler: run.sampling,
          lookField: run.lookField,
          pathId: id,
        });
        expect(report.reproducible, `${pair}/${id} 计划复现失败`).toBe(true);
        expect(report.config.lookFieldId).toBe(run.plan.lookFieldId);
        expect(report.arrivalStatus, `${pair}/${id} 未抵达`).toBe('reached');
        expect(report.finalPositionError).toBeLessThan(1e-3);
        expect(report.speedOverBudget, `${pair}/${id} 超绝对速度预算`).toBe(false);
        expect(report.maxAngularRate).toBeLessThanOrEqual(CAMERA_TUNING.orientation.maxTurnRate * (1 + 1e-3));
        expect(report.maxBudgetOverrunRad).toBeLessThanOrEqual(1e-9);
        expect(report.relative.verdict).toBe('NOT_APPLICABLE');
      }
    }
  }, 300_000);

  it('三层汇总：几何层最多 ESTIMATED，整体结论只能由控制器层给出', () => {
    const spec = findLeg('departure→encounter');
    const run = buildRun(spec, 'G5');
    const report = confirmControllerExecution(run.plan, {
      sampler: run.sampling,
      lookField: run.lookField,
      pathId: 'G5',
    });
    const summary = summarizeConfirmation(
      { feasibility: 'ESTIMATED', reasons: ['几何映射自洽'] },
      report,
      { verdict: 'PASS', note: '浏览器位姿序列已采集' },
    );
    // 控制器层可以给 `VERIFIED_FEASIBLE`，但几何层按设计最多 `ESTIMATED`
    // ⇒ 汇总只能是 `ESTIMATED`。浏览器层 `PASS` 一点都不改变它。
    expect(report.feasibility).toBe('VERIFIED_FEASIBLE');
    expect(summary.overall).toBe('ESTIMATED');
    expect(summary.browser.verdict).toBe('PASS');
  });
});

describe('§3 暂停 / 恢复 / 改道都在真实控制器上成立', () => {
  it('暂停冻结位姿与剩余时间，恢复后继续飞到抵达', () => {
    const spec = findLeg('encounter→wish');
    const run = buildRun(spec, 'G4');
    const motion = new CameraMotion({
      sampler: run.sampling,
      tuning: CAMERA_TUNING,
      lookField: run.lookField,
    });
    motion.setPose(run.plan.start.position, run.plan.start.quaternion, run.plan.start.railU);
    motion.travelOrbit(spec.leg, run.plan.end.lookAt, { pathSource: run.sampling, lookField: run.lookField });

    const dt = 1 / 60;
    let frames = 0;
    while (motion.getProgress() < 0.4 && motion.isTraveling && frames < 2000) {
      motion.update(dt);
      frames += 1;
    }
    expect(motion.isTraveling).toBe(true);

    motion.pause();
    const frozenPosition = motion.getPosition();
    const frozenRemaining = motion.remainingSeconds;
    const frozenQuaternion = motion.getQuaternion();
    for (let index = 0; index < 30; index += 1) motion.update(dt);
    expect(motion.getPosition().distanceTo(frozenPosition)).toBe(0);
    expect(motion.getQuaternion().angleTo(frozenQuaternion)).toBe(0);
    expect(motion.remainingSeconds).toBe(frozenRemaining);

    motion.resume();
    let tail = 0;
    while (motion.isTraveling && tail < 4000) {
      motion.update(dt);
      tail += 1;
    }
    expect(motion.isTraveling).toBe(false);
    expect(motion.currentArrivalStatus).toBe('reached');
    expect(motion.getPosition().distanceTo(run.plan.end.position)).toBeLessThan(1e-3);
  }, 120_000);

  it('改道：从暂停位姿重新建候选，新路径 q=0 就是当前位姿，且仍能抵达', () => {
    const first = findLeg('encounter→wish');
    const second = findLeg('wish→encounter');
    const run = buildRun(first, 'G5');
    const motion = new CameraMotion({
      sampler: run.sampling,
      tuning: CAMERA_TUNING,
      lookField: run.lookField,
    });
    motion.setPose(run.plan.start.position, run.plan.start.quaternion, run.plan.start.railU);
    motion.travelOrbit(first.leg, run.plan.end.lookAt, { pathSource: run.sampling, lookField: run.lookField });

    const dt = 1 / 60;
    let frames = 0;
    while (motion.getProgress() < 0.45 && motion.isTraveling && frames < 3000) {
      motion.update(dt);
      frames += 1;
    }
    motion.pause();
    const paused = motion.getPosition();
    const pausedQuaternion = motion.getQuaternion();

    // 改道 = 从当前位姿重画一条到新终点的路径（不是回起点、不是瞬移）。
    motion.stop();
    const candidate = createPathCandidate('G5', {
      plan: target,
      leg: second.leg,
      tuning: CAMERA_TUNING,
      startPosition: paused.clone(),
    });
    expect(candidate.positionAt(0, new Vector3()).distanceTo(paused)).toBeLessThan(1e-6);

    const rerouted = new CandidatePathSource(candidate, baseSampler);
    const field = candidateLookField(candidate);
    const arrival = baseSampler.arrivalFrame(second.leg)!;
    motion.setPose(paused, pausedQuaternion, motion.currentRailU);
    motion.travelOrbit(second.leg, endLookAtFor(arrival.railPoint, CAMERA_TUNING), {
      pathSource: rerouted,
      lookField: field,
    });
    expect(motion.isTraveling).toBe(true);

    let tail = 0;
    while (motion.isTraveling && tail < 6000) {
      motion.update(dt);
      tail += 1;
    }
    expect(motion.isTraveling).toBe(false);
    expect(motion.getPosition().distanceTo(arrival.position)).toBeLessThan(1e-3);
  }, 120_000);

  it('反向起飞：从 encounter 侧起飞的 G4 计划也以真实位姿为 q=0', () => {
    const spec = findLeg('encounter→departure');
    const start = arrivalPoseAt(target, spec.leg.fromId, CAMERA_TUNING)!;
    const run = buildRun(spec, 'G4');
    expect(run.plan.start.position.distanceTo(start.position)).toBeLessThan(1e-6);
    expect(run.plan.identity.backward).toBe(true);
    const report = confirmControllerExecution(run.plan, {
      sampler: run.sampling,
      lookField: run.lookField,
      pathId: 'G4',
    });
    expect(report.arrivalStatus).toBe('reached');
  }, 120_000);
});
