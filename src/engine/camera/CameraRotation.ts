import { Matrix4, Quaternion, Vector3 } from 'three';

/**
 * 朝向相关的纯数学。
 *
 * 这里**不持有状态**，也不碰时间：给定输入就给出输出，因此每条都能被
 * 单独断言。状态（上一帧的参考标架、融合进度）在 `CameraOrientation`。
 *
 * 三条设计约束（都是踩过的坑）：
 *
 * 1. **不用世界向上建基。** 本项目的星体分布在很大的垂直区间，个别航段的视线
 *    会掠过近天顶 / 近天底（实测俯仰 86°）。这时「世界向上」在视轴上几乎没有
 *    投影，右向量绕视轴的自转速度发散——实测单帧转角尖峰 29.8°（约 1700°/s）。
 *    所以朝向必须由**显式上方向**构造，上方向靠最小弧搬运，而不是查世界向上。
 *
 * 2. **不做线性方向混合。** 视线接近反向时 `a*(1-t) + b*t` 会穿过原点，
 *    归一化后一帧翻转 180°。反向行程恰好必然落在这种情况上。
 *
 * 3. **角速度必须有硬上界。** 阻尼只是软收敛，遇到「改道到一个反向目标」
 *    这种瞬时需求，软收敛会给出一个超大的单帧转角。硬上界负责兜住它，
 *    剩下的差额由航段时长去吸收（`CameraMotion` 会因此延长时长并记录原因）。
 */

const ARC_AXIS = new Vector3();
const ARC_PERPENDICULAR = new Vector3();
const BASIS_X = new Vector3();
const BASIS_Y = new Vector3();
const BASIS_Z = new Vector3();
const BASIS_MATRIX = new Matrix4();

const IDENTITY = new Quaternion();
const ANTIPODAL_EPS = 1e-6;

/**
 * 把 `fromDirection` 转到 `toDirection` 的**最小弧**旋转。
 *
 * 输入不必严格单位化，但必须是有限非零向量；退化时返回单位四元数，
 * 让调用方拿到「没有旋转」而不是 NaN。
 */
export function minimalArcRotation(
  fromDirection: Vector3,
  toDirection: Vector3,
  out = new Quaternion(),
): Quaternion {
  const fromLength = fromDirection.length();
  const toLength = toDirection.length();
  if (fromLength < 1e-9 || toLength < 1e-9) return out.copy(IDENTITY);

  ARC_AXIS.copy(fromDirection).divideScalar(fromLength);
  const cosine = Math.min(1, Math.max(-1, ARC_AXIS.dot(toDirection) / toLength));

  if (cosine > 1 - ANTIPODAL_EPS) return out.copy(IDENTITY);

  if (cosine < -1 + ANTIPODAL_EPS) {
    // 完全反向：最小弧退化成一个平面，轴不唯一。
    // 取任一与视线垂直的方向当轴——180° 转身本来就没有「更短」的选择，
    // 但轴必须确定，否则同一份输入两次运行会给出不同姿态。
    perpendicularTo(ARC_AXIS, ARC_PERPENDICULAR);
    return out.setFromAxisAngle(ARC_PERPENDICULAR, Math.PI);
  }

  ARC_AXIS.crossVectors(fromDirection, toDirection);
  // 标准最小弧公式，无需再归一化轴。
  const scale = Math.sqrt((1 + cosine) * 2);
  return out.set(ARC_AXIS.x / scale, ARC_AXIS.y / scale, ARC_AXIS.z / scale, scale / 2).normalize();
}

/** 与给定单位向量垂直的某个确定方向（优先取世界向上的投影，退化时退回 X 轴）。 */
export function perpendicularTo(direction: Vector3, out = new Vector3()): Vector3 {
  out.set(0, 1, 0).addScaledVector(direction, -direction.y);
  if (out.lengthSq() < 1e-6) out.set(1, 0, 0).addScaledVector(direction, -direction.x);
  if (out.lengthSq() < 1e-6) out.set(0, 0, 1).addScaledVector(direction, -direction.z);
  return out.normalize();
}

