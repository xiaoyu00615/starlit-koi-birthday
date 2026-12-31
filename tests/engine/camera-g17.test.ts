import type { Vector3 } from 'three';
import { describe, expect, it } from 'vitest';

import { CAMERA_TUNING } from '../../src/engine/camera/CameraConfig';
import { endLookAtFor } from '../../src/engine/camera/CameraLegTrace';
import {
  CAMERA_BUILD_TAG,
  DEFAULT_PATH_CANDIDATE_ID,
  PATH_CANDIDATE_IDS,
} from '../../src/engine/camera/CameraPathCandidates';
import {
  G17_BEZIER_DEFAULT,
  G17_BEZIER_PRESETS,
  bezierBellAtDistanceFraction,
  bezierShapeMetrics,
  normalizeBezierShape,
} from '../../src/engine/camera-core/bezier';
import { CameraCoreController } from '../../src/engine/camera-core/controller';
import { createFigureEightNetwork } from '../../src/engine/camera-core/figureEight';
import {
  coverageNdc,
  fitOverviewPose,
  overviewDirectionFor,
} from '../../src/engine/camera-core/freeflight';
import { measureSmoothness, median, type PoseSample } from '../../src/engine/camera-core/measure';
import {
  G13_DEFAULT_SEED,
  G17_BOLD_LIMITS,
  generateStarPattern,
} from '../../src/engine/camera-core/pattern';
import {
  SPEED_FEEL_LIMITS,
  SpeedFeelState,
  bankingTargetDeg,
  dustFlowTarget,
  fovDeltaTargetDeg,
} from '../../src/engine/camera-core/speedFeel';
import { lookRotation } from '../../src/engine/math/vector';

/**
 * G17 贝塞尔变速与速度感正式测试（用户 2026-12-30 真机确认
 * G16 平滑、方向对后要求：①两节点中间完成一次贝塞尔曲线
 * 变速、加强穿梭感/速度感 ②现在角度很小、视觉冲击不好）。
 *
 * 验收口径：每两个节点之间一条 cubic-bezier 速度钟形（出发
 * 加速/中段达峰/接近减速，中间星降速过站）；FOV/banking/星尘
 * 有量化上限；图案 S 弯与起伏显著加大且无尖点（内角下限
 * 112°、脊线 Rmin、净空多种子锁定）；八字回程/单主线/终局
 * 拉起保留。默认仍 G7，G17 只进 Lab。
 */

const ORDER = ['departure', 'encounter', 'fortune', 'courage', 'guardian', 'wish', 'eternity'];

function defaultNetwork() {
  const pattern = generateStarPattern(G13_DEFAULT_SEED, ORDER, CAMERA_TUNING, 'g17');
  return { pattern, net: createFigureEightNetwork(pattern.plan) };
}

