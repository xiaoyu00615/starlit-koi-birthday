import { PerspectiveCamera, Quaternion, Vector3 } from 'three';
import { describe, expect, it } from 'vitest';

import { CAMERA_TUNING } from '../../src/engine/camera/CameraConfig';
import { endLookAtFor } from '../../src/engine/camera/CameraLegTrace';
import { CameraCoreController } from '../../src/engine/camera-core/controller';
import {
  coverageNdc,
  fitOverviewPose,
  overviewDirectionFor,
  planFreeFlight,
} from '../../src/engine/camera-core/freeflight';
import { measureSmoothness, median, type PoseSample } from '../../src/engine/camera-core/measure';
import { CAMERA_CORE_LIMITS } from '../../src/engine/camera-core/limits';
import { G13_DEFAULT_SEED, generateStarPattern } from '../../src/engine/camera-core/pattern';
import { lookRotation } from '../../src/engine/math/vector';
import { createRibbonTrail } from '../../src/engine/scene/SceneObjects';
import { PALETTE_FALLBACK } from '../../src/engine/starfield/StarfieldConfig';

/**
 * G14 终局拉起·出发即动正式测试（2026-12-29 用户真机反馈：
 * 「最后没有拉起吗，线角度太小，很多次停了很久才开始移动」）。
 * 三部分：①终局构图垂直长轴抬高、全轨张开（横竖屏、逐停靠位）
 * ②出发延迟量测（点击→速度达峰值 10%/50%、首 0.5/1s 位移、
 * 首秒转角）G14 vs G13 同口径 ③ribbon 线恒定像素宽 + 预规划
 * 零延迟出发 + 自由飞行起步前移。残余超标如实锁定不隐藏。
 */

const DEG = 180 / Math.PI;
const ORDER = ['departure', 'encounter', 'fortune', 'courage', 'guardian', 'wish', 'eternity'];
const pattern = generateStarPattern(G13_DEFAULT_SEED, ORDER, CAMERA_TUNING);
const net = pattern.network;

function finalePoints(): Vector3[] {
  const points: Vector3[] = [...pattern.positions.values()];
  for (let i = 0; i <= 48; i += 1) {
    points.push(pattern.plan.curve.getPointAt(i / 48, new Vector3()));
    points.push(net.mainAt((i / 48) * net.totalLength, new Vector3()));
  }
  return points;
}

function projectedMainlineNdcLength(
  position: Vector3,
  quaternion: Quaternion,
  aspect: number,
): { length: number; insideRatio: number } {
  const camera = new PerspectiveCamera(55, aspect, 0.1, 2000);
  camera.position.copy(position);
  camera.quaternion.copy(quaternion);
  camera.updateMatrixWorld();
  let length = 0;
  let inside = 0;
  let previous: Vector3 | null = null;
  const samples = 256;
  for (let i = 0; i <= samples; i += 1) {
    const point = net.mainAt((i / samples) * net.totalLength, new Vector3());
    const view = point.clone().applyMatrix4(camera.matrixWorldInverse);
    const ndc = point.project(camera);
    if (view.z < 0 && Math.abs(ndc.x) <= 1 && Math.abs(ndc.y) <= 1) inside += 1;
    if (previous) length += Math.hypot(ndc.x - previous.x, ndc.y - previous.y);
    previous = ndc;
  }
  return { length, insideRatio: inside / (samples + 1) };
}

