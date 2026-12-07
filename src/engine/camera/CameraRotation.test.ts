import { Quaternion, Vector3 } from 'three';
import { describe, expect, it } from 'vitest';

import {
  angleBetweenQuaternions,
  basisQuaternion,
  blendFraction,
  dampTowards,
  dampingWeight,
  minimalArcRotation,
  orthonormalizeUp,
  perpendicularTo,
  stepTowards,
} from './CameraRotation';

/**
 * 朝向数学的单元测试。
 *
 * 这一层是「近极点不滚转」「反向不翻面」「帧率无关」「不甩头」四条体验约束的
 * 机制本身，所以每条断言都直接对应一条**会出现在屏幕上**的失败方式：
 *
 * - 最小弧退化 → 反向行程中某一帧姿态 180° 翻转（画面撕裂）；
 * - 查世界向上建基 → 掠过天顶时右向量由叉积的极小残量决定（实测单帧 29.8°）；
 * - 阻尼写 `λ·dt` → 同一段运镜在 30fps 与 120fps 上快慢不同；
 * - 没有硬限速 → 改道到反向目标时单帧转 90°（用户看到的「甩镜」）。
 *
 * 负对照是刻意保留的：用**旧做法**跑同一组量测，必须红。只在测试里复现旧公式，
 * 不给生产代码留「旧模式」开关。
 */

const degrees = (radians: number): number => (radians * 180) / Math.PI;

describe('最小弧旋转', () => {
  it('把 from 正好转到 to，且旋转轴垂直于视线（不引入绕视轴滚转）', () => {
    const from = new Vector3(1, 0.4, -0.3).normalize();
    const to = new Vector3(-0.6, 0.2, 0.75).normalize();

    const rotation = minimalArcRotation(from, to);
    const moved = from.clone().applyQuaternion(rotation);

    expect(moved.distanceTo(to)).toBeLessThan(1e-6);

    // 最小弧的全部意义就在这里：轴必须垂直于 from，
    // 否则「转向」里就混进了「拧镜头」，三维折返路线上会一路拧过去。
    const axis = new Vector3(rotation.x, rotation.y, rotation.z).normalize();
    expect(Math.abs(axis.dot(from))).toBeLessThan(1e-6);
  });

  it('同向输入返回单位四元数，不制造 360° 空转', () => {
    const direction = new Vector3(0.3, -0.8, 0.5).normalize();
    const rotation = minimalArcRotation(direction, direction.clone());
    expect(degrees(rotation.angleTo(new Quaternion()))).toBeLessThan(1e-6);
  });

  it('零向量退化时返回单位四元数，而不是 NaN 姿态', () => {
    const rotation = minimalArcRotation(new Vector3(), new Vector3(0, 0, -1));
    expect(Number.isFinite(rotation.x)).toBe(true);
    expect(degrees(rotation.angleTo(new Quaternion()))).toBeLessThan(1e-9);
  });

  it('完全反向：转 180°，且两次运行给出同一个轴（不许每帧抖轴）', () => {
    const from = new Vector3(0, 0, -1);
    const to = new Vector3(0, 0, 1);

    const first = minimalArcRotation(from, to);
    const second = minimalArcRotation(from, to);

    expect(degrees(first.angleTo(second))).toBeLessThan(1e-9);
    expect(Math.abs(degrees(first.angleTo(new Quaternion())) - 180)).toBeLessThan(1e-4);
    expect(from.clone().applyQuaternion(first).distanceTo(to)).toBeLessThan(1e-6);
  });

  it('负对照：线性方向混合在反向时穿过原点，归一化后一帧翻转 180°', () => {
    const from = new Vector3(0, 0, -1);
    const to = new Vector3(0, 0, 1);

    // 这就是「不能用 a*(1-t)+b*t」的全部理由：中点长度为零，
    // 中点两侧归一化后的方向正好相反。
    expect(from.clone().lerp(to, 0.5).length()).toBeLessThan(1e-12);

    const before = from.clone().lerp(to, 0.499).normalize();
    const after = from.clone().lerp(to, 0.501).normalize();
    expect(before.dot(after)).toBeLessThan(-0.99);
    expect(Math.abs(degrees(before.angleTo(after)) - 180)).toBeLessThan(0.5);
  });
});

