import { Matrix4, Quaternion, Vector3 } from 'three';

import type { Vec3Tuple } from '@/shared/types/geometry';

/** 世界坐标类型由 shared 统一定义；这里再导出，引擎内部与外部用法保持一致。 */
export type { Vec3Tuple };

export const WORLD_UP = new Vector3(0, 1, 0);

export function toVector3(tuple: Vec3Tuple): Vector3 {
  return new Vector3(tuple[0], tuple[1], tuple[2]);
}

export function toTuple(vector: Vector3): Vec3Tuple {
  return [vector.x, vector.y, vector.z];
}

/** 四元数对应的朝向（相机约定：-Z 为前方）。 */
export function forwardOf(quaternion: Quaternion, target = new Vector3()): Vector3 {
  return target.set(0, 0, -1).applyQuaternion(quaternion).normalize();
}

/** 四元数对应的右方向。 */
export function rightOf(quaternion: Quaternion, target = new Vector3()): Vector3 {
  return target.set(1, 0, 0).applyQuaternion(quaternion).normalize();
}

/**
 * 水平面内与 dir 垂直的单位向量；dir 接近竖直时退回 X 轴，保证总有确定解。
 *
 * 每帧路径（`OrbitSampler.sample`）会调用它，因此**不分配任何临时对象**：
 * 交叉积、归一化、退化处理全部写在调用方给的 `target` 上。
 * 调用方必须保证 `target` 与 `direction` 不是同一个对象。
 */
export function horizontalPerpendicular(direction: Vector3, target = new Vector3()): Vector3 {
  target.crossVectors(WORLD_UP, direction);

  const lengthSq = target.lengthSq();
  if (lengthSq < 1e-8) {
    return target.set(1, 0, 0);
  }

  return target.divideScalar(Math.sqrt(lengthSq));
}

export function safeNormalize(vector: Vector3, fallback = new Vector3(0, 0, -1)): Vector3 {
  const lengthSq = vector.lengthSq();
  if (lengthSq < 1e-12) {
    return fallback.clone();
  }
  return vector.divideScalar(Math.sqrt(lengthSq));
}

/**
 * 保证两个四元数落在同一半球。
 * q 与 -q 表示同一旋转，但插值若跨半球会走「远路」——表现为镜头突然翻转。
 */
export function sameHemisphere(reference: Quaternion, candidate: Quaternion): Quaternion {
  if (reference.dot(candidate) < 0) {
    candidate.set(-candidate.x, -candidate.y, -candidate.z, -candidate.w);
  }
  return candidate;
}

/** 两个朝向之间的夹角（弧度）。 */
export function angleBetween(a: Quaternion, b: Quaternion): number {
  return a.angleTo(b);
}

const SLERP_ROTATION = new Quaternion();
const SLERP_AXIS = new Vector3(1, 0, 0);
const ANTIPODAL_EPS = 1e-4;

/**
 * 单位方向向量的球面插值。
 *
 * 为什么不能用「线性插值 + 归一化」（nlerp）：
 * 当 a 与 b 接近反向时，中段的和向量会穿过原点，
 * 归一化后方向在一帧内翻转 180°——视觉上就是镜头突然甩头。
 * 反向行程（用户点回身后的一颗星）恰好必然落在这种情况上。
 *
 * 现状：M01-R1.1 起摄像机朝向改为直接插值四元数（见 `CameraMotion`），
 * 因为「视线球面插值 + 世界向上建基」在视线掠过近天底时会让基向量绕视轴
 * 自转发散。本函数仍作为数学原语保留并被单元测试覆盖，不再参与摄像机运动。
 */
export function slerpDirection(a: Vector3, b: Vector3, t: number, out = new Vector3()): Vector3 {
  if (t <= 0) {
    return out.copy(a);
  }
  if (t >= 1) {
    return out.copy(b);
  }

  const dot = clampUnit(a.dot(b));
  const angle = Math.acos(dot);

  if (angle < 1e-5) {
    return out.copy(b);
  }

  // 正对反向：sin(angle) → 0，标准插值公式失效。
  // 绕竖直轴偏航 180°，这是最像一个「人」的转身方式。
  if (angle > Math.PI - ANTIPODAL_EPS) {
    const horizontal = Math.hypot(a.x, a.z);
    SLERP_AXIS.set(0, 1, 0);
    if (horizontal < 1e-4) {
      SLERP_AXIS.set(1, 0, 0);
    }
    SLERP_ROTATION.setFromAxisAngle(SLERP_AXIS, Math.PI * t);
    return out.copy(a).applyQuaternion(SLERP_ROTATION).normalize();
  }

  const sinTotal = Math.sin(angle);
  const weightA = Math.sin((1 - t) * angle) / sinTotal;
  const weightB = Math.sin(t * angle) / sinTotal;

  return out
    .copy(a)
    .multiplyScalar(weightA)
    .addScaledVector(b, weightB)
    .normalize();
}

function clampUnit(value: number): number {
  if (value > 1) return 1;
  if (value < -1) return -1;
  return value;
}

const LOOK_MATRIX = new Matrix4();
const LOOK_TARGET = new Vector3();

/**
 * 用视线方向构造相机朝向四元数（-Z 指向 direction）。
 * 每帧调用，因此不复用临时对象：`from.clone()` 会带来稳定的 GC 压力。
 */
export function lookRotation(from: Vector3, direction: Vector3, out = new Quaternion()): Quaternion {
  LOOK_TARGET.copy(direction);
  safeNormalizeInPlace(LOOK_TARGET, 0, 0, -1);
  LOOK_TARGET.add(from);

  LOOK_MATRIX.lookAt(from, LOOK_TARGET, WORLD_UP);
  return out.setFromRotationMatrix(LOOK_MATRIX).normalize();
}

/** 原地归一化，零向量时写入 fallback 方向（不分配对象）。 */
function safeNormalizeInPlace(vector: Vector3, x: number, y: number, z: number): Vector3 {
  const lengthSq = vector.lengthSq();
  if (lengthSq < 1e-12) {
    return vector.set(x, y, z);
  }
  return vector.divideScalar(Math.sqrt(lengthSq));
}
