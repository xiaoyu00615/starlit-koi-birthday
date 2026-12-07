import { Vector3, type Quaternion } from 'three';
import { describe, expect, it } from 'vitest';

import { smoothstep } from '../math/easing';
import { lookRotation } from '../math/vector';
import {
  createOrbitLeg,
  createOrbitPlan,
  resolveArrivalFrame,
  type OrbitPlan,
} from '../orbit/OrbitPlan';
import { OrbitSampler } from '../orbit/OrbitSampler';
import { isAtArrivalFrame, resolveTravelDecision } from '../orbit/leg-resolution';
import { CAMERA_TUNING } from './CameraConfig';
import { CameraMotion, type MotionFrame } from './CameraMotion';
import { angleToTarget } from './CameraTelemetry';

/**
 * 连续性：把「每一段单独看着对」拼成「整段旅程看着顺」。
 *
 * 方向跟随（`CameraOrientation.test.ts`）量的是「视线有没有跟着路走」；
 * 这里量的是另一件事——**接缝**。用户的抱怨往往不是某一帧错了，而是
 * 某个接缝处突然动了一下：
 *
 * - 起飞第一帧从停靠姿态跳开；
 * - 抵达最后几帧为了对齐构图硬转一下（「到站甩头」）；
 * - 暂停恢复后 dt 累积成一记大步；
 * - 中途改道时朝向翻面；
 * - 反向抵达后，重复点同一颗星又被拽到星星另一侧。
 *
 * 全部判据都以「一帧的限速步长」为单位：95°/s 在 60fps 下是 1.58°/帧。
 * 一帧之内的变化无论怎么分布都看不见；超过它就是一次可察觉的跳。
 */

type Anchor = [id: string, position: [number, number, number]];

type Sample = {
  raw: number;
  railU: number | null;
  position: Vector3;
  quaternion: Quaternion;
  forward: Vector3;
};

const degrees = (radians: number): number => (radians * 180) / Math.PI;

/** 60fps 下一帧允许的最大转角（95°/s ÷ 60）。 */
const FRAME_STEP_DEG = (CAMERA_TUNING.orientation.maxTurnRate / 60) * (180 / Math.PI);

const S_CURVE: Anchor[] = [
  ['a', [0, 0, 0]],
  ['b', [0, 0, -14]],
  ['c', [-12, 0, -26]],
  ['d', [-12, 0, -38]],
  ['e', [0, 0, -50]],
  ['f', [0, 0, -64]],
];

const LEFT_TURN: Anchor[] = [
  ['a', [0, 0, 0]],
  ['b', [0, 0, -16]],
  ['c', [-14, 0, -26]],
  ['d', [-30, 0, -28]],
];

const VERTICAL: Anchor[] = [
  ['a', [0, 0, 0]],
  ['b', [0, 7, -12]],
  ['c', [0, 13, -22]],
  ['d', [0, 6, -34]],
  ['e', [0, -4, -44]],
];

const NEAR_NADIR: Anchor[] = [
  ['a', [0, 34, 0]],
  ['b', [0.6, 24, -0.4]],
  ['c', [-0.6, 14, 0.8]],
  ['d', [0.2, 3, 1.4]],
];

const GEOMETRIES: Array<{ name: string; anchors: Anchor[]; from: string; to: string }> = [
  { name: '直线', anchors: [['a', [0, 0, 0]], ['b', [0, 0, -16]], ['c', [0, 0, -32]], ['d', [0, 0, -48]]], from: 'a', to: 'd' },
  { name: '左转弯', anchors: LEFT_TURN, from: 'a', to: 'd' },
  { name: 'S 形', anchors: S_CURVE, from: 'a', to: 'f' },
  { name: '上下三维', anchors: VERTICAL, from: 'a', to: 'e' },
  { name: '近天底', anchors: NEAR_NADIR, from: 'a', to: 'd' },
  { name: 'S 形反向', anchors: S_CURVE, from: 'f', to: 'a' },
];

