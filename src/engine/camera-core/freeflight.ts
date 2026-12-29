import { Matrix4, PerspectiveCamera, Quaternion, Vector3 } from 'three';

import { lookRotation } from '../math/vector';
import { CAMERA_CORE_LIMITS, type CameraCoreLimits } from './limits';

/**
 * G13 自由飞行：终局拉远（看全部星轨）与返回前拉回视角。
 *
 * 位置与朝向都用 minimum-jerk 五次剖面 s(τ)=10τ³−15τ⁴+6τ⁵
 * （Flash & Hogan 1985）：端点速度/加速度为零，峰值速度
 * 1.875·D/T、峰值加速度 ≈5.77·D/T²、峰值 jerk 60·D/T³；
 * 朝向 slerp 同权重，峰值角速度 1.875·θ/T。时长 T 由这些
 * 解析峰值反解（取满足全部上限的最小 T），构造性满足丝滑
 * 规则量级，不靠试凑。拉远/拉回全程连续，无突然调视角。
 */

export type FreeFlightPlan = {
  duration: number;
  startPosition: Vector3;
  endPosition: Vector3;
  startQuaternion: Quaternion;
  endQuaternion: Quaternion;
  peakSpeed: number;
  peakOmegaDeg: number;
  poseAt: (elapsed: number, position: Vector3, quaternion: Quaternion) => void;
  stateAt: (elapsed: number) => {
    speed: number;
    accel: number;
    angularVelocity: Vector3;
    angularAccel: Vector3;
    progress: number;
  };
};

function minimumJerk(tau: number): number {
  const x = Math.min(1, Math.max(0, tau));
  return x * x * x * (10 + x * (-15 + 6 * x));
}

function minimumJerkDeriv(tau: number): number {
  const x = Math.min(1, Math.max(0, tau));
  return 30 * x * x * (1 - x) * (1 - x);
}

function minimumJerkSecond(tau: number): number {
  const x = Math.min(1, Math.max(0, tau));
  return 60 * x - 180 * x * x + 120 * x * x * x;
}

