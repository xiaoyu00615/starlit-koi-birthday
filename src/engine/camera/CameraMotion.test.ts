import { Vector3, type Quaternion } from 'three';
import { describe, expect, it } from 'vitest';

import { lookRotation } from '../math/vector';
import {
  createOrbitLegFromU,
  createOrbitPlan,
  sampleOrbitPoint,
  type OrbitPlan,
} from '../orbit/OrbitPlan';
import { COMPANION, OrbitSampler } from '../orbit/OrbitSampler';

import { CAMERA_TUNING } from './CameraConfig';
import { CameraMotion, type MotionFrame } from './CameraMotion';

/**
 * 这些测试是「镜头真的沿轨道连续移动」的唯一证据。
 *
 * 截图只能证明「某一帧看起来对」，不能证明中途没有瞬移；
 * 下面用逐帧数值断言把连续性钉死：位移上界、曲率上界、朝向角速度上界、
 * progress 单调、不同帧率终态一致，以及**摄像机到可见轨道的距离上界**。
 *
 * M01-R1.1 起位置不再来自一段独立构造的飞行曲线，而是
 * `轨道点 + 伴轨偏移`，所以「贴着金轨飞」是可以逐帧测量的。
 */

/** 三个测试节点：刻意让间距不均匀，验证 centripetal 参数化不打圈。 */
const ANCHORS = [
  { id: 'alpha', position: [0, 0, 0] as const },
  { id: 'beta', position: [6.2, 2.1, -10.4] as const },
  { id: 'gamma', position: [-5.1, 3.3, -22.8] as const },
];

const FRAME = 1 / 60;

const PLAN: OrbitPlan = createOrbitPlan(ANCHORS, CAMERA_TUNING);
const SAMPLER = new OrbitSampler(PLAN, CAMERA_TUNING);

function stancePose(nodeId: string): { position: Vector3; quaternion: Quaternion; lookAt: Vector3 } {
  const stance = PLAN.stances.get(nodeId);
  if (!stance) throw new Error(`缺少停靠位：${nodeId}`);
  const position = stance.position.clone();
  const lookAt = stance.lookAt.clone();
  const quaternion = lookRotation(
    position,
    new Vector3().subVectors(lookAt, position).normalize(),
  );
  return { position, quaternion, lookAt };
}

function motionAt(nodeId: string, instant = false): CameraMotion {
  const motion = new CameraMotion({ sampler: SAMPLER, instant });
  const { position, quaternion } = stancePose(nodeId);
  motion.setPose(position, quaternion, PLAN.stances.get(nodeId)!.u);
  return motion;
}

type Sample = {
  position: Vector3;
  quaternion: Quaternion;
  progress: number;
  railOffset: number;
  railU: number | null;
};

function runLeg(
  motion: CameraMotion,
  targetId: string,
  delta: number,
  maxFrames = 4000,
): Sample[] {
  const fromU = motion.currentRailU;
  const leg = createOrbitLegFromU(PLAN, fromU ?? 0, targetId, CAMERA_TUNING);
  if (!leg) throw new Error('没有可飞的轨段');

  const endLookAt = planLookAt(targetId);
  motion.travelOrbit(leg, endLookAt);

  const samples: Sample[] = [];
  for (let index = 0; index < maxFrames; index += 1) {
    const frame: MotionFrame = motion.update(delta);
    samples.push({
      position: frame.position.clone(),
      quaternion: frame.quaternion.clone(),
      progress: frame.progress,
      railOffset: frame.railOffset,
      railU: frame.railU,
    });
    if (frame.arrived) break;
  }
  return samples;
}

function planLookAt(nodeId: string): Vector3 {
  const stance = PLAN.stances.get(nodeId);
  if (!stance) throw new Error(`缺少停靠位：${nodeId}`);
  return stance.lookAt.clone();
}

/** 角度制单帧转角。 */
function degreesPerFrame(previous: Quaternion, current: Quaternion): number {
  return (previous.angleTo(current) * 180) / Math.PI;
}

/** 到「可见轨段」的真实最近距离（对折线采样取最小值，不复用偏移量本身）。 */
function distanceToRail(plan: OrbitPlan, position: Vector3, uFrom: number, uTo: number): number {
  const samples = 160;
  let best = Number.POSITIVE_INFINITY;

  for (let index = 0; index <= samples; index += 1) {
    const u = uFrom + ((uTo - uFrom) * index) / samples;
    const point = sampleOrbitPoint(plan, u, new Vector3());
    best = Math.min(best, point.distanceTo(position));
  }

  return best;
}