function plan(anchors: Anchor[]): OrbitPlan {
  return createOrbitPlan(anchors.map(([id, position]) => ({ id, position })));
}

/** 停靠姿态：与生产装配层同构（视线指向本节点在轨道上的落点）。 */
function stanceRotation(target: OrbitPlan, nodeId: string): Quaternion {
  const stance = target.stances.get(nodeId);
  if (!stance) throw new Error(`节点不在计划里：${nodeId}`);
  const direction = new Vector3().subVectors(stance.lookAt, stance.position).normalize();
  return lookRotation(stance.position, direction);
}

function read(frame: MotionFrame): Sample {
  const forward = new Vector3(0, 0, -1).applyQuaternion(frame.quaternion);
  return {
    raw: frame.progress,
    railU: frame.railU,
    position: frame.position.clone(),
    quaternion: frame.quaternion.clone(),
    forward,
  };
}

/** 按固定帧率逐帧推进，直到 `arrived`。 */
function stepUntilArrived(motion: CameraMotion, fps: number, collect: Sample[] | null = null): void {
  const dt = 1 / fps;
  for (let guard = 0; guard < 40_000; guard += 1) {
    const frame = motion.update(dt);
    collect?.push(read(frame));
    if (frame.arrived) return;
  }
  throw new Error('航段没有在合理帧数内结束');
}

function fly(
  target: OrbitPlan,
  fromId: string,
  toId: string,
  fps = 60,
): { motion: CameraMotion; samples: Sample[]; duration: number } {
  const sampler = new OrbitSampler(target);
  const motion = new CameraMotion({ sampler });
  const stance = target.stances.get(fromId);
  if (!stance) throw new Error(`起点不在计划里：${fromId}`);
  motion.setPose(stance.position.clone(), stanceRotation(target, fromId), stance.u);

  const leg = createOrbitLeg(target, fromId, toId);
  if (!leg) throw new Error(`无法构造航段：${fromId} → ${toId}`);
  const duration = motion.travelOrbit(leg, target.stances.get(toId)!.lookAt.clone());

  const samples: Sample[] = [];
  stepUntilArrived(motion, fps, samples);
  return { motion, samples, duration };
}

describe('出发融合：第一帧从停靠姿态平滑接上', () => {
  it('第一帧不跳：朝向变化 < 1°，全程每帧位移都在运动学上界内', () => {
    const target = plan(S_CURVE);
    const { samples } = fly(target, 'a', 'f');
    const start = stanceRotation(target, 'a');
    const first = samples[0]!;

    // 出发窗口刚打开，融合权重还不到 0.1%：不允许在这一帧看见「镜头一顿」。
    expect(degrees(start.angleTo(first.quaternion))).toBeLessThan(1);

    // 位移上界：巡航 11.5 × easeInOutCubic 导数峰值 3 = 34.5 单位/秒 → 每帧 0.58。
    // 留 25% 给伴轨偏移的形变。
    const bound = ((CAMERA_TUNING.cruiseSpeed * 3) / 60) * 1.25;
    let maxStep = 0;
    for (let index = 1; index < samples.length; index += 1) {
      maxStep = Math.max(maxStep, samples[index]!.position.distanceTo(samples[index - 1]!.position));
    }
    expect(maxStep).toBeLessThan(bound);

    // 段首的「端点锚定」窗口里镜头确实几乎不动（偏移量从停靠位形变到巡航位），
    // 这是既有行为，不是本次引入的；但到 30% 进度时必须已经离开停靠位。
    const moved = samples[Math.floor(samples.length * 0.3)]!.position.distanceTo(
      target.stances.get('a')!.position,
    );
    expect(moved).toBeGreaterThan(1);
  });
});

