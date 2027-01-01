import { Vector3 } from 'three';

import type { OrbitPlan } from '../../orbit/OrbitPlan';
import type { PatternAesthetics } from './types';

/**
 * 图案几何量测与美学评分（G22 模块化拆分自 pattern.ts，行为不变）：
 * 尖角/冲击/金轨曲率指标 + G20 美学评分，生成层与测试共用同一口径。
 */

export function angleDeg(a: Vector3, b: Vector3): number {
  const denom = a.length() * b.length();
  if (denom < 1e-12) return 0;
  const cos = Math.max(-1, Math.min(1, a.dot(b) / denom));
  return (Math.acos(cos) * 180) / Math.PI;
}

/** 图案折线尖角指标（便宜，先于建 plan/network 做拒绝）。 */
export function patternSharpness(points: readonly Vector3[]): {
  minInteriorDeg: number;
  minTopInteriorDeg: number;
  maxChordTurnDeg: number;
  minSeparation: number;
} {
  let minInteriorDeg = 180;
  let minTopInteriorDeg = 180;
  let maxChordTurnDeg = 0;
  let minSeparation = Number.POSITIVE_INFINITY;
  for (let i = 0; i < points.length; i += 1) {
    for (let j = i + 1; j < points.length; j += 1) {
      minSeparation = Math.min(minSeparation, points[i]!.distanceTo(points[j]!));
    }
  }
  for (let i = 1; i < points.length - 1; i += 1) {
    const incoming = points[i]!.clone().sub(points[i - 1]!);
    const outgoing = points[i + 1]!.clone().sub(points[i]!);
    minInteriorDeg = Math.min(
      minInteriorDeg,
      angleDeg(incoming.clone().negate(), outgoing),
    );
    minTopInteriorDeg = Math.min(
      minTopInteriorDeg,
      angleDeg(
        new Vector3(-incoming.x, 0, -incoming.z),
        new Vector3(outgoing.x, 0, outgoing.z),
      ),
    );
    maxChordTurnDeg = Math.max(maxChordTurnDeg, angleDeg(incoming, outgoing));
  }
  return { minInteriorDeg, minTopInteriorDeg, maxChordTurnDeg, minSeparation };
}

/** 图案视觉冲击指标（便宜，生成层拒绝采样用）：跨度/航向/俯仰摆幅。 */
export function patternImpact(points: readonly Vector3[]): {
  xSpan: number;
  ySpan: number;
  zSpan: number;
  headingSwingDeg: number;
  pitchSwingDeg: number;
  headingReversals: number;
  totalHeadingChangeDeg: number;
  totalChordTurnDeg: number;
} {
  const xs = points.map((point) => point.x);
  const ys = points.map((point) => point.y);
  const zs = points.map((point) => point.z);
  const headings: number[] = [];
  const pitches: number[] = [];
  for (let i = 0; i < points.length - 1; i += 1) {
    const d = points[i + 1]!.clone().sub(points[i]!);
    headings.push((Math.atan2(d.x, -d.z) * 180) / Math.PI);
    pitches.push((Math.atan2(d.y, Math.hypot(d.x, d.z)) * 180) / Math.PI);
  }
  let headingReversals = 0;
  let prevSign = 0;
  let totalHeadingChangeDeg = 0;
  for (let i = 1; i < headings.length; i += 1) {
    // 航向差展开到 (-180, 180]：星旋航向绕满一圈时不被 ±180 截断。
    let delta = headings[i]! - headings[i - 1]!;
    while (delta > 180) delta -= 360;
    while (delta <= -180) delta += 360;
    totalHeadingChangeDeg += Math.abs(delta);
    const sign = Math.sign(delta);
    if (sign !== 0 && prevSign !== 0 && sign !== prevSign) headingReversals += 1;
    if (sign !== 0) prevSign = sign;
  }
  let totalChordTurnDeg = 0;
  for (let i = 1; i < points.length - 1; i += 1) {
    totalChordTurnDeg += angleDeg(
      points[i]!.clone().sub(points[i - 1]!),
      points[i + 1]!.clone().sub(points[i]!),
    );
  }
  return {
    xSpan: Math.max(...xs) - Math.min(...xs),
    ySpan: Math.max(...ys) - Math.min(...ys),
    zSpan: Math.max(...zs) - Math.min(...zs),
    headingSwingDeg: Math.max(...headings) - Math.min(...headings),
    pitchSwingDeg: Math.max(...pitches) - Math.min(...pitches),
    headingReversals,
    totalHeadingChangeDeg,
    totalChordTurnDeg,
  };
}

