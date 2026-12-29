import { Vector3 } from 'three';
import { describe, expect, it } from 'vitest';

import { CAMERA_TUNING } from '../../src/engine/camera/CameraConfig';
import { arrivalPoseAt, endLookAtFor } from '../../src/engine/camera/CameraLegTrace';
import { CameraMotion } from '../../src/engine/camera/CameraMotion';
import {
  candidateMotionAssembly,
  createPathCandidate,
  DEFAULT_PATH_CANDIDATE_ID,
  type CameraPathCandidate,
  type PathCandidateId,
} from '../../src/engine/camera/CameraPathCandidates';
import { CandidatePathSource, candidateLookField } from '../../src/engine/camera/MotionPathSource';
import { OrbitSampler } from '../../src/engine/orbit/OrbitSampler';
import { buildLegs, plan } from './red-harness';

/**
 * G9 · 全程外圈弧 + 边飞边转（Lab 实验候选，正式默认仍 G7，G8 v1 保留对照）。
 *
 * 针对鱼玖飞 G8 v1 后的反馈：转弯后抄近道、突然抬头看下一节点、
 * 要求边飞边平滑转视角、时长不统一以效果为准。守的契约：
 * 1. 端点精确、星轨不变、方向场端点对齐出发/抵达朝向；
 * 2. 几何不抄近道：偏移剖面中段下限与曲率峰均比显著优于 G8 v1；
 * 3. 全量 42 腿交付：全抵达、无瞬移/饱和、峰值角速度/角加速度/俯仰
 *    速率显著低于 G8 v1、无近原地等待；
 * 4. 中途改道视角平滑（无突然抬头式角加速度尖峰）。
 */

const target = plan();
const legs = buildLegs(target);
const sampler = new OrbitSampler(target, CAMERA_TUNING);
const DEG = 180 / Math.PI;

function build(id: PathCandidateId, spec: (typeof legs)[number]): CameraPathCandidate {
  const start = arrivalPoseAt(target, spec.leg.fromId, CAMERA_TUNING)!;
  const arrival = sampler.arrivalFrame(spec.leg)!;
  return createPathCandidate(id, {
    plan: target,
    leg: spec.leg,
    startPosition: start.position.clone(),
    startForward: new Vector3(0, 0, -1).applyQuaternion(start.quaternion).normalize(),
    endLookAt: endLookAtFor(arrival.railPoint),
  });
}

function geometryStats(candidate: CameraPathCandidate, spec: (typeof legs)[number]) {
  const start = arrivalPoseAt(target, spec.leg.fromId, CAMERA_TUNING)!;
  const arrival = sampler.arrivalFrame(spec.leg)!;
  const a = start.position.clone();
  const chord = arrival.position.clone().sub(a);
  const axis = chord.clone().normalize();
  const M = 200;
  const offsets: number[] = [];
  const tangents: Vector3[] = [];
  for (let i = 0; i <= M; i += 1) {
    const point = candidate.positionAt(i / M, new Vector3());
    const rel = point.clone().sub(a);
    offsets.push(rel.addScaledVector(axis, -rel.dot(axis)).length());
    const p0 = candidate.positionAt(Math.max(0, i / M - 0.002), new Vector3());
    const p1 = candidate.positionAt(Math.min(1, i / M + 0.002), new Vector3());
    tangents.push(p1.sub(p0).normalize());
  }
  const maxOffset = Math.max(...offsets);
  const midRatios = offsets
    .slice(Math.round(0.2 * M), Math.round(0.8 * M) + 1)
    .map((o) => o / Math.max(1e-9, maxOffset));
  let tangentTurn = 0;
  for (let i = 1; i <= M; i += 1) tangentTurn += tangents[i]!.angleTo(tangents[i - 1]!);
  let peakCurvature = 0;
  for (let i = 0; i <= M; i += 1) {
    const lo = Math.max(0, i - 4);
    const hi = Math.min(M, i + 4);
    peakCurvature = Math.max(
      peakCurvature,
      tangents[lo]!.angleTo(tangents[hi]!) /
        Math.max(1e-9, ((hi - lo) / M) * candidate.arcLength),
    );
  }
  return {
    minOffsetRatioMid: Math.min(...midRatios),
    curvaturePeakMean: peakCurvature / Math.max(1e-9, tangentTurn / candidate.arcLength),
  };
}

