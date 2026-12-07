import { Vector3 } from 'three';
import { describe, expect, it } from 'vitest';

import { createFilletedRoute } from './RouteSmoothing';

/**
 * 折角圆角化（方案 B）的单元证据。
 *
 * 这个模块只做一件事：把折线的拐点换成圆弧。它的**代价**不是实现细节，
 * 而是几何恒等式——圆弧在拐点处必然让开 `R·(1/sin(θ/2) − 1)`，
 * 而半径又被较短一侧的可用长度卡住。下面把这两条都钉住。
 */

/** 真实七日七星的折线（与固定种子路线一致）。 */
const ROUTE = [
  new Vector3(0, 0, 0),
  new Vector3(7.6, 2.2, -11.5),
  new Vector3(0.4, -1.4, -63),
  new Vector3(6.6, 4.1, -52),
  new Vector3(-6.4, 3.4, -21.5),
  new Vector3(4.6, -2.7, -31.5),
  new Vector3(-8.8, 1.1, -41.5),
];

describe('折角圆角化：几何代价', () => {
  const route = createFilletedRoute(ROUTE, { maxRadius: 8 });

  it('每颗星仍在折线上，但离轨道多远必须报出来', () => {
    expect(route.starOffset).toHaveLength(ROUTE.length);
    // 首尾两颗星是端点，圆角动不到它们。
    expect(route.starOffset[0]).toBeCloseTo(0, 2);
    expect(route.starOffset[ROUTE.length - 1]).toBeCloseTo(0, 2);
    // 折角处的星心被让开了——这就是「星辰不动」的代价。
    expect(Math.max(...route.starOffset)).toBeGreaterThan(1);
  });

  it('圆角半径被较短一侧的段长限制住，151° 的折角只能做到 1–2 个单位', () => {
    const sharp = route.corners.filter((corner) => corner.turnDeg > 120);
    expect(sharp.length).toBeGreaterThanOrEqual(2);

    for (const corner of sharp) {
      expect(corner.limitedBySegment).toBe(true);
      expect(corner.radius).toBeLessThan(4);
      // 切点距离不能超过较短一侧的一半，否则圆弧会吃掉整条边。
      expect(corner.tangentLength).toBeLessThan(8);
    }
  });

  it('半径与让开距离满足几何恒等式 offset = R·(1/sin(θ/2) − 1)', () => {
    for (const corner of route.corners) {
      const half = (corner.turnDeg * Math.PI) / 180 / 2;
      const expected = corner.radius * (1 / Math.sin(half) - 1);
      expect(corner.offset).toBeCloseTo(expected, 3);
    }
  });

  it('圆角切掉了尖角：平滑后的总长比原折线短', () => {
    let raw = 0;
    for (let index = 0; index < ROUTE.length - 1; index += 1) {
      raw += ROUTE[index]!.distanceTo(ROUTE[index + 1]!);
    }

    // 三个大折角各切掉一截：实测 146.2 → 123.7（-15%）。
    expect(route.totalLength).toBeLessThan(raw);
    expect(route.totalLength).toBeGreaterThan(raw * 0.8);
  });

  it('曲线仍然经过首末两颗星', () => {
    const head = route.curve.getPointAt(0, new Vector3());
    const tail = route.curve.getPointAt(1, new Vector3());

    expect(head.distanceTo(ROUTE[0]!)).toBeLessThan(1e-6);
    expect(tail.distanceTo(ROUTE[ROUTE.length - 1]!)).toBeLessThan(1e-6);
  });

  it('半径上限给得再大也没用：受限的是段长，不是参数', () => {
    const generous = createFilletedRoute(ROUTE, { maxRadius: 40 });
    const sharp = generous.corners.filter((corner) => corner.turnDeg > 120);

    // 上限 8 与上限 40 得到的半径一样——瓶颈在短边长度。
    for (const corner of sharp) {
      const same = route.corners.find((item) => item.index === corner.index)!;
      expect(corner.radius).toBeCloseTo(same.radius, 6);
    }
  });
});
