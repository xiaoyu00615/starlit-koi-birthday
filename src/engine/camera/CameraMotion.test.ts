import { Vector3, type Quaternion } from 'three';
import { describe, expect, it } from 'vitest';

import { lookRotation } from '../math/vector';

import { CAMERA_TUNING } from './CameraConfig';
import { computeArrivalPoses, type ArrivalPose, type NodeAnchor } from './CameraPath';
import { CameraMotion, type MotionFrame } from './CameraMotion';

/**
 * 这些测试是「镜头真的在连续移动」的唯一证据。
 *
 * 截图只能证明「某一帧看起来对」，不能证明中途没有瞬移；
 * 下面用逐帧数值断言把连续性钉死：位移上界、曲率上界、朝向角速度上界、
 * progress 单调、不同帧率终态一致。
 */

/** 三段测试航线：刻意让间距不均匀，验证 centripetal 参数化不打圈。 */
const ANCHORS: readonly NodeAnchor[] = [
  { id: 'alpha', position: [0, 0, 0] },
  { id: 'beta', position: [6.2, 2.1, -10.4] },
  { id: 'gamma', position: [-5.1, 3.3, -22.8] },
];

const FRAME = 1 / 60;

function poses(): ArrivalPose[] {
  return computeArrivalPoses(ANCHORS, CAMERA_TUNING);
}

function poseAt(pose: ArrivalPose): { position: Vector3; quaternion: Quaternion } {
  const position = pose.position.clone();
  const quaternion = lookRotation(
    position,
    new Vector3().subVectors(pose.lookAt, position).normalize(),
  );
  return { position, quaternion };
}

function motionAt(index: number): CameraMotion {
  const motion = new CameraMotion();
  const pose = poses()[index];

  if (!pose) {
    throw new Error(`第 ${index} 段机位不存在。`);
  }

  const { position, quaternion } = poseAt(pose);
  motion.setPose(position, quaternion);
  return motion;
}

type Sample = { position: Vector3; quaternion: Quaternion; progress: number };

/** 按固定步长把一段行程走完，返回逐帧采样。 */
function runTravel(
  motion: CameraMotion,
  target: ArrivalPose,
  delta: number,
  maxFrames = 4000,
): { samples: Sample[]; arrivedFrame: number; duration: number } {
  const duration = motion.travelTo({
    position: target.position.clone(),
    lookAt: target.lookAt.clone(),
  });

  const samples: Sample[] = [];
  let arrivedFrame = -1;

  for (let frame = 0; frame < maxFrames; frame += 1) {
    const state: MotionFrame = motion.update(delta);
    samples.push({
      position: state.position.clone(),
      quaternion: state.quaternion.clone(),
      progress: state.progress,
    });

    if (state.arrived) {
      arrivedFrame = frame;
      break;
    }
  }

  return { samples, arrivedFrame, duration };
}

function consecutiveSteps(samples: readonly Sample[]): number[] {
  const steps: number[] = [];
  for (let index = 1; index < samples.length; index += 1) {
    const current = samples[index];
    const previous = samples[index - 1];
    if (!current || !previous) {
      continue;
    }
    steps.push(current.position.distanceTo(previous.position));
  }
  return steps;
}

function consecutiveAngles(samples: readonly Sample[]): number[] {
  const angles: number[] = [];
  for (let index = 1; index < samples.length; index += 1) {
    const current = samples[index];
    const previous = samples[index - 1];
    if (!current || !previous) {
      continue;
    }
    angles.push(previous.quaternion.angleTo(current.quaternion));
  }
  return angles;
}

