import { Quaternion, Vector3 } from 'three';

import { lookRotation } from '../math/vector';

/**
 * G20 完成后直飞（用户 2026-12-31 21:09 CST）：
 * 「完成后，去到对应的节点，这样咱们改一下直接转到对应的
 * 方向角度飞过去」
 *
 * 第一遍仍沿八字线逐星走；旅程完成后（全景/自由探索）点击
 * 任意节点，不再先拉回停靠位、再沿八字线绕过去，而是：
 * - 朝向先平滑转到目标方向（转头权重领先位移权重，边转边飞，
 *   点击瞬间不突然瞄准、也不原地转完才动）；
 * - 位置走一条近直达的三次贝塞尔（控制点沿出发朝向与抵达
 *   视线拉出，弧弦比≈1.0x，不抄进星体、不绕线）；
 * - 抵达停靠构图看星（停靠位与沿线飞行同一 outbound 停靠，
 *   终点视线看星体中心）。
 *
 * 参考（只借思想/公式，零新依赖）：minimum-jerk 五次剖面
 * s(τ)=10τ³−15τ⁴+6τ⁵（Flash & Hogan 1985，freeflight 同源）
 * 给位移权重，端点速度/加速度为零；朝向 slerp 权重取同一
 * 剖面的时间前移版（τ 转头领先），与电影运镜「先转头、
 * 再跟进」的 pan-leading 做法一致。时长由距离/转角反解并
 * 夹在 2.8–6.5s：近短时、远可慢，不等待不冲刺。
 */

