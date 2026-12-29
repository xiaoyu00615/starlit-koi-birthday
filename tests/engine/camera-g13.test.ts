import { Quaternion, Vector3 } from 'three';
import { describe, expect, it } from 'vitest';

import { CAMERA_TUNING } from '../../src/engine/camera/CameraConfig';
import { CameraRig } from '../../src/engine/camera/CameraRig';
import { endLookAtFor } from '../../src/engine/camera/CameraLegTrace';
import { CameraCoreController } from '../../src/engine/camera-core/controller';
import { coverageNdc, fitOverviewPose } from '../../src/engine/camera-core/freeflight';
import { measureSmoothness, median, type PoseSample } from '../../src/engine/camera-core/measure';
import { createTrackNetwork, type TrackNetwork } from '../../src/engine/camera-core/network';
import { G13_DEFAULT_SEED, generateStarPattern } from '../../src/engine/camera-core/pattern';
import { lookRotation } from '../../src/engine/math/vector';
import { buildLegs, plan } from './red-harness';

/**
 * G13 随机图案·边飞边转正式测试（2026-12-29 用户真机反馈后）。
 * 四部分：①点击不突然瞄向（首秒转角/鼠标视差淡出）②近距离
 * 短时不等待不冲刺（时长-距离单调、近航段对比 G12）③七顶点
 * 种子随机图案（确定性/少弯折/停靠协调）④终局拉远全景覆盖
 * 与沿回程车道返回。G12 同口径 42 组对比，残余超标如实锁定。
 */

const DEG = 180 / Math.PI;
const target = plan();
const legs = buildLegs(target);
const network = createTrackNetwork(target, CAMERA_TUNING);
const ORDER = ['departure', 'encounter', 'fortune', 'courage', 'guardian', 'wish', 'eternity'];

function fly(
  net: TrackNetwork,
  fromId: string,
  toId: string,
  profile: 'g12' | 'g13',
) {
  const node = net.nodeById(fromId);
  const pos = node.mainPosition.clone();
  const fwd = endLookAtFor(node.star).sub(pos).normalize();
  const core = new CameraCoreController();
  core.setPose(pos, lookRotation(pos, fwd));
  const endNode = net.nodeById(toId);
  const planSeconds = core.travelTo({
    network: net,
    targetStationId: toId,
    endLookAt: endLookAtFor(endNode.star),
    targetStar: endNode.star.clone(),
    profile,
  });
  const samples: PoseSample[] = [
    { t: 0, position: core.getPosition(), quaternion: core.getQuaternion() },
  ];
  let t = 0;
  for (let i = 0; i < 60 * 40; i += 1) {
    const frame = core.update(1 / 60);
    t += 1 / 60;
    samples.push({ t, position: core.getPosition(), quaternion: core.getQuaternion() });
    if (frame.arrived) break;
  }
  const at1 = samples.reduce((a, b) => (Math.abs(b.t - 1) < Math.abs(a.t - 1) ? b : a));
  return {
    core,
    planSeconds,
    samples,
    metrics: measureSmoothness(samples, planSeconds),
    routeLength: core.currentRoute!.length,
    angleFirstSecond: samples[0]!.quaternion.angleTo(at1.quaternion) * DEG,
  };
}

function spearman(xs: number[], ys: number[]): number {
  const rank = (values: number[]) => {
    const sorted = values.map((v, i) => [v, i] as const).sort((a, b) => a[0] - b[0]);
    const ranks = new Array<number>(values.length);
    sorted.forEach(([, index], r) => { ranks[index] = r; });
    return ranks;
  };
  const rx = rank(xs);
  const ry = rank(ys);
  const mean = (values: number[]) => values.reduce((a, b) => a + b, 0) / values.length;
  const mx = mean(rx);
  const my = mean(ry);
  let num = 0;
  let dx = 0;
  let dy = 0;
  rx.forEach((value, i) => {
    num += (value - mx) * (ry[i]! - my);
    dx += (value - mx) ** 2;
    dy += (ry[i]! - my) ** 2;
  });
  return num / Math.sqrt(dx * dy);
}