describe('显式上方向建基：近极点稳定性的机制本身', () => {
  it('-Z 是前方，给定上方向成为画面的「上」', () => {
    const forward = new Vector3(0, 0, -1);
    const up = new Vector3(0, 1, 0);
    const quaternion = basisQuaternion(forward, up);

    expect(forward.applyQuaternion(quaternion)).toBeInstanceOf(Vector3);
    const seenForward = new Vector3(0, 0, -1).applyQuaternion(quaternion);
    const seenUp = new Vector3(0, 1, 0).applyQuaternion(quaternion);

    expect(seenForward.distanceTo(new Vector3(0, 0, -1))).toBeLessThan(1e-6);
    expect(seenUp.distanceTo(new Vector3(0, 1, 0))).toBeLessThan(1e-6);
  });

  it('上方向被正交化：即使传入不垂直的上方向也不产生歪斜', () => {
    const forward = new Vector3(1, 0, 0);
    const quaternion = basisQuaternion(forward, new Vector3(1, 1, 0));
    const seenUp = new Vector3(0, 1, 0).applyQuaternion(quaternion);

    expect(seenUp.dot(forward)).toBeLessThan(1e-9);
    expect(seenUp.y).toBeGreaterThan(0.99);
  });

  /**
   * 跨极点（俯仰 30° → 150°，经过正上方 90°）逐帧采样，比较两套建基方式
   * 的单帧姿态变化。
   *
   * 判定标准是**单帧角速度**：0.5° 的路径步长，连续方案的单帧变化也应该在
   * 0.5° 量级；世界向上方案会在极点附近翻面。
   */
  it('跨极点：搬运上方向时单帧转角 < 1°，查世界向上时单帧跳 90°', () => {
    const steps = 240;

    const sample = (mode: 'transport' | 'world'): number[] => {
      const angles: number[] = [];
      const up = new Vector3(0, 1, 0);
      let previousForward: Vector3 | null = null;
      let previous: Quaternion | null = null;

      for (let index = 0; index <= steps; index += 1) {
        const phi = ((30 + (120 * index) / steps) * Math.PI) / 180;
        const forward = new Vector3(Math.cos(phi), Math.sin(phi), 0);

        if (mode === 'transport') {
          if (previousForward) {
            up.applyQuaternion(minimalArcRotation(previousForward, forward));
          }
          orthonormalizeUp(forward, up, up);
        }

        const quaternion = basisQuaternion(forward, mode === 'transport' ? up : new Vector3(0, 1, 0));

        if (previous) {
          angles.push(degrees(angleBetweenQuaternions(previous, quaternion)));
        }

        previous = quaternion;
        previousForward = forward;
      }

      return angles;
    };

    const transported = sample('transport');
    const worldUp = sample('world');

    const maxTransported = Math.max(...transported);
    const maxWorldUp = Math.max(...worldUp);
    const totalTransported = transported.reduce((sum, value) => sum + value, 0);

    // 每帧 0.5° 的路径步长 → 姿态也应当每帧 0.5° 左右，绝不出现尖峰。
    expect(maxTransported).toBeLessThan(1);
    // 累计转过 120°：不是「一直不动」蒙过去的。
    expect(totalTransported).toBeGreaterThan(115);

    // 对照组：同一组输入、世界向上建基，在极点附近右向量由 0.0087 的叉积残量
    // 决定方向，一过极点就整体翻面。
    expect(maxWorldUp).toBeGreaterThan(20);

    // 残量的量级本身就说明问题：极点处 |up × (-forward)| = 0.0087。
    const nearPole = new Vector3(Math.cos(Math.PI / 2 - 0.0087), Math.sin(Math.PI / 2 - 0.0087), 0);
    const residualUp = new Vector3(0, 1, 0).cross(nearPole.clone().negate());
    expect(residualUp.length()).toBeLessThan(0.02);
  });
});

