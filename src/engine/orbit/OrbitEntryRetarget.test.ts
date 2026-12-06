import { Vector3 } from 'three';
import { describe, expect, it } from 'vitest';

import { CAMERA_TUNING } from '../camera/CameraConfig';
import { CameraMotion } from '../camera/CameraMotion';
import { lookRotation } from '../math/vector';
import { PALETTE_FALLBACK } from '../starfield/StarfieldConfig';

import {
  createEntryLeg,
  createOrbitPlan,
  type OrbitEntryLeg,
  type OrbitPlan,
} from './OrbitPlan';
import { createOrbitRenderer } from './OrbitRenderer';
import { OrbitSampler } from './OrbitSampler';

/**
 * 首次入场期间自由改道（M01-R1.3 / P1-B）。
 *
 * 缺陷原型：`createEntryLeg()` 的端点写死成 `plan.entry`（全景机位 → 第一颗星），
 * 而 `CameraMotion.travelOrbit()` 的终点取自 `stanceOf(leg.toId)`。
 * 首次入场途中暂停并改选别的星时两者不是同一个点，最后一帧只能靠
 * `position.copy(finalPosition)` 瞬移过去——观者看到的是「先飞向第一颗星，
 * 然后啪一下跳到另一颗」。
 *
 * 修复后的契约：
 *   起点 = 改道那一刻摄像机的真实位置；
 *   终点 = 所选目标的停靠位；
 *   画出来的引导线与摄像机采样逐点一致；
 *   最后一帧的位移不许超过这一段自己的瞬时速度上界（即没有瞬移）。
 */

/** 与 `features/journey/data/nodes.ts` 的 LAYOUT 一致（复制，避免 engine→features 依赖）。 */
const NODES = [
  { id: 'departure', position: [0, 0, 0] as const },
  { id: 'encounter', position: [7.6, 2.2, -11.5] as const },
  { id: 'fortune', position: [-6.4, 3.4, -21.5] as const },
  { id: 'courage', position: [4.6, -2.7, -31.5] as const },
  { id: 'guardian', position: [-8.8, 1.1, -41.5] as const },
  { id: 'wish', position: [6.6, 4.1, -52] as const },
  { id: 'eternity', position: [0.4, -1.4, -63] as const },
];

const PLAN: OrbitPlan = createOrbitPlan(NODES, CAMERA_TUNING);
const SAMPLER = new OrbitSampler(PLAN, CAMERA_TUNING);
const FRAME = 1 / 60;

/**
 * 渲染顶点存在 `Float32Array` 里（`createRouteTrail` 的 `BufferAttribute`），
 * 所以「画出来的点」与「双精度采样的点」天然差一个单精度 ulp：
 * 坐标量级 20 时约 2.4e-6。判定「同一条线」用 2e-5，比 ulp 宽一个量级，
 * 比任何真实的错位（≥ 0.1）小四个数量级。
 */
const LINE_EPS = 2e-5;

/** 60fps 下任何一帧允许的最大位移（`easeInOutCubic` 峰值 = 平均 × 3）。 */
const MAX_STEP = (CAMERA_TUNING.maxMeanSpeed * 3) / 60 + 1e-6;

function stanceOf(plan: OrbitPlan, nodeId: string) {
  const stance = plan.stances.get(nodeId);
  if (!stance) throw new Error(`缺少停靠位：${nodeId}`);
  return stance;
}

/** 入场途中「暂停」在某个位置：控制器位姿就是这一点，railU 为空。 */
function motionAt(position: Vector3): CameraMotion {
  const direction = new Vector3().subVectors(PLAN.stances.get('encounter')!.lookAt, position).normalize();
  const motion = new CameraMotion({ sampler: SAMPLER });
  motion.setPose(position.clone(), lookRotation(position, direction), null);
  return motion;
}

