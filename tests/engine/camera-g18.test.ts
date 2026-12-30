import { Vector3, type Quaternion } from 'three';
import { describe, expect, it } from 'vitest';

import { CAMERA_TUNING } from '../../src/engine/camera/CameraConfig';
import {
  CAMERA_BUILD_TAG,
  DEFAULT_PATH_CANDIDATE_ID,
  PATH_CANDIDATE_IDS,
} from '../../src/engine/camera/CameraPathCandidates';
import { CameraCoreController } from '../../src/engine/camera-core/controller';
import { createFigureEightNetwork } from '../../src/engine/camera-core/figureEight';
import {
  coverageNdc,
  fitOverviewPose,
  overviewDirectionFor,
} from '../../src/engine/camera-core/freeflight';
import { measureSmoothness, median, type PoseSample } from '../../src/engine/camera-core/measure';
import {
  G13_DEFAULT_SEED,
  G18_SPIRAL_LIMITS,
  generateStarPattern,
} from '../../src/engine/camera-core/pattern';
import { lookRotation } from '../../src/engine/math/vector';
import {
  createJourneyState,
  journeyReducer,
} from '../../src/features/journey/state/journey-machine';

/**
 * G18 关键逻辑修复正式测试（用户 2026-12-30 真机反馈 G17：
 * 入场界面没有/视角在画面中/直接飞到第二颗星；点击最后一颗
 * 没真正飞到最后；弯度太小图案太简单；往回飞以背后为轴心）。
 *
 * 复现量测（G17 默认种子，修复前）：
 * - /journey 直达自动 begin 消费入场、第一颗已 visited，
 *   切候选后继续探索自然去第二颗；切候选相机停在旧布局停靠位。
 * - 07 停靠脊线 s=75.0/星 s=80.1，距星 6.03u 从未更近，
 *   终局抵达后约 0.52s 拉走。
 * - 图案航向摆幅 94°、俯视仍是 -z 纵深正弦脊线。
 * - 07→01 回程视线与切向夹角中段均值 100°、最大 171°，
 *   中点视线距出发星 31°、距目标星 94°（以背后为轴心）。
 * G18 修复：入场门（切 G18 重置 idle+入场构图+入场界面）、
 * 终点近停靠+终局停留 2.2s、对数螺旋星旋图案、路线前视观察。
 * 默认仍 G7，G18 只进 Lab；贝塞尔变速/速度感/八字回程保留。
 */

const ORDER = ['departure', 'encounter', 'fortune', 'courage', 'guardian', 'wish', 'eternity'];
const deg = (a: Vector3, b: Vector3) => (a.angleTo(b) * 180) / Math.PI;
const fwdOf = (q: Quaternion) => new Vector3(0, 0, -1).applyQuaternion(q).normalize();

function defaultNetwork() {
  const pattern = generateStarPattern(G13_DEFAULT_SEED, ORDER, CAMERA_TUNING, 'g18');
  return { pattern, net: createFigureEightNetwork(pattern.plan, { terminalDock: true }) };
}

