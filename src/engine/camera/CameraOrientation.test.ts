import { Quaternion, Vector3 } from 'three';
import { describe, expect, it } from 'vitest';

import {
  createOrbitPlan,
  createOrbitLeg,
  type OrbitPlan,
} from '../orbit/OrbitPlan';
import { OrbitSampler } from '../orbit/OrbitSampler';
import { lookRotation } from '../math/vector';
import { CameraMotion } from './CameraMotion';
import {
  angularSpeed,
  angleToTarget,
  createRollProbe,
  headingError,
  pitchOf,
  readOrientation,
  signedYawRate,
  velocityFollowError,
} from './CameraTelemetry';

/**
 * 方向跟随：能识别「镜头沿轨道飞、视线却不跟着拐」的确定性测试。
 *
 * 用户的原话是「轨道转弯时视角没有看向对应方向，而是一直保持一个视角」。
 * 旧实现的朝向是 `startQuaternion → endQuaternion` 的整段球面插值——
 * 只由两端机位决定，路径中间拐了几个弯完全没参与计算。
 *
 * 因此这一组测的不是「转角够不够平滑」，而是**视线有没有跟着路走**：
 * - `lookAheadError`：视线与「前方某处轨道点」的最小夹角（0 = 正对着）；
 * - `signedYawRate`：左右转向是否真的发生（S 形必须出现换向）；
 * - `rollTwist`：绕视轴的扭转（近极点不许突跳）；
 * - `angularSpeed`：转身速度是否有界。
 *
 * 阈值的选择依据写在每个断言旁边：都是「肉眼能看出来的偏差」而不是
 * 「刚好卡住旧实现」。人眼在 55° 视场下对 3° 以上的方向偏差就开始有感觉，
 * 所以巡航阈值都取在个位数到十几度量级。
 */

type Anchor = [id: string, position: [number, number, number]];

type Flight = {
  plan: OrbitPlan;
  sampler: OrbitSampler;
  leg: ReturnType<typeof createOrbitLeg> & object;
  duration: number;
  samples: Frame[];
};

type Frame = {
  raw: number;
  railU: number | null;
  position: Vector3;
  quaternion: Quaternion;
  forward: Vector3;
  up: Vector3;
};

/**
 * 用与生产装配层**同构**的方式构造起始位姿：
 * 停靠位 = 轨道点沿切向后撤 + 抬升，视线指向轨道点（见 `createOrbitPlan`）。
 * 手搓一个位姿会让测试落在「金轨上」，绕过伴轨偏移这个真实约束。
 */
function stanceQuaternion(plan: OrbitPlan, nodeId: string): Quaternion {
  const stance = plan.stances.get(nodeId);
  if (!stance) throw new Error(`节点不在计划里：${nodeId}`);
  const direction = new Vector3().subVectors(stance.lookAt, stance.position).normalize();
  return lookRotation(stance.position, direction);
}

/** 沿一段轨道飞完，逐帧记录**真实**位姿（不是理想曲线上的点）。 */
function fly(plan: OrbitPlan, fromId: string, toId: string, sampleCount = 320): Flight {
  const sampler = new OrbitSampler(plan);
  const motion = new CameraMotion({ sampler });

  const stance = plan.stances.get(fromId);
  if (!stance) throw new Error(`起点不在计划里：${fromId}`);
  motion.setPose(stance.position.clone(), stanceQuaternion(plan, fromId), stance.u);

  const leg = createOrbitLeg(plan, fromId, toId);
  if (!leg) throw new Error(`无法构造航段：${fromId} → ${toId}`);

  const target = plan.stances.get(toId);
  if (!target) throw new Error(`终点不在计划里：${toId}`);
  const endLookAt = target.lookAt.clone();

  const duration = motion.travelOrbit(leg, endLookAt);
  const dt = duration / sampleCount;

  const samples: Frame[] = [];
  for (let index = 0; index < sampleCount; index += 1) {
    const frame = motion.update(dt);
    const reading = readOrientation(frame.position, frame.quaternion);
    samples.push({
      raw: frame.progress,
      railU: frame.railU,
      position: reading.position.clone(),
      quaternion: frame.quaternion.clone(),
      forward: reading.forward.clone(),
      up: reading.up.clone(),
    });
  }

  return { plan, sampler, leg, duration, samples };
}

