import { Vector3 } from 'three';
import { describe, expect, it } from 'vitest';

import { CAMERA_TUNING } from './CameraConfig';
import {
  buildRouteCurve,
  buildTravelCurve,
  computeArrivalPoses,
  computeOverviewPose,
  sampleRoute,
  type NodeAnchor,
} from './CameraPath';

const ANCHORS: readonly NodeAnchor[] = [
  { id: 'a', position: [0, 0, 0] },
  { id: 'b', position: [7.6, 2.2, -11.5] },
  { id: 'c', position: [-6.4, 3.4, -21.5] },
  { id: 'd', position: [4.6, -2.7, -31.5] },
];

describe('buildRouteCurve：航线几何', () => {
  it('曲线精确穿过首尾节点', () => {
    const curve = buildRouteCurve(ANCHORS);
    const head = curve.getPointAt(0);
    const tail = curve.getPointAt(1);

    expect(head.distanceTo(new Vector3(...ANCHORS[0]!.position))).toBeLessThan(1e-6);
    expect(tail.distanceTo(new Vector3(...ANCHORS.at(-1)!.position))).toBeLessThan(1e-6);
  });

  it('弧长参数化有效：等参数采样的步长彼此接近', () => {
    const curve = buildRouteCurve(ANCHORS);
    expect(curve.arcLengthDivisions).toBe(CAMERA_TUNING.arcLengthDivisions);

    const steps: number[] = [];
    let previous = curve.getPointAt(0);
    for (let index = 1; index <= 40; index += 1) {
      const point = curve.getPointAt(index / 40);
      steps.push(point.distanceTo(previous));
      previous = point;
    }

    const mean = steps.reduce((sum, step) => sum + step, 0) / steps.length;
    const worst = Math.max(...steps.map((step) => Math.abs(step - mean)));

    // getPointAt 是等弧长采样；若退化成 getPoint(t)，这里会有数倍差异。
    expect(worst / mean).toBeLessThan(0.25);
  });

  it('曲线连续：相邻采样点位移平滑、无跳点', () => {
    const curve = buildRouteCurve(ANCHORS);
    const { points } = sampleRoute(curve, 240);

    const steps: number[] = [];
    for (let index = 1; index < points.length; index += 1) {
      steps.push(points[index]!.distanceTo(points[index - 1]!));
    }

    const mean = steps.reduce((sum, step) => sum + step, 0) / steps.length;
    expect(Math.max(...steps) / mean).toBeLessThan(2.5);
  });
});

describe('computeArrivalPoses：抵达机位', () => {
  it('每个节点都有一个机位，切线是单位向量', () => {
    const poses = computeArrivalPoses(ANCHORS);
    expect(poses).toHaveLength(ANCHORS.length);

    for (const pose of poses) {
      expect(pose.tangent.length()).toBeCloseTo(1, 6);
      expect(Number.isFinite(pose.position.x)).toBe(true);
    }
  });

  it('镜头停在节点的来路一侧，并沿切线反向退开停留距离', () => {
    const poses = computeArrivalPoses(ANCHORS);

    poses.forEach((pose, index) => {
      const node = new Vector3(...ANCHORS[index]!.position);
      const offset = new Vector3().subVectors(pose.position, node);

      // 机位在节点的「来路」一侧：与切线反向，所以抵达后继续前进不需要回头。
      expect(offset.dot(pose.tangent)).toBeLessThan(0);
      // 沿切线的投影 = −停留距离 + 抬升在切线上的分量。
      expect(offset.dot(pose.tangent)).toBeCloseTo(
        -CAMERA_TUNING.arrivalDistance + CAMERA_TUNING.arrivalRise * pose.tangent.y,
        6,
      );
      // 视线落点就是节点本身。
      expect(pose.lookAt.distanceTo(node)).toBeLessThan(1e-9);
    });
  });

  it('抬升量独立于航线坡度：机位 = 节点 − 切线×停留距离 + 竖直抬升', () => {
    const poses = computeArrivalPoses(ANCHORS);

    poses.forEach((pose, index) => {
      const node = new Vector3(...ANCHORS[index]!.position);
      const offset = new Vector3().subVectors(pose.position, node);

      // 除切线退让外，唯一的额外偏移是固定的竖直抬升。
      // 航线向上时交点自然更低，所以不能断言 position.y > node.y。
      const expected = pose.tangent
        .clone()
        .multiplyScalar(-CAMERA_TUNING.arrivalDistance)
        .add(new Vector3(0, CAMERA_TUNING.arrivalRise, 0));

      expect(offset.distanceTo(expected)).toBeLessThan(1e-6);
      expect(offset.y - -pose.tangent.y * CAMERA_TUNING.arrivalDistance).toBeCloseTo(
        CAMERA_TUNING.arrivalRise,
        6,
      );
    });
  });

  it('机位与节点的距离等于配置的停留距离（水平方向）', () => {
    const poses = computeArrivalPoses(ANCHORS);

    poses.forEach((pose, index) => {
      const node = new Vector3(...ANCHORS[index]!.position);
      const offset = new Vector3().subVectors(pose.position, node);
      const horizontal = Math.hypot(offset.x, offset.z);
      const expected = CAMERA_TUNING.arrivalDistance * Math.hypot(pose.tangent.x, pose.tangent.z);

      expect(horizontal).toBeCloseTo(expected, 4);
      expect(offset.y - -pose.tangent.y * CAMERA_TUNING.arrivalDistance).toBeCloseTo(
        CAMERA_TUNING.arrivalRise,
        6,
      );
    });
  });
});