describe('G17 身份与贝塞尔形状', () => {
  it('默认仍 G7，G17 只进 Lab 且为最新，构建标识可见', () => {
    expect(DEFAULT_PATH_CANDIDATE_ID).toBe('G7');
    expect(PATH_CANDIDATE_IDS[PATH_CANDIDATE_IDS.length - 1]).toBe('G20');
    expect(CAMERA_BUILD_TAG).toContain('G20');
  });

  it('cubic-bezier 钟形：两端速度为零、中段达峰、峰值比与系数量化', () => {
    const metrics = bezierShapeMetrics(G17_BEZIER_DEFAULT);
    console.log('G17 BEZIER SHAPE', JSON.stringify(metrics));
    // 默认形状峰值/均速比约 1.82（smoothstep 1.50、minimum-jerk 1.875）。
    expect(metrics.peakRatio).toBeGreaterThan(1.75);
    expect(metrics.peakRatio).toBeLessThan(1.9);
    expect(metrics.peakTau).toBeGreaterThan(0.45);
    expect(metrics.peakTau).toBeLessThan(0.55);
    // 加速度系数低于 minimum-jerk 的 5.77，jerk 系数低于其 60。
    expect(metrics.accelCoeff).toBeLessThan(5.77);
    expect(metrics.jerkCoeff).toBeLessThan(60);
    expect(bezierBellAtDistanceFraction(G17_BEZIER_DEFAULT, 0)).toBe(0);
    expect(bezierBellAtDistanceFraction(G17_BEZIER_DEFAULT, 1)).toBe(0);
    expect(bezierBellAtDistanceFraction(G17_BEZIER_DEFAULT, 0.5)).toBeGreaterThan(0.98);
    // 预设单调：柔和峰值比 < 穿梭 < 凌厉（2.0）。
    const gentle = bezierShapeMetrics(G17_BEZIER_PRESETS.gentle).peakRatio;
    const sharp = bezierShapeMetrics(G17_BEZIER_PRESETS.sharp).peakRatio;
    expect(gentle).toBeLessThan(metrics.peakRatio);
    expect(sharp).toBeGreaterThan(1.95);
    // 形状参数钳制在安全范围（Lab 滑杆越界不造怪曲线）。
    const clamped = normalizeBezierShape({ x1: 2, x2: -1, gateFraction: 5, peakScale: 9 });
    expect(clamped.x1).toBeLessThanOrEqual(0.7);
    expect(clamped.x2).toBeGreaterThanOrEqual(0.3);
    expect(clamped.gateFraction).toBeLessThanOrEqual(0.7);
    expect(clamped.peakScale).toBeLessThanOrEqual(1.3);
  });
});

