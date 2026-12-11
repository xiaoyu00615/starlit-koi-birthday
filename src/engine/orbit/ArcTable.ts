import type { Curve } from 'three';
import { Vector3 } from 'three';

/**
 * 高分辨率弧长表（M01-CAMERA-03-C-R2 §5 的**量测基准**，也是候选路径的取点器）。
 *
 * ## 它为什么存在
 *
 * three 的 `Curve#getPointAt(u)` 走 `getUtoTmapping(u)`：在一张**按参数 t 均匀**
 * 分格的累计弧长表里二分，然后**线性插值 t**。分格数由 `arcLengthDivisions`
 * 给定（本工程是 320）。
 *
 * 对 centripetal Catmull-Rom 来说，`|dP/dt|` 在各控制段之间差 3–5 倍
 * （本航线最短弦 13.8、最长弦 52.1）。于是在「弧长推进固定」的前提下，
 * 单个格子内的 t→s 关系明显非线性，线性插值把 `ds/dt` 抹成**分段常数**：
 * `‖dR/du‖` 在格子边界处跳变。
 *
 * 实测（真实航线，固定 `Δu = 3e-5` 扫全曲线）：
 *
 * | 表 | `‖dR/du‖` 最小 / 最大 | 摆动 |
 * | --- | --- | --- |
 * | `arcLengthDivisions = 320`（现状） | 89.41 / 185.46 | **+107.4%** |
 * | `8192` | 148.56 / 173.95 | +17.1% |
 * | `32768` | 148.91 / 149.02 | **+0.072%** |
 *
 * 它**收敛到 `totalLength`**（148.9296）。也就是说，可见星轨本身是光滑的：
 * 高曲率但连续的路径**不等于**导数不连续——摆动全部来自这张表的插值。
 *
 * ## 与 three 的表有什么不同
 *
 * 1. **格子更密**（默认 32768，由曲线上 `|dP/dt|` 的实际变化决定，见下）；
 * 2. **每格用两段弦长之和记账**，单弦会把弧长系统性低估（320 格低估 6e-5 相对）；
 * 3. 建表是**纯函数 + 缓存**，不修改 `curve`，可见星轨逐点不变。
 *
 * ## 为什么不「自适应细分」
 *
 * 试过：以「两段弦和 − 单弦」为容差自适应细分，只需 1744 格就把**长度**误差
 * 压到 2e-6，但 `‖dR/du‖` 摆动仍有 47%。原因是长度误差是二阶量，而
 * 格内线性插值造成的速度误差是**一阶量**：它正比于 `|dP/dt|` 在一个格子里的
 * 相对变化，而这在全曲线**连续分布**、并不集中在折角处。所以正确做法是
 * 「让格子足够密」，而不是「只加密弯的地方」。
 */

export type ArcTable = {
  /** 每个格点的曲线参数 t（递增，首 0 末 1）。 */
  readonly ts: Float64Array;
  /** 每个格点的累计弧长（递增，首 0 末 total）。 */
  readonly ss: Float64Array;
  readonly total: number;
  readonly cells: number;
};

export type ArcTableOptions = {
  /** 分格数。默认 32768：实测把摆动压到 0.072%。 */
  cells?: number;
};

const DEFAULT_CELLS = 32_768;

/** 建一张高分辨率弧长表。**不修改 `curve`**：只读 `getPoint`。 */
export function buildArcTable(curve: Curve<Vector3>, options: ArcTableOptions = {}): ArcTable {
  const cells = Math.max(16, Math.floor(options.cells ?? DEFAULT_CELLS));
  const ts = new Float64Array(cells + 1);
  const ss = new Float64Array(cells + 1);
  const a = new Vector3();
  const b = new Vector3();
  const mid = new Vector3();

  curve.getPoint(0, a);
  ts[0] = 0;
  ss[0] = 0;

  for (let index = 1; index <= cells; index += 1) {
    const t = index / cells;
    curve.getPoint(t, b);
    // 两段弦和（中点分段）比单弦更接近真弧：误差从 O(h²) 降到 O(h⁴)。
    curve.getPoint((index - 0.5) / cells, mid);
    ss[index] = ss[index - 1]! + a.distanceTo(mid) + mid.distanceTo(b);
    ts[index] = t;
    a.copy(b);
  }

  return { ts, ss, total: ss[cells]!, cells };
}