/** 金轨（穿顶点样条）转角集中度与最小半径：等弧长采样切向。 */
export function goldTrailSharpness(plan: OrbitPlan): {
  goldMaxTurn2uDeg: number;
  goldMinRadius: number;
} {
  const samples = 800;
  const step = plan.totalLength / samples;
  const tangents: Vector3[] = [];
  for (let i = 0; i <= samples; i += 1) {
    tangents.push(plan.curve.getTangentAt(i / samples, new Vector3()));
  }
  const window = Math.max(1, Math.round(2 / step));
  let goldMaxTurn2uDeg = 0;
  let maxCurvature = 0;
  for (let i = 0; i + window <= samples; i += 1) {
    goldMaxTurn2uDeg = Math.max(
      goldMaxTurn2uDeg,
      angleDeg(tangents[i]!, tangents[i + window]!),
    );
  }
  for (let i = 0; i < samples; i += 1) {
    const turnRad = (angleDeg(tangents[i]!, tangents[i + 1]!) * Math.PI) / 180;
    maxCurvature = Math.max(maxCurvature, turnRad / step);
  }
  return {
    goldMaxTurn2uDeg,
    goldMinRadius: maxCurvature > 0 ? 1 / maxCurvature : Number.POSITIVE_INFINITY,
  };
}


function clamp01(value: number): number {
  return Math.min(1, Math.max(0, value));
}

/** 高斯型偏好：value 越接近 target 越高，sigma 为容忍宽度。 */
function prefer(value: number, target: number, sigma: number): number {
  const d = (value - target) / sigma;
  return Math.exp(-0.5 * d * d);
}

function mean(values: readonly number[]): number {
  return values.reduce((sum, v) => sum + v, 0) / Math.max(1, values.length);
}

function cv(values: readonly number[]): number {
  const m = mean(values);
  if (m <= 1e-9) return 1;
  const variance = mean(values.map((v) => (v - m) ** 2));
  return Math.sqrt(variance) / m;
}

/** 点到线段距离（俯视 XZ）。 */
function pointSegmentDistance2d(
  px: number, pz: number,
  ax: number, az: number,
  bx: number, bz: number,
): number {
  const dx = bx - ax;
  const dz = bz - az;
  const lengthSq = dx * dx + dz * dz;
  const t = lengthSq > 1e-12
    ? Math.min(1, Math.max(0, ((px - ax) * dx + (pz - az) * dz) / lengthSq))
    : 0;
  return Math.hypot(px - (ax + dx * t), pz - (az + dz * t));
}

/** 非相邻线段俯视最小净空（线贴自己/打结惩罚）。 */
export function segmentClearance(points: readonly Vector3[]): number {
  let min = Number.POSITIVE_INFINITY;
  for (let i = 0; i < points.length - 1; i += 1) {
    for (let j = i + 2; j < points.length - 1; j += 1) {
      // 端点到对方线段的四个距离取小（线段间距离的常用近似，
      // 交叉时为 0 由端点距离低估——再加交叉检测）。
      const a = points[i]!;
      const b = points[i + 1]!;
      const c = points[j]!;
      const d = points[j + 1]!;
      const cross = (p: Vector3, q: Vector3, r: Vector3) => (
        (q.x - p.x) * (r.z - p.z) - (q.z - p.z) * (r.x - p.x)
      );
      const intersects = cross(a, b, c) * cross(a, b, d) < 0
        && cross(c, d, a) * cross(c, d, b) < 0;
      if (intersects) return 0;
      min = Math.min(
        min,
        pointSegmentDistance2d(a.x, a.z, c.x, c.z, d.x, d.z),
        pointSegmentDistance2d(b.x, b.z, c.x, c.z, d.x, d.z),
        pointSegmentDistance2d(c.x, c.z, a.x, a.z, b.x, b.z),
        pointSegmentDistance2d(d.x, d.z, a.x, a.z, b.x, b.z),
      );
    }
  }
  return min;
}

/** 俯视凸包面积（Andrew monotone chain）。 */
function convexHullArea(points: readonly Vector3[]): number {
  const sorted = [...points].sort((a, b) => a.x - b.x || a.z - b.z);
  const cross = (o: Vector3, a: Vector3, b: Vector3) => (
    (a.x - o.x) * (b.z - o.z) - (a.z - o.z) * (b.x - o.x)
  );
  const lower: Vector3[] = [];
  for (const point of sorted) {
    while (lower.length >= 2
      && cross(lower[lower.length - 2]!, lower[lower.length - 1]!, point) <= 0) {
      lower.pop();
    }
    lower.push(point);
  }
  const upper: Vector3[] = [];
  for (let i = sorted.length - 1; i >= 0; i -= 1) {
    const point = sorted[i]!;
    while (upper.length >= 2
      && cross(upper[upper.length - 2]!, upper[upper.length - 1]!, point) <= 0) {
      upper.pop();
    }
    upper.push(point);
  }
  const hull = [...lower.slice(0, -1), ...upper.slice(0, -1)];
  let area = 0;
  for (let i = 0; i < hull.length; i += 1) {
    const a = hull[i]!;
    const b = hull[(i + 1) % hull.length]!;
    area += a.x * b.z - b.x * a.z;
  }
  return Math.abs(area) / 2;
}

