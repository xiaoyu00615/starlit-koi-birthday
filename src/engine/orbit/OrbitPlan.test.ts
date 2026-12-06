import { Vector3 } from 'three';
import { describe, expect, it } from 'vitest';

import { CAMERA_TUNING } from '../camera/CameraConfig';
import { CameraMotion } from '../camera/CameraMotion';
import { EASE_IN_OUT_CUBIC_PEAK_RATE, easeInOutCubic } from '../math/easing';
import { lookRotation } from '../math/vector';

import {
  createEntryLeg,
  createOrbitLeg,
  createOrbitLegFromU,
  createOrbitPlan,
  instantaneousSpeedLimit,
  legMeanSpeed,
  resolveDuration,
  sampleOrbitPoint,
  sampleSegmentPoints,
  segmentsCovering,
  MIN_LEG_LENGTH,
  type OrbitLeg,
} from './OrbitPlan';
import { COMPANION, OrbitSampler } from './OrbitSampler';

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
      expect(distance).toBeLessThanOrEqual(COMPANION.endpointOffset);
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

  it('入口 leg 走的是引导线本身：没有主轨道参数，长度就是直线距离', () => {
    const leg = createEntryLeg(PLAN, 'alpha', CAMERA_TUNING)!;

    expect(leg.kind).toBe('entry');
    // 关键回归：旧实现把入口段写成 uFrom === uTo 的零长度轨段，
    // 位置却由「起点偏差补偿」把镜头从全景机位拖过来——遥测自相矛盾。
    // 现在入口段根本没有主轨道参数字段。
    expect(Object.hasOwn(leg, 'uFrom')).toBe(false);
    expect(Object.hasOwn(leg, 'uTo')).toBe(false);
    expect(leg.arcLength).toBeCloseTo(
      PLAN.overview.position.distanceTo(PLAN.stances.get('alpha')!.position),
      9,
    );
    expect(leg.duration).toBeGreaterThanOrEqual(CAMERA_TUNING.minDuration);
    expect(leg.duration).toBeLessThanOrEqual(CAMERA_TUNING.maxDuration);
  });

  it('入口引导线：起点是全景机位、终点是第一颗的停靠位、方向是单位向量', () => {
    const { entry } = PLAN;
    const first = PLAN.stances.get('alpha')!;

    expect(entry.fromId).toBe('overview');
    expect(entry.toId).toBe('alpha');
    expect(entry.from.distanceTo(PLAN.overview.position)).toBeLessThan(1e-9);
    expect(entry.to.distanceTo(first.position)).toBeLessThan(1e-9);
    expect(entry.direction.length()).toBeCloseTo(1, 9);
    expect(entry.length).toBeCloseTo(entry.from.distanceTo(entry.to), 9);
    expect(entry.length).toBeGreaterThan(MIN_LEG_LENGTH);
  });

  it('时长：短段用下限，长段受最大平均速度约束', () => {
    expect(resolveDuration(0, CAMERA_TUNING)).toBeCloseTo(CAMERA_TUNING.minDuration, 6);
    expect(resolveDuration(1000, CAMERA_TUNING)).toBeGreaterThan(CAMERA_TUNING.maxDuration);

    const fast = resolveDuration(2000, CAMERA_TUNING);
    expect(2000 / fast).toBeLessThanOrEqual(CAMERA_TUNING.maxMeanSpeed + 1e-6);
  });
});

/**
 * 速度语义（M01-R1.2 / P5）。
 *
 * `maxMeanSpeed` 约束的是**平均**速度；位移进度用 `easeInOutCubic`，
 * 其导数峰值是 3，所以瞬时峰值 = 平均 × 3 才是真正的上界。
 * 这组用例把三种极端航段都跑一遍：最短、最长、入场。
 */