describe('computeOverviewPose：首页全景', () => {
  it('退到航线起点更远处并抬高，视线朝航线纵深', () => {
    const overview = computeOverviewPose(ANCHORS);
    const first = computeArrivalPoses(ANCHORS)[0]!;
    const origin = new Vector3(...ANCHORS[0]!.position);

    expect(overview.position.distanceTo(origin)).toBeGreaterThan(
      first.position.distanceTo(origin),
    );
    expect(overview.position.y).toBeGreaterThan(first.position.y);
    expect(overview.lookAt.distanceTo(origin)).toBeGreaterThan(0);
  });

  it('空节点数组抛错，不返回一个假机位', () => {
    expect(() => computeOverviewPose([])).toThrow();
  });
});

describe('buildTravelCurve：单段飞行', () => {
  const from = new Vector3(0, 1, 12);
  const to = new Vector3(-3, 2.5, -6);
  const forward = new Vector3(0, 0, -1);

  it('端点与起终点严格重合', () => {
    const curve = buildTravelCurve(from, to, forward);

    expect(curve.getPointAt(0).distanceTo(from)).toBeLessThan(1e-6);
    expect(curve.getPointAt(1).distanceTo(to)).toBeLessThan(1e-6);
  });

  it('中段有横向偏移：不是两点之间的死直线', () => {
    const curve = buildTravelCurve(from, to, forward);
    const middle = curve.getPointAt(0.5);

    const direct = new Vector3().addVectors(from, to).multiplyScalar(0.5);
    const span = new Vector3().subVectors(to, from);
    const axisDistance = new Vector3()
      .subVectors(middle, direct)
      .addScaledVector(span.clone().normalize(), -middle.clone().sub(direct).dot(span.clone().normalize()))
      .length();

    expect(axisDistance).toBeGreaterThan(0.05);
  });

  it('起点速度方向与当前镜头朝向一致：不会先横甩再走', () => {
    const curve = buildTravelCurve(from, to, forward);
    const startTangent = curve.getTangentAt(0).normalize();

    expect(startTangent.dot(forward.clone().normalize())).toBeGreaterThan(0.6);
  });

  it('朝向与位移几乎反向时仍返回有限曲线（safeNormalize 兜底）', () => {
    const curve = buildTravelCurve(to, from, new Vector3(1, 0, 0));
    const length = curve.getLength();

    expect(Number.isFinite(length)).toBe(true);
    expect(length).toBeGreaterThan(0);
  });
});

describe('sampleRoute：光轨采样', () => {
  it('返回的累计距离单调递增，总量与曲线长度一致', () => {
    const curve = buildRouteCurve(ANCHORS);
    const { points, total, distances } = sampleRoute(curve, 120);

    expect(points).toHaveLength(121);
    expect(distances).toHaveLength(121);

    for (let index = 1; index < distances.length; index += 1) {
      expect(distances[index]!).toBeGreaterThanOrEqual(distances[index - 1]!);
    }

    expect(total).toBeCloseTo(curve.getLength(), 1);
  });
});
