import { Vector3, type Quaternion } from 'three';
import { describe, expect, it } from 'vitest';

import { CAMERA_TUNING } from '../../src/engine/camera/CameraConfig';
import {
  CAMERA_BUILD_TAG,
  DEFAULT_PATH_CANDIDATE_ID,
  PATH_CANDIDATE_IDS,
} from '../../src/engine/camera/CameraPathCandidates';
import { CameraCoreController } from '../../src/engine/camera-core/controller';
import {
  G19_ENTRY_DEFAULT,
  entryEasing,
  entryRevealAt,
  normalizeEntrySettings,
  planEntrySequence,
} from '../../src/engine/camera-core/entrySequence';
import { createFigureEightNetwork } from '../../src/engine/camera-core/figureEight';
import { measureSmoothness, type PoseSample } from '../../src/engine/camera-core/measure';
import { G13_DEFAULT_SEED, generateStarPattern } from '../../src/engine/camera-core/pattern';
import {
  G19_RECESSION_DEFAULT,
  RECESSION_LAYER_GAIN,
  RECESSION_LAYER_WRAP,
  RECESSION_LIMITS,
  StarRecessionState,
  normalizeRecessionSettings,
  recessionGainFor,
  recessionSpeedNorm,
  recessionStreakFor,
} from '../../src/engine/camera-core/starRecession';
import { lookRotation } from '../../src/engine/math/vector';
import {
  createJourneyState,
  journeyReducer,
} from '../../src/features/journey/state/journey-machine';

/**
 * G19 空星空入场正式测试（用户 2026-12-30 23:08 CST）：
 * 开始没有完整展示、是空星空；点击开始向前移动相机镜头，
 * 第一个节点渐渐进入视野到达第一个节点，时间可以长一些、
 * 要有设计感；星星向后退的穿梭感暂时不用全开，底层提前
 * 实现可调。
 *
 * G19：空星空入场（七星/主线隐藏）+ 约 8.4s 真实 dolly-in
 * （cubic-bezier 变速、边飞边转、文案淡出、FOV 呼吸、首星
 * 渐亮渐大、主线逐段生长）+ 星空后退底层（四层视差增益+
 * 速度拖尾+wrap 回收，默认克制）。G18 星旋/终点真抵达/
 * 回程前视/贝塞尔变速/八字回程保留，默认仍 G7。
 */

const ORDER = ['departure', 'encounter', 'fortune', 'courage', 'guardian', 'wish', 'eternity'];
const fwdOf = (q: Quaternion) => new Vector3(0, 0, -1).applyQuaternion(q).normalize();

function defaultNetwork() {
  const pattern = generateStarPattern(G13_DEFAULT_SEED, ORDER, CAMERA_TUNING, 'g18');
  return { pattern, net: createFigureEightNetwork(pattern.plan, { terminalDock: true }) };
}

/** 与 StarfieldStage.g19EntryPose 同公式。 */
function entryPose() {
  const { net } = defaultNetwork();
  const first = net.nodes[0]!;
  const settings = G19_ENTRY_DEFAULT;
  const position = first.outbound.position.clone()
    .addScaledVector(first.tangent, -settings.dollyDistance)
    .add(new Vector3(0, settings.rise, 0))
    .addScaledVector(first.sideRight, settings.lateral);
  const lookAt = first.star.clone()
    .addScaledVector(first.sideRight, 10)
    .add(new Vector3(0, 5, 0));
  return {
    net,
    first,
    position,
    quaternion: lookRotation(position, lookAt.sub(position).normalize()),
  };
}

