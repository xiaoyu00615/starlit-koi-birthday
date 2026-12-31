import { describe, expect, it } from 'vitest';

import { CAMERA_TUNING } from '../../src/engine/camera/CameraConfig';
import {
  CAMERA_BUILD_TAG,
  DEFAULT_PATH_CANDIDATE_ID,
  PATH_CANDIDATE_IDS,
} from '../../src/engine/camera/CameraPathCandidates';
import {
  G13_DEFAULT_SEED,
  G21_DEFAULT_PATTERN_STYLE,
  G21_PATTERN_LIMITS,
  G21_PATTERN_STYLES,
  generateStarPattern,
  type G21PatternStyle,
} from '../../src/engine/camera-core/pattern';

/**
 * G21 简化流程 + 登录入口 + 图案四方案（用户 2027-01-01
 * 00:56/00:57 CST）：只能向前、终局完整展示 hover 看信息、
 * 进入登录；图案太简单→四种设计语言方案 Lab 对比、未定版。
 * 飞行管线复用 G20（入场前移/贝塞尔/终局拉起），默认仍 G7。
 * 流程层（无上一个/无自由探索/点星不飞）由真实场景验证，
 * 这里锁定候选身份与图案硬约束。
 */

const ORDER = [
  'departure', 'encounter', 'fortune', 'courage',
  'guardian', 'wish', 'eternity',
];

describe('G21 身份', () => {
  it('默认仍 G7，G21 为 Lab 最新，G20 与旧候选保留', () => {
    expect(DEFAULT_PATH_CANDIDATE_ID).toBe('G7');
    expect(PATH_CANDIDATE_IDS[PATH_CANDIDATE_IDS.length - 1]).toBe('G21');
    expect(PATH_CANDIDATE_IDS).toContain('G20');
    expect(PATH_CANDIDATE_IDS).toContain('G19');
    expect(PATH_CANDIDATE_IDS).toContain('G2');
    expect(CAMERA_BUILD_TAG).toContain('G21');
  });

  it('图案四方案齐全且各有一句话说明，默认方案在列', () => {
    expect(G21_PATTERN_STYLES.map((style) => style.id)).toEqual([
      'enso', 'dipper', 'koi', 'vortex',
    ]);
    for (const style of G21_PATTERN_STYLES) {
      expect(style.label.length).toBeGreaterThan(2);
      expect(style.description.length).toBeGreaterThan(10);
    }
    expect(G21_PATTERN_STYLES.map((style) => style.id))
      .toContain(G21_DEFAULT_PATTERN_STYLE);
  });
});

describe('G21 图案四方案硬约束（无尖角、单向可走）', () => {
  const styles: G21PatternStyle[] = ['enso', 'dipper', 'koi', 'vortex'];
  const seeds = [G13_DEFAULT_SEED, 1, 42, 20270101, 987654];

  for (const style of styles) {
    it(`${style}：多颗种子内角/间距/金轨曲率达标，形态可辨识`, () => {
      for (const seed of seeds) {
        const pattern = generateStarPattern(
          seed, ORDER, CAMERA_TUNING, 'g21', style,
        );
        expect(pattern.patternStyle).toBe(style);
        expect(pattern.positions.size).toBe(7);
        expect(pattern.metrics.minInteriorDeg)
          .toBeGreaterThanOrEqual(G21_PATTERN_LIMITS.minInteriorDeg);
        expect(pattern.metrics.minTopInteriorDeg)
          .toBeGreaterThanOrEqual(G21_PATTERN_LIMITS.minTopInteriorDeg);
        expect(pattern.metrics.minSeparation)
          .toBeGreaterThanOrEqual(G21_PATTERN_LIMITS.minSeparation);
        expect(pattern.metrics.goldMaxTurn2uDeg)
          .toBeLessThanOrEqual(G21_PATTERN_LIMITS.goldMaxTurn2uDeg);
        expect(pattern.metrics.goldMinRadius)
          .toBeGreaterThanOrEqual(G21_PATTERN_LIMITS.goldMinRadius);
        // 形态张开成面而非一条线：俯视双向跨度都够大。
        expect(pattern.metrics.xSpan).toBeGreaterThan(24);
        expect(pattern.metrics.zSpan).toBeGreaterThan(16);
        expect(pattern.metrics.ySpan).toBeGreaterThan(4);
      }
    });
  }

  it('同种子同方案确定性一致，换方案形态不同', () => {
    const a = generateStarPattern(G13_DEFAULT_SEED, ORDER, CAMERA_TUNING, 'g21', 'enso');
    const b = generateStarPattern(G13_DEFAULT_SEED, ORDER, CAMERA_TUNING, 'g21', 'enso');
    const c = generateStarPattern(G13_DEFAULT_SEED, ORDER, CAMERA_TUNING, 'g21', 'dipper');
    for (const id of ORDER) {
      expect(a.positions.get(id)!.distanceTo(b.positions.get(id)!)).toBe(0);
    }
    const moved = ORDER.some(
      (id) => a.positions.get(id)!.distanceTo(c.positions.get(id)!) > 3,
    );
    expect(moved).toBe(true);
  });

  it('圆相/旋涡航向大转角（图案辨识度），锦鲤有航向反转（S 弯）', () => {
    const enso = generateStarPattern(G13_DEFAULT_SEED, ORDER, CAMERA_TUNING, 'g21', 'enso');
    const vortex = generateStarPattern(G13_DEFAULT_SEED, ORDER, CAMERA_TUNING, 'g21', 'vortex');
    const koi = generateStarPattern(G13_DEFAULT_SEED, ORDER, CAMERA_TUNING, 'g21', 'koi');
    expect(enso.metrics.totalHeadingChangeDeg).toBeGreaterThan(200);
    expect(vortex.metrics.totalHeadingChangeDeg).toBeGreaterThan(220);
    expect(koi.metrics.headingReversals).toBeGreaterThanOrEqual(1);
  });
});