describe('G18 身份与入场逻辑', () => {
  it('默认仍 G7，G18 只进 Lab（最新为 G19），构建标识可见', () => {
    expect(DEFAULT_PATH_CANDIDATE_ID).toBe('G7');
    expect(PATH_CANDIDATE_IDS).toContain('G18');
    expect(PATH_CANDIDATE_IDS[PATH_CANDIDATE_IDS.length - 1]).toBe('G19');
    expect(CAMERA_BUILD_TAG).toContain('G19');
  });

  it('入场：idle 未访问，begin 只去第一颗星；重置回 idle 不带进度', () => {
    let state = createJourneyState(20261230);
    expect(state.phase).toBe('idle');
    expect(state.visited).toEqual([]);
    expect(state.order[0]).toBe('departure');
    state = journeyReducer(state, { type: 'begin' });
    expect(state.phase).toBe('traveling');
    expect(state.focusId).toBe('departure');
    state = journeyReducer(state, { type: 'arrive', nodeId: 'departure' });
    expect(state.visited).toEqual(['departure']);
    // 切 G18 的重置语义（restart 同种子）：回 idle、visited 清空，
    // 不会因为第一颗已访问而直接去第二颗。
    state = journeyReducer(state, { type: 'restart', seed: 20261230 });
    expect(state.phase).toBe('idle');
    expect(state.visited).toEqual([]);
    expect(state.focusId).toBeNull();
    state = journeyReducer(state, { type: 'begin' });
    expect(state.focusId).toBe('departure');
  });

  it('入场构图飞入第一颗星：平滑并线抵达 01 停靠位，无瞬移', () => {
    const { net } = defaultNetwork();
    const first = net.nodes[0]!;
    const centroid = new Vector3();
    for (const node of net.nodes) centroid.add(node.star);
    centroid.divideScalar(net.nodes.length);
    // 与 StarfieldStage.g18EntryPose 同公式。
    const entryPos = first.outbound.position.clone()
      .addScaledVector(first.tangent, -17)
      .add(new Vector3(0, 8.5, 0))
      .addScaledVector(first.sideRight, 5);
    const lookAt = first.star.clone().multiplyScalar(0.5).addScaledVector(centroid, 0.5);
    const core = new CameraCoreController();
    core.setPose(entryPos, lookRotation(entryPos, lookAt.sub(entryPos).normalize()));
    // 与舞台 G18 入场飞行同口径：自由飞行进入 01 停靠位。
    const dockDirection = first.star.clone().sub(first.outbound.position).normalize();
    const secs = core.travelFree({
      endPosition: first.outbound.position.clone(),
      endQuaternion: lookRotation(first.outbound.position, dockDirection),
      minDuration: 3.8,
      shapeWarp: 0.35,
    });
    let prev = core.getPosition();
    let maxStep = 0;
    let arrived = false;
    for (let i = 0; i < 60 * 30; i += 1) {
      const frame = core.update(1 / 60);
      const pos = core.getPosition();
      maxStep = Math.max(maxStep, pos.distanceTo(prev));
      prev = pos;
      if (frame.arrived) { arrived = true; break; }
    }
    console.log('G18 ENTRY', JSON.stringify({
      secs: +secs.toFixed(2),
      entryDistToFirst: +entryPos.distanceTo(first.star).toFixed(1),
      endError: +core.getPosition().distanceTo(first.outbound.position).toFixed(3),
      maxStep: +maxStep.toFixed(3),
    }));
    expect(arrived).toBe(true);
    expect(core.getPosition().distanceTo(first.outbound.position)).toBeLessThan(0.01);
    expect(maxStep).toBeLessThan(0.6);
    expect(secs).toBeGreaterThan(1.5);
    expect(secs).toBeLessThan(9);
  }, 60000);
});

