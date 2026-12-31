import type { Vector3 } from 'three';
import { describe, expect, it } from 'vitest';

import { CAMERA_TUNING } from '../../src/engine/camera/CameraConfig';
import { endLookAtFor } from '../../src/engine/camera/CameraLegTrace';
import {
  CAMERA_BUILD_TAG,
  DEFAULT_PATH_CANDIDATE_ID,
  PATH_CANDIDATE_IDS,
} from '../../src/engine/camera/CameraPathCandidates';
import { CameraCoreController } from '../../src/engine/camera-core/controller';
import {
  createFigureEightNetwork,
  type FigureEightMetrics,
} from '../../src/engine/camera-core/figureEight';
import {
  coverageNdc,
  fitOverviewPose,
  overviewDirectionFor,
} from '../../src/engine/camera-core/freeflight';
import { measureSmoothness, median, type PoseSample } from '../../src/engine/camera-core/measure';
import { G13_DEFAULT_SEED, generateStarPattern } from '../../src/engine/camera-core/pattern';
import { lookRotation } from '../../src/engine/math/vector';

/**
 * G16 八字回程正式测试（用户 2026-12-30：「不要外部的圈……
 * 就按八字回程做」）。
 *
 * 验收口径：唯一主线 = 连接 01–07 的节点路线脊线（穿七星、
 * 无外圈）；去程沿路线一侧、终点交叉到对面车道回程、起点再
 * 交叉接回；反向点击在星处交叉换道沿线返回；无尖角（G15
 * 图案硬约束 + 脊线 C2 样条）；边飞边转/出发即动/近短时；
 * 终局全景只含脊线+七星。默认仍 G7，G16 只进 Lab。
 */

const ORDER = ['departure', 'encounter', 'fortune', 'courage', 'guardian', 'wish', 'eternity'];

function defaultNetwork() {
  const pattern = generateStarPattern(G13_DEFAULT_SEED, ORDER, CAMERA_TUNING, 'g15');
  return { pattern, net: createFigureEightNetwork(pattern.plan) };
}

describe('G16 身份与几何（无外圈、八字环、交叉）', () => {
  it('默认仍 G7，G16 只进 Lab（G17 后最新为 G17），构建标识可见', () => {
    expect(DEFAULT_PATH_CANDIDATE_ID).toBe('G7');
    expect(PATH_CANDIDATE_IDS[PATH_CANDIDATE_IDS.length - 1]).toBe('G21');
    expect(CAMERA_BUILD_TAG).toContain('G21');
  });

  it('脊线穿七星、无外圈、八字环量化指标达标', () => {
    const { pattern, net } = defaultNetwork();
    const m = net.metrics;
    console.log('G16 METRICS', JSON.stringify(m, (_k, v) => (
      typeof v === 'number' ? +v.toFixed(3) : v
    )));
    // 脊线穿过每颗星（采样点到星最小距离 ~0）。
    for (const id of ORDER) {
      const star = pattern.positions.get(id)!;
      const nearest = Math.min(...net.spinePoints.map((p) => p.distanceTo(star)));
      expect(nearest).toBeLessThan(0.35);
    }
    // 无外圈：主线是开放链（首尾相距远），且每点都贴近某颗星
    // 的路线邻域，不存在包住七星的大环段。
    const first = net.mainLineRenderPoints[0]!;
    const last = net.mainLineRenderPoints[net.mainLineRenderPoints.length - 1]!;
    expect(first.distanceTo(last)).toBeGreaterThan(40);
    expect(m.spineLength).toBeGreaterThan(60);
    expect(m.spineLength).toBeLessThan(90);
    expect(m.spineMinRadius).toBeGreaterThan(10);
    expect(m.spineDeviationFromGold).toBeLessThan(0.5);
    // 八字环：车道间距/自交净空/交叉角/停靠距离。
    expect(m.laneSpacing).toBeGreaterThan(5.2);
    expect(m.selfClearance).toBeGreaterThan(4);
    expect(m.loopMinRadius).toBeGreaterThan(2);
    expect(m.crossingAngleStartDeg).toBeGreaterThan(75);
    expect(m.crossingAngleStartDeg).toBeLessThan(105);
    expect(m.crossingAngleEndDeg).toBeGreaterThan(75);
    expect(m.crossingAngleEndDeg).toBeLessThan(105);
    expect(m.dockDistanceMin).toBeGreaterThan(5);
    expect(m.dockDistanceMax).toBeLessThan(7);
    expect(m.laneSpineDistanceMin).toBeGreaterThan(2.8);
    expect(m.laneSpineDistanceMax).toBeLessThan(3.4);
    // 去/回停靠位分开（相距约车道间距量级）。
    for (const node of net.nodes) {
      expect(node.outbound.position.distanceTo(node.return.position)).toBeGreaterThan(8);
    }
  }, 60000);

  it('多种子八字几何不退化（24 种子）', () => {
    const rows: FigureEightMetrics[] = [];
    for (let seed = 1; seed <= 24; seed += 1) {
      const pattern = generateStarPattern(
        seed * 7919 + 20261229, ORDER, CAMERA_TUNING, 'g15',
      );
      const net = createFigureEightNetwork(pattern.plan);
      rows.push(net.metrics);
      expect(pattern.metrics.minInteriorDeg).toBeGreaterThanOrEqual(128);
    }
    const stat = (pick: (m: (typeof rows)[number]) => number) => {
      const values = rows.map(pick).sort((a, b) => a - b);
      return {
        min: +values[0]!.toFixed(2),
        median: +values[Math.floor(values.length / 2)]!.toFixed(2),
        max: +values[values.length - 1]!.toFixed(2),
      };
    };
    console.log('G16 SEEDS24', JSON.stringify({
      spineMinRadius: stat((m) => m.spineMinRadius),
      loopMinRadius: stat((m) => m.loopMinRadius),
      selfClearance: stat((m) => m.selfClearance),
      laneSpacing: stat((m) => m.laneSpacing),
      dockDistanceMax: stat((m) => m.dockDistanceMax),
      crossingStart: stat((m) => m.crossingAngleStartDeg),
      loopLength: stat((m) => m.loopLength),
    }));
    expect(stat((m) => m.spineMinRadius).min).toBeGreaterThan(6);
    expect(stat((m) => m.loopMinRadius).min).toBeGreaterThan(1.8);
    expect(stat((m) => m.selfClearance).min).toBeGreaterThan(3.5);
    expect(stat((m) => m.laneSpacing).min).toBeGreaterThan(5);
  }, 300000);
});

