import { Vector3 } from 'three';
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
  coverageNdc,
  fitOverviewPose,
  overviewDirectionFor,
} from '../../src/engine/camera-core/freeflight';
import { measureSmoothness, median, type PoseSample } from '../../src/engine/camera-core/measure';
import {
  G13_DEFAULT_SEED,
  G15_SHARP_FREE_LIMITS,
  generateStarPattern,
  type StarPattern,
} from '../../src/engine/camera-core/pattern';
import { lookRotation } from '../../src/engine/math/vector';

/**
 * G15 无尖角图案正式测试（2026-12-29 用户截图反馈：
 * 「你看这个不对的有尖的地方，这样会很难受，不要有这种小角度的，
 * 然后最后没有拉起来吗，基线不对吗？」截图为 TOP VIEW·G2）。
 *
 * 根因：旧图案 x 逐颗交替左右、z 只退 10.5u，顶点内角中位
 * 66°；金轨穿顶点样条转角集中（2u 窗口中位 77°、最小半径
 * 中位 1.1u）。主线大外圈无尖角（最小半径中位 14.3u）。
 * G15 谐波脊线 + 硬约束拒绝采样，G14 旧图案保留对照。
 */

const ORDER = ['departure', 'encounter', 'fortune', 'courage', 'guardian', 'wish', 'eternity'];

describe('G15 无尖角图案（60 种子硬约束扫描）', () => {
  it('每颗种子都满足内角/金轨转角/曲率/主线半径硬约束', () => {
    const rows: StarPattern['metrics'][] = [];
    for (let seed = 1; seed <= 60; seed += 1) {
      const pattern = generateStarPattern(seed * 7919 + 20261229, ORDER, CAMERA_TUNING, 'g15');
      const m = pattern.metrics;
      rows.push(m);
      expect(m.minInteriorDeg).toBeGreaterThanOrEqual(G15_SHARP_FREE_LIMITS.minInteriorDeg);
      expect(m.minTopInteriorDeg).toBeGreaterThanOrEqual(G15_SHARP_FREE_LIMITS.minTopInteriorDeg);
      expect(m.goldMaxTurn2uDeg).toBeLessThanOrEqual(G15_SHARP_FREE_LIMITS.goldMaxTurn2uDeg);
      expect(m.goldMinRadius).toBeGreaterThanOrEqual(G15_SHARP_FREE_LIMITS.goldMinRadius);
      expect(m.minRadius).toBeGreaterThanOrEqual(G15_SHARP_FREE_LIMITS.mainMinRadius);
      expect(m.minSeparation).toBeGreaterThanOrEqual(G15_SHARP_FREE_LIMITS.minSeparation);
      expect(m.directionReversals).toBe(0);
      expect(m.totalCurvature).toBeLessThanOrEqual(7.4);
      expect(pattern.attempts).toBeLessThanOrEqual(240);
    }
    const stat = (pick: (m: (typeof rows)[number]) => number) => {
      const values = rows.map(pick).sort((a, b) => a - b);
      return { min: +values[0]!.toFixed(2), median: +values[30]!.toFixed(2), max: +values[59]!.toFixed(2) };
    };
    console.log('G15 SHARP 60SEEDS', JSON.stringify({
      minInteriorDeg: stat((m) => m.minInteriorDeg),
      minTopInteriorDeg: stat((m) => m.minTopInteriorDeg),
      goldMaxTurn2uDeg: stat((m) => m.goldMaxTurn2uDeg),
      goldMinRadius: stat((m) => m.goldMinRadius),
      mainMinRadius: stat((m) => m.minRadius),
      mainlineLength: stat((m) => m.mainlineLength),
    }));
    // 与旧图案同口径对照（20 种子）：旧内角中位远低于 90°（尖角实证）。
    const oldInteriors: number[] = [];
    for (let seed = 1; seed <= 20; seed += 1) {
      oldInteriors.push(
        generateStarPattern(seed * 7919 + 20261229, ORDER, CAMERA_TUNING, 'g13')
          .metrics.minInteriorDeg,
      );
    }
    console.log('G13 OLD INTERIOR median', median(oldInteriors).toFixed(1));
    expect(median(oldInteriors)).toBeLessThan(90);
    expect(stat((m) => m.minInteriorDeg).min).toBeGreaterThan(128);
  }, 180000);

  it('默认种子图案无尖角且与旧图案几何不同（互切须重建）', () => {
    const g15 = generateStarPattern(G13_DEFAULT_SEED, ORDER, CAMERA_TUNING, 'g15');
    const g14 = generateStarPattern(G13_DEFAULT_SEED, ORDER, CAMERA_TUNING, 'g13');
    console.log('G15 DEFAULT SEED', JSON.stringify(g15.metrics, (_k, v) =>
      typeof v === 'number' ? +v.toFixed(3) : v));
    expect(g15.metrics.minInteriorDeg).toBeGreaterThanOrEqual(128);
    expect(g14.metrics.minInteriorDeg).toBeLessThan(90);
    const moved = ORDER.some((id) =>
      g15.positions.get(id)!.distanceTo(g14.positions.get(id)!) > 1);
    expect(moved).toBe(true);
  }, 60000);
});

