import { Vector3 } from 'three';
import { describe, expect, it } from 'vitest';

import { CAMERA_TUNING } from '../camera/CameraConfig';

import {
  createEntryLeg,
  createOrbitLeg,
  createOrbitLegFromU,
  createOrbitPlan,
  resolveDuration,
  sampleOrbitPoint,
  sampleSegmentPoints,
  segmentsCovering,
  MIN_LEG_LENGTH,
} from './OrbitPlan';

/**
 * 轨道规划：**一条**曲线同时承担「画出来的金轨」和「摄像机取位的参考系」。
 *
 * 这些用例接手了原 `CameraPath.test.ts` 的覆盖（航线穿过节点、采样连续、
 * 停靠位几何、全景机位、空输入报错），并新增了轨段与时长契约。
 * 原文件里 `buildTravelCurve` 那组用例被删除——它验证的正是一条
 * 与可见星轨无关的独立曲线，也就是 F02 要消除的东西。
 */

const ANCHORS = [
  { id: 'alpha', position: [0, 0, 0] as const },
  { id: 'beta', position: [6.2, 2.1, -10.4] as const },
  { id: 'gamma', position: [-5.1, 3.3, -22.8] as const },
];

const PLAN = createOrbitPlan(ANCHORS, CAMERA_TUNING);

describe('轨道几何', () => {
  it('曲线穿过全部节点（停靠位的视线落点就是节点本身）', () => {
    for (const anchor of ANCHORS) {
      const stance = PLAN.stances.get(anchor.id)!;
      expect(stance).toBeDefined();
      const expected = new Vector3(...anchor.position);
      expect(stance.lookAt.distanceTo(expected)).toBeLessThan(1e-3);
    }
  });

  it('等弧长采样连续：相邻采样点的间距没有突跳', () => {
    const points = sampleSegmentPoints(PLAN, 0, 1, 240);
    const steps: number[] = [];

    for (let index = 1; index < points.length; index += 1) {
      steps.push(points[index]!.distanceTo(points[index - 1]!));
    }

    const average = steps.reduce((sum, value) => sum + value, 0) / steps.length;
    expect(Math.max(...steps)).toBeLessThan(average * 2.2);
    expect(Math.min(...steps)).toBeGreaterThan(average * 0.2);
  });

  it('总长度大于各段直线距离之和的 0.9（曲线没有缩短航线）', () => {
    let straight = 0;
    for (let index = 1; index < ANCHORS.length; index += 1) {
      straight += new Vector3(...ANCHORS[index]!.position).distanceTo(
        new Vector3(...ANCHORS[index - 1]!.position),
      );
    }

    expect(PLAN.totalLength).toBeGreaterThan(straight * 0.9);
  });

  it('节点参数 u 严格递增且在 [0, 1] 内', () => {
    const us = ANCHORS.map((anchor) => PLAN.stances.get(anchor.id)!.u);

    expect(us[0]).toBeCloseTo(0, 6);
    expect(us[us.length - 1]).toBeCloseTo(1, 6);
    for (let index = 1; index < us.length; index += 1) {
      expect(us[index]!).toBeGreaterThan(us[index - 1]!);
    }
  });

  it('空节点列表直接抛错，而不是返回一个空计划', () => {
    expect(() => createOrbitPlan([], CAMERA_TUNING)).toThrow();
  });
});

describe('停靠位：镜头停在节点前方多远', () => {
  it('位置 = 轨道点 − 切向 × arrivalDistance + 竖直抬升（精确公式）', () => {
    for (const anchor of ANCHORS) {
      const stance = PLAN.stances.get(anchor.id)!;
      const expected = stance.lookAt
        .clone()
        .addScaledVector(stance.tangent, -CAMERA_TUNING.arrivalDistance)
        .add(new Vector3(0, CAMERA_TUNING.arrivalRise, 0));

      expect(stance.position.distanceTo(expected)).toBeLessThan(1e-6);
    }
  });

  it('停靠点到节点的距离满足精确公式（切向不水平时不能简写成勾股）', () => {
    for (const anchor of ANCHORS) {
      const stance = PLAN.stances.get(anchor.id)!;
      const distance = stance.position.distanceTo(stance.lookAt);

      // |−T·d + up·r|² = d² + r² − 2·d·r·T.y
      const expected = Math.sqrt(
        CAMERA_TUNING.arrivalDistance ** 2 +
          CAMERA_TUNING.arrivalRise ** 2 -
          2 * CAMERA_TUNING.arrivalDistance * CAMERA_TUNING.arrivalRise * stance.tangent.y,
      );

      expect(distance).toBeCloseTo(expected, 6);
      // 无论如何，停靠距离必须落在伴轨偏移的声明上界之内。
      expect(distance).toBeLessThanOrEqual(7.4);
    }
  });

  it('切向沿轨道指向后一颗（最后一个节点沿轨道向回看）', () => {
    const first = PLAN.stances.get('alpha')!;
    const towardBeta = new Vector3(...ANCHORS[1]!.position)
      .sub(new Vector3(...ANCHORS[0]!.position))
      .normalize();

    expect(first.tangent.dot(towardBeta)).toBeGreaterThan(0.9);
  });
});

describe('全景机位', () => {
  it('比第一颗的停靠位更远，且仍然看向航线纵深', () => {
    const first = PLAN.stances.get('alpha')!;
    const overview = PLAN.overview;

    expect(overview.position.distanceTo(first.position)).toBeGreaterThan(
      CAMERA_TUNING.arrivalDistance,
    );
    expect(overview.lookAt.distanceTo(first.lookAt)).toBeGreaterThan(0);
  });
});