function distanceToSegment(point: Vector3, from: Vector3, to: Vector3): number {
  const direction = new Vector3().subVectors(to, from);
  const lengthSq = direction.lengthSq();

  if (lengthSq < 1e-12) {
    return point.distanceTo(from);
  }

  const projected = new Vector3().subVectors(point, from).dot(direction) / lengthSq;
  const clamped = Math.max(0, Math.min(1, projected));
  return new Vector3().copy(from).addScaledVector(direction, clamped).distanceTo(point);
}

/** 跑到抵达为止，返回逐帧位置与最大单帧位移。 */
function flyToArrival(
  motion: CameraMotion,
  leg: OrbitEntryLeg,
  frames = 4000,
): { positions: Vector3[]; maxStep: number } {
  motion.travelOrbit(leg, stanceOf(PLAN, leg.toId).lookAt.clone());

  const positions: Vector3[] = [];
  let previous = motion.getPosition();
  let maxStep = 0;

  for (let index = 0; index < frames; index += 1) {
    const frame = motion.update(FRAME);
    const current = frame.position.clone();
    maxStep = Math.max(maxStep, current.distanceTo(previous));
    positions.push(current);
    previous = current;
    if (frame.arrived) break;
  }

  return { positions, maxStep };
}

describe('入场段的目标：七个节点都能构造成正确的终点', () => {
  it('终点严格等于该节点的停靠位，长度就是起点到停靠位的直线距离', () => {
    const origin = PLAN.overview.position.clone();

    for (const node of NODES) {
      const stance = stanceOf(PLAN, node.id);
      const leg = createEntryLeg(PLAN, node.id, CAMERA_TUNING, origin);

      expect(leg).not.toBeNull();
      expect(leg!.kind).toBe('entry');
      expect(leg!.toId).toBe(node.id);
      // 起点就是调用方给的真实位置（这里是全景机位）。
      expect(leg!.from.distanceTo(origin)).toBeLessThan(1e-12);
      // 终点与该节点停靠位是**同一个点**：这正是「不需要瞬移」的几何前提。
      expect(leg!.to.distanceTo(stance.position)).toBe(0);
      expect(leg!.arrivalU).toBeCloseTo(stance.u, 12);
      expect(leg!.arcLength).toBeCloseTo(origin.distanceTo(stance.position), 12);
      expect(leg!.duration).toBeGreaterThan(0);
    }
  });

  it('起点与终点非常接近时返回 null（不制造一段原地飞行）', () => {
    const target = stanceOf(PLAN, 'encounter').position.clone();
    expect(createEntryLeg(PLAN, 'encounter', CAMERA_TUNING, target)).toBeNull();
  });

  it('省略起点时行为不变：仍然是全景机位 → 该节点', () => {
    const leg = createEntryLeg(PLAN, 'encounter', CAMERA_TUNING)!;
    expect(leg.from.distanceTo(PLAN.overview.position)).toBeLessThan(1e-12);
    expect(leg.to.distanceTo(stanceOf(PLAN, 'encounter').position)).toBe(0);
  });
});

describe('入场段的采样：s=0 是真实起点，s=1 是目标停靠位', () => {
  it('sample(0) 等于改道那一刻的位置，sample(1) 等于目标停靠位', () => {
    // 模拟「首次入场走到 35% 时暂停」，改选第二颗星。
    const paused = PLAN.overview.position
      .clone()
      .lerp(stanceOf(PLAN, 'departure').position, 0.35);

    const leg = createEntryLeg(PLAN, 'encounter', CAMERA_TUNING, paused)!;

    const at0 = SAMPLER.sample(leg, 0);
    expect(at0.position.distanceTo(paused)).toBeLessThan(1e-12);
    // 入场段没有主轨道参数，也不该报伴轨偏移。
    expect(at0.u).toBeNull();
    expect(at0.offset).toBe(0);

    const at1 = SAMPLER.sample(leg, 1).position.clone();
    expect(at1.distanceTo(stanceOf(PLAN, 'encounter').position)).toBeLessThan(1e-12);
  });

  it('中途的采样点全在这条直线上（引导线就是路径本身）', () => {
    const paused = PLAN.overview.position
      .clone()
      .lerp(stanceOf(PLAN, 'departure').position, 0.35);
    const leg = createEntryLeg(PLAN, 'encounter', CAMERA_TUNING, paused)!;

    for (let step = 0; step <= 20; step += 1) {
      const sample = SAMPLER.sample(leg, step / 20);
      expect(distanceToSegment(sample.position, leg.from, leg.to)).toBeLessThan(1e-9);
      expect(sample.u).toBeNull();
    }
  });
});