export function planFreeFlight(input: {
  startPosition: Vector3;
  startQuaternion: Quaternion;
  endPosition: Vector3;
  endQuaternion: Quaternion;
  limits?: CameraCoreLimits;
  /** 时长下限（拉远展示要有仪式感，不一闪而过）。 */
  minDuration?: number;
  /**
   * G14 起步时间弯折（缺省 0 = minimum-jerk 原形）：
   * w=s(τ + b·sin(2πτ)/(2π))，b=0.35 时位移在出发段前移
   * （首 0.5s 位移约 2.7 倍）——终局拉起立刻看得出在动；
   * 端点速度/加速度仍为零且 jerk 有界（指数形状 τ^exp 的
   * jerk 在起点发散，已弃用）。峰值因子数值采样反解时长。
   */
  shapeWarp?: number;
}): FreeFlightPlan {
  const limits = input.limits ?? CAMERA_CORE_LIMITS;
  const distance = input.startPosition.distanceTo(input.endPosition);
  const angle = input.startQuaternion.angleTo(input.endQuaternion);
  const warp = input.shapeWarp ?? 0;
  const warped = (tau: number) => tau + (warp * Math.sin(2 * Math.PI * tau)) / (2 * Math.PI);
  const weightAt = (tau: number) => minimumJerk(warped(Math.min(1, Math.max(0, tau))));
  const derivAt = (tau: number) => {
    const x = Math.min(1, Math.max(0, tau));
    if (x <= 0 || x >= 1) return 0;
    return minimumJerkDeriv(warped(x)) * (1 + warp * Math.cos(2 * Math.PI * x));
  };
  const secondAt = (tau: number) => {
    const x = Math.min(1, Math.max(0, tau));
    if (x <= 0 || x >= 1) return 0;
    const du = 1 + warp * Math.cos(2 * Math.PI * x);
    const ddu = -warp * 2 * Math.PI * Math.sin(2 * Math.PI * x);
    return minimumJerkSecond(warped(x)) * du * du + minimumJerkDeriv(warped(x)) * ddu;
  };
  // 峰值因子：warp=0 用解析常数（G13 行为不变），否则数值采样。
  let peakV = 1.875;
  let peakA = 5.7735;
  let peakJ = 60;
  if (warp !== 0) {
    peakV = 0; peakA = 0; peakJ = 0;
    const h = 1e-4;
    for (let i = 0; i <= 2000; i += 1) {
      const tau = i / 2000;
      peakV = Math.max(peakV, Math.abs(derivAt(tau)));
      peakA = Math.max(peakA, Math.abs(secondAt(tau)));
      if (tau > h && tau < 1 - h) {
        peakJ = Math.max(peakJ, Math.abs((secondAt(tau + h) - secondAt(tau - h)) / (2 * h)));
      }
    }
  }
  // 解析峰值反解时长：速度/加速度/jerk/角速度/角加速度五重约束。
  const duration = Math.max(
    input.minDuration ?? 2.2,
    (peakV * distance) / Math.min(limits.cruiseSpeed, 15),
    Math.sqrt((peakA * distance) / (limits.maxAccel * 0.85)),
    Math.cbrt((peakJ * distance) / (limits.maxJerk * 1.4)),
    (peakV * angle) / (limits.maxAngularSpeed * 0.8),
    Math.sqrt((peakA * angle) / (limits.maxAngularAccel * 0.85)),
  );
  const axis = (() => {
    const dq = input.endQuaternion.clone()
      .multiply(input.startQuaternion.clone().invert());
    if (dq.w < 0) { dq.x *= -1; dq.y *= -1; dq.z *= -1; dq.w *= -1; }
    const s = Math.sqrt(Math.max(0, 1 - dq.w * dq.w));
    return s > 1e-9
      ? new Vector3(dq.x / s, dq.y / s, dq.z / s)
      : new Vector3(0, 1, 0);
  })();

  return {
    duration,
    startPosition: input.startPosition.clone(),
    endPosition: input.endPosition.clone(),
    startQuaternion: input.startQuaternion.clone(),
    endQuaternion: input.endQuaternion.clone(),
    peakSpeed: (peakV * distance) / duration,
    peakOmegaDeg: ((peakV * angle) / duration) * (180 / Math.PI),
    poseAt: (elapsed, position, quaternion) => {
      const weight = weightAt(duration > 0 ? elapsed / duration : 1);
      position.copy(input.startPosition).lerp(input.endPosition, weight);
      quaternion.copy(input.startQuaternion).slerp(input.endQuaternion, weight);
    },
    stateAt: (elapsed) => {
      const tau = duration > 0 ? Math.min(1, Math.max(0, elapsed / duration)) : 1;
      const dWeight = derivAt(tau) / duration;
      const ddWeight = secondAt(tau) / (duration * duration);
      return {
        speed: distance * dWeight,
        accel: distance * ddWeight,
        angularVelocity: axis.clone().multiplyScalar(angle * dWeight),
        angularAccel: axis.clone().multiplyScalar(angle * ddWeight),
        progress: tau,
      };
    },
  };
}

/**
 * 全景构图位姿：包围球拟合视锥。
 * d = r·margin / sin(min(vFov, hFov)/2)，hFov = 2·atan(tan(vFov/2)·aspect)
 * （包围球拟合标准公式，见 G13 报告参考依据）。观察方向取
 * 「从星群长轴侧前方俯瞰」：沿 -viewDirection 拉远并抬高，
 * 七星与整条主线/金轨落在画面内（coverageNdc 量测验证）。
 */