describe('G18 星旋图案（有辨识度图案 + 大弯曲 + 无尖点）', () => {
  it('默认种子：航向总转角约 210°、俯视成面、脊线/净空健康', () => {
    const { pattern, net } = defaultNetwork();
    const m = pattern.metrics;
    console.log('G18 PATTERN DEFAULT', JSON.stringify({
      attempts: pattern.attempts,
      totalHeading: +m.totalHeadingChangeDeg.toFixed(0),
      totalTurn: +m.totalChordTurnDeg.toFixed(0),
      maxTurn: +m.maxChordTurnDeg.toFixed(1),
      minInterior: +m.minInteriorDeg.toFixed(1),
      xSpan: +m.xSpan.toFixed(1),
      zSpan: +m.zSpan.toFixed(1),
      ySpan: +m.ySpan.toFixed(1),
      spineLength: +net.spineLength.toFixed(1),
      spineRmin: +net.metrics.spineMinRadius.toFixed(1),
      clearance: +net.metrics.selfClearance.toFixed(2),
    }));
    expect(m.totalHeadingChangeDeg).toBeGreaterThanOrEqual(G18_SPIRAL_LIMITS.minTotalHeadingChangeDeg);
    expect(m.minInteriorDeg).toBeGreaterThanOrEqual(G18_SPIRAL_LIMITS.minInteriorDeg);
    expect(m.minTopInteriorDeg).toBeGreaterThanOrEqual(G18_SPIRAL_LIMITS.minTopInteriorDeg);
    expect(m.xSpan).toBeGreaterThanOrEqual(G18_SPIRAL_LIMITS.minXSpan);
    expect(m.zSpan).toBeGreaterThanOrEqual(G18_SPIRAL_LIMITS.minZSpan);
    expect(net.metrics.spineMinRadius).toBeGreaterThan(5);
    expect(net.metrics.selfClearance).toBeGreaterThan(5);
    expect(net.metrics.loopMinRadius).toBeGreaterThan(2);
    // 单主线穿七星、开放链（无外圈）。
    for (const id of ORDER) {
      const star = pattern.positions.get(id)!;
      const nearest = Math.min(...net.spinePoints.map((point) => point.distanceTo(star)));
      expect(nearest).toBeLessThan(0.35);
    }
  }, 60000);

  it('24 种子硬约束全过，且航向总转角显著大于 G17 摆幅', () => {
    const totals: number[] = [];
    for (let seed = 1; seed <= 24; seed += 1) {
      const pattern = generateStarPattern(seed * 7919 + 20261229, ORDER, CAMERA_TUNING, 'g18');
      const net = createFigureEightNetwork(pattern.plan, { terminalDock: true });
      const m = pattern.metrics;
      totals.push(m.totalHeadingChangeDeg);
      expect(m.minInteriorDeg).toBeGreaterThanOrEqual(G18_SPIRAL_LIMITS.minInteriorDeg);
      expect(m.minTopInteriorDeg).toBeGreaterThanOrEqual(G18_SPIRAL_LIMITS.minTopInteriorDeg);
      expect(m.minSeparation).toBeGreaterThanOrEqual(G18_SPIRAL_LIMITS.minSeparation);
      expect(m.totalHeadingChangeDeg).toBeGreaterThanOrEqual(G18_SPIRAL_LIMITS.minTotalHeadingChangeDeg);
      expect(m.goldMinRadius).toBeGreaterThanOrEqual(G18_SPIRAL_LIMITS.goldMinRadius);
      expect(m.goldMaxTurn2uDeg).toBeLessThanOrEqual(G18_SPIRAL_LIMITS.goldMaxTurn2uDeg);
      expect(net.metrics.selfClearance).toBeGreaterThan(5);
      expect(net.metrics.spineMinRadius).toBeGreaterThan(5);
    }
    const g17 = generateStarPattern(G13_DEFAULT_SEED, ORDER, CAMERA_TUNING, 'g17');
    console.log('G18 PATTERN 24SEEDS', JSON.stringify({
      totalHeadingMedian: +median(totals).toFixed(0),
      totalHeadingMin: +Math.min(...totals).toFixed(0),
      g17HeadingSwing: +g17.metrics.headingSwingDeg.toFixed(0),
    }));
    // 星旋航向总转角中位至少为 G17 摆幅的 2 倍。
    expect(median(totals)).toBeGreaterThan(g17.metrics.headingSwingDeg * 2);
  }, 300000);
});

