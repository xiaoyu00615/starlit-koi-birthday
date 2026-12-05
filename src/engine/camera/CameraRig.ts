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

  constructor(camera: PerspectiveCamera) {
    this.camera = camera;
  }

  apply(frame: MotionFrame, context: RigContext): void {
    const idle = !frame.traveling && !context.reducedMotion;

    this.pointerX = damp(this.pointerX, idle ? context.pointerX : 0, 3.2, context.delta);
    this.pointerY = damp(this.pointerY, idle ? context.pointerY : 0, 3.2, context.delta);

    this.camera.position.copy(frame.position);

    if (idle) {
      // 极小的呼吸位移：让静止画面仍有「活着」的感觉，但不构成可见抖动。
      const breath = context.elapsed;
      this.camera.position.x += Math.sin(breath * 0.31) * 0.055 + this.pointerX * 0.16;
      this.camera.position.y += Math.sin(breath * 0.24 + 1.7) * 0.04 - this.pointerY * 0.11;
    }

    this.camera.quaternion.copy(frame.quaternion);

    if (idle) {
      this.swayEuler.set(
        -this.pointerY * 0.026 + Math.sin(context.elapsed * 0.21 + 0.6) * 0.0035,
        -this.pointerX * 0.03 + Math.sin(context.elapsed * 0.17) * 0.003,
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
