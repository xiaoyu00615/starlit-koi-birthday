import { Vector3 } from 'three';
import { describe, expect, it } from 'vitest';

import { CAMERA_TUNING } from '../../src/engine/camera/CameraConfig';
import { endLookAtFor } from '../../src/engine/camera/CameraLegTrace';
import { CameraCoreController } from '../../src/engine/camera-core/controller';
import {
  buildDebugGeometry,
  serializeDebugSnapshot,
} from '../../src/engine/camera-core/debug';
import { CAMERA_CORE_LIMITS } from '../../src/engine/camera-core/limits';
import { measureSmoothness, median, type PoseSample } from '../../src/engine/camera-core/measure';
import { createTrackNetwork, LANE_OFFSET } from '../../src/engine/camera-core/network';
import { buildRoute } from '../../src/engine/camera-core/route';
import { lookRotation } from '../../src/engine/math/vector';
import { buildLegs, plan } from './red-harness';

/**
 * G12 新摄影机核心 + 节点生成正式测试。
 *
 * 口径：主线停靠点出发 → 目标车道停靠位（42 组有向航段），60fps
 * 采样真实交付位姿有限差分（与丝滑规则 R1–R14 同口径）。
 *
 * 残余超标如实锁定为「退化上限」而非宣称达标：线 jerk（R3≤22）
 * 中位约 24、角 jerk（R6≤160）个别航段约 310、时长中位（R14
 * ≤7.74s）约 8.7s 尚未达标，见 G12 报告；这里的阈值只防退化。
 */

const target = plan();
const legs = buildLegs(target);
const network = createTrackNetwork(target, CAMERA_TUNING);

function dockPose(id: string, lane: 'outbound' | 'return' | 'main') {
  const node = network.nodeById(id);
  const position = lane === 'main' ? node.mainPosition.clone() : node[lane].position.clone();
  const forward = endLookAtFor(node.star).sub(position).normalize();
  return { node, position, quaternion: lookRotation(position, forward) };
}

function fly(fromId: string, toId: string, dt = 1 / 60) {
  const start = dockPose(fromId, 'main');
  const core = new CameraCoreController();
  core.setPose(start.position, start.quaternion);
  const endNode = network.nodeById(toId);
  const planSeconds = core.travelTo({
    network,
    targetStationId: toId,
    endLookAt: endLookAtFor(endNode.star),
    targetStar: endNode.star.clone(),
  });
  const samples: PoseSample[] = [
    { t: 0, position: core.getPosition(), quaternion: core.getQuaternion() },
  ];
  let t = 0;
  for (let i = 0; i < Math.ceil(40 / dt); i += 1) {
    const frame = core.update(dt);
    t += dt;
    samples.push({ t, position: core.getPosition(), quaternion: core.getQuaternion() });
    if (frame.arrived) break;
  }
  return { core, planSeconds, samples, endNode };
}

describe('G12 节点生成（主线/双车道/停靠节点）', () => {
  it('主线保留 G11 少弯折形态：偏差小、最小半径远大于车道偏移、无自交', () => {
    expect(network.mainlineDeviation).toBeLessThan(0.05);
    expect(network.minRadius).toBeGreaterThan(12);
    expect(LANE_OFFSET / network.minRadius).toBeLessThan(0.05);
    expect(network.selfClearance.main).toBeGreaterThan(8);
    expect(network.selfClearance.outbound).toBeGreaterThan(8);
    expect(network.selfClearance.return).toBeGreaterThan(8);
    expect(network.loopOrderIds).toHaveLength(7);
    expect(network.totalLength).toBeGreaterThan(180);
    expect(network.totalLength).toBeLessThan(210);
  });

  it('每星去/回两个停靠位相距 2δ，构图朝向星辰，投影可逆', () => {
    for (const node of network.nodes) {
      expect(node.outbound.position.distanceTo(node.return.position))
        .toBeCloseTo(2 * LANE_OFFSET, 6);
      expect(node.outbound.offset).toBeCloseTo(LANE_OFFSET, 9);
      expect(node.return.offset).toBeCloseTo(-LANE_OFFSET, 9);
      const projection = network.project(node.mainPosition);
      expect(projection.distance).toBeLessThan(1e-6);
      expect(Math.abs(network.shortestDelta(projection.s, node.s))).toBeLessThan(1e-4);
      const main = network.mainAt(node.s, new Vector3());
      expect(main.distanceTo(node.mainPosition)).toBeLessThan(1e-6);
    }
  });

  it('返回走回程车道：同星对去/回车道相反、停靠位不同', () => {
    const forward = fly('wish', 'courage');
    const backward = fly('courage', 'wish');
    expect(forward.core.currentRoute!.lane).not.toBe(backward.core.currentRoute!.lane);
    expect(
      forward.core.currentRoute!.targetPosition
        .distanceTo(backward.core.getPosition()),
    ).toBeGreaterThan(0);
    const wish = network.nodeById('wish');
    const courage = network.nodeById('courage');
    expect(wish.outbound.position.distanceTo(wish.return.position)).toBeCloseTo(1.1, 6);
    expect(courage.outbound.position.distanceTo(courage.return.position)).toBeCloseTo(1.1, 6);
  });

  it('跨多节点沿较短弧并报告中间站，路线弧长参数化步长均匀', () => {
    const route = buildRoute({
      network,
      targetStationId: 'departure',
      startPosition: network.nodeById('wish').mainPosition.clone(),
      startForward: new Vector3(1, 0, 0),
      startVelocity: new Vector3(),
      startAccel: new Vector3(),
      limits: CAMERA_CORE_LIMITS,
    });
    expect(route.intermediateIds).toContain('courage');
    expect(route.intermediateIds).toContain('encounter');
    expect(route.laneDeviation).toBeLessThan(0.05);
    let minStep = Number.POSITIVE_INFINITY;
    let maxStep = 0;
    let previous = route.positionAt(0, new Vector3());
    for (let d = 1; d <= route.length; d += 1) {
      const point = route.positionAt(d, new Vector3());
      const step = point.distanceTo(previous);
      minStep = Math.min(minStep, step);
      maxStep = Math.max(maxStep, step);
      previous = point;
    }
    expect(maxStep / minStep).toBeLessThan(1.05);
  });

  it('轨道外出发并线汇入（入场），终点精确落车道停靠位', () => {
    const overview = target.overview.position.clone();
    const core = new CameraCoreController();
    const forward = network.nodeById('wish').star.clone().sub(overview).normalize();
    core.setPose(overview, lookRotation(overview, forward));
    const endNode = network.nodeById('wish');
    core.travelTo({
      network,
      targetStationId: 'wish',
      endLookAt: endLookAtFor(endNode.star),
      targetStar: endNode.star.clone(),
    });
    expect(core.currentRoute!.pieces.some((piece) => piece.kind === 'merge')).toBe(true);
    for (let i = 0; i < 60 * 40 && core.isTraveling; i += 1) core.update(1 / 60);
    expect(core.getPosition().distanceTo(core.currentRoute!.targetPosition)).toBeLessThan(0.01);
  });
});