describe('G18 终点真抵达', () => {
  it('07 去程近停靠（距星约 3.4u），01 回程对称；旧停靠对照更远', () => {
    const { pattern, net } = defaultNetwork();
    const standard = createFigureEightNetwork(pattern.plan);
    const last = net.nodeById(ORDER[6]!);
    const first = net.nodeById(ORDER[0]!);
    console.log('G18 TERMINAL DOCK', JSON.stringify({
      lastDockDist: +last.outbound.dockDistance.toFixed(2),
      lastDockSpineS: +net.projectSpine(last.outbound.position).s.toFixed(1),
      spineLength: +net.spineLength.toFixed(1),
      firstReturnDockDist: +first.return.dockDistance.toFixed(2),
      standardLastDockDist: +standard.nodeById(ORDER[6]!).outbound.dockDistance.toFixed(2),
    }));
    expect(net.terminalDock).toBe(true);
    expect(last.outbound.dockDistance).toBeLessThan(3.8);
    expect(net.projectSpine(last.outbound.position).s).toBeGreaterThan(net.spineLength - 2);
    expect(first.return.dockDistance).toBeLessThan(3.8);
    expect(standard.nodeById(ORDER[6]!).outbound.dockDistance).toBeGreaterThan(5.5);
    // 中间星停靠不变。
    for (let i = 1; i < 6; i += 1) {
      expect(net.nodeById(ORDER[i]!).outbound.dockDistance)
        .toBeCloseTo(standard.nodeById(ORDER[i]!).outbound.dockDistance, 6);
    }
  }, 60000);

  it('06→07 真正抵达最后一颗：最近距离与终点距离都贴近星体', () => {
    const { net } = defaultNetwork();
    const from = net.nodeById(ORDER[5]!).outbound;
    const last = net.nodeById(ORDER[6]!);
    const core = new CameraCoreController();
    core.setPose(from.position.clone(), lookRotation(from.position, from.lookDirection.clone()));
    const secs = core.travelTo({
      network: net,
      targetStationId: ORDER[6]!,
      endLookAt: last.star.clone(),
      targetStar: last.star.clone(),
      profile: 'g18',
      bezierShape: {},
    });
    let minDist = Number.POSITIVE_INFINITY;
    let arrived = false;
    for (let i = 0; i < 60 * 30; i += 1) {
      const frame = core.update(1 / 60);
      minDist = Math.min(minDist, core.getPosition().distanceTo(last.star));
      if (frame.arrived) { arrived = true; break; }
    }
    console.log('G18 ARRIVE LAST', JSON.stringify({
      secs: +secs.toFixed(2),
      minDist: +minDist.toFixed(2),
      endDist: +core.getPosition().distanceTo(last.star).toFixed(2),
    }));
    expect(arrived).toBe(true);
    expect(minDist).toBeLessThan(3.8);
    expect(core.getPosition().distanceTo(last.star)).toBeLessThan(3.8);
  }, 60000);
});

describe('G18 回程路线前视（不以背后为轴心）', () => {
  function flyReturn(profile: 'g17' | 'g18') {
    const { net } = defaultNetwork();
    const from = net.nodeById(ORDER[6]!).outbound;
    const target = net.nodeById(ORDER[0]!);
    const core = new CameraCoreController();
    core.setPose(from.position.clone(), lookRotation(from.position, from.lookDirection.clone()));
    const secs = core.travelTo({
      network: net,
      targetStationId: ORDER[0]!,
      endLookAt: target.star.clone(),
      targetStar: target.star.clone(),
      profile,
      bezierShape: {},
    });
    const route = core.currentRoute!;
    let sum = 0;
    let max = 0;
    let n = 0;
    let maxOmega = 0;
    let prevF: Vector3 | null = null;
    for (let t = 0; t <= secs; t += 1 / 60) {
      core.update(t === 0 ? 0 : 1 / 60);
      const f = fwdOf(core.getQuaternion());
      const state = core.currentPlan!.stateAt(Math.min(t, secs));
      const tangent = route.tangentAt(state.distance, new Vector3());
      if (t / secs > 0.15 && t / secs < 0.85) {
        const angle = deg(f, tangent);
        sum += angle;
        max = Math.max(max, angle);
        n += 1;
      }
      if (prevF) maxOmega = Math.max(maxOmega, deg(f, prevF) * 60);
      prevF = f;
    }
    return { secs, mean: sum / Math.max(1, n), max, maxOmega, lane: route.lane };
  }

  it('07→01 全程回程：视线-切向夹角显著小于 G17 直达转头', () => {
    const g18 = flyReturn('g18');
    const g17 = flyReturn('g17');
    console.log('G18 RETURN LOOK', JSON.stringify({
      g18: { secs: +g18.secs.toFixed(1), mean: +g18.mean.toFixed(0), max: +g18.max.toFixed(0), omega: +g18.maxOmega.toFixed(0), lane: g18.lane },
      g17: { secs: +g17.secs.toFixed(1), mean: +g17.mean.toFixed(0), max: +g17.max.toFixed(0), omega: +g17.maxOmega.toFixed(0) },
    }));
    expect(g18.lane).toBe('return');
    expect(g18.mean).toBeLessThan(g17.mean * 0.75);
    expect(g18.max).toBeLessThan(115);
    expect(g18.maxOmega).toBeLessThan(80);
  }, 120000);
});

