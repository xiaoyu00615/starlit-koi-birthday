import { Vector3, type Quaternion } from 'three';
import { describe, expect, it } from 'vitest';

import { lookRotation } from '../math/vector';
import {
  createEntryLeg,
  createOrbitLeg,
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
  railOffset: number | null;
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
  return distanceToRailWith(plan, position, uFrom, uTo, 160);
}

/**
 * 同上，但采样更密。
 *
 * 折线近似会**高估**最近距离（弦在弧的内侧），160 段时误差可达 0.07；
 * 要和遥测做 0.01 级的逐帧对账，必须把插值误差压到远小于这个量级。
 */
function distanceToRailWith(
  plan: OrbitPlan,
  position: Vector3,
  uFrom: number,
  uTo: number,
  samples: number,
): number {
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

/**
 * 真实航线的速度回归（M01-R1.2 / P5）。
 *
 * `maxMeanSpeed = 42` 约束的是平均速度；瞬时峰值可以到它的 3 倍（126）。
 * 这里用逐帧差分把**实测**峰值钉住，顺便把「入场 71.0」这个旧数字变成
 * 一条会失败的断言：入场现在沿引导线缓动，峰值只有 34 上下。
 */
describe('真实航线：速度', () => {
  const ROUTE = [
    { id: 'departure', position: [0, 0, 0] as const },
    { id: 'encounter', position: [7.6, 2.2, -11.5] as const },
    { id: 'eternity', position: [0.4, -1.4, -63] as const },
    { id: 'wish', position: [6.6, 4.1, -52] as const },
    { id: 'fortune', position: [-6.4, 3.4, -21.5] as const },
    { id: 'courage', position: [4.6, -2.7, -31.5] as const },
    { id: 'guardian', position: [-8.8, 1.1, -41.5] as const },
  ];

  const plan = createOrbitPlan(ROUTE, CAMERA_TUNING);
  const sampler = new OrbitSampler(plan, CAMERA_TUNING);

  const peakSpeedOf = (motion: CameraMotion): number => {
    let previous = motion.getPosition();
    let peak = 0;
    for (let frame = 0; frame < 6000; frame += 1) {
      const current = motion.update(FRAME);
      peak = Math.max(peak, current.position.distanceTo(previous) / FRAME);
      previous = current.position.clone();
      if (current.arrived) break;
    }
    return peak;
  };

  it('入场段：沿引导线，峰值 < 最大平均速度（旧实现 71.0）', () => {
    const motion = new CameraMotion({ sampler });
    const overview = plan.overview;
    const direction = new Vector3().subVectors(plan.entry.to, overview.position).normalize();
    motion.setPose(overview.position.clone(), lookRotation(overview.position, direction), null);

    const leg = createEntryLeg(plan, 'departure', CAMERA_TUNING)!;
    motion.travelOrbit(leg, plan.stances.get('departure')!.lookAt.clone());

    const peak = peakSpeedOf(motion);
    expect(peak).toBeLessThan(CAMERA_TUNING.maxMeanSpeed);
    expect(peak).toBeGreaterThan(CAMERA_TUNING.cruiseSpeed);
  });

  it('七个航段：逐帧峰值不超过 50（实测最高 45.9），且平均速度不超限', () => {
    let at = 'departure';
    let u = plan.stances.get('departure')!.u;
    const peaks: string[] = [];

    for (let index = 1; index < ROUTE.length; index += 1) {
      const to = ROUTE[index]!.id;
      const leg = createOrbitLegFromU(plan, u, to, CAMERA_TUNING)!;

      const motion = new CameraMotion({ sampler });
      const stance = plan.stances.get(at)!;
      const direction = new Vector3().subVectors(stance.lookAt, stance.position).normalize();
      motion.setPose(stance.position.clone(), lookRotation(stance.position, direction), stance.u);
      motion.travelOrbit(leg, plan.stances.get(to)!.lookAt.clone());

      const peak = peakSpeedOf(motion);
      peaks.push(`${at}->${to} ${peak.toFixed(1)}`);
      expect(leg.arcLength / leg.duration).toBeLessThanOrEqual(
        CAMERA_TUNING.maxMeanSpeed + 1e-6,
      );
      expect(peak, `${at}->${to}`).toBeLessThan(50);

      u = plan.stances.get(to)!.u;
      at = to;
    }

    expect(peaks).toHaveLength(6);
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

    expect(max).toBeLessThanOrEqual(COMPANION.endpointOffset + 0.05);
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

  it('即时落位后 railOffset 也是真实距离（不是 0）', () => {
    const motion = motionAt('alpha', true);
    motion.travelOrbit(
      createOrbitLegFromU(PLAN, PLAN.stances.get('alpha')!.u, 'beta', CAMERA_TUNING)!,
      planLookAt('beta'),
    );

    const beta = PLAN.stances.get('beta')!;
    expect(motion.currentRailU).toBeCloseTo(beta.u, 9);
    expect(motion.getRailOffset()).not.toBeNull();
    expect(motion.getRailOffset()!).toBeCloseTo(beta.position.distanceTo(beta.lookAt), 9);
  });
});

/**
 * 贴轨距离语义（M01-R1.2 / P2）。
 *
 * 上一版在 `setPose` / instant / arrived 三处把 `railOffset` 硬写成 0，
 * 而抵达时镜头停在停靠位，离金轨其实是 `arrivalDistance` 量级 ——
 * 等于把不存在的距离伪造成 0。这组用例盯住「字面为真」。
 */
describe('贴轨距离：railOffset 必须是量出来的', () => {
  it('落到停靠位（snapTo / 刷新恢复）时，railOffset = 停靠位到金轨的真实距离', () => {
    const stance = PLAN.stances.get('alpha')!;
    const motion = motionAt('alpha');

    expect(motion.getRailOffset()).not.toBeNull();
    expect(motion.getRailOffset()!).toBeGreaterThan(1);
    expect(motion.getRailOffset()!).toBeCloseTo(stance.position.distanceTo(stance.lookAt), 9);
    expect(motion.getRailOffset()!).toBeLessThanOrEqual(COMPANION.endpointOffset);
  });

  it('没有轨道参考位置时 railOffset 为 null，而不是 0', () => {
    const motion = new CameraMotion({ sampler: SAMPLER });
    const overview = PLAN.overview;
    const direction = new Vector3().subVectors(overview.lookAt, overview.position).normalize();
    motion.setPose(overview.position.clone(), lookRotation(overview.position, direction), null);

    expect(motion.currentRailU).toBeNull();
    expect(motion.getRailOffset()).toBeNull();
  });

  it('飞行中每帧的 railOffset 与几何复算逐位一致，且不超过伴轨偏移上界', () => {
    const leg = createOrbitLegFromU(PLAN, PLAN.stances.get('alpha')!.u, 'beta', CAMERA_TUNING)!;
    const samples = runLeg(motionAt('alpha'), 'beta', FRAME);

    for (const sample of samples) {
      expect(sample.railOffset).not.toBeNull();
      expect(sample.railOffset!).toBeLessThanOrEqual(COMPANION.endpointOffset + 1e-6);

      // 定义式复算：railOffset = 该 u 处轨道点到摄像机的距离。
      const exact = sampleOrbitPoint(PLAN, sample.railU!, new Vector3()).distanceTo(
        sample.position,
      );
      expect(Math.abs(sample.railOffset! - exact)).toBeLessThan(1e-9);

      // 与「到整条轨道的最近点距离」对比：伴轨偏移带一个很大的**切向**后撤分量，
      // 所以最近点总在摄像机的后方，最近距离只会更小（实测尾段可差 4.2）。
      // 这里钉的是不变量而不是差值上界：最近距离永远不可能大于「到参考点的距离」，
      // 一旦遥测报的是别的 u 处的点，这条断言会立刻翻。
      const nearest = distanceToRailWith(PLAN, sample.position, leg.uFrom, leg.uTo, 2000);
      expect(nearest).toBeLessThanOrEqual(sample.railOffset! + 1e-6);
    }
  });

  it('偏心量始终只是「横向 + 抬升」，主体是沿轨后撤：镜头在轨道的切向管里', () => {
    const samples = runLeg(motionAt('alpha'), 'beta', FRAME);

    // 垂直于轨道的分量上界：sqrt(midLateral² + rise²)。
    // 后撤分量再大也只是「在轨道上游一点」，不会把镜头甩出轨道所在的管。
    const lateralBound = Math.hypot(COMPANION.midLateral, CAMERA_TUNING.arrivalRise);

    for (const sample of samples) {
      const rail = sampleOrbitPoint(PLAN, sample.railU!, new Vector3());
      const tangent = PLAN.curve.getTangentAt(sample.railU!, new Vector3());
      const offset = sample.position.clone().sub(rail);
      const along = offset.dot(tangent);
      const perpendicular = offset.clone().addScaledVector(tangent, -along).length();

      expect(perpendicular).toBeLessThanOrEqual(lateralBound + 1e-6);
      // 后撤分量为负（在轨道上游），且中段被收到 midPullBack 附近。
      expect(along).toBeLessThanOrEqual(1e-6);
    }
  });

  it('抵达的那一帧 railOffset 是停靠距离，不是 0', () => {
    const samples = runLeg(motionAt('alpha'), 'beta', FRAME);
    const tail = samples[samples.length - 1]!;
    const beta = PLAN.stances.get('beta')!;

    expect(tail.railU).toBeCloseTo(beta.u, 6);
    expect(tail.railOffset).toBeCloseTo(beta.position.distanceTo(beta.lookAt), 6);
    expect(tail.railOffset!).toBeGreaterThan(1);
  });

  it('暂停期间 railOffset 一并冻结', () => {
    const motion = motionAt('alpha');
    motion.travelOrbit(
      createOrbitLegFromU(PLAN, PLAN.stances.get('alpha')!.u, 'gamma', CAMERA_TUNING)!,
      planLookAt('gamma'),
    );
    for (let index = 0; index < 20; index += 1) motion.update(FRAME);

    motion.pause();
    const frozen = motion.getRailOffset();
    expect(frozen).not.toBeNull();

    for (let index = 0; index < 30; index += 1) motion.update(FRAME);
    expect(motion.getRailOffset()).toBe(frozen);
  });
});

/**
 * 入场段（M01-R1.2 / P6）。
 *
 * 旧实现把入场写成 `uFrom === uTo` 的零长度轨段：`railU` 全程不动，
 * 位移完全来自「起点偏差补偿」。观者看到的是镜头和可见轨迹脱节。
 * 现在入场走一条**被画出来**的引导线，遥测里没有主轨道参数。
 */
describe('入场段：沿可见引导线进场', () => {
  const entryMotion = (): CameraMotion => {
    const motion = new CameraMotion({ sampler: SAMPLER });
    const overview = PLAN.overview;
    const direction = new Vector3().subVectors(PLAN.entry.to, overview.position).normalize();
    motion.setPose(overview.position.clone(), lookRotation(overview.position, direction), null);
    return motion;
  };

  const runEntry = (): { samples: Sample[]; leg: ReturnType<typeof createEntryLeg> } => {
    const motion = entryMotion();
    const leg = createEntryLeg(PLAN, 'alpha', CAMERA_TUNING)!;
    motion.travelOrbit(leg, planLookAt('alpha'));

    const samples: Sample[] = [];
    for (let index = 0; index < 4000; index += 1) {
      const frame = motion.update(FRAME);
      samples.push({
        position: frame.position.clone(),
        quaternion: frame.quaternion.clone(),
        progress: frame.progress,
        railOffset: frame.railOffset,
        railU: frame.railU,
      });
      if (frame.arrived) break;
    }

    return { samples, leg };
  };

  /** 点到入场引导线的距离（引导线是直线，投影即可）。 */
  const distanceToEntryLine = (position: Vector3): number => {
    const origin = PLAN.entry.from;
    const direction = PLAN.entry.direction;
    const projected = new Vector3().subVectors(position, origin).dot(direction);
    const clamped = Math.max(0, Math.min(PLAN.entry.length, projected));
    const closest = origin.clone().addScaledVector(direction, clamped);
    return closest.distanceTo(position);
  };

  it('飞行中不在主轨道上：railU 与 railOffset 都是 null', () => {
    const { samples } = runEntry();
    const airborne = samples.filter((sample) => sample.progress < 0.999);

    expect(airborne.length).toBeGreaterThan(30);
    for (const sample of airborne) {
      expect(sample.railU).toBeNull();
      expect(sample.railOffset).toBeNull();
    }
  });

  it('位置严格贴在引导线上（脱轨距离 < 1e-6）', () => {
    const { samples } = runEntry();

    for (const sample of samples) {
      expect(distanceToEntryLine(sample.position)).toBeLessThan(1e-6);
    }
  });

  it('起点就是全景机位、终点就是停靠位：不靠偏差补偿硬拖', () => {
    const { samples } = runEntry();

    expect(samples[0]!.position.distanceTo(PLAN.overview.position)).toBeLessThan(0.6);
    expect(
      samples[samples.length - 1]!.position.distanceTo(stancePose('alpha').position),
    ).toBeLessThan(1e-6);
  });

  it('进度单调、且不会「提前到站」后干等：到达终点的时间与时长一致', () => {
    const { samples, leg } = runEntry();
    const expectedFrames = Math.ceil(leg!.duration / FRAME);

    // 旧实现 45% 进度就把镜头拉到位，剩下 55% 原地不动（实测）。
    expect(samples.length).toBeLessThanOrEqual(expectedFrames + 1);
    expect(samples.length).toBeGreaterThanOrEqual(expectedFrames - 1);

    let previous = -1;
    for (const sample of samples) {
      expect(sample.progress).toBeGreaterThanOrEqual(previous);
      previous = sample.progress;
    }
  });

  it('抵达后接回主轨道：railU = 目标节点的 u，railOffset 是真实停靠距离', () => {
    const { samples } = runEntry();
    const tail = samples[samples.length - 1]!;
    const alpha = PLAN.stances.get('alpha')!;

    expect(tail.railU).toBeCloseTo(alpha.u, 6);
    expect(tail.railOffset).not.toBeNull();
    expect(tail.railOffset!).toBeCloseTo(alpha.position.distanceTo(alpha.lookAt), 6);
  });
});

describe('时长上限：源码、测试与文档是同一个口径', () => {
  // 文档写的是「航段时长超过基础时长两倍半、或超过 8 秒之后，宁可让镜头滞后」。
  // 两条都是**上界**，所以真正的上限是 `min(2.5 × base, 8)`。
  //
  // 旧写法是 `Math.max(base * 2.5, Math.min(base, 8))`：第二项在第一项面前
  // 恒为 0（base 的 2.5 倍 ≥ base），于是 8 秒这条约束是死代码——
  // 源码写了、文档写了，测试却证明不了。下面两条就是它的咬合点。
  const ROUTE = [
    { id: 'departure', position: [0, 0, 0] as const },
    { id: 'encounter', position: [7.6, 2.2, -11.5] as const },
    { id: 'eternity', position: [0.4, -1.4, -63] as const },
    { id: 'wish', position: [6.6, 4.1, -52] as const },
    { id: 'fortune', position: [-6.4, 3.4, -21.5] as const },
    { id: 'courage', position: [4.6, -2.7, -31.5] as const },
    { id: 'guardian', position: [-8.8, 1.1, -41.5] as const },
  ];

  const plan = createOrbitPlan(ROUTE, CAMERA_TUNING);
  const sampler = new OrbitSampler(plan, CAMERA_TUNING);

  const fly = (from: string, to: string) => {
    const leg = createOrbitLeg(plan, from, to, CAMERA_TUNING)!;
    const motion = new CameraMotion({ sampler, tuning: CAMERA_TUNING });
    const stance = plan.stances.get(from)!;
    const direction = new Vector3().subVectors(stance.lookAt, stance.position).normalize();
    motion.setPose(stance.position.clone(), lookRotation(stance.position, direction), stance.u);
    const arrival = sampler.arrivalFrame(leg);
    motion.travelOrbit(
      leg,
      arrival ? arrival.railPoint.clone().add(new Vector3(-1.35, -0.28, 0)) : stance.lookAt.clone(),
    );
    return { leg, adjustment: motion.durationAdjustment };
  };

  it('长航段被 8 秒截断：2.5 倍基础时长（8.5）不再生效', () => {
    const { leg, adjustment } = fly('guardian', 'wish');

    expect(adjustment.base).toBeGreaterThan(3.2);
    expect(adjustment.base * 2.5).toBeGreaterThan(8);
    // 上界取更紧的那条：min(8.5, 8) = 8。
    expect(adjustment.actual).toBeCloseTo(8, 6);
    // 旧写法会给出 8.5——这一条在回归时会立刻变红。
    expect(adjustment.actual).toBeLessThan(adjustment.base * 2.5);
    expect(adjustment.capped).toBe(true);
    expect(leg.arcLength).toBeGreaterThan(60);
  });

  it('短航段被 2.5 倍基础时长截断：8 秒这条上界不参与', () => {
    const { adjustment } = fly('courage', 'fortune');

    expect(adjustment.base).toBeLessThan(3.2);
    expect(adjustment.base * 2.5).toBeLessThan(8);
    expect(adjustment.actual).toBeLessThanOrEqual(adjustment.base * 2.5 + 1e-9);
    expect(adjustment.capped).toBe(true);
  });

  it('没撞上限的航段：actual 恰好等于需求，capped 为 false', () => {
    const { adjustment } = fly('departure', 'encounter');

    expect(adjustment.capped).toBe(false);
    expect(adjustment.actual).toBeGreaterThan(adjustment.base);
    expect(adjustment.actual).toBeLessThan(Math.min(adjustment.base * 2.5, 8) - 1e-6);
  });
});
