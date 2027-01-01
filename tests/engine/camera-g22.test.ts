import { describe, expect, it } from 'vitest';

import { CAMERA_TUNING } from '../../src/engine/camera/CameraConfig';
import {
  CAMERA_BUILD_TAG,
  DEFAULT_PATH_CANDIDATE_ID,
  PATH_CANDIDATE_IDS,
} from '../../src/engine/camera/CameraPathCandidates';
import {
  isForwardOnlyCandidate,
  patternVariantFor,
} from '../../src/engine/camera/candidate';
import {
  G21_PATTERN_LIMITS,
  G22_MIN_GEOMETRY_DISTANCE,
  G22_ROUTE_FAMILIES,
  chooseRandomRoute,
  generateG22Pattern,
  generateStarPattern,
  geometryDistance,
  loadRouteHistory,
  saveRouteHistory,
  type RouteHistoryEntry,
} from '../../src/engine/camera-core/pattern';
import { PLANET_CATALOG } from '../../src/engine/planets/planetCatalog';
import {
  assignPlanets,
  drawPlanets,
  planetComboFingerprint,
} from '../../src/engine/planets/planetSelection';

/**
 * G22 随机不重复线路 + 多样行星节点（用户 2027-01-01
 * 10:29/10:31 CST）：每次打开随机线路不要重复，节点是各种
 * 行星，预设至少十五个行星档案（如启程星/幸运星）。
 * 这里量化 50 次连续打开的指纹唯一性、几何差异与行星组合
 * 不重复；真实场景流程由证据脚本验证。
 */

const ORDER = [
  'departure', 'encounter', 'fortune', 'courage',
  'guardian', 'wish', 'eternity',
];

/** 确定性种子流（测试可复现，模拟每次打开抽新种子）。 */
function seedStream(start: number): () => number {
  let state = start >>> 0;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state;
  };
}

describe('G22 身份', () => {
  it('默认仍 G7，G22 为 Lab 最新且继承只向前流程，旧候选保留', () => {
    expect(DEFAULT_PATH_CANDIDATE_ID).toBe('G7');
    expect(PATH_CANDIDATE_IDS[PATH_CANDIDATE_IDS.length - 1]).toBe('G22');
    expect(PATH_CANDIDATE_IDS).toContain('G21');
    expect(PATH_CANDIDATE_IDS).toContain('G2');
    expect(CAMERA_BUILD_TAG).toContain('G22');
    expect(isForwardOnlyCandidate('G22')).toBe(true);
    expect(isForwardOnlyCandidate('G21')).toBe(true);
    expect(isForwardOnlyCandidate('G20')).toBe(false);
    expect(patternVariantFor('G22')).toBe('g22');
  });

  it('同种子同线路（确定性），不同种子家族/参数可不同', () => {
    const a = generateG22Pattern(123456, ORDER, CAMERA_TUNING);
    const b = generateStarPattern(123456, ORDER, CAMERA_TUNING, 'g22');
    expect(a.route?.fingerprint).toBe(b.route?.fingerprint);
    expect(a.route?.family).toBeTruthy();
    expect(a.route?.params.rotDeg).toBeGreaterThanOrEqual(0);
  });
});

