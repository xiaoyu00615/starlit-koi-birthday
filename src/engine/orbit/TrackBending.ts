import { Vector3 } from 'three';

/**
 * 轨道弯折量测（G10 / G11 同口径对比用）。
 *
 * 鱼玖对 G10 的反馈是「线路尽量不要来回弯折，弯折太强烈就会抄近道」。
 * 「弯折」必须能用数字说话，所以这里给任意一条轨道中心线（开放链或闭环）
 * 一套统一口径：
 *
 * - **总绝对曲率** `∫|κ|ds`：切向总转角（rad）。闭环凸曲线下限是 2π
 *   （Fenchel 定理：闭空间曲线总曲率 ≥ 2π，等号当且仅当平面凸曲线）；
 *   开放链没有这个下限，但来回折返会把总转角堆到远超 2π。
 * - **曲率峰值 / 峰均比 / 最小转弯半径**：κ 用 ±4 采样窗口的切向转角
 *   除以窗口弧长（与 G10Track.curvatureRaw 同口径，采样间距 ~0.12u）；
 *   均值 κ̄ = ∫|κ|ds / L；峰均比越接近 1，弯折越均匀、没有窄环尖弯。
 * - **转弯方向反转次数**：带符号曲率 σ(s) = ((T(s) × T(s+ds)) · n̂) / ds，
 *   n̂ 为中心线点集最佳拟合平面（PCA 最小主轴）的法向；σ 先做 ±1u
 *   移动平均，再用死区状态机数符号翻转（|σ| < 0.0005/u 视为不判定，
 *   避免直道段数值噪声伪造反转）。凸闭环 σ 恒同号 → 0 次；
 *   来回折返的线 σ 反复变号。
 * - **自交 / 窄环贴近**：非相邻段（沿线弧长间隔 > 12u）采样点最小距离；
 *   距离 < 1.0u 的点对按索引邻近聚类，聚类数即「自交次数」口径。
 *   最小距离本身也报告：它量化「线有没有折回来贴着自己」。
 */

export type TrackBendingMetrics = {
  totalLength: number;
  /** ∫|κ|ds（rad）：切向总转角。 */
  totalCurvature: number;
  peakCurvature: number;
  meanCurvature: number;
  curvaturePeakMean: number;
  minTurnRadius: number;
  /** 转弯方向反转次数（带符号曲率符号翻转，死区状态机口径）。 */
  directionReversals: number;
  /** 非相邻段（弧长间隔 > 12u）最小距离（u）。 */
  minNonadjacentDistance: number;
  /** 自交聚类数（非相邻点对距离 < 1.0u 的聚类）。 */
  selfIntersections: number;
};

const SIGN_DEAD_ZONE = 0.0005;
const NONADJACENT_ARC = 12;
const SELF_INTERSECT_DISTANCE = 1.0;