describe('轨段与时长', () => {
  it('相邻轨段首尾相接、数量为 n−1、无重叠', () => {
    expect(PLAN.segments).toHaveLength(ANCHORS.length - 1);

    for (let index = 1; index < PLAN.segments.length; index += 1) {
      expect(PLAN.segments[index]!.uStart).toBeCloseTo(PLAN.segments[index - 1]!.uEnd, 9);
    }

    const total = PLAN.segments.reduce((sum, segment) => sum + segment.length, 0);
    expect(total).toBeCloseTo(PLAN.totalLength, 3);
  });

  it('相邻节点之间可以取到一段正向 leg', () => {
    const leg = createOrbitLeg(PLAN, 'alpha', 'beta', CAMERA_TUNING)!;

    expect(leg.uFrom).toBeLessThan(leg.uTo);
    expect(leg.backward).toBe(false);
    expect(leg.duration).toBeGreaterThanOrEqual(CAMERA_TUNING.minDuration);
  });

  it('反向 leg 标记为 backward，时长仍然合法', () => {
    const leg = createOrbitLeg(PLAN, 'gamma', 'alpha', CAMERA_TUNING)!;

    expect(leg.backward).toBe(true);
    expect(leg.duration).toBeGreaterThanOrEqual(CAMERA_TUNING.minDuration);
  });

  it('同一个节点之间没有 leg（不制造原地飞行）', () => {
    expect(createOrbitLeg(PLAN, 'beta', 'beta', CAMERA_TUNING)).toBeNull();
    expect(createOrbitLeg(PLAN, 'nope', 'beta', CAMERA_TUNING)).toBeNull();
  });

  it('从任意 u 起算也能量出一段 leg（自由改道用）', () => {
    const mid = PLAN.stances.get('alpha')!.u + (PLAN.stances.get('beta')!.u - PLAN.stances.get('alpha')!.u) * 0.5;
    const leg = createOrbitLegFromU(PLAN, mid, 'gamma', CAMERA_TUNING)!;

    expect(leg.uFrom).toBeCloseTo(mid, 9);
    expect(leg.toId).toBe('gamma');
  });

  it('已经停在目标上时返回 null，而不是 0 秒飞行', () => {
    const at = PLAN.stances.get('beta')!.u;
    expect(createOrbitLegFromU(PLAN, at, 'beta', CAMERA_TUNING)).toBeNull();
    expect(MIN_LEG_LENGTH).toBeGreaterThan(0);
  });

  it('入口 leg 从全景机位到第一颗，时长按实际距离推算', () => {
    const leg = createEntryLeg(PLAN, 'alpha', CAMERA_TUNING)!;

    expect(leg.uFrom).toBeCloseTo(leg.uTo, 9);
    expect(leg.duration).toBeGreaterThanOrEqual(CAMERA_TUNING.minDuration);
    expect(leg.duration).toBeLessThanOrEqual(CAMERA_TUNING.maxDuration);
  });

  it('时长：短段用下限，长段受最大速度约束', () => {
    expect(resolveDuration(0, CAMERA_TUNING)).toBeCloseTo(CAMERA_TUNING.minDuration, 6);
    expect(resolveDuration(1000, CAMERA_TUNING)).toBeGreaterThan(CAMERA_TUNING.maxDuration);

    const fast = resolveDuration(2000, CAMERA_TUNING);
    expect(2000 / fast).toBeLessThanOrEqual(CAMERA_TUNING.maxSpeed + 1e-6);
  });
});

describe('高亮覆盖', () => {
  it('相邻一段只覆盖它自己', () => {
    const covered = segmentsCovering(PLAN, 0, PLAN.segments[0]!.uEnd);
    expect(covered).toHaveLength(1);
    expect(covered[0]!.id).toBe('alpha->beta');
  });

  it('跨行到最后一颗会覆盖中间全部轨段', () => {
    const covered = segmentsCovering(PLAN, 0, 1);
    expect(covered).toHaveLength(PLAN.segments.length);
  });

  it('反向区间与正向等效', () => {
    const forward = segmentsCovering(PLAN, 0, 1).map((segment) => segment.id);
    const backward = segmentsCovering(PLAN, 1, 0).map((segment) => segment.id);
    expect(backward).toEqual(forward);
  });
});

describe('采样工具', () => {
  it('u 越界被夹紧，不会抛错', () => {
    const low = sampleOrbitPoint(PLAN, -3, new Vector3());
    const atZero = sampleOrbitPoint(PLAN, 0, new Vector3());
    expect(low.distanceTo(atZero)).toBeLessThan(1e-9);

    const high = sampleOrbitPoint(PLAN, 9, new Vector3());
    const atOne = sampleOrbitPoint(PLAN, 1, new Vector3());
    expect(high.distanceTo(atOne)).toBeLessThan(1e-9);
  });

  it('采样点数 = segments + 1，首尾落在区间端点', () => {
    const points = sampleSegmentPoints(PLAN, 0.2, 0.6, 8);
    expect(points).toHaveLength(9);
    expect(points[0]!.distanceTo(sampleOrbitPoint(PLAN, 0.2, new Vector3()))).toBeLessThan(1e-9);
    expect(points[8]!.distanceTo(sampleOrbitPoint(PLAN, 0.6, new Vector3()))).toBeLessThan(1e-9);
  });
});