describe('帧率无关阻尼', () => {
  it('30 / 60 / 120fps 走完同一段时间后收敛到同一个姿态', () => {
    const start = new Quaternion();
    const target = new Quaternion().setFromAxisAngle(new Vector3(0, 1, 0), Math.PI / 2);

    const runAt = (fps: number): number => {
      const dt = 1 / fps;
      let current = start.clone();
      for (let frame = 0; frame < fps; frame += 1) {
        current = dampTowards(current, target, dampingWeight(7, dt), current);
      }
      return degrees(angleBetweenQuaternions(current, target));
    };

    const at30 = runAt(30);
    const at60 = runAt(60);
    const at120 = runAt(120);

    // 指数形式下三者按解析解相等（每一步剩下的比例正好是 e^(-λ·dt)）。
    // 2e-5° 是 slerp 与极小角分支的浮点差，不是收敛速度的差。
    expect(Math.abs(at30 - at60)).toBeLessThan(2e-5);
    expect(Math.abs(at60 - at120)).toBeLessThan(2e-5);
    // 1 秒后残留 = 90° × e^(-7) ≈ 0.082°，只是量级核对。
    expect(at60).toBeGreaterThan(0.05);
    expect(at60).toBeLessThan(0.12);
  });

  it('负对照：写成 λ·dt 就变成帧率相关（同一秒的残留最多差一百倍）', () => {
    const start = new Quaternion();
    const target = new Quaternion().setFromAxisAngle(new Vector3(0, 1, 0), Math.PI / 2);

    const runLinear = (fps: number): number => {
      const dt = 1 / fps;
      let current = start.clone();
      for (let frame = 0; frame < fps; frame += 1) {
        current = dampTowards(current, target, Math.min(1, 7 * dt), current);
      }
      return degrees(angleBetweenQuaternions(current, target));
    };

    const at10 = runLinear(10);
    const at30 = runLinear(30);
    const at120 = runLinear(120);

    // 同一段 1 秒的运镜：10fps 每步权重 0.7（一步走掉七成），120fps 只有 0.058。
    // 结果是「帧率越低，收敛越快」——同一个镜头在不同机器上快慢不同，
    // 而且 30fps 与 120fps 之间就已经差 2 倍，10fps 与 120fps 差两个数量级。
    expect(at120 / Math.max(1e-12, at30)).toBeGreaterThan(1.5);
    expect(Math.max(at10, at30, at120) / Math.max(1e-12, Math.min(at10, at30, at120))).toBeGreaterThan(50);
    // 指数形式下这三个数字完全相同（上一条用例），差别只来自写法。
    expect(at10).toBeLessThan(at120);
  });

  it('权重在 delta ≤ 0 或 lambda ≤ 0 时为 0，不产生反向收敛', () => {
    expect(dampingWeight(7, 0)).toBe(0);
    expect(dampingWeight(7, -0.016)).toBe(0);
    expect(dampingWeight(0, 0.016)).toBe(0);
  });
});