describe('入场改道：最后一帧不许瞬移', () => {
  it('采样终点与摄像机抵达帧的位置一致，整段没有超过速度上界的位移', () => {
    const paused = PLAN.overview.position
      .clone()
      .lerp(stanceOf(PLAN, 'departure').position, 0.35);
    const motion = motionAt(paused);
    const leg = createEntryLeg(PLAN, 'encounter', CAMERA_TUNING, motion.getPosition())!;

    const { positions, maxStep } = flyToArrival(motion, leg);
    const finalPosition = positions.at(-1)!;

    expect(finalPosition.distanceTo(stanceOf(PLAN, 'encounter').position)).toBeLessThan(1e-9);
    // 旧实现下这一帧的位移是「第一颗星停靠位 → 第二颗星停靠位」（约 15 个单位）。
    expect(maxStep).toBeLessThanOrEqual(MAX_STEP);
  });

  it('起点 = 摄像机当前位姿：改道瞬间位置逐位不变', () => {
    const paused = PLAN.overview.position
      .clone()
      .lerp(stanceOf(PLAN, 'departure').position, 0.35);
    const motion = motionAt(paused);
    const before = motion.getPosition();

    const leg = createEntryLeg(PLAN, 'fortune', CAMERA_TUNING, before)!;
    motion.travelOrbit(leg, stanceOf(PLAN, 'fortune').lookAt.clone());

    // travelOrbit 只准备参数，不动位置；改道前后必须是同一个点。
    expect(motion.getPosition().distanceTo(before)).toBe(0);

    const firstFrame = motion.update(FRAME).position.clone();
    expect(firstFrame.distanceTo(before)).toBeLessThanOrEqual(MAX_STEP);
  });
});

describe('入场连续改道：不回全景起点、不跳变', () => {
  it('连续改三次目标，每帧位移都在上界内，且从未回到全景机位', () => {
    const paused = PLAN.overview.position
      .clone()
      .lerp(stanceOf(PLAN, 'departure').position, 0.35);
    const motion = motionAt(paused);

    const targets = ['departure', 'encounter', 'fortune', 'courage'];
    const positions: Vector3[] = [];
    let previous = motion.getPosition();
    let maxStep = 0;
    let furthestFromOverview = 0;

    for (const target of targets) {
      const leg = createEntryLeg(PLAN, target, CAMERA_TUNING, motion.getPosition())!;
      motion.travelOrbit(leg, stanceOf(PLAN, target).lookAt.clone());

      for (let index = 0; index < 12; index += 1) {
        const current = motion.update(FRAME).position.clone();
        maxStep = Math.max(maxStep, current.distanceTo(previous));
        furthestFromOverview = Math.max(
          furthestFromOverview,
          current.distanceTo(PLAN.overview.position),
        );
        // 检查项：**不许往回退到全景机位**。
        expect(current.distanceTo(PLAN.overview.position)).toBeGreaterThan(0.5);
        positions.push(current);
        previous = current;
      }
    }

    expect(positions.length).toBe(targets.length * 12);
    expect(maxStep).toBeLessThanOrEqual(MAX_STEP);
    expect(furthestFromOverview).toBeGreaterThan(0);
    // 第三次改道后应该离起点越来越远，而不是绕回去。
    expect(positions.at(-1)!.distanceTo(PLAN.overview.position)).toBeGreaterThan(
      paused.distanceTo(PLAN.overview.position),
    );
  });
});