describe('单段飞行：位移与进度', () => {
  it('单帧位移不超过全程的 6%，且 progress 单调递增', () => {
    const motion = motionAt('alpha');
    const samples = runLeg(motion, 'beta', FRAME);
    const start = samples[0]!.position;
    const end = samples[samples.length - 1]!.position;
    const total = start.distanceTo(end);

    expect(total).toBeGreaterThan(1);

    let previousProgress = -1;
    for (let index = 1; index < samples.length; index += 1) {
      const step = samples[index]!.position.distanceTo(samples[index - 1]!.position);
      expect(step).toBeLessThanOrEqual(total * 0.06);
      expect(samples[index]!.progress).toBeGreaterThanOrEqual(previousProgress);
      previousProgress = samples[index]!.progress;
    }
  });

  it('起点严格等于出发停靠位，终点严格等于目标停靠位', () => {
    const motion = motionAt('alpha');
    const samples = runLeg(motion, 'beta', FRAME);

    expect(samples[0]!.position.distanceTo(stancePose('alpha').position)).toBeLessThan(0.02);
    expect(
      samples[samples.length - 1]!.position.distanceTo(stancePose('beta').position),
    ).toBeLessThan(1e-6);
  });

  it('不同帧率终态一致（位置与朝向）', () => {
    const at60 = runLeg(motionAt('alpha'), 'beta', 1 / 60);
    const at30 = runLeg(motionAt('alpha'), 'beta', 1 / 30);
    const at144 = runLeg(motionAt('alpha'), 'beta', 1 / 144);

    const tail = (samples: Sample[]) => samples[samples.length - 1]!;

    expect(tail(at30).position.distanceTo(tail(at60).position)).toBeLessThan(1e-6);
    expect(tail(at144).position.distanceTo(tail(at60).position)).toBeLessThan(1e-6);
    expect(degreesPerFrame(tail(at60).quaternion, tail(at30).quaternion)).toBeLessThan(1e-4);
  });

  it('异常 delta（NaN / 负数 / 超大）不会把镜头甩出去', () => {
    const motion = motionAt('alpha');
    const start = motion.getPosition();
    motion.travelOrbit(
      createOrbitLegFromU(PLAN, PLAN.stances.get('alpha')!.u, 'beta', CAMERA_TUNING)!,
      planLookAt('beta'),
    );

    motion.update(Number.NaN);
    motion.update(-5);
    expect(motion.getPosition().distanceTo(start)).toBeLessThan(0.6);

    const frame = motion.update(60);
    expect(frame.position.lengthSq()).toBeGreaterThan(0);
    expect(Number.isFinite(frame.position.x)).toBe(true);
  });
});

describe('朝向：连续且不甩头', () => {
  it('60fps 下单帧转角 < 4.5°', () => {
    const samples = runLeg(motionAt('alpha'), 'beta', FRAME);
    let max = 0;
    for (let index = 1; index < samples.length; index += 1) {
      max = Math.max(
        max,
        degreesPerFrame(samples[index - 1]!.quaternion, samples[index]!.quaternion),
      );
    }
    expect(max).toBeLessThan(4.5);
  });

  it('30fps 下单帧转角 < 8°', () => {
    const samples = runLeg(motionAt('alpha'), 'beta', 1 / 30);
    let max = 0;
    for (let index = 1; index < samples.length; index += 1) {
      max = Math.max(
        max,
        degreesPerFrame(samples[index - 1]!.quaternion, samples[index]!.quaternion),
      );
    }
    expect(max).toBeLessThan(8);
  });

  it('反向行程（回到身后一颗）单帧转角同样受限', () => {
    const forward = runLeg(motionAt('alpha'), 'beta', FRAME);
    const back = new CameraMotion({ sampler: SAMPLER });
    const tailPose = forward[forward.length - 1]!;
    back.setPose(tailPose.position, tailPose.quaternion, PLAN.stances.get('beta')!.u);

    const samples = runLeg(back, 'alpha', FRAME);
    let max = 0;
    for (let index = 1; index < samples.length; index += 1) {
      max = Math.max(
        max,
        degreesPerFrame(samples[index - 1]!.quaternion, samples[index]!.quaternion),
      );
    }

    // 阈值不放宽：反向是几何上更难的情形，但也不允许出现「瞬间转头」。
    expect(max).toBeLessThan(4.5);
  });

  it('整段总转角不超过 90°（不出现大回环）', () => {
    const samples = runLeg(motionAt('alpha'), 'beta', FRAME);
    let total = 0;
    for (let index = 1; index < samples.length; index += 1) {
      total += degreesPerFrame(samples[index - 1]!.quaternion, samples[index]!.quaternion);
    }
    expect(total).toBeLessThan(90);
  });
});