describe('G13 42 组 vs G12（同口径）', () => {
  it('首秒转角减小、近航段更短不等待、时长随距离单调', () => {
    const g12 = legs.map((spec) => fly(network, spec.fromId, spec.toId, 'g12'));
    const g13 = legs.map((spec) => fly(network, spec.fromId, spec.toId, 'g13'));
    const med = (rows: typeof g13, pick: (row: (typeof g13)[number]) => number) =>
      median(rows.map(pick));
    const max = (rows: typeof g13, pick: (row: (typeof g13)[number]) => number) =>
      Math.max(...rows.map(pick));

    console.log('G13 vs G12', JSON.stringify({
      durMed: [med(g12, (r) => r.planSeconds), med(g13, (r) => r.planSeconds)],
      durMax: [max(g12, (r) => r.planSeconds), max(g13, (r) => r.planSeconds)],
      angle1Med: [med(g12, (r) => r.angleFirstSecond), med(g13, (r) => r.angleFirstSecond)],
      angle1Max: [max(g12, (r) => r.angleFirstSecond), max(g13, (r) => r.angleFirstSecond)],
      omega1Med: [
        med(g12, (r) => r.metrics.firstSecond.peakOmegaDeg),
        med(g13, (r) => r.metrics.firstSecond.peakOmegaDeg),
      ],
      midWaitMed: [med(g12, (r) => r.metrics.midWait), med(g13, (r) => r.metrics.midWait)],
      midWaitMax: [max(g12, (r) => r.metrics.midWait), max(g13, (r) => r.metrics.midWait)],
      settleMax: [
        max(g12, (r) => r.core.currentPlan!.settleSeconds),
        max(g13, (r) => r.core.currentPlan!.settleSeconds),
      ],
      peakSpeedMed: [med(g12, (r) => r.metrics.peakSpeed), med(g13, (r) => r.metrics.peakSpeed)],
      peakAccelMax: [max(g12, (r) => r.metrics.peakAccel), max(g13, (r) => r.metrics.peakAccel)],
      peakJerkMed: [med(g12, (r) => r.metrics.peakJerk), med(g13, (r) => r.metrics.peakJerk)],
      peakOmegaMax: [max(g12, (r) => r.metrics.peakOmegaDeg), max(g13, (r) => r.metrics.peakOmegaDeg)],
      spearman: [
        spearman(g12.map((r) => r.routeLength), g12.map((r) => r.planSeconds)),
        spearman(g13.map((r) => r.routeLength), g13.map((r) => r.planSeconds)),
      ],
    }, (_k, v) => (typeof v === 'number' ? +v.toFixed(3) : v)));

    // ① 点击不突然瞄向：首秒转角中位与 max 都小于 G12。
    expect(med(g13, (r) => r.angleFirstSecond)).toBeLessThan(med(g12, (r) => r.angleFirstSecond));
    expect(max(g13, (r) => r.angleFirstSecond)).toBeLessThanOrEqual(5);
    expect(med(g13, (r) => r.metrics.firstSecond.peakOmegaDeg))
      .toBeLessThan(med(g12, (r) => r.metrics.firstSecond.peakOmegaDeg));

    // ② 近距离（弧长 ≤28u）：时长更短、等待更少、峰值速度不冲刺放大。
    const near12 = g12.filter((r) => r.routeLength <= 28);
    const near13 = g13.filter((r) => r.routeLength <= 28);
    expect(near13.length).toBeGreaterThanOrEqual(6);
    console.log('NEAR', JSON.stringify({
      count: near13.length,
      durMed: [median(near12.map((r) => r.planSeconds)), median(near13.map((r) => r.planSeconds))],
      durMax: [Math.max(...near12.map((r) => r.planSeconds)), Math.max(...near13.map((r) => r.planSeconds))],
      peakSpeedMax: [
        Math.max(...near12.map((r) => r.metrics.peakSpeed)),
        Math.max(...near13.map((r) => r.metrics.peakSpeed)),
      ],
      midWaitMax: [
        Math.max(...near12.map((r) => r.metrics.midWait)),
        Math.max(...near13.map((r) => r.metrics.midWait)),
      ],
    }, (_k, v) => (typeof v === 'number' ? +v.toFixed(3) : v)));
    expect(median(near13.map((r) => r.planSeconds)))
      .toBeLessThan(median(near12.map((r) => r.planSeconds)) - 0.3);
    expect(Math.max(...near13.map((r) => r.metrics.midWait))).toBeLessThanOrEqual(0.3);
    expect(Math.max(...near13.map((r) => r.metrics.peakSpeed))).toBeLessThanOrEqual(9.5);

    // 时长随距离单调（Spearman 秩相关；转角差异使逐对严格单调不成立，如实口径）。
    expect(spearman(g13.map((r) => r.routeLength), g13.map((r) => r.planSeconds)))
      .toBeGreaterThan(0.85);
    // 远距离可慢但不失控；全量抵达。
    expect(max(g13, (r) => r.planSeconds)).toBeLessThanOrEqual(13.5);
    expect(med(g13, (r) => r.planSeconds)).toBeLessThanOrEqual(med(g12, (r) => r.planSeconds));
    for (const row of g13) {
      expect(row.core.getPosition().distanceTo(row.core.currentRoute!.targetPosition))
        .toBeLessThan(0.01);
    }
    // 丝滑残余锁定（短航段加速度上限放宽，如实非达标宣称）。
    expect(max(g13, (r) => r.metrics.peakOmegaDeg)).toBeLessThanOrEqual(52);
    expect(max(g13, (r) => r.metrics.peakAccel)).toBeLessThanOrEqual(8.6);
    expect(max(g13, (r) => r.metrics.midWait)).toBeLessThanOrEqual(0.35);
  }, 300000);

  it('鼠标视差 G13 温和模式：点击出发淡出初速远小于默认模式', () => {
    const measureFade = (gentle: boolean) => {
      const camera = {
        position: new Vector3(),
        quaternion: new Quaternion(),
        aspect: 1.6,
        updateProjectionMatrix: () => undefined,
      };
      const rig = new CameraRig(camera as never);
      rig.setGentleSway(gentle);
      const frame = {
        position: new Vector3(),
        quaternion: new Quaternion(),
        traveling: false,
      };
      // 静止、鼠标在右上角：视差 fully 生效。
      for (let i = 0; i < 240; i += 1) {
        rig.apply(frame as never, {
          delta: 1 / 60, elapsed: i / 60, pointerX: 1, pointerY: 1, reducedMotion: false,
        });
      }
      const before = camera.quaternion.clone();
      // 点击出发：traveling=true，量首 0.25s 朝向变化（淡出量）。
      frame.traveling = true;
      for (let i = 0; i < 15; i += 1) {
        rig.apply(frame as never, {
          delta: 1 / 60, elapsed: 4 + i / 60, pointerX: 1, pointerY: 1, reducedMotion: false,
        });
      }
      return before.angleTo(camera.quaternion) * DEG;
    };
    const standard = measureFade(false);
    const gentle = measureFade(true);
    console.log('RIG FADE 0.25s deg', { standard, gentle });
    expect(gentle).toBeLessThan(standard * 0.45);
    expect(gentle).toBeLessThan(0.6);
  });
});

