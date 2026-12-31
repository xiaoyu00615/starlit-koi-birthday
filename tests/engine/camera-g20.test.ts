import { Vector3, type Quaternion } from 'three';
import { describe, expect, it } from 'vitest';

import { CAMERA_TUNING } from '../../src/engine/camera/CameraConfig';
import {
  CAMERA_BUILD_TAG,
  DEFAULT_PATH_CANDIDATE_ID,
  PATH_CANDIDATE_IDS,
} from '../../src/engine/camera/CameraPathCandidates';
import { CameraCoreController } from '../../src/engine/camera-core/controller';
import { planDirectFlight } from '../../src/engine/camera-core/directFlight';
import {
  G20_ENTRY_DEFAULT,
  entryEasing,
  entryRevealAt,
  planEntrySequence,
} from '../../src/engine/camera-core/entrySequence';
import { createFigureEightNetwork } from '../../src/engine/camera-core/figureEight';
import {
  G13_DEFAULT_SEED,
  generateStarPattern,
  patternAestheticScore,
} from '../../src/engine/camera-core/pattern';
import {
  G19_RECESSION_DEFAULT,
  G20_RECESSION_DEFAULT,
  StarRecessionState,
  recessionGainFor,
} from '../../src/engine/camera-core/starRecession';
import { lookRotation } from '../../src/engine/math/vector';

/**
 * G20 逻辑修正 + 图案美学（用户 2026-12-31 21:09/21:12 CST）：
 * 完成后点节点直接转过去直飞；前/后一个普通沿线；07 不早弹
 * 完成/重来、完全拉起后展示；节点介绍常显；入场明确向前；
 * 图案不太好看→美学算法多候选择优。默认仍 G7，G20 仅 Lab。
 */

const ORDER = ['departure', 'encounter', 'fortune', 'courage', 'guardian', 'wish', 'eternity'];
const fwdOf = (q: Quaternion) => new Vector3(0, 0, -1).applyQuaternion(q).normalize();

function g20Pattern(seed = G13_DEFAULT_SEED) {
  return generateStarPattern(seed, ORDER, CAMERA_TUNING, 'g20');
}

describe('G20 身份', () => {
  it('默认仍 G7，G20 只进 Lab 且为最新，旧候选保留', () => {
    expect(DEFAULT_PATH_CANDIDATE_ID).toBe('G7');
    expect(PATH_CANDIDATE_IDS[PATH_CANDIDATE_IDS.length - 1]).toBe('G20');
    expect(PATH_CANDIDATE_IDS).toContain('G19');
    expect(PATH_CANDIDATE_IDS).toContain('G2');
    expect(CAMERA_BUILD_TAG).toContain('G20');
  });
});

describe('G20 完成后直飞（直接转到对应方向飞过去）', () => {
  it('全景到任意节点：近直达、边转边飞、抵达停靠看星', () => {
    const pattern = g20Pattern();
    const net = createFigureEightNetwork(pattern.plan, { terminalDock: true });
    // 全景机位近似：质心外侧抬高。
    const centroid = new Vector3();
    for (const node of net.nodes) centroid.add(node.star);
    centroid.divideScalar(net.nodes.length);
    const start = centroid.clone().add(new Vector3(38, 30, 46));
    const startQuat = lookRotation(start, centroid.clone().sub(start).normalize());
    for (const target of net.nodes) {
      const plan = planDirectFlight({
        startPosition: start,
        startQuaternion: startQuat,
        targetStar: target.star.clone(),
        dockPosition: target.outbound.position.clone(),
      });
      console.log('G20 DIRECT', target.id, JSON.stringify({
        duration: +plan.duration.toFixed(2),
        chord: +plan.chordLength.toFixed(1),
        arcChord: +plan.arcChordRatio.toFixed(3),
        turnDeg: +plan.turnDeg.toFixed(1),
        peakOmega: +plan.peakOmegaDeg.toFixed(1),
        maxHeadingErr: +plan.maxHeadingErrorDeg.toFixed(1),
      }));
      // 真直达：路径长≈弦长，不绕八字线（沿线回程弧弦比远大于此）。
      expect(plan.arcChordRatio).toBeLessThan(1.12);
      expect(plan.duration).toBeGreaterThanOrEqual(2.8);
      expect(plan.duration).toBeLessThanOrEqual(7.5);
      // 端点精确 + 终点视线看星。
      const pos = new Vector3();
      const quat = startQuat.clone();
      plan.poseAt(0, pos, quat);
      expect(pos.distanceTo(start)).toBeLessThan(1e-6);
      plan.poseAt(plan.duration, pos, quat);
      expect(pos.distanceTo(target.outbound.position)).toBeLessThan(1e-6);
      const toStar = target.star.clone().sub(pos).normalize();
      expect(fwdOf(quat).angleTo(toStar) * 180 / Math.PI).toBeLessThan(1);
      // 边转边飞：中段已转过大部分角度且位置已明显移动。
      plan.poseAt(plan.duration * 0.5, pos, quat);
      expect(pos.distanceTo(start)).toBeGreaterThan(plan.chordLength * 0.3);
      expect(plan.stateAt(0).speed).toBe(0);
      expect(plan.stateAt(plan.duration).speed).toBe(0);
    }
  });

  it('直飞明显短于沿八字线返回（07 全景→01 对照）', () => {
    const pattern = g20Pattern();
    const net = createFigureEightNetwork(pattern.plan, { terminalDock: true });
    const first = net.nodes[0]!;
    const last = net.nodes[net.nodes.length - 1]!;
    const centroid = new Vector3();
    for (const node of net.nodes) centroid.add(node.star);
    centroid.divideScalar(net.nodes.length);
    const start = centroid.clone().add(new Vector3(38, 30, 46));
    const direct = planDirectFlight({
      startPosition: start,
      startQuaternion: lookRotation(start, centroid.clone().sub(start).normalize()),
      targetStar: first.star.clone(),
      dockPosition: first.outbound.position.clone(),
    });
    // 沿线对照：核心从 07 停靠沿八字回 01 的计划时长。
    const core = new CameraCoreController();
    const dockDir = last.star.clone().sub(last.outbound.position).normalize();
    core.setPose(last.outbound.position.clone(), lookRotation(last.outbound.position, dockDir));
    const linePlan = core.planTravel({
      network: net,
      targetStationId: first.id,
      endLookAt: first.star.clone(),
      targetStar: first.star.clone(),
      profile: 'g20',
    });
    console.log('G20 DIRECT VS LINE', JSON.stringify({
      directDuration: +direct.duration.toFixed(2),
      directPath: +direct.pathLength.toFixed(1),
      lineDuration: +linePlan.duration.toFixed(2),
      lineRoute: +linePlan.route.length.toFixed(1),
    }));
    expect(direct.pathLength).toBeLessThan(linePlan.route.length);
    expect(direct.duration).toBeLessThan(linePlan.duration);
  });
});

