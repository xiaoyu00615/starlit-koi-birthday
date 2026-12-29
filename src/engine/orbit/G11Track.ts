import { Vector3 } from 'three';

import { CAMERA_TUNING, type CameraTuning } from '../camera/CameraConfig';

import type { OrbitPlan } from './OrbitPlan';
import { measureTrackBending, principalAxes, type TrackBendingMetrics } from './TrackBending';

/**
 * G11 · 少弯折轨道（实验候选，正式默认仍 G7，G10/G9/G8 保留对照）。
 *
 * ## 为什么 G10 会弯折
 *
 * G10 的轨道被迫按**访问顺序**穿过每颗星的正向停靠位。星位本身是
 * 散布的（访问顺序不是空间顺序），于是轨道只能在星之间来回折返，
 * 形成多处窄环：总长 201.4u、曲率峰值 0.219/u、峰均比 3.45，
 * 切向总转角远超一圈。鱼玖看图后的反馈：「线路尽量不要来回弯折，
 * 如果弯折太强烈的话就会抄近道。」
 *
 * ## G11 的构造：一条大的平滑外圈闭环包络七颗星
 *
 * 轨道**不再穿过星心/停靠位**，而是一条包络全部七颗星的缓弯闭环：
 *
 * 1. **主轴标架**：七颗星位置做 PCA，e1 = 星群长轴（约 ±31.5u），
 *    e2 = 次轴，e3 = 法向。星位与种子无关（种子只改访问顺序），
 *    所以 G11 轨道几何对所有种子同一条——顺带消除 G10「非基准种子
 *    轨道质量未优化」的残余风险。
 * 2. **脊线外扩（跑道形 stadium）**：沿 e1 的脊线段 [-h, h]
 *    （h = max|e1| − 6.5）向外扩 R（R = max|e2| + 6.2），
 *    两条长直道 + 两端半圆。转弯只发生在两端半圆上，曲率恒为
 *    1/R 量级——这是给定包络宽度下曲率峰值最小的形状。
 *    （原型对比过椭圆/超椭圆：超椭圆 n=3.4 角部曲率集中，
 *    κ 峰值实测 0.148/u、峰均比 4.46；跑道形 κ 峰值 0.065/u、
 *    峰均比 ~2.0，故弃超椭圆。）
 * 3. **一阶谐波调宽**：外扩半径随方位调制 `R(φ) = R·(1 + ε·sin φ)`，
 *    ε 由星群 e2 方向不对称度的一半决定（夹紧 ±0.15）：星更挤出
 *    的一侧轨道外扩、内侧收进，使每颗星的停靠距离更均匀
 *    （基准星位 7.5–10.5u）。低频扰动不引入新的弯折方向——
 *    带符号曲率全程同号（量测见 `bending.directionReversals = 0`）。
 * 4. **高度谐波**：e3 方向叠加 k=1,2 谐波（最小二乘拟合七颗星的
 *    e3 坐标、阻尼 0.5），轨道在高度上跟随星群起伏，停靠构图
 *    不至于一律仰视/俯视。
 * 5. **高斯圆角 + 等弧长重采样 + 平行传输双轨**：直道-半圆接缝的
 *    曲率阶跃用沿弧长高斯核（σ=3.0u）摊开成缓变过渡（与 G10 站台
 *    圆角同手法）；ds≈0.12u、座位高 1.15、半轨距 0.28 与 G10
 *    同口径；闭环平行传输的 holonomy 扭转沿弧长线性摊回，
 *    保证 up 在接缝处连续。
 *
 * ## 停靠点（双向一致，解决 G10 反向 peel 偏离）
 *
 * 每颗星的停靠点 = 轨道上离该星**最近的点**（弧长坐标 `station.s`，
 * 位置严格在轨道中心线上）。正向、反向抵达的是**同一个停靠点**，
 * 不存在 G10 的正/反镜像停靠位之分，也就没有进站 peel 偏离
 * （全程轨道偏差只剩出发并线段，量测见候选 `trackRoute`）。
 * 停靠距离 6.9–10.2u 与产品停靠距离 7.2u 同量级，构图时镜头
 * 看向星辰（`endLookAt` 仍是产品构图落点）。
 *
 * ## 行进方向规则
 *
 * 点击目标星：从当前位置投影弧长出发，沿闭环走**较短弧**到目标
 * 停靠点（两弧等长时取正向）；返回即沿同一段弧走回（较短弧的
 * 反向仍是较短弧）。跨节点沿轨道顺序经过中间停靠点，不抄近道。
 *
 * 金色星轨与七星位置一个点都不动：本模块只读 `plan`，不写回。
 */

