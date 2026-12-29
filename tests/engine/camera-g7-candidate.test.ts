import { Vector3 } from 'three';
import { describe, expect, it } from 'vitest';

import { CAMERA_TUNING } from '../../src/engine/camera/CameraConfig';
import { arrivalPoseAt, endLookAtFor } from '../../src/engine/camera/CameraLegTrace';
import { confirmControllerExecution } from '../../src/engine/camera/CameraMotionExecution';
import { planLegMotion } from '../../src/engine/camera/CameraMotionPlan';
import { CandidatePathSource, candidateLookField } from '../../src/engine/camera/MotionPathSource';
import { lookRotation } from '../../src/engine/math/vector';
import {
  candidateMotionAssembly,
  createPathCandidate,
  DEFAULT_PATH_CANDIDATE_ID,
  type CameraPathCandidate,
  type PathCandidateId,
} from '../../src/engine/camera/CameraPathCandidates';
import { OrbitSampler } from '../../src/engine/orbit/OrbitSampler';
import { buildLegs, plan } from './red-harness';

/**
 * G7 · 独立电影式摄影机路径候选。
 *
 * 守的契约（与 G2/G4/G5 同一套，不放宽）：
 * 1. 端点精确：q=0 是出发真实位姿，q=1 是抵达构图；
 * 2. 可见星轨不动：railAt 与 G2 逐点一致；
 * 3. 内部不停靠：沿 q 步长处处为正；
 * 4. 几何确实更温和：前视转向密度显著低于 G2，且不高于 G5 的量级；
 * 5. 时间组装自洽：建议时长按自身弧长，均速/峰值在舒适区，
 *    长航段路径显著短于金轨弧长（不再被折返绑架）。
 */

const target = plan();
const legs = buildLegs(target);

function build(id: PathCandidateId, spec: (typeof legs)[number]): CameraPathCandidate {
  const start = arrivalPoseAt(target, spec.leg.fromId, CAMERA_TUNING);
  if (!start) throw new Error(`${spec.id} 缺少出发位姿`);
  return createPathCandidate(id, {
    plan: target,
    leg: spec.leg,
    startPosition: start.position.clone(),
    // 与舞台层组装一致：G7 起飞方向取出发真实朝向。
    startForward: new Vector3(0, 0, -1).applyQuaternion(start.quaternion).normalize(),
  });
}

function maxForwardTurnDensity(candidate: CameraPathCandidate): number {
  const samples = 720;
  let previousForward = candidate.forwardAt(0, new Vector3());
  let previousPosition = candidate.positionAt(0, new Vector3());
  let worst = 0;
  for (let index = 1; index <= samples; index += 1) {
    const q = index / samples;
    const forward = candidate.forwardAt(q, new Vector3());
    const position = candidate.positionAt(q, new Vector3());
    const step = position.distanceTo(previousPosition);
    if (step > 1e-6) {
      worst = Math.max(worst, forward.angleTo(previousForward) / step);
    }
    previousForward = forward;
    previousPosition = position;
  }
  return worst;
}

/** 按建议时长 + easeInOutCubic 时间映射模拟观者实际感受到的峰值角速度/速度。 */
function simulatedPeaks(candidate: CameraPathCandidate): { angularDegPerSec: number; speed: number } {
  const duration = candidate.suggestedDuration ?? 3;
  const samples = 720;
  let previousForward = candidate.forwardAt(0, new Vector3());
  let previousPosition = candidate.positionAt(0, new Vector3());
  let angular = 0;
  let speed = 0;
  const ease = (t: number) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);
  for (let index = 1; index <= samples; index += 1) {
    const q = ease(index / samples);
    const forward = candidate.forwardAt(q, new Vector3());
    const position = candidate.positionAt(q, new Vector3());
    const dt = duration / samples;
    angular = Math.max(angular, ((forward.angleTo(previousForward) * 180) / Math.PI) / dt);
    speed = Math.max(speed, position.distanceTo(previousPosition) / dt);
    previousForward = forward;
    previousPosition = position;
  }
  return { angularDegPerSec: angular, speed };
}