describe('CameraMotion：位移连续性', () => {
  it('逐帧位移没有跳变：最大单帧步长只占全程很小比例', () => {
    const target = poses()[1];
    expect(target).toBeDefined();
    if (!target) return;

    const motion = motionAt(0);
    const { samples, arrivedFrame } = runTravel(motion, target, FRAME);
    const steps = consecutiveSteps(samples);
    const total = steps.reduce((sum, step) => sum + step, 0);
    const maxStep = Math.max(...steps);

    // 走完全程：不能中途卡住（arrivedFrame 必须是真实帧号）。
    expect(arrivedFrame).toBeGreaterThan(0);
    expect(total).toBeGreaterThan(1);

    // 单帧最大位移 ≤ 全程 6%：瞬移会直接是 100%，这里能咬住。
    expect(maxStep).toBeLessThan(total * 0.06);

    // 最大步长 / 平均步长有界：说明是加减速，而不是突然甩出去。
    const average = total / steps.length;
    expect(maxStep / average).toBeLessThan(3.2);
  });

  it('加速度连续：相邻两帧的步长变化率不出现尖峰', () => {
    const target = poses()[1];
    if (!target) throw new Error('缺机位');

    const motion = motionAt(0);
    const { samples } = runTravel(motion, target, FRAME);
    const steps = consecutiveSteps(samples);

    // 用二阶差分刻画「加速度」。允许结尾因精确落位有一次性修正。
    const deltas: number[] = [];
    for (let index = 1; index < steps.length; index += 1) {
      const current = steps[index];
      const previous = steps[index - 1];
      if (current === undefined || previous === undefined) continue;
      deltas.push(Math.abs(current - previous));
    }

    const peak = Math.max(...deltas.slice(0, -2));
    const mean = deltas.slice(0, -2).reduce((sum, value) => sum + value, 0) / deltas.slice(0, -2).length;

    // 起步/收尾的加减速是单调的，所以二阶差分的峰值不会远高于均值。
    expect(peak).toBeLessThan(mean * 8 + 0.02);
  });

  it('progress 单调不减，且落在 [0, 1]', () => {
    const target = poses()[2];
    if (!target) throw new Error('缺机位');

    const motion = motionAt(0);
    const { samples } = runTravel(motion, target, FRAME);

    let previous = -1;
    for (const sample of samples) {
      expect(sample.progress).toBeGreaterThanOrEqual(previous);
      expect(sample.progress).toBeGreaterThanOrEqual(0);
      expect(sample.progress).toBeLessThanOrEqual(1);
      previous = sample.progress;
    }

    expect(samples.at(-1)?.progress).toBe(1);
  });

  it('不同帧率得到同一终态（时间驱动，不是帧驱动）', () => {
    const target = poses()[1];
    if (!target) throw new Error('缺机位');

    const at60 = runTravel(motionAt(0), target, 1 / 60);
    const at30 = runTravel(motionAt(0), target, 1 / 30);
    const at144 = runTravel(motionAt(0), target, 1 / 144);

    const end60 = at60.samples.at(-1)?.position;
    const end30 = at30.samples.at(-1)?.position;
    const end144 = at144.samples.at(-1)?.position;

    expect(end60 && end30 && end144).toBeTruthy();
    if (!end60 || !end30 || !end144) return;

    expect(end30.distanceTo(end60)).toBeLessThan(1e-6);
    expect(end144.distanceTo(end60)).toBeLessThan(1e-6);
    expect(end60.distanceTo(target.position)).toBeLessThan(1e-6);
  });

  it('不规则 delta 序列（模拟卡顿）仍平滑推进，不出现瞬移', () => {
    const target = poses()[1];
    if (!target) throw new Error('缺机位');

    const motion = motionAt(0);
    motion.travelTo({ position: target.position.clone(), lookAt: target.lookAt.clone() });

    const deltas = [0.016, 0.031, 0.008, 0.024, 0.005, 0.041, 0.017, 0.012];
    const samples: Sample[] = [];
    let arrived = false;

    for (let index = 0; index < 4000 && !arrived; index += 1) {
      const delta = deltas[index % deltas.length] ?? FRAME;
      const state = motion.update(delta);
      samples.push({
        position: state.position.clone(),
        quaternion: state.quaternion.clone(),
        progress: state.progress,
      });
      arrived = state.arrived;
    }

    expect(arrived).toBe(true);

    const steps = consecutiveSteps(samples);
    const total = steps.reduce((sum, step) => sum + step, 0);
    const maxStep = Math.max(...steps);

    // delta 最大 0.041s，是 60fps 的 2.5 倍，所以步长上界相应放宽。
    expect(maxStep).toBeLessThan(total * 0.12);
    expect(samples.at(-1)?.position.distanceTo(target.position)).toBeLessThan(1e-6);
  });

  it('超大 delta 被夹紧，不会一帧飞完全程', () => {
    const target = poses()[1];
    if (!target) throw new Error('缺机位');

    const motion = motionAt(0);
    const start = motion.getPosition();
    const duration = motion.travelTo({
      position: target.position.clone(),
      lookAt: target.lookAt.clone(),
    });

    const state = motion.update(5);

    // 单帧最多推进 0.1s，因此进度上界是 0.1 / duration。
    expect(state.progress).toBeLessThanOrEqual(0.1 / duration + 1e-6);
    expect(state.arrived).toBe(false);
    expect(state.position.distanceTo(start)).toBeLessThan(target.position.distanceTo(start));
  });

  it('非法 delta（NaN / 负数）不破坏状态', () => {
    const target = poses()[1];
    if (!target) throw new Error('缺机位');

    const motion = motionAt(0);
    motion.travelTo({ position: target.position.clone(), lookAt: target.lookAt.clone() });

    motion.update(FRAME);
    const before = motion.getPosition();
    const progressBefore = motion.getProgress();

    motion.update(Number.NaN);
    motion.update(-1);

    expect(motion.getPosition().distanceTo(before)).toBeLessThan(1e-9);
    expect(motion.getProgress()).toBeCloseTo(progressBefore, 10);
  });
});

