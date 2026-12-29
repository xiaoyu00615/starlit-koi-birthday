import { Vector3 } from 'three';

import { CAMERA_TUNING, type CameraTuning } from '../camera/CameraConfig';

import type { OrbitPlan } from './OrbitPlan';

/**
 * G10 · 轨道过山车：一条贯穿七颗星辰**访问顺序**的平滑外圈轨道（实验候选）。
 *
 * ## 为什么需要一条「全局轨道」，而不是每段现画一条弧
 *
 * G7/G8/G9 都是**逐航段**构造路径：跨节点时镜头直奔目标（抄近道），
 * 返回时又现画一条新弧，用户看到的「线」也只在点击下一颗后才高亮。
 * 鱼玖的反馈是过山车式体验：线一直展示、跨节点沿线经过中间节点、
 * 返回沿线走回去。因此 G10 先建一条**与航段无关的全局轨道**，
 * 之后任何一次飞行都只是这条轨道上的一段子弧（加进出站并线段）。
 *
 * ## 轨道构造（复用 G9 成果，不另起炉灶）
 *
 * - **站台**：每颗星的正向停靠位 `plan.stances[i].position`（产品自己的
 *   抵达构图位置），按访问顺序（`plan.anchors`）排列。轨道是**开放链**，
 *   不是闭环：首站是启程星、末站是访问顺序的最后一颗，端点不回环——
 *   回环会让「返回」变成绕一大圈，与「沿线走回去」相悖。
 * - **相邻段**：G9 的航向积分外圈弧（clothoid 家族）：弯曲平面内航向角
 *   `ψ(u) = a + b·cos(πu) + c·cos(2πu)`，曲率正弦形分布、两端为零，
 *   位置是航向的积分，弧长 `s = L·u` 严格成立。端点航向目标取站台
 *   观察方向（停靠位 → 星辰），与 G9 同口径。
 * - **站台切向连续**：逐段独立选弧时，相邻段在站台的切向失配可达
 *   100°+（折返站台），画出来的线会在站台出现折角。所以六段的弧选项
 *   用动态规划联合选择：总代价 = 各段自身代价（弧长 / 总转角 / 端点
 *   航向失配 / 曲率峰值 / 离星太近 / 偏移平台）+ 站台切向失配惩罚。
 * - **座位偏移（可见线）**：摄像机中心线在轨道上，可见的双轨线在
 *   座位下方——沿轨道做平行传输（rotation-minimizing frame，
 *   Bishop 1975 / Klok 1986：法向只做最小弧搬运、不绕切向扭转，
 *   避免 Frenet 标架在拐点翻转），双轨 = 中心线 − up·1.15 ± side·0.28。
 *   摄像机到可见线的距离恒为 √(1.15² + 0.28²) ≈ 1.18u（主轨段），
 *   这是「紧贴轨道的固定座位偏移」，不是脱线。
 *
 * 金色星轨与七星位置一个点都不动：本模块只读 `plan`，不写回。
 */

export type G10TrackStation = {
  id: string;
  index: number;
  /** 站台位置 = 该星正向停靠位（轨道中心线穿过它）。 */
  position: Vector3;
  /** 星辰位置。 */
  star: Vector3;
  /** 站台观察方向（停靠位 → 星辰，单位向量）。 */
  lookDirection: Vector3;
  /** 轨道在站台的切向（沿访问顺序增大方向，单位向量）。 */
  tangent: Vector3;
  /** 站台在轨道上的弧长坐标。 */
  s: number;
};

export type G10Track = {
  stations: readonly G10TrackStation[];
  /** 中心线采样点（等弧长近似，间距 ≈ totalLength / (n-1)）。 */
  points: readonly Vector3[];
  tangents: readonly Vector3[];
  /** 平行传输 up（座位偏移方向的来源）。 */
  ups: readonly Vector3[];
  /** 每采样点的累计弧长。 */
  cumulative: readonly number[];
  totalLength: number;
  /** 相邻站台之间的轨道弧长（6 段）。 */
  segmentLengths: readonly number[];
  /** 可见双轨线采样点（左 / 右轨，座位下方）。 */
  railLeft: readonly Vector3[];
  railRight: readonly Vector3[];
  /** 座位高度 / 半轨距（世界单位）。 */
  seatHeight: number;
  railHalfGauge: number;
  /** 站台切向失配最大值（度）：相邻段在站台的切向夹角。 */
  maxStationTangentMismatchDeg: number;
  /** 轨道中心线到任意星辰的最小距离（世界单位）。 */
  minStarClearance: number;
  /** 曲率峰值（1/u）与峰均比。 */
  peakCurvature: number;
  curvaturePeakMean: number;
  pointAt: (s: number, out?: Vector3) => Vector3;
  tangentAt: (s: number, out?: Vector3) => Vector3;
  curvatureAt: (s: number) => number;
  /** 把任意点投影到轨道中心线：返回弧长坐标与距离。 */
  project: (position: Vector3) => { s: number; distance: number; point: Vector3 };
};

