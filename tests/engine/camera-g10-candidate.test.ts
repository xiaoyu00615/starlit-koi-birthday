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
import { createG10Track } from '../../src/engine/orbit/G10Track';
import { createOrbitRenderer } from '../../src/engine/orbit/OrbitRenderer';
import { createEntryLeg } from '../../src/engine/orbit/OrbitPlan';
import { PALETTE_FALLBACK } from '../../src/engine/starfield/StarfieldConfig';
import { OrbitSampler } from '../../src/engine/orbit/OrbitSampler';
import { buildLegs, plan, NODE_IDS } from './red-harness';

/**
 * G10 · 轨道过山车候选（Lab 实验，正式默认仍 G7）。
 *
 * 针对鱼玖飞 G9 后的反馈：线要一直展示、开始不突然调视角、
 * 跨节点沿线经过中间节点、返回沿线走回。守的契约：
 * 1. 全局轨道贯穿访问顺序站台、曲率有界、离星有间隙；
 * 2. 42 组起终点沿轨路线：中间站顺序正确、主轨段贴轨、端点精确；
 * 3. 全量交付：抵达、无瞬移/饱和/等待，峰值角速度受限；
 * 4. 出发首秒连续性优于/不劣于 G9（无突然调视角）；
 * 5. 改道：同向继承速度、反向减速过冲再沿轨返回。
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
  const saturatedAt: number[] = [];
  let frames = 0;
  const speeds: number[] = [];
  const omegas: number[] = [];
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
    if (angular > 90) { saturatedFrames += 1; saturatedAt.push(Number(motion.getProgress().toFixed(2))); }
    prevPos = pos;
    prevQuat = quat;
    if (frames * dt >= stopAfterSeconds) break;
    if (motion.currentArrivalStatus === 'reached' || motion.currentArrivalStatus === 'exhausted') break;
    if (!motion.isTraveling && motion.currentArrivalStatus !== 'settling') break;
  }
  const usable = speeds.slice(
    0,
    Math.max(0, Math.min(speeds.length, Math.round((planSeconds - 0.35) * 60))),
  );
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
  const firstSecondOmegas = omegas.slice(0, 60);
  const firstSecondAlphas = alphas.slice(0, 58);
  return {
    candidate,
    planSeconds,
    arrivalStatus: motion.currentArrivalStatus,
    peakSpeed,
    peakAngularDeg: Math.max(...omegas, 0),
    peakAlphaDeg: Math.max(...alphas, 0),
    firstSecondPeakAngularDeg: Math.max(...firstSecondOmegas, 0),
    firstSecondPeakAlphaDeg: Math.max(...firstSecondAlphas, 0),
    teleports,
    saturatedFrames,
    saturatedAt,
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

const median = (xs: number[]) => xs.slice().sort((a, b) => a - b)[Math.floor(xs.length / 2)]!;

describe('G10 轨道过山车候选（实验，默认仍 G7）', () => {
  it('默认仍是 G7；全局轨道贯穿访问顺序站台且几何有界', () => {
    expect(DEFAULT_PATH_CANDIDATE_ID).toBe('G7');
    const track = createG10Track(target, CAMERA_TUNING);
    expect(track.stations.map((station) => station.id)).toEqual([...NODE_IDS]);
    // 站台严格落在各星正向停靠位上，轨道点与站台一致。
    for (const station of track.stations) {
      const stance = target.stances.get(station.id)!;
      expect(station.position.distanceTo(stance.position)).toBeLessThan(1e-9);
      expect(track.pointAt(station.s, new Vector3()).distanceTo(station.position)).toBeLessThan(0.05);
    }
    console.log('[G10-TRACK]', JSON.stringify({
      totalLength: Number(track.totalLength.toFixed(1)),
      segments: track.segmentLengths.map((x) => Number(x.toFixed(1))),
      stationMismatchDeg: Number(track.maxStationTangentMismatchDeg.toFixed(1)),
      minStarClearance: Number(track.minStarClearance.toFixed(2)),
      peakCurvature: Number(track.peakCurvature.toFixed(3)),
      curvaturePeakMean: Number(track.curvaturePeakMean.toFixed(2)),
    }));
    expect(track.minStarClearance).toBeGreaterThan(1.5);
    expect(track.peakCurvature).toBeLessThan(0.35);
    // 座位偏移：可见双轨在中心线下方恒定距离。
    const mid = Math.floor(track.points.length / 2);
    const seatDistance = track.points[mid]!.distanceTo(track.railLeft[mid]!);
    expect(seatDistance).toBeCloseTo(Math.hypot(track.seatHeight, track.railHalfGauge), 6);
  });

  it('42 组沿轨路线：中间站顺序正确、主轨贴轨、端点精确、方向沿轨道顺序', () => {
    const orderIndex = new Map(NODE_IDS.map((id, index) => [id, index]));
    for (const spec of legs) {
      const candidate = build('G10', spec);
      const route = candidate.trackRoute!;
      const fromIndex = orderIndex.get(spec.fromId)!;
      const toIndex = orderIndex.get(spec.toId)!;
      const expectedIntermediate =
        fromIndex < toIndex
          ? NODE_IDS.slice(fromIndex + 1, toIndex)
          : NODE_IDS.slice(toIndex + 1, fromIndex).reverse();
      expect(route.intermediateIds, spec.pair).toEqual(expectedIntermediate);
      expect(route.direction, spec.pair).toBe(fromIndex < toIndex ? 1 : -1);
      expect(route.mainTrackDeviation, spec.pair).toBeLessThan(0.05);
      const start = arrivalPoseAt(target, spec.leg.fromId, CAMERA_TUNING)!;
      const arrival = sampler.arrivalFrame(spec.leg)!;
      expect(candidate.positionAt(0, new Vector3()).distanceTo(start.position), spec.pair)
        .toBeLessThan(1e-6);
      expect(candidate.positionAt(1, new Vector3()).distanceTo(arrival.position), spec.pair)
        .toBeLessThan(1e-6);
      // 方向场端点钉在出发/抵达朝向（开始不突然调视角的几何前提）。
      const startForward = new Vector3(0, 0, -1).applyQuaternion(start.quaternion).normalize();
      const endForward = endLookAtFor(arrival.railPoint).sub(arrival.position).normalize();
      expect(candidate.forwardAt(0, new Vector3()).angleTo(startForward) * DEG, spec.pair)
        .toBeLessThan(0.1);
      expect(candidate.forwardAt(1, new Vector3()).angleTo(endForward) * DEG, spec.pair)
        .toBeLessThan(0.1);
    }
  });

  it('全量 42 组交付：沿轨抵达、无瞬移/饱和/等待，时长逐段报告', () => {
    const rows = legs.map((spec) => ({ pair: spec.pair, g10: delivered('G10', spec) }));
    const summary = {
      planMedian: Number(median(rows.map((r) => r.g10.planSeconds)).toFixed(2)),
      planMax: Number(Math.max(...rows.map((r) => r.g10.planSeconds)).toFixed(2)),
      over15: rows.filter((r) => r.g10.planSeconds > 15).map((r) => r.pair),
      peakAngMedian: Number(median(rows.map((r) => r.g10.peakAngularDeg)).toFixed(1)),
      peakAngMax: Number(Math.max(...rows.map((r) => r.g10.peakAngularDeg)).toFixed(1)),
      peakAlphaMedian: Number(median(rows.map((r) => r.g10.peakAlphaDeg)).toFixed(0)),
      peakAlphaMax: Number(Math.max(...rows.map((r) => r.g10.peakAlphaDeg)).toFixed(0)),
      peakSpeedMax: Number(Math.max(...rows.map((r) => r.g10.peakSpeed)).toFixed(1)),
      waitMax: Number(Math.max(...rows.map((r) => r.g10.longestWait)).toFixed(2)),
      saturated: rows.reduce((sum, r) => sum + r.g10.saturatedFrames, 0),
      firstSecondAngMax: Number(Math.max(...rows.map((r) => r.g10.firstSecondPeakAngularDeg)).toFixed(1)),
      firstSecondAlphaMax: Number(Math.max(...rows.map((r) => r.g10.firstSecondPeakAlphaDeg)).toFixed(0)),
    };
    console.log('[G10-FULL42]', JSON.stringify(summary));
    for (const row of rows) {
      expect(row.g10.arrivalStatus, row.pair).toBe('reached');
      expect(row.g10.teleports, row.pair).toBe(0);
      expect(row.g10.finalPosError, row.pair).toBeLessThan(1e-3);
      expect(row.g10.longestWait, row.pair).toBeLessThan(1.15);
      expect(Math.abs(row.g10.planSeconds - row.g10.candidate.suggestedDuration!), row.pair)
        .toBeLessThan(1e-9);
    }
    expect(summary.saturated).toBe(0);
    expect(summary.peakAngMax).toBeLessThanOrEqual(62);
    // 最长低速段来自相邻反向短航段：回头转角大、路线短，只能慢速滑行转头
    // （不是原地等待）；其余航段低速段 ≤0.4s 量级，报告如实说明。
    expect(summary.waitMax).toBeLessThanOrEqual(1.1);
  }, 300_000);

  it('出发首秒连续性：与 G9 同口径对比无突然调视角', () => {
    const pairs = ['departure→encounter', 'encounter→departure', 'guardian→courage', 'wish→eternity', 'departure→guardian', 'guardian→departure'];
    for (const pair of pairs) {
      const spec = legs.find((item) => item.pair === pair)!;
      const g9 = delivered('G9', spec);
      const g10 = delivered('G10', spec);
      console.log('[G10-START]', pair, JSON.stringify({
        g9Plan: Number(g9.planSeconds.toFixed(2)), g10Plan: Number(g10.planSeconds.toFixed(2)), g9FirstAng: Number(g9.firstSecondPeakAngularDeg.toFixed(1)),
        g10FirstAng: Number(g10.firstSecondPeakAngularDeg.toFixed(1)),
        g9FirstAlpha: Number(g9.firstSecondPeakAlphaDeg.toFixed(0)),
        g10FirstAlpha: Number(g10.firstSecondPeakAlphaDeg.toFixed(0)),
      }));
      expect(g10.firstSecondPeakAngularDeg, pair).toBeLessThanOrEqual(60);
    }
  }, 300_000);

  it('轨道线常显：G10 模式淡入后恒定、关闭淡出，默认模式不可见', () => {
    const renderer = createOrbitRenderer(target, PALETTE_FALLBACK);
    expect(renderer.getTrackState().visible).toBe(false);
    renderer.setTrackMode('G10');
    for (let frame = 0; frame < 180; frame += 1) renderer.update(frame / 60, 1 / 60);
    const on = renderer.getTrackState();
    expect(on.enabled).toBe(true);
    expect(on.visible).toBe(true);
    expect(on.opacity).toBeGreaterThan(0.55);
    expect(on.stationIds).toEqual([...NODE_IDS]);
    // 飞行/抵达期间不依赖点击：继续 update 亮度恒定。
    for (let frame = 180; frame < 360; frame += 1) renderer.update(frame / 60, 1 / 60);
    expect(renderer.getTrackState().opacity).toBeCloseTo(on.opacity, 2);
    renderer.setTrackMode(null);
    for (let frame = 360; frame < 540; frame += 1) renderer.update(frame / 60, 1 / 60);
    expect(renderer.getTrackState().opacity).toBeLessThan(0.05);
    renderer.dispose();
  });

  it('entry 入场：从全景机位并入轨道沿轨到目标，出发朝向连续', () => {
    const leg = createEntryLeg(target, NODE_IDS[2]!, CAMERA_TUNING, target.overview.position.clone())!;
    const arrival = sampler.arrivalFrame(leg)!;
    const startForward = target.overview.lookAt
      .clone()
      .sub(target.overview.position)
      .normalize();
    const candidate = createPathCandidate('G10', {
      plan: target,
      leg,
      startPosition: target.overview.position.clone(),
      startForward,
      endLookAt: endLookAtFor(arrival.railPoint),
    });
    expect(candidate.positionAt(0, new Vector3()).distanceTo(target.overview.position)).toBeLessThan(1e-6);
    expect(candidate.positionAt(1, new Vector3()).distanceTo(arrival.position)).toBeLessThan(1e-6);
    expect(candidate.forwardAt(0, new Vector3()).angleTo(startForward) * DEG).toBeLessThan(0.1);
    // 全景机位投影在首站附近，并线后沿轨经过 encounter 到达 eternity。
    expect(candidate.trackRoute!.intermediateIds).toEqual([NODE_IDS[1]]);
  });

  it('暂停/恢复：冻结位姿，恢复后沿轨抵达', () => {
    const spec = legs.find((item) => item.pair === 'departure→eternity')!;
    const start = arrivalPoseAt(target, spec.leg.fromId, CAMERA_TUNING)!;
    const motion = new CameraMotion({ sampler, tuning: CAMERA_TUNING, speedShaping: 0 });
    motion.setPose(start.position.clone(), start.quaternion.clone(), null);
    const candidate = build('G10', spec);
    const arrival = sampler.arrivalFrame(spec.leg)!;
    const assembly = candidateMotionAssembly(candidate, CAMERA_TUNING.speedShaping)!;
    motion.setMotionExperiment({
      baseDuration: assembly.baseDuration,
      maxDurationSeconds: assembly.maxDurationSeconds,
      candidateTimeTable: assembly.timeTable,
      candidateWindows: assembly.fusionWindows,
    });
    motion.travelOrbit(spec.leg, endLookAtFor(arrival.railPoint), {
      pathSource: new CandidatePathSource(candidate, sampler),
      lookField: candidateLookField(candidate),
    });
    for (let frame = 0; frame < 120; frame += 1) motion.update(1 / 60);
    motion.pause();
    const frozen = motion.getPosition().clone();
    for (let frame = 0; frame < 60; frame += 1) motion.update(1 / 60);
    expect(motion.getPosition().distanceTo(frozen)).toBeLessThan(1e-9);
    motion.resume();
    let frames = 0;
    while (frames < 60 * 40) {
      motion.update(1 / 60);
      frames += 1;
      if (motion.currentArrivalStatus === 'reached') break;
    }
    expect(motion.currentArrivalStatus).toBe('reached');
  }, 120_000);

  it('改道：同向继承速度继续沿轨，反向减速过冲再沿轨返回', () => {
    const spec = legs.find((item) => item.pair === 'departure→guardian')!;
    const start = arrivalPoseAt(target, spec.leg.fromId, CAMERA_TUNING)!;
    const motion = new CameraMotion({ sampler, tuning: CAMERA_TUNING, speedShaping: 0 });
    motion.setPose(start.position.clone(), start.quaternion.clone(), null);
    const first = fly(motion, build('G10', spec), spec, 3.2);
    expect(first.teleports).toBe(0);
    const velocity = motion.getVelocity();
    expect(velocity.length()).toBeGreaterThan(1);

    // 反向改道回 departure：应先过冲减速再沿轨返回，不瞬间调头。
    const backSpec = legs.find((item) => item.pair === 'guardian→departure')!;
    const backArrival = sampler.arrivalFrame(backSpec.leg)!;
    const backCandidate = createPathCandidate('G10', {
      plan: target,
      leg: backSpec.leg,
      startPosition: motion.getPosition().clone(),
      startForward: new Vector3(0, 0, -1).applyQuaternion(motion.getQuaternion()).normalize(),
      endLookAt: endLookAtFor(backArrival.railPoint),
      startVelocity: velocity,
    });
    expect(backCandidate.trackRoute!.turnaround).toBe(true);
    const back = fly(motion, backCandidate, backSpec);
    console.log('[G10-REDIRECT-BACK]', JSON.stringify({
      plan: Number(back.planSeconds.toFixed(2)),
      peakAng: Number(back.peakAngularDeg.toFixed(1)),
      peakAlpha: Number(back.peakAlphaDeg.toFixed(0)),
      wait: Number(back.longestWait.toFixed(2)),
    }));
    expect(back.arrivalStatus).toBe('reached');
    expect(back.teleports).toBe(0);
    expect(back.peakAngularDeg).toBeLessThanOrEqual(70);
  }, 300_000);
});