export type G11TrackStation = {
  id: string;
  index: number;
  /** 停靠点位置：轨道中心线上离该星最近的点（双向同一停靠点）。 */
  position: Vector3;
  /** 星辰位置。 */
  star: Vector3;
  /** 停靠观察方向（停靠点 → 星辰，单位向量）。 */
  lookDirection: Vector3;
  /** 轨道在停靠点的切向（沿 s 增大方向，单位向量）。 */
  tangent: Vector3;
  /** 停靠点在轨道上的弧长坐标 ∈ [0, totalLength)。 */
  s: number;
  /** 停靠距离：停靠点到星辰的距离（u）。 */
  dockDistance: number;
};

export type G11Track = {
  /** 站台按访问顺序（plan.anchors）排列；环上顺序见 loopOrderIds。 */
  stations: readonly G11TrackStation[];
  /** 停靠点沿闭环 s 增大的顺序。 */
  loopOrderIds: readonly string[];
  points: readonly Vector3[];
  tangents: readonly Vector3[];
  ups: readonly Vector3[];
  cumulative: readonly number[];
  totalLength: number;
  railLeft: readonly Vector3[];
  railRight: readonly Vector3[];
  seatHeight: number;
  railHalfGauge: number;
  /** 轨道中心线到任意星辰的最小距离（u）= 最小停靠距离。 */
  minStarClearance: number;
  peakCurvature: number;
  curvaturePeakMean: number;
  /** 弯折量测（与 G10 同口径，见 TrackBending）。 */
  bending: TrackBendingMetrics;
  /** 跑道形参数（报告/复现用）：脊线半长 h、外扩半径 R、调宽谐波 ε、圆角 σ。 */
  shape: { spineHalfLength: number; radius: number; widthHarmonic: number; smoothingSigma: number };
  pointAt: (s: number, out?: Vector3) => Vector3;
  tangentAt: (s: number, out?: Vector3) => Vector3;
  curvatureAt: (s: number) => number;
  project: (position: Vector3) => { s: number; distance: number; point: Vector3 };
  /** 把弧长坐标折回 [0, totalLength)。 */
  wrapS: (s: number) => number;
  /** 从 fromS 到 toS 的带符号较短弧差 ∈ (-L/2, L/2]（正 = 沿 s 增大）。 */
  shortestDelta: (fromS: number, toS: number) => number;
};

export const G11_SEAT_HEIGHT = 1.15;
export const G11_RAIL_HALF_GAUGE = 0.28;

const UP = new Vector3(0, 1, 0);
const SPINE_INSET = 6.5;
const RADIUS_CLEARANCE = 6.2;
const HEIGHT_DAMPING = 0.5;
const SMOOTHING_SIGMA = 3.0;

function clamp(value: number, low: number, high: number): number {
  return Math.min(high, Math.max(low, value));
}