export const G10_SEAT_HEIGHT = 1.15;
export const G10_RAIL_HALF_GAUGE = 0.28;

const SEGMENT_SAMPLES = 256;
const UP = new Vector3(0, 1, 0);

function clamp(value: number, low: number, high: number): number {
  return Math.min(high, Math.max(low, value));
}

type ArcOption = {
  points: Vector3[];
  length: number;
  startTangent: Vector3;
  endTangent: Vector3;
  score: number;
};

/**
 * 一段站台到站台的外圈弧（G9 航向积分构造，参数为轨道联合选弧调过）。
 *
 * 与 G9 的差别只在打分：轨道弧的端点航向失配权重更高（站台切向连续
 * 的一半靠它），离星惩罚对**全部七颗星**生效（轨道会路过别的星附近，
 * 不能只避开起终点两颗），膨出选项更宽（折返站台需要更大的外圈）。
 */
function buildArcOptions(
  start: Vector3,
  end: Vector3,
  startForward: Vector3,
  endForward: Vector3,
  stars: readonly Vector3[],
): ArcOption[] {
  const chord = end.clone().sub(start);
  const distance = Math.max(1e-6, chord.length());
  const toEnd = chord.clone().divideScalar(distance);
  const totalTurn = startForward.angleTo(endForward);

  let sideBase = new Vector3().crossVectors(toEnd, UP);
  if (sideBase.lengthSq() < 1e-6) sideBase = new Vector3(1, 0, 0);
  sideBase.normalize();

  const buildArc = (sideSign: number, bowScale: number, tilt: number): ArcOption | null => {
    const bend = sideBase
      .clone()
      .multiplyScalar(sideSign * Math.cos(tilt))
      .addScaledVector(UP, Math.sin(tilt));
    bend.addScaledVector(toEnd, -bend.dot(toEnd));
    if (bend.lengthSq() < 1e-9) return null;
    bend.normalize();

    const projectAngle = (direction: Vector3): number =>
      Math.atan2(direction.dot(bend), direction.dot(toEnd));
    const minOpen = Math.min(
      1.6,
      0.3 + totalTurn * 0.16 + Math.max(0, 14 - distance) * 0.075,
    );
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
      const grain = 128;
      for (let index = 0; index <= grain; index += 1) {
        const u = index / grain;
        const weight = index === 0 || index === grain ? 0.5 : 1;
        const psi = psiAt(u, c);
        x += weight * Math.cos(psi);
        y += weight * Math.sin(psi);
      }
      return { x: x / grain, y: y / grain };
    };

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
      for (let iteration = 0; iteration < 40; iteration += 1) {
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

    const points: Vector3[] = [];
    let integralX = 0;
    let integralY = 0;
    let previousCos = Math.cos(psiAt(0, c));
    let previousSin = Math.sin(psiAt(0, c));
    points.push(start.clone());
    for (let index = 1; index <= SEGMENT_SAMPLES; index += 1) {
      const u = index / SEGMENT_SAMPLES;
      const psi = psiAt(u, c);
      const cos = Math.cos(psi);
      const sin = Math.sin(psi);
      integralX += ((previousCos + cos) / 2) * (1 / SEGMENT_SAMPLES);
      integralY += ((previousSin + sin) / 2) * (1 / SEGMENT_SAMPLES);
      previousCos = cos;
      previousSin = sin;
      points.push(
        start
          .clone()
          .addScaledVector(toEnd, length * integralX)
          .addScaledVector(bend, length * integralY),
      );
    }
    points[SEGMENT_SAMPLES] = end.clone();

    let tangentTurn = 0;
    let peakCurvature = 0;
    let maxOffset = 0;
    let minStarDistance = Number.POSITIVE_INFINITY;
    for (let index = 0; index <= 128; index += 1) {
      const u = index / 128;
      const dPsi =
        -Math.PI * b * Math.sin(Math.PI * u) -
        2 * Math.PI * c * Math.sin(2 * Math.PI * u);
      tangentTurn += Math.abs(dPsi) / 128;
      peakCurvature = Math.max(peakCurvature, Math.abs(dPsi) / length);
      const point = points[Math.round(u * SEGMENT_SAMPLES)]!;
      const rel = point.clone().sub(start);
      maxOffset = Math.max(maxOffset, rel.addScaledVector(toEnd, -rel.dot(toEnd)).length());
      for (const star of stars) {
        minStarDistance = Math.min(minStarDistance, point.distanceTo(star));
      }
    }
    const tangentOf = (psi: number): Vector3 =>
      toEnd.clone().multiplyScalar(Math.cos(psi)).addScaledVector(bend, Math.sin(psi));
    const startTangent = tangentOf(psi0);
    const endTangent = tangentOf(psi1);
    const startMismatch = startTangent.angleTo(startForward);
    const endMismatch = endTangent.angleTo(endForward);
    const proximityPenalty = Math.max(0, 4.2 - minStarDistance) * 9;
    const meanCurvature = tangentTurn / Math.max(1e-9, length);
    const curvatureUniformityPenalty =
      Math.max(0, peakCurvature / Math.max(1e-9, meanCurvature) - 1.7) * 6 +
      Math.abs(c) * 4;
    const offsetRatioAt = (u: number): number => {
      const point = points[Math.round(u * SEGMENT_SAMPLES)]!;
      const rel = point.clone().sub(start);
      const offset = rel.addScaledVector(toEnd, -rel.dot(toEnd)).length();
      return offset / Math.max(1e-9, maxOffset);
    };
    const plateauPenalty =
      (Math.max(0, 0.55 - offsetRatioAt(0.2)) + Math.max(0, 0.55 - offsetRatioAt(0.8))) * 14;
    const arcWeight = distance < 10 ? 0.2 : distance < 22 ? 0.65 : 1;
    const desiredArc =
      distance < 16
        ? Math.min(10, Math.max(distance * 1.08, 3 + totalTurn * 2.4))
        : distance * 1.05;
    const glideShortfall = Math.max(0, desiredArc - length) * 6;
    const score =
      length * arcWeight +
      tangentTurn * 6 +
      (startMismatch + endMismatch) * 26 +
      Math.max(0, peakCurvature - 0.22) * 70 +
      proximityPenalty +
      curvatureUniformityPenalty +
      plateauPenalty +
      glideShortfall -
      Math.min(maxOffset, 8) * (distance < 14 ? 1.2 : 0.4);
    return { points, length, startTangent, endTangent, score };
  };

  const options: ArcOption[] = [];
  for (const sign of [1, -1]) {
    for (const scale of [0.8, 1.05, 1.35, 1.7]) {
      for (const tilt of [-0.2, 0.12, 0.42]) {
        const option = buildArc(sign, scale, tilt);
        if (option) options.push(option);
      }
    }
  }
  options.sort((x, y) => x.score - y.score);
  // DP 只需要每段最有竞争力的若干选项；保留多样性（不同侧向/膨出）。
  return options.slice(0, 14);
}