describe('抵达融合：最后一段是「构图收拢」，不是「到站甩头」', () => {
  it('最后十帧每帧转角都在限速内，末帧正对星星', () => {
    const target = plan(S_CURVE);
    const { samples } = fly(target, 'a', 'f');
    const tail = samples.slice(-10);
    const star = target.stances.get('f')!.lookAt;

    for (let index = 1; index < tail.length; index += 1) {
      const step = degrees(tail[index - 1]!.quaternion.angleTo(tail[index]!.quaternion));
      expect(step).toBeLessThan(FRAME_STEP_DEG * 1.05);
    }

    const last = tail[tail.length - 1]!;
    expect(degrees(angleToTarget(last.forward, last.position, star))).toBeLessThan(1);
  });

  it('抵达前不出现「先转过去再转回来」：末 10 帧的朝向变化单调收窄', () => {
    const target = plan(LEFT_TURN);
    const { samples } = fly(target, 'a', 'd');
    const tail = samples.slice(-10);
    const star = target.stances.get('d')!.lookAt;

    const errors = tail.map((sample) => degrees(angleToTarget(sample.forward, sample.position, star)));
    for (let index = 1; index < errors.length; index += 1) {
      // 允许 0.5° 的抖动（阻尼与限速的离散），但不允许回头。
      expect(errors[index]!).toBeLessThanOrEqual(errors[index - 1]! + 0.5);
    }
  });

  it('末帧对齐幅度在一帧的十分之一以内（30 / 60 / 120fps 都要满足）', () => {
    for (const geometry of GEOMETRIES) {
      for (const fps of [30, 60, 120]) {
        const { motion } = fly(plan(geometry.anchors), geometry.from, geometry.to, fps);
        const snapDeg = degrees(motion.arrivalSnapAngle);
        // 60fps 的一帧是 1.58°；对齐只允许「限速步长的一小部分」。
        // 30fps 的一帧是 3.17°，同一份角度预算下能容忍的绝对量更大，故分开断言。
        const limit = fps === 30 ? 1.5 : 0.5;
        expect(snapDeg, `${geometry.name} @ ${fps}fps`).toBeLessThan(limit);
      }
    }
  });
});

describe('动态前视不是「起止姿态插值」', () => {
  it('航段中段的视线与旧算法相差 10° 以上（旧算法根本不知道路怎么拐）', () => {
    const target = plan(S_CURVE);
    const { samples } = fly(target, 'a', 'f');

    const start = stanceRotation(target, 'a');
    const end = stanceRotation(target, 'f');
    const mid = samples[Math.floor(samples.length * 0.55)]!;

    // 旧实现：`start → end` 的整段球面插值，权重只看进度。
    const legacy = start.clone().slerp(end, smoothstep(0.05, 0.95, mid.raw));
    const legacyForward = new Vector3(0, 0, -1).applyQuaternion(legacy);

    expect(degrees(mid.quaternion.angleTo(legacy))).toBeGreaterThan(10);
    expect(degrees(mid.forward.angleTo(legacyForward))).toBeGreaterThan(10);
  });
});

describe('暂停与恢复：位姿冻结、恢复不跳', () => {
  it('暂停 60 帧位姿逐位冻结，恢复第一帧不超过一帧限速', () => {
    const target = plan(S_CURVE);
    const sampler = new OrbitSampler(target);
    const motion = new CameraMotion({ sampler });
    const stance = target.stances.get('a')!;
    motion.setPose(stance.position.clone(), stanceRotation(target, 'a'), stance.u);
    motion.travelOrbit(createOrbitLeg(target, 'a', 'f')!, target.stances.get('f')!.lookAt.clone());

    const dt = 1 / 60;
    for (let index = 0; index < 40; index += 1) motion.update(dt);

    motion.pause();
    const frozen = motion.getQuaternion().clone();
    const frozenPosition = motion.getPosition().clone();

    for (let index = 0; index < 60; index += 1) motion.update(dt);

    const stillFrozen = motion.getQuaternion();
    expect(stillFrozen.x).toBe(frozen.x);
    expect(stillFrozen.y).toBe(frozen.y);
    expect(stillFrozen.z).toBe(frozen.z);
    expect(stillFrozen.w).toBe(frozen.w);
    expect(motion.getPosition().distanceTo(frozenPosition)).toBe(0);

    motion.resume();
    const resumed = motion.update(dt);
    // 恢复的第一帧不许把「暂停期间攒下的时间」一次性补上。
    expect(degrees(frozen.angleTo(resumed.quaternion))).toBeLessThan(FRAME_STEP_DEG * 1.05);
  });
});