/** 巡航区间：出发与抵达都在换构图，方向跟随只在中间段有意义。 */
const CRUISE = { from: 0.18, to: 0.82 };

/**
 * 本段在某个轨道参数处的**前进方向**。
 *
 * `OrbitSampler.tangentAt` 给的是沿 u 增大方向的切线；反向行程真正往前走的是
 * `-tangent`。这一行就是「反向前视」的全部秘密：漏了符号，误差直接变 180°。
 */
function travelDirection(flight: Flight, railU: number): Vector3 {
  const tangent = flight.sampler.tangentAt(railU, new Vector3());
  const backward = 'backward' in flight.leg ? Boolean(flight.leg.backward) : false;
  return backward ? tangent.negate() : tangent;
}

type Metrics = {
  maxHeadingErrorDeg: number;
  meanHeadingErrorDeg: number;
  maxVelocityErrorDeg: number;
  maxAngularSpeedDeg: number;
  yawSignChanges: number;
  maxRollTwistDeg: number;
  maxPitchDeg: number;
};

function measure(flight: Flight): Metrics {
  const rollProbe = createRollProbe();
  const dt = flight.duration / flight.samples.length;

  let maxHeading = 0;
  let sumHeading = 0;
  let headingCount = 0;
  let maxVelocity = 0;
  let maxAngular = 0;
  let maxTwist = 0;
  let maxPitch = 0;
  let yawSign = 0;
  let signChanges = 0;

  for (let index = 0; index < flight.samples.length; index += 1) {
    const frame = flight.samples[index]!;
    const previous = flight.samples[index - 1];

    const twist = rollProbe.measure(frame.forward, frame.up);
    maxTwist = Math.max(maxTwist, Math.abs(twist));
    maxPitch = Math.max(maxPitch, Math.abs(pitchOf(frame.forward)));

    if (previous) {
      const speed = angularSpeed(previous.quaternion, frame.quaternion, dt);
      if (speed !== null) maxAngular = Math.max(maxAngular, speed);

      const yaw = signedYawRate(previous.forward, frame.forward, dt);
      if (yaw !== null && Math.abs(yaw) > 0.05) {
        const sign = Math.sign(yaw);
        if (yawSign !== 0 && sign !== yawSign) signChanges += 1;
        yawSign = sign;
      }

      const velocityError = velocityFollowError(frame.forward, previous.position, frame.position);
      if (velocityError !== null) {
        maxVelocity = Math.max(maxVelocity, velocityError);
      }
    }

    if (frame.raw < CRUISE.from || frame.raw > CRUISE.to || frame.railU === null) continue;

    const error = headingError(frame.forward, travelDirection(flight, frame.railU));
    maxHeading = Math.max(maxHeading, error);
    sumHeading += error;
    headingCount += 1;
  }

  return {
    maxHeadingErrorDeg: (maxHeading * 180) / Math.PI,
    meanHeadingErrorDeg: ((sumHeading / Math.max(1, headingCount)) * 180) / Math.PI,
    maxVelocityErrorDeg: (maxVelocity * 180) / Math.PI,
    maxAngularSpeedDeg: (maxAngular * 180) / Math.PI,
    yawSignChanges: signChanges,
    maxRollTwistDeg: (maxTwist * 180) / Math.PI,
    maxPitchDeg: (maxPitch * 180) / Math.PI,
  };
}

function plan(anchors: readonly Anchor[]): OrbitPlan {
  return createOrbitPlan(anchors.map(([id, position]) => ({ id, position })));
}

/* ───────────────────────────── 测试几何 ───────────────────────────── */

/**
 * S 形：起点与终点视线都朝 -Z，中间先向左摆约 25°、再向右摆约 26°。
 *
 * 这正是旧算法最狼狈的形状：两端方向相同 → 球面插值几乎不动，
 * 而路径在中段横向扫过二十多个世界单位。
 */
const S_CURVE: Anchor[] = [
  ['a', [0, 0, 0]],
  ['b', [0, 0, -14]],
  ['c', [-12, 0, -26]],
  ['d', [-12, 0, -38]],
  ['e', [0, 0, -50]],
  ['f', [0, 0, -64]],
];

const STRAIGHT: Anchor[] = [
  ['a', [0, 0, 0]],
  ['b', [0, 0, -16]],
  ['c', [0, 0, -32]],
  ['d', [0, 0, -48]],
];