const trackCache = new WeakMap<OrbitPlan, Map<CameraTuning, G10Track>>();

/**
 * 建（或取缓存的）G10 全局轨道。同一 plan + tuning 只建一次：
 * 场景画线与候选飞行读的是同一条轨道，不存在两份几何。
 */
export function createG10Track(
  plan: OrbitPlan,
  tuning: CameraTuning = CAMERA_TUNING,
): G10Track {
  let byTuning = trackCache.get(plan);
  if (!byTuning) {
    byTuning = new Map();
    trackCache.set(plan, byTuning);
  }
  const cached = byTuning.get(tuning);
  if (cached) return cached;
  const track = buildG10Track(plan);
  byTuning.set(tuning, track);
  return track;
}

function buildG10Track(plan: OrbitPlan): G10Track {
  const anchors = plan.anchors;
  const stationsBase = anchors.map((anchor, index) => {
    const stance = plan.stances.get(anchor.id)!;
    const star = stance.lookAt.clone();
    const position = stance.position.clone();
    const lookDirection = star.clone().sub(position).normalize();
    return { id: anchor.id, index, position, star, lookDirection };
  });
  const stars = stationsBase.map((station) => station.star);

  // —— 每段弧选项 + DP 联合选弧（站台切向连续惩罚）——
  const segmentOptions: ArcOption[][] = [];
  for (let index = 0; index < stationsBase.length - 1; index += 1) {
    const from = stationsBase[index]!;
    const to = stationsBase[index + 1]!;
    segmentOptions.push(
      buildArcOptions(from.position, to.position, from.lookDirection, to.lookDirection, stars),
    );
  }

  const CONTINUITY_WEIGHT = 160;
  const segmentCount = segmentOptions.length;
  // dp[segment][option] = 最小总代价；parent 回溯选择。
  const dp: number[][] = segmentOptions.map((options) => options.map(() => Number.POSITIVE_INFINITY));
  const parent: number[][] = segmentOptions.map((options) => options.map(() => -1));
  segmentOptions[0]!.forEach((option, optionIndex) => {
    dp[0]![optionIndex] = option.score;
  });
  for (let segment = 1; segment < segmentCount; segment += 1) {
    segmentOptions[segment]!.forEach((option, optionIndex) => {
      segmentOptions[segment - 1]!.forEach((previous, previousIndex) => {
        const mismatch = previous.endTangent.angleTo(option.startTangent);
        const cost = dp[segment - 1]![previousIndex]! + mismatch * CONTINUITY_WEIGHT + option.score;
        if (cost < dp[segment]![optionIndex]!) {
          dp[segment]![optionIndex] = cost;
          parent[segment]![optionIndex] = previousIndex;
        }
      });
    });
  }
  const chosen: ArcOption[] = new Array(segmentCount);
  let bestLast = 0;
  dp[segmentCount - 1]!.forEach((cost, optionIndex) => {
    if (cost < dp[segmentCount - 1]![bestLast]!) bestLast = optionIndex;
  });
  for (let segment = segmentCount - 1; segment >= 0; segment -= 1) {
    chosen[segment] = segmentOptions[segment]![bestLast]!;
    bestLast = parent[segment]![bestLast]!;
  }

  let maxStationTangentMismatchDeg = 0;
  for (let segment = 1; segment < segmentCount; segment += 1) {
    const mismatch =
      (chosen[segment - 1]!.endTangent.angleTo(chosen[segment]!.startTangent) * 180) / Math.PI;
    maxStationTangentMismatchDeg = Math.max(maxStationTangentMismatchDeg, mismatch);
  }

  // —— 拼接中心线 → 等弧长重采样 → 站台圆角平滑 ——
  const rawPoints: Vector3[] = [];
  const analyticStationS: number[] = [0];
  let analyticLength = 0;
  chosen.forEach((arc, segment) => {
    arc.points.forEach((point, pointIndex) => {
      if (segment > 0 && pointIndex === 0) return;
      rawPoints.push(point.clone());
    });
    analyticLength += arc.length;
    analyticStationS.push(analyticLength);
  });
  const rawCumulative: number[] = [0];
  for (let index = 1; index < rawPoints.length; index += 1) {
    rawCumulative.push(
      rawCumulative[index - 1]! + rawPoints[index]!.distanceTo(rawPoints[index - 1]!),
    );
  }
  const rawTotal = rawCumulative[rawCumulative.length - 1]!;
  const DS = 0.12;
  const sampleCount = Math.max(2, Math.round(rawTotal / DS));
  const points: Vector3[] = [];
  {
    let cursor = 0;
    for (let index = 0; index <= sampleCount; index += 1) {
      const target = (index / sampleCount) * rawTotal;
      while (cursor < rawCumulative.length - 2 && rawCumulative[cursor + 1]! < target) {
        cursor += 1;
      }
      const span = rawCumulative[cursor + 1]! - rawCumulative[cursor]!;
      const local = span > 1e-12 ? (target - rawCumulative[cursor]!) / span : 0;
      points.push(rawPoints[cursor]!.clone().lerp(rawPoints[cursor + 1]!, local));
    }
  }
  const stationIndices = analyticStationS.map((s) =>
    Math.min(sampleCount, Math.max(0, Math.round((s / analyticLength) * sampleCount))),
  );
  // 站台圆角：高斯核平滑（σ≈1.9u）把拼接折角摊到站台前后数个世界单位，
  // 曲率峰值随之下降；平滑挪动的站台点用余弦窗位移回补，站台严格不变。
  {
    const radius = 48;
    const sigma = 16;
    const weights: number[] = [];
    let weightSum = 0;
    for (let offset = -radius; offset <= radius; offset += 1) {
      const weight = Math.exp(-(offset * offset) / (2 * sigma * sigma));
      weights.push(weight);
      weightSum += weight;
    }
    const original = points.map((point) => point.clone());
    for (let index = 0; index < points.length; index += 1) {
      const sum = new Vector3();
      for (let offset = -radius; offset <= radius; offset += 1) {
        const at = Math.min(points.length - 1, Math.max(0, index + offset));
        sum.addScaledVector(original[at]!, weights[offset + radius]! / weightSum);
      }
      points[index]!.copy(sum);
    }
    const blendRadius = 60;
    stationIndices.forEach((stationIndex, stationOrder) => {
      const displacement = stationsBase[stationOrder]!.position
        .clone()
        .sub(points[stationIndex]!);
      for (let offset = -blendRadius; offset <= blendRadius; offset += 1) {
        const at = stationIndex + offset;
        if (at < 0 || at >= points.length) continue;
        const window = Math.cos((offset / blendRadius) * (Math.PI / 2)) ** 2;
        points[at]!.addScaledVector(displacement, window);
      }
    });
  }

  const cumulative: number[] = [0];
  for (let index = 1; index < points.length; index += 1) {
    cumulative.push(cumulative[index - 1]! + points[index]!.distanceTo(points[index - 1]!));
  }
  const totalLength = cumulative[cumulative.length - 1]!;
  const stationS = stationIndices.map((index) => cumulative[index]!);
  const segmentLengths: number[] = [];
  for (let segment = 0; segment < segmentCount; segment += 1) {
    segmentLengths.push(stationS[segment + 1]! - stationS[segment]!);
  }

  const tangents: Vector3[] = points.map((_, index) => {
    const low = points[Math.max(0, index - 2)]!;
    const high = points[Math.min(points.length - 1, index + 2)]!;
    const tangent = high.clone().sub(low);
    return tangent.lengthSq() < 1e-18 ? new Vector3(0, 0, -1) : tangent.normalize();
  });

  // —— 平行传输 up（rotation-minimizing frame）——
  const ups: Vector3[] = [];
  {
    let up = UP.clone().addScaledVector(tangents[0]!, -UP.dot(tangents[0]!));
    if (up.lengthSq() < 1e-9) up = new Vector3(0, 0, 1);
    up.normalize();
    ups.push(up.clone());
    for (let index = 1; index < points.length; index += 1) {
      const previous = tangents[index - 1]!;
      const current = tangents[index]!;
      const axis = new Vector3().crossVectors(previous, current);
      const angle = previous.angleTo(current);
      if (axis.lengthSq() > 1e-14 && angle > 1e-9) {
        up.applyAxisAngle(axis.normalize(), angle);
      }
      up.addScaledVector(current, -up.dot(current));
      if (up.lengthSq() > 1e-12) up.normalize();
      ups.push(up.clone());
    }
  }

  const railLeft: Vector3[] = [];
  const railRight: Vector3[] = [];
  points.forEach((point, index) => {
    const side = new Vector3().crossVectors(tangents[index]!, ups[index]!).normalize();
    const base = point.clone().addScaledVector(ups[index]!, -G10_SEAT_HEIGHT);
    railLeft.push(base.clone().addScaledVector(side, -G10_RAIL_HALF_GAUGE));
    railRight.push(base.clone().addScaledVector(side, G10_RAIL_HALF_GAUGE));
  });

  // —— 曲率表（切向转角 / 弧长，窗口平滑）——
  const curvatureRaw = new Float64Array(points.length);
  for (let index = 0; index < points.length; index += 1) {
    const low = Math.max(0, index - 4);
    const high = Math.min(points.length - 1, index + 4);
    const ds = Math.max(1e-9, cumulative[high]! - cumulative[low]!);
    curvatureRaw[index] = tangents[low]!.angleTo(tangents[high]!) / ds;
  }
  let peakCurvature = 0;
  let curvatureSum = 0;
  for (let index = 0; index < points.length; index += 1) {
    peakCurvature = Math.max(peakCurvature, curvatureRaw[index]!);
    curvatureSum += curvatureRaw[index]!;
  }
  const meanCurvature = curvatureSum / Math.max(1, points.length);

  let minStarClearance = Number.POSITIVE_INFINITY;
  for (const point of points) {
    for (const star of stars) {
      minStarClearance = Math.min(minStarClearance, point.distanceTo(star));
    }
  }

  const stations: G10TrackStation[] = stationsBase.map((base, index) => {
    const s = stationS[index]!;
    // 站台切向取相邻段切向的平均（DP 已压失配，平均即平滑后的线方向）。
    let tangent: Vector3;
    if (index === 0) tangent = chosen[0]!.startTangent.clone();
    else if (index === stationsBase.length - 1) tangent = chosen[segmentCount - 1]!.endTangent.clone();
    else {
      tangent = chosen[index - 1]!.endTangent
        .clone()
        .add(chosen[index]!.startTangent)
        .normalize();
    }
    return { ...base, tangent, s };
  });

  const locate = (s: number): { index: number; local: number } => {
    const clamped = clamp(s, 0, totalLength);
    let low = 0;
    let high = cumulative.length - 1;
    while (low < high - 1) {
      const mid = (low + high) >> 1;
      if (cumulative[mid]! < clamped) low = mid;
      else high = mid;
    }
    const span = cumulative[high]! - cumulative[low]!;
    return { index: low, local: span > 1e-12 ? (clamped - cumulative[low]!) / span : 0 };
  };

  const pointAt = (s: number, out = new Vector3()): Vector3 => {
    const { index, local } = locate(s);
    return out.copy(points[index]!).lerp(points[Math.min(points.length - 1, index + 1)]!, local);
  };
  const tangentAt = (s: number, out = new Vector3()): Vector3 => {
    const { index, local } = locate(s);
    return out
      .copy(tangents[index]!)
      .lerp(tangents[Math.min(tangents.length - 1, index + 1)]!, local)
      .normalize();
  };
  const curvatureAt = (s: number): number => {
    const { index, local } = locate(s);
    const high = Math.min(points.length - 1, index + 1);
    return curvatureRaw[index]! + (curvatureRaw[high]! - curvatureRaw[index]!) * local;
  };
  const project = (position: Vector3): { s: number; distance: number; point: Vector3 } => {
    // 粗扫 + 局部细化：采样间距 ~0.1u，粗步 16 仍能锁住全局最近段。
    let bestIndex = 0;
    let bestDistance = Number.POSITIVE_INFINITY;
    for (let index = 0; index < points.length; index += 16) {
      const distance = points[index]!.distanceToSquared(position);
      if (distance < bestDistance) {
        bestDistance = distance;
        bestIndex = index;
      }
    }
    // 局部线段投影（不是采样点距离）：否则偏离量测会被采样间距污染 ~0.06u。
    const from = Math.max(0, bestIndex - 24);
    const to = Math.min(points.length - 2, bestIndex + 24);
    let bestS = cumulative[bestIndex]!;
    let bestPoint = points[bestIndex]!.clone();
    bestDistance = Number.POSITIVE_INFINITY;
    const segment = new Vector3();
    const relative = new Vector3();
    for (let index = from; index <= to; index += 1) {
      segment.copy(points[index + 1]!).sub(points[index]!);
      const lengthSq = segment.lengthSq();
      const local =
        lengthSq > 1e-18
          ? clamp(relative.copy(position).sub(points[index]!).dot(segment) / lengthSq, 0, 1)
          : 0;
      const projected = points[index]!.clone().addScaledVector(segment, local);
      const distance = projected.distanceToSquared(position);
      if (distance < bestDistance) {
        bestDistance = distance;
        bestPoint = projected;
        bestS = cumulative[index]! + Math.sqrt(lengthSq) * local;
      }
    }
    return { s: bestS, distance: Math.sqrt(bestDistance), point: bestPoint };
  };

  return {
    stations,
    points,
    tangents,
    ups,
    cumulative,
    totalLength,
    segmentLengths,
    railLeft,
    railRight,
    seatHeight: G10_SEAT_HEIGHT,
    railHalfGauge: G10_RAIL_HALF_GAUGE,
    maxStationTangentMismatchDeg,
    minStarClearance,
    peakCurvature,
    curvaturePeakMean: peakCurvature / Math.max(1e-9, meanCurvature),
    pointAt,
    tangentAt,
    curvatureAt,
    project,
  };
}
