import { Matrix4, Quaternion, Vector3 } from 'three';
import { describe, expect, it } from 'vitest';

import {
  WORLD_UP,
  angleBetween,
  forwardOf,
  horizontalPerpendicular,
  lookRotation,
  rightOf,
  safeNormalize,
  sameHemisphere,
  slerpDirection,
  toTuple,
  toVector3,
} from './vector';

const deg = (radians: number) => (radians * 180) / Math.PI;

describe('toVector3 / toTuple', () => {
  it('元组与向量互转保持数值', () => {
    const tuple = [1.5, -2, 3] as const;
    const vector = toVector3(tuple);

    expect(vector.toArray()).toEqual([1.5, -2, 3]);
    expect(toTuple(vector)).toEqual([1.5, -2, 3]);
  });
});

describe('forwardOf / rightOf', () => {
  it('单位四元数对应相机看向 −Z', () => {
    const forward = forwardOf(new Quaternion());
    expect(forward.z).toBeCloseTo(-1, 10);
    expect(forward.length()).toBeCloseTo(1, 10);
  });

  it('右方向为 +X', () => {
    const right = rightOf(new Quaternion());
    expect(right.x).toBeCloseTo(1, 10);
  });

  it('绕 Y 轴转 90° 后朝向变成 −X，且仍是单位向量', () => {
    const rotation = new Quaternion().setFromAxisAngle(WORLD_UP, Math.PI / 2);
    const forward = forwardOf(rotation);

    expect(forward.x).toBeCloseTo(-1, 6);
    expect(forward.length()).toBeCloseTo(1, 10);
  });
});

describe('horizontalPerpendicular', () => {
  it('结果与输入垂直且是单位向量', () => {
    const direction = new Vector3(0.3, 0, -0.95).normalize();
    const side = horizontalPerpendicular(direction);

    expect(side.dot(direction)).toBeCloseTo(0, 10);
    expect(side.length()).toBeCloseTo(1, 10);
    expect(Math.abs(side.y)).toBeLessThan(1e-10);
  });

  it('竖直方向退化时退回 X 轴，保证总有确定解', () => {
    const side = horizontalPerpendicular(new Vector3(0, 1, 0));
    expect(side.toArray()).toEqual([1, 0, 0]);
  });

  it('结果写进调用方给的对象，且不改动输入（每帧路径不允许分配/污染）', () => {
    const direction = new Vector3(0.3, 0.2, -0.95).normalize();
    const before = direction.clone();
    const target = new Vector3(9, 9, 9);

    const returned = horizontalPerpendicular(direction, target);

    // 同一个对象被返回：否则每帧都会多一个临时 Vector3。
    expect(returned).toBe(target);
    expect(direction.toArray()).toEqual(before.toArray());
    expect(target.dot(direction)).toBeCloseTo(0, 10);
    expect(target.length()).toBeCloseTo(1, 10);
  });

  it('退化时同样复用 target，而不是返回新建向量', () => {
    const target = new Vector3(9, 9, 9);
    const returned = horizontalPerpendicular(new Vector3(0, -1, 0), target);

    expect(returned).toBe(target);
    expect(target.toArray()).toEqual([1, 0, 0]);
  });
});

describe('safeNormalize', () => {
  it('正常向量被单位化', () => {
    const result = safeNormalize(new Vector3(3, 0, 4));
    expect(result.length()).toBeCloseTo(1, 10);
  });

  it('零向量退回给定的 fallback', () => {
    expect(safeNormalize(new Vector3(), new Vector3(0, 0, -1)).toArray()).toEqual([0, 0, -1]);
  });

  it('零向量且无 fallback 时退回默认 −Z', () => {
    expect(safeNormalize(new Vector3()).z).toBe(-1);
  });
});

describe('sameHemisphere', () => {
  it('点积为负时翻转候选四元数，使两者同侧', () => {
    const reference = new Quaternion(0, 0, 0, 1);
    const candidate = new Quaternion(0, 0, 0, -1).normalize();

    expect(reference.dot(candidate)).toBeLessThan(0);
    sameHemisphere(reference, candidate);
    expect(reference.dot(candidate)).toBeGreaterThan(0);
  });

  it('已经同侧时不做任何改动', () => {
    const reference = new Quaternion().setFromAxisAngle(WORLD_UP, 0.4);
    const candidate = reference.clone();
    const before = candidate.clone();

    sameHemisphere(reference, candidate);
    expect(candidate.equals(before)).toBe(true);
  });

  it('翻转前后表示同一个旋转', () => {
    const rotation = new Quaternion().setFromAxisAngle(new Vector3(1, 1, 0).normalize(), 2.1);
    const flipped = new Quaternion(-rotation.x, -rotation.y, -rotation.z, -rotation.w);

    expect(Math.abs(rotation.angleTo(flipped))).toBeCloseTo(0, 6);
  });
});