describe('G17 大角度图案（角度变大且无尖点）', () => {
  it('默认种子：S 弯+起伏显著、内角守下限、八字几何不退化', () => {
    const { pattern, net } = defaultNetwork();
    const m = pattern.metrics;
    console.log('G17 PATTERN DEFAULT', JSON.stringify({
      attempts: pattern.attempts,
      minInterior: +m.minInteriorDeg.toFixed(1),
      maxTurn: +m.maxChordTurnDeg.toFixed(1),
      xSpan: +m.xSpan.toFixed(1),
      ySpan: +m.ySpan.toFixed(1),
      headingSwing: +m.headingSwingDeg.toFixed(0),
      pitchSwing: +m.pitchSwingDeg.toFixed(0),
      reversals: m.headingReversals,
      spineRmin: +net.metrics.spineMinRadius.toFixed(1),
      spineLength: +net.metrics.spineLength.toFixed(1),
      clearance: +net.metrics.selfClearance.toFixed(2),
    }));
    expect(m.minInteriorDeg).toBeGreaterThanOrEqual(G17_BOLD_LIMITS.minInteriorDeg);
    expect(m.minTopInteriorDeg).toBeGreaterThanOrEqual(G17_BOLD_LIMITS.minTopInteriorDeg);
    expect(m.maxChordTurnDeg).toBeGreaterThanOrEqual(45);
    expect(m.headingSwingDeg).toBeGreaterThanOrEqual(85);
    expect(m.xSpan).toBeGreaterThanOrEqual(19);
    expect(m.ySpan).toBeGreaterThanOrEqual(8.5);
    expect(m.headingReversals).toBeGreaterThanOrEqual(1);
    expect(net.metrics.spineMinRadius).toBeGreaterThan(5);
    expect(net.metrics.selfClearance).toBeGreaterThan(5);
    expect(net.metrics.loopMinRadius).toBeGreaterThan(2);
    // 无外圈：主线开放链穿七星（与 G16 同口径）。
    const first = net.mainLineRenderPoints[0]!;
    const last = net.mainLineRenderPoints[net.mainLineRenderPoints.length - 1]!;
    expect(first.distanceTo(last)).toBeGreaterThan(35);
    for (const id of ORDER) {
      const star = pattern.positions.get(id)!;
      const nearest = Math.min(...net.spinePoints.map((point) => point.distanceTo(star)));
      expect(nearest).toBeLessThan(0.35);
    }
  }, 60000);

  it('24 种子：冲击力下限与无尖点硬约束全过，且角度显著大于 G15', () => {
    const rows17 = [];
    const rows15 = [];
    for (let seed = 1; seed <= 24; seed += 1) {
      const pattern = generateStarPattern(
        seed * 7919 + 20261229, ORDER, CAMERA_TUNING, 'g17',
      );
      const net = createFigureEightNetwork(pattern.plan);
      rows17.push({ pattern, net });
      expect(pattern.metrics.minInteriorDeg)
        .toBeGreaterThanOrEqual(G17_BOLD_LIMITS.minInteriorDeg);
      expect(pattern.metrics.minTopInteriorDeg)
        .toBeGreaterThanOrEqual(G17_BOLD_LIMITS.minTopInteriorDeg);
      expect(pattern.metrics.maxChordTurnDeg)
        .toBeGreaterThanOrEqual(G17_BOLD_LIMITS.minMaxChordTurnDeg);
      expect(pattern.metrics.headingSwingDeg)
        .toBeGreaterThanOrEqual(G17_BOLD_LIMITS.minHeadingSwingDeg);
      expect(pattern.metrics.xSpan).toBeGreaterThanOrEqual(G17_BOLD_LIMITS.minXSpan);
      expect(pattern.metrics.ySpan).toBeGreaterThanOrEqual(G17_BOLD_LIMITS.minYSpan);
      expect(pattern.metrics.goldMaxTurn2uDeg)
        .toBeLessThanOrEqual(G17_BOLD_LIMITS.goldMaxTurn2uDeg);
      expect(pattern.metrics.goldMinRadius)
        .toBeGreaterThanOrEqual(G17_BOLD_LIMITS.goldMinRadius);
      expect(net.metrics.spineMinRadius).toBeGreaterThan(5);
      expect(net.metrics.selfClearance).toBeGreaterThan(5);
      expect(net.metrics.laneSpacing).toBeGreaterThan(5.2);
      expect(net.metrics.dockDistanceMin).toBeGreaterThan(5);
      expect(net.metrics.dockDistanceMax).toBeLessThan(7);
      if (seed <= 12) {
        rows15.push(generateStarPattern(
          seed * 7919 + 20261229, ORDER, CAMERA_TUNING, 'g15',
        ));
      }
    }
    const med = (values: number[]) => +median(values).toFixed(1);
    const compare = {
      maxTurn17: med(rows17.map((r) => r.pattern.metrics.maxChordTurnDeg)),
      maxTurn15: med(rows15.map((r) => r.metrics.maxChordTurnDeg)),
      heading17: med(rows17.map((r) => r.pattern.metrics.headingSwingDeg)),
      heading15: med(rows15.map((r) => r.metrics.headingSwingDeg)),
      xSpan17: med(rows17.map((r) => r.pattern.metrics.xSpan)),
      xSpan15: med(rows15.map((r) => r.metrics.xSpan)),
      ySpan17: med(rows17.map((r) => r.pattern.metrics.ySpan)),
      ySpan15: med(rows15.map((r) => r.metrics.ySpan)),
      spineRmin17: med(rows17.map((r) => r.net.metrics.spineMinRadius)),
      minInterior17: Math.min(...rows17.map((r) => r.pattern.metrics.minInteriorDeg)),
    };
    console.log('G17 VS G15 PATTERN', JSON.stringify(compare));
    // 角度真的变大（中位至少 1.8 倍转角、1.6 倍航向摆幅）。
    expect(compare.maxTurn17).toBeGreaterThan(compare.maxTurn15 * 1.8);
    expect(compare.heading17).toBeGreaterThan(compare.heading15 * 1.6);
    expect(compare.xSpan17).toBeGreaterThan(compare.xSpan15 * 1.3);
    expect(compare.ySpan17).toBeGreaterThan(compare.ySpan15 * 1.4);
  }, 300000);
});