describe('单步限速（硬上界）', () => {
  it('目标在限速内时直接到位，不做无意义的分数步进', () => {
    const current = new Quaternion();
    const target = new Quaternion().setFromAxisAngle(new Vector3(1, 0, 0), 0.02);
    const stepped = stepTowards(current, target, 0.1);

    expect(degrees(stepped.angleTo(target))).toBeLessThan(1e-6);
  });

  it('目标超出限速时，本步正好转过 maxAngle 且方向不变', () => {
    const current = new Quaternion();
    const target = new Quaternion().setFromAxisAngle(new Vector3(0, 1, 0), Math.PI / 2);
    const maxAngle = (95 * Math.PI) / 180 / 60; // 60fps 下 95°/s 的上限

    const stepped = stepTowards(current, target, maxAngle);
    expect(degrees(angleBetweenQuaternions(current, stepped))).toBeCloseTo(1.5833, 3);

    // 方向不变：仍然朝目标去（不是绕别的轴抄近路）。
    const axis = new Vector3(stepped.x, stepped.y, stepped.z).normalize();
    expect(axis.dot(new Vector3(0, 1, 0))).toBeGreaterThan(0.999);
  });

  it('连续步进单调收敛，且任何一步都不越过目标', () => {
    const current = new Quaternion();
    const target = new Quaternion().setFromAxisAngle(new Vector3(0, 1, 0), Math.PI / 2);
    const maxAngle = 0.1;

    let pose = current.clone();
    let previous = degrees(angleBetweenQuaternions(pose, target));
    let guard = 0;

    while (previous > 1e-6 && guard < 100) {
      pose = stepTowards(pose, target, maxAngle);
      const remaining = degrees(angleBetweenQuaternions(pose, target));
      expect(remaining).toBeLessThanOrEqual(previous + 1e-9);
      expect(previous - remaining).toBeLessThanOrEqual(degrees(maxAngle) + 1e-6);
      previous = remaining;
      guard += 1;
    }

    expect(guard).toBeGreaterThan(1);
    expect(previous).toBeLessThan(1e-6);
  });

  it('负对照：没有限速时，同一帧可以转 90°（这就是「甩镜」）', () => {
    const current = new Quaternion();
    const target = new Quaternion().setFromAxisAngle(new Vector3(0, 1, 0), Math.PI / 2);

    // 阻尼权重取 1 = 完全跟住目标，等效于「没有硬上界」。
    const unslowed = dampTowards(current, target, 1);
    const perSecond = degrees(angleBetweenQuaternions(current, unslowed)) * 60;

    expect(degrees(angleBetweenQuaternions(current, unslowed))).toBeCloseTo(90, 6);
    // 60fps 下折合 5400°/s，是限速上限（95°/s）的 56 倍——肉眼就是一甩。
    expect(perSecond / 95).toBeGreaterThan(50);
  });
});

describe('夹角与插值助手', () => {
  it('夹角对称，且 90° 就是 90°', () => {
    const a = new Quaternion();
    const b = new Quaternion().setFromAxisAngle(new Vector3(0, 0, 1), Math.PI / 2);

    expect(degrees(angleBetweenQuaternions(a, b))).toBeCloseTo(90, 6);
    expect(degrees(angleBetweenQuaternions(b, a))).toBeCloseTo(90, 6);
    // 反之取负号是同一个旋转，夹角必须为 0，而不是 180°。
    const negated = new Quaternion(-b.x, -b.y, -b.z, -b.w);
    expect(degrees(angleBetweenQuaternions(b, negated))).toBeLessThan(1e-6);
  });

  it('区间进度夹紧，区间退化时按端点判 0 / 1', () => {
    expect(blendFraction(0.5, 0, 1)).toBeCloseTo(0.5, 9);
    expect(blendFraction(-1, 0, 1)).toBe(0);
    expect(blendFraction(2, 0, 1)).toBe(1);
    expect(blendFraction(0.4, 0.5, 0.5)).toBe(0);
    expect(blendFraction(0.6, 0.5, 0.5)).toBe(1);
  });

  it('垂直补齐：平行于视线的上方向会被换成某个确定的垂直方向', () => {
    const forward = new Vector3(0, 1, 0);
    const fixed = orthonormalizeUp(forward, forward.clone());
    expect(fixed.length()).toBeCloseTo(1, 9);
    expect(Math.abs(fixed.dot(forward))).toBeLessThan(1e-9);

    const perpendicular = perpendicularTo(forward, new Vector3());
    expect(perpendicular.length()).toBeCloseTo(1, 9);
    expect(Math.abs(perpendicular.dot(forward))).toBeLessThan(1e-9);
  });
});
