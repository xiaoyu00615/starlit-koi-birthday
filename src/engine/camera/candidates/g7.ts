import { Vector3, CubicBezierCurve3, CatmullRomCurve3 } from 'three';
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

/** createG7Candidate 构造器（G22 模块化拆分自 CameraPathCandidates.ts，行为不变）。 */
export function createG7Candidate(
  input: CandidateInput,
  sampler: OrbitSampler,
  leg: OrbitLeg,
  startPosition: Vector3,
  arrival: ReturnType<OrbitSampler['arrivalFrame']>,
): CameraPathCandidate {
  const endPosition = arrival ? arrival.position.clone() : sampler.sample(leg, 1).position.clone();
  const targetStar = arrival ? arrival.railPoint.clone() : endPosition.clone();
  const travelDirection = arrival
    ? arrival.travelDirection.clone().normalize()
    : endPosition.clone().sub(startPosition).normalize();

  const chord = endPosition.clone().sub(startPosition);
  const distance = Math.max(1e-6, chord.length());
  const toEnd = chord.clone().divideScalar(distance);
  const up = new Vector3(0, 1, 0);

  // 起飞方向：出发朝向与「朝向终点」的加权混合。朝向与终点夹角越大，
  // 越不信任出发朝向（避免为了顺着旧朝向先绕一个大圈）；夹角小时
  // 几乎沿当前视线起飞，起飞即连续。
  const startForward = input.startForward?.clone().normalize() ?? toEnd.clone();
  const facing = startForward.dot(toEnd);
  const forwardWeight = Math.min(0.7, Math.max(0, (facing + 0.25) / 1.25) * 0.7);
  const departDirection = toEnd
    .clone()
    .lerp(startForward, forwardWeight)
    .normalize();
  // 进近方向：抵达方向与弦方向夹角过大时向弦方向收敛，避免进近点
  // 落到终点身后造出折返；最终姿态仍由控制器 outro 融合收敛。
  const approachDirection = toEnd
    .clone()
    .lerp(travelDirection, travelDirection.dot(toEnd) > 0.2 ? 0.85 : 0.35)
    .normalize();

  // 横移方向：垂直于弦、指向金轨中点所在的一侧（与星轨呼应但不贴合）。
  const railMid = sampler.sample(leg, 0.5).rail.clone();
  const midPoint = startPosition.clone().lerp(endPosition, 0.5);
  let side = new Vector3().crossVectors(toEnd, up);
  if (side.lengthSq() < 1e-6) side = new Vector3(1, 0, 0);
  side.normalize();
  if (railMid.clone().sub(midPoint).dot(side) < 0) side.negate();

  // 横移/抬升保持克制：第一版用两个弧中点 + 大横移，实测切向 S 形摆动、
  // 前视总转角 200°+。单段三次 Bezier 的切向转向单调得多，弧线感靠
  // 两个手柄的横移/抬升就够了。
  const bow = Math.min(5, distance * 0.1);
  const lift = Math.min(3.5, distance * 0.07);
  // 起飞/进近手柄长度严格按航程缩放：短航段（起终点只差几 u）若还用
  // 固定下限，手柄会比航程还长，曲线必然绕圈（实测反向相邻段绕出 390°）。
  const departLength = Math.min(13, distance * 0.32);
  const approachLength = Math.min(15, distance * 0.34);

  const handleStart = startPosition
    .clone()
    .addScaledVector(departDirection, departLength)
    .addScaledVector(side, bow * 0.4)
    .addScaledVector(up, lift * 0.55);
  const handleEnd = endPosition
    .clone()
    .addScaledVector(approachDirection, -approachLength)
    .addScaledVector(side, bow * 0.4)
    .addScaledVector(up, lift * 0.55 + Math.min(1, distance * 0.02));

  // 抵达侧不一致（直达方向与抵达构图的 travelDirection 近乎相反）时，
  // 单段 Bezier 可能在末段被迫掉头，绕目标星的进近弧则可能绕远路：
  // 全量 42 腿量测显示，固定往金轨中点一侧绕星会让 18 条航段切向
  // 总转角冲到 255–590°（绕星大半圈），这正是残余的「乱飞」来源。
  // 因此不再二选一写死，而是把三条候选曲线都建出来打分选最优：
  // 直达 Bezier、左绕进近弧、右绕进近弧。评分 = 弧长 + 转向惩罚
  // （切向总转角 × 22u/rad）+ 端点切向惩罚（起飞偏离出发朝向、
  // 进近偏离抵达方向各 × 30u/rad）。哪条真实几何更温和就飞哪条，
  // 端点契约三条都严格满足。
  const arrivalMismatch = travelDirection.dot(toEnd) < 0.3 && distance >= 14;
  const orbitRadius = 10.5;
  const arrivalOffsetDirection = endPosition.clone().sub(targetStar).normalize();
  const orbitCurve = (orbitSide: Vector3) => {
    const orbitDiagonal = orbitSide.clone().add(arrivalOffsetDirection).normalize();
    return new CatmullRomCurve3(
      [
        startPosition.clone(),
        handleStart.clone(),
        startPosition
          .clone()
          .lerp(endPosition, 0.45)
          .addScaledVector(orbitSide, bow * 0.7)
          .addScaledVector(up, lift),
        targetStar.clone().addScaledVector(orbitSide, orbitRadius).addScaledVector(up, 1.8),
        targetStar.clone().addScaledVector(orbitDiagonal, orbitRadius).addScaledVector(up, 1.2),
        endPosition
          .clone()
          .addScaledVector(travelDirection, -Math.min(11, distance * 0.22))
          .addScaledVector(up, 0.6),
        endPosition.clone(),
      ],
      false,
      'centripetal',
      0.5,
    );
  };
  const bezierCurve = () =>
    new CubicBezierCurve3(
      startPosition.clone(),
      handleStart.clone(),
      handleEnd.clone(),
      endPosition.clone(),
    );
  const scoreCurve = (candidateCurve: CatmullRomCurve3 | CubicBezierCurve3) => {
    candidateCurve.arcLengthDivisions = 1024;
    candidateCurve.updateArcLengths();
    const candidateTable = buildArcTable(candidateCurve, { cells: 1024 });
    const samples = 360;
    let previousTangent: Vector3 | null = null;
    let tangentTurn = 0;
    let firstTangent: Vector3 | null = null;
    let lastTangent: Vector3 | null = null;
    for (let index = 0; index <= samples; index += 1) {
      const tangent = tangentAtArc(candidateCurve, candidateTable, index / samples, new Vector3());
      if (tangent.lengthSq() < 1e-12) continue;
      tangent.normalize();
      firstTangent ??= tangent.clone();
      lastTangent = tangent.clone();
      if (previousTangent) tangentTurn += tangent.angleTo(previousTangent);
      previousTangent = tangent;
    }
    const startPenalty = firstTangent ? firstTangent.angleTo(startForward) : Math.PI;
    const endPenalty = lastTangent ? lastTangent.angleTo(travelDirection) : Math.PI;
    return {
      curve: candidateCurve,
      score: candidateTable.total + tangentTurn * 22 + (startPenalty + endPenalty) * 30,
    };
  };
  const curveOptions = arrivalMismatch
    ? [bezierCurve(), orbitCurve(side), orbitCurve(side.clone().negate())]
    : [bezierCurve()];
  const curve = curveOptions
    .map(scoreCurve)
    .sort((a, b) => a.score - b.score)[0]!.curve;
  curve.arcLengthDivisions = 2048;
  curve.updateArcLengths();
  const table = buildArcTable(curve, { cells: 4096 });
  const arcLength = table.total;

  const positionAtQ = (q: number, out = new Vector3()): Vector3 =>
    pointAtArc(curve, table, clamp01(q), out);

  let railDeviation = 0;
  const scratch = new Vector3();
  for (let index = 0; index <= 512; index += 1) {
    const q = index / 512;
    positionAtQ(q, scratch);
    railDeviation = Math.max(railDeviation, scratch.distanceTo(sampler.sample(leg, q).rail));
  }

  const lookDistance = Math.min(7, Math.max(2.5, arcLength * 0.18));
  const maxDeviation = (30 * Math.PI) / 180;
  const forwardAt = (q: number, out = new Vector3()): Vector3 => {
    const clamped = clamp01(q);
    const tangent = tangentAtArc(curve, table, clamped, new Vector3());
    const here = positionAtQ(clamped, new Vector3());
    const aheadQ = Math.min(1, clamped + lookDistance / Math.max(1e-6, arcLength));
    const chordAhead = positionAtQ(aheadQ, new Vector3()).sub(here);
    let base = tangent.clone();
    if (chordAhead.lengthSq() > 1e-9) {
      const raw = chordAhead.normalize();
      const theta = raw.angleTo(tangent);
      base = theta <= maxDeviation
        ? raw
        : tangent.clone().lerp(raw, maxDeviation / Math.max(theta, 1e-9)).normalize();
    }
    // 目标吸引：视觉重心从巡航中段起平滑移向目标星，抵达时正好看着它。
    // 窗口拉宽是为了不把转向压在最后三成路程里（实测会形成角速度尖峰）。
    const toTarget = targetStar.clone().sub(here);
    if (toTarget.lengthSq() > 1e-9) {
      const t = Math.min(1, Math.max(0, (clamped - 0.3) / 0.65));
      const weight = t * t * (3 - 2 * t) * 0.75;
      base.lerp(toTarget.normalize(), weight).normalize();
    }
    return out.copy(base);
  };

  // 前视方向场再做一层 q 域低通：原始方向（切向/前视弦/目标吸引三者
  // 混合）在局部仍可能转得比限速快，需求尖峰会变成航向滞后。预采样
  // 256 点做三角窗平均，方向场本身先平滑，控制器只负责执行。
  const fieldSamples: Vector3[] = [];
  const fieldCount = 256;
  const rawField: Vector3[] = [];
  for (let index = 0; index <= fieldCount; index += 1) {
    rawField.push(forwardAt(index / fieldCount, new Vector3()));
  }
  const fieldWindow = 44;
  for (let index = 0; index <= fieldCount; index += 1) {
    const sum = new Vector3();
    for (let offset = -fieldWindow; offset <= fieldWindow; offset += 1) {
      const at = Math.min(fieldCount, Math.max(0, index + offset));
      const weight = 1 - Math.abs(offset) / (fieldWindow + 1);
      sum.addScaledVector(rawField[at]!, weight);
    }
    fieldSamples.push(sum.lengthSq() > 1e-12 ? sum.normalize() : rawField[index]!.clone());
  }
  const smoothedForwardAt = (q: number, out = new Vector3()): Vector3 => {
    const scaled = clamp01(q) * fieldCount;
    const low = Math.floor(scaled);
    const high = Math.min(fieldCount, low + 1);
    return out
      .copy(fieldSamples[low]!)
      .lerp(fieldSamples[high]!, scaled - low)
      .normalize();
  };

  const pathTangentAt = (q: number): Vector3 => {
    const step = 1e-4;
    const clamped = clamp01(q);
    const behind = positionAtQ(Math.max(0, clamped - step), new Vector3());
    const ahead = positionAtQ(Math.min(1, clamped + step), new Vector3());
    const tangent = ahead.sub(behind);
    return tangent.lengthSq() < 1e-18 ? toEnd.clone() : tangent.normalize();
  };

  // 时长按自身弧长：目标均速随航程缓增（长航段巡航更快但不极端），
  // easeInOutCubic 峰值 = 3×均速，约 21–31 u/s。
  // 同时按前视方向场总转角给时长下限：全量 42 腿量测显示，短而
  // 转身多的航段（如 wish→eternity，弧长 7u 但方向场转 103°）只按
  // 弧长定时会让交付角速度整段贴 95°/s 上限。按 24°/s 的平均
  // 转向预算定时，峰值留给曲率降速与融合窗口吸收。
  let fieldTurn = 0;
  for (let index = 1; index < fieldSamples.length; index += 1) {
    fieldTurn += fieldSamples[index]!.angleTo(fieldSamples[index - 1]!);
  }
  const turnDuration = ((fieldTurn * 180) / Math.PI) / 24;
  const meanSpeed = Math.min(11, Math.max(6.2, 6 + arcLength * 0.05));
  const suggestedDuration = Math.min(
    10,
    Math.max(2.6, arcLength / meanSpeed, turnDuration),
  );

  return {
    meta: {
      id: 'G7',
      label: 'G7 电影式独立路径',
      pathPolicy: 'cinematic-spline',
      forwardPolicy: 'look-field',
      controlSpacing: 0,
      note: '不采样金轨：起飞顺出发朝向、弧线横移抬升、进近对齐抵达构图；时长按自身弧长并组装曲率降速。',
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
    forwardAt: smoothedForwardAt,
    railAt: (q, out = new Vector3()) => out.copy(sampler.sample(leg, clamp01(q)).rail),
    suggestedDuration,
    speedShapingGain: 4.5,
  } satisfies CameraPathCandidate;
}


/**
 * G8 · 外圈转弯 + 变速运动（Lab 实验候选，正式默认仍 G7）。
 *
 * 针对鱼玖真机反馈（距离近时像在等、视角有时突然硬移、总时长偏长、
 * 整体太慢）与明确要求（变速运动、转弯在外圈拐）：
 *
 * 1. **外圈路径**：控制点向弦外侧膨出（bow 随航程与总转角放大），
 *    短航段也走一条外圈小弧，把转身摊到移动中完成，不原地拧；
 *    左右两侧 × 两种膨出量打分选优（弧长 + 切向转角 + 端点切向偏离
 *    + 离星太近惩罚），不固定绕一侧。
 * 2. **变速剖面**：速度由距离与曲率决定——巡航速度随弧长缓增，
 *    曲率限速 `v ≤ min(sqrt(aLat/κ), ωTangent/κ)`，加速度受限的
 *    前后向梯形剖面；`suggestedDuration` 是剖面积分，时间表随候选
 *    交给计划层，组装上限贴住建议值，绕开转身预算顶时长。
 * 3. **观察方向**：方向场端点严格钉在出发/抵达朝向，主体按
 *    **时间**均匀转头（slerp 参数 = 时间比例），中段轻微被路径
 *    前方/目标星吸引（偏离上限 35°、权重正弦包络、端点为零）。
 *    融合窗口只做小收尾，旋转不集中在 intro/outro。
 */
