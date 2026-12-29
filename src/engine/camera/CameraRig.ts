import { Euler, Quaternion, type PerspectiveCamera } from 'three';

import { damp } from '../math/easing';
import type { MotionFrame } from './CameraMotion';

export type RigContext = {
  /** 本帧时间步（秒）。 */
  delta: number;
  /** 累计运行时间（秒），用于呼吸节奏。 */
  elapsed: number;
  /** 归一化指针位置，范围 [-1, 1]。 */
  pointerX: number;
  pointerY: number;
  reducedMotion: boolean;
};

/**
 * 把运动控制器算出的位姿写进真正的 PerspectiveCamera，
 * 并叠加「静止时的呼吸」与「指针视差」。
 *
 * 关键约束：Rig 只读 MotionFrame，绝不回写。
 * 否则呼吸 / 视差的偏移会被下一段位移当成起点，镜头就会一点点漂走。
 */
export class CameraRig {
  private readonly camera: PerspectiveCamera;

  private readonly swayEuler = new Euler(0, 0, 0, 'YXZ');
  private readonly swayQuaternion = new Quaternion();

  private pointerX = 0;
  private pointerY = 0;
  /**
   * 静止呼吸/视差权重（0→1 渐变）。
   *
   * 旧实现按 `idle` 布尔量整段开关：点击出发的第一帧，呼吸位移与
   * 指针摆动（可达 ~1.7°）在一帧内消失，抵达时又一帧内回来——
   * 这正是「开始的时候突然调动视角」的一个来源。改为权重阻尼渐变：
   * 出发时约 0.5 秒淡出、抵达后淡入，位姿全程连续。
   */
  private idleWeight = 1;
  /**
   * G13 温和视差（用户反馈：鼠标在不同区域视角不同、点击时突然
   * 瞄向）：视差幅度约减半、出发淡出 λ 由 4.5 降到 1.7
   * （淡出初速由约 7.7°/s 降到约 1.5°/s），飞行中鼠标影响
   * 平滑淡出不与转头叠加突变；停靠静止保留但更克制。
   * 缺省模式行为不变（正式默认 G7 不受影响）。
   */
  private gentleSway = false;

  setGentleSway(gentle: boolean): void {
    this.gentleSway = gentle;
  }

  constructor(camera: PerspectiveCamera) {
    this.camera = camera;
  }

  apply(frame: MotionFrame, context: RigContext): void {
    const idle = !frame.traveling && !context.reducedMotion;

    // 指针状态持续跟踪，淡出只靠 idleWeight——两者同时衰减会叠加成跳变。
    this.pointerX = damp(this.pointerX, context.pointerX, 3.2, context.delta);
    this.pointerY = damp(this.pointerY, context.pointerY, 3.2, context.delta);
    // reduced motion 是用户偏好，立即归零；普通出发/抵达才渐变。
    this.idleWeight = context.reducedMotion
      ? 0
      : damp(this.idleWeight, idle ? 1 : 0, this.gentleSway ? 1.7 : 4.5, context.delta);
    const weight = this.idleWeight * (this.gentleSway ? 0.45 : 1);

    this.camera.position.copy(frame.position);

    if (weight > 0.001) {
      // 极小的呼吸位移：让静止画面仍有「活着」的感觉，但不构成可见抖动。
      const breath = context.elapsed;
      this.camera.position.x += (Math.sin(breath * 0.31) * 0.055 + this.pointerX * 0.16) * weight;
      this.camera.position.y += (Math.sin(breath * 0.24 + 1.7) * 0.04 - this.pointerY * 0.11) * weight;
    }

    this.camera.quaternion.copy(frame.quaternion);

    if (weight > 0.001) {
      this.swayEuler.set(
        (-this.pointerY * 0.026 + Math.sin(context.elapsed * 0.21 + 0.6) * 0.0035) * weight,
        (-this.pointerX * 0.03 + Math.sin(context.elapsed * 0.17) * 0.003) * weight,
        0,
      );
      this.swayQuaternion.setFromEuler(this.swayEuler);
      this.camera.quaternion.multiply(this.swayQuaternion);
    }
  }

  /** 变更视口时同步投影参数。 */
  resize(width: number, height: number): void {
    this.camera.aspect = width / Math.max(height, 1);
    this.camera.updateProjectionMatrix();
  }
}