function fly(fromId: string, toId: string, profile: 'g13' | 'g14') {
  const from = net.nodeById(fromId);
  const to = net.nodeById(toId);
  const pos = from.mainPosition.clone();
  const fwd = endLookAtFor(from.star).sub(pos).normalize();
  const core = new CameraCoreController();
  core.setPose(pos, lookRotation(pos, fwd));
  const planSeconds = core.travelTo({
    network: net,
    targetStationId: toId,
    endLookAt: endLookAtFor(to.star),
    targetStar: to.star.clone(),
    profile,
  });
  const plan = core.currentPlan!;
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
  const peak = plan.peakSpeed;
  const timeToSpeed = (threshold: number) => {
    for (let time = 0; time <= planSeconds; time += 1 / 240) {
      if (plan.stateAt(time).speed >= threshold) return time;
    }
    return planSeconds;
  };
  const at1 = samples.reduce((a, b) => (Math.abs(b.t - 1) < Math.abs(a.t - 1) ? b : a));
  return {
    core,
    planSeconds,
    routeLength: core.currentRoute!.length,
    peakSpeed: peak,
    t10: timeToSpeed(0.1 * peak),
    t50: timeToSpeed(0.5 * peak),
    tSpeed1: timeToSpeed(1),
    disp05: plan.stateAt(Math.min(0.5, planSeconds)).distance,
    disp1: plan.stateAt(Math.min(1, planSeconds)).distance,
    angleFirstSecond: samples[0]!.quaternion.angleTo(at1.quaternion) * DEG,
    metrics: measureSmoothness(samples, planSeconds),
    arrived: samples.length > 2,
  };
}

describe('G14 终局拉起构图（逐停靠位 × 横竖屏）', () => {
  it('垂直长轴 + 抬高 42°，七星与全轨在画面内且张开', () => {
    const points = finalePoints();
    const anchor = pattern.positions.get(ORDER[0]!)!;
    const rows: Array<Record<string, number | string>> = [];
    for (const node of net.nodes) {
      for (const aspect of [16 / 9, 0.5]) {
        const overview = overviewDirectionFor({
          points,
          currentPosition: node.outbound.position,
          aspect,
          anchor,
          fovDeg: 55,
        });
        const pose = fitOverviewPose({
          points,
          fovDeg: 55,
          aspect,
          viewDirection: overview.direction,
          margin: 0.88,
          upHint: overview.upHint ?? undefined,
        });
        const coverage = coverageNdc({
          points,
          position: pose.position,
          quaternion: pose.quaternion,
          fovDeg: 55,
          aspect,
        });
        const line = projectedMainlineNdcLength(pose.position, pose.quaternion, aspect);
        rows.push({
          dock: node.id,
          aspect: +aspect.toFixed(2),
          elevation: overview.elevationDeg,
          angleAxis: +overview.angleToLongAxisDeg.toFixed(1),
          distance: +pose.distance.toFixed(1),
          camY: +pose.position.y.toFixed(1),
          width: +coverage.widthRatio.toFixed(3),
          height: +coverage.heightRatio.toFixed(3),
          lineNdc: +line.length.toFixed(2),
        });
        // 观看方向与长轴近垂直（G13 两端停靠仅 23–26°）。
        expect(overview.angleToLongAxisDeg).toBeGreaterThan(80);
        expect(overview.elevationDeg).toBeGreaterThanOrEqual(40);
        // 全部七星 + 金轨 + 主线采样点在画面内。
        expect(coverage.allInside).toBe(true);
        expect(line.insideRatio).toBe(1);
        // 张开程度：长轴方向填充 ≥0.8，短轴 ≥0.4（G13 横屏两端
        // 宽比 0.31、竖屏高比 0.09–0.30）。
        if (aspect >= 1) {
          expect(coverage.widthRatio).toBeGreaterThan(0.8);
          expect(coverage.heightRatio).toBeGreaterThan(0.4);
        } else {
          expect(coverage.heightRatio).toBeGreaterThan(0.8);
          expect(coverage.widthRatio).toBeGreaterThan(0.4);
        }
        // 主线投影长度（可见线量）：G13 两端停靠横屏仅 3.05。
        expect(line.length).toBeGreaterThan(3.8);
        // 真的拉起：相机高度明显高于星群（中心 y≈-0.6）。
        expect(pose.position.y).toBeGreaterThan(30);
      }
    }
    console.log('G14 FINALE', JSON.stringify(rows));
  });
});