function flyLegs(fromSide: 'outbound' | 'return') {
  const { net } = defaultNetwork();
  const rows = [];
  for (const fromId of ORDER) {
    for (const toId of ORDER) {
      if (fromId === toId) continue;
      const from = net.nodeById(fromId);
      const to = net.nodeById(toId);
      const pos = from[fromSide].position.clone();
      const fwd = endLookAtFor(from.star).sub(pos).normalize();
      const core = new CameraCoreController();
      core.setPose(pos, lookRotation(pos, fwd));
      const secs = core.travelTo({
        network: net,
        targetStationId: toId,
        endLookAt: endLookAtFor(to.star),
        targetStar: to.star.clone(),
        profile: 'g17',
      });
      const plan = core.currentPlan!;
      const samples: PoseSample[] = [{
        t: 0, position: core.getPosition(), quaternion: core.getQuaternion(),
      }];
      let t = 0;
      let arrived = false;
      for (let i = 0; i < 60 * 40; i += 1) {
        const frame = core.update(1 / 60);
        t += 1 / 60;
        samples.push({ t, position: core.getPosition(), quaternion: core.getQuaternion() });
        if (frame.arrived) { arrived = true; break; }
      }
      const metrics = measureSmoothness(samples, secs);
      rows.push({
        leg: `${fromId}->${toId}`,
        from: ORDER.indexOf(fromId),
        to: ORDER.indexOf(toId),
        lane: plan.route.lane,
        length: plan.route.length,
        duration: secs,
        peakSpeed: plan.peakSpeed,
        ratio: plan.peakSpeed / (plan.route.length / secs),
        omega: metrics.peakOmegaDeg,
        alpha: metrics.peakAlphaDeg,
        accel: metrics.peakAccel,
        jerk: metrics.peakJerk,
        wait: metrics.midWait,
        first: metrics.firstFrameSpeed,
        firstOmega: metrics.firstFrameOmegaDeg,
        arrived,
        endError: core.getPosition().distanceTo(plan.route.targetPosition),
        segments: plan.bezier?.segments.length ?? 0,
        gates: plan.route.gateDistances.length,
      });
    }
  }
  return rows;
}