/**
 * 真实航线的转角回归。
 *
 * 为什么需要这一组：`alpha/beta/gamma` 那三个合成节点太"顺"——航向连续、
 * 视线几乎水平，旧实现照样能过 4.5°/帧。但真实航线是七颗星在三维里绕来绕去
 * 的一条折线，其中有 120°～140° 的回头段，视线还会掠过接近天底的方向。
 * 用真实坐标跑一遍，旧实现立刻露馅：单帧转角 12.9°（约 780°/s）。
 *
 * 坐标与 `src/features/journey/data/nodes.ts` 一致。引擎层不依赖 features 层，
 * 所以这里以常量固化；改动世界坐标时必须同步本用例，否则这条回归就失效了。
 */
describe('真实航线：每一段都不许甩头', () => {
  const ROUTE_ANCHORS = [
    { id: 'departure', position: [0, 0, 0] as const },
    { id: 'encounter', position: [7.6, 2.2, -11.5] as const },
    { id: 'eternity', position: [0.4, -1.4, -63] as const },
    { id: 'wish', position: [6.6, 4.1, -52] as const },
    { id: 'fortune', position: [-6.4, 3.4, -21.5] as const },
    { id: 'courage', position: [4.6, -2.7, -31.5] as const },
    { id: 'guardian', position: [-8.8, 1.1, -41.5] as const },
  ];

  const routePlan = createOrbitPlan(ROUTE_ANCHORS, CAMERA_TUNING);
  const routeSampler = new OrbitSampler(routePlan, CAMERA_TUNING);

  type LegReport = { from: string; to: string; total: number; maxTurn: number; duration: number };

  const measureRoute = (): LegReport[] => {
    const first = routePlan.stances.get('departure')!;
    const motion = new CameraMotion({ sampler: routeSampler });
    const direction = new Vector3().subVectors(first.lookAt, first.position).normalize();
    motion.setPose(first.position.clone(), lookRotation(first.position, direction), first.u);

    const reports: LegReport[] = [];

    for (let index = 1; index < ROUTE_ANCHORS.length; index += 1) {
      const from = ROUTE_ANCHORS[index - 1]!.id;
      const to = ROUTE_ANCHORS[index]!.id;
      const leg = createOrbitLegFromU(routePlan, motion.currentRailU ?? 0, to, CAMERA_TUNING);
      if (!leg) throw new Error(`缺少轨段：${from} → ${to}`);

      const startQuaternion = motion.getQuaternion();
      motion.travelOrbit(leg, routePlan.stances.get(to)!.lookAt.clone());

      let maxTurn = 0;
      let previous: Quaternion | null = null;

      for (let frame = 0; frame < 4000; frame += 1) {
        const current = motion.update(FRAME);
        if (previous) {
          maxTurn = Math.max(maxTurn, degreesPerFrame(previous, current.quaternion));
        }
        previous = current.quaternion.clone();
        if (current.arrived) break;
      }

      reports.push({
        from,
        to,
        total: (startQuaternion.angleTo(motion.getQuaternion()) * 180) / Math.PI,
        maxTurn,
        duration: motion.durationSeconds,
      });
    }

    return reports;
  };

  it('七颗星逐段飞行：60fps 单帧转角 < 4.5°，且回头段确实超过 120°', () => {
    const reports = measureRoute();

    for (const report of reports) {
      expect(report.maxTurn).toBeLessThan(4.5);
    }

    // 若航线被"顺"化了，回头段消失，这条断言的判别力也就没了——所以把它钉住。
    expect(Math.max(...reports.map((report) => report.total))).toBeGreaterThan(120);
  });

  it('反向重飞（guardian → departure）：同样受同一阈值约束', () => {
    const forward = new CameraMotion({ sampler: routeSampler });
    const departure = routePlan.stances.get('departure')!;
    const firstDirection = new Vector3().subVectors(departure.lookAt, departure.position).normalize();
    forward.setPose(departure.position.clone(), lookRotation(departure.position, firstDirection), departure.u);

    // 先正向飞到最末端，拿到真实终态作为反向起点
    for (let index = 1; index < ROUTE_ANCHORS.length; index += 1) {
      const to = ROUTE_ANCHORS[index]!.id;
      const leg = createOrbitLegFromU(routePlan, forward.currentRailU ?? 0, to, CAMERA_TUNING)!;
      forward.travelOrbit(leg, routePlan.stances.get(to)!.lookAt.clone());
      for (let frame = 0; frame < 4000; frame += 1) {
        if (forward.update(FRAME).arrived) break;
      }
    }

    const back = new CameraMotion({ sampler: routeSampler });
    back.setPose(forward.getPosition(), forward.getQuaternion(), forward.currentRailU);

    const leg = createOrbitLegFromU(routePlan, back.currentRailU ?? 0, 'departure', CAMERA_TUNING)!;
    back.travelOrbit(leg, routePlan.stances.get('departure')!.lookAt.clone());

    let maxTurn = 0;
    let previous: Quaternion | null = null;
    for (let frame = 0; frame < 4000; frame += 1) {
      const current = back.update(FRAME);
      if (previous) {
        maxTurn = Math.max(maxTurn, degreesPerFrame(previous, current.quaternion));
      }
      previous = current.quaternion.clone();
      if (current.arrived) break;
    }

    expect(maxTurn).toBeLessThan(4.5);
  });
});

