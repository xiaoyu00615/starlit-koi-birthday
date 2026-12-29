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
 * G8 · 外圈转弯 + 变速运动（Lab 实验候选，正式默认仍 G7）。
 *
 * 守的契约：
 * 1. 端点精确、星轨不变（与 G7 同一套）；
 * 2. 方向场端点钉在出发/抵达朝向（融合不集中拧头的前提）；
 * 3. 组装口径：时长 = 速度剖面积分，上限贴住建议值，
 *    转身预算不能把时长顶长（G7 组装口径不变）；
 * 4. 全量 42 腿交付：全抵达、无瞬移、无角速度饱和、
 *    无近原地等待、中位时长与峰值角速度显著低于 G7 基线。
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

function delivered(id: PathCandidateId, spec: (typeof legs)[number]) {
  const start = arrivalPoseAt(target, spec.leg.fromId, CAMERA_TUNING)!;
  const arrival = sampler.arrivalFrame(spec.leg)!;
  const candidate = build(id, spec);
  const assembly = candidateMotionAssembly(candidate, CAMERA_TUNING.speedShaping)!;
  const motion = new CameraMotion({ sampler, tuning: CAMERA_TUNING, speedShaping: 0 });
  motion.setPose(start.position.clone(), start.quaternion.clone(), null);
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
  let peakAngular = 0;
  let teleports = 0;
  let saturatedFrames = 0;
  let frames = 0;
  const speeds: number[] = [];
  while (frames < Math.ceil((planSeconds + 6) * 60) + 120) {
    motion.update(dt);
    frames += 1;
    const pos = motion.getPosition().clone();
    const quat = motion.getQuaternion().clone();
    const step = pos.distanceTo(prevPos);
    if (step > 2) teleports += 1;
    peakSpeed = Math.max(peakSpeed, step / dt);
    speeds.push(step / dt);
    const angular = (prevQuat.angleTo(quat) * DEG) / dt;
    peakAngular = Math.max(peakAngular, angular);
    if (angular > 90) saturatedFrames += 1;
    prevPos = pos;
    prevQuat = quat;
    if (motion.currentArrivalStatus === 'reached' || motion.currentArrivalStatus === 'exhausted') break;
    if (!motion.isTraveling && motion.currentArrivalStatus !== 'settling') break;
  }
  // 最长近原地等待：线速度 <1u/s 连续时长，排除末尾 0.35s settle。
  const usable = speeds.slice(0, Math.max(0, speeds.length - Math.round(0.35 * 60)));
  let longestWait = 0;
  let run = 0;
  for (const v of usable) {
    run = v < 1 ? run + dt : 0;
    longestWait = Math.max(longestWait, run);
  }
  return {
    candidate,
    planSeconds,
    arrivalStatus: motion.currentArrivalStatus,
    peakSpeed,
    peakAngularDeg: peakAngular,
    teleports,
    saturatedFrames,
    longestWait,
    finalPosError: motion.getPosition().distanceTo(arrival.position),
  };
}