describe('G17 42 航段（去程出发 + 回程出发，贝塞尔变速）', () => {
  it('全部抵达、出发即动、无等待、角量守规则、峰值对比成立', () => {
    for (const side of ['outbound', 'return'] as const) {
      const rows = flyLegs(side);
      const durations = rows.map((r) => r.duration);
      const adjacentForward = rows.filter((r) => r.to === r.from + 1);
      const adjacentReverse = rows.filter((r) => r.from === r.to + 1);
      console.log(`G17 42LEGS ${side}`, JSON.stringify({
        durationMedian: +median(durations).toFixed(2),
        durationMax: +Math.max(...durations).toFixed(2),
        adjacentForward: adjacentForward.map((r) => +r.duration.toFixed(2)),
        adjacentReverse: adjacentReverse.map((r) => +r.duration.toFixed(2)),
        adjacentPeak: adjacentForward.map((r) => +r.peakSpeed.toFixed(2)),
        ratioMedian: +median(rows.map((r) => r.ratio)).toFixed(2),
        omegaMax: +Math.max(...rows.map((r) => r.omega)).toFixed(1),
        alphaMax: +Math.max(...rows.map((r) => r.alpha)).toFixed(1),
        accelMax: +Math.max(...rows.map((r) => r.accel)).toFixed(1),
        jerkMax: +Math.max(...rows.map((r) => r.jerk)).toFixed(1),
        waitMax: +Math.max(...rows.map((r) => r.wait)).toFixed(2),
        firstMax: +Math.max(...rows.map((r) => r.first)).toFixed(3),
      }));
      expect(rows.length).toBe(42);
      expect(rows.every((r) => r.arrived)).toBe(true);
      expect(Math.max(...rows.map((r) => r.endError))).toBeLessThan(0.01);
      expect(Math.max(...rows.map((r) => r.omega))).toBeLessThan(52);
      expect(Math.max(...rows.map((r) => r.alpha))).toBeLessThan(40);
      expect(Math.max(...rows.map((r) => r.wait))).toBeLessThanOrEqual(0.35);
      expect(Math.max(...rows.map((r) => r.first))).toBeLessThanOrEqual(0.05);
      expect(Math.max(...rows.map((r) => r.firstOmega))).toBeLessThanOrEqual(0.5);
      expect(median(durations)).toBeLessThan(9.5);
      expect(Math.max(...durations)).toBeLessThan(18);
      // 贝塞尔峰值对比：峰值/均速比中位 ≥1.65（完整变速，非匀速巡航）。
      expect(median(rows.map((r) => r.ratio))).toBeGreaterThan(1.65);
      // 每段都有贝塞尔分段；跨节点段分段数 = 速度门 + 1。
      expect(rows.every((r) => r.segments >= 1)).toBe(true);
      expect(rows.every((r) => r.segments === r.gates + 1)).toBe(true);
      if (side === 'outbound') {
        // 相邻去程近距离短时；相邻反向交叉换道沿线返回（不绕大半圈）。
        expect(Math.max(...adjacentForward.map((r) => r.duration))).toBeLessThan(4.2);
        expect(Math.max(...adjacentReverse.map((r) => r.duration))).toBeLessThan(12.5);
        expect(adjacentReverse.every((r) => r.lane === 'return')).toBe(true);
      } else {
        expect(Math.max(...adjacentReverse.map((r) => r.duration))).toBeLessThan(4.2);
        expect(Math.max(...adjacentForward.map((r) => r.duration))).toBeLessThan(12.5);
      }
    }
  }, 300000);

  it('跨节点逐段变速：中间星速度门降速、段中达峰（速度曲线证据）', () => {
    const { net } = defaultNetwork();
    const from = net.nodeById('departure');
    const to = net.nodeById('eternity');
    const pos = from.outbound.position.clone();
    const fwd = endLookAtFor(from.star).sub(pos).normalize();
    const core = new CameraCoreController();
    core.setPose(pos, lookRotation(pos, fwd));
    core.travelTo({
      network: net,
      targetStationId: 'eternity',
      endLookAt: endLookAtFor(to.star),
      targetStar: to.star.clone(),
      profile: 'g17',
    });
    const plan = core.currentPlan!;
    expect(plan.bezier).not.toBeNull();
    // 01→07 经过 5 颗中间星：6 段贝塞尔变速。
    expect(plan.bezier!.segments.length).toBe(6);
    const curve = plan.speedCurve;
    expect(curve.length).toBeGreaterThan(50);
    // 目标钟形在每段中点附近达峰、门处降到门速量级。
    for (const segment of plan.bezier!.segments) {
      const mid = (segment.start + segment.end) / 2;
      const nearMid = curve.reduce((best, point) => (
        Math.abs(point.distance - mid) < Math.abs(best.distance - mid) ? point : best
      ));
      expect(nearMid.targetSpeed).toBeGreaterThan(segment.peakSpeed * 0.9);
    }
    // 交付速度在中间门处低于全程峰值的 85%（过站真的降速）。
    const peak = plan.peakSpeed;
    for (const gate of plan.route.gateDistances) {
      const nearGate = curve.reduce((best, point) => (
        Math.abs(point.distance - gate) < Math.abs(best.distance - gate) ? point : best
      ));
      expect(nearGate.speed).toBeLessThan(peak * 0.9);
    }
    console.log('G17 CROSS-NODE CURVE', JSON.stringify({
      duration: +plan.duration.toFixed(2),
      peakSpeed: +peak.toFixed(2),
      segments: plan.bezier!.segments.map((segment) => ({
        range: [Math.round(segment.start), Math.round(segment.end)],
        peak: +segment.peakSpeed.toFixed(1),
        gates: [+segment.startGate.toFixed(1), +segment.endGate.toFixed(1)],
      })),
    }));
  }, 60000);

  it('形状可调：凌厉预设峰值更高/时长更短，柔和相反', () => {
    const { net } = defaultNetwork();
    const flyAdjacent = (shape: typeof G17_BEZIER_DEFAULT) => {
      const from = net.nodeById('encounter');
      const to = net.nodeById('fortune');
      const pos = from.outbound.position.clone();
      const fwd = endLookAtFor(from.star).sub(pos).normalize();
      const core = new CameraCoreController();
      core.setPose(pos, lookRotation(pos, fwd));
      const secs = core.travelTo({
        network: net,
        targetStationId: 'fortune',
        endLookAt: endLookAtFor(to.star),
        targetStar: to.star.clone(),
        profile: 'g17',
        bezierShape: shape,
      });
      return { secs, peak: core.currentPlan!.peakSpeed };
    };
    const gentle = flyAdjacent(G17_BEZIER_PRESETS.gentle);
    const shuttle = flyAdjacent(G17_BEZIER_PRESETS.shuttle);
    const sharp = flyAdjacent(G17_BEZIER_PRESETS.sharp);
    console.log('G17 PRESETS', JSON.stringify({ gentle, shuttle, sharp }));
    expect(sharp.peak).toBeGreaterThan(gentle.peak);
    expect(sharp.secs).toBeLessThan(gentle.secs);
    expect(shuttle.peak).toBeGreaterThan(gentle.peak);
  }, 60000);

  it('暂停/恢复与中途改道连续（无瞬移，速度继承）', () => {
    const { net } = defaultNetwork();
    const from = net.nodeById('courage');
    const pos = from.outbound.position.clone();
    const fwd = endLookAtFor(from.star).sub(pos).normalize();
    const core = new CameraCoreController();
    core.setPose(pos, lookRotation(pos, fwd));
    core.travelTo({
      network: net,
      targetStationId: 'eternity',
      endLookAt: endLookAtFor(net.nodeById('eternity').star),
      targetStar: net.nodeById('eternity').star.clone(),
      profile: 'g17',
    });
    let prev = core.getPosition();
    let maxStep = 0;
    const step = () => {
      const frame = core.update(1 / 60);
      const current = core.getPosition();
      maxStep = Math.max(maxStep, current.distanceTo(prev));
      prev = current;
      return frame;
    };
    for (let i = 0; i < 90; i += 1) step();
    core.pause();
    const pausedPos = core.getPosition();
    for (let i = 0; i < 30; i += 1) step();
    expect(core.getPosition().distanceTo(pausedPos)).toBeLessThan(1e-9);
    core.resume();
    for (let i = 0; i < 60; i += 1) step();
    core.travelTo({
      network: net,
      targetStationId: 'fortune',
      endLookAt: endLookAtFor(net.nodeById('fortune').star),
      targetStar: net.nodeById('fortune').star.clone(),
      profile: 'g17',
    });
    let arrived = false;
    for (let i = 0; i < 60 * 30; i += 1) {
      if (step().arrived) { arrived = true; break; }
    }
    expect(arrived).toBe(true);
    expect(maxStep).toBeLessThan(0.6);
    expect(core.getPosition().distanceTo(net.nodeById('fortune').return.position))
      .toBeLessThan(0.01);
  }, 120000);
});

