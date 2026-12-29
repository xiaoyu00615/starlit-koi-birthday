import { Vector3, type Quaternion } from 'three';
import { describe, expect, it } from 'vitest';

import { CAMERA_TUNING } from '../../src/engine/camera/CameraConfig';
import { endLookAtFor } from '../../src/engine/camera/CameraLegTrace';
import { CameraMotion } from '../../src/engine/camera/CameraMotion';
import {
  candidateMotionAssembly,
  createPathCandidate,
  DEFAULT_PATH_CANDIDATE_ID,
  type CameraPathCandidate,
} from '../../src/engine/camera/CameraPathCandidates';
import { CandidatePathSource, candidateLookField } from '../../src/engine/camera/MotionPathSource';
import { lookRotation } from '../../src/engine/math/vector';
import { createG10Track } from '../../src/engine/orbit/G10Track';
import { createG11Track } from '../../src/engine/orbit/G11Track';
import { createOrbitRenderer } from '../../src/engine/orbit/OrbitRenderer';
import { createEntryLeg } from '../../src/engine/orbit/OrbitPlan';
import { OrbitSampler } from '../../src/engine/orbit/OrbitSampler';
import { measureTrackBending } from '../../src/engine/orbit/TrackBending';
import { PALETTE_FALLBACK } from '../../src/engine/starfield/StarfieldConfig';
import { buildLegs, plan, NODE_IDS } from './red-harness';

/**
 * G11 · 少弯折轨道候选（Lab 实验，正式默认仍 G7）。
 *
 * 鱼玖看 G10 轨道图后反馈线路来回弯折太强会抄近道。G11 把轨道几何
 * 本身重构为大外圈缓弯闭环包络七星：停靠点 = 轨道上离星最近点，
 * 双向同一停靠点，沿较短弧行进。守的契约：
 * 1. 弯折量化显著低于 G10（总曲率/反转次数/曲率峰值/最小半径/贴近距离）；
 * 2. 42 组停靠到停靠：较短弧、中间停靠点顺序、贴轨、端点精确、双向同停靠；
 * 3. 全量交付：抵达、无瞬移/饱和/等待，相邻反向不再慢速转头；
 * 4. 常显（未点击/飞行/抵达）、切走淡出、默认 G7 视觉不变；
 * 5. entry 并线、暂停/恢复、改道继承速度（同向/反向过冲/刹不住过冲）。
 */

const target = plan();
const legs = buildLegs(target);
const sampler = new OrbitSampler(target, CAMERA_TUNING);
const track = createG11Track(target, CAMERA_TUNING);
const DEG = 180 / Math.PI;

function stationOf(id: string) {
  return track.stations.find((station) => station.id === id)!;
}

/** G11 停靠位姿：停在停靠点、看向星辰（构图落点与产品同口径）。 */
function dockPose(id: string): { position: Vector3; quaternion: Quaternion; forward: Vector3 } {
  const station = stationOf(id);
  const lookAt = endLookAtFor(station.star);
  const forward = lookAt.clone().sub(station.position).normalize();
  return {
    position: station.position.clone(),
    quaternion: lookRotation(station.position, forward),
    forward,
  };
}