describe('贴轨：摄像机与可见星轨的距离', () => {
  it('全程每一帧到可见轨段都不超过伴轨偏移上界', () => {
    const samples = runLeg(motionAt('alpha'), 'beta', FRAME);
    const leg = createOrbitLegFromU(PLAN, PLAN.stances.get('alpha')!.u, 'beta', CAMERA_TUNING)!;

    let max = 0;
    for (const sample of samples) {
      max = Math.max(max, distanceToRail(PLAN, sample.position, leg.uFrom, leg.uTo));
    }

    expect(max).toBeLessThanOrEqual(COMPANION.maxOffset + 0.05);
    // 上界不是靠「全程贴很远」凑出来的：必须真的有一段在近距离伴飞。
    expect(max).toBeGreaterThan(1);
  });

  it('中段（轨道参数 20%–80%）离轨道不超过 3.6，读起来是「沿着线飞」而不是「线在旁边很远」', () => {
    const samples = runLeg(motionAt('alpha'), 'beta', FRAME);
    const leg = createOrbitLegFromU(PLAN, PLAN.stances.get('alpha')!.u, 'beta', CAMERA_TUNING)!;
    const span = leg.uTo - leg.uFrom;

    let maxMid = 0;
    let counted = 0;
    for (const sample of samples) {
      if (sample.railU === null) continue;
      const fraction = (sample.railU - leg.uFrom) / span;
      // 按**轨道参数**取窗口，而不是按时间进度：
      // 缓动是 easeInOutCubic，时间 20% 时镜头其实才走了弧长的 3.2%，
      // 那还在端点收拢区里，用时间窗口会误判成「贴着远处飞」。
      if (fraction < 0.2 || fraction > 0.8) continue;
      counted += 1;
      maxMid = Math.max(maxMid, distanceToRail(PLAN, sample.position, leg.uFrom, leg.uTo));
    }

    expect(counted).toBeGreaterThan(10);
    expect(maxMid).toBeLessThanOrEqual(3.6);
  });

  it('轨道参数（railU）从起点单调走到终点，且与轨迹进度同步', () => {
    const samples = runLeg(motionAt('alpha'), 'beta', FRAME);
    const uStart = PLAN.stances.get('alpha')!.u;
    const uEnd = PLAN.stances.get('beta')!.u;

    // 第一帧已经推进了一个 delta，允许微小的离散误差。
    expect(samples[0]!.railU!).toBeCloseTo(uStart, 4);
    expect(samples[samples.length - 1]!.railU!).toBeCloseTo(uEnd, 6);

    let previous = -1;
    for (const sample of samples) {
      expect(sample.railU).not.toBeNull();
      expect(sample.railU!).toBeGreaterThanOrEqual(previous - 1e-9);
      previous = sample.railU!;
    }
  });
});

describe('起点不重置：继续探索 / 中途改道', () => {
  it('抵达后继续：从当前停靠位出发，不回起点', () => {
    const motion = motionAt('alpha');
    runLeg(motion, 'beta', FRAME);
    const atBeta = motion.getPosition();

    const samples = runLeg(motion, 'gamma', FRAME);

    expect(samples[0]!.position.distanceTo(atBeta)).toBeLessThan(0.02);
    // 与「回到 alpha 再出发」区分开：起点必须离 beta 很近，离 alpha 很远。
    expect(samples[0]!.position.distanceTo(stancePose('alpha').position)).toBeGreaterThan(5);
  });

  it('飞行中途改道：从当前位置接上新轨段，不瞬移', () => {
    const motion = motionAt('alpha');
    const leg = createOrbitLegFromU(PLAN, PLAN.stances.get('alpha')!.u, 'gamma', CAMERA_TUNING)!;
    motion.travelOrbit(leg, planLookAt('gamma'));

    // 飞到 30% 处。
    let frame = motion.update(FRAME);
    while (frame.progress < 0.3 && !frame.arrived) {
      frame = motion.update(FRAME);
    }
    const interrupt = motion.getPosition();

    const nextLeg = createOrbitLegFromU(PLAN, motion.currentRailU!, 'beta', CAMERA_TUNING)!;
    motion.travelOrbit(nextLeg, planLookAt('beta'));

    const after = motion.update(FRAME);
    expect(after.position.distanceTo(interrupt)).toBeLessThan(1);
    expect(after.arrived).toBe(false);
  });
});