describe('CameraMotion：从当前位置出发，不回起点', () => {
  it('中途改目标时起点是当前位姿，位置不重置', () => {
    const [, second, third] = poses();
    if (!second || !third) throw new Error('缺机位');

    const motion = motionAt(0);
    const origin = motion.getPosition();
    motion.travelTo({ position: second.position.clone(), lookAt: second.lookAt.clone() });

    for (let frame = 0; frame < 25; frame += 1) {
      motion.update(FRAME);
    }

    const midway = motion.getPosition();

    // 前提：此刻确实飞到了一段距离之外，否则「不回起点」毫无意义。
    expect(midway.distanceTo(origin)).toBeGreaterThan(0.5);
    expect(midway.distanceTo(second.position)).toBeGreaterThan(0.5);

    // 改道瞬间：位置留在原地，既不能回起点，也不能跳到新目标。
    motion.travelTo({ position: third.position.clone(), lookAt: third.lookAt.clone() });
    expect(motion.getPosition().distanceTo(midway)).toBeLessThan(1e-9);

    const firstFrame = motion.update(FRAME);
    expect(firstFrame.position.distanceTo(midway)).toBeLessThan(1);
    expect(firstFrame.position.distanceTo(origin)).toBeGreaterThan(0.5);
  });

  it('连续多段行程首尾相接，节点之间不出现断裂', () => {
    const all = poses();
    const motion = new CameraMotion();
    const startPose = poseAt(all[0] as ArrivalPose);

    // 从一个刻意的「外部起点」出发，避免第一段是零距离。
    motion.setPose(new Vector3(0, 2.4, 9.5), startPose.quaternion);

    const gaps: number[] = [];
    const firstFrames: number[] = [];
    let previousEnd = motion.getPosition();

    for (const target of all) {
      motion.travelTo({ position: target.position.clone(), lookAt: target.lookAt.clone() });

      // travelTo 本身不得改变位置：新一段必须从上一段的落点开始。
      gaps.push(motion.getPosition().distanceTo(previousEnd));

      let arrived = false;
      for (let frame = 0; frame < 4000 && !arrived; frame += 1) {
        const state = motion.update(FRAME);
        if (frame === 0) {
          firstFrames.push(state.position.distanceTo(previousEnd));
        }
        arrived = state.arrived;
      }

      expect(arrived).toBe(true);
      previousEnd = motion.getPosition();
      expect(previousEnd.distanceTo(target.position)).toBeLessThan(1e-6);
    }

    expect(gaps).toHaveLength(all.length);
    for (const gap of gaps) {
      expect(gap).toBeLessThan(1e-9);
    }

    // 每段第一帧只是「起步」，位移必须很小——不是直接落到段落中段。
    for (const step of firstFrames) {
      expect(step).toBeLessThan(0.05);
    }
  });

  it('stop() 之后不再移动', () => {
    const target = poses()[1];
    if (!target) throw new Error('缺机位');

    const motion = motionAt(0);
    motion.travelTo({ position: target.position.clone(), lookAt: target.lookAt.clone() });
    motion.update(FRAME);
    motion.update(FRAME);

    const stopped = motion.getPosition();
    motion.stop();

    for (let frame = 0; frame < 10; frame += 1) {
      motion.update(FRAME);
    }

    expect(motion.getPosition().distanceTo(stopped)).toBeLessThan(1e-9);
    expect(motion.isTraveling).toBe(false);
  });
});