/** 把 `up` 在垂直于 `forward` 的平面上重新正交化（数值漂移的清理）。 */
export function orthonormalizeUp(forward: Vector3, up: Vector3, out = new Vector3()): Vector3 {
  out.copy(up).addScaledVector(forward, -up.dot(forward));
  if (out.lengthSq() < 1e-9) {
    perpendicularTo(forward, out);
  }
  return out.normalize();
}

/**
 * 用**显式上方向**构造相机朝向（-Z 为前方），完全不查世界向上。
 *
 * 这是「近极点不滚转突变」的机制本身：只要上方向是连续搬运过来的，
 * 无论视线多么接近竖直，得到的姿态都是连续的。
 */
export function basisQuaternion(
  forward: Vector3,
  up: Vector3,
  out = new Quaternion(),
): Quaternion {
  BASIS_Z.copy(forward).multiplyScalar(-1);
  const zLength = BASIS_Z.length();
  if (zLength < 1e-9) return out.copy(IDENTITY);
  BASIS_Z.divideScalar(zLength);

  // right = up × (−forward)
  BASIS_X.crossVectors(up, BASIS_Z);
  if (BASIS_X.lengthSq() < 1e-9) {
    perpendicularTo(BASIS_Z, BASIS_X);
  }
  BASIS_X.normalize();

  BASIS_Y.crossVectors(BASIS_Z, BASIS_X).normalize();

  BASIS_MATRIX.makeBasis(BASIS_X, BASIS_Y, BASIS_Z);
  return out.setFromRotationMatrix(BASIS_MATRIX).normalize();
}

/** 两个朝向之间的夹角（弧度）。 */
export function angleBetweenQuaternions(a: Quaternion, b: Quaternion): number {
  return a.angleTo(b);
}

/**
 * 两个朝向之间夹角的**数值稳定**算法（CAMERA-03-A / A06）。
 *
 * ## 为什么不能直接用 `angleTo`（= `2·acos|dot|`）
 *
 * `acos` 在两个端点导数发散：
 * - `dot → 1`（夹角 → 0）：`Δθ ≈ √(2Δdot)`，于是 `dot` 的 1 ulp 误差被放大成
 *   `1e-4 rad` 量级的假角度。实测 1e-6 rad 的输入有 ~4e-11 rad 的量化台阶，
 *   更小的输入直接量成 0（`w` 的四舍五入把旋转抹平）；
 * - `dot → −1`（夹角 → 180°）：同样发散，且符号翻转处会跳。
 *
 * 判据 `preSnapResidual ≤ 1e-6 rad` 正好落在这个不稳定区。用它当量具，
 * 「差一点点」与「量具噪声」分不开。
 *
 * ## 这个写法为什么稳
 *
 * 先把两个四元数归一化，再用**半角**三角式：
 *
 * ```text
 * cos(θ/4) = ‖q₁ + q₂‖ / 2        sin(θ/4) = ‖q₁ − q₂‖ / 2
 * θ        = 4·atan2(‖q₁ − q₂‖, ‖q₁ + q₂‖)
 * ```
 *
 * 注意是 **4** 倍不是 2 倍：`|dot| = cos(θ/2)`，而
 * `‖q₁ − q₂‖ = 2·sin(θ/4)`、`‖q₁ + q₂‖ = 2·cos(θ/4)`。
 * 少乘一半会让「末帧整步转角」量成真值的一半（本阶段实测到的第一个坑：
 * `snapCorrection` 恒为 `lastFrameAngle` 的 0.5 倍，一眼看去像"对齐只补了一半"）。
 *
 * `atan2` 的分子分母都是 `O(θ)` 与 `O(2−θ)` 量级的**直接相减**，没有 `acos`
 * 那种「对 1 求差再开方」的抵消，所以在 0 与 π 两端都保精度。
 *
 * `dot < 0` 时把 `q₂` 取反：四元数 `q` 与 `−q` 是同一个旋转，不取反会走「长弧」，
 * 得到 `θ` 而不是 `2π−θ`（`angleTo` 用 `|dot|` 做了这件事，这里同样必须做）。
 *
 * ## 它不是判据的替代品
 *
 * 本函数只改**量测**（`CameraLegTrace` 的派生字段），不改任何生产决策：
 * `measureTurnBudget`、限速与末帧对齐仍用 `angleBetweenQuaternions`，
 * 因此产品行为逐位不变。两套口径的差由 `camera-precision` 套件记录在案。
 */