/** 小型线性方程组求解（高斯消元，高度谐波最小二乘用）。 */
function solveLinear(matrix: number[][], rhs: number[]): number[] {
  const size = rhs.length;
  const rows = matrix.map((row, index) => [...row, rhs[index]!]);
  for (let col = 0; col < size; col += 1) {
    let pivot = col;
    for (let row = col + 1; row < size; row += 1) {
      if (Math.abs(rows[row]![col]!) > Math.abs(rows[pivot]![col]!)) pivot = row;
    }
    [rows[col], rows[pivot]] = [rows[pivot]!, rows[col]!];
    const divisor = rows[col]![col]! || 1e-12;
    for (let row = 0; row < size; row += 1) {
      if (row === col) continue;
      const factor = rows[row]![col]! / divisor;
      for (let k = col; k <= size; k += 1) rows[row]![k]! -= factor * rows[col]![k]!;
    }
  }
  return rows.map((row, index) => row[size]! / (row[index]! || 1e-12));
}

const trackCache = new WeakMap<OrbitPlan, Map<CameraTuning, G11Track>>();

export function createG11Track(
  plan: OrbitPlan,
  tuning: CameraTuning = CAMERA_TUNING,
): G11Track {
  let byTuning = trackCache.get(plan);
  if (!byTuning) {
    byTuning = new Map();
    trackCache.set(plan, byTuning);
  }
  const cached = byTuning.get(tuning);
  if (cached) return cached;
  const track = buildG11Track(plan);
  byTuning.set(tuning, track);
  return track;
}