describe('CameraMotion：朝向连续性', () => {
  it('相邻帧转角有界，镜头不会突然转头', () => {
    const target = poses()[1];
    if (!target) throw new Error('缺机位');

    const motion = motionAt(0);
    const { samples } = runTravel(motion, target, FRAME);
    const angles = consecutiveAngles(samples);
    const maxAngle = Math.max(...angles);

    // 60fps 下单帧转角不超过 4.5°。
    // 回归护栏：朝向里若重新引入「切线航点」，反向行程会冲到 96°/帧。
    expect(maxAngle).toBeLessThan((4.5 * Math.PI) / 180);
  });

  it('单段行程的总转角不超过 180°，且单调推进（无来回甩）', () => {
    const target = poses()[2];
    if (!target) throw new Error('缺机位');

    const motion = motionAt(0);
    const startView = new Vector3()
      .subVectors(poses()[0]!.lookAt, poses()[0]!.position)
      .normalize();
    const endView = new Vector3().subVectors(target.lookAt, target.position).normalize();

    const { samples } = runTravel(motion, target, FRAME);
    const angles = consecutiveAngles(samples);
    const total = angles.reduce((sum, angle) => sum + angle, 0);

    // 总转角不可能超过两条视线之间的夹角（转角只会走短弧）。
    expect(total).toBeLessThanOrEqual(startView.angleTo(endView) + 1e-3);
  });

  it('反向行程（点回身后的一颗星）同样平滑，不出现 180° 猛甩', () => {
    const forward = poses()[1];
    const backward = poses()[0];
    if (!forward || !backward) throw new Error('缺机位');

    const motion = motionAt(0);
    const outbound = runTravel(motion, forward, FRAME);
    const outboundPeak = Math.max(...consecutiveAngles(outbound.samples));

    // 此刻镜头在 forward 机位、看着 forward；下一段要退回去。
    const returnLeg = runTravel(motion, backward, FRAME);
    const returnPeak = Math.max(...consecutiveAngles(returnLeg.samples));
    const returnTotal = consecutiveAngles(returnLeg.samples).reduce((sum, a) => sum + a, 0);

    expect(returnPeak).toBeLessThan((4.5 * Math.PI) / 180);
    expect(returnTotal).toBeLessThanOrEqual(Math.PI + 1e-3);
    expect(outboundPeak).toBeLessThan((4.5 * Math.PI) / 180);
  });

  it('整段旋转不出现反向翻转（四元数始终同半球）', () => {
    const target = poses()[2];
    if (!target) throw new Error('缺机位');

    const motion = motionAt(0);
    const { samples } = runTravel(motion, target, FRAME);

    for (let index = 1; index < samples.length; index += 1) {
      const current = samples[index];
      const previous = samples[index - 1];
      if (!current || !previous) continue;
      // 同半球意味着点积为正；跨半球会让 angleTo 走「远路」，即翻转。
      expect(previous.quaternion.dot(current.quaternion)).toBeGreaterThan(0);
    }
  });

  it('到达后朝向精确对齐目标视线', () => {
    const target = poses()[1];
    if (!target) throw new Error('缺机位');

    const motion = motionAt(0);
    runTravel(motion, target, FRAME);

    const finalQuaternion = motion.getQuaternion();
    const expected = lookRotation(
      target.position,
      new Vector3().subVectors(target.lookAt, target.position).normalize(),
    );

    expect(finalQuaternion.angleTo(expected)).toBeLessThan(1e-6);
  });
});