describe('G15 基线防呆与候选身份', () => {
  it('默认仍 G7，G15 只进 Lab，构建标识可见（G17 后最新为 G17）', () => {
    expect(DEFAULT_PATH_CANDIDATE_ID).toBe('G7');
    expect(PATH_CANDIDATE_IDS).toContain('G15');
    expect(PATH_CANDIDATE_IDS[PATH_CANDIDATE_IDS.length - 1]).toBe('G21');
    expect(CAMERA_BUILD_TAG).toContain('G21');
  });
});

describe('G15 终局拉起构图（无尖角图案上仍成立）', () => {
  it('逐停靠位横竖屏全轨在画面内且张开', () => {
    const pattern = generateStarPattern(G13_DEFAULT_SEED, ORDER, CAMERA_TUNING, 'g15');
    const net = pattern.network;
    const points: Vector3[] = [...pattern.positions.values()];
    for (let i = 0; i <= 48; i += 1) {
      points.push(pattern.plan.curve.getPointAt(i / 48, new Vector3()));
      points.push(net.mainAt((i / 48) * net.totalLength, new Vector3()));
    }
    for (const node of net.nodes) {
      for (const aspect of [16 / 9, 0.5]) {
        const overview = overviewDirectionFor({
          points,
          currentPosition: node.outbound.position,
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
        expect(coverage.allInside).toBe(true);
        if (aspect >= 1) expect(coverage.widthRatio).toBeGreaterThan(0.8);
        else expect(coverage.heightRatio).toBeGreaterThan(0.8);
        expect(pose.position.y).toBeGreaterThan(25);
      }
    }
  }, 60000);
});

describe('G15 42 航段关键指标不劣化（g14 剖面 × 无尖角图案）', () => {
  it('全部抵达、无首帧阶跃、时长与角速度守护栏', () => {
    const pattern = generateStarPattern(G13_DEFAULT_SEED, ORDER, CAMERA_TUNING, 'g15');
    const net = pattern.network;
    const durations: number[] = [];
    let maxOmega = 0;
    let maxFirstFrame = 0;
    let maxWait = 0;
    for (const fromId of ORDER) {
      for (const toId of ORDER) {
        if (fromId === toId) continue;
        const from = net.nodeById(fromId);
        const to = net.nodeById(toId);
        const pos = from.mainPosition.clone();
        const fwd = endLookAtFor(from.star).sub(pos).normalize();
        const core = new CameraCoreController();
        core.setPose(pos, lookRotation(pos, fwd));
        const planSeconds = core.travelTo({
          network: net,
          targetStationId: toId,
          endLookAt: endLookAtFor(to.star),
          targetStar: to.star.clone(),
          profile: 'g14',
        });
        const samples: PoseSample[] = [
          { t: 0, position: core.getPosition(), quaternion: core.getQuaternion() },
        ];
        let t = 0;
        let arrived = false;
        for (let i = 0; i < 60 * 40; i += 1) {
          const frame = core.update(1 / 60);
          t += 1 / 60;
          samples.push({ t, position: core.getPosition(), quaternion: core.getQuaternion() });
          if (frame.arrived) { arrived = true; break; }
        }
        expect(arrived).toBe(true);
        const metrics = measureSmoothness(samples, planSeconds);
        durations.push(planSeconds);
        maxOmega = Math.max(maxOmega, metrics.peakOmegaDeg);
        maxFirstFrame = Math.max(maxFirstFrame, metrics.firstFrameSpeed);
        maxWait = Math.max(maxWait, metrics.midWait);
      }
    }
    console.log('G15 42LEGS', JSON.stringify({
      durationMedian: +median(durations).toFixed(2),
      durationMax: +Math.max(...durations).toFixed(2),
      maxOmegaDeg: +maxOmega.toFixed(1),
      maxFirstFrame: +maxFirstFrame.toFixed(3),
      maxWait: +maxWait.toFixed(2),
    }));
    expect(durations.length).toBe(42);
    expect(median(durations)).toBeLessThan(9.5);
    expect(Math.max(...durations)).toBeLessThan(14);
    expect(maxOmega).toBeLessThan(52);
    expect(maxFirstFrame).toBeLessThanOrEqual(0.05);
    expect(maxWait).toBeLessThanOrEqual(0.35);
  }, 180000);
});
