import { Vector3, type Quaternion } from 'three';
import { describe, expect, it } from 'vitest';

import {
  createOrbitPlan,
  createOrbitLeg,
  type OrbitPlan,
} from '../orbit/OrbitPlan';
import { OrbitSampler } from '../orbit/OrbitSampler';
import { lookRotation } from '../math/vector';
import { smoothstep } from '../math/easing';
import { CAMERA_TUNING } from './CameraConfig';
import { resolveLookAhead } from './CameraLookAhead';
import { CameraMotion } from './CameraMotion';
import {
  angularSpeed,
  angleToTarget,
  createRollProbe,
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
  /** 末帧「对齐到精确解」实际转过的角度（弧度）。生产路径由控制器如实记账。 */
  snapAngle: number;
  /** 控制器自己的出发 / 抵达融合窗口，用来界定「巡航段」。 */
  windows: { introEnd: number; outroStart: number };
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

  return {
    plan,
    sampler,
    leg,
    duration,
    samples,
    snapAngle: motion.arrivalSnapAngle,
    windows: motion.blendWindows,
  };
}

/**
 * 旧算法的完整复现：位置照旧（含伴轨偏移），**只有朝向是旧的**。
 *
 * 旧实现在 `CameraMotion.update` 里写的是
 * `quaternion.slerpQuaternions(startQuaternion, endQuaternion, smoothstep(0.05, 0.95, raw))`
 * ——只有两端机位参与，路径中间拐了几个弯完全没算进去。
 *
 * 这里直接把那段公式搬到测试里，而不是给生产代码加一个「旧模式」开关：
 * 生产代码不该为了测试保留一条死路径。
 */
function flyLegacy(
  plan: OrbitPlan,
  fromId: string,
  toId: string,
  sampleCount = 320,
): Flight {
  const base = fly(plan, fromId, toId, sampleCount);
  const startQuaternion = stanceQuaternion(plan, fromId);
  const endQuaternion = stanceQuaternion(plan, toId);
  const samples: Frame[] = base.samples.map((frame) => {
    const weight = smoothstep(0.05, 0.95, frame.raw);
    const quaternion = startQuaternion.clone().slerp(endQuaternion, weight);
    const reading = readOrientation(frame.position, quaternion);
    return {
      ...frame,
      quaternion,
      forward: reading.forward.clone(),
      up: reading.up.clone(),
    };
  });

  return { ...base, samples, snapAngle: 0 };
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
  /** 视线与「本帧解析出的动态前视目标」的夹角峰值（门禁用）。 */
  maxLookErrorDeg: number;
  meanLookErrorDeg: number;
  /** 视线与实际速度方向的夹角峰值：完全不依赖几何元数据。 */
  maxVelocityErrorDeg: number;
  maxAngularSpeedDeg: number;
  /** 巡航段内偏航换向次数。 */
  yawSignChanges: number;
  /**
   * 视线累计转动 / 路径累计转动。
   *
   * 这个比值直接回答用户那句「一直保持一个视角」：路转了 40°、视线只转了
   * 4°，比值就是 0.1。它与前视距离无关，也不会被伴轨横移污染——
   * 横移只改变「看哪儿」，不改变「有没有转」。
   */
  turnRatio: number;
  /** 同一条比值，但统计整段（含出发 / 抵达），不受巡航窗切分影响。 */
  turnRatioAll: number;
  maxRollTwistDeg: number;
  maxPitchDeg: number;
};