describe('中途改道：从当前位姿接上新航段', () => {
  it('飞行中改向身后的星：第一帧不翻面，最终停在反向抵达位', () => {
    const target = plan(S_CURVE);
    const sampler = new OrbitSampler(target);
    const motion = new CameraMotion({ sampler });
    const start = target.stances.get('a')!;
    motion.setPose(start.position.clone(), stanceRotation(target, 'a'), start.u);
    motion.travelOrbit(createOrbitLeg(target, 'a', 'f')!, target.stances.get('f')!.lookAt.clone());

    const dt = 1 / 60;
    for (let index = 0; index < 60; index += 1) motion.update(dt);

    const before = motion.getQuaternion().clone();
    const pose = { position: motion.getPosition(), quaternion: motion.getQuaternion() };
    const decision = resolveTravelDecision(target, motion.currentRailU, 'a', pose, target.stances.get('a')!.lookAt);

    expect(decision?.kind).toBe('travel');
    if (decision?.kind !== 'travel') return;

    motion.travelOrbit(decision.leg, target.stances.get('a')!.lookAt.clone());
    const next = motion.update(dt);

    // 改道是「另起一条从当前位姿出发的航段」，不是瞬移。
    expect(degrees(before.angleTo(next.quaternion))).toBeLessThan(FRAME_STEP_DEG * 1.05);

    stepUntilArrived(motion, 60);
    const arrival = resolveArrivalFrame(target, 'a', true)!;
    expect(motion.getPosition().distanceTo(arrival.position)).toBeLessThan(2e-3);

    const forward = new Vector3(0, 0, -1).applyQuaternion(motion.getQuaternion());
    expect(degrees(angleToTarget(forward, motion.getPosition(), target.stances.get('a')!.lookAt))).toBeLessThan(1);
  });

  it('暂停中改道：恢复后第一帧同样连续', () => {
    const target = plan(S_CURVE);
    const sampler = new OrbitSampler(target);
    const motion = new CameraMotion({ sampler });
    const start = target.stances.get('a')!;
    motion.setPose(start.position.clone(), stanceRotation(target, 'a'), start.u);
    motion.travelOrbit(createOrbitLeg(target, 'a', 'f')!, target.stances.get('f')!.lookAt.clone());

    const dt = 1 / 60;
    for (let index = 0; index < 30; index += 1) motion.update(dt);
    motion.pause();

    const frozen = motion.getQuaternion().clone();
    const decision = resolveTravelDecision(
      target,
      motion.currentRailU,
      'a',
      { position: motion.getPosition(), quaternion: motion.getQuaternion() },
      target.stances.get('a')!.lookAt,
    );
    expect(decision?.kind).toBe('travel');
    if (decision?.kind !== 'travel') return;

    motion.travelOrbit(decision.leg, target.stances.get('a')!.lookAt.clone());
    const next = motion.update(dt);
    expect(degrees(frozen.angleTo(next.quaternion))).toBeLessThan(FRAME_STEP_DEG * 1.05);
  });
});