export function fitOverviewPose(input: {
  points: readonly Vector3[];
  fovDeg: number;
  aspect: number;
  /** 拉远方向（从星群中心指向摄影机，单位向量）。 */
  viewDirection: Vector3;
  margin?: number;
  /**
   * 画面上方提示（G14 竖屏：沿图案长轴，星链竖置填满画面；
   * 缺省世界 up，G13 行为不变）。
   */
  upHint?: Vector3;
}): { position: Vector3; quaternion: Quaternion; center: Vector3; radius: number; distance: number } {
  const center = new Vector3();
  input.points.forEach((point) => center.add(point));
  center.divideScalar(Math.max(1, input.points.length));
  let radius = 0;
  input.points.forEach((point) => {
    radius = Math.max(radius, point.distanceTo(center));
  });
  const vFov = (input.fovDeg * Math.PI) / 180;
  const hFov = 2 * Math.atan(Math.tan(vFov / 2) * Math.max(0.2, input.aspect));
  // 包围球拟合只是初值：图案是纵深长条，球拟合会拉得过远
  // （实测覆盖宽度仅 26%、拉远 22s）。再按投影包围盒迭代收紧
  // 到目标填充率（margin 语义 = 目标 max|NDC|，缺省 0.86）。
  const sphereDistance = (radius * 1.12) / Math.sin(Math.min(vFov, hFov) / 2);
  const direction = input.viewDirection.clone().normalize();
  const targetFill = input.margin !== undefined && input.margin < 1 ? input.margin : 0.86;
  const poseAtDistance = (d: number) => {
    const pos = center.clone().addScaledVector(direction, d);
    if (!input.upHint) {
      return {
        position: pos,
        quaternion: lookRotation(pos, center.clone().sub(pos).normalize()),
      };
    }
    // 相机基：backward=拉远方向，right=upHint×backward，up=backward×right。
    const backward = direction.clone();
    const right = new Vector3().crossVectors(input.upHint, backward);
    if (right.lengthSq() < 1e-12) right.set(1, 0, 0);
    right.normalize();
    const up = new Vector3().crossVectors(backward, right).normalize();
    return {
      position: pos,
      quaternion: new Quaternion()
        .setFromRotationMatrix(new Matrix4().makeBasis(right, up, backward))
        .normalize(),
    };
  };
  const fillAt = (d: number): number => {
    const pose = poseAtDistance(d);
    const coverage = coverageNdc({
      points: input.points,
      position: pose.position,
      quaternion: pose.quaternion,
      fovDeg: input.fovDeg,
      aspect: input.aspect,
    });
    return Math.max(coverage.maxAbsX, coverage.maxAbsY);
  };
  // 填充率随距离单调递减，二分求最小距离使 fill ≤ targetFill。
  let lo = radius * 0.4;
  let hi = sphereDistance;
  for (let iteration = 0; iteration < 28; iteration += 1) {
    const mid = (lo + hi) / 2;
    if (fillAt(mid) <= targetFill) hi = mid;
    else lo = mid;
  }
  const distance = hi;
  const { position, quaternion } = poseAtDistance(distance);
  return {
    position,
    quaternion,
    center,
    radius,
    distance,
  };
}

/**
 * 覆盖判据：把点集投影到给定相机位姿的 NDC，返回包围盒与
 * 「全部在画面内（|x|≤1、|y|≤1 且在相机前方）」结论。
 */
export function coverageNdc(input: {
  points: readonly Vector3[];
  position: Vector3;
  quaternion: Quaternion;
  fovDeg: number;
  aspect: number;
}): {
  allInside: boolean;
  maxAbsX: number;
  maxAbsY: number;
  widthRatio: number;
  heightRatio: number;
} {
  const camera = new PerspectiveCamera(input.fovDeg, input.aspect, 0.1, 2000);
  camera.position.copy(input.position);
  camera.quaternion.copy(input.quaternion);
  camera.updateMatrixWorld();
  let minX = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;
  let allInside = true;
  const probe = new Vector3();
  for (const point of input.points) {
    probe.copy(point).applyMatrix4(camera.matrixWorldInverse);
    if (probe.z > -0.1) allInside = false;
    probe.copy(point).project(camera);
    minX = Math.min(minX, probe.x);
    maxX = Math.max(maxX, probe.x);
    minY = Math.min(minY, probe.y);
    maxY = Math.max(maxY, probe.y);
    if (Math.abs(probe.x) > 1 || Math.abs(probe.y) > 1) allInside = false;
  }
  return {
    allInside,
    maxAbsX: Math.max(Math.abs(minX), Math.abs(maxX)),
    maxAbsY: Math.max(Math.abs(minY), Math.abs(maxY)),
    widthRatio: (maxX - minX) / 2,
    heightRatio: (maxY - minY) / 2,
  };
}

/**
 * G14 终局全景方向（2026-12-29 用户反馈：「最后没有拉起吗，
 * 线角度太小」）。G13 方向取终点星停靠位一侧：图案长轴沿 z
 * 纵深排布，终点在两端时视线与长轴夹角仅 23–26°，等于沿
 * 管子看——横屏覆盖宽比 0.31、全轨被压缩成一条淡斜线。
 *
 * G14 改为数据驱动：PCA 求图案长轴 e1（协方差幂迭代），
 * 观看方向取「垂直于长轴的侧方 + 抬高 42°」，与长轴夹角
 * 约 90°，整环张开；侧别取当前机位所在一侧（少绕行）。
 * 竖屏时 upHint 沿长轴（朝首星一端），星链竖置填满画面，
 * 不再横置拉到 140–175u 只剩一条细带。
 */