export type DirectFlightPlan = {
  duration: number;
  startPosition: Vector3;
  endPosition: Vector3;
  startQuaternion: Quaternion;
  endQuaternion: Quaternion;
  /** 直线弦长（u）。 */
  chordLength: number;
  /** 实际路径长（u，数值积分）。 */
  pathLength: number;
  /** 路径长/弦长：≈1 = 真直达，不绕线。 */
  arcChordRatio: number;
  peakSpeed: number;
  peakOmegaDeg: number;
  /** 全程视线与「指向目标星」夹角最大值（度，采样）。 */
  maxHeadingErrorDeg: number;
  /** 起飞转角（度）：出发朝向到目标方向。 */
  turnDeg: number;
  poseAt: (elapsed: number, position: Vector3, quaternion: Quaternion) => void;
  stateAt: (elapsed: number) => {
    speed: number;
    accel: number;
    angularVelocity: Vector3;
    angularAccel: Vector3;
    progress: number;
    weight: number;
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

export const G20_DIRECT_LIMITS = {
  minDurationSeconds: 2.8,
  maxDurationSeconds: 7.5,
  /** 巡航速度参考（u/s）：时长至少容纳峰值速度不超此量级。 */
  cruiseSpeed: 11,
  /** 转头角速度参考（°/s）。 */
  maxOmegaDeg: 55,
} as const;

/**
 * 规划一次直飞：起点为当前真实位姿，终点为目标星停靠位，
 * 终点视线看星体中心。纯函数，舞台与测试共用同一口径。
 */
export function planDirectFlight(input: {
  startPosition: Vector3;
  startQuaternion: Quaternion;
  /** 目标星世界位置（转头对准与量测用）。 */
  targetStar: Vector3;
  /** 停靠位（与沿线飞行同一构图）。 */
  dockPosition: Vector3;
}): DirectFlightPlan {
  const start = input.startPosition.clone();
  const end = input.dockPosition.clone();
  const startForward = new Vector3(0, 0, -1)
    .applyQuaternion(input.startQuaternion).normalize();
  const dockForward = input.targetStar.clone().sub(end).normalize();
  const endQuaternion = lookRotation(end, dockForward);
  const chord = start.distanceTo(end);
  const toTarget = input.targetStar.clone().sub(start);
  const turnDeg = startForward.angleTo(toTarget.clone().normalize()) * 180 / Math.PI;
  const angle = input.startQuaternion.angleTo(endQuaternion);

  // 空间三次贝塞尔：出发沿当前朝向滑出（不横切），抵达沿
  // 停靠视线反向收线；控制点距离按弦长比例，近直达。
  const control1 = start.clone().addScaledVector(startForward, chord * 0.22);
  const control2 = end.clone().addScaledVector(dockForward, -chord * 0.2);
  const pointAtWeight = (w: number, out: Vector3): Vector3 => {
    const u = 1 - w;
    return out.set(0, 0, 0)
      .addScaledVector(start, u * u * u)
      .addScaledVector(control1, 3 * u * u * w)
      .addScaledVector(control2, 3 * u * w * w)
      .addScaledVector(end, w * w * w);
  };
  const derivAtWeight = (w: number, out: Vector3): Vector3 => {
    const u = 1 - w;
    return out.set(0, 0, 0)
      .addScaledVector(control1.clone().sub(start), 3 * u * u)
      .addScaledVector(control2.clone().sub(control1), 6 * u * w)
      .addScaledVector(end.clone().sub(control2), 3 * w * w);
  };

  // 转头权重领先位移：look τ 映射到 [0,1] 的前移窗口，
  // 出发即开始转、抵达前转完，边转边飞。
  const lookTau = (tau: number) => Math.min(1, Math.max(0, tau * 1.18 - 0.02));
  const lookWeightAt = (tau: number) => minimumJerk(lookTau(tau));

  // 时长反解：距离巡航 + 转角预算，夹在上下限内。
  const duration = Math.min(
    G20_DIRECT_LIMITS.maxDurationSeconds,
    Math.max(
      G20_DIRECT_LIMITS.minDurationSeconds,
      (1.875 * chord) / G20_DIRECT_LIMITS.cruiseSpeed,
      (1.875 * turnDeg) / G20_DIRECT_LIMITS.maxOmegaDeg,
    ),
  );

  // 路径长/峰值/视线误差数值采样（规划期一次）。
  let pathLength = 0;
  let peakSpeed = 0;
  let maxHeadingErrorDeg = 0;
  const probe = new Vector3();
  const previous = pointAtWeight(0, new Vector3());
  const quatProbe = new Quaternion();
  for (let i = 1; i <= 400; i += 1) {
    const tau = i / 400;
    const weight = minimumJerk(tau);
    pointAtWeight(weight, probe);
    pathLength += probe.distanceTo(previous);
    previous.copy(probe);
    const spatial = derivAtWeight(weight, new Vector3()).length();
    peakSpeed = Math.max(peakSpeed, (spatial * minimumJerkDeriv(tau)) / duration);
    const toStarProbe = input.targetStar.clone().sub(probe);
    const lookQuatProbe = toStarProbe.lengthSq() > 1e-9
      ? lookRotation(probe, toStarProbe.normalize())
      : endQuaternion;
    quatProbe.copy(input.startQuaternion).slerp(lookQuatProbe, lookWeightAt(tau));
    const settleProbe = minimumJerk((tau - 0.62) / 0.38);
    if (settleProbe > 0) quatProbe.slerp(endQuaternion, settleProbe);
    const forward = new Vector3(0, 0, -1).applyQuaternion(quatProbe).normalize();
    const toStar = input.targetStar.clone().sub(probe).normalize();
    maxHeadingErrorDeg = Math.max(
      maxHeadingErrorDeg,
      forward.angleTo(toStar) * 180 / Math.PI,
    );
  }
  const peakOmegaDeg = ((angle * 1.875 * 1.18) / duration) * (180 / Math.PI);

  const axis = (() => {
    const dq = endQuaternion.clone()
      .multiply(input.startQuaternion.clone().invert());
    if (dq.w < 0) { dq.x *= -1; dq.y *= -1; dq.z *= -1; dq.w *= -1; }
    const s = Math.sqrt(Math.max(0, 1 - dq.w * dq.w));
    return s > 1e-9
      ? new Vector3(dq.x / s, dq.y / s, dq.z / s)
      : new Vector3(0, 1, 0);
  })();

  return {
    duration,
    startPosition: start.clone(),
    endPosition: end.clone(),
    startQuaternion: input.startQuaternion.clone(),
    endQuaternion: endQuaternion.clone(),
    chordLength: chord,
    pathLength,
    arcChordRatio: chord > 1e-9 ? pathLength / chord : 1,
    peakSpeed,
    peakOmegaDeg,
    maxHeadingErrorDeg,
    turnDeg,
    poseAt: (elapsed, position, quaternion) => {
      const tau = Math.min(1, Math.max(0, elapsed / duration));
      pointAtWeight(minimumJerk(tau), position);
      // 视线先转到目标星方向（边转边飞对准目标），末段再
      // 收敛到停靠构图朝向；全程视线误差因此有界。
      const toStar = input.targetStar.clone().sub(position);
      const lookQuat = toStar.lengthSq() > 1e-9
        ? lookRotation(position, toStar.normalize())
        : endQuaternion;
      quaternion.copy(input.startQuaternion)
        .slerp(lookQuat, lookWeightAt(tau));
      const settle = minimumJerk((tau - 0.62) / 0.38);
      if (settle > 0) quaternion.slerp(endQuaternion, settle);
    },
    stateAt: (elapsed) => {
      const tau = Math.min(1, Math.max(0, elapsed / duration));
      const weight = minimumJerk(tau);
      const spatial = derivAtWeight(weight, new Vector3()).length();
      const speed = (spatial * minimumJerkDeriv(tau)) / duration;
      const accel = tau <= 0 || tau >= 1
        ? 0
        : (spatial * minimumJerkSecond(tau)) / (duration * duration);
      const omega = (angle * minimumJerkDeriv(lookTau(tau)) * 1.18) / duration;
      const alpha = tau <= 0 || tau >= 1
        ? 0
        : (angle * minimumJerkSecond(lookTau(tau)) * 1.18 * 1.18)
          / (duration * duration);
      return {
        speed,
        accel,
        angularVelocity: axis.clone().multiplyScalar(omega),
        angularAccel: axis.clone().multiplyScalar(alpha),
        progress: tau,
        weight,
      };
    },
  };
}