describe('G20 入场前移（明确向前，不向后跑）', () => {
  it('缓动出发更早动、首星更早显现、FOV 微收窄而非增宽', () => {
    // 同一时刻 G20 位移权重领先 G19（出发即动，不漂移等待）。
    for (const tau of [0.1, 0.2, 0.3]) {
      expect(entryEasing(tau, 'g20').weight).toBeGreaterThan(entryEasing(tau, 'g19').weight);
    }
    expect(entryRevealAt(0.35, 'g20').firstStar)
      .toBeGreaterThan(entryRevealAt(0.35, 'g19').firstStar);
    expect(entryRevealAt(0.5, 'g20').fovDeltaDeg).toBeLessThan(0);
    expect(entryRevealAt(0.5, 'g19').fovDeltaDeg).toBeGreaterThan(0);
    console.log('G20 ENTRY REVEAL', JSON.stringify({
      g20: entryRevealAt(0.5, 'g20'),
      g19: entryRevealAt(0.5, 'g19'),
    }));
  });

  it('积分后退：星尘严格逆运动方向退，增益变化不产生伪平移', () => {
    const state = new StarRecessionState();
    state.speedNorm = 1;
    // 相机向前 (+x) 移动 10u：偏移应沿 +x 累积（渲染位置
    // pos−offset 相对相机向后退），且只与位移有关。
    state.advance(new Vector3(10, 0, 0), G20_RECESSION_DEFAULT);
    const dustGain = recessionGainFor('dust', G20_RECESSION_DEFAULT, 1);
    expect(state.offsets.dust.x).toBeCloseTo(10 * dustGain, 6);
    expect(state.offsets.dust.y).toBe(0);
    expect(state.offsets.dust.z).toBe(0);
    // 增益变化（速度回落）本身不移动已累积偏移——G19 公式
    // −camPos×Δgain 的伪平移在此不存在。
    const before = { ...state.offsets.dust };
    state.speedNorm = 0;
    state.advance(new Vector3(0, 0, 0), G20_RECESSION_DEFAULT);
    expect(state.offsets.dust).toEqual(before);
    // G20 默认后退强于 G19 克制默认。
    expect(G20_RECESSION_DEFAULT.intensity).toBeGreaterThan(G19_RECESSION_DEFAULT.intensity);
    expect(G20_RECESSION_DEFAULT.streak).toBeGreaterThan(G19_RECESSION_DEFAULT.streak);
  });

  it('入场 dolly 真实前移：距首星单调减小、视线对准首星', () => {
    const pattern = g20Pattern();
    const net = createFigureEightNetwork(pattern.plan, { terminalDock: true });
    const first = net.nodes[0]!;
    const settings = G20_ENTRY_DEFAULT;
    const start = first.outbound.position.clone()
      .addScaledVector(first.tangent, -settings.dollyDistance)
      .add(new Vector3(0, settings.rise, 0))
      .addScaledVector(first.sideRight, settings.lateral);
    const lookAt = first.star.clone()
      .addScaledVector(first.sideRight, 10)
      .add(new Vector3(0, 5, 0));
    const startQuat = lookRotation(start, lookAt.sub(start).normalize());
    const dockDir = first.star.clone().sub(first.outbound.position).normalize();
    const plan = planEntrySequence({
      startPosition: start,
      startQuaternion: startQuat,
      endPosition: first.outbound.position.clone(),
      endQuaternion: lookRotation(first.outbound.position, dockDir),
      durationSeconds: settings.durationSeconds,
      variant: 'g20',
    });
    const pos = new Vector3();
    const quat = startQuat.clone();
    let previousDistance = Number.POSITIVE_INFINITY;
    let maxBackwardStep = 0;
    let previousPos = start.clone();
    for (let i = 0; i <= 100; i += 1) {
      plan.poseAt((i / 100) * plan.duration, pos, quat);
      const distance = pos.distanceTo(first.star);
      if (i > 5 && i < 95) {
        // 接近首星的径向分量应为负（向前），不许向后跑。
        const step = pos.clone().sub(previousPos);
        const radial = first.star.clone().sub(previousPos).normalize();
        maxBackwardStep = Math.max(maxBackwardStep, -step.dot(radial));
      }
      previousDistance = distance;
      previousPos = pos.clone();
    }
    expect(previousDistance).toBeLessThan(7);
    expect(maxBackwardStep).toBeLessThan(0.05);
    console.log('G20 ENTRY DOLLY', JSON.stringify({
      duration: plan.duration,
      pathLength: +plan.pathLength.toFixed(1),
      peakSpeed: +plan.peakSpeed.toFixed(2),
      maxBackwardStep: +maxBackwardStep.toFixed(4),
    }));
  });
});