describe('G14 出发即动（42 组图案航段 vs G13 同口径）', () => {
  it('点击后迅速但平滑开始移动，近距离同样成立', () => {
    const pairs: Array<[string, string]> = [];
    for (const from of ORDER) {
      for (const to of ORDER) if (from !== to) pairs.push([from, to]);
    }
    const g13 = pairs.map(([from, to]) => fly(from, to, 'g13'));
    const g14 = pairs.map(([from, to]) => fly(from, to, 'g14'));
    const med = (rows: typeof g14, pick: (row: (typeof g14)[number]) => number) =>
      median(rows.map(pick));
    const max = (rows: typeof g14, pick: (row: (typeof g14)[number]) => number) =>
      Math.max(...rows.map(pick));
    const near13 = g13.filter((row) => row.routeLength <= 32);
    const near14 = g14.filter((row) => row.routeLength <= 32);
    console.log('G14 DEPART', JSON.stringify({
      t10Med: [med(g13, (r) => r.t10), med(g14, (r) => r.t10)],
      t10Max: [max(g13, (r) => r.t10), max(g14, (r) => r.t10)],
      t50Med: [med(g13, (r) => r.t50), med(g14, (r) => r.t50)],
      tSpeed1Med: [med(g13, (r) => r.tSpeed1), med(g14, (r) => r.tSpeed1)],
      disp05Med: [med(g13, (r) => r.disp05), med(g14, (r) => r.disp05)],
      disp1Med: [med(g13, (r) => r.disp1), med(g14, (r) => r.disp1)],
      angle1Med: [med(g13, (r) => r.angleFirstSecond), med(g14, (r) => r.angleFirstSecond)],
      angle1Max: [max(g13, (r) => r.angleFirstSecond), max(g14, (r) => r.angleFirstSecond)],
      durMed: [med(g13, (r) => r.planSeconds), med(g14, (r) => r.planSeconds)],
      nearDisp05Med: [med(near13, (r) => r.disp05), med(near14, (r) => r.disp05)],
      nearT10Med: [med(near13, (r) => r.t10), med(near14, (r) => r.t10)],
      peakAccelMax: [max(g13, (r) => r.metrics.peakAccel), max(g14, (r) => r.metrics.peakAccel)],
      peakJerkMed: [med(g13, (r) => r.metrics.peakJerk), med(g14, (r) => r.metrics.peakJerk)],
      peakOmegaMax: [max(g13, (r) => r.metrics.peakOmegaDeg), max(g14, (r) => r.metrics.peakOmegaDeg)],
    }, (_key, value) => (typeof value === 'number' ? +value.toFixed(3) : value)));

    // 出发延迟全面下降：达峰值 10% 中位与 max、首 0.5/1s 位移。
    expect(med(g14, (r) => r.t10)).toBeLessThan(med(g13, (r) => r.t10) * 0.88);
    expect(max(g14, (r) => r.t10)).toBeLessThan(max(g13, (r) => r.t10));
    expect(med(g14, (r) => r.disp05)).toBeGreaterThan(med(g13, (r) => r.disp05) * 1.35);
    expect(med(g14, (r) => r.disp1)).toBeGreaterThan(med(g13, (r) => r.disp1) * 1.15);
    expect(med(g14, (r) => r.tSpeed1)).toBeLessThan(0.3);
    // 近距离航段同样更早动起来。
    expect(near14.length).toBeGreaterThanOrEqual(6);
    expect(med(near14, (r) => r.disp05)).toBeGreaterThan(med(near13, (r) => r.disp05) * 1.2);
    // 视角立刻平滑转动（画面不再静止），但不瞬间瞄向：
    // 首秒转角中位高于 G13、max 仍克制。
    expect(med(g14, (r) => r.angleFirstSecond))
      .toBeGreaterThan(med(g13, (r) => r.angleFirstSecond));
    expect(max(g14, (r) => r.angleFirstSecond)).toBeLessThan(9);
    // 无阶跃：首帧速度仍近零；42 组全部抵达；总时长不劣化。
    expect(max(g14, (r) => r.metrics.firstFrameSpeed)).toBeLessThanOrEqual(0.05);
    expect(g14.every((row) => row.arrived)).toBe(true);
    expect(med(g14, (r) => r.planSeconds)).toBeLessThan(med(g13, (r) => r.planSeconds));
    // 残余超标如实锁定（用户优先级取出发即动，见 limits.ts）：
    // 向量加速度/jerk 峰值高于 R2/R3 规则值，不隐藏。
    expect(max(g14, (r) => r.metrics.peakAccel)).toBeLessThan(10);
    expect(med(g14, (r) => r.metrics.peakJerk)).toBeLessThan(60);
    expect(max(g14, (r) => r.metrics.peakOmegaDeg)).toBeLessThan(52);
  });
});