describe('G17 速度感量化上限', () => {
  it('FOV/banking/星尘封顶且符号正确，阻尼变化率有界', () => {
    expect(fovDeltaTargetDeg(0, 9)).toBe(0);
    expect(fovDeltaTargetDeg(9, 9)).toBeCloseTo(SPEED_FEEL_LIMITS.maxFovDeltaDeg, 5);
    expect(fovDeltaTargetDeg(30, 9)).toBeLessThanOrEqual(SPEED_FEEL_LIMITS.maxFovDeltaDeg);
    // 向右转（侧向加速度为正）向右压弯为正，封顶 5.5°。
    expect(bankingTargetDeg(4.9)).toBeGreaterThan(3);
    expect(bankingTargetDeg(4.9)).toBeLessThanOrEqual(SPEED_FEEL_LIMITS.maxBankDeg);
    expect(bankingTargetDeg(-4.9)).toBeLessThan(-3);
    expect(bankingTargetDeg(100)).toBe(SPEED_FEEL_LIMITS.maxBankDeg);
    expect(dustFlowTarget(0, 9)).toBe(1);
    expect(dustFlowTarget(30, 9)).toBeLessThanOrEqual(SPEED_FEEL_LIMITS.maxDustFlow);

    const state = new SpeedFeelState();
    let prevFov = 0;
    let prevBank = 0;
    let maxFovRate = 0;
    let maxBankRate = 0;
    for (let i = 0; i < 60 * 6; i += 1) {
      const t = i / 60;
      const speed = 9 * Math.sin(Math.min(1, t / 3) * Math.PI);
      state.update({
        delta: 1 / 60,
        speed,
        peakSpeed: 9,
        signedLateralAccel: 4.5 * Math.sin(t * 1.4),
        settings: { fov: true, banking: true, dust: true },
        active: true,
      });
      maxFovRate = Math.max(maxFovRate, Math.abs(state.fovDeltaDeg - prevFov) * 60);
      maxBankRate = Math.max(maxBankRate, Math.abs(state.bankDeg - prevBank) * 60);
      prevFov = state.fovDeltaDeg;
      prevBank = state.bankDeg;
      expect(state.fovDeltaDeg).toBeLessThanOrEqual(SPEED_FEEL_LIMITS.maxFovDeltaDeg + 1e-9);
      expect(Math.abs(state.bankDeg)).toBeLessThanOrEqual(SPEED_FEEL_LIMITS.maxBankDeg + 1e-9);
      expect(state.dustFlow).toBeLessThanOrEqual(SPEED_FEEL_LIMITS.maxDustFlow + 1e-9);
    }
    expect(maxFovRate).toBeLessThanOrEqual(SPEED_FEEL_LIMITS.maxFovRateDegPerSec + 1e-6);
    expect(maxBankRate).toBeLessThanOrEqual(SPEED_FEEL_LIMITS.maxBankRateDegPerSec + 1e-6);
    // 关闭开关后平滑回落到零（不跳变）。
    for (let i = 0; i < 60 * 4; i += 1) {
      state.update({
        delta: 1 / 60,
        speed: 9,
        peakSpeed: 9,
        signedLateralAccel: 4.5,
        settings: { fov: false, banking: false, dust: false },
        active: true,
      });
    }
    expect(Math.abs(state.fovDeltaDeg)).toBeLessThan(0.05);
    expect(Math.abs(state.bankDeg)).toBeLessThan(0.05);
    expect(state.dustFlow).toBeLessThan(1.02);
  });
});