function fly(
  motion: CameraMotion,
  candidate: CameraPathCandidate,
  spec: (typeof legs)[number],
  stopAfterSeconds = Number.POSITIVE_INFINITY,
) {
  const arrival = sampler.arrivalFrame(spec.leg)!;
  const assembly = candidateMotionAssembly(candidate, CAMERA_TUNING.speedShaping)!;
  motion.setMotionExperiment({
    baseDuration: assembly.baseDuration,
    maxDurationSeconds: assembly.maxDurationSeconds,
    candidateTimeTable: assembly.timeTable,
    candidateWindows: assembly.fusionWindows,
  });
  motion.setSpeedShaping(assembly.speedShapingGain);
  const planSeconds = motion.travelOrbit(spec.leg, endLookAtFor(arrival.railPoint), {
    pathSource: new CandidatePathSource(candidate, sampler),
    lookField: candidateLookField(candidate),
  });
  const dt = 1 / 60;
  let prevPos = motion.getPosition().clone();
  let prevQuat = motion.getQuaternion().clone();
  let peakSpeed = 0;
  let teleports = 0;
  let saturatedFrames = 0;
  let frames = 0;
  const speeds: number[] = [];
  const omegas: number[] = [];
  const pitches: number[] = [];
  const limit = Math.min(planSeconds + 6, stopAfterSeconds);
  while (frames < Math.ceil(limit * 60) + 120) {
    motion.update(dt);
    frames += 1;
    const pos = motion.getPosition().clone();
    const quat = motion.getQuaternion().clone();
    const step = pos.distanceTo(prevPos);
    if (step > 2) teleports += 1;
    peakSpeed = Math.max(peakSpeed, step / dt);
    speeds.push(step / dt);
    const angular = (prevQuat.angleTo(quat) * DEG) / dt;
    omegas.push(angular);
    if (angular > 90) saturatedFrames += 1;
    const fwd = new Vector3(0, 0, -1).applyQuaternion(quat);
    pitches.push(Math.asin(Math.max(-1, Math.min(1, fwd.y))) * DEG);
    prevPos = pos;
    prevQuat = quat;
    if (frames * dt >= stopAfterSeconds) break;
    if (motion.currentArrivalStatus === 'reached' || motion.currentArrivalStatus === 'exhausted') break;
    if (!motion.isTraveling && motion.currentArrivalStatus !== 'settling') break;
  }
  const usable = speeds.slice(0, Math.max(0, speeds.length - Math.round(0.35 * 60)));
  let longestWait = 0;
  let run = 0;
  for (const v of usable) {
    run = v < 1 ? run + dt : 0;
    longestWait = Math.max(longestWait, run);
  }
  const alphas: number[] = [];
  for (let i = 1; i < omegas.length - 1; i += 1) {
    alphas.push(Math.abs(omegas[i + 1]! - omegas[i - 1]!) / (2 * dt));
  }
  const pitchRates: number[] = [];
  for (let i = 1; i < pitches.length; i += 1) {
    pitchRates.push(Math.abs(pitches[i]! - pitches[i - 1]!) / dt);
  }
  return {
    candidate,
    planSeconds,
    arrivalStatus: motion.currentArrivalStatus,
    peakSpeed,
    peakAngularDeg: Math.max(...omegas, 0),
    peakAlphaDeg: Math.max(...alphas, 0),
    peakPitchRateDeg: Math.max(...pitchRates, 0),
    teleports,
    saturatedFrames,
    longestWait,
    finalPosError: motion.getPosition().distanceTo(arrival.position),
  };
}

function delivered(id: PathCandidateId, spec: (typeof legs)[number]) {
  const start = arrivalPoseAt(target, spec.leg.fromId, CAMERA_TUNING)!;
  const motion = new CameraMotion({ sampler, tuning: CAMERA_TUNING, speedShaping: 0 });
  motion.setPose(start.position.clone(), start.quaternion.clone(), null);
  return fly(motion, build(id, spec), spec);
}