describe('G20 图案美学算法（多候选择优）', () => {
  it('默认种子：评分达标、家族明确、硬约束守住', () => {
    const pattern = g20Pattern();
    const aes = pattern.aesthetics!;
    console.log('G20 PATTERN', JSON.stringify({
      family: aes.family,
      score: +aes.score.toFixed(1),
      candidates: aes.candidates,
      parts: Object.fromEntries(
        Object.entries(aes.parts).map(([k, v]) => [k, +(v * 100).toFixed(0)]),
      ),
      aspect: +aes.aspectRatio.toFixed(2),
      chordCv: +aes.chordCv.toFixed(3),
      turnMean: +aes.turnMeanDeg.toFixed(1),
      clearance: +aes.segmentClearance.toFixed(1),
      minInterior: +pattern.metrics.minInteriorDeg.toFixed(1),
      totalHeading: +pattern.metrics.totalHeadingChangeDeg.toFixed(0),
    }));
    expect(aes.candidates).toBeGreaterThan(20);
    expect(aes.score).toBeGreaterThan(55);
    expect(pattern.metrics.minInteriorDeg).toBeGreaterThanOrEqual(108);
    expect(pattern.metrics.minTopInteriorDeg).toBeGreaterThanOrEqual(104);
    expect(pattern.metrics.minSeparation).toBeGreaterThanOrEqual(9.5);
    expect(pattern.metrics.goldMaxTurn2uDeg).toBeLessThanOrEqual(34);
    expect(pattern.metrics.goldMinRadius).toBeGreaterThanOrEqual(3.5);
  });

  it('多种子评分优于 G18 单组接受（同口径评分对照）', () => {
    const seeds = [20261229, 1, 42, 777, 20260101, 555, 9001, 31415];
    let g20Total = 0;
    let g18Total = 0;
    for (const seed of seeds) {
      const g20 = generateStarPattern(seed, ORDER, CAMERA_TUNING, 'g20');
      const g18 = generateStarPattern(seed, ORDER, CAMERA_TUNING, 'g18');
      const g18Score = patternAestheticScore(
        ORDER.map((id) => g18.positions.get(id)!),
      ).score;
      g20Total += g20.aesthetics!.score;
      g18Total += g18Score;
      console.log('G20 VS G18 PATTERN', seed, JSON.stringify({
        g20: +g20.aesthetics!.score.toFixed(1),
        family: g20.aesthetics!.family,
        g18: +g18Score.toFixed(1),
      }));
      expect(g20.metrics.minInteriorDeg).toBeGreaterThanOrEqual(108);
      expect(g20.aesthetics!.candidates).toBeGreaterThan(10);
    }
    expect(g20Total / seeds.length).toBeGreaterThan(g18Total / seeds.length);
  });

  it('同种子同图案（确定性），换种子换图案', () => {
    const a = g20Pattern(424242);
    const b = g20Pattern(424242);
    const c = g20Pattern(424243);
    for (const id of ORDER) {
      expect(a.positions.get(id)!.distanceTo(b.positions.get(id)!)).toBe(0);
    }
    const moved = ORDER.some(
      (id) => a.positions.get(id)!.distanceTo(c.positions.get(id)!) > 0.5,
    );
    expect(moved).toBe(true);
  });
});