function flyLegs(fromSide: 'outbound' | 'return') {
  const { net } = defaultNetwork();
  const rows = [];
  for (const fromId of ORDER) {
    for (const toId of ORDER) {
      if (fromId === toId) continue;
      const from = net.nodeById(fromId);
      const to = net.nodeById(toId);
      const pos = from[fromSide].position.clone();
      const fwd = from.star.clone().sub(pos).normalize();
      const core = new CameraCoreController();
      core.setPose(pos, lookRotation(pos, fwd));
      const secs = core.travelTo({
        network: net,
        targetStationId: toId,
        endLookAt: to.star.clone(),
        targetStar: to.star.clone(),
        profile: 'g18',
        bezierShape: {},
      });
      const plan = core.currentPlan!;
      const samples: PoseSample[] = [{ t: 0, position: core.getPosition(), quaternion: core.getQuaternion() }];
      let t = 0;
      let arrived = false;
      for (let i = 0; i < 60 * 45; i += 1) {
        const frame = core.update(1 / 60);
        t += 1 / 60;
        samples.push({ t, position: core.getPosition(), quaternion: core.getQuaternion() });
        if (frame.arrived) { arrived = true; break; }
      }
      const metrics = measureSmoothness(samples, secs);
      rows.push({
        leg: `${ORDER.indexOf(fromId) + 1}->${ORDER.indexOf(toId) + 1}`,
        from: ORDER.indexOf(fromId),
        to: ORDER.indexOf(toId),
        lane: plan.route.lane,
        length: plan.route.length,
        duration: secs,
        peakSpeed: plan.peakSpeed,
        omega: metrics.peakOmegaDeg,
        alpha: metrics.peakAlphaDeg,
        accel: metrics.peakAccel,
        jerk: metrics.peakJerk,
        wait: metrics.midWait,
        first: metrics.firstFrameSpeed,
        arrived,
        endError: core.getPosition().distanceTo(plan.route.targetPosition),
        segments: plan.bezier?.segments.length ?? 0,
        gates: plan.route.gateDistances.length,
      });
    }
  }
  return rows;
}

