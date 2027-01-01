import { Vector3, CatmullRomCurve3 } from 'three';
import type { OrbitLeg } from '../../orbit/OrbitPlan';
import { type OrbitSampler } from '../../orbit/OrbitSampler';
import { buildArcTable } from '../../orbit/ArcTable';
import { pointAtArc } from '../../orbit/ArcTable';
import { tangentAtArc } from '../../orbit/ArcTable';
import {
  type CandidateInput,
  type CameraPathCandidate,
  clamp01,
  fingerprintPath,
} from './shared';

/** createG8Candidate 构造器（G22 模块化拆分自 CameraPathCandidates.ts，行为不变）。 */
export function createG8Candidate(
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

  // 膨出量：航程越大外圈越宽；总转角越大（短航段大转身）越需要
  // 一条真正的外圈小弧把转身摊开，而不是贴着弦原地拧。
  const bowBase = Math.min(6.5, Math.max(3, distance * 0.085, totalTurn * 1.7));
  const lift = Math.min(4, Math.max(1.2, distance * 0.06));
  const departLength = Math.min(15, Math.max(3, distance * 0.34, totalTurn * 1.5));
  const approachLength = Math.min(15, Math.max(3, distance * 0.34));
  const facing = startForward.dot(toEnd);
  const departDirection = toEnd
    .clone()
    .lerp(startForward, Math.min(0.6, Math.max(0.2, (facing + 1) / 2.5)))
    .normalize();
  const approachDirection = toEnd.clone().lerp(endForward, 0.45).normalize();

  const buildCurve = (sideSign: number, bowScale: number) => {
    const side = sideBase.clone().multiplyScalar(sideSign);
    const bow = bowBase * bowScale;
    const curve = new CatmullRomCurve3(
      [
        startPosition.clone(),
        startPosition
          .clone()
          .addScaledVector(departDirection, departLength * 0.6)
          .addScaledVector(side, bow * 0.15)
          .addScaledVector(up, lift * 0.4),
        startPosition
          .clone()
          .lerp(endPosition, 0.5)
          .addScaledVector(side, bow)
          .addScaledVector(up, lift),
        endPosition
          .clone()
          .addScaledVector(approachDirection, -approachLength * 0.6)
          .addScaledVector(side, bow * 0.15)
          .addScaledVector(up, lift * 0.4),
        endPosition.clone(),
      ],
      false,
      'centripetal',
      0.5,
    );
    curve.arcLengthDivisions = 2048;
    curve.updateArcLengths();
    return curve;
  };

  const scoreCurve = (candidateCurve: CatmullRomCurve3) => {
    const candidateTable = buildArcTable(candidateCurve, { cells: 1024 });
    const samples = 360;
    let previousTangent: Vector3 | null = null;
    let tangentTurn = 0;
    let firstTangent: Vector3 | null = null;
    let lastTangent: Vector3 | null = null;
    let minStarDistance = Number.POSITIVE_INFINITY;
    for (let index = 0; index <= samples; index += 1) {
      const q = index / samples;
      const tangent = tangentAtArc(candidateCurve, candidateTable, q, new Vector3());
      if (tangent.lengthSq() > 1e-12) {
        tangent.normalize();
        firstTangent ??= tangent.clone();
        lastTangent = tangent.clone();
        if (previousTangent) tangentTurn += tangent.angleTo(previousTangent);
        previousTangent = tangent;
      }
      const point = pointAtArc(candidateCurve, candidateTable, q, new Vector3());
      minStarDistance = Math.min(
        minStarDistance,
        point.distanceTo(targetStar),
        point.distanceTo(fromStar),
      );
    }
    const startPenalty = firstTangent ? firstTangent.angleTo(startForward) : Math.PI;
    const endPenalty = lastTangent ? lastTangent.angleTo(endForward) : Math.PI;
    const proximityPenalty = Math.max(0, 5.5 - minStarDistance) * 6;
    return {
      curve: candidateCurve,
      score:
        candidateTable.total +
        tangentTurn * 32 +
        (startPenalty + endPenalty) * 10 +
        proximityPenalty,
    };
  };

  const curve = [1, -1]
    .flatMap((sign) => [0.55, 0.9].map((scale) => buildCurve(sign, scale)))
    .map(scoreCurve)
    .sort((a, b) => a.score - b.score)[0]!.curve;
  const table = buildArcTable(curve, { cells: 4096 });
  const arcLength = table.total;
  const positionAtQ = (q: number, out = new Vector3()): Vector3 =>
    pointAtArc(curve, table, clamp01(q), out);

  // —— 变速剖面：曲率限速 + 加速度受限梯形，前后向各扫一遍 ——
  const profileSamples = 512;
  const ds = arcLength / profileSamples;
  const tangents: Vector3[] = [];
  for (let index = 0; index <= profileSamples; index += 1) {
    tangents.push(tangentAtArc(curve, table, index / profileSamples, new Vector3()).normalize());
  }
  const curvature = new Float64Array(profileSamples + 1);
  for (let index = 0; index <= profileSamples; index += 1) {
    const low = Math.max(0, index - 4);
    const high = Math.min(profileSamples, index + 4);
    curvature[index] =
      tangents[low]!.angleTo(tangents[high]!) / Math.max(1e-9, (high - low) * ds);
  }
  const cruiseSpeed = Math.min(22, Math.max(15, 13 + arcLength * 0.17));
  const maxAccel = 11;
  const maxLateralAccel = 16;
  const maxTangentRate = 0.95;
  const speedLimit = new Float64Array(profileSamples + 1);
  for (let index = 0; index <= profileSamples; index += 1) {
    const kappa = Math.max(curvature[index]!, 1e-6);
    speedLimit[index] = Math.max(
      3.5,
      Math.min(cruiseSpeed, Math.sqrt(maxLateralAccel / kappa), maxTangentRate / kappa),
    );
  }
  // 限速曲线先平滑（±8 采样三角窗 ×2），避免速度剖面出现折角。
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

  // —— 观察方向：端点钉死、按时间均匀转头、中段轻吸引 ——
  //
  // 滚转对齐：交付姿态的 up 由求解器平行传输决定，抵达构图的 up
  // 是世界 up 投影。方向路径选得不好，两者在抵达时差出上百度的
  // 滚转，只能在 outro 融合窗口里集中拧回来（G7 fortune 航段
  // 饱和的根源）。所以在 slerp 主体上加一个正弦包络的侧向绕行，
  // 网格搜索绕行量，模拟平行传输，选抵达滚转失配最小的一组；
  // 端点包络为零，出发/抵达方向严格不变。
  const lookDistance = Math.min(9, Math.max(3, arcLength * 0.15));
  const maxGuideDeviation = (25 * Math.PI) / 180;
  const slerpAxis = new Vector3().crossVectors(startForward, endForward);
  if (slerpAxis.lengthSq() < 1e-9) slerpAxis.crossVectors(startForward, up);
  if (slerpAxis.lengthSq() < 1e-9) slerpAxis.set(1, 0, 0);
  slerpAxis.normalize();
  const midDirection = startForward.clone().lerp(endForward, 0.5);
  if (midDirection.lengthSq() < 1e-9) midDirection.copy(startForward);
  midDirection.normalize();
  const detourAxisB = new Vector3().crossVectors(slerpAxis, midDirection).normalize();

  const baseDirectionAt = (u: number, detourA: number, detourB: number): Vector3 => {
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
    const envelope = Math.sin(Math.PI * clamp01(u));
    if (envelope > 1e-6 && (detourA !== 0 || detourB !== 0)) {
      base
        .addScaledVector(slerpAxis, detourA * envelope)
        .addScaledVector(detourAxisB, detourB * envelope)
        .normalize();
    }
    return base;
  };

  const fieldAt = (q: number, detourA: number, detourB: number, out = new Vector3()): Vector3 => {
    const clamped = clamp01(q);
    const base = baseDirectionAt(Math.pow(timeFractionAt(clamped), 1.2), detourA, detourB);
    const weight = 0.18 * Math.sin(Math.PI * clamped);
    if (weight > 1e-6) {
      const here = positionAtQ(clamped, new Vector3());
      const ahead = positionAtQ(
        Math.min(1, clamped + lookDistance / Math.max(1e-6, arcLength)),
        new Vector3(),
      );
      const guide = ahead.sub(here);
      const toTarget = targetStar.clone().sub(here);
      if (guide.lengthSq() > 1e-9 && toTarget.lengthSq() > 1e-9) {
        guide.normalize().multiplyScalar(0.6).addScaledVector(toTarget.normalize(), 0.4).normalize();
        const theta = guide.angleTo(base);
        const capped =
          theta <= maxGuideDeviation
            ? guide
            : base.clone().lerp(guide, maxGuideDeviation / Math.max(theta, 1e-9)).normalize();
        base.lerp(capped, weight).normalize();
      }
    }
    return out.copy(base);
  };

  const projectedUp = (direction: Vector3): Vector3 => {
    const projected = up.clone().addScaledVector(direction, -up.dot(direction));
    return projected.lengthSq() < 1e-9 ? new Vector3(0, 0, 1) : projected.normalize();
  };
  const desiredEndUp = projectedUp(endForward);
  let bestDetour = { a: 0, b: 0, score: Number.POSITIVE_INFINITY, rollMismatch: 0 };
  for (const a of [-0.7, -0.35, 0, 0.35, 0.7]) {
    for (const b of [-0.7, -0.35, 0, 0.35, 0.7]) {
      const steps = 96;
      let previous = fieldAt(0, a, b, new Vector3());
      const transportedUp = projectedUp(startForward);
      let turn = 0;
      let minY = previous.y;
      for (let index = 1; index <= steps; index += 1) {
        const direction = fieldAt(index / steps, a, b, new Vector3());
        turn += direction.angleTo(previous);
        minY = Math.min(minY, direction.y);
        const axis = new Vector3().crossVectors(previous, direction);
        const angle = previous.angleTo(direction);
        if (axis.lengthSq() > 1e-14 && angle > 1e-9) {
          transportedUp.applyAxisAngle(axis.normalize(), angle);
        }
        // 正交化（与求解器 orthonormalizeUp 同义）
        transportedUp.addScaledVector(direction, -transportedUp.dot(direction));
        if (transportedUp.lengthSq() > 1e-12) transportedUp.normalize();
        previous = direction;
      }
      const rollMismatch = transportedUp.angleTo(desiredEndUp);
      const verticalPenalty = Math.max(0, -0.82 - minY) * 6;
      const score = rollMismatch * 2.2 + turn * 0.55 + verticalPenalty;
      if (score < bestDetour.score) bestDetour = { a, b, score, rollMismatch };
    }
  }
  const forwardAt = (q: number, out = new Vector3()): Vector3 =>
    fieldAt(q, bestDetour.a, bestDetour.b, out);

  // 时长 = 剖面积分；若方向场总转角按目标平均角速度需要更久，
  // 整体等比放慢剖面（时间表形状不变），不靠计划层预算顶。
  let fieldTurn = 0;
  let previousForward = forwardAt(0, new Vector3());
  for (let index = 1; index <= 256; index += 1) {
    const forward = forwardAt(index / 256, new Vector3());
    fieldTurn += forward.angleTo(previousForward);
    previousForward = forward;
  }
  // 平均角速度预算含滚转修正量：交付总转角 ≈ 方向场转角 + 滚转失配，
  // 融合全程分布后峰值约为均值的 1.3–1.7 倍，故均值压到 ~46°/s。
  const targetMeanAngularRate = 0.64;
  const minDuration = Math.min(2.6, Math.max(2.0, 1.9 + arcLength * 0.01));
  const suggestedDuration = Math.min(
    8,
    Math.max(
      profileDuration,
      (fieldTurn + bestDetour.rollMismatch * 0.5) / targetMeanAngularRate,
      minDuration,
    ),
  );
  const peakSpeed =
    Math.max(...speeds) * (profileDuration / Math.max(1e-9, suggestedDuration));

  let railDeviation = 0;
  const scratch = new Vector3();
  for (let index = 0; index <= 512; index += 1) {
    const q = index / 512;
    positionAtQ(q, scratch);
    railDeviation = Math.max(railDeviation, scratch.distanceTo(sampler.sample(leg, q).rail));
  }

  const pathTangentAt = (q: number): Vector3 => {
    const step = 1e-4;
    const clamped = clamp01(q);
    const behind = positionAtQ(Math.max(0, clamped - step), new Vector3());
    const ahead = positionAtQ(Math.min(1, clamped + step), new Vector3());
    const tangent = ahead.sub(behind);
    return tangent.lengthSq() < 1e-18 ? toEnd.clone() : tangent.normalize();
  };

  return {
    meta: {
      id: 'G8',
      label: 'G8 外圈变速（实验）',
      pathPolicy: 'outer-arc-variable-speed',
      forwardPolicy: 'look-field',
      controlSpacing: 0,
      note: '实验候选（非默认）：外圈大半径转弯 + 距离/曲率变速剖面 + 方向场端点对齐、按时间均匀转头。',
    },
    arcLength,
    maxRailDeviation: railDeviation,
    endpoints: {
      startPosition: startPosition.clone(),
      endPosition: endPosition.clone(),
      startSource: 'caller',
      startTangent: pathTangentAt(0),
      endTangent: pathTangentAt(1),
      orientationSource: 'controller-fusion',
    },
    curveFingerprint: fingerprintPath(positionAtQ),
    positionAt: positionAtQ,
    forwardAt,
    railAt: (q, out = new Vector3()) => out.copy(sampler.sample(leg, clamp01(q)).rail),
    suggestedDuration,
    speedShapingGain: 0,
    timeTable: { positions, times },
    fusionWindows: { introEnd: 0.25, outroStart: 0.35 },
    peakSpeed,
  } satisfies CameraPathCandidate;
}