function measure(flight: Flight): Metrics {
  const rollProbe = createRollProbe();
  const dt = flight.duration / flight.samples.length;

  let maxLook = 0;
  let sumLook = 0;
  let lookCount = 0;
  let maxVelocity = 0;
  let maxAngular = 0;
  let maxTwist = 0;
  let maxPitch = 0;
  let yawSign = 0;
  let signChanges = 0;
  let viewTurn = 0;
  let pathTurn = 0;
  let viewTurnAll = 0;
  let pathTurnAll = 0;

  for (let index = 0; index < flight.samples.length; index += 1) {
    const frame = flight.samples[index]!;
    const previous = flight.samples[index - 1];

    const twist = rollProbe.measure(frame.forward, frame.up);
    maxTwist = Math.max(maxTwist, Math.abs(twist));
    maxPitch = Math.max(maxPitch, Math.abs(pitchOf(frame.forward)));

    if (previous) {
      const speed = angularSpeed(previous.quaternion, frame.quaternion, dt);
      if (speed !== null) maxAngular = Math.max(maxAngular, speed);

      const velocityError = velocityFollowError(frame.forward, previous.position, frame.position);
      if (velocityError !== null) {
        maxVelocity = Math.max(maxVelocity, velocityError);
      }
    }

    if (frame.railU !== null && previous) {
      const yawAll = signedYawRate(previous.forward, frame.forward, dt);
      if (yawAll !== null) viewTurnAll += Math.abs(yawAll);
      const pathAll = signedYawRate(
        travelDirection(flight, previous.railU ?? frame.railU),
        travelDirection(flight, frame.railU),
        dt,
      );
      if (pathAll !== null) pathTurnAll += Math.abs(pathAll);
    }

    // 巡航窗口取控制器自己的融合窗口（留 2% 余量避免边界上仍有融合残余）。
    const low = Math.max(CRUISE.from, flight.windows.introEnd + 0.02);
    const high = Math.min(CRUISE.to, flight.windows.outroStart - 0.02);
    if (frame.raw < low || frame.raw > high || frame.railU === null) continue;

    // 判据一：视线是否对着**本帧的前视目标**。
    // 前视点由 `resolveLookAhead` 独立算出，不是从求解器里读回来的，
    // 所以「求解器没跟住自己的目标」同样会被抓住。
    const speed = previous
      ? frame.position.distanceTo(previous.position) / dt
      : 0;
    const look = resolveLookAhead(
      flight.sampler,
      flight.leg,
      frame.position,
      frame.railU,
      speed,
      CAMERA_TUNING,
      { target: new Vector3(), u: null, distance: 0, requested: 0 },
    );
    const lookError = angleToTarget(frame.forward, frame.position, look.target);
    maxLook = Math.max(maxLook, lookError);
    sumLook += lookError;
    lookCount += 1;

    // 判据二：视线转了没有、转得够不够。
    const yaw = signedYawRate(previous?.forward ?? frame.forward, frame.forward, dt);
    if (previous && yaw !== null) {
      if (Math.abs(yaw) > 0.05) {
        const sign = Math.sign(yaw);
        if (yawSign !== 0 && sign !== yawSign) signChanges += 1;
        yawSign = sign;
      }
      viewTurn += Math.abs(yaw);
      pathTurn += Math.abs(
        signedYawRate(
          travelDirection(flight, previous.railU ?? frame.railU),
          travelDirection(flight, frame.railU),
          dt,
        ) ?? 0,
      );
    }
  }

  return {
    maxLookErrorDeg: (maxLook * 180) / Math.PI,
    meanLookErrorDeg: ((sumLook / Math.max(1, lookCount)) * 180) / Math.PI,
    maxVelocityErrorDeg: (maxVelocity * 180) / Math.PI,
    maxAngularSpeedDeg: (maxAngular * 180) / Math.PI,
    yawSignChanges: signChanges,
    turnRatio: pathTurn > 1e-6 ? viewTurn / pathTurn : 1,
    turnRatioAll: pathTurnAll > 1e-6 ? viewTurnAll / pathTurnAll : 1,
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
      const next = measure(fly(plan(geometry.anchors), geometry.from, geometry.to));
      const old = measure(flyLegacy(plan(geometry.anchors), geometry.from, geometry.to));
      return {
        几何: geometry.name,
        新_前视峰值: Number(next.maxLookErrorDeg.toFixed(1)),
        旧_前视峰值: Number(old.maxLookErrorDeg.toFixed(1)),
        新_转向比: Number(next.turnRatioAll.toFixed(2)),
        旧_转向比: Number(old.turnRatioAll.toFixed(2)),
        新_换向: next.yawSignChanges,
        旧_换向: old.yawSignChanges,
        新_角速度: Number(next.maxAngularSpeedDeg.toFixed(0)),
        旧_角速度: Number(old.maxAngularSpeedDeg.toFixed(0)),
      };
    });
    console.log('\n' + rows.map((row) => JSON.stringify(row)).join('\n'));
    expect(rows.length).toBe(GEOMETRIES.length);
  });
  it('直线航线：视线始终跟着路走', () => {
    const flight = fly(plan(STRAIGHT), 'a', 'd');
    const metrics = measure(flight);
    // 对照组的价值在于「换算法不该把它弄坏」：直线两端停靠姿态本来就同向，
    // 旧实现也能过。阈值 4° 是巡航段阻尼滞后的量级，不是留白。
    expect(metrics.maxLookErrorDeg).toBeLessThan(4);
    expect(metrics.turnRatio).toBeGreaterThan(0.85);
    expect(metrics.turnRatio).toBeLessThan(1.15);
  });

  it('S 形：视线必须跟着左右两次转向走', () => {
    const flight = fly(plan(S_CURVE), 'a', 'f');
    const metrics = measure(flight);

    // 判据一：始终对着本帧解析出的前视目标（前视点由几何独立算出）。
    expect(metrics.maxLookErrorDeg).toBeLessThan(25);
    // 判据二：路转了两次向，视线也必须转两次向——这是旧实现最狼狈的地方
    // （两端视线同向 → 整段球面插值几乎不动，实测巡航段一次都没换向）。
    expect(metrics.yawSignChanges).toBeGreaterThanOrEqual(2);
    // 判据三：视线累计转动与路径累计转动同量级。路转了、镜头没转，比值就塌下去。
    expect(metrics.turnRatio).toBeGreaterThan(0.8);
    expect(metrics.turnRatio).toBeLessThan(1.4);
  });

  it('左转弯 / 右转弯：转弯过程中视线不滞后于路', () => {
    for (const geometry of [GEOMETRIES[1]!, GEOMETRIES[2]!]) {
      const flight = fly(plan(geometry.anchors), geometry.from, geometry.to);
      const metrics = measure(flight);
      expect(metrics.maxLookErrorDeg, geometry.name).toBeLessThan(12);
      // 单向弯：全程同向转，不该来回摆。
      expect(metrics.yawSignChanges, geometry.name).toBeLessThanOrEqual(1);
      expect(metrics.turnRatio, geometry.name).toBeGreaterThan(0.9);
    }
  });

  it('连续弯道：每一次弯都要响应', () => {
    const flight = fly(plan(ZIGZAG), 'a', 'f');
    const metrics = measure(flight);
    // 这条夹具是全部几何里最苛的：每 10 个单位就换 98° 方向，累计 490°。
    // 按 95°/s 的上限，跟住它需要 15 秒以上的航段；时长上限（2.5 倍基础时长）
    // 先一步截断，所以「前视误差」在这里不是判据——它量的是「跟得上多少」，
    // 而设计上已经决定「宁可滞后，也不要慢动作」。
    // 真正的判据是：视线有没有在每一次弯上都转向（换向次数 + 累计转向比）。
    expect(metrics.yawSignChanges).toBeGreaterThanOrEqual(2);
    expect(metrics.turnRatio).toBeGreaterThan(0.65);
  });

  it('上下三维曲线：俯仰跟着路走，不是平视一路', () => {
    const flight = fly(plan(VERTICAL_CURVE), 'a', 'e');
    const metrics = measure(flight);
    expect(metrics.maxLookErrorDeg).toBeLessThan(30);
    // 这条路最高与最低差 17 个世界单位，视线俯仰必然跨过 0 两侧。
    expect(metrics.maxPitchDeg).toBeGreaterThan(10);
    // 全程单向俯仰：不该出现左右摆。
    expect(metrics.yawSignChanges).toBeLessThanOrEqual(1);
  });

  it('反向行程：视线跟的是新的前进方向（不能倒着看）', () => {
    const flight = fly(plan(S_CURVE), 'f', 'a');
    const metrics = measure(flight);
    // 反向上「跟着旧方向」等于背对航线；漏掉切向符号误差直接是 180° 量级
    // （旧实现在这里读 173.3°，新实现 17.7°）。
    expect(metrics.maxLookErrorDeg).toBeLessThan(25);
    expect(metrics.turnRatio).toBeGreaterThan(0.75);
    expect(metrics.turnRatio).toBeLessThan(1.6);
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
      expect(metrics.maxLookErrorDeg, geometry.name).toBeLessThan(6);
    }
  });

  it('角速度有界：任何几何都不允许甩镜头', () => {
    for (const geometry of GEOMETRIES) {
      const flight = fly(plan(geometry.anchors), geometry.from, geometry.to);
      const metrics = measure(flight);
      // 130°/s 约为「一秒转三分之一圈」，是这段运镜可接受的上限；
      // 95°/s 是控制器自己的硬上界（`orientation.maxTurnRate`）。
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

  it('末帧对齐幅度必须小到看不见（不许靠最后一帧硬转）', () => {
    for (const geometry of GEOMETRIES) {
      const flight = fly(plan(geometry.anchors), geometry.from, geometry.to);
      // 60fps 下「一帧限速步长」是 95°/60 ≈ 1.6°。末帧对齐若超过这个量级，
      // 说明抵达窗口的时长预算不够，是硬转而不是对齐。
      expect((flight.snapAngle * 180) / Math.PI, geometry.name).toBeLessThan(0.5);
    }
  });

  it('视线与「指向目标星」的夹角在抵达时为 0', () => {
    const flight = fly(plan(S_CURVE), 'a', 'f');
    const last = flight.samples[flight.samples.length - 1]!;
    const stance = flight.plan.stances.get('f')!;
    expect(angleToTarget(last.forward, last.position, stance.lookAt)).toBeLessThan(0.02);
  });
});

/**
 * 负对照：把旧算法原样搬回来，同一套判据必须红。
 *
 * 这一组测试存在的理由很具体——「新算法过了」不代表「判据有判别力」。
 * 旧实现的朝向是 `startQuaternion → endQuaternion` 的整段球面插值：
 * 位置照旧来自 `OrbitSampler`（含伴轨偏移），只有朝向是旧的。
 * 如果这四条断言里有任何一条在旧算法上也能过，说明那一条测的不是方向跟随。
 */
describe('负对照：旧的起终点四元数插值必须被同一套判据抓住', () => {
  it('S 形：旧算法整段不换向', () => {
    const flight = flyLegacy(plan(S_CURVE), 'a', 'f');
    const metrics = measure(flight);
    // 要么视线跟不住前视目标，要么整段没换向——两条至少中一条。
    expect(metrics.maxLookErrorDeg).toBeGreaterThan(15);
    expect(metrics.turnRatio).toBeLessThan(0.7);
  });

  it('连续弯道：旧算法跟不住每一次弯', () => {
    const flight = flyLegacy(plan(ZIGZAG), 'a', 'f');
    const metrics = measure(flight);
    expect(metrics.maxLookErrorDeg).toBeGreaterThan(20);
    expect(metrics.turnRatio).toBeLessThan(0.7);
  });

  it('反向行程：旧算法在倒着看', () => {
    const flight = flyLegacy(plan(S_CURVE), 'f', 'a');
    const metrics = measure(flight);
    expect(metrics.maxLookErrorDeg).toBeGreaterThan(20);
  });

  it('左右转弯：旧算法整段匀速转，跟不上弯道的时点', () => {
    const flight = flyLegacy(plan(LEFT_TURN), 'a', 'd');
    const metrics = measure(flight);
    expect(metrics.maxLookErrorDeg).toBeGreaterThan(12);
  });
});