describe('G19 身份与入场逻辑', () => {
  it('默认仍 G7，G19 只进 Lab 且为最新，旧候选保留', () => {
    expect(DEFAULT_PATH_CANDIDATE_ID).toBe('G7');
    expect(PATH_CANDIDATE_IDS[PATH_CANDIDATE_IDS.length - 1]).toBe('G19');
    expect(PATH_CANDIDATE_IDS).toContain('G18');
    expect(PATH_CANDIDATE_IDS).toContain('G2');
    expect(CAMERA_BUILD_TAG).toContain('G19');
  });

  it('入场：idle 未访问，begin 只去第一颗星；重开回 idle', () => {
    let state = createJourneyState(20261230);
    expect(state.phase).toBe('idle');
    expect(state.visited).toEqual([]);
    state = journeyReducer(state, { type: 'begin' });
    expect(state.focusId).toBe('departure');
    state = journeyReducer(state, { type: 'restart', seed: 20261230 });
    expect(state.phase).toBe('idle');
    expect(state.visited).toEqual([]);
    state = journeyReducer(state, { type: 'begin' });
    expect(state.focusId).toBe('departure');
  });

  it('入场时长默认 8.4s 且夹在 6–9s 可调范围', () => {
    expect(G19_ENTRY_DEFAULT.durationSeconds).toBeGreaterThanOrEqual(6);
    expect(G19_ENTRY_DEFAULT.durationSeconds).toBeLessThanOrEqual(9);
    expect(normalizeEntrySettings({ durationSeconds: 3 }).durationSeconds).toBe(6);
    expect(normalizeEntrySettings({ durationSeconds: 20 }).durationSeconds).toBe(9);
    expect(normalizeEntrySettings({ durationSeconds: 8.4 }).durationSeconds).toBeCloseTo(8.4);
  });
});