/** 点集 PCA 三个主轴（Jacobi 特征分解，确定性符号约定）。 */
export function principalAxes(points: readonly Vector3[]): {
  centroid: Vector3;
  axes: [Vector3, Vector3, Vector3];
  coords: Vector3[];
} {
  const centroid = new Vector3();
  for (const point of points) centroid.add(point);
  centroid.divideScalar(Math.max(1, points.length));

  // 协方差矩阵（对称 3×3）。
  const cov = [
    [0, 0, 0],
    [0, 0, 0],
    [0, 0, 0],
  ];
  for (const point of points) {
    const d = [point.x - centroid.x, point.y - centroid.y, point.z - centroid.z];
    for (let i = 0; i < 3; i += 1) {
      for (let j = 0; j < 3; j += 1) cov[i]![j]! += d[i]! * d[j]!;
    }
  }

  // Jacobi 旋转迭代对角化。
  const a = cov.map((row) => [...row]);
  const v = [
    [1, 0, 0],
    [0, 1, 0],
    [0, 0, 1],
  ];
  for (let sweep = 0; sweep < 64; sweep += 1) {
    let off = 0;
    for (let p = 0; p < 3; p += 1) {
      for (let q = p + 1; q < 3; q += 1) off += a[p]![q]! ** 2;
    }
    if (off < 1e-18) break;
    for (let p = 0; p < 3; p += 1) {
      for (let q = p + 1; q < 3; q += 1) {
        const apq = a[p]![q]!;
        if (Math.abs(apq) < 1e-15) continue;
        const theta = 0.5 * Math.atan2(2 * apq, a[q]![q]! - a[p]![p]!);
        const cos = Math.cos(theta);
        const sin = Math.sin(theta);
        for (let k = 0; k < 3; k += 1) {
          const akp = a[k]![p]!;
          const akq = a[k]![q]!;
          a[k]![p] = cos * akp - sin * akq;
          a[k]![q] = sin * akp + cos * akq;
        }
        for (let k = 0; k < 3; k += 1) {
          const apk = a[p]![k]!;
          const aqk = a[q]![k]!;
          a[p]![k] = cos * apk - sin * aqk;
          a[q]![k] = sin * apk + cos * aqk;
        }
        for (let k = 0; k < 3; k += 1) {
          const vkp = v[k]![p]!;
          const vkq = v[k]![q]!;
          v[k]![p] = cos * vkp - sin * vkq;
          v[k]![q] = sin * vkp + cos * vkq;
        }
      }
    }
  }

  const eigen = [0, 1, 2]
    .map((index) => ({
      value: a[index]![index]!,
      vector: new Vector3(v[0]![index]!, v[1]![index]!, v[2]![index]!).normalize(),
    }))
    .sort((x, y) => y.value - x.value);

  const axes = eigen.map((item) => item.vector) as [Vector3, Vector3, Vector3];
  // 符号约定：每个轴最大绝对分量为正，保证跨运行确定性；
  // 第三轴随后由右手系重算（e3 = e1 × e2），保证标架右手。
  for (let index = 0; index < 2; index += 1) {
    const axis = axes[index]!;
    const components = [axis.x, axis.y, axis.z];
    const dominant = components.reduce(
      (best, value, at) => (Math.abs(value) > Math.abs(components[best]!) ? at : best),
      0,
    );
    if (components[dominant]! < 0) axis.negate();
  }
  axes[2] = new Vector3().crossVectors(axes[0], axes[1]).normalize();
  // e2 与 e1 正交化后重算，保证三轴严格正交（Jacobi 本已正交，数值保险）。
  axes[1] = new Vector3().crossVectors(axes[2], axes[0]).normalize();

  const coords = points.map((point) => {
    const d = point.clone().sub(centroid);
    return new Vector3(d.dot(axes[0]), d.dot(axes[1]), d.dot(axes[2]));
  });
  return { centroid, axes, coords };
}