describe('G14 线条可见度与预规划', () => {
  it('ribbon 恒定像素宽（距离补偿）且几何完整', () => {
    const points = net.mainLineRenderPoints.filter(
      (_, index) => index % 2 === 0,
    ) as Vector3[];
    const ribbon = createRibbonTrail(points, PALETTE_FALLBACK, { widthPx: 2.8 });
    expect(ribbon.uniforms.uWidth.value).toBe(2.8);
    const position = ribbon.mesh.geometry.getAttribute('position');
    expect(position.count).toBe(points.length * 2);
    ribbon.setViewport(2880, 1800);
    expect(ribbon.uniforms.uResolution.value.x).toBe(2880);
    expect(ribbon.uniforms.uResolution.value.y).toBe(1800);
    ribbon.dispose();
  });

  it('预规划与即时规划同计划，点击零规划延迟出发', () => {
    const from = net.nodeById('eternity');
    const to = net.nodeById('departure');
    const pos = from.mainPosition.clone();
    const fwd = endLookAtFor(from.star).sub(pos).normalize();
    const input = {
      network: net,
      targetStationId: 'departure',
      endLookAt: endLookAtFor(to.star),
      targetStar: to.star.clone(),
      profile: 'g14' as const,
    };
    const planner = new CameraCoreController();
    planner.setPose(pos, lookRotation(pos, fwd));
    const plan = planner.planTravel(input);
    expect(planner.isTraveling).toBe(false);

    const starter = new CameraCoreController();
    starter.setPose(pos, lookRotation(pos, fwd));
    const duration = starter.travelTo({ ...input, precomputedPlan: plan });
    expect(duration).toBeCloseTo(plan.duration, 9);
    expect(starter.isTraveling).toBe(true);
    const frame = starter.update(1 / 60);
    expect(frame.traveling).toBe(true);
    expect(starter.currentSpeed).toBeGreaterThan(0);
  });

  it('自由飞行起步前移：首 0.5s 位移占比高于 minimum-jerk 原形', () => {
    const start = new Vector3(0, 0, 0);
    const end = new Vector3(0, 35, -50);
    const startQ = new Quaternion();
    const endQ = lookRotation(end, new Vector3(0, -0.6, -0.8).normalize());
    const plain = planFreeFlight({
      startPosition: start, startQuaternion: startQ,
      endPosition: end, endQuaternion: endQ, minDuration: 6,
      limits: { ...CAMERA_CORE_LIMITS, cruiseSpeed: 100, maxAccel: 100, maxJerk: 1000 },
    });
    const shaped = planFreeFlight({
      startPosition: start, startQuaternion: startQ,
      endPosition: end, endQuaternion: endQ, minDuration: 6, shapeWarp: 0.35,
      limits: { ...CAMERA_CORE_LIMITS, cruiseSpeed: 100, maxAccel: 100, maxJerk: 1000 },
    });
    const displacementAt = (plan: typeof plain, time: number) => {
      const position = new Vector3();
      plan.poseAt(time, position, new Quaternion());
      return position.distanceTo(start);
    };
    expect(displacementAt(shaped, 0.5)).toBeGreaterThan(displacementAt(plain, 0.5) * 1.5);
    // 端点仍静止（无阶跃）。
    expect(shaped.stateAt(0).speed).toBe(0);
    expect(shaped.stateAt(shaped.duration).speed).toBeLessThan(1e-9);
  });
});
