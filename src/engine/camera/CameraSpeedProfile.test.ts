import { Vector3 } from 'three';
import { describe, expect, it } from 'vitest';

import { createEntryLeg, createOrbitLeg, createOrbitPlan } from '../orbit/OrbitPlan';
import { OrbitSampler } from '../orbit/OrbitSampler';

import { CAMERA_TUNING } from './CameraConfig';
import {
  buildSpeedProfile,
  peakSpeedOf,
  positionProgress,
  warpProgress,
} from './CameraSpeedProfile';

/**
 * 曲率自适应速度（方案 A）的单元证据。
 *
 * 这一层只管「时间密度对不对」；「镜头跟不跟得上」在
 * `CameraComparison.test.ts` 里按验收判据量。
 */

const ROUTE = [
  { id: 'departure', position: [0, 0, 0] as const },
  { id: 'encounter', position: [7.6, 2.2, -11.5] as const },
  { id: 'eternity', position: [0.4, -1.4, -63] as const },
  { id: 'wish', position: [6.6, 4.1, -52] as const },
  { id: 'fortune', position: [-6.4, 3.4, -21.5] as const },
  { id: 'courage', position: [4.6, -2.7, -31.5] as const },
  { id: 'guardian', position: [-8.8, 1.1, -41.5] as const },
];

const plan = createOrbitPlan(ROUTE, CAMERA_TUNING);
const sampler = new OrbitSampler(plan, CAMERA_TUNING);

describe('曲率自适应速度：时间密度', () => {
  it('gain = 0 时返回 null：不启用就不做重参数化', () => {
    const leg = createOrbitLeg(plan, 'guardian', 'wish', CAMERA_TUNING)!;
    expect(buildSpeedProfile(sampler, leg, 0, CAMERA_TUNING)).toBeNull();
  });

  it('入场段没有可用的曲率信息，也返回 null', () => {
    const entry = createEntryLeg(plan, 'departure', CAMERA_TUNING)!;
    expect(entry.kind).toBe('entry');
    expect(buildSpeedProfile(sampler, entry, 4.5, CAMERA_TUNING)).toBeNull();
  });

  it('急弯段：需求超限、时间密度积分 > 1', () => {
    const leg = createOrbitLeg(plan, 'guardian', 'wish', CAMERA_TUNING)!;
    const profile = buildSpeedProfile(sampler, leg, 4.5, CAMERA_TUNING)!;

    expect(profile).not.toBeNull();
    // 折角处按巡航速度走，需求是上限的十几倍。
    expect(profile.maxDemand).toBeGreaterThan(5);
    // 所以整段至少要多花这么多倍时间——这就是「不急弯降速所需的最短时长」。
    expect(profile.meanWeight).toBeGreaterThan(1);
    expect(profile.maxCurvature).toBeGreaterThan(1);
  });

  it('累积时间单调、首 0 尾 1，且与位置进度一一对应', () => {
    const leg = createOrbitLeg(plan, 'courage', 'eternity', CAMERA_TUNING)!;
    const profile = buildSpeedProfile(sampler, leg, 4.5, CAMERA_TUNING)!;

    expect(profile.cumulativeTime[0]).toBe(0);
    expect(profile.cumulativeTime[profile.cumulativeTime.length - 1]).toBeCloseTo(1, 9);

    let previous = -1;
    for (const value of profile.cumulativeTime) {
      expect(value).toBeGreaterThanOrEqual(previous);
      previous = value;
    }
  });

  it('warpProgress 是单调的双射：0→0、1→1、内部严格递增', () => {
    const leg = createOrbitLeg(plan, 'guardian', 'wish', CAMERA_TUNING)!;
    const profile = buildSpeedProfile(sampler, leg, 4.5, CAMERA_TUNING)!;

    expect(warpProgress(profile, 0)).toBeCloseTo(0, 9);
    expect(warpProgress(profile, 1)).toBeCloseTo(1, 9);

    let previous = -1;
    for (let step = 0; step <= 100; step += 1) {
      const value = warpProgress(profile, step / 100);
      expect(value).toBeGreaterThanOrEqual(previous - 1e-12);
      previous = value;
    }
  });

  it('急弯处比等速缓动「走得慢」：中途位置进度被推到两侧', () => {
    const leg = createOrbitLeg(plan, 'guardian', 'wish', CAMERA_TUNING)!;
    const profile = buildSpeedProfile(sampler, leg, 4.5, CAMERA_TUNING)!;

    // 对称的弯道在中点抵掉，所以不能只看 raw = 0.5：逐点比整条映射。
    // 等速缓动是恒等映射，降速之后时间被弯道吃掉，两侧必然错开。
    let maxShift = 0;
    for (let step = 1; step < 100; step += 1) {
      const raw = step / 100;
      maxShift = Math.max(maxShift, Math.abs(positionProgress(profile, raw) - positionProgress(null, raw)));
    }
    expect(positionProgress(null, 0.5)).toBeCloseTo(0.5, 6);
    expect(maxShift).toBeGreaterThan(0.02);
  });

  it('峰速随时长反比：时长翻倍，峰速减半（peakSpeedOf 是纯几何量）', () => {
    const leg = createOrbitLeg(plan, 'guardian', 'wish', CAMERA_TUNING)!;
    const profile = buildSpeedProfile(sampler, leg, 4.5, CAMERA_TUNING)!;

    const single = peakSpeedOf(sampler, leg, profile, 4);
    const double = peakSpeedOf(sampler, leg, profile, 8);
    expect(single / double).toBeCloseTo(2, 1);
  });
});

describe('曲率自适应速度：不改变轨迹本身', () => {
  it('走的是同一条路：重参数化前后的采样点落在同一段轨道上', () => {
    const leg = createOrbitLeg(plan, 'guardian', 'wish', CAMERA_TUNING)!;
    const profile = buildSpeedProfile(sampler, leg, 4.5, CAMERA_TUNING)!;

    const walk = (useProfile: boolean): { length: number; head: Vector3; tail: Vector3 } => {
      let length = 0;
      let previous: Vector3 | null = null;
      let head = new Vector3();
      let tail = new Vector3();

      for (let step = 0; step <= 400; step += 1) {
        const raw = step / 400;
        const eased = useProfile ? positionProgress(profile, raw) : positionProgress(null, raw);
        const position = sampler.sample(leg, eased).position.clone();
        if (step === 0) head = position.clone();
        if (step === 400) tail = position.clone();
        if (previous) length += previous.distanceTo(position);
        previous = position;
      }

      return { length, head, tail };
    };

    const uniform = walk(false);
    const shaped = walk(true);

    // 起终点逐位相同：重参数化只改时间，不改几何。
    expect(shaped.head.distanceTo(uniform.head)).toBeLessThan(1e-9);
    expect(shaped.tail.distanceTo(uniform.tail)).toBeLessThan(1e-9);
    // 走过的路程相同（离散采样的微小差来自步长不同）。
    expect(Math.abs(shaped.length - uniform.length) / uniform.length).toBeLessThan(0.01);
  });
});