describe('速度语义：平均速度 vs 瞬时峰值', () => {
  /** 用逐帧差分测真实瞬时峰值速度（60fps，与渲染一致）。 */
  const measurePeakSpeed = (leg: OrbitLeg): number => {
    const motion = new CameraMotion({ sampler: new OrbitSampler(PLAN, CAMERA_TUNING) });
    const fromId = leg.kind === 'rail' ? leg.fromId : 'overview';
    const fromStance = PLAN.stances.get(fromId);
    const start = fromStance ? fromStance.position.clone() : PLAN.overview.position.clone();
    const direction = new Vector3()
      .subVectors(PLAN.stances.get(leg.toId)!.lookAt, start)
      .normalize();
    motion.setPose(start, lookRotation(start, direction), fromStance ? fromStance.u : null);
    motion.travelOrbit(leg, PLAN.stances.get(leg.toId)!.lookAt.clone());

    let previous = motion.getPosition();
    let peak = 0;
    for (let frame = 0; frame < 4000; frame += 1) {
      const current = motion.update(1 / 60);
      peak = Math.max(peak, current.position.distanceTo(previous) * 60);
      previous = current.position.clone();
      if (current.arrived) break;
    }
    return peak;
  };

  it('缓动导数峰值确实是 3（不是凭感觉写的系数）', () => {
    const h = 1e-6;
    // 在 t = 0.5 两侧取中心差分；easeInOutCubic 在 0.5 处一阶导连续。
    const left = (easeInOutCubic(0.5) - easeInOutCubic(0.5 - h)) / h;
    const right = (easeInOutCubic(0.5 + h) - easeInOutCubic(0.5)) / h;

    expect(left).toBeCloseTo(EASE_IN_OUT_CUBIC_PEAK_RATE, 4);
    expect(right).toBeCloseTo(EASE_IN_OUT_CUBIC_PEAK_RATE, 4);
    // 端点导数为 0：所以「平均 = 峰值 / 3」不是巧合，是这条曲线的性质。
    expect((easeInOutCubic(h) - easeInOutCubic(0)) / h).toBeCloseTo(0, 3);
  });

  it('最短航段：卡在下限时长，平均速度不超限，峰值来自伴轨偏移而非弧长', () => {
    const shortPlan = createOrbitPlan(
      [
        { id: 'a', position: [0, 0, 0] as const },
        { id: 'b', position: [1.2, 0.2, -0.9] as const },
      ],
      CAMERA_TUNING,
    );
    const leg = createOrbitLeg(shortPlan, 'a', 'b', CAMERA_TUNING)!;

    expect(leg.duration).toBeCloseTo(CAMERA_TUNING.minDuration, 6);
    expect(legMeanSpeed(leg)).toBeLessThanOrEqual(CAMERA_TUNING.maxMeanSpeed + 1e-6);

    const motion = new CameraMotion({ sampler: new OrbitSampler(shortPlan, CAMERA_TUNING) });
    const stance = shortPlan.stances.get('a')!;
    const direction = new Vector3().subVectors(stance.lookAt, stance.position).normalize();
    motion.setPose(stance.position.clone(), lookRotation(stance.position, direction), stance.u);
    motion.travelOrbit(leg, shortPlan.stances.get('b')!.lookAt.clone());

    let previous = motion.getPosition();
    let peak = 0;
    for (let frame = 0; frame < 4000; frame += 1) {
      const current = motion.update(1 / 60);
      peak = Math.max(peak, current.position.distanceTo(previous) * 60);
      previous = current.position.clone();
      if (current.arrived) break;
    }

    expect(peak).toBeLessThanOrEqual(instantaneousSpeedLimit() + 1e-6);
    // 判别力：短航段的峰值确实不是「弧长 × 3」能解释的——它是伴轨偏移
    // 在两端收拢 / 张开造成的，这正是本轮要把语义写清楚的原因。
    expect(peak).toBeGreaterThan(legMeanSpeed(leg) * EASE_IN_OUT_CUBIC_PEAK_RATE * 2);
  });

  it('最长航段：平均速度被 maxMeanSpeed 顶满，峰值贴着解析上界', () => {
    // 300 单位的一段：natural 时长被 maxDuration 夹住，于是 speedFloor 生效。
    const longPlan = createOrbitPlan(
      [
        { id: 'a', position: [0, 0, 0] as const },
        { id: 'b', position: [0, 0, -300] as const },
      ],
      CAMERA_TUNING,
    );
    const leg = createOrbitLegFromU(longPlan, 0, 'b', CAMERA_TUNING)!;

    expect(legMeanSpeed(leg)).toBeCloseTo(CAMERA_TUNING.maxMeanSpeed, 6);
    expect(leg.duration).toBeCloseTo(300 / CAMERA_TUNING.maxMeanSpeed, 6);

    const motion = new CameraMotion({ sampler: new OrbitSampler(longPlan, CAMERA_TUNING) });
    const stance = longPlan.stances.get('a')!;
    const direction = new Vector3().subVectors(stance.lookAt, stance.position).normalize();
    motion.setPose(stance.position.clone(), lookRotation(stance.position, direction), stance.u);
    motion.travelOrbit(leg, longPlan.stances.get('b')!.lookAt.clone());

    let previous = motion.getPosition();
    let peak = 0;
    for (let frame = 0; frame < 6000; frame += 1) {
      const current = motion.update(1 / 60);
      peak = Math.max(peak, current.position.distanceTo(previous) * 60);
      previous = current.position.clone();
      if (current.arrived) break;
    }

    // 60fps 采样的最大值落在解析峰值之下（离散化只会低估），0.5 是采样余量。
    expect(peak).toBeLessThanOrEqual(instantaneousSpeedLimit() + 0.5);
    expect(peak).toBeGreaterThan(CAMERA_TUNING.maxMeanSpeed * 2.5);
  });

  it('入场段：长度按引导线直线距离算，平均与峰值都不超限', () => {
    const leg = createEntryLeg(PLAN, 'alpha', CAMERA_TUNING)!;

    expect(leg.arcLength).toBeCloseTo(PLAN.entry.length, 9);
    expect(legMeanSpeed(leg)).toBeLessThanOrEqual(CAMERA_TUNING.maxMeanSpeed + 1e-6);

    const peak = measurePeakSpeed(leg);
    expect(peak).toBeLessThanOrEqual(instantaneousSpeedLimit() + 1e-6);
    // 旧实现把入场写成「45% 走完 100% 距离」的补偿冲刺，实测峰值 71.0；
    // 现在沿引导线匀速缓动，峰值必须落在平均速度量级附近。
    expect(peak).toBeLessThan(CAMERA_TUNING.maxMeanSpeed);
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