/**
 * 图案美学评分（纯函数，生成择优与 Lab/测试共用同一口径）。
 * family/candidates 由生成层填入，评分本身只看几何。
 */
export function patternAestheticScore(points: readonly Vector3[]): {
  score: number;
  parts: PatternAesthetics['parts'];
  chordCv: number;
  turnMeanDeg: number;
  turnCv: number;
  aspectRatio: number;
  segmentClearance: number;
} {
  const chords: number[] = [];
  for (let i = 0; i < points.length - 1; i += 1) {
    chords.push(points[i]!.distanceTo(points[i + 1]!));
  }
  const turns: number[] = [];
  for (let i = 1; i < points.length - 1; i += 1) {
    turns.push(angleDeg(
      points[i]!.clone().sub(points[i - 1]!),
      points[i + 1]!.clone().sub(points[i]!),
    ));
  }
  const chordCv = cv(chords);
  const turnMeanDeg = mean(turns);
  const turnCv = cv(turns);
  const xs = points.map((p) => p.x);
  const ys = points.map((p) => p.y);
  const zs = points.map((p) => p.z);
  const xSpan = Math.max(...xs) - Math.min(...xs);
  const ySpan = Math.max(...ys) - Math.min(...ys);
  const zSpan = Math.max(...zs) - Math.min(...zs);
  const aspectRatio = Math.max(xSpan, zSpan) / Math.max(1e-9, Math.min(xSpan, zSpan));
  const centroid = points.reduce(
    (sum, p) => sum.add(p.clone()), new Vector3(),
  ).divideScalar(points.length);
  const centerOffset = Math.hypot(
    centroid.x - (Math.max(...xs) + Math.min(...xs)) / 2,
    centroid.z - (Math.max(...zs) + Math.min(...zs)) / 2,
  ) / Math.max(1e-9, Math.max(xSpan, zSpan));
  const hullFill = convexHullArea(points) / Math.max(1e-9, xSpan * zSpan);
  const clearance = segmentClearance(points);

  // 镜像近似度：绕质心竖轴反射后每点到最近原点的平均距离
  // （归一化到跨度）；中档最好（有序但不机械）。
  let mirrorError = 0;
  for (const point of points) {
    const reflectedX = 2 * centroid.x - point.x;
    let nearest = Number.POSITIVE_INFINITY;
    for (const other of points) {
      nearest = Math.min(nearest, Math.hypot(reflectedX - other.x, point.z - other.z));
    }
    mirrorError += nearest;
  }
  mirrorError /= points.length * Math.max(1e-9, Math.max(xSpan, zSpan));

  // y 高低节奏：单调缓升比例 + 跨度适中（6–11u）。
  let rising = 0;
  for (let i = 1; i < points.length; i += 1) {
    if (points[i]!.y >= points[i - 1]!.y - 0.6) rising += 1;
  }
  const risingRatio = rising / Math.max(1, points.length - 1);

  const parts = {
    // 间距均匀但保留有机变化：CV≈0.09 最好，完全等距机械扣分。
    spacing: clamp01(prefer(chordCv, 0.09, 0.12)),
    rhythm: clamp01(prefer(turnMeanDeg, 44, 17) * prefer(turnCv, 0.14, 0.22)),
    composition: clamp01(
      prefer(aspectRatio, 1.32, 0.42) * 0.55
      + clamp01(1 - centerOffset / 0.24) * 0.25
      + prefer(hullFill, 0.52, 0.3) * 0.2,
    ),
    balance: clamp01(prefer(mirrorError, 0.16, 0.13)),
    clearance: clamp01(clearance / 7.5),
    elevation: clamp01(risingRatio * 0.65 + prefer(ySpan, 8.5, 4) * 0.35),
  };
  const score = 100 * (
    parts.spacing * 0.22
    + parts.rhythm * 0.22
    + parts.composition * 0.2
    + parts.balance * 0.12
    + parts.clearance * 0.14
    + parts.elevation * 0.1
  );
  return {
    score,
    parts,
    chordCv,
    turnMeanDeg,
    turnCv,
    aspectRatio,
    segmentClearance: clearance,
  };
}