function flyLegs(fromSide: 'outbound' | 'return') {
  const { net } = defaultNetwork();
  const rows: Array<{
    leg: string;
    from: number;
    to: number;
    lane: string;
    length: number;
    duration: number;
    omega: number;
    alpha: number;
    accel: number;
    jerk: number;
    wait: number;
    first: number;
    firstOmega: number;
    arrived: boolean;
    endError: number;
  }> = [];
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
        profile: 'g16',
      });
      const route = core.currentRoute!;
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
        lane: route.lane,
        length: route.length,
        duration: secs,
        omega: metrics.peakOmegaDeg,
        alpha: metrics.peakAlphaDeg,
        accel: metrics.peakAccel,
        jerk: metrics.peakJerk,
        wait: metrics.midWait,
        first: metrics.firstFrameSpeed,
        firstOmega: metrics.firstFrameOmegaDeg,
        arrived,
        endError: core.getPosition().distanceTo(route.targetPosition),
      });
    }
  }
  return rows;
}

describe('G16 42 航段（去程出发 + 回程出发）', () => {
  it('全部抵达、边飞边转、出发即动、近短时、无等待', () => {
    for (const side of ['outbound', 'return'] as const) {
      const rows = flyLegs(side);
      const durations = rows.map((r) => r.duration);
      console.log(`G16 42LEGS ${side}`, JSON.stringify({
        durationMedian: +median(durations).toFixed(2),
        durationMax: +Math.max(...durations).toFixed(2),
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
      expect(Math.max(...durations)).toBeLessThan(15);
      // 相邻去程近距离短时（不等待不冲刺）；相邻反向经交叉换道
      // 沿线返回（不绕大半圈，时长有界）。
      const adjacentForward = rows.filter((r) => r.to === r.from + 1);
      const adjacentReverse = rows.filter((r) => r.from === r.to + 1);
      if (side === 'outbound') {
        expect(Math.max(...adjacentForward.map((r) => r.duration))).toBeLessThan(4);
        expect(Math.max(...adjacentReverse.map((r) => r.duration))).toBeLessThan(10);
        expect(adjacentReverse.every((r) => r.lane === 'return')).toBe(true);
      } else {
        expect(Math.max(...adjacentReverse.map((r) => r.duration))).toBeLessThan(4);
        expect(Math.max(...adjacentForward.map((r) => r.duration))).toBeLessThan(10);
      }
    }
  }, 300000);

  it('暂停/恢复与中途改道连续（无瞬移）', () => {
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
      profile: 'g16',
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
    // 中途改道回 fortune（反向，交叉换道沿线返回）。
    core.travelTo({
      network: net,
      targetStationId: 'fortune',
      endLookAt: endLookAtFor(net.nodeById('fortune').star),
      targetStar: net.nodeById('fortune').star.clone(),
      profile: 'g16',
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

  it('入场并线到 01 去程停靠位', () => {
    const { pattern, net } = defaultNetwork();
    const overview = pattern.plan.overview;
    const core = new CameraCoreController();
    const direction = overview.lookAt.clone().sub(overview.position).normalize();
    core.setPose(overview.position.clone(), lookRotation(overview.position, direction));
    const secs = core.travelTo({
      network: net,
      targetStationId: 'departure',
      endLookAt: endLookAtFor(net.nodeById('departure').star),
      targetStar: net.nodeById('departure').star.clone(),
      profile: 'g16',
    });
    let arrived = false;
    for (let i = 0; i < 60 * 30; i += 1) {
      if (core.update(1 / 60).arrived) { arrived = true; break; }
    }
    console.log('G16 ENTRY duration', secs.toFixed(2));
    expect(arrived).toBe(true);
    expect(core.getPosition().distanceTo(net.nodeById('departure').outbound.position))
      .toBeLessThan(0.01);
  }, 120000);
});

describe('G16 终局构图（只含脊线+七星）', () => {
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
      console.log('G16 FINALE aspect', aspect.toFixed(2), JSON.stringify({
        allInside: coverage.allInside,
        widthRatio: +coverage.widthRatio.toFixed(3),
        heightRatio: +coverage.heightRatio.toFixed(3),
        camY: +pose.position.y.toFixed(1),
      }));
      expect(coverage.allInside).toBe(true);
      if (aspect >= 1) expect(coverage.widthRatio).toBeGreaterThan(0.8);
      else expect(coverage.heightRatio).toBeGreaterThan(0.8);
    }
  }, 60000);
});