function buildG11(spec: (typeof legs)[number]): CameraPathCandidate {
  const start = dockPose(spec.fromId);
  const arrival = sampler.arrivalFrame(spec.leg)!;
  return createPathCandidate('G11', {
    plan: target,
    leg: spec.leg,
    startPosition: start.position.clone(),
    startForward: start.forward.clone(),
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
    arrivalOverride: candidate.arrivalOverride
      ? {
          position: candidate.arrivalOverride.position.clone(),
          travelDirection: candidate.arrivalOverride.travelDirection.clone(),
        }
      : undefined,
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
  let maxDeviation = 0;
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
    omegas.push((prevQuat.angleTo(quat) * DEG) / dt);
    if (omegas[omegas.length - 1]! > 90) saturatedFrames += 1;
    maxDeviation = Math.max(maxDeviation, track.project(pos).distance);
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
  return {
    candidate,
    planSeconds,
    arrivalStatus: motion.currentArrivalStatus,
    peakSpeed,
    peakAngularDeg: Math.max(...omegas, 0),
    peakAlphaDeg: Math.max(...alphas, 0),
    firstSecondPeakAngularDeg: Math.max(...omegas.slice(0, 60), 0),
    firstSecondPeakAlphaDeg: Math.max(...alphas.slice(0, 58), 0),
    teleports,
    saturatedFrames,
    longestWait,
    maxDeviation,
    finalPosError: motion.getPosition().distanceTo(stationOf(spec.toId).position),
  };
}

function delivered(spec: (typeof legs)[number]) {
  const start = dockPose(spec.fromId);
  const motion = new CameraMotion({ sampler, tuning: CAMERA_TUNING, speedShaping: 0 });
  motion.setPose(start.position.clone(), start.quaternion.clone(), null);
  return fly(motion, buildG11(spec), spec);
}

const median = (xs: number[]) => xs.slice().sort((a, b) => a - b)[Math.floor(xs.length / 2)]!;

describe('G11 少弯折轨道候选（实验，默认仍 G7）', () => {
  it('默认仍是 G7；闭环包络七星、停靠点双向一致、弯折量化显著低于 G10', () => {
    expect(DEFAULT_PATH_CANDIDATE_ID).toBe('G7');
    const g10 = createG10Track(target, CAMERA_TUNING);
    const g10Bending = measureTrackBending(g10.points, false);
    const g11Bending = track.bending;
    console.log('[G11-BENDING]', JSON.stringify({
      g10: {
        length: Number(g10Bending.totalLength.toFixed(1)),
        totalCurvature: Number(g10Bending.totalCurvature.toFixed(2)),
        peak: Number(g10Bending.peakCurvature.toFixed(3)),
        peakMean: Number(g10Bending.curvaturePeakMean.toFixed(2)),
        minRadius: Number(g10Bending.minTurnRadius.toFixed(1)),
        reversals: g10Bending.directionReversals,
        minNonadjacent: Number(g10Bending.minNonadjacentDistance.toFixed(2)),
        selfIntersections: g10Bending.selfIntersections,
      },
      g11: {
        length: Number(g11Bending.totalLength.toFixed(1)),
        totalCurvature: Number(g11Bending.totalCurvature.toFixed(2)),
        peak: Number(g11Bending.peakCurvature.toFixed(3)),
        peakMean: Number(g11Bending.curvaturePeakMean.toFixed(2)),
        minRadius: Number(g11Bending.minTurnRadius.toFixed(1)),
        reversals: g11Bending.directionReversals,
        minNonadjacent: Number(g11Bending.minNonadjacentDistance.toFixed(2)),
        selfIntersections: g11Bending.selfIntersections,
      },
      shape: track.shape,
      loopOrder: track.loopOrderIds,
      docks: track.stations.map((s) => ({ id: s.id, s: Number(s.s.toFixed(1)), dock: Number(s.dockDistance.toFixed(2)) })),
    }));
    // 弯折显著减少（同口径量测，见 TrackBending 定义）。
    expect(g11Bending.totalCurvature).toBeLessThan(g10Bending.totalCurvature * 0.6);
    expect(g11Bending.totalCurvature).toBeLessThan(Math.PI * 2 * 1.08);
    expect(g11Bending.directionReversals).toBe(0);
    expect(g10Bending.directionReversals).toBeGreaterThanOrEqual(4);
    expect(g11Bending.peakCurvature).toBeLessThan(g10Bending.peakCurvature * 0.4);
    expect(g11Bending.curvaturePeakMean).toBeLessThan(g10Bending.curvaturePeakMean);
    expect(g11Bending.minTurnRadius).toBeGreaterThan(g10Bending.minTurnRadius * 2.5);
    expect(g11Bending.minNonadjacentDistance).toBeGreaterThan(g10Bending.minNonadjacentDistance * 3);
    expect(g11Bending.selfIntersections).toBe(0);
    // 停靠点严格在轨道上、停靠距离与产品 7.2u 同量级。
    for (const station of track.stations) {
      expect(track.pointAt(station.s, new Vector3()).distanceTo(station.position)).toBeLessThan(1e-6);
      expect(track.project(station.position).distance).toBeLessThan(0.01);
      expect(station.dockDistance).toBeGreaterThan(6);
      expect(station.dockDistance).toBeLessThan(11.5);
    }
    expect(track.loopOrderIds.slice().sort()).toEqual([...NODE_IDS].sort());
    // 座位偏移与 G10 同口径。
    const mid = Math.floor(track.points.length / 2);
    expect(track.points[mid]!.distanceTo(track.railLeft[mid]!)).toBeCloseTo(
      Math.hypot(track.seatHeight, track.railHalfGauge),
      6,
    );
  });

  it('42 组沿较短弧路线：中间停靠点顺序正确、贴轨、双向同停靠点、端点精确', () => {
    for (const spec of legs) {
      const candidate = buildG11(spec);
      const route = candidate.trackRoute!;
      const from = stationOf(spec.fromId);
      const to = stationOf(spec.toId);
      const delta = track.shortestDelta(from.s, to.s);
      expect(route.direction, spec.pair).toBe(delta >= 0 ? 1 : -1);
      expect(route.arcDistance!, spec.pair).toBeCloseTo(Math.abs(delta), 6);
      expect(route.arcDistance!, spec.pair).toBeLessThanOrEqual(track.totalLength / 2 + 1e-9);
      // 中间停靠点 = 较短弧上顺序经过的停靠点（独立复算）。
      const expected = track.stations
        .filter((station) => station.id !== spec.fromId && station.id !== spec.toId)
        .map((station) => ({ id: station.id, rep: from.s + track.shortestDelta(from.s, station.s) }))
        .filter(({ rep }) =>
          delta >= 0 ? rep > from.s + 0.05 && rep < from.s + delta - 0.05
                     : rep < from.s - 0.05 && rep > from.s + delta + 0.05)
        .sort((a, b) => (delta >= 0 ? a.rep - b.rep : b.rep - a.rep))
        .map((station) => station.id);
      expect(route.intermediateIds, spec.pair).toEqual(expected);
      expect(route.mainTrackDeviation, spec.pair).toBeLessThan(0.05);
      expect(route.maxTrackDeviation, spec.pair).toBeLessThan(0.05);
      // 双向同一停靠点：终点恒为目标停靠点（与来向无关）。
      expect(candidate.positionAt(1, new Vector3()).distanceTo(to.position), spec.pair)
        .toBeLessThan(1e-6);
      expect(candidate.positionAt(0, new Vector3()).distanceTo(from.position), spec.pair)
        .toBeLessThan(1e-6);
      expect(candidate.arrivalOverride!.position.distanceTo(to.position), spec.pair)
        .toBeLessThan(1e-6);
      const startForward = dockPose(spec.fromId).forward;
      const arrival = sampler.arrivalFrame(spec.leg)!;
      const endForward = endLookAtFor(arrival.railPoint).sub(to.position).normalize();
      expect(candidate.forwardAt(0, new Vector3()).angleTo(startForward) * DEG, spec.pair)
        .toBeLessThan(0.1);
      expect(candidate.forwardAt(1, new Vector3()).angleTo(endForward) * DEG, spec.pair)
        .toBeLessThan(0.1);
    }
    // 返回沿同一段弧走回：A→B 与 B→A 弧长相等、方向相反。
    for (const spec of legs) {
      const back = legs.find((item) => item.fromId === spec.toId && item.toId === spec.fromId)!;
      expect(buildG11(spec).trackRoute!.arcDistance!).toBeCloseTo(
        buildG11(back).trackRoute!.arcDistance!,
        6,
      );
      expect(buildG11(spec).trackRoute!.direction).toBe(-buildG11(back).trackRoute!.direction);
    }
  });

  it('全量 42 组交付：沿轨抵达停靠点、无瞬移/饱和/等待，逐段报告', () => {
    const rows = legs.map((spec) => ({ pair: spec.pair, spec, g11: delivered(spec) }));
    const summary = {
      planMedian: Number(median(rows.map((r) => r.g11.planSeconds)).toFixed(2)),
      planMax: Number(Math.max(...rows.map((r) => r.g11.planSeconds)).toFixed(2)),
      planMin: Number(Math.min(...rows.map((r) => r.g11.planSeconds)).toFixed(2)),
      peakAngMedian: Number(median(rows.map((r) => r.g11.peakAngularDeg)).toFixed(1)),
      peakAngMax: Number(Math.max(...rows.map((r) => r.g11.peakAngularDeg)).toFixed(1)),
      peakAlphaMedian: Number(median(rows.map((r) => r.g11.peakAlphaDeg)).toFixed(0)),
      peakAlphaMax: Number(Math.max(...rows.map((r) => r.g11.peakAlphaDeg)).toFixed(0)),
      peakSpeedMax: Number(Math.max(...rows.map((r) => r.g11.peakSpeed)).toFixed(1)),
      waitMax: Number(Math.max(...rows.map((r) => r.g11.longestWait)).toFixed(2)),
      deviationMax: Number(Math.max(...rows.map((r) => r.g11.maxDeviation)).toFixed(3)),
      saturated: rows.reduce((sum, r) => sum + r.g11.saturatedFrames, 0),
      firstSecondAngMax: Number(Math.max(...rows.map((r) => r.g11.firstSecondPeakAngularDeg)).toFixed(1)),
      firstSecondAlphaMax: Number(Math.max(...rows.map((r) => r.g11.firstSecondPeakAlphaDeg)).toFixed(0)),
    };
    console.log('[G11-FULL42]', JSON.stringify(summary));
    for (const row of rows) {
      console.log('[G11-LEG]', row.pair, JSON.stringify({
        arc: Number(row.g11.candidate.trackRoute!.arcDistance!.toFixed(1)),
        dir: row.g11.candidate.trackRoute!.direction,
        mid: row.g11.candidate.trackRoute!.intermediateIds,
        plan: Number(row.g11.planSeconds.toFixed(2)),
        peakSpeed: Number(row.g11.peakSpeed.toFixed(1)),
        peakAng: Number(row.g11.peakAngularDeg.toFixed(1)),
        peakAlpha: Number(row.g11.peakAlphaDeg.toFixed(0)),
        wait: Number(row.g11.longestWait.toFixed(2)),
        dev: Number(row.g11.maxDeviation.toFixed(3)),
      }));
      expect(row.g11.arrivalStatus, row.pair).toBe('reached');
      expect(row.g11.teleports, row.pair).toBe(0);
      expect(row.g11.finalPosError, row.pair).toBeLessThan(1e-3);
      expect(row.g11.maxDeviation, row.pair).toBeLessThan(0.05);
    }
    expect(summary.saturated).toBe(0);
    expect(summary.peakAngMax).toBeLessThanOrEqual(62);
    expect(summary.waitMax).toBeLessThanOrEqual(0.45);
  }, 300_000);

  it('相邻反向短航段不再慢速转头（对比 G10 guardian→courage 9.53s）', () => {
    const pairs = ['guardian→courage', 'courage→guardian', 'wish→eternity', 'encounter→departure', 'fortune→courage'];
    for (const pair of pairs) {
      const spec = legs.find((item) => item.pair === pair)!;
      const result = delivered(spec);
      console.log('[G11-ADJ]', pair, JSON.stringify({
        arc: Number(result.candidate.trackRoute!.arcDistance!.toFixed(1)),
        plan: Number(result.planSeconds.toFixed(2)),
        peakSpeed: Number(result.peakSpeed.toFixed(1)),
        peakAng: Number(result.peakAngularDeg.toFixed(1)),
        wait: Number(result.longestWait.toFixed(2)),
      }));
      expect(result.arrivalStatus).toBe('reached');
      expect(result.longestWait).toBeLessThanOrEqual(0.45);
    }
  }, 300_000);

  it('轨道线常显：G11 淡入后恒定、切 G10 交叉淡变、关闭淡出，默认不可见', () => {
    const renderer = createOrbitRenderer(target, PALETTE_FALLBACK);
    expect(renderer.getTrackState().visible).toBe(false);
    expect(renderer.getTrackState().mode).toBeNull();
    renderer.setTrackMode('G11');
    for (let frame = 0; frame < 180; frame += 1) renderer.update(frame / 60, 1 / 60);
    const on = renderer.getTrackState();
    expect(on.enabled).toBe(true);
    expect(on.mode).toBe('G11');
    expect(on.visible).toBe(true);
    expect(on.opacity).toBeGreaterThan(0.55);
    expect(on.stationIds).toEqual([...track.loopOrderIds]);
    for (let frame = 180; frame < 360; frame += 1) renderer.update(frame / 60, 1 / 60);
    expect(renderer.getTrackState().opacity).toBeCloseTo(on.opacity, 2);
    renderer.setTrackMode('G10');
    for (let frame = 360; frame < 540; frame += 1) renderer.update(frame / 60, 1 / 60);
    expect(renderer.getTrackState().mode).toBe('G10');
    expect(renderer.getTrackState().opacity).toBeGreaterThan(0.55);
    renderer.setTrackMode(null);
    for (let frame = 540; frame < 720; frame += 1) renderer.update(frame / 60, 1 / 60);
    expect(renderer.getTrackState().opacity).toBeLessThan(0.05);
    expect(renderer.getTrackState().visible).toBe(false);
    renderer.dispose();
  });

  it('entry 入场：从全景机位并入闭环沿较短弧到目标停靠点，出发朝向连续', () => {
    const leg = createEntryLeg(target, NODE_IDS[2]!, CAMERA_TUNING, target.overview.position.clone())!;
    const arrival = sampler.arrivalFrame(leg)!;
    const startForward = target.overview.lookAt.clone().sub(target.overview.position).normalize();
    const candidate = createPathCandidate('G11', {
      plan: target,
      leg,
      startPosition: target.overview.position.clone(),
      startForward,
      endLookAt: endLookAtFor(arrival.railPoint),
    });
    expect(candidate.positionAt(0, new Vector3()).distanceTo(target.overview.position)).toBeLessThan(1e-6);
    expect(candidate.positionAt(1, new Vector3()).distanceTo(stationOf(NODE_IDS[2]!).position)).toBeLessThan(1e-6);
    expect(candidate.forwardAt(0, new Vector3()).angleTo(startForward) * DEG).toBeLessThan(0.1);
    console.log('[G11-ENTRY]', JSON.stringify({
      intermediate: candidate.trackRoute!.intermediateIds,
      arc: Number(candidate.trackRoute!.arcDistance!.toFixed(1)),
      maxDev: Number(candidate.trackRoute!.maxTrackDeviation.toFixed(2)),
      plan: Number(candidate.suggestedDuration!.toFixed(2)),
    }));
  });

  it('从产品停靠位切入 G11：并线汇入轨道后贴轨抵达停靠点', () => {
    // 中途从 G7/G10 切到 G11 时镜头停在产品停靠位（轨道外），
    // 并线段偏离如实量测，主轨段贴轨。
    for (const pair of ['departure→guardian', 'wish→fortune', 'guardian→courage']) {
      const spec = legs.find((item) => item.pair === pair)!;
      const stance = target.stances.get(spec.fromId)!;
      const arrival = sampler.arrivalFrame(spec.leg)!;
      const candidate = createPathCandidate('G11', {
        plan: target,
        leg: spec.leg,
        startPosition: stance.position.clone(),
        startForward: stance.lookAt.clone().sub(stance.position).normalize(),
        endLookAt: endLookAtFor(arrival.railPoint),
      });
      console.log('[G11-MERGE]', pair, JSON.stringify({
        startDistToTrack: Number(track.project(stance.position).distance.toFixed(2)),
        maxDev: Number(candidate.trackRoute!.maxTrackDeviation.toFixed(2)),
        mainDev: Number(candidate.trackRoute!.mainTrackDeviation.toFixed(3)),
        plan: Number(candidate.suggestedDuration!.toFixed(2)),
      }));
      expect(candidate.trackRoute!.mainTrackDeviation).toBeLessThan(0.05);
      expect(candidate.positionAt(1, new Vector3()).distanceTo(stationOf(spec.toId).position)).toBeLessThan(1e-6);
    }
  });

  it('暂停/恢复：冻结位姿，恢复后沿轨抵达停靠点', () => {
    const spec = legs.find((item) => item.pair === 'departure→eternity')!;
    const start = dockPose(spec.fromId);
    const motion = new CameraMotion({ sampler, tuning: CAMERA_TUNING, speedShaping: 0 });
    motion.setPose(start.position.clone(), start.quaternion.clone(), null);
    const candidate = buildG11(spec);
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
      arrivalOverride: candidate.arrivalOverride
        ? { position: candidate.arrivalOverride.position.clone(), travelDirection: candidate.arrivalOverride.travelDirection.clone() }
        : undefined,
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
    expect(motion.getPosition().distanceTo(stationOf(spec.toId).position)).toBeLessThan(1e-3);
  }, 120_000);

  it('改道：同向继承速度、反向减速过冲沿轨返回，不瞬移不突然调头', () => {
    const spec = legs.find((item) => item.pair === 'departure→guardian')!;
    const start = dockPose(spec.fromId);
    const motion = new CameraMotion({ sampler, tuning: CAMERA_TUNING, speedShaping: 0 });
    motion.setPose(start.position.clone(), start.quaternion.clone(), null);
    const first = fly(motion, buildG11(spec), spec, 3.2);
    expect(first.teleports).toBe(0);
    const velocity = motion.getVelocity();
    expect(velocity.length()).toBeGreaterThan(1);

    const backSpec = legs.find((item) => item.pair === 'guardian→departure')!;
    const backArrival = sampler.arrivalFrame(backSpec.leg)!;
    const backCandidate = createPathCandidate('G11', {
      plan: target,
      leg: backSpec.leg,
      startPosition: motion.getPosition().clone(),
      startForward: new Vector3(0, 0, -1).applyQuaternion(motion.getQuaternion()).normalize(),
      endLookAt: endLookAtFor(backArrival.railPoint),
      startVelocity: velocity,
    });
    console.log('[G11-REDIRECT]', JSON.stringify({
      turnaround: backCandidate.trackRoute!.turnaround,
      arc: Number(backCandidate.trackRoute!.arcDistance!.toFixed(1)),
      plan: Number(backCandidate.suggestedDuration!.toFixed(2)),
    }));
    const back = fly(motion, backCandidate, backSpec);
    console.log('[G11-REDIRECT-BACK]', JSON.stringify({
      plan: Number(back.planSeconds.toFixed(2)),
      peakAng: Number(back.peakAngularDeg.toFixed(1)),
      peakAlpha: Number(back.peakAlphaDeg.toFixed(0)),
      wait: Number(back.longestWait.toFixed(2)),
      dev: Number(back.maxDeviation.toFixed(3)),
    }));
    expect(back.arrivalStatus).toBe('reached');
    expect(back.teleports).toBe(0);
    expect(back.peakAngularDeg).toBeLessThanOrEqual(70);
    expect(back.maxDeviation).toBeLessThan(0.05);
  }, 300_000);
});
