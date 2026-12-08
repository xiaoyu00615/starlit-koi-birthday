import { Quaternion, Vector3 } from 'three';
import { describe, it } from 'vitest';

import { stepTowards, angleBetweenQuaternions } from '../../src/engine/camera/CameraRotation';

/**
 * ε_float 定标实验（任务 A / C-8）。
 *
 * 判据 #6 要比较「逐帧转角 / dt」与 `maxTurnRate`。两者的差只有一部分是
 * 浮点误差，另一部分是 `stepTowards` 在**剩余角接近步长**时的固有精度损失：
 * `angleTo` 在 `dot → 1` 附近导数发散，`maxAngle / angle` 因此带上相对误差。
 *
 * 本实验测的就是这个损失的**上确界**，供矩阵把 ε_float 定成一个有依据的数。
 */
describe('ε_float 定标', () => {
  function overshoot(ratio: number, samples: number): number {
    const axis = new Vector3(0.2, 0.9, -0.3).normalize();
    let worst = 0;

    for (let index = 0; index < samples; index += 1) {
      const start = new Quaternion().setFromAxisAngle(
        new Vector3(0.7, -0.1, 0.6).normalize(),
        (index * 0.6180339887) % (Math.PI * 2),
      );
      const maxAngle = 0.02767; // 1.585°：60 fps 下 95.11°/s 的一步
      const remaining = maxAngle * ratio;
      const target = start.clone().multiply(new Quaternion().setFromAxisAngle(axis, remaining));
      const out = new Quaternion();
      stepTowards(start.clone(), target, maxAngle, out);
      const actual = angleBetweenQuaternions(start, out);
      worst = Math.max(worst, actual / maxAngle - 1);
    }

    return worst;
  }

  it('剩余角 / 步长 从 1.01 到 1000 的相对超调', () => {
    const rows: string[] = [];
    let worst = 0;

    for (const ratio of [1.01, 1.1, 1.5, 2, 5, 20, 100, 1000]) {
      const value = overshoot(ratio, 400);
      worst = Math.max(worst, value);
      rows.push(`${ratio}×→${value.toExponential(2)}`);
    }

    console.log('[M01C3-PRECISION]' + JSON.stringify({ rows, sup: worst }));
  });

  it('夹角公式在 1e-6 rad 量级的分辨能力', () => {
    const axis = new Vector3(1, 0.3, -0.2).normalize();
    const rows: string[] = [];
    const identity = new Quaternion();

    for (const rad of [1e-8, 1e-7, 1e-6, 1e-5, 1e-4, 1e-3]) {
      const q = new Quaternion().setFromAxisAngle(axis, rad);
      const measured = angleBetweenQuaternions(identity, q);
      rows.push(`${rad.toExponential(0)}→相对 ${(Math.abs(measured - rad) / rad).toExponential(2)}`);
    }

    console.log('[M01C3-RESOLUTION]' + JSON.stringify({ rows }));
  });
});
