import { describe, expect, it } from 'vitest';

import { createSeededRandom, generateStars } from './generateStars';

describe('createSeededRandom', () => {
  it('同一 seed 产出同一序列', () => {
    const a = createSeededRandom(42);
    const b = createSeededRandom(42);
    const first = [a(), a(), a()];
    const second = [b(), b(), b()];
    expect(first).toEqual(second);
  });

  it('不同 seed 产出不同序列', () => {
    const a = createSeededRandom(1);
    const b = createSeededRandom(2);
    expect(a()).not.toBe(b());
  });

  it('取值落在 [0, 1)', () => {
    const random = createSeededRandom(7);
    for (let index = 0; index < 200; index += 1) {
      const value = random();
      expect(value).toBeGreaterThanOrEqual(0);
      expect(value).toBeLessThan(1);
    }
  });
});

describe('generateStars', () => {
  it('按数量生成且 id 唯一', () => {
    const stars = generateStars(12, 99);
    expect(stars).toHaveLength(12);
    expect(new Set(stars.map((star) => star.id)).size).toBe(12);
  });

  it('坐标与尺寸在合理范围', () => {
    for (const star of generateStars(60, 3)) {
      expect(star.x).toBeGreaterThanOrEqual(0);
      expect(star.x).toBeLessThanOrEqual(100);
      expect(star.y).toBeGreaterThanOrEqual(0);
      expect(star.y).toBeLessThanOrEqual(100);
      expect(star.size).toBeGreaterThanOrEqual(1);
      expect(star.size).toBeLessThanOrEqual(2.6);
      expect(star.opacity).toBeGreaterThan(0);
      expect(star.opacity).toBeLessThanOrEqual(1);
      expect(star.twinkleDuration).toBeGreaterThan(0);
    }
  });

  it('相同 seed 结果稳定，保证渲染可复现', () => {
    expect(generateStars(20, 20251205)).toEqual(generateStars(20, 20251205));
  });

  it('数量为负或小数时安全降级', () => {
    expect(generateStars(-5)).toHaveLength(0);
    expect(generateStars(3.7)).toHaveLength(3);
  });
});