export function measureTrackBending(
  points: readonly Vector3[],
  closed: boolean,
): TrackBendingMetrics {
  const n = points.length;
  const cumulative: number[] = [0];
  for (let index = 1; index < n; index += 1) {
    cumulative.push(cumulative[index - 1]! + points[index]!.distanceTo(points[index - 1]!));
  }
  const closing = closed && n > 2 ? points[0]!.distanceTo(points[n - 1]!) : 0;
  const totalLength = cumulative[n - 1]! + closing;
  const ds = totalLength / Math.max(1, closed ? n : n - 1);

  const at = (index: number): Vector3 => {
    if (closed) return points[((index % n) + n) % n]!;
    return points[Math.min(n - 1, Math.max(0, index))]!;
  };
  const sAt = (index: number): number => {
    if (!closed) return cumulative[Math.min(n - 1, Math.max(0, index))]!;
    const wrapped = ((index % n) + n) % n;
    const turns = Math.floor(index / n);
    return turns * totalLength + cumulative[wrapped]!;
  };

  // 切向（中心差分 ±2 采样，与 G10Track.tangents 同口径）。
  const tangents: Vector3[] = [];
  for (let index = 0; index < n; index += 1) {
    const tangent = at(index + 2).clone().sub(at(index - 2));
    tangents.push(
      tangent.lengthSq() < 1e-18 ? new Vector3(0, 0, -1) : tangent.normalize(),
    );
  }

  // 总绝对曲率：相邻切向转角之和（闭环含收尾一段）。
  let totalCurvature = 0;
  const pairCount = closed ? n : n - 1;
  for (let index = 0; index < pairCount; index += 1) {
    totalCurvature += tangents[index]!.angleTo(tangents[(index + 1) % n]!);
  }

  // 曲率峰值（±4 采样窗口，与 G10 curvatureRaw 同口径）。
  let peakCurvature = 0;
  for (let index = 0; index < n; index += 1) {
    const low = closed ? index - 4 : Math.max(0, index - 4);
    const high = closed ? index + 4 : Math.min(n - 1, index + 4);
    const span = Math.max(1e-9, sAt(high) - sAt(low));
    const kappa =
      tangents[((low % n) + n) % n]!.angleTo(tangents[((high % n) + n) % n]!) / span;
    peakCurvature = Math.max(peakCurvature, kappa);
  }
  const meanCurvature = totalCurvature / Math.max(1e-9, totalLength);

  // 带符号曲率与转弯方向反转（法向 = 点集 PCA 最小主轴）。
  const { axes } = principalAxes(points);
  const normal = axes[2];
  const signed = new Float64Array(n);
  const cross = new Vector3();
  for (let index = 0; index < pairCount; index += 1) {
    cross.crossVectors(tangents[index]!, tangents[(index + 1) % n]!);
    signed[index] = cross.dot(normal) / Math.max(1e-9, ds);
  }
  if (!closed && n > 0) signed[n - 1] = signed[n - 2] ?? 0;
  const smoothHalf = Math.max(1, Math.round(1 / Math.max(1e-9, ds)));
  const smoothed = new Float64Array(n);
  for (let index = 0; index < n; index += 1) {
    let sum = 0;
    let count = 0;
    for (let offset = -smoothHalf; offset <= smoothHalf; offset += 1) {
      const atIndex = closed
        ? (((index + offset) % n) + n) % n
        : Math.min(n - 1, Math.max(0, index + offset));
      sum += signed[atIndex]!;
      count += 1;
    }
    smoothed[index] = sum / count;
  }
  let directionReversals = 0;
  let state = 0;
  const sequence = closed ? [...smoothed, ...smoothed] : [...smoothed];
  // 闭环数满一圈的翻转：从第一个确定符号处开始绕一圈，避免起点任意性。
  let startAt = 0;
  if (closed) {
    const first = sequence.findIndex((value) => Math.abs(value) > SIGN_DEAD_ZONE);
    startAt = first < 0 ? 0 : first;
  }
  const limit = closed ? startAt + n : sequence.length;
  for (let index = startAt; index < limit; index += 1) {
    const value = sequence[index]!;
    const sign = value > SIGN_DEAD_ZONE ? 1 : value < -SIGN_DEAD_ZONE ? -1 : 0;
    if (sign !== 0) {
      if (state !== 0 && sign !== state) directionReversals += 1;
      state = sign;
    }
  }

  // 非相邻段最小距离与自交聚类（步长 4 粗扫 + 命中邻域细化口径一致）。
  const stride = 4;
  let minNonadjacentDistance = Number.POSITIVE_INFINITY;
  const closePairs: Array<[number, number]> = [];
  for (let i = 0; i < n; i += stride) {
    for (let j = i + stride; j < n; j += stride) {
      let arcGap = Math.abs(cumulative[j]! - cumulative[i]!);
      if (closed) arcGap = Math.min(arcGap, totalLength - arcGap);
      if (arcGap <= NONADJACENT_ARC) continue;
      const distance = points[i]!.distanceTo(points[j]!);
      if (distance < minNonadjacentDistance) minNonadjacentDistance = distance;
      if (distance < SELF_INTERSECT_DISTANCE) closePairs.push([i, j]);
    }
  }
  // 聚类：索引邻近（±16 采样）的点对视为同一处自交。
  let selfIntersections = 0;
  const assigned = new Array<boolean>(closePairs.length).fill(false);
  for (let i = 0; i < closePairs.length; i += 1) {
    if (assigned[i]) continue;
    selfIntersections += 1;
    const queue = [i];
    assigned[i] = true;
    while (queue.length > 0) {
      const current = queue.pop()!;
      for (let j = 0; j < closePairs.length; j += 1) {
        if (assigned[j]) continue;
        const [a1, b1] = closePairs[current]!;
        const [a2, b2] = closePairs[j]!;
        if (Math.abs(a1 - a2) <= 16 && Math.abs(b1 - b2) <= 16) {
          assigned[j] = true;
          queue.push(j);
        }
      }
    }
  }

  return {
    totalLength,
    totalCurvature,
    peakCurvature,
    meanCurvature,
    curvaturePeakMean: peakCurvature / Math.max(1e-9, meanCurvature),
    minTurnRadius: peakCurvature > 1e-12 ? 1 / peakCurvature : Number.POSITIVE_INFINITY,
    directionReversals,
    minNonadjacentDistance,
    selfIntersections,
  };
}
