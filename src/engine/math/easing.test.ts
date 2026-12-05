import { describe, expect, it } from 'vitest';

import {
  clamp,
  clamp01,
  damp,
  easeInOutCubic,
  easeInOutQuint,
  easeOutCubic,
  lerp,
  shortestAngleDelta,
  smoothstep,
} from './easing';

describe('clamp / lerp', () => {
  it('clamp 夹在区间内', () => {
    expect(clamp(5, 0, 1)).toBe(1);
    expect(clamp(-5, 0, 1)).toBe(0);
    expect(clamp(0.5, 0, 1)).toBe(0.5);
    expect(clamp(2, 3, 1)).toBe(3);
  });

  it('clamp01 是 clamp 的 0..1 特例', () => {
    expect(clamp01(-1)).toBe(0);
    expect(clamp01(2)).toBe(1);
    expect(clamp01(0.25)).toBe(0.25);
  });

  it('lerp 两端与中点', () => {
    expect(lerp(10, 20, 0)).toBe(10);
    expect(lerp(10, 20, 1)).toBe(20);
    expect(lerp(10, 20, 0.5)).toBe(15);
    // t 不做夹紧，便于在需要时外插。
    expect(lerp(0, 10, 2)).toBe(20);
  });
});

describe('smoothstep', () => {
  it('两端精确为 0 / 1，中点 0.5', () => {
    expect(smoothstep(0, 1, 0)).toBe(0);
    expect(smoothstep(0, 1, 1)).toBe(1);
    expect(smoothstep(0, 1, 0.5)).toBeCloseTo(0.5, 10);
  });

  it('区间外被夹住', () => {
    expect(smoothstep(0.2, 0.8, 0.1)).toBe(0);
    expect(smoothstep(0.2, 0.8, 0.9)).toBe(1);
  });

  it('单调递增，且两端导数趋近 0（无缝衔接的关键）', () => {
    const values = Array.from({ length: 21 }, (_, index) => smoothstep(0, 1, index / 20));

    for (let index = 1; index < values.length; index += 1) {
      expect(values[index]!).toBeGreaterThanOrEqual(values[index - 1]!);
    }

    expect(values[1]!).toBeLessThan(0.02);
    expect(values.at(-2)!).toBeGreaterThan(0.98);
  });

  it('区间长度为 0 时不产生 NaN', () => {
    expect(Number.isFinite(smoothstep(0.5, 0.5, 0.5))).toBe(true);
  });
});

describe('缓动曲线', () => {
  const curves = [
    ['easeOutCubic', easeOutCubic],
    ['easeInOutCubic', easeInOutCubic],
    ['easeInOutQuint', easeInOutQuint],
  ] as const;

  it.each(curves)('%s 的值域与端点', (_name, curve) => {
    expect(curve(0)).toBe(0);
    expect(curve(1)).toBe(1);

    for (let index = 0; index <= 100; index += 1) {
      const value = curve(index / 100);
      expect(value).toBeGreaterThanOrEqual(-1e-12);
      expect(value).toBeLessThanOrEqual(1 + 1e-12);
    }
  });

  it.each(curves)('%s 单调不减', (_name, curve) => {
    let previous = -1;
    for (let index = 0; index <= 200; index += 1) {
      const value = curve(index / 200);
      expect(value).toBeGreaterThanOrEqual(previous - 1e-12);
      previous = value;
    }
  });

  it('缓动确实「先慢后快再慢」：中点速度高于两端', () => {
    const step = 0.01;
    const derivative = (t: number) => (easeInOutCubic(t + step) - easeInOutCubic(t)) / step;

    const head = derivative(0.02);
    const middle = derivative(0.5);
    const tail = derivative(0.96);

    expect(middle).toBeGreaterThan(head * 5);
    expect(middle).toBeGreaterThan(tail * 5);
  });

  it('越界输入不会飞出 [0,1]', () => {
    expect(easeInOutCubic(-3)).toBe(0);
    expect(easeInOutCubic(4)).toBe(1);
  });
});

describe('damp：帧率无关的指数逼近', () => {
  it('一步不能越过目标', () => {
    const value = damp(0, 10, 5, 1 / 60);
    expect(value).toBeGreaterThan(0);
    expect(value).toBeLessThan(10);
  });

  it('分两步小 dt 与一步大 dt 得到接近的结果（帧率无关）', () => {
    const stepwise = damp(damp(0, 10, 4, 1 / 120), 10, 4, 1 / 120);
    const oneshot = damp(0, 10, 4, 1 / 60);

    expect(stepwise).toBeCloseTo(oneshot, 1);
  });

  it('lambda 越大越快；dt 为 0 时不动', () => {
    expect(damp(0, 10, 20, 1 / 60)).toBeGreaterThan(damp(0, 10, 2, 1 / 60));
    expect(damp(3, 10, 8, 0)).toBe(3);
  });

  it('已经到达目标时保持不动', () => {
    expect(damp(7, 7, 8, 1 / 60)).toBe(7);
  });

  it('非法 dt 不产生 NaN', () => {
    expect(Number.isFinite(damp(0, 10, 5, Number.NaN))).toBe(true);
    expect(Number.isFinite(damp(0, 10, 5, -1))).toBe(true);
  });
});

describe('shortestAngleDelta', () => {
  it('同一角度差为 0', () => {
    expect(shortestAngleDelta(1, 1)).toBe(0);
  });

  it('跨越 ±π 时取短路径', () => {
    const delta = shortestAngleDelta(Math.PI - 0.1, -Math.PI + 0.1);
    expect(Math.abs(delta)).toBeCloseTo(0.2, 6);
  });

  it('结果始终落在 (−π, π]', () => {
    for (let index = 0; index < 100; index += 1) {
      const from = (index / 100) * Math.PI * 4 - Math.PI * 2;
      const to = ((index * 7) / 100) * Math.PI * 4 - Math.PI * 2;
      const delta = shortestAngleDelta(from, to);
      expect(delta).toBeGreaterThan(-Math.PI - 1e-9);
      expect(delta).toBeLessThanOrEqual(Math.PI + 1e-9);
    }
  });
});
