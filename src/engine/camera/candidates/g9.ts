import { Vector3 } from 'three';
import type { OrbitLeg } from '../../orbit/OrbitPlan';
import { type OrbitSampler } from '../../orbit/OrbitSampler';
import {
  type CandidateInput,
  type CameraPathCandidate,
  clamp01,
  fingerprintPath,
} from './shared';

/** createG9Candidate 构造器（G22 模块化拆分自 CameraPathCandidates.ts，行为不变）。 */
export function createG9Candidate(
  input: CandidateInput,
  sampler: OrbitSampler,
  leg: OrbitLeg,
  startPosition: Vector3,
  arrival: ReturnType<OrbitSampler['arrivalFrame']>,
): CameraPathCandidate {
  const endPosition = arrival ? arrival.position.clone() : sampler.sample(leg, 1).position.clone();
  const targetStar = arrival ? arrival.railPoint.clone() : endPosition.clone();
  const chord = endPosition.clone().sub(startPosition);
  const distance = Math.max(1e-6, chord.length());
  const toEnd = chord.clone().divideScalar(distance);
  const up = new Vector3(0, 1, 0);
  const startForward = input.startForward?.clone().normalize() ?? toEnd.clone();
  const endForward = input.endLookAt
    ? input.endLookAt.clone().sub(endPosition).normalize()
    : targetStar.clone().sub(endPosition).normalize();
  const totalTurn = startForward.angleTo(endForward);
  const fromStar = startPosition.clone().addScaledVector(startForward, 7.2);

  let sideBase = new Vector3().crossVectors(toEnd, up);
  if (sideBase.lengthSq() < 1e-6) sideBase = new Vector3(1, 0, 0);
  sideBase.normalize();

  type ArcOption = {
    bend: Vector3;
    a: number;
    b: number;
    c: number;
    length: number;
    points: Vector3[];
    score: number;
  };

  const SAMPLES = 512;
  const buildArc = (
    sideSign: number,
    bowScale: number,
    tilt: number,
  ): ArcOption | null => {
    // 弯曲方向：弦的侧向 + 抬升倾角，投影到垂直于弦的平面内归一化。
    const bend = sideBase
      .clone()
      .multiplyScalar(sideSign * Math.cos(tilt))
      .addScaledVector(up, Math.sin(tilt));
    bend.addScaledVector(toEnd, -bend.dot(toEnd));
    if (bend.lengthSq() < 1e-9) return null;
    bend.normalize();

    // 端点航向目标：出发/抵达方向在弯曲平面内的投影角，钳制到外圈弧的
    // 合理区间——起飞航向必须朝外圈张开（ψ0>0），进近航向从外圈收回（ψ1<0），
    // 且给最小张开角保证短航段也真正绕外圈而不是贴弦滑行。
    const projectAngle = (direction: Vector3): number =>
      Math.atan2(direction.dot(bend), direction.dot(toEnd));
    const minOpen = Math.min(1.6, 0.30 + totalTurn * 0.16 + Math.max(0, 14 - distance) * 0.075);
    const psi0 = Math.min(
      1.78,
      Math.max(minOpen, Math.min(1.78, projectAngle(startForward))) * bowScale,
    );
    const psi1 = Math.max(
      -1.78,
      Math.min(-minOpen, Math.max(-1.78, projectAngle(endForward))) * bowScale,
    );
    const b = (psi0 - psi1) / 2;
    const mean = (psi0 + psi1) / 2;
    if (b < 0.08) return null;

    const psiAt = (u: number, c: number): number =>
      mean - c + b * Math.cos(Math.PI * u) + c * Math.cos(2 * Math.PI * u);
    const displacement = (c: number): { x: number; y: number } => {
      let x = 0;
      let y = 0;
      const grain = 256;
      for (let index = 0; index <= grain; index += 1) {
        const u = index / grain;
        const weight = index === 0 || index === grain ? 0.5 : 1;
        const psi = psiAt(u, c);
        x += weight * Math.cos(psi);
        y += weight * Math.sin(psi);
      }
      return { x: x / grain, y: y / grain };
    };

    // 闭合求解：找 c 使位移横向分量为零（位移严格沿弦、终点精确落位）。
    let bestC = 0;
    let bestAbsY = Number.POSITIVE_INFINITY;
    let bracket: [number, number] | null = null;
    let previousC = -0.9;
    let previousY = displacement(previousC).y;
    if (Math.abs(previousY) < bestAbsY) {
      bestAbsY = Math.abs(previousY);
      bestC = previousC;
    }
    for (let c = -0.85; c <= 0.9001; c += 0.05) {
      const y = displacement(c).y;
      if (Math.abs(y) < bestAbsY) {
        bestAbsY = Math.abs(y);
        bestC = c;
      }
      if (previousY === 0 || y === 0 || Math.sign(y) !== Math.sign(previousY)) {
        bracket = [previousC, c];
        break;
      }
      previousC = c;
      previousY = y;
    }
    let c = bestC;
    if (bracket) {
      let [low, high] = bracket;
      let lowY = displacement(low).y;
      for (let iteration = 0; iteration < 48; iteration += 1) {
        const mid = (low + high) / 2;
        const midY = displacement(mid).y;
        if (Math.sign(midY) === Math.sign(lowY)) {
          low = mid;
          lowY = midY;
        } else {
          high = mid;
        }
      }
      c = (low + high) / 2;
    }
    const disp = displacement(c);
    if (disp.x < 0.08 || Math.abs(disp.y) > 0.02) return null;
    const length = distance / disp.x;
    const a = mean - c;

    // 位置表：航向积分（梯形），s = L·u 严格弧长参数化。
    const points: Vector3[] = [];
    let integralX = 0;
    let integralY = 0;
    let previousCos = Math.cos(psiAt(0, c));
    let previousSin = Math.sin(psiAt(0, c));
    points.push(startPosition.clone());
    for (let index = 1; index <= SAMPLES; index += 1) {
      const u = index / SAMPLES;
      const psi = psiAt(u, c);
      const cos = Math.cos(psi);
      const sin = Math.sin(psi);
      integralX += ((previousCos + cos) / 2) * (1 / SAMPLES);
      integralY += ((previousSin + sin) / 2) * (1 / SAMPLES);
      previousCos = cos;
      previousSin = sin;
      points.push(
        startPosition
          .clone()
          .addScaledVector(toEnd, length * integralX)
          .addScaledVector(bend, length * integralY),
      );
    }
    points[SAMPLES] = endPosition.clone();

    // 打分：弧长 + 切向总转角 + 端点航向与出发/抵达朝向失配 + 曲率峰值
    // + 离星太近 − 外圈偏移奖励。短航段弧长权重降低：绕大外圈换取
    // 滑行速度与转身摊开，正是「绕外圈不会等待」的几何来源。
    let tangentTurn = 0;
    let peakCurvature = 0;
    let maxOffset = 0;
    let minStarDistance = Number.POSITIVE_INFINITY;
    for (let index = 0; index <= 256; index += 1) {
      const u = index / 256;
      const dPsi =
        -Math.PI * b * Math.sin(Math.PI * u) -
        2 * Math.PI * c * Math.sin(2 * Math.PI * u);
      tangentTurn += Math.abs(dPsi) / 256;
      peakCurvature = Math.max(peakCurvature, Math.abs(dPsi) / length);
      const point = points[Math.round(u * SAMPLES)]!;
      const rel = point.clone().sub(startPosition);
      maxOffset = Math.max(
        maxOffset,
        rel.addScaledVector(toEnd, -rel.dot(toEnd)).length(),
      );
      minStarDistance = Math.min(
        minStarDistance,
        point.distanceTo(targetStar),
        point.distanceTo(fromStar),
      );
    }
    const tangentOf = (psi: number): Vector3 =>
      toEnd.clone().multiplyScalar(Math.cos(psi)).addScaledVector(bend, Math.sin(psi));
    const startMismatch = tangentOf(psi0).angleTo(startForward);
    const endMismatch = tangentOf(psi1).angleTo(endForward);
    const proximityPenalty = Math.max(0, 5.5 - minStarDistance) * 6;
    // 曲率均匀度与偏移平台：抄近道的几何签名是偏移剖面窄峰 + 曲率集中，
    // 直接把这两项写进打分，而不是只调膨出量。
    const meanCurvature = tangentTurn / Math.max(1e-9, length);
    const curvatureUniformityPenalty =
      Math.max(0, peakCurvature / Math.max(1e-9, meanCurvature) - 1.7) * 6 + Math.abs(c) * 4;
    const offsetRatioAt = (u: number): number => {
      const point = points[Math.round(u * SAMPLES)]!;
      const rel = point.clone().sub(startPosition);
      const offset = rel.addScaledVector(toEnd, -rel.dot(toEnd)).length();
      return offset / Math.max(1e-9, maxOffset);
    };
    const plateauPenalty =
      (Math.max(0, 0.55 - offsetRatioAt(0.2)) + Math.max(0, 0.55 - offsetRatioAt(0.8))) * 14;
    const arcWeight = distance < 10 ? 0.2 : distance < 22 ? 0.65 : 1;
    // 滑行长度下限：弧太短时转身只能原地拧（等待感的来源），
    // 短航段宁可绕大外圈把弧长托到能滑行的量级。
    const desiredArc =
      distance < 16
        ? Math.min(10, Math.max(distance * 1.08, 3 + totalTurn * 2.4))
        : distance * 1.05;
    const glideShortfall = Math.max(0, desiredArc - length) * 6;
    const score =
      length * arcWeight +
      tangentTurn * 7 +
      (startMismatch + endMismatch) * 11 +
      Math.max(0, peakCurvature - 0.3) * 55 +
      proximityPenalty +
      curvatureUniformityPenalty +
      plateauPenalty +
      glideShortfall -
      Math.min(maxOffset, 8) * (distance < 14 ? 1.2 : 0.4);
    return { bend, a, b, c, length, points, score };
  };

  const options: ArcOption[] = [];
  for (const sign of [1, -1]) {
    for (const scale of [0.85, 1.1, 1.4]) {
      for (const tilt of [0.18, 0.45]) {
        const option = buildArc(sign, scale, tilt);
        if (option) options.push(option);
      }
    }
  }
  options.sort((x, y) => x.score - y.score);
  const arc = options[0]!;
  const arcLength = arc.length;
  const psiAt = (u: number): number =>
    arc.a + arc.b * Math.cos(Math.PI * u) + arc.c * Math.cos(2 * Math.PI * u);
  const tangentAtU = (u: number, out = new Vector3()): Vector3 => {
    const psi = psiAt(clamp01(u));
    return out
      .copy(toEnd)
      .multiplyScalar(Math.cos(psi))
      .addScaledVector(arc.bend, Math.sin(psi))
      .normalize();
  };
  const positionAtQ = (q: number, out = new Vector3()): Vector3 => {
    const scaled = clamp01(q) * SAMPLES;
    const low = Math.floor(scaled);
    const high = Math.min(SAMPLES, low + 1);
    return out.copy(arc.points[low]!).lerp(arc.points[high]!, scaled - low);
  };

  // —— 变速剖面：曲率限速 + 加速度受限梯形（与 G8 同构，参数更护滑行）——
  const profileSamples = 512;
  const ds = arcLength / profileSamples;
  const curvature = new Float64Array(profileSamples + 1);
  for (let index = 0; index <= profileSamples; index += 1) {
    const u = index / profileSamples;
    const dPsi =
      -Math.PI * arc.b * Math.sin(Math.PI * u) -
      2 * Math.PI * arc.c * Math.sin(2 * Math.PI * u);
    curvature[index] = Math.abs(dPsi) / arcLength;
  }
  const cruiseSpeed = Math.min(15.5, Math.max(11.5, 9.5 + arcLength * 0.12));
  const maxAccel = 14;
  const maxLateralAccel = 18;
  const maxTangentRate = 1.25;
  const speedLimit = new Float64Array(profileSamples + 1);
  for (let index = 0; index <= profileSamples; index += 1) {
    const kappa = Math.max(curvature[index]!, 1e-6);
    speedLimit[index] = Math.max(
      3.2,
      Math.min(cruiseSpeed, Math.sqrt(maxLateralAccel / kappa), maxTangentRate / kappa),
    );
  }
  for (let pass = 0; pass < 2; pass += 1) {
    const source = Float64Array.from(speedLimit);
    for (let index = 0; index <= profileSamples; index += 1) {
      let sum = 0;
      let weightSum = 0;
      for (let offset = -8; offset <= 8; offset += 1) {
        const at = Math.min(profileSamples, Math.max(0, index + offset));
        const weight = 1 - Math.abs(offset) / 9;
        sum += source[at]! * weight;
        weightSum += weight;
      }
      speedLimit[index] = sum / weightSum;
    }
  }
  const speeds = Float64Array.from(speedLimit);
  speeds[0] = 0;
  speeds[profileSamples] = 0;
  for (let index = 1; index <= profileSamples; index += 1) {
    speeds[index] = Math.min(
      speeds[index]!,
      Math.sqrt(speeds[index - 1]! ** 2 + 2 * maxAccel * ds),
    );
  }
  for (let index = profileSamples - 1; index >= 0; index -= 1) {
    speeds[index] = Math.min(
      speeds[index]!,
      Math.sqrt(speeds[index + 1]! ** 2 + 2 * maxAccel * ds),
    );
  }
  const cumulativeTime = new Float64Array(profileSamples + 1);
  for (let index = 1; index <= profileSamples; index += 1) {
    const meanSpeed = Math.max(0.35, (speeds[index - 1]! + speeds[index]!) / 2);
    cumulativeTime[index] = cumulativeTime[index - 1]! + ds / meanSpeed;
  }
  const profileDuration = cumulativeTime[profileSamples]!;
  const positions: number[] = [];
  const times: number[] = [];
  for (let index = 0; index <= profileSamples; index += 1) {
    positions.push(index / profileSamples);
    times.push(cumulativeTime[index]! / profileDuration);
  }
  const timeFractionAt = (q: number): number => {
    const scaled = clamp01(q) * profileSamples;
    const low = Math.floor(scaled);
    const high = Math.min(profileSamples, low + 1);
    return times[low]! + (times[high]! - times[low]!) * (scaled - low);
  };

  // —— 观察方向：出发起持续渐进、角速度余弦调制、滚转绕行对齐 ——
  const RATE_MODULATION = 0.52;
  const RATE_MODULATION_2 = 0.16;
  const slerpAxis = new Vector3().crossVectors(startForward, endForward);
  if (slerpAxis.lengthSq() < 1e-9) slerpAxis.crossVectors(startForward, up);
  if (slerpAxis.lengthSq() < 1e-9) slerpAxis.set(1, 0, 0);
  slerpAxis.normalize();
  const midDirection = startForward.clone().lerp(endForward, 0.5);
  if (midDirection.lengthSq() < 1e-9) midDirection.copy(startForward);
  midDirection.normalize();
  const detourAxisB = new Vector3().crossVectors(slerpAxis, midDirection).normalize();

  const fieldAt = (q: number, detourA: number, detourB: number, out = new Vector3()): Vector3 => {
    const tau = timeFractionAt(clamp01(q));
    // 角速度剖面 1 − a·cos(2πτ) − b·cos(4πτ)（部分摆线运动规律的双谐波版）：
    // 出发以约 0.32 倍均值渐入转动（避免起飞瞬间角加速度尖峰）、
    // 中段峰值约 1.36 倍均值、抵达前回落，全程无某一时刻突然抬头；
    // 角速度/角加速度/jerk 均为解析有界，时长再按实测剖面预算反推。
    const u =
      tau -
      (RATE_MODULATION / (2 * Math.PI)) * Math.sin(2 * Math.PI * tau) -
      (RATE_MODULATION_2 / (4 * Math.PI)) * Math.sin(4 * Math.PI * tau);
    let base: Vector3;
    if (totalTurn < 1e-6) {
      base = startForward.clone();
    } else if (totalTurn > Math.PI - 1e-4) {
      base = startForward.clone().applyAxisAngle(slerpAxis, totalTurn * u);
    } else {
      const sinTotal = Math.sin(totalTurn);
      base = startForward
        .clone()
        .multiplyScalar(Math.sin((1 - u) * totalTurn) / sinTotal)
        .addScaledVector(endForward, Math.sin(u * totalTurn) / sinTotal)
        .normalize();
    }
    // 滚转对齐绕行：sin² 包络，端点值与导数皆为零，不在起飞/抵达瞬间拧头。
    const envelope = Math.sin(Math.PI * clamp01(u)) ** 2;
    if (envelope > 1e-6 && (detourA !== 0 || detourB !== 0)) {
      base
        .addScaledVector(slerpAxis, detourA * envelope)
        .addScaledVector(detourAxisB, detourB * envelope)
        .normalize();
    }
    return out.copy(base);
  };

  const projectedUp = (direction: Vector3): Vector3 => {
    const projected = up.clone().addScaledVector(direction, -up.dot(direction));
    return projected.lengthSq() < 1e-9 ? new Vector3(0, 0, 1) : projected.normalize();
  };
  const desiredEndUp = projectedUp(endForward);
  let bestDetour = { a: 0, b: 0, score: Number.POSITIVE_INFINITY, rollMismatch: 0 };
  for (let a = -0.64; a <= 0.6401; a += 0.16) {
    for (let b = -0.64; b <= 0.6401; b += 0.16) {
      const steps = 96;
      let previous = fieldAt(0, a, b, new Vector3());
      const transportedUp = projectedUp(startForward);
      let turn = 0;
      let peakRate = 0;
      let minY = previous.y;
      let maxY = previous.y;
      for (let index = 1; index <= steps; index += 1) {
        const direction = fieldAt(index / steps, a, b, new Vector3());
        const stepTurn = direction.angleTo(previous);
        turn += stepTurn;
        const deltaTau =
          timeFractionAt(index / steps) - timeFractionAt((index - 1) / steps);
        if (deltaTau > 1e-9) peakRate = Math.max(peakRate, stepTurn / deltaTau);
        minY = Math.min(minY, direction.y);
        maxY = Math.max(maxY, direction.y);
        const axis = new Vector3().crossVectors(previous, direction);
        const angle = previous.angleTo(direction);
        if (axis.lengthSq() > 1e-14 && angle > 1e-9) {
          transportedUp.applyAxisAngle(axis.normalize(), angle);
        }
        transportedUp.addScaledVector(direction, -transportedUp.dot(direction));
        if (transportedUp.lengthSq() > 1e-12) transportedUp.normalize();
        previous = direction;
      }
      const rollMismatch = transportedUp.angleTo(desiredEndUp);
      const verticalPenalty =
        (Math.max(0, -0.82 - minY) + Math.max(0, maxY - 0.92)) * 6;
      // 绕行量过大时方向场速率出现尖峰（实测峰值达均值 2.5 倍，
      // 正是「突然抬头」的来源），峰值速率与绕行量都进打分。
      const ratePenalty = Math.max(0, peakRate - turn * 1.9) * 1.5;
      const score =
        rollMismatch * 2.6 +
        turn * 0.9 +
        verticalPenalty +
        ratePenalty +
        (a * a + b * b) * 0.35;
      if (score < bestDetour.score) bestDetour = { a, b, score, rollMismatch };
    }
  }
  const forwardAt = (q: number, out = new Vector3()): Vector3 =>
    fieldAt(q, bestDetour.a, bestDetour.b, out);

  // 时长预算（效果优先、不凑统一时长）：剖面 / 平均角速度 / 角加速度 /
  // 俯仰速率四者取大。长必须长在滑行上：剖面形状不变、整体等比放慢，
  // 转弯中线速度由曲率限速下限与外圈弧长共同托住。
  let fieldTurn = 0;
  let pitchVariation = 0;
  let peakFieldRate = 0;
  let peakPitchRate = 0;
  let peakFieldAccel = 0;
  let previousRate = 0;
  let previousForward = forwardAt(0, new Vector3());
  let previousPitch = Math.asin(Math.max(-1, Math.min(1, previousForward.y)));
  for (let index = 1; index <= 256; index += 1) {
    const forward = forwardAt(index / 256, new Vector3());
    const stepTurn = forward.angleTo(previousForward);
    fieldTurn += stepTurn;
    const pitch = Math.asin(Math.max(-1, Math.min(1, forward.y)));
    pitchVariation += Math.abs(pitch - previousPitch);
    const deltaTau = timeFractionAt(index / 256) - timeFractionAt((index - 1) / 256);
    if (deltaTau > 1e-9) {
      const rate = stepTurn / deltaTau;
      peakFieldRate = Math.max(peakFieldRate, rate);
      peakPitchRate = Math.max(peakPitchRate, Math.abs(pitch - previousPitch) / deltaTau);
      if (index > 1) {
        peakFieldAccel = Math.max(
          peakFieldAccel,
          Math.abs(rate - previousRate) / deltaTau,
        );
      }
      previousRate = rate;
    }
    previousPitch = pitch;
    previousForward = forward;
  }
  const effectiveTurn = fieldTurn + bestDetour.rollMismatch * 0.6;
  const MEAN_ANGULAR_RATE = 0.42;
  const MAX_ANGULAR_ACCEL = 0.38;
  const MEAN_PITCH_RATE = 0.32;
  // 峰值预算直接按方向场实测速率剖面反推（rad/τ → 秒），
  // 给融合/阻尼留出余量：交付峰值目标 ≤55°/s，方向场峰值先压到 ~45°/s。
  const MAX_PEAK_ANGULAR_RATE = 0.65;
  const MAX_PEAK_PITCH_RATE = 0.52;
  const suggestedDuration = Math.min(
    14,
    Math.max(
      profileDuration,
      effectiveTurn / MEAN_ANGULAR_RATE,
      Math.sqrt((effectiveTurn * 2 * Math.PI * RATE_MODULATION) / MAX_ANGULAR_ACCEL),
      Math.sqrt(peakFieldAccel / MAX_ANGULAR_ACCEL),
      peakFieldRate / MAX_PEAK_ANGULAR_RATE,
      pitchVariation / MEAN_PITCH_RATE,
      peakPitchRate / MAX_PEAK_PITCH_RATE,
      2.4,
    ),
  );
  // 时长被转角预算拉长时，把时间表向匀速压平：均速不变，但两端
  // 不再长时间低于 1u/s（等待感），长航段长在持续滑行上。
  // 观察方向按 τ 设计、经时间表反演，压平不改变转头剖面。
  const stretch = suggestedDuration / Math.max(1e-9, profileDuration);
  const flatten = Math.min(0.55, Math.max(0, (stretch - 1) * 0.55));
  if (flatten > 0) {
    for (let index = 0; index <= profileSamples; index += 1) {
      times[index] = times[index]! * (1 - flatten) + positions[index]! * flatten;
    }
  }
  let peakSpeed = 0;
  for (let index = 1; index <= profileSamples; index += 1) {
    const deltaTau = times[index]! - times[index - 1]!;
    if (deltaTau > 1e-12) {
      peakSpeed = Math.max(
        peakSpeed,
        ((positions[index]! - positions[index - 1]!) * arcLength) /
          (deltaTau * suggestedDuration),
      );
    }
  }

  let railDeviation = 0;
  const scratch = new Vector3();
  for (let index = 0; index <= 512; index += 1) {
    const q = index / 512;
    positionAtQ(q, scratch);
    railDeviation = Math.max(railDeviation, scratch.distanceTo(sampler.sample(leg, q).rail));
  }

  return {
    meta: {
      id: 'G9',
      label: 'G9 全程外圈·边飞边转（实验）',
      pathPolicy: 'clothoid-outer-arc',
      forwardPolicy: 'look-field',
      controlSpacing: 0,
      note: '实验候选（非默认）：航向积分外圈弧全程不抄近道 + 余弦调制角速度边飞边转，时长以效果为准。',
    },
    arcLength,
    maxRailDeviation: railDeviation,
    endpoints: {
      startPosition: startPosition.clone(),
      endPosition: endPosition.clone(),
      startSource: 'caller',
      startTangent: tangentAtU(0),
      endTangent: tangentAtU(1),
      orientationSource: 'controller-fusion',
    },
    curveFingerprint: fingerprintPath(positionAtQ),
    positionAt: positionAtQ,
    forwardAt,
    railAt: (q, out = new Vector3()) => out.copy(sampler.sample(leg, clamp01(q)).rail),
    suggestedDuration,
    speedShapingGain: 0,
    timeTable: { positions, times },
    fusionWindows: { introEnd: 0.08, outroStart: 0.5 },
    peakSpeed,
  } satisfies CameraPathCandidate;
}