describe('CameraMotion：瞬时模式（reduced motion）', () => {
  it('instant 模式一次落位，不进入 traveling', () => {
    const target = poses()[2];
    if (!target) throw new Error('缺机位');

    const motion = new CameraMotion({ instant: true });
    const start = poses()[0];
    if (!start) throw new Error('缺机位');

    const startPose = poseAt(start);
    motion.setPose(startPose.position, startPose.quaternion);

    const duration = motion.travelTo({
      position: target.position.clone(),
      lookAt: target.lookAt.clone(),
    });

    expect(duration).toBe(0);
    expect(motion.isTraveling).toBe(false);
    expect(motion.getPosition().distanceTo(target.position)).toBeLessThan(1e-9);

    const frame = motion.update(FRAME);
    expect(frame.arrived).toBe(false);
    expect(frame.traveling).toBe(false);
  });

  it('可以在运行中切换 instant，切换后下一段立即落位', () => {
    const [first, second] = poses();
    if (!first || !second) throw new Error('缺机位');

    const motion = motionAt(0);
    motion.travelTo({ position: first.position.clone(), lookAt: first.lookAt.clone() });
    motion.update(FRAME);

    motion.setInstant(true);
    motion.travelTo({ position: second.position.clone(), lookAt: second.lookAt.clone() });

    expect(motion.getPosition().distanceTo(second.position)).toBeLessThan(1e-9);
  });
});

describe('CameraMotion：速度曲线', () => {
  it('起步与收尾速度趋近于 0，中段速度明显更高', () => {
    const target = poses()[1];
    if (!target) throw new Error('缺机位');

    const motion = motionAt(0);
    motion.travelTo({ position: target.position.clone(), lookAt: target.lookAt.clone() });

    const speeds: number[] = [];
    let arrived = false;

    for (let frame = 0; frame < 4000 && !arrived; frame += 1) {
      const state = motion.update(FRAME);
      speeds.push(state.speed);
      arrived = state.arrived;
    }

    expect(speeds.length).toBeGreaterThan(10);

    const head = speeds[0] ?? 0;
    const tail = speeds.at(-2) ?? 0;
    const middle = Math.max(...speeds);

    expect(head).toBeLessThan(middle * 0.25);
    expect(tail).toBeLessThan(middle * 0.25);
  });

  it('时长由距离推算并被夹在配置范围内', () => {
    const all = poses();
    const motion = motionAt(0);

    for (const target of all) {
      const duration = motion.travelTo({
        position: target.position.clone(),
        lookAt: target.lookAt.clone(),
      });

      expect(duration).toBeGreaterThanOrEqual(CAMERA_TUNING.minDuration);
      expect(duration).toBeLessThanOrEqual(CAMERA_TUNING.maxDuration);

      motion.stop();
    }
  });

  it('显式 duration 覆盖距离推算', () => {
    const target = poses()[1];
    if (!target) throw new Error('缺机位');

    const motion = motionAt(0);
    const duration = motion.travelTo({
      position: target.position.clone(),
      lookAt: target.lookAt.clone(),
      duration: 0.9,
    });

    expect(duration).toBe(0.9);
    expect(motion.durationSeconds).toBe(0.9);
  });
});