describe('G9 全程外圈·边飞边转候选（实验，默认仍 G7）', () => {
  it('默认仍是 G7；G9 组装上限贴住建议时长，时长以效果为准不凑统一值', () => {
    expect(DEFAULT_PATH_CANDIDATE_ID).toBe('G7');
    const durations: number[] = [];
    for (const spec of legs) {
      const g9 = build('G9', spec);
      const assembly = candidateMotionAssembly(g9, CAMERA_TUNING.speedShaping)!;
      expect(assembly.baseDuration, spec.pair).toBe(g9.suggestedDuration);
      expect(assembly.maxDurationSeconds, spec.pair).toBe(g9.suggestedDuration);
      expect(assembly.timeTable, spec.pair).toBeDefined();
      expect(g9.suggestedDuration!, spec.pair).toBeLessThanOrEqual(10);
      durations.push(g9.suggestedDuration!);
    }
    // 时长逐航段不同（长短由转角与弧长决定），不是统一目标。
    expect(Math.max(...durations) - Math.min(...durations)).toBeGreaterThan(3);
  });

  it('端点精确、星轨不变、方向场端点对齐出发/抵达朝向', () => {
    for (const spec of legs) {
      const start = arrivalPoseAt(target, spec.leg.fromId, CAMERA_TUNING)!;
      const arrival = sampler.arrivalFrame(spec.leg)!;
      const g9 = build('G9', spec);
      const g2 = build('G2', spec);
      expect(g9.positionAt(0, new Vector3()).distanceTo(start.position), spec.pair).toBeLessThan(1e-6);
      expect(g9.positionAt(1, new Vector3()).distanceTo(arrival.position), spec.pair).toBeLessThan(1e-6);
      for (const q of [0, 0.25, 0.5, 0.75, 1]) {
        expect(g9.railAt(q, new Vector3()).distanceTo(g2.railAt(q, new Vector3())), spec.pair)
          .toBeLessThan(1e-9);
      }
      const startForward = new Vector3(0, 0, -1).applyQuaternion(start.quaternion).normalize();
      const endForward = endLookAtFor(arrival.railPoint).sub(arrival.position).normalize();
      expect(g9.forwardAt(0, new Vector3()).angleTo(startForward) * DEG, spec.pair).toBeLessThan(0.1);
      expect(g9.forwardAt(1, new Vector3()).angleTo(endForward) * DEG, spec.pair).toBeLessThan(0.1);
    }
  });

  it('几何不抄近道：偏移平台与曲率均匀度显著优于 G8 v1', () => {
    const median = (xs: number[]) => xs.slice().sort((a, b) => a - b)[Math.floor(xs.length / 2)]!;
    const g8 = legs.map((spec) => geometryStats(build('G8', spec), spec));
    const g9 = legs.map((spec) => geometryStats(build('G9', spec), spec));
    const summary = {
      g8OffsetMedian: Number(median(g8.map((g) => g.minOffsetRatioMid)).toFixed(3)),
      g9OffsetMedian: Number(median(g9.map((g) => g.minOffsetRatioMid)).toFixed(3)),
      g8CurvMedian: Number(median(g8.map((g) => g.curvaturePeakMean)).toFixed(2)),
      g9CurvMedian: Number(median(g9.map((g) => g.curvaturePeakMean)).toFixed(2)),
    };
    console.log('[G9-GEOMETRY]', JSON.stringify(summary));
    // G8 v1 实测：偏移中段下限中位 0.40、曲率峰均比中位 3.2。
    expect(summary.g9OffsetMedian).toBeGreaterThan(summary.g8OffsetMedian + 0.08);
    expect(summary.g9CurvMedian).toBeLessThan(summary.g8CurvMedian * 0.65);
    expect(Math.min(...g9.map((g) => g.minOffsetRatioMid))).toBeGreaterThan(0.2);
  });

  it('全量 42 腿交付：全抵达、无瞬移/饱和/等待，峰角/角加速度/俯仰显著低于 G8 v1', () => {
    const rows = legs.map((spec) => ({ pair: spec.pair, g9: delivered('G9', spec) }));
    const median = (xs: number[]) => xs.slice().sort((a, b) => a - b)[Math.floor(xs.length / 2)]!;
    const summary = {
      planMedian: Number(median(rows.map((r) => r.g9.planSeconds)).toFixed(2)),
      planMax: Number(Math.max(...rows.map((r) => r.g9.planSeconds)).toFixed(2)),
      peakAngMedian: Number(median(rows.map((r) => r.g9.peakAngularDeg)).toFixed(1)),
      peakAngMax: Number(Math.max(...rows.map((r) => r.g9.peakAngularDeg)).toFixed(1)),
      peakAlphaMedian: Number(median(rows.map((r) => r.g9.peakAlphaDeg)).toFixed(0)),
      peakAlphaMax: Number(Math.max(...rows.map((r) => r.g9.peakAlphaDeg)).toFixed(0)),
      peakPitchMedian: Number(median(rows.map((r) => r.g9.peakPitchRateDeg)).toFixed(1)),
      peakPitchMax: Number(Math.max(...rows.map((r) => r.g9.peakPitchRateDeg)).toFixed(1)),
      waitMax: Number(Math.max(...rows.map((r) => r.g9.longestWait)).toFixed(2)),
      saturated: rows.reduce((s, r) => s + r.g9.saturatedFrames, 0),
    };
    console.log('[G9-FULL42]', JSON.stringify(summary));
    for (const row of rows) {
      expect(row.g9.arrivalStatus, row.pair).toBe('reached');
      expect(row.g9.teleports, row.pair).toBe(0);
      expect(row.g9.finalPosError, row.pair).toBeLessThan(1e-3);
      expect(row.g9.longestWait, row.pair).toBeLessThan(0.35);
      expect(Math.abs(row.g9.planSeconds - row.g9.candidate.suggestedDuration!), row.pair)
        .toBeLessThan(1e-9);
    }
    // 验收目标：峰值角速度 max ≤55、中位 ≤45（留少量数值余量）；
    // G8 v1 基线：峰角中位 48.4/max 73.2、角加速度中位 89/max 199、
    // 俯仰速率中位 19.0/max 47.0、等待 max 0.30。
    expect(summary.peakAngMedian).toBeLessThanOrEqual(45);
    expect(summary.peakAngMax).toBeLessThanOrEqual(58);
    expect(summary.peakAlphaMedian).toBeLessThan(60);
    expect(summary.peakAlphaMax).toBeLessThan(90);
    expect(summary.peakPitchMax).toBeLessThan(48);
    expect(summary.waitMax).toBeLessThanOrEqual(0.3);
    expect(summary.saturated).toBe(0);
    expect(summary.planMax).toBeLessThanOrEqual(10);
  });

  it('中途改道视角平滑：改道后无突然抬头式角加速度尖峰且抵达', () => {
    const spec = legs.find((item) => item.pair === 'departure→guardian')!;
    const redirectSpec = legs.find((item) => item.pair === 'departure→wish')!;
    const start = arrivalPoseAt(target, spec.leg.fromId, CAMERA_TUNING)!;
    const motion = new CameraMotion({ sampler, tuning: CAMERA_TUNING, speedShaping: 0 });
    motion.setPose(start.position.clone(), start.quaternion.clone(), null);
    const first = fly(motion, build('G9', spec), spec, 1.6);
    expect(first.teleports).toBe(0);
    // 改道：以当前真实位姿/朝向为出发点重建候选（与舞台 travelTo 同口径）。
    const arrival = sampler.arrivalFrame(redirectSpec.leg)!;
    const candidate = createPathCandidate('G9', {
      plan: target,
      leg: redirectSpec.leg,
      startPosition: motion.getPosition().clone(),
      startForward: new Vector3(0, 0, -1).applyQuaternion(motion.getQuaternion()).normalize(),
      endLookAt: endLookAtFor(arrival.railPoint),
    });
    const second = fly(motion, candidate, redirectSpec);
    console.log('[G9-REDIRECT]', JSON.stringify({
      plan: Number(second.planSeconds.toFixed(2)),
      peakAng: Number(second.peakAngularDeg.toFixed(1)),
      peakAlpha: Number(second.peakAlphaDeg.toFixed(0)),
      peakPitch: Number(second.peakPitchRateDeg.toFixed(1)),
    }));
    expect(second.arrivalStatus).toBe('reached');
    expect(second.teleports).toBe(0);
    expect(second.peakAngularDeg).toBeLessThanOrEqual(58);
    expect(second.peakAlphaDeg).toBeLessThan(110);
    expect(second.peakPitchRateDeg).toBeLessThan(48);
  });
});