/**
 * G10 · 轨道过山车（Lab 实验候选，正式默认仍 G7，G9/G8 保留对照）。
 *
 * 针对鱼玖飞 G9 后的三条反馈：
 * 1. 「那根线能不能一直展示出来」——全局轨道线在 G10 模式下常显
 *    （渲染层 `OrbitRenderer` 双轨线，淡入后恒定亮度，不依赖点击）；
 * 2. 「开始的时候也会突然调动视角」——出发方向场端点钉在当前真实朝向，
 *    并线段从当前位姿连续加速，轨道线淡入不跳变（见舞台/Rig 的配套改动）；
 * 3. 「跨节点也要跟着线走回去，就跟过山车一样跟着轨道走」——飞行路线
 *    是全局轨道（`G10Track`，访问顺序开放链）的一段子弧：跨节点沿轨
 *    顺序经过中间站台，返回沿同一条线走回去，不直奔目标抄近道。
 *
 * 方向规则：按轨道弧长顺序走（目标站台 s 大于当前位置就正向、小于就
 * 反向），不按「最短回环」——轨道是开放链没有回环，端点就是首/末站。
 * 进出站：站台 = 正向停靠位；反向抵达仍落产品自己的镜像停靠位
 * （端点契约不变），最后一段是平滑进站并线，偏离量如实量测报告。
 * 改道：继承当前速度，同向继续滑行；反向先沿轨减速过冲到停车点，
 * 再沿轨加速返回，视角在减速/加速全程平滑转过去，不瞬间调头。
 *
 * 观察方向：看向轨道前方一点（pure-pursuit 式前视弦）+ 方向场扩散
 * 平滑 + 转角率钳制，边飞边转；接近目标时渐进吸引到目标星构图，
 * 端点严格钉在出发/抵达朝向。滚转由求解器平行传输（无 Frenet 扭转），
 * 本轮不叠加 banking（滚转舒适度未验证，克制优先）。
 *
 * 变速：沿轨道弧长曲率限速 `v ≤ min(cruise, √(aLat/κ), ωTangent/κ,
 * ωLook/λ)`（λ = 方向场转角率），加速度受限前后向扫掠，弯道减速、
 * 直道加速，全程移动不等待；时长逐段由剖面积分决定，可长可短。
 */