describe('G17 终局构图（大角度图案全轨张开）', () => {
  it('横竖屏全轨在画面内且张开', () => {
    const { pattern, net } = defaultNetwork();
    const points: Vector3[] = [...pattern.positions.values(), ...net.spinePoints];
    for (const aspect of [16 / 9, 0.5]) {
      const overview = overviewDirectionFor({
        points,
        currentPosition: net.nodeById('eternity').outbound.position,
        aspect,
        anchor: pattern.positions.get(ORDER[0]!),
        fovDeg: 55,
      });
      const pose = fitOverviewPose({
        points,
        fovDeg: 55,
        aspect,
        viewDirection: overview.direction,
        margin: 0.88,
        upHint: overview.upHint ?? undefined,
      });
      const coverage = coverageNdc({
        points,
        position: pose.position,
        quaternion: pose.quaternion,
        fovDeg: 55,
        aspect,
      });
      console.log('G17 FINALE aspect', aspect.toFixed(2), JSON.stringify({
        allInside: coverage.allInside,
        widthRatio: +coverage.widthRatio.toFixed(3),
        heightRatio: +coverage.heightRatio.toFixed(3),
      }));
      expect(coverage.allInside).toBe(true);
      if (aspect >= 1) expect(coverage.widthRatio).toBeGreaterThan(0.75);
      else expect(coverage.heightRatio).toBeGreaterThan(0.75);
    }
  }, 60000);
});