function buildG11Track(plan: OrbitPlan): G11Track {
  const anchors = plan.anchors;
  const stars = anchors.map((anchor) => plan.stances.get(anchor.id)!.lookAt.clone());
  const { centroid, axes, coords } = principalAxes(stars);
  const [e1, e2, e3] = axes;

  const maxE1 = Math.max(...coords.map((coord) => Math.abs(coord.x)));
  const maxE2Positive = Math.max(...coords.map((coord) => coord.y));
  const maxE2Negative = Math.max(...coords.map((coord) => -coord.y));
  const spineHalfLength = Math.max(10, maxE1 - SPINE_INSET);
  const radius = Math.max(12.5, Math.max(maxE2Positive, maxE2Negative) + RADIUS_CLEARANCE);
  const asymmetry =
    (maxE2Positive - maxE2Negative) / Math.max(1e-9, maxE2Positive + maxE2Negative);
  const widthHarmonic = clamp(0.5 * asymmetry, -0.15, 0.15);

  // 高度谐波：e3(φ) = a·cos φ + b·sin φ + c·cos 2φ + d·sin 2φ，
  // φ 为方位角 atan2(e2/R, e1/h)；以每颗星方位处的 e3 坐标为拟合目标。
  const heightBasis = (phi: number): number[] => [
    Math.cos(phi),
    Math.sin(phi),
    Math.cos(2 * phi),
    Math.sin(2 * phi),
  ];
  const normalMatrix = Array.from({ length: 4 }, () => [0, 0, 0, 0]);
  const normalRhs = [0, 0, 0, 0];
  coords.forEach((coord) => {
    const phi = Math.atan2(coord.y / radius, coord.x / spineHalfLength);
    const basis = heightBasis(phi);
    for (let i = 0; i < 4; i += 1) {
      normalRhs[i]! += basis[i]! * coord.z;
      for (let j = 0; j < 4; j += 1) normalMatrix[i]![j]! += basis[i]! * basis[j]!;
    }
  });
  // 轻微岭正则，避免星数少时谐波过拟合出新的弯折。
  for (let i = 0; i < 4; i += 1) normalMatrix[i]![i]! += 0.35;
  const heightCoefficients = solveLinear(normalMatrix, normalRhs).map(
    (value) => value * HEIGHT_DAMPING,
  );

  // 跑道形边界稠密采样：+e2 侧直道 → +e1 端半圆 → −e2 侧直道 → −e1 端半圆。
  // 半径随方位调制 R(φ) = R(1 + ε·sin φ)，直道侧半径即 R(1 ± ε)。
  const radiusAt = (phi: number): number => radius * (1 + widthHarmonic * Math.sin(phi));
  const boundaryPoint = (x: number, y: number): Vector3 => {
    const phi = Math.atan2(y / radius, x / spineHalfLength);
    const basis = heightBasis(phi);
    const z = basis.reduce((sum, value, index) => sum + value * heightCoefficients[index]!, 0);
    return centroid
      .clone()
      .addScaledVector(e1, x)
      .addScaledVector(e2, y)
      .addScaledVector(e3, z);
  };
  const dense: Vector3[] = [];
  const PIECE = 2048;
  const sidePositive = radiusAt(Math.PI / 2);
  const sideNegative = radiusAt(-Math.PI / 2);
  for (let index = 0; index < PIECE; index += 1) {
    dense.push(boundaryPoint(-spineHalfLength + (2 * spineHalfLength * index) / PIECE, sidePositive));
  }
  for (let index = 0; index < PIECE; index += 1) {
    const angle = Math.PI / 2 - (Math.PI * index) / PIECE;
    const r = radiusAt(angle);
    dense.push(boundaryPoint(spineHalfLength + r * Math.cos(angle), r * Math.sin(angle)));
  }
  for (let index = 0; index < PIECE; index += 1) {
    dense.push(boundaryPoint(spineHalfLength - (2 * spineHalfLength * index) / PIECE, -sideNegative));
  }
  for (let index = 0; index < PIECE; index += 1) {
    const angle = -Math.PI / 2 - (Math.PI * index) / PIECE;
    const r = radiusAt(angle);
    dense.push(boundaryPoint(-spineHalfLength + r * Math.cos(angle), r * Math.sin(angle)));
  }

  // 等弧长重采样（ds≈0.12u，与 G10 同口径）→ 高斯圆角 → 再重采样。
  const resampleClosed = (source: readonly Vector3[]): Vector3[] => {
    const count = source.length;
    const sourceCumulative: number[] = [0];
    for (let index = 1; index <= count; index += 1) {
      sourceCumulative.push(
        sourceCumulative[index - 1]! + source[index % count]!.distanceTo(source[index - 1]!),
      );
    }
    const sourceTotal = sourceCumulative[count]!;
    const targetCount = Math.max(64, Math.round(sourceTotal / 0.12));
    const result: Vector3[] = [];
    let cursor = 0;
    for (let index = 0; index < targetCount; index += 1) {
      const target = (index / targetCount) * sourceTotal;
      while (cursor < count - 1 && sourceCumulative[cursor + 1]! < target) cursor += 1;
      const span = sourceCumulative[cursor + 1]! - sourceCumulative[cursor]!;
      const local = span > 1e-12 ? (target - sourceCumulative[cursor]!) / span : 0;
      result.push(source[cursor]!.clone().lerp(source[(cursor + 1) % count]!, local));
    }
    return result;
  };
  const unsmoothed = resampleClosed(dense);
  const smoothed = (() => {
    const count = unsmoothed.length;
    const approxDs = 0.12;
    const sigmaSamples = SMOOTHING_SIGMA / approxDs;
    const kernelRadius = Math.ceil(sigmaSamples * 4);
    const weights: number[] = [];
    let weightSum = 0;
    for (let offset = -kernelRadius; offset <= kernelRadius; offset += 1) {
      const weight = Math.exp(-(offset * offset) / (2 * sigmaSamples * sigmaSamples));
      weights.push(weight);
      weightSum += weight;
    }
    return unsmoothed.map((_, index) => {
      const sum = new Vector3();
      for (let offset = -kernelRadius; offset <= kernelRadius; offset += 1) {
        const at = (((index + offset) % count) + count) % count;
        sum.addScaledVector(unsmoothed[at]!, weights[offset + kernelRadius]! / weightSum);
      }
      return sum;
    });
  })();
  const points = resampleClosed(smoothed);
  const sampleCount = points.length;
  const cumulative: number[] = [0];
  for (let index = 1; index < sampleCount; index += 1) {
    cumulative.push(cumulative[index - 1]! + points[index]!.distanceTo(points[index - 1]!));
  }
  const totalLength = cumulative[sampleCount - 1]! + points[0]!.distanceTo(points[sampleCount - 1]!);
  const wrapS = (s: number): number => {
    const wrapped = s % totalLength;
    return wrapped < 0 ? wrapped + totalLength : wrapped;
  };
  const shortestDelta = (fromS: number, toS: number): number => {
    let delta = wrapS(toS - fromS);
    if (delta > totalLength / 2) delta -= totalLength;
    return delta;
  };

  const locate = (s: number): { index: number; local: number } => {
    const wrapped = wrapS(s);
    let low = 0;
    let high = sampleCount - 1;
    if (wrapped >= cumulative[sampleCount - 1]!) {
      const span = totalLength - cumulative[sampleCount - 1]!;
      return {
        index: sampleCount - 1,
        local: span > 1e-12 ? (wrapped - cumulative[sampleCount - 1]!) / span : 0,
      };
    }
    while (low < high - 1) {
      const mid = (low + high) >> 1;
      if (cumulative[mid]! < wrapped) low = mid;
      else high = mid;
    }
    const span = cumulative[high]! - cumulative[low]!;
    return { index: low, local: span > 1e-12 ? (wrapped - cumulative[low]!) / span : 0 };
  };
  const pointAt = (s: number, out = new Vector3()): Vector3 => {
    const { index, local } = locate(s);
    return out
      .copy(points[index]!)
      .lerp(points[(index + 1) % sampleCount]!, local);
  };

  const tangents: Vector3[] = points.map((_, index) => {
    const low = points[(index - 2 + sampleCount) % sampleCount]!;
    const high = points[(index + 2) % sampleCount]!;
    const tangent = high.clone().sub(low);
    return tangent.lengthSq() < 1e-18 ? new Vector3(0, 0, -1) : tangent.normalize();
  });
  const tangentAt = (s: number, out = new Vector3()): Vector3 => {
    const { index, local } = locate(s);
    return out
      .copy(tangents[index]!)
      .lerp(tangents[(index + 1) % sampleCount]!, local)
      .normalize();
  };

  // 曲率表（±4 采样窗口，与 G10 同口径）。
  const curvatureRaw = new Float64Array(sampleCount);
  for (let index = 0; index < sampleCount; index += 1) {
    const low = (index - 4 + sampleCount) % sampleCount;
    const high = (index + 4) % sampleCount;
    const span = Math.max(1e-9, 8 * (totalLength / sampleCount));
    curvatureRaw[index] = tangents[low]!.angleTo(tangents[high]!) / span;
  }
  const curvatureAt = (s: number): number => {
    const { index, local } = locate(s);
    const high = (index + 1) % sampleCount;
    return curvatureRaw[index]! + (curvatureRaw[high]! - curvatureRaw[index]!) * local;
  };

  // 平行传输 up（闭环 holonomy 扭转线性摊回，保证接缝连续）。
  const ups: Vector3[] = [];
  {
    let up = UP.clone().addScaledVector(tangents[0]!, -UP.dot(tangents[0]!));
    if (up.lengthSq() < 1e-9) up = e3.clone();
    up.normalize();
    const initialUp = up.clone();
    ups.push(up.clone());
    for (let index = 1; index <= sampleCount; index += 1) {
      const previous = tangents[(index - 1) % sampleCount]!;
      const current = tangents[index % sampleCount]!;
      const axis = new Vector3().crossVectors(previous, current);
      const angle = previous.angleTo(current);
      if (axis.lengthSq() > 1e-14 && angle > 1e-9) {
        up.applyAxisAngle(axis.normalize(), angle);
      }
      up.addScaledVector(current, -up.dot(current));
      if (up.lengthSq() > 1e-12) up.normalize();
      if (index < sampleCount) ups.push(up.clone());
    }
    // 绕一圈后 up 与初始 up 的扭转差（绕切向），按弧长比例摊回。
    const tangent0 = tangents[0]!;
    const twist = Math.atan2(
      new Vector3().crossVectors(initialUp, up).dot(tangent0),
      initialUp.dot(up),
    );
    if (Math.abs(twist) > 1e-9) {
      for (let index = 0; index < sampleCount; index += 1) {
        ups[index]!.applyAxisAngle(tangents[index]!, (-twist * index) / sampleCount);
      }
    }
  }

  const railLeft: Vector3[] = [];
  const railRight: Vector3[] = [];
  points.forEach((point, index) => {
    const side = new Vector3().crossVectors(tangents[index]!, ups[index]!).normalize();
    const base = point.clone().addScaledVector(ups[index]!, -G11_SEAT_HEIGHT);
    railLeft.push(base.clone().addScaledVector(side, -G11_RAIL_HALF_GAUGE));
    railRight.push(base.clone().addScaledVector(side, G11_RAIL_HALF_GAUGE));
  });
  // 闭环双轨首尾相接：补一个与首点重合的末点，画线不断口。
  railLeft.push(railLeft[0]!.clone());
  railRight.push(railRight[0]!.clone());

  const project = (position: Vector3): { s: number; distance: number; point: Vector3 } => {
    let bestIndex = 0;
    let bestDistance = Number.POSITIVE_INFINITY;
    for (let index = 0; index < sampleCount; index += 8) {
      const distance = points[index]!.distanceToSquared(position);
      if (distance < bestDistance) {
        bestDistance = distance;
        bestIndex = index;
      }
    }
    let bestS = cumulative[bestIndex]!;
    let bestPoint = points[bestIndex]!.clone();
    bestDistance = Number.POSITIVE_INFINITY;
    const segment = new Vector3();
    const relative = new Vector3();
    for (let offset = -16; offset < 16; offset += 1) {
      const index = (((bestIndex + offset) % sampleCount) + sampleCount) % sampleCount;
      const next = (index + 1) % sampleCount;
      segment.copy(points[next]!).sub(points[index]!);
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
        const segmentStart = cumulative[index]!;
        const segmentLength = Math.sqrt(lengthSq);
        bestS = wrapS(segmentStart + segmentLength * local);
      }
    }
    return { s: bestS, distance: Math.sqrt(bestDistance), point: bestPoint };
  };

  // 停靠点：轨道上离星最近的点（投影即定义，双向同一停靠点）。
  const stations: G11TrackStation[] = anchors.map((anchor, index) => {
    const star = stars[index]!;
    const projection = project(star);
    const position = pointAt(projection.s, new Vector3());
    return {
      id: anchor.id,
      index,
      position,
      star: star.clone(),
      lookDirection: star.clone().sub(position).normalize(),
      tangent: tangentAt(projection.s, new Vector3()),
      s: projection.s,
      dockDistance: position.distanceTo(star),
    };
  });
  const loopOrderIds = [...stations].sort((a, b) => a.s - b.s).map((station) => station.id);
  const bending = measureTrackBending(points, true);

  return {
    stations,
    loopOrderIds,
    points,
    tangents,
    ups,
    cumulative,
    totalLength,
    railLeft,
    railRight,
    seatHeight: G11_SEAT_HEIGHT,
    railHalfGauge: G11_RAIL_HALF_GAUGE,
    minStarClearance: Math.min(...stations.map((station) => station.dockDistance)),
    peakCurvature: bending.peakCurvature,
    curvaturePeakMean: bending.curvaturePeakMean,
    bending,
    shape: { spineHalfLength, radius, widthHarmonic, smoothingSigma: SMOOTHING_SIGMA },
    pointAt,
    tangentAt,
    curvatureAt,
    project,
    wrapS,
    shortestDelta,
  };
}