describe('G12 42 组丝滑量测（R1–R14 口径）', () => {
  it('全量抵达、首帧不阶跃、角量/速度/加速度在规则内，残余项锁定退化上限', () => {
    const rows = legs.map((spec) => {
      const { core, planSeconds, samples, endNode } = fly(spec.fromId, spec.toId);
      const metrics = measureSmoothness(samples, planSeconds);
      const route = core.currentRoute!;
      const finalError = core.getPosition().distanceTo(route.targetPosition);
      const endForward = endLookAtFor(endNode.star).sub(route.targetPosition).normalize();
      const forward = new Vector3(0, 0, -1).applyQuaternion(core.getQuaternion());
      return {
        metrics,
        route,
        finalError,
        forwardErrorDeg: (forward.angleTo(endForward) * 180) / Math.PI,
      };
    });
    const med = (pick: (row: (typeof rows)[number]) => number) => median(rows.map(pick));
    const max = (pick: (row: (typeof rows)[number]) => number) => Math.max(...rows.map(pick));

    // 抵达与停靠构图（R13 车道停靠位口径）。
    expect(max((row) => row.finalError)).toBeLessThan(0.01);
    expect(max((row) => row.forwardErrorDeg)).toBeLessThan(0.5);
    expect(max((row) => row.route.laneDeviation)).toBeLessThan(0.05);
    // R1/R2/R4/R5/R7。
    expect(max((row) => row.metrics.peakSpeed)).toBeLessThanOrEqual(18);
    expect(max((row) => row.metrics.peakAccel)).toBeLessThanOrEqual(7.5);
    expect(max((row) => row.metrics.peakOmegaDeg)).toBeLessThanOrEqual(52);
    expect(max((row) => row.metrics.peakAlphaDeg)).toBeLessThanOrEqual(40);
    expect(max((row) => row.metrics.peakPitchRateDeg)).toBeLessThanOrEqual(32);
    // R8 出发首秒：不阶跃、不等待。
    expect(max((row) => row.metrics.firstFrameSpeed)).toBeLessThanOrEqual(0.05);
    expect(max((row) => row.metrics.firstFrameOmegaDeg)).toBeLessThanOrEqual(0.5);
    expect(Math.min(...rows.map((row) => row.metrics.firstSecond.distanceAt1)))
      .toBeGreaterThanOrEqual(1.0);
    expect(Math.min(...rows.map((row) => row.metrics.firstSecond.speedAt1)))
      .toBeGreaterThanOrEqual(2.2);
    // R11 等待中位达标；个别航段 settle 尾巴锁定上限。
    expect(med((row) => row.metrics.midWait)).toBeLessThanOrEqual(0.3);
    expect(max((row) => row.metrics.midWait)).toBeLessThanOrEqual(0.65);
    // 残余超标（R3/R6/R14）退化上限，非达标宣称。
    expect(med((row) => row.metrics.peakJerk)).toBeLessThanOrEqual(27);
    expect(max((row) => row.metrics.peakJerk)).toBeLessThanOrEqual(50);
    expect(med((row) => row.metrics.peakAngularJerkDeg)).toBeLessThanOrEqual(160);
    expect(max((row) => row.metrics.peakAngularJerkDeg)).toBeLessThanOrEqual(340);
    expect(med((row) => row.metrics.duration)).toBeLessThanOrEqual(9.0);
    expect(max((row) => row.metrics.duration)).toBeLessThanOrEqual(13.5);
  }, 120000);

  it('dt 抖动鲁棒：30/120fps 与 60fps 同 elapsed 位姿一致（R10）', () => {
    for (const [fromId, toId] of [['wish', 'departure'], ['encounter', 'fortune']] as const) {
      const reference = fly(fromId, toId, 1 / 240);
      for (const dt of [1 / 30, 1 / 120]) {
        const run = fly(fromId, toId, dt);
        expect(Math.abs(run.planSeconds - reference.planSeconds)).toBeLessThan(1e-9);
        expect(run.core.getPosition().distanceTo(reference.core.getPosition()))
          .toBeLessThan(0.02);
        expect(run.core.getQuaternion().angleTo(reference.core.getQuaternion()))
          .toBeLessThan((0.05 * Math.PI) / 180 + 0.01);
      }
    }
  }, 120000);
});