function totalForwardTurnDeg(candidate: CameraPathCandidate): number {
  const samples = 720;
  let previous = candidate.forwardAt(0, new Vector3());
  let total = 0;
  for (let index = 1; index <= samples; index += 1) {
    const forward = candidate.forwardAt(index / samples, new Vector3());
    total += forward.angleTo(previous);
    previous = forward;
  }
  return (total * 180) / Math.PI;
}

const representativePairs = [
  'departure→encounter',
  'encounter→departure',
  'encounter→wish',
  'wish→encounter',
  'guardian→wish',
  'departure→guardian',
];

describe('G7 独立电影式路径候选', () => {
  it('42 条腿都能建出来，端点精确且不停靠', () => {
    const sampler = new OrbitSampler(target, CAMERA_TUNING);
    for (const spec of legs) {
      const candidate = build('G7', spec);
      const start = arrivalPoseAt(target, spec.leg.fromId, CAMERA_TUNING)!;
      const arrival = sampler.arrivalFrame(spec.leg);
      expect(candidate.positionAt(0, new Vector3()).distanceTo(start.position)).toBeLessThan(1e-6);
      if (arrival) {
        expect(candidate.positionAt(1, new Vector3()).distanceTo(arrival.position)).toBeLessThan(1e-6);
      }
      let previous = candidate.positionAt(0, new Vector3());
      for (let index = 1; index <= 180; index += 1) {
        const position = candidate.positionAt(index / 180, new Vector3());
        expect(position.distanceTo(previous)).toBeGreaterThan(0);
        previous = position;
      }
    }
  });

  it('可见星轨逐点不变（railAt 与 G2 一致）', () => {
    for (const pair of representativePairs) {
      const spec = legs.find((item) => item.pair === pair)!;
      const g2 = build('G2', spec);
      const g7 = build('G7', spec);
      for (let index = 0; index <= 60; index += 1) {
        const q = index / 60;
        expect(g7.railAt(q, new Vector3()).distanceTo(g2.railAt(q, new Vector3()))).toBeLessThan(1e-9);
      }
    }
  });

  it('前视转向密度显著低于 G2，总转角被几何本身压小', () => {
    const rows = representativePairs.map((pair) => {
      const spec = legs.find((item) => item.pair === pair)!;
      const g2 = build('G2', spec);
      const g5 = build('G5', spec);
      const g7 = build('G7', spec);
      return {
        pair,
        railArc: Number(spec.arcLength.toFixed(1)),
        g7Arc: Number(g7.arcLength.toFixed(1)),
        g2Density: Number(maxForwardTurnDensity(g2).toFixed(3)),
        g5Density: Number(maxForwardTurnDensity(g5).toFixed(3)),
        g7Density: Number(maxForwardTurnDensity(g7).toFixed(3)),
        g7TotalTurnDeg: Number(totalForwardTurnDeg(g7).toFixed(1)),
        g7Duration: Number((g7.suggestedDuration ?? 0).toFixed(2)),
        g7PeakAngularDeg: Number(simulatedPeaks(g7).angularDegPerSec.toFixed(1)),
        g7PeakSpeed: Number(simulatedPeaks(g7).speed.toFixed(1)),
      };
    });
    console.log('[G7-METRICS]', JSON.stringify(rows));
    for (const row of rows) {
      // 这里量的是前视方向场的**需求**角速度（未含曲率降速的时间分配、
      // 出发/抵达融合与 95°/s 硬限速）；交付角速度由真实场景量测判定。
      // 需求峰值压到旧方案量级（数百至上千 °/s）的零头即可。
      expect(row.g7PeakAngularDeg).toBeLessThan(200);
      expect(row.g7Density).toBeLessThan(row.g5Density);
      expect(row.g7PeakSpeed).toBeLessThan(34);
      expect(row.g7TotalTurnDeg).toBeLessThan(280);
    }
  });

  it('时长按自身弧长：均速与峰值在舒适区，长航段不再按金轨定时', () => {
    for (const spec of legs) {
      const g7 = build('G7', spec);
      expect(g7.suggestedDuration).toBeDefined();
      expect(g7.speedShapingGain).toBeGreaterThan(0);
      const mean = g7.arcLength / g7.suggestedDuration!;
      // 极短航段（起终点相邻）以转身为主，均速低是故意的慢漂移；
      // 转向预算定时（24°/s）也会让转身多的中短航段均速降到约 3.8，
      // 这是拿时长换角速度不贴上限，全量 42 腿量测后定的下限。
      if (g7.arcLength >= 14) expect(mean).toBeGreaterThanOrEqual(3.7);
      expect(mean).toBeLessThanOrEqual(11);
      // easeInOutCubic 峰值 = 3×均速
      expect(mean * 3).toBeLessThanOrEqual(33);
      expect(g7.suggestedDuration!).toBeGreaterThanOrEqual(2.6);
      expect(g7.suggestedDuration!).toBeLessThanOrEqual(10);
    }
    const longest = legs.slice().sort((a, b) => b.arcLength - a.arcLength)[0]!;
    const g7 = build('G7', longest);
    // 最长金轨航段 100+u，G7 直达弧线应显著更短
    expect(g7.arcLength).toBeLessThan(longest.arcLength * 0.75);
  });

  it('全量 42 腿无打圈/折返：切向总转角与弧弦比有界', () => {
    // 全量核查（FULL42）发现：固定往一侧绕星进近会让 18 条航段切向
    // 总转角 255–590°、弧弦比最高 3.41（绕星大半圈）。三曲线打分
    // 选优后上限压到约 101° / 1.09；这里守住量级，防回归。
    for (const spec of legs) {
      const g7 = build('G7', spec);
      const samples = 720;
      let previousPosition = g7.positionAt(0, new Vector3());
      let previousTangent: Vector3 | null = null;
      let tangentTurn = 0;
      for (let index = 1; index <= samples; index += 1) {
        const position = g7.positionAt(index / samples, new Vector3());
        const step = position.clone().sub(previousPosition);
        if (step.lengthSq() > 1e-12) {
          const tangent = step.normalize();
          if (previousTangent) tangentTurn += tangent.angleTo(previousTangent);
          previousTangent = tangent;
        }
        previousPosition = position;
      }
      expect((tangentTurn * 180) / Math.PI, spec.pair).toBeLessThan(130);
      const chord = g7.endpoints.endPosition.distanceTo(g7.endpoints.startPosition);
      if (chord > 1) expect(g7.arcLength / chord, spec.pair).toBeLessThan(1.25);
      expect(totalForwardTurnDeg(g7), spec.pair).toBeLessThan(200);
    }
  });

  it('抵达时前视指向目标星（目标吸引收敛）', () => {
    const sampler = new OrbitSampler(target, CAMERA_TUNING);
    for (const pair of representativePairs) {
      const spec = legs.find((item) => item.pair === pair)!;
      const g7 = build('G7', spec);
      const arrival = sampler.arrivalFrame(spec.leg)!;
      const toStar = arrival.railPoint.clone().sub(arrival.position).normalize();
      const forward = g7.forwardAt(1, new Vector3());
      expect((forward.angleTo(toStar) * 180) / Math.PI).toBeLessThan(25);
    }
  });

  it('正式默认 = G7，且组装口径与 Lab 验证一致（单一事实源）', () => {
    // 舞台初始值与 Lab 面板初始值都读 DEFAULT_PATH_CANDIDATE_ID；
    // 正式路径与 Lab 共用 candidateMotionAssembly，禁止只改枚举、
    // 正式路径却跑未验证的参数组合。
    expect(DEFAULT_PATH_CANDIDATE_ID).toBe('G7');
    for (const spec of legs) {
      const g7 = build(DEFAULT_PATH_CANDIDATE_ID, spec);
      const assembly = candidateMotionAssembly(g7, CAMERA_TUNING.speedShaping);
      expect(assembly, spec.pair).toBeDefined();
      expect(assembly!.baseDuration).toBe(g7.suggestedDuration);
      expect(assembly!.maxDurationSeconds).toBe(
        Math.min(12, Math.max(4.5, g7.suggestedDuration! * 1.9)),
      );
      expect(assembly!.speedShapingGain).toBe(4.5);
    }
    // 旧候选无建议时长 ⇒ 无组装，调用方恢复生产口径（对照行为不变）。
    for (const id of ['G2', 'G4', 'G5'] as const) {
      const candidate = build(id, legs[0]!);
      expect(candidateMotionAssembly(candidate, CAMERA_TUNING.speedShaping)).toBeUndefined();
    }
  });

  it('正式默认口径交付模拟：相邻正向/反向/跨多星抵达且无瞬移', () => {
    // 与舞台正式路径同一组装：默认候选 + candidateMotionAssembly
    // （baseDuration / maxDurationSeconds / gain=4.5）喂真控制器。
    const sampler = new OrbitSampler(target, CAMERA_TUNING);
    const rows: Array<Record<string, number | string>> = [];
    for (const pair of ['departure→encounter', 'encounter→departure', 'departure→guardian']) {
      const spec = legs.find((item) => item.pair === pair)!;
      const candidate = build(DEFAULT_PATH_CANDIDATE_ID, spec);
      const assembly = candidateMotionAssembly(candidate, CAMERA_TUNING.speedShaping)!;
      const start = arrivalPoseAt(target, spec.leg.fromId, CAMERA_TUNING)!;
      const arrival = sampler.arrivalFrame(spec.leg)!;
      const endLookAt = endLookAtFor(arrival.railPoint, CAMERA_TUNING);
      const direction = endLookAt.clone().sub(arrival.position).normalize();
      const source = new CandidatePathSource(candidate, sampler);
      const lookField = candidateLookField(candidate);
      const motionPlan = planLegMotion({
        sampler: source,
        leg: spec.leg,
        tuning: CAMERA_TUNING,
        startQuaternion: start.quaternion,
        endQuaternion: lookRotation(arrival.position, direction),
        endPosition: arrival.position,
        endTravelDirection: arrival.travelDirection,
        endForward: direction,
        endLookAt,
        speedShaping: assembly.speedShapingGain,
        experiment: {
          baseDuration: assembly.baseDuration,
          maxDurationSeconds: assembly.maxDurationSeconds,
        },
        lookField,
      });
      const report = confirmControllerExecution(motionPlan, {
        sampler: source,
        baseSampler: sampler,
        tuning: CAMERA_TUNING,
        fps: 60,
        lookField,
        pathId: DEFAULT_PATH_CANDIDATE_ID,
      });
      rows.push({
        pair,
        planSeconds: Number(motionPlan.duration.planned.toFixed(2)),
        maxSpeed: Number(report.delivery.maxSpeed.toFixed(1)),
        maxAngularDeg: Number(((report.delivery.maxAngularRate * 180) / Math.PI).toFixed(1)),
        arrival: report.arrivalStatus,
      });
      expect(report.arrivalStatus, pair).toBe('reached');
      expect(report.finalPositionError, pair).toBeLessThan(1e-3);
      // 无瞬移：交付峰值速度与 FULL42 同量级（全量 max 28.1u/s）。
      expect(report.delivery.maxSpeed, pair).toBeLessThan(35);
      expect((report.delivery.maxAngularRate * 180) / Math.PI, pair).toBeLessThan(100);
    }
    console.log('[G7-DEFAULT-DELIVERY]', JSON.stringify(rows));
  });
});