describe('G8 外圈变速候选（实验，默认仍 G7）', () => {
  it('默认仍是 G7；G8 组装上限贴住剖面时长，不被转身预算顶长', () => {
    expect(DEFAULT_PATH_CANDIDATE_ID).toBe('G7');
    for (const spec of legs) {
      const g8 = build('G8', spec);
      const assembly = candidateMotionAssembly(g8, CAMERA_TUNING.speedShaping)!;
      expect(assembly.baseDuration, spec.pair).toBe(g8.suggestedDuration);
      expect(assembly.maxDurationSeconds, spec.pair).toBe(g8.suggestedDuration);
      expect(assembly.timeTable, spec.pair).toBeDefined();
      expect(g8.suggestedDuration!, spec.pair).toBeLessThanOrEqual(8);
      expect(g8.peakSpeed!, spec.pair).toBeLessThanOrEqual(24);
    }
  });

  it('端点精确、星轨不变、方向场端点对齐出发/抵达朝向', () => {
    for (const spec of legs) {
      const start = arrivalPoseAt(target, spec.leg.fromId, CAMERA_TUNING)!;
      const arrival = sampler.arrivalFrame(spec.leg)!;
      const g8 = build('G8', spec);
      const g2 = build('G2', spec);
      expect(g8.positionAt(0, new Vector3()).distanceTo(start.position), spec.pair).toBeLessThan(1e-6);
      expect(g8.positionAt(1, new Vector3()).distanceTo(arrival.position), spec.pair).toBeLessThan(1e-6);
      for (const q of [0, 0.25, 0.5, 0.75, 1]) {
        expect(g8.railAt(q, new Vector3()).distanceTo(g2.railAt(q, new Vector3())), spec.pair)
          .toBeLessThan(1e-9);
      }
      const startForward = new Vector3(0, 0, -1).applyQuaternion(start.quaternion).normalize();
      const endForward = endLookAtFor(arrival.railPoint).sub(arrival.position).normalize();
      expect(g8.forwardAt(0, new Vector3()).angleTo(startForward) * DEG, spec.pair).toBeLessThan(0.1);
      expect(g8.forwardAt(1, new Vector3()).angleTo(endForward) * DEG, spec.pair).toBeLessThan(0.1);
    }
  });

  it('变速时间表单调、端点为 0/1，中段速度高于两端（非 ease 峰值率 3）', () => {
    for (const spec of legs) {
      const g8 = build('G8', spec);
      const table = g8.timeTable!;
      expect(table.positions[0]).toBe(0);
      expect(table.times[0]).toBe(0);
      expect(table.positions[table.positions.length - 1]).toBe(1);
      expect(table.times[table.times.length - 1]).toBeCloseTo(1, 9);
      for (let i = 1; i < table.times.length; i += 1) {
        expect(table.times[i]!, spec.pair).toBeGreaterThanOrEqual(table.times[i - 1]!);
        expect(table.positions[i]!, spec.pair).toBeGreaterThan(table.positions[i - 1]!);
      }
      // 峰值/均速比：梯形/三角变速剖面低于 easeInOutCubic 的 3（短航段三角剖面接近 2.5）。
      const mean = g8.arcLength / g8.suggestedDuration!;
      expect(g8.peakSpeed! / mean, spec.pair).toBeLessThan(2.7);
    }
  });

  it('全量 42 腿交付：全抵达、无瞬移、无饱和、无近原地等待，时长/峰角显著低于 G7', () => {
    const rows = legs.map((spec) => ({ pair: spec.pair, g8: delivered('G8', spec) }));
    const median = (xs: number[]) => xs.slice().sort((a, b) => a - b)[Math.floor(xs.length / 2)]!;
    const summary = {
      planMedian: Number(median(rows.map((r) => r.g8.planSeconds)).toFixed(2)),
      planMax: Number(Math.max(...rows.map((r) => r.g8.planSeconds)).toFixed(2)),
      peakAngMedian: Number(median(rows.map((r) => r.g8.peakAngularDeg)).toFixed(1)),
      peakAngMax: Number(Math.max(...rows.map((r) => r.g8.peakAngularDeg)).toFixed(1)),
      saturated: rows.reduce((s, r) => s + r.g8.saturatedFrames, 0),
      waitMax: Number(Math.max(...rows.map((r) => r.g8.longestWait)).toFixed(2)),
    };
    console.log('[G8-FULL42]', JSON.stringify(summary));
    for (const row of rows) {
      expect(row.g8.arrivalStatus, row.pair).toBe('reached');
      expect(row.g8.teleports, row.pair).toBe(0);
      expect(row.g8.finalPosError, row.pair).toBeLessThan(1e-3);
      expect(row.g8.longestWait, row.pair).toBeLessThan(0.5);
      // 交付时长 = 剖面建议时长（计划层未顶长）。
      expect(Math.abs(row.g8.planSeconds - row.g8.candidate.suggestedDuration!), row.pair)
        .toBeLessThan(1e-9);
    }
    // G7 基线：中位 7.37s / 峰角中位 83°/s / max 95°/s / 饱和 145 帧。
    expect(summary.planMedian).toBeLessThan(5.5);
    expect(summary.planMax).toBeLessThanOrEqual(8);
    expect(summary.peakAngMedian).toBeLessThan(60);
    expect(summary.peakAngMax).toBeLessThan(85);
    expect(summary.saturated).toBe(0);
  });

  it('硬骨头航段：encounter→departure 不再近距离等待 5s+', () => {
    for (const pair of ['encounter→departure', 'fortune→eternity', 'encounter→wish']) {
      const spec = legs.find((item) => item.pair === pair)!;
      const g8 = delivered('G8', spec);
      console.log('[G8-HARD]', pair, JSON.stringify({
        plan: Number(g8.planSeconds.toFixed(2)),
        peakAng: Number(g8.peakAngularDeg.toFixed(1)),
        wait: Number(g8.longestWait.toFixed(2)),
        arc: Number(g8.candidate.arcLength.toFixed(1)),
      }));
      expect(g8.arrivalStatus, pair).toBe('reached');
      expect(g8.planSeconds, pair).toBeLessThan(6);
      expect(g8.longestWait, pair).toBeLessThan(0.5);
    }
  });
});