describe('反向停靠位：与刷新恢复、星体构图、重复选择的一致性', () => {
  it('反向抵达停在星星的前进方向一侧，视线仍指向这颗星', () => {
    const target = plan(S_CURVE);
    const { samples } = fly(target, 'f', 'a');
    const last = samples[samples.length - 1]!;
    const star = target.stances.get('a')!.lookAt;

    const forwardFrame = resolveArrivalFrame(target, 'a', false)!;
    const backwardFrame = resolveArrivalFrame(target, 'a', true)!;

    expect(last.position.distanceTo(backwardFrame.position)).toBeLessThan(2e-3);
    // 两侧对称：相距两倍的停靠距离，不是「同一个点换了个朝向」。
    expect(last.position.distanceTo(forwardFrame.position)).toBeCloseTo(
      CAMERA_TUNING.arrivalDistance * 2,
      1,
    );
    // 构图一致：不管从哪边来，停下来都看着星星。
    expect(degrees(angleToTarget(last.forward, last.position, star))).toBeLessThan(1);
  });

  it('反向抵达位只在反向 frame 上成立，不能拿正向 frame 去判（否则会误判「没到」）', () => {
    const target = plan(S_CURVE);
    const star = target.stances.get('a')!.lookAt;
    const forwardFrame = resolveArrivalFrame(target, 'a', false)!;
    const backwardFrame = resolveArrivalFrame(target, 'a', true)!;

    const backwardPose = {
      position: backwardFrame.position.clone(),
      quaternion: lookRotation(
        backwardFrame.position,
        star.clone().sub(backwardFrame.position).normalize(),
      ),
    };
    const forwardPose = {
      position: forwardFrame.position.clone(),
      quaternion: lookRotation(forwardFrame.position, star.clone().sub(forwardFrame.position).normalize()),
    };

    expect(isAtArrivalFrame(backwardFrame, star, backwardPose)).toBe(true);
    expect(isAtArrivalFrame(forwardFrame, star, backwardPose)).toBe(false);

    expect(isAtArrivalFrame(forwardFrame, star, forwardPose)).toBe(true);
    expect(isAtArrivalFrame(backwardFrame, star, forwardPose)).toBe(false);

    // 两个机位对着同一颗星，机位方向几乎相反：这就是「刷新后画面会换一侧」
    // 的原因，因此朝向必须由 frame 重新推，不能沿用旧四元数。
    expect(degrees(backwardPose.quaternion.angleTo(forwardPose.quaternion))).toBeGreaterThan(120);
    expect(degrees(angleToTarget(new Vector3(0, 0, -1).applyQuaternion(forwardPose.quaternion), forwardPose.position, star))).toBeLessThan(0.5);
  });

  it('重复选择同一颗星：a→f→a→f 之后仍停在标准的正向抵达位，不漂移', () => {
    const target = plan(S_CURVE);
    const sampler = new OrbitSampler(target);
    const motion = new CameraMotion({ sampler });
    const first = target.stances.get('a')!;
    motion.setPose(first.position.clone(), stanceRotation(target, 'a'), first.u);

    for (const [from, to] of [
      ['a', 'f'],
      ['f', 'a'],
      ['a', 'f'],
    ] as const) {
      motion.travelOrbit(createOrbitLeg(target, from, to)!, target.stances.get(to)!.lookAt.clone());
      stepUntilArrived(motion, 60);
    }

    const canonical = resolveArrivalFrame(target, 'f', false)!;
    const canonicalPose = lookRotation(
      canonical.position,
      target.stances.get('f')!.lookAt.clone().sub(canonical.position).normalize(),
    );

    expect(motion.getPosition().distanceTo(canonical.position)).toBeLessThan(2e-3);
    expect(degrees(motion.getQuaternion().angleTo(canonicalPose))).toBeLessThan(1);
  });
});

describe('帧率一致性：同一段运镜在 30 / 60 / 120fps 下终态相同', () => {
  it('三种帧率的末帧位姿一致，且航段时长不受帧率影响', () => {
    const target = plan(S_CURVE);
    const runs = [30, 60, 120].map((fps) => fly(target, 'a', 'f', fps));

    const reference = runs[1]!;
    for (const run of runs) {
      expect(run.duration).toBeCloseTo(reference.duration, 6);
      const last = run.samples[run.samples.length - 1]!;
      const referenceLast = reference.samples[reference.samples.length - 1]!;
      expect(last.position.distanceTo(referenceLast.position)).toBeLessThan(2e-3);
      expect(degrees(last.quaternion.angleTo(referenceLast.quaternion))).toBeLessThan(0.5);
    }
  });
});