describe('G22 随机线路不重复（50 次连续打开量化）', () => {
  it('指纹与最近 5 条不同、几何差异达阈值、家族与上一条不同、无尖角', () => {
    const nextSeed = seedStream(20270101);
    let history: RouteHistoryEntry[] = [];
    const fingerprints: string[] = [];
    const families: string[] = [];
    let minDistance = Number.POSITIVE_INFINITY;
    let maxSeedAttempts = 0;
    for (let open = 0; open < 50; open += 1) {
      const chosen = chooseRandomRoute({
        orderedIds: ORDER,
        tuning: CAMERA_TUNING,
        history,
        nextSeed,
      });
      const route = chosen.pattern.route!;
      // 指纹不与最近 5 条重复
      expect(history.map((e) => e.fingerprint)).not.toContain(route.fingerprint);
      // 几何差异达阈值（首条无历史除外）
      if (history.length > 0) {
        expect(chosen.minHistoryDistance).toBeGreaterThanOrEqual(G22_MIN_GEOMETRY_DISTANCE);
        expect(route.family).not.toBe(history[history.length - 1]!.family);
        minDistance = Math.min(minDistance, chosen.minHistoryDistance);
      }
      // 无尖角硬约束
      const metrics = chosen.pattern.metrics;
      expect(metrics.minInteriorDeg).toBeGreaterThanOrEqual(G21_PATTERN_LIMITS.minInteriorDeg);
      expect(metrics.minTopInteriorDeg).toBeGreaterThanOrEqual(G21_PATTERN_LIMITS.minTopInteriorDeg);
      expect(metrics.minSeparation).toBeGreaterThanOrEqual(G21_PATTERN_LIMITS.minSeparation);
      expect(metrics.goldMaxTurn2uDeg).toBeLessThanOrEqual(G21_PATTERN_LIMITS.goldMaxTurn2uDeg);
      expect(metrics.goldMinRadius).toBeGreaterThanOrEqual(G21_PATTERN_LIMITS.goldMinRadius);
      maxSeedAttempts = Math.max(maxSeedAttempts, chosen.seedAttempts);
      fingerprints.push(route.fingerprint);
      families.push(route.family);
      history = [...history, chosen.entry].slice(-5);
    }
    // 50 次指纹全唯一，家族覆盖面广
    expect(new Set(fingerprints).size).toBe(50);
    expect(new Set(families).size).toBeGreaterThanOrEqual(6);
    console.log('G22 ROUTE 50', JSON.stringify({
      uniqueFingerprints: new Set(fingerprints).size,
      families: [...new Set(families)],
      minHistoryDistance: +minDistance.toFixed(2),
      maxSeedAttempts,
    }));
  });

  it('9 个家族强制生成都满足无尖角硬约束', () => {
    for (const family of G22_ROUTE_FAMILIES) {
      for (const seed of [1, 42, 20270101]) {
        const pattern = generateG22Pattern(seed, ORDER, CAMERA_TUNING, family.id);
        expect(pattern.route?.family).toBe(family.id);
        expect(pattern.metrics.minInteriorDeg)
          .toBeGreaterThanOrEqual(G21_PATTERN_LIMITS.minInteriorDeg);
        expect(pattern.metrics.goldMinRadius)
          .toBeGreaterThanOrEqual(G21_PATTERN_LIMITS.goldMinRadius);
      }
    }
  });

  it('几何差异函数：同坐标为 0，旋转后显著大于阈值', () => {
    const pattern = generateG22Pattern(777, ORDER, CAMERA_TUNING);
    const points = ORDER.map((id) => pattern.positions.get(id)!);
    expect(geometryDistance(points, points)).toBeCloseTo(0, 6);
    const rotated = points.map((p) => p.clone().applyAxisAngle(
      p.clone().set(0, 1, 0).normalize(), Math.PI / 2,
    ));
    expect(geometryDistance(points, rotated)).toBeGreaterThan(G22_MIN_GEOMETRY_DISTANCE);
  });

  it('历史存取：只保留最近 5 条，损坏数据容错为空', () => {
    const store = new Map<string, string>();
    const storage = {
      getItem: (key: string) => store.get(key) ?? null,
      setItem: (key: string, value: string) => { store.set(key, value); },
    };
    for (let i = 0; i < 8; i += 1) {
      saveRouteHistory({
        seed: i, family: 'enso', fingerprint: `fp-${i}`,
        points: ORDER.map(() => [0, 0, 0] as [number, number, number]),
      }, storage);
    }
    const loaded = loadRouteHistory(storage);
    expect(loaded).toHaveLength(5);
    expect(loaded[0]!.fingerprint).toBe('fp-3');
    store.set('memoria.g22.route-history.v1', '{broken');
    expect(loadRouteHistory(storage)).toEqual([]);
  });
});

describe('G22 行星档案池与抽取不重复', () => {
  it('预设至少 15 个档案（实测 18），名字/介绍唯一，类型至少 7 种', () => {
    expect(PLANET_CATALOG.length).toBeGreaterThanOrEqual(15);
    expect(new Set(PLANET_CATALOG.map((p) => p.id)).size).toBe(PLANET_CATALOG.length);
    expect(new Set(PLANET_CATALOG.map((p) => p.name)).size).toBe(PLANET_CATALOG.length);
    expect(new Set(PLANET_CATALOG.map((p) => p.intro)).size).toBe(PLANET_CATALOG.length);
    expect(new Set(PLANET_CATALOG.map((p) => p.type)).size).toBeGreaterThanOrEqual(7);
    expect(PLANET_CATALOG.map((p) => p.name)).toContain('启程星');
    expect(PLANET_CATALOG.map((p) => p.name)).toContain('幸运星');
    for (const profile of PLANET_CATALOG) {
      expect(profile.intro.length).toBeGreaterThan(30);
      expect(profile.epithet.length).toBeGreaterThan(3);
      expect(profile.radiusScale).toBeGreaterThan(0.7);
      expect(profile.radiusScale).toBeLessThan(1.4);
    }
    console.log('G22 PLANETS', PLANET_CATALOG.map((p) => `${p.name}/${p.type}`).join(' '));
  });

  it('50 次抽取：每次 7 个不重复，组合与上次不同', () => {
    const nextSeed = seedStream(424242);
    let previous = '';
    const combos = new Set<string>();
    for (let open = 0; open < 50; open += 1) {
      const { profiles, fingerprint, assignment } = assignPlanets(
        nextSeed(), ORDER, previous ? [previous] : [],
      );
      expect(profiles).toHaveLength(7);
      expect(new Set(profiles.map((p) => p.id)).size).toBe(7);
      expect(fingerprint).not.toBe(previous);
      expect(assignment.size).toBe(7);
      combos.add(fingerprint);
      previous = fingerprint;
    }
    expect(combos.size).toBe(50);
  });

  it('同种子同组合，避开指定组合时换一组', () => {
    const first = drawPlanets(99, 7);
    const again = drawPlanets(99, 7);
    expect(planetComboFingerprint(first)).toBe(planetComboFingerprint(again));
    const avoided = drawPlanets(99, 7, [planetComboFingerprint(first)]);
    expect(planetComboFingerprint(avoided)).not.toBe(planetComboFingerprint(first));
  });
});