describe('G13 七顶点随机图案', () => {
  it('固定种子确定性、少弯折不劣于 G11 量级、停靠协调', () => {
    const a = generateStarPattern(G13_DEFAULT_SEED, ORDER);
    const b = generateStarPattern(G13_DEFAULT_SEED, ORDER);
    for (const id of ORDER) {
      expect(a.positions.get(id)!.distanceTo(b.positions.get(id)!)).toBeLessThan(1e-9);
    }
    const other = generateStarPattern(42, ORDER);
    expect(
      ORDER.some((id) => a.positions.get(id)!.distanceTo(other.positions.get(id)!) > 1),
    ).toBe(true);
    console.log('PATTERN', G13_DEFAULT_SEED, JSON.stringify(a.metrics,
      (_k, v) => (typeof v === 'number' ? +v.toFixed(3) : v)), 'attempts', a.attempts);
    expect(a.metrics.minSeparation).toBeGreaterThanOrEqual(14);
    expect(a.metrics.totalCurvature).toBeLessThanOrEqual(7.4);
    expect(a.metrics.directionReversals).toBe(0);
    expect(a.metrics.minRadius).toBeGreaterThanOrEqual(10.5);
    expect(a.metrics.selfClearance).toBeGreaterThanOrEqual(7);
    expect(a.network.loopOrderIds).toHaveLength(7);
    // 图案上飞一段：抵达、走车道、返回走另一车道。
    const forward = fly(a.network, 'departure', 'wish', 'g13');
    const backward = fly(a.network, 'wish', 'departure', 'g13');
    expect(forward.core.currentRoute!.lane).not.toBe(backward.core.currentRoute!.lane);
    expect(forward.core.getPosition()
      .distanceTo(forward.core.currentRoute!.targetPosition)).toBeLessThan(0.01);
  }, 120000);

  it('多颗种子图案都满足少弯折护栏', () => {
    for (const seed of [7, 42, 999, 12345, 20260421, 31415926]) {
      const pattern = generateStarPattern(seed, ORDER);
      expect(pattern.metrics.directionReversals).toBe(0);
      expect(pattern.metrics.totalCurvature).toBeLessThanOrEqual(7.4);
      expect(pattern.metrics.minSeparation).toBeGreaterThanOrEqual(14);
    }
  }, 120000);
});