describe('G19 入场 dolly（真实前移 + 贝塞尔变速 + 首星渐入）', () => {
  it('cubic-bezier 缓动：端点速度为零、单调、中段达峰', () => {
    expect(entryEasing(0)).toEqual({ weight: 0, derivative: 0 });
    expect(entryEasing(1).weight).toBe(1);
    expect(entryEasing(1).derivative).toBe(0);
    let previous = 0;
    let peak = 0;
    let peakTau = 0;
    for (let i = 0; i <= 200; i += 1) {
      const tau = i / 200;
      const { weight, derivative } = entryEasing(tau);
      expect(weight).toBeGreaterThanOrEqual(previous - 1e-9);
      previous = weight;
      if (derivative > peak) { peak = derivative; peakTau = tau; }
    }
    console.log('G19 EASING', JSON.stringify({
      peakRatio: +peak.toFixed(2),
      peakTau: +peakTau.toFixed(2),
      weightAtHalf: +entryEasing(0.5).weight.toFixed(3),
    }));
    expect(peak).toBeGreaterThan(1.4);
    expect(peak).toBeLessThan(2.4);
    expect(peakTau).toBeGreaterThan(0.3);
    expect(peakTau).toBeLessThan(0.75);
  });

  it('显现编排：首星暗到亮、主线只长首段、文案先淡出、FOV 呼吸封顶', () => {
    const start = entryRevealAt(0);
    const mid = entryRevealAt(0.5);
    const end = entryRevealAt(1);
    console.log('G19 REVEAL', JSON.stringify({ start, mid, end }));
    expect(start.firstStar).toBe(0);
    expect(start.line).toBe(0);
    expect(start.copyFade).toBe(1);
    expect(mid.firstStar).toBeGreaterThan(0.15);
    expect(mid.firstStar).toBeLessThan(0.95);
    expect(mid.copyFade).toBe(0);
    expect(end.firstStar).toBe(1);
    expect(end.line).toBeCloseTo(1 / 6, 6);
    expect(end.fovDeltaDeg).toBeCloseTo(0, 9);
    let maxFov = 0;
    for (let i = 0; i <= 100; i += 1) {
      maxFov = Math.max(maxFov, entryRevealAt(i / 100).fovDeltaDeg);
    }
    expect(maxFov).toBeLessThanOrEqual(3.5);
    expect(maxFov).toBeGreaterThan(2);
  });

  it('空星空机位 → 01 停靠：真实平移约 46u、7.6s、无瞬移、首星渐近', () => {
    const { first, position, quaternion } = entryPose();
    const dock = first.outbound.position.clone();
    const dockDirection = first.star.clone().sub(dock).normalize();
    const plan = planEntrySequence({
      startPosition: position,
      startQuaternion: quaternion,
      endPosition: dock,
      endQuaternion: lookRotation(dock, dockDirection),
      durationSeconds: G19_ENTRY_DEFAULT.durationSeconds,
    });
    const core = new CameraCoreController();
    core.setPose(position, quaternion);
    const secs = core.travelEntry(plan);
    const samples: PoseSample[] = [{
      t: 0, position: core.getPosition(), quaternion: core.getQuaternion(),
    }];
    const distToStar: number[] = [core.getPosition().distanceTo(first.star)];
    const lookAngleToStar: number[] = [
      (fwdOf(core.getQuaternion()).angleTo(
        first.star.clone().sub(core.getPosition()).normalize(),
      ) * 180) / Math.PI,
    ];
    let t = 0;
    let arrived = false;
    let maxStep = 0;
    let prev = core.getPosition();
    for (let i = 0; i < 60 * 20; i += 1) {
      const frame = core.update(1 / 60);
      t += 1 / 60;
      const pos = core.getPosition();
      maxStep = Math.max(maxStep, pos.distanceTo(prev));
      prev = pos;
      samples.push({ t, position: pos, quaternion: core.getQuaternion() });
      distToStar.push(pos.distanceTo(first.star));
      lookAngleToStar.push(
        (fwdOf(core.getQuaternion()).angleTo(
          first.star.clone().sub(pos).normalize(),
        ) * 180) / Math.PI,
      );
      if (frame.arrived) { arrived = true; break; }
    }
    const metrics = measureSmoothness(samples, secs);
    const midIndex = Math.floor(distToStar.length / 2);
    console.log('G19 ENTRY DOLLY', JSON.stringify({
      secs: +secs.toFixed(2),
      pathLength: +plan.pathLength.toFixed(1),
      displacement: +position.distanceTo(dock).toFixed(1),
      peakSpeed: +plan.peakSpeed.toFixed(2),
      peakOmegaDeg: +plan.peakOmegaDeg.toFixed(1),
      distStart: +distToStar[0]!.toFixed(1),
      distMid: +distToStar[midIndex]!.toFixed(1),
      distEnd: +distToStar[distToStar.length - 1]!.toFixed(2),
      lookAngleStart: +lookAngleToStar[0]!.toFixed(1),
      lookAngleEnd: +lookAngleToStar[lookAngleToStar.length - 1]!.toFixed(2),
      maxStep: +maxStep.toFixed(3),
      omega: +metrics.peakOmegaDeg.toFixed(1),
      alpha: +metrics.peakAlphaDeg.toFixed(1),
      accel: +metrics.peakAccel.toFixed(2),
      jerk: +metrics.peakJerk.toFixed(2),
      firstFrameSpeed: +metrics.firstFrameSpeed.toFixed(3),
      endError: +core.getPosition().distanceTo(dock).toFixed(4),
    }));
    expect(arrived).toBe(true);
    expect(secs).toBeCloseTo(8.4, 6);
    expect(plan.pathLength).toBeGreaterThan(40);
    expect(position.distanceTo(dock)).toBeGreaterThan(40);
    expect(core.getPosition().distanceTo(dock)).toBeLessThan(0.01);
    expect(maxStep).toBeLessThan(0.45);
    // 首星由远到近、视线由偏离到对准（渐渐进入视野中心）。
    expect(distToStar[0]!).toBeGreaterThan(42);
    expect(distToStar[midIndex]!).toBeLessThan(distToStar[0]! * 0.75);
    expect(distToStar[distToStar.length - 1]!).toBeLessThan(7);
    expect(lookAngleToStar[0]!).toBeGreaterThan(7);
    expect(lookAngleToStar[lookAngleToStar.length - 1]!).toBeLessThan(1);
    // 出发即动但不冲刺：首帧速度近零、峰值速度克制。
    expect(metrics.firstFrameSpeed).toBeLessThanOrEqual(0.05);
    expect(plan.peakSpeed).toBeLessThan(14);
    expect(metrics.peakOmegaDeg).toBeLessThan(20);
  }, 60000);
});