/**
 * G9 · 全程外圈弧 + 边飞边转（Lab 实验候选，正式默认仍 G7，G8 v1 保留对照）。
 *
 * 针对鱼玖飞 G8 v1 后的三条反馈：
 * 1. 「转弯后抄近道不对，要绕外圈」——v1 是中点膨出的 Catmull-Rom，
 *    偏移剖面窄峰：20% 弧长处偏移只有峰值的 ~45%（中位），转弯后切回弦线；
 *    曲率峰均比中位 3.2、10% 窗口转角比 2.9，转弯集中在局部。
 *    G9 路径改为**航向积分构造**（clothoid 式）：在弯曲平面内航向角
 *    `ψ(u) = a + b·cos(πu) + c·cos(2πu)`，曲率 `κ = |ψ'|/L` 是正弦形分布
 *    （两端为零、中段峰值仅为均值的 ~π/2 倍），切向转角随弧长均匀摊开；
 *    偏移剖面宽平台，全程留在外圈，不存在「先绕后切」。端点航向由
 *    出发/抵达方向在弯曲平面内的投影决定（钳制后），闭合条件
 *    （位移严格沿弦）用一维求解 c 满足；左右两侧 × 膨出量 × 平面倾角打分选优。
 *    因为航向是单位向量，弧长 s = L·u 严格成立，位置表即弧长表。
 * 2. 「突然抬头看下一个节点 / 边飞边转动视角」——v1 方向场 slerp 参数
 *    `τ^1.2` 起转慢、后段追赶，又有中段 guide 吸引与末段 settle 混向叠加，
 *    滚转绕行量过大时方向场速率峰值达均值 2.5 倍。G9 观察方向从出发起
 *    持续渐进：slerp 参数为双谐波部分摆线剖面
 *    `u(τ) = τ − (0.52/2π)·sin(2πτ) − (0.16/4π)·sin(4πτ)`，角速度剖面
 *    出发约 0.32 倍均值渐入、中段峰值约 1.36 倍、抵达前回落，
 *    角加速度与 jerk 全程解析有界；去掉 guide 吸引，滚转绕行包络改 sin²
 *    （端点导数为零）且搜索带峰值速率惩罚。
 * 3. 「不要求每个节点同一时间，把效果做好」——时长不再压向统一目标：
 *    取速度剖面积分与平均/峰值角速度、角加速度、俯仰速率预算最大值
 *    （峰值预算按方向场实测速率剖面反推）；时长被拉长时时间表向匀速
 *    压平，长航段长在持续滑行上，转弯中线速度不塌陷、不等待。
 */