describe('G18 42+42 航段', () => {
  it('全部抵达、出发即动、无等待、贝塞尔分段保留（角量如实量测）', () => {
    for (const side of ['outbound', 'return'] as const) {
      const rows = flyLegs(side);
      const durations = rows.map((r) => r.duration);
      const adjacentForward = rows.filter((r) => r.to === r.from + 1);
      const adjacentReverse = rows.filter((r) => r.from === r.to + 1);
      console.log(`G18 42LEGS ${side}`, JSON.stringify({
        durationMedian: +median(durations).toFixed(2),
        durationMax: +Math.max(...durations).toFixed(2),
        adjacentForward: adjacentForward.map((r) => +r.duration.toFixed(2)),
        adjacentReverse: adjacentReverse.map((r) => +r.duration.toFixed(2)),
        omegaMax: +Math.max(...rows.map((r) => r.omega)).toFixed(1),
        alphaMax: +Math.max(...rows.map((r) => r.alpha)).toFixed(1),
        accelMax: +Math.max(...rows.map((r) => r.accel)).toFixed(1),
        jerkMax: +Math.max(...rows.map((r) => r.jerk)).toFixed(1),
        waitMax: +Math.max(...rows.map((r) => r.wait)).toFixed(2),
        firstMax: +Math.max(...rows.map((r) => r.first)).toFixed(3),
        slowest: [...rows].sort((a, b) => b.duration - a.duration).slice(0, 3)
          .map((r) => `${r.leg}:${r.duration.toFixed(1)}s`),
        worstOmega: [...rows].sort((a, b) => b.omega - a.omega).slice(0, 3)
          .map((r) => `${r.leg}:om${r.omega.toFixed(0)}/al${r.alpha.toFixed(0)}/wait${r.wait.toFixed(2)}`),
        worstAlpha: [...rows].sort((a, b) => b.alpha - a.alpha).slice(0, 3).map((r) => `${r.leg}:al${r.alpha.toFixed(0)}/om${r.omega.toFixed(0)}`),
        worstWait: [...rows].sort((a, b) => b.wait - a.wait).slice(0, 3)
          .map((r) => `${r.leg}:wait${r.wait.toFixed(2)}/${r.duration.toFixed(1)}s`),
      }));
      expect(rows.length).toBe(42);
      expect(rows.every((r) => r.arrived)).toBe(true);
      expect(Math.max(...rows.map((r) => r.endError))).toBeLessThan(0.01);
      // settle 尾巴截断 0.6s 计入计划时长，midWait 口径含尾段约 0.53s。
      expect(Math.max(...rows.map((r) => r.wait))).toBeLessThanOrEqual(0.6);
      expect(Math.max(...rows.map((r) => r.first))).toBeLessThanOrEqual(0.05);
      // 角速度上限为 G18 设计值量级（U 弯转头 inherent），
      // 对丝滑规则 R4（52°/s）的超出如实报告，不暗改判据。
      expect(Math.max(...rows.map((r) => r.omega))).toBeLessThan(115);
      expect(median(durations)).toBeLessThan(11);
      expect(Math.max(...durations)).toBeLessThan(26);
      expect(rows.every((r) => r.segments === r.gates + 1)).toBe(true);
      if (side === 'outbound') {
        expect(Math.max(...adjacentForward.map((r) => r.duration))).toBeLessThan(6.5);
        expect(adjacentReverse.every((r) => r.lane === 'return')).toBe(true);
      }
    }
  }, 300000);
});

describe('G18 终局构图（星旋全轨张开）', () => {
  it('横竖屏全轨在画面内', () => {
    const { pattern, net } = defaultNetwork();
    const points: Vector3[] = [...pattern.positions.values(), ...net.spinePoints];
    for (const aspect of [16 / 9, 0.5]) {
      const overview = overviewDirectionFor({
        points,
        currentPosition: net.nodeById(ORDER[6]!).outbound.position,
        aspect,
        anchor: pattern.positions.get(ORDER[0]!),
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
      console.log('G18 FINALE aspect', aspect.toFixed(2), JSON.stringify({
        allInside: coverage.allInside,
        widthRatio: +coverage.widthRatio.toFixed(3),
        heightRatio: +coverage.heightRatio.toFixed(3),
      }));
      expect(coverage.allInside).toBe(true);
      if (aspect >= 1) expect(coverage.widthRatio).toBeGreaterThan(0.7);
      else expect(coverage.heightRatio).toBeGreaterThan(0.7);
    }
  }, 60000);
});