const LEFT_TURN: Anchor[] = [
  ['a', [0, 0, 0]],
  ['b', [0, 0, -16]],
  ['c', [-14, 0, -26]],
  ['d', [-30, 0, -28]],
];

const RIGHT_TURN: Anchor[] = [
  ['a', [0, 0, 0]],
  ['b', [0, 0, -16]],
  ['c', [14, 0, -26]],
  ['d', [30, 0, -28]],
];

/** 连续多弯：左右交替三次。 */
const ZIGZAG: Anchor[] = [
  ['a', [0, 0, 0]],
  ['b', [0, 0, -12]],
  ['c', [-10, 0, -22]],
  ['d', [6, 0, -32]],
  ['e', [-8, 0, -42]],
  ['f', [0, 0, -54]],
];

/** 上下三维曲线：先爬升再俯冲。 */
const VERTICAL_CURVE: Anchor[] = [
  ['a', [0, 0, 0]],
  ['b', [0, 7, -12]],
  ['c', [0, 13, -22]],
  ['d', [0, 6, -34]],
  ['e', [0, -4, -44]],
];

/** 近天底：路径几乎垂直向下，视线与「世界向上」几乎平行。 */
const NEAR_NADIR: Anchor[] = [
  ['a', [0, 34, 0]],
  ['b', [0.6, 24, -0.4]],
  ['c', [-0.6, 14, 0.8]],
  ['d', [0.2, 3, 1.4]],
];

/** 近天顶：同一条路反过来看。 */
const NEAR_ZENITH: Anchor[] = [
  ['a', [0.2, 3, 1.4]],
  ['b', [-0.6, 14, 0.8]],
  ['c', [0.6, 24, -0.4]],
  ['d', [0, 34, 0]],
];

const GEOMETRIES: Array<{ name: string; anchors: Anchor[]; from: string; to: string }> = [
  { name: '直线', anchors: STRAIGHT, from: 'a', to: 'd' },
  { name: '左转弯', anchors: LEFT_TURN, from: 'a', to: 'd' },
  { name: '右转弯', anchors: RIGHT_TURN, from: 'a', to: 'd' },
  { name: 'S 形', anchors: S_CURVE, from: 'a', to: 'f' },
  { name: '连续弯道', anchors: ZIGZAG, from: 'a', to: 'f' },
  { name: '上下三维', anchors: VERTICAL_CURVE, from: 'a', to: 'e' },
  { name: '近天底', anchors: NEAR_NADIR, from: 'a', to: 'd' },
  { name: '近天顶', anchors: NEAR_ZENITH, from: 'a', to: 'd' },
  { name: 'S 形反向', anchors: S_CURVE, from: 'f', to: 'a' },
];