describe('G19 星空后退底层（分层视差 + 速度拖尾，默认克制）', () => {
  it('默认克制：强度 0.35，近层增益 > 中层 > 亮层 > 远层', () => {
    expect(G19_RECESSION_DEFAULT.intensity).toBeLessThanOrEqual(0.4);
    const gains = (['far', 'bright', 'mid', 'dust'] as const)
      .map((layer) => recessionGainFor(layer, G19_RECESSION_DEFAULT, 1));
    console.log('G19 RECESSION GAINS', JSON.stringify({
      gains: gains.map((g) => +g.toFixed(3)),
      layerBase: RECESSION_LAYER_GAIN,
      wrap: RECESSION_LAYER_WRAP,
    }));
    expect(gains[3]!).toBeGreaterThan(gains[2]!);
    expect(gains[2]!).toBeGreaterThan(gains[1]!);
    expect(gains[1]!).toBeGreaterThan(gains[0]!);
    expect(gains[0]!).toBeLessThan(0.05);
    expect(RECESSION_LAYER_WRAP.dust).toBeGreaterThan(0);
    expect(RECESSION_LAYER_WRAP.mid).toBeGreaterThan(0);
    expect(RECESSION_LAYER_WRAP.far).toBe(0);
  });

  it('速度驱动：静止保留静态视差、达峰满格、拖尾只在飞行时出现且封顶', () => {
    const still = recessionGainFor('dust', G19_RECESSION_DEFAULT, 0);
    const fast = recessionGainFor('dust', G19_RECESSION_DEFAULT, 1);
    expect(still).toBeGreaterThan(0);
    expect(fast).toBeGreaterThan(still * 2);
    expect(recessionStreakFor('dust', G19_RECESSION_DEFAULT, 0)).toBe(0);
    const streak = recessionStreakFor('dust', G19_RECESSION_DEFAULT, 1);
    expect(streak).toBeGreaterThan(0);
    expect(streak).toBeLessThanOrEqual(RECESSION_LIMITS.maxStreak);
    const full = normalizeRecessionSettings({ intensity: 1, streak: 1 });
    expect(recessionStreakFor('dust', full, 1))
      .toBeLessThanOrEqual(RECESSION_LIMITS.maxStreak);
    expect(recessionSpeedNorm(0)).toBe(0);
    expect(recessionSpeedNorm(RECESSION_LIMITS.speedReference)).toBeCloseTo(1, 6);
  });

  it('关闭即全零（旧星空行为），强度夹在 0–1，阻尼状态暂停冻结', () => {
    const off = normalizeRecessionSettings({ enabled: false, intensity: 5, streak: -1 });
    expect(off.intensity).toBe(1);
    expect(off.streak).toBe(0);
    expect(recessionGainFor('dust', off, 1)).toBe(0);
    expect(recessionStreakFor('dust', off, 1)).toBe(0);
    const state = new StarRecessionState();
    for (let i = 0; i < 30; i += 1) state.update(1 / 60, 9, true);
    const risen = state.speedNorm;
    expect(risen).toBeGreaterThan(0.3);
    state.update(0, 0, false);
    expect(state.speedNorm).toBe(risen);
    for (let i = 0; i < 120; i += 1) state.update(1 / 60, 0, false);
    expect(state.speedNorm).toBeLessThan(risen * 0.2);
  });
});

describe('G19 正式飞行与 G18 同口径（保留项）', () => {
  it('07→01 八字回程：车道/时长/前视与 G18 一致，终点真抵达保留', () => {
    const { net } = defaultNetwork();
    const fly = (profile: 'g18' | 'g19') => {
      const from = net.nodeById(ORDER[6]!).outbound;
      const target = net.nodeById(ORDER[0]!);
      const core = new CameraCoreController();
      core.setPose(from.position.clone(), lookRotation(from.position, from.lookDirection.clone()));
      const secs = core.travelTo({
        network: net,
        targetStationId: ORDER[0]!,
        endLookAt: target.star.clone(),
        targetStar: target.star.clone(),
        profile,
        bezierShape: {},
      });
      return { secs, lane: core.currentRoute!.lane, peak: core.currentPlan!.peakSpeed };
    };
    const g18 = fly('g18');
    const g19 = fly('g19');
    console.log('G19 RETURN SAME AS G18', JSON.stringify({ g18, g19 }));
    expect(g19.lane).toBe('return');
    expect(g19.secs).toBeCloseTo(g18.secs, 6);
    expect(g19.peak).toBeCloseTo(g18.peak, 6);
    // 终点近停靠保留（07 距星约 3.4u）。
    expect(net.nodeById(ORDER[6]!).outbound.dockDistance).toBeLessThan(3.8);
    expect(net.terminalDock).toBe(true);
  }, 60000);
});