export function overviewDirectionFor(input: {
  points: readonly Vector3[];
  currentPosition: Vector3;
  aspect: number;
  /** 长轴定向锚点（首星位置）：竖屏时该端朝上。 */
  anchor?: Vector3;
  /**
   * 视场角（给了才做双侧择优）：图案两侧投影张开程度不同
   * （实测横屏高比 0.49 vs 0.26），选更张开的一侧；当前侧
   * 接近最优（≥85%）时保留当前侧少绕行。
   */
  fovDeg?: number;
}): {
  direction: Vector3;
  upHint: Vector3 | null;
  center: Vector3;
  longAxis: Vector3;
  elevationDeg: number;
  angleToLongAxisDeg: number;
} {
  const center = new Vector3();
  input.points.forEach((point) => center.add(point));
  center.divideScalar(Math.max(1, input.points.length));
  // 协方差矩阵（3x3 对称）+ 幂迭代求主特征向量。
  let cxx = 0; let cxy = 0; let cxz = 0;
  let cyy = 0; let cyz = 0; let czz = 0;
  const delta = new Vector3();
  for (const point of input.points) {
    delta.copy(point).sub(center);
    cxx += delta.x * delta.x; cxy += delta.x * delta.y; cxz += delta.x * delta.z;
    cyy += delta.y * delta.y; cyz += delta.y * delta.z; czz += delta.z * delta.z;
  }
  let axis = new Vector3(0, 0, 1);
  if (cxx > czz && cxx > cyy) axis.set(1, 0, 0);
  else if (cyy > czz) axis.set(0, 1, 0);
  for (let iteration = 0; iteration < 64; iteration += 1) {
    const next = new Vector3(
      cxx * axis.x + cxy * axis.y + cxz * axis.z,
      cxy * axis.x + cyy * axis.y + cyz * axis.z,
      cxz * axis.x + cyz * axis.y + czz * axis.z,
    );
    if (next.lengthSq() < 1e-18) break;
    axis = next.normalize();
  }
  if (input.anchor && axis.dot(delta.copy(input.anchor).sub(center)) < 0) {
    axis.negate();
  }
  const worldUp = new Vector3(0, 1, 0);
  const side = new Vector3().crossVectors(axis, worldUp);
  if (side.lengthSq() < 1e-9) side.crossVectors(axis, new Vector3(1, 0, 0));
  side.normalize();
  const currentSide = delta.copy(input.currentPosition).sub(center).dot(side);
  if (currentSide < 0) side.negate();
  const elevationDeg = input.aspect >= 1 ? 42 : 40;
  const elevation = (elevationDeg * Math.PI) / 180;
  const directionFor = (sideSign: number) => side.clone().multiplyScalar(sideSign * Math.cos(elevation))
    .addScaledVector(worldUp, Math.sin(elevation))
    .normalize();
  let direction = directionFor(1);
  if (input.fovDeg) {
    const score = (dir: Vector3) => {
      const pose = fitOverviewPose({
        points: input.points,
        fovDeg: input.fovDeg!,
        aspect: input.aspect,
        viewDirection: dir,
        margin: 0.88,
        upHint: input.aspect >= 1 ? undefined : axis,
      });
      const cov = coverageNdc({
        points: input.points,
        position: pose.position,
        quaternion: pose.quaternion,
        fovDeg: input.fovDeg!,
        aspect: input.aspect,
      });
      return Math.min(cov.widthRatio, cov.heightRatio);
    };
    const currentScore = score(direction);
    const other = directionFor(-1);
    if (score(other) > currentScore / 0.85) direction = other;
  }
  return {
    direction,
    upHint: input.aspect >= 1 ? null : axis.clone(),
    center,
    longAxis: axis,
    elevationDeg,
    angleToLongAxisDeg: Math.acos(
      Math.min(1, Math.abs(direction.dot(axis))),
    ) * (180 / Math.PI),
  };
}