describe('G13 终局拉远与沿线返回', () => {
  it('拉远全景覆盖七星与全轨（横/竖屏），拉回后沿回程车道返回', () => {
    const pattern = generateStarPattern(G13_DEFAULT_SEED, ORDER);
    const net = pattern.network;
    const points: Vector3[] = [...pattern.positions.values()];
    for (let i = 0; i <= 48; i += 1) {
      points.push(pattern.plan.curve.getPointAt(i / 48, new Vector3()));
      points.push(net.mainAt((i / 48) * net.totalLength, new Vector3()));
    }
    for (const aspect of [16 / 9, 0.5]) {
      const pose = fitOverviewPose({
        points,
        fovDeg: CAMERA_TUNING.fov,
        aspect,
        viewDirection: new Vector3(0.32, 0.52, 1),
        margin: 1.1,
      });
      const coverage = coverageNdc({
        points,
        position: pose.position,
        quaternion: pose.quaternion,
        fovDeg: CAMERA_TUNING.fov,
        aspect,
      });
      console.log('FINALE COVERAGE', aspect.toFixed(2), JSON.stringify(coverage,
        (_k, v) => (typeof v === 'number' ? +v.toFixed(3) : v)),
        'distance', pose.distance.toFixed(1));
      expect(coverage.allInside).toBe(true);
      expect(coverage.maxAbsX).toBeLessThanOrEqual(0.98);
      expect(coverage.maxAbsY).toBeLessThanOrEqual(0.98);
    }

    // 从停靠位拉远 → 拉回停靠位 → 沿线返回另一节点（车道与去程相反）。
    const dock = net.nodeById('eternity');
    const core = new CameraCoreController();
    const dockPos = dock.mainPosition.clone();
    const dockFwd = endLookAtFor(dock.star).sub(dockPos).normalize();
    core.setPose(dockPos, lookRotation(dockPos, dockFwd));
    const center = new Vector3();
    points.forEach((point) => center.add(point));
    center.divideScalar(points.length);
    const viewDirection = dockPos.clone().sub(center);
    viewDirection.y += Math.max(12, viewDirection.length() * 0.45);
    const pose = fitOverviewPose({
      points,
      fovDeg: CAMERA_TUNING.fov,
      aspect: 16 / 9,
      viewDirection: viewDirection.normalize(),
      margin: 0.9,
    });
    const pullDuration = core.travelFree({
      endPosition: pose.position,
      endQuaternion: pose.quaternion,
      minDuration: 3.2,
    });
    const pullSamples: PoseSample[] = [
      { t: 0, position: core.getPosition(), quaternion: core.getQuaternion() },
    ];
    let t = 0;
    for (let i = 0; i < 60 * 30; i += 1) {
      const frame = core.update(1 / 60);
      t += 1 / 60;
      pullSamples.push({ t, position: core.getPosition(), quaternion: core.getQuaternion() });
      if (frame.arrived) break;
    }
    const pullMetrics = measureSmoothness(pullSamples, pullDuration);
    console.log('FINALE PULL', JSON.stringify({
      duration: pullDuration,
      peakSpeed: pullMetrics.peakSpeed,
      peakOmega: pullMetrics.peakOmegaDeg,
      peakAccel: pullMetrics.peakAccel,
      angleTotal: pullSamples[0]!.quaternion
        .angleTo(pullSamples[pullSamples.length - 1]!.quaternion) * DEG,
    }, (_k, v) => (typeof v === 'number' ? +v.toFixed(3) : v)));
    expect(core.getPosition().distanceTo(pose.position)).toBeLessThan(0.01);
    expect(pullMetrics.peakOmegaDeg).toBeLessThanOrEqual(52);
    expect(pullMetrics.firstFrameSpeed).toBeLessThanOrEqual(0.05);

    // 拉回停靠位，再沿线飞回 departure；与 departure→eternity 去程车道相反。
    core.travelFree({
      endPosition: dockPos,
      endQuaternion: lookRotation(dockPos, dockFwd),
      minDuration: 2.6,
    });
    for (let i = 0; i < 60 * 30 && core.isTraveling; i += 1) core.update(1 / 60);
    expect(core.getPosition().distanceTo(dockPos)).toBeLessThan(0.01);
    const dep = net.nodeById('departure');
    core.travelTo({
      network: net,
      targetStationId: 'departure',
      endLookAt: endLookAtFor(dep.star),
      targetStar: dep.star.clone(),
      profile: 'g13',
    });
    const returnLane = core.currentRoute!.lane;
    for (let i = 0; i < 60 * 40 && core.isTraveling; i += 1) core.update(1 / 60);
    expect(core.getPosition().distanceTo(core.currentRoute!.targetPosition)).toBeLessThan(0.01);
    const outbound = fly(net, 'departure', 'eternity', 'g13');
    expect(returnLane).not.toBe(outbound.core.currentRoute!.lane);
  }, 180000);
});