describe('入场引导线：画出来的线与镜头走的线是同一条', () => {
  it('渲染器顶点与采样器逐点一致（改道后同样一致）', () => {
    const renderer = createOrbitRenderer(PLAN, PALETTE_FALLBACK);

    try {
      const paused = PLAN.overview.position
        .clone()
        .lerp(stanceOf(PLAN, 'departure').position, 0.35);
      const leg = createEntryLeg(PLAN, 'encounter', CAMERA_TUNING, paused)!;

      renderer.setEntry(leg.from, leg.to);

      const points = renderer.getEntryPoints();
      const segments = points.length - 1;

      expect(points.length).toBeGreaterThan(2);
      for (let index = 0; index < points.length; index += 1) {
        const expected = SAMPLER.sample(leg, index / segments).position;
        const [x, y, z] = points[index]!;
        expect(Math.hypot(x - expected.x, y - expected.y, z - expected.z)).toBeLessThan(
          LINE_EPS,
        );
      }

      // 端点必须与 leg 说的完全一致（否则线画到了别处）。
      const [fx, fy, fz] = points[0]!;
      const [tx, ty, tz] = points.at(-1)!;
      expect(Math.hypot(fx - leg.from.x, fy - leg.from.y, fz - leg.from.z)).toBeLessThan(LINE_EPS);
      expect(Math.hypot(tx - leg.to.x, ty - leg.to.y, tz - leg.to.z)).toBeLessThan(LINE_EPS);
    } finally {
      renderer.dispose();
    }
  });

  it('摄像机整段都落在这条线上（脱线距离 < 1e-6）', () => {
    const paused = PLAN.overview.position
      .clone()
      .lerp(stanceOf(PLAN, 'departure').position, 0.35);
    const motion = motionAt(paused);
    const leg = createEntryLeg(PLAN, 'encounter', CAMERA_TUNING, motion.getPosition())!;

    const { positions } = flyToArrival(motion, leg);

    for (const position of positions) {
      expect(distanceToSegment(position, leg.from, leg.to)).toBeLessThan(1e-6);
    }
  });

  it('反复改道不遗留旧路径：顶点数恒定、全部落在最新那条线上、不新增几何', () => {
    const renderer = createOrbitRenderer(PLAN, PALETTE_FALLBACK);

    try {
      const childrenBefore = renderer.group.children.length;
      const origin = PLAN.overview.position.clone();

      for (const target of ['departure', 'encounter', 'fortune', 'courage', 'guardian']) {
        const leg = createEntryLeg(PLAN, target, CAMERA_TUNING, origin)!;
        renderer.setEntry(leg.from, leg.to);

        const points = renderer.getEntryPoints();
        expect(points).toHaveLength(65);
        expect(renderer.group.children.length).toBe(childrenBefore);

        for (const [x, y, z] of points) {
          expect(distanceToSegment(new Vector3(x, y, z), leg.from, leg.to)).toBeLessThan(LINE_EPS);
        }

        // 画出来的端点就是这一段声明的端点。
        const endpoints = renderer.getEntryEndpoints();
        expect(endpoints.to[0]).toBeCloseTo(leg.to.x, 4);
        expect(endpoints.to[2]).toBeCloseTo(leg.to.z, 4);
      }

      // 复原成计划里的默认引导线。
      renderer.resetEntry();
      const restored = renderer.getEntryEndpoints();
      expect(restored.from[0]).toBeCloseTo(PLAN.entry.from.x, 4);
      expect(restored.to[1]).toBeCloseTo(PLAN.entry.to.y, 4);
    } finally {
      renderer.dispose();
    }
  });
});