describe('G12 状态机（暂停/恢复/改道继承）', () => {
  it('暂停冻结、恢复续飞；改道继承位姿与速度不瞬移', () => {
    const { core } = (() => {
      const start = dockPose('wish', 'main');
      const controller = new CameraCoreController();
      controller.setPose(start.position, start.quaternion);
      const endNode = network.nodeById('departure');
      controller.travelTo({
        network,
        targetStationId: 'departure',
        endLookAt: endLookAtFor(endNode.star),
        targetStar: endNode.star.clone(),
      });
      return { core: controller };
    })();
    for (let i = 0; i < 90; i += 1) core.update(1 / 60);
    const frozenPosition = core.getPosition();
    const frozenQuaternion = core.getQuaternion();
    core.pause();
    for (let i = 0; i < 30; i += 1) core.update(1 / 60);
    expect(core.getPosition().distanceTo(frozenPosition)).toBeLessThan(1e-9);
    expect(core.getQuaternion().angleTo(frozenQuaternion)).toBeLessThan(1e-9);
    core.resume();
    for (let i = 0; i < 30; i += 1) core.update(1 / 60);
    expect(core.currentSpeed).toBeGreaterThan(1);

    // 反向改道：位姿连续、速度继承（先减速过冲再走回，不瞬间调头）。
    const beforePosition = core.getPosition();
    const beforeQuaternion = core.getQuaternion();
    const beforeVelocity = core.getVelocity();
    const wish = network.nodeById('wish');
    core.travelTo({
      network,
      targetStationId: 'wish',
      endLookAt: endLookAtFor(wish.star),
      targetStar: wish.star.clone(),
    });
    expect(core.getPosition().distanceTo(beforePosition)).toBeLessThan(1e-9);
    expect(core.getQuaternion().angleTo(beforeQuaternion)).toBeLessThan(1e-9);
    expect(core.getVelocity().distanceTo(beforeVelocity)).toBeLessThan(0.01);
    for (let i = 0; i < 60 * 40 && core.isTraveling; i += 1) core.update(1 / 60);
    expect(core.getPosition().distanceTo(core.currentRoute!.targetPosition)).toBeLessThan(0.01);
  }, 60000);
});

describe('G12 开发者调试数据', () => {
  it('多线几何含主线/去回车道/双停靠标记，快照 JSON 可解析', () => {
    const geometry = buildDebugGeometry(network);
    expect(geometry.mainLine.length).toBeGreaterThan(100);
    expect(geometry.outboundLane.length).toBeGreaterThan(100);
    expect(geometry.returnLane.length).toBeGreaterThan(100);
    expect(geometry.dockMarkers).toHaveLength(14);
    expect(geometry.dockMarkers.filter((marker) => marker.lane === 'outbound')).toHaveLength(7);
    expect(geometry.dockMarkers.filter((marker) => marker.lane === 'return')).toHaveLength(7);

    const { core } = fly('wish', 'courage');
    const snapshot = core.getDebugSnapshot('G12');
    expect(snapshot.kind).toBe('memoria-camera-debug');
    expect(snapshot.candidateId).toBe('G12');
    expect(snapshot.network?.loopOrderIds).toHaveLength(7);
    expect(snapshot.network?.laneOffset).toBeCloseTo(LANE_OFFSET, 9);
    const parsed = JSON.parse(serializeDebugSnapshot(snapshot)) as typeof snapshot;
    expect(parsed.phase).toBe(snapshot.phase);
    expect(parsed.speed).toBeCloseTo(snapshot.speed, 6);
    expect(parsed.route?.lane).toBe(snapshot.route?.lane);
  }, 60000);
});