/**
 * 弧长比例 `u ∈ [0,1]` → 曲线参数 t。
 *
 * 与 three 的 `getUtoTmapping` 同构（二分 + 格内线性插值），区别只在格子密度
 * 与长度记账口径。
 */
export function tOfArc(table: ArcTable, u: number): number {
  const { ts, ss, total } = table;
  const count = ts.length;
  if (count < 2 || !(total > 0)) return 0;
  const clamped = Number.isFinite(u) ? Math.min(1, Math.max(0, u)) : 0;
  const target = clamped * total;

  let low = 0;
  let high = count - 1;
  while (low <= high) {
    const mid = (low + high) >> 1;
    const value = ss[mid]! - target;
    if (value < 0) low = mid + 1;
    else if (value > 0) high = mid - 1;
    else {
      high = mid;
      break;
    }
  }
  let index = high;
  if (index < 0) index = 0;
  if (index > count - 2) return 1;
  if (ss[index] === target) return ts[index]!;

  const before = ss[index]!;
  const after = ss[index + 1]!;
  const span = after - before;
  const fraction = span > 0 ? (target - before) / span : 0;
  return ts[index]! + (ts[index + 1]! - ts[index]!) * fraction;
}

/** 弧长比例 `u` 处的曲线点（可见星轨上的点）。 */
export function pointAtArc(
  curve: Curve<Vector3>,
  table: ArcTable,
  u: number,
  out = new Vector3(),
): Vector3 {
  return curve.getPoint(tOfArc(table, u), out);
}

/**
 * 弧长比例 `u` 处的单位切向（t 空间中心差分，两端都用精确 t）。
 */
export function tangentAtArc(
  curve: Curve<Vector3>,
  table: ArcTable,
  u: number,
  out = new Vector3(),
  deltaT = 1e-4,
): Vector3 {
  const t = tOfArc(table, u);
  const t1 = Math.max(0, t - deltaT);
  const t2 = Math.min(1, t + deltaT);
  const a = curve.getPoint(t1, new Vector3());
  const b = curve.getPoint(t2, new Vector3());
  return out.copy(b).sub(a).normalize();
}

/**
 * 在曲线上量 `‖dR/du‖` 的摆动幅度（1 = 完美等弧长参数化）。
 *
 * 这是 §5 的**独立高分辨率诊断**：它不吃 `#14` 的帧序列，直接在空间上量
 * 「固定 Δu 走了多远」。`#14` 照原样保留，本函数不替换任何门禁。
 */
export function arcSpeedSwing(
  curve: Curve<Vector3>,
  table: ArcTable,
  options: { samples?: number; fromU?: number; toU?: number; stepU?: number } = {},
): { min: number; max: number; swing: number; worstU: number; expected: number } {
  const samples = Math.max(8, options.samples ?? 2000);
  const from = options.fromU ?? 0;
  const to = options.toU ?? 1;
  const step = options.stepU ?? Math.max(1e-7, (to - from) / (samples * 4));

  let min = Number.POSITIVE_INFINITY;
  let max = 0;
  let worstU = 0;
  const a = new Vector3();
  const b = new Vector3();

  for (let index = 1; index < samples; index += 1) {
    const u = from + ((to - from) * index) / samples;
    pointAtArc(curve, table, u, a);
    pointAtArc(curve, table, Math.min(1, u + step), b);
    const speed = b.distanceTo(a) / step;
    if (!Number.isFinite(speed) || speed <= 0) continue;
    if (speed < min) {
      min = speed;
      worstU = u;
    }
    if (speed > max) max = speed;
  }

  return {
    min,
    max,
    swing: min > 0 ? max / min : Number.POSITIVE_INFINITY,
    worstU,
    expected: table.total,
  };
}