describe('摄像机方向跟随（旧算法：整段起终点四元数插值）', () => {
  it('先打印九种几何的实测指标', () => {
    const rows = GEOMETRIES.map((geometry) => {
      const flight = fly(plan(geometry.anchors), geometry.from, geometry.to);
      const metrics = measure(flight);
      return {
        几何: geometry.name,
        时长s: Number(flight.duration.toFixed(2)),
        航向误差峰值: Number(metrics.maxHeadingErrorDeg.toFixed(1)),
        航向误差均值: Number(metrics.meanHeadingErrorDeg.toFixed(1)),
        角速度峰值: Number(metrics.maxAngularSpeedDeg.toFixed(0)),
        偏航换向: metrics.yawSignChanges,
        滚转扭转: Number(metrics.maxRollTwistDeg.toFixed(1)),
        俯仰峰值: Number(metrics.maxPitchDeg.toFixed(0)),
      };
    });
    // eslint-disable-next-line no-console
    console.log('\n' + rows.map((row) => JSON.stringify(row)).join('\n'));
    expect(rows.length).toBe(GEOMETRIES.length);
  });

  it('直线航线：视线始终跟着路走', () => {
    const flight = fly(plan(STRAIGHT), 'a', 'd');
    const metrics = measure(flight);
    // 对照组：直线两端停靠姿态的视线本来就同向，旧实现也能过。
    // 6.7° 是停靠构图自带的俯角（atan(arrivalRise / arrivalDistance)
    // = atan(0.85 / 7.2) = 6.73°），不是误差；阈值取 10° 留出测量余量。
    expect(metrics.maxHeadingErrorDeg).toBeLessThan(10);
  });

  it('S 形：视线必须跟着左右两次转向走', () => {
    const flight = fly(plan(S_CURVE), 'a', 'f');
    const metrics = measure(flight);

    // 路在中段横向摆出约 25°，视场 55° 下这是「明显看歪了」。
    expect(metrics.maxHeadingErrorDeg).toBeLessThan(12);
    // 起点与终点视线同向，路径却要求先左后右：至少要换向一次。
    expect(metrics.yawSignChanges).toBeGreaterThanOrEqual(1);
  });

  it('左转弯 / 右转弯：转弯过程中视线不滞后于路', () => {
    for (const geometry of [GEOMETRIES[1]!, GEOMETRIES[2]!]) {
      const flight = fly(plan(geometry.anchors), geometry.from, geometry.to);
      const metrics = measure(flight);
      expect(metrics.maxHeadingErrorDeg, geometry.name).toBeLessThan(14);
      expect(Math.abs(metrics.yawSignChanges), geometry.name).toBe(0);
    }
  });

  it('连续弯道：每一次弯都要响应', () => {
    const flight = fly(plan(ZIGZAG), 'a', 'f');
    const metrics = measure(flight);
    expect(metrics.maxHeadingErrorDeg).toBeLessThan(14);
    // 左右交替三次，至少要换向两次。
    expect(metrics.yawSignChanges).toBeGreaterThanOrEqual(2);
  });

  it('上下三维曲线：俯仰跟着路走，不是平视一路', () => {
    const flight = fly(plan(VERTICAL_CURVE), 'a', 'e');
    const metrics = measure(flight);
    expect(metrics.maxHeadingErrorDeg).toBeLessThan(14);
    // 这条路最高与最低差 17 个世界单位，视线俯仰必然跨过 0 两侧。
    expect(metrics.maxPitchDeg).toBeGreaterThan(10);
  });

  it('反向行程：视线跟的是新的前进方向（不能倒着看）', () => {
    const flight = fly(plan(S_CURVE), 'f', 'a');
    const metrics = measure(flight);
    // 反向上「跟着旧方向」等于背对航线，误差会接近 180°。
    expect(metrics.maxHeadingErrorDeg).toBeLessThan(14);
  });

  it('近天顶 / 近天底：滚转不突变', () => {
    for (const geometry of [GEOMETRIES[6]!, GEOMETRIES[7]!]) {
      const flight = fly(plan(geometry.anchors), geometry.from, geometry.to);
      const metrics = measure(flight);
      // 视线与「世界向上」几乎平行是这个形状的全部意义：
      // 用世界向上建基的方案会在这里把绕视轴的自转速度放大到发散。
      expect(metrics.maxPitchDeg, geometry.name).toBeGreaterThan(60);
      // 每帧绕视轴扭转不超过 2°：10 秒航段里累计也不会转圈。
      expect(metrics.maxRollTwistDeg, geometry.name).toBeLessThan(2);
    }
  });

  it('角速度有界：任何几何都不允许甩镜头', () => {
    for (const geometry of GEOMETRIES) {
      const flight = fly(plan(geometry.anchors), geometry.from, geometry.to);
      const metrics = measure(flight);
      // 130°/s 约为「一秒转三分之一圈」，是这段运镜可接受的上限。
      expect(metrics.maxAngularSpeedDeg, geometry.name).toBeLessThan(130);
    }
  });

  it('抵达帧位姿与停靠姿态逐位一致（构图不漂）', () => {
    for (const geometry of GEOMETRIES.slice(0, 6)) {
      const flight = fly(plan(geometry.anchors), geometry.from, geometry.to);
      const last = flight.samples[flight.samples.length - 1]!;
      const stance = flight.plan.stances.get(geometry.to)!;
      expect(last.position.distanceTo(stance.position), geometry.name).toBeLessThan(2e-3);
      expect(last.quaternion.angleTo(stanceQuaternion(flight.plan, geometry.to)), geometry.name)
        .toBeLessThan(0.02);
    }
  });

  it('视线与「指向目标星」的夹角在抵达时为 0', () => {
    const flight = fly(plan(S_CURVE), 'a', 'f');
    const last = flight.samples[flight.samples.length - 1]!;
    const stance = flight.plan.stances.get('f')!;
    expect(angleToTarget(last.forward, last.position, stance.lookAt)).toBeLessThan(0.02);
  });
});