describe('暂停与恢复', () => {
  it('暂停后位姿、进度、剩余时间全部冻结', () => {
    const motion = motionAt('alpha');
    motion.travelOrbit(
      createOrbitLegFromU(PLAN, PLAN.stances.get('alpha')!.u, 'gamma', CAMERA_TUNING)!,
      planLookAt('gamma'),
    );

    for (let index = 0; index < 20; index += 1) motion.update(FRAME);

    motion.pause();
    const paused = motion.getPosition();
    const pausedQuaternion = motion.getQuaternion();
    const remaining = motion.remainingSeconds;
    const progress = motion.getProgress();

    for (let index = 0; index < 60; index += 1) {
      const frame = motion.update(FRAME);
      expect(frame.arrived).toBe(false);
      expect(frame.traveling).toBe(true);
      expect(frame.paused).toBe(true);
    }

    expect(motion.getPosition().distanceTo(paused)).toBe(0);

    // 逐位相等，比「夹角为 0」更强：四元数只要不是严格单位长度，
    // angleTo 就会把 1e-15 的浮点误差放大成 5e-8 弧度的假读数。
    const frozenQuaternion = motion.getQuaternion();
    expect(frozenQuaternion.x).toBe(pausedQuaternion.x);
    expect(frozenQuaternion.y).toBe(pausedQuaternion.y);
    expect(frozenQuaternion.z).toBe(pausedQuaternion.z);
    expect(frozenQuaternion.w).toBe(pausedQuaternion.w);

    expect(motion.remainingSeconds).toBeCloseTo(remaining, 6);
    expect(motion.getProgress()).toBeCloseTo(progress, 6);
  });

  it('恢复后从冻结的位置继续，并且仍然能正常抵达', () => {
    const motion = motionAt('alpha');
    motion.travelOrbit(
      createOrbitLegFromU(PLAN, PLAN.stances.get('alpha')!.u, 'beta', CAMERA_TUNING)!,
      planLookAt('beta'),
    );

    for (let index = 0; index < 20; index += 1) motion.update(FRAME);
    motion.pause();
    const frozen = motion.getPosition();
    for (let index = 0; index < 30; index += 1) motion.update(FRAME);

    motion.resume();
    const first = motion.update(FRAME);
    expect(first.position.distanceTo(frozen)).toBeLessThan(1);
    expect(first.paused).toBe(false);

    let frame = first;
    let guard = 0;
    while (!frame.arrived && guard < 2000) {
      frame = motion.update(FRAME);
      guard += 1;
    }

    expect(frame.arrived).toBe(true);
    expect(frame.position.distanceTo(stancePose('beta').position)).toBeLessThan(1e-6);
  });

  it('连续点击暂停 / 恢复是幂等的，不会丢进度', () => {
    const motion = motionAt('alpha');
    motion.travelOrbit(
      createOrbitLegFromU(PLAN, PLAN.stances.get('alpha')!.u, 'beta', CAMERA_TUNING)!,
      planLookAt('beta'),
    );
    for (let index = 0; index < 10; index += 1) motion.update(FRAME);

    motion.pause();
    motion.pause();
    motion.resume();
    motion.resume();

    expect(motion.isPaused).toBe(false);
    const frame = motion.update(FRAME);
    expect(frame.progress).toBeGreaterThan(0);
  });
});

describe('减少动效 / 即时模式', () => {
  it('instant 模式下一帧到位，且位姿就是目标停靠位', () => {
    const motion = motionAt('alpha', true);
    const duration = motion.travelOrbit(
      createOrbitLegFromU(PLAN, PLAN.stances.get('alpha')!.u, 'beta', CAMERA_TUNING)!,
      planLookAt('beta'),
    );

    expect(duration).toBe(0);
    expect(motion.getPosition().distanceTo(stancePose('beta').position)).toBeLessThan(1e-6);
    expect(motion.isTraveling).toBe(false);
  });
});