describe('lookRotation', () => {
  it('从相机指向目标的 −Z 朝向与传入方向一致', () => {
    const from = new Vector3(2, 3, 4);
    const direction = new Vector3(-1, 0.2, -2).normalize();
    const rotation = lookRotation(from, direction);

    expect(deg(forwardOf(rotation).angleTo(direction))).toBeCloseTo(0, 5);
  });

  it('结果始终是单位四元数', () => {
    const rotation = lookRotation(new Vector3(), new Vector3(0.3, -0.4, -0.86));
    expect(rotation.length()).toBeCloseTo(1, 8);
  });

  it('与 Matrix4.lookAt 的约定一致（不会上下颠倒）', () => {
    const from = new Vector3(0, 0, 0);
    const target = new Vector3(0, 0, -10);
    const rotation = lookRotation(from, new Vector3(0, 0, -1));

    const matrix = new Matrix4().makeRotationFromQuaternion(rotation);
    const up = new Vector3(0, 1, 0).applyMatrix4(matrix);
    expect(up.y).toBeGreaterThan(0);

    const right = new Vector3(1, 0, 0).applyMatrix4(matrix);
    expect(right.x).toBeGreaterThan(0);

    void target;
  });

  it('零长度方向退化为安全的单位朝向', () => {
    const rotation = lookRotation(new Vector3(), new Vector3(0, 0, 0));
    expect(Number.isFinite(rotation.x + rotation.y + rotation.z + rotation.w)).toBe(true);
  });
});

describe('angleBetween', () => {
  it('相同四元数夹角为 0', () => {
    const rotation = new Quaternion().setFromAxisAngle(WORLD_UP, 1);
    expect(angleBetween(rotation, rotation)).toBeCloseTo(0, 10);
  });

  it('绕同一轴转 a 与 b 的夹角等于 |a−b|', () => {
    const a = new Quaternion().setFromAxisAngle(WORLD_UP, 0.3);
    const b = new Quaternion().setFromAxisAngle(WORLD_UP, 1.1);
    expect(deg(angleBetween(a, b))).toBeCloseTo(deg(0.8), 5);
  });
});

describe('slerpDirection：方向球面插值', () => {
  const a = new Vector3(0, 0, -1);
  const b = new Vector3(0, 0, 1);

  it('两端精确落在输入上', () => {
    expect(slerpDirection(a, b, 0).distanceTo(a)).toBeLessThan(1e-9);
    expect(slerpDirection(a, b, 1).distanceTo(b)).toBeLessThan(1e-9);
  });

  it('全程保持单位长度（线性混合会在反向时穿过零向量）', () => {
    for (let index = 0; index <= 20; index += 1) {
      const result = slerpDirection(a, b, index / 20);
      expect(result.length()).toBeCloseTo(1, 8);
    }
  });

  it('反向的一对方向也能插值，不会在中途塌成零向量', () => {
    // 这一条是本文件存在的理由：nlerp 在 t=0.5 时得到零向量。
    const middle = slerpDirection(a, b, 0.5);

    expect(middle.length()).toBeCloseTo(1, 8);
    // 反向插值绕竖直轴偏航，所以中点仍在水平面内。
    expect(Math.abs(middle.y)).toBeLessThan(1e-6);
  });

  it('插值角度随 t 单调推进，不来回摆动', () => {
    let previous = -1;
    for (let index = 0; index <= 40; index += 1) {
      const result = slerpDirection(new Vector3(0, 0, -1), new Vector3(0.8, 0.2, -0.56).normalize(), index / 40);
      const angle = a.angleTo(result);
      expect(angle).toBeGreaterThanOrEqual(previous - 1e-9);
      previous = angle;
    }
  });

  it('接近平行的两个方向退化时直接取终点（不做无意义插值）', () => {
    const near = new Vector3(0, 0, -1.0000001).normalize();
    expect(slerpDirection(a, near, 0.5).z).toBeLessThan(-0.99);
  });

  it('竖直方向的正对反向也不产生 NaN', () => {
    const up = new Vector3(0, 1, 0);
    const down = new Vector3(0, -1, 0);
    const middle = slerpDirection(up, down, 0.5);

    expect(Number.isFinite(middle.x + middle.y + middle.z)).toBe(true);
    expect(middle.length()).toBeCloseTo(1, 8);
  });

  it('可以复用出参对象，不分配新向量', () => {
    const out = new Vector3();
    const result = slerpDirection(a, b, 0.3, out);
    expect(result).toBe(out);
  });
});