export function quaternionAngleStable(a: Quaternion, b: Quaternion): number {
  const aLength = Math.hypot(a.x, a.y, a.z, a.w);
  const bLength = Math.hypot(b.x, b.y, b.z, b.w);

  if (!(aLength > 1e-12) || !(bLength > 1e-12)) {
    return 0;
  }

  const ax = a.x / aLength;
  const ay = a.y / aLength;
  const az = a.z / aLength;
  const aw = a.w / aLength;
  const bx = b.x / bLength;
  const by = b.y / bLength;
  const bz = b.z / bLength;
  const bw = b.w / bLength;

  const dot = ax * bx + ay * by + az * bz + aw * bw;
  // 同一个旋转的两个表示（q 与 −q）：取短弧，否则得到 2π−θ。
  const sign = dot < 0 ? -1 : 1;

  const minus = Math.hypot(ax - sign * bx, ay - sign * by, az - sign * bz, aw - sign * bw);
  const plus = Math.hypot(ax + sign * bx, ay + sign * by, az + sign * bz, aw + sign * bw);

  // 两个分量同时为 0 只在「输入不是单位四元数且退化为零」时发生，上面已挡住。
  return 4 * Math.atan2(minus, plus);
}

/**
 * 帧率无关的指数阻尼权重。
 *
 * `1 - exp(-λ·dt)`：无论 30fps 还是 120fps，同样的经过时间收敛到同样的比例。
 * 直接写 `λ·dt` 会在低帧率下收敛慢、高帧率下收敛快，「同一段运镜在不同机器上
 * 不一样」——这是最容易被忽略的一类帧率依赖。
 */
export function dampingWeight(lambda: number, delta: number): number {
  if (!(delta > 0) || !(lambda > 0)) return 0;
  return 1 - Math.exp(-lambda * delta);
}

/** 阻尼趋近：朝目标收敛，不保证单步上界。 */
export function dampTowards(
  current: Quaternion,
  target: Quaternion,
  weight: number,
  out = new Quaternion(),
): Quaternion {
  if (weight >= 1) return out.copy(target);
  if (weight <= 0) return out.copy(current);
  return out.copy(current).slerp(target, weight);
}

/**
 * 单步限速：无论目标多远，这一步最多转 `maxAngle`。
 *
 * 到达上限时按比例 slerp，因此方向和中间帧都是连续的；
 * 不会被「截断成某个轴上的硬转」。
 */
export function stepTowards(
  current: Quaternion,
  target: Quaternion,
  maxAngle: number,
  out = new Quaternion(),
): Quaternion {
  const angle = current.angleTo(target);
  if (!(angle > 1e-9)) return out.copy(target);
  if (angle <= maxAngle) return out.copy(target);
  return out.copy(current).slerp(target, maxAngle / angle);
}

/** 以 0→1 的进度在一个区间内插值，越界夹紧。 */
export function blendFraction(value: number, from: number, to: number): number {
  if (!(to > from)) return value >= to ? 1 : 0;
  const t = (value - from) / (to - from);
  return t < 0 ? 0 : t > 1 ? 1 : t;
}
