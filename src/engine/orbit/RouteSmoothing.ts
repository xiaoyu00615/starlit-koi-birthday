import { Curve, Vector3 } from 'three';

/**
 * 折角圆角化：**把拐点换成一段圆弧**，让曲率有上界。
 *
 * 为什么需要它：真实路线在 `eternity` / `fortune` 处的折角是 151.5° / 146.4°，
 * 而 centripetal Catmull-Rom 把这两次转弯压进了半径 0.34 / 0.40 个世界单位的
 * 圆弧里（见 `docs/evidence/m01-camera-02/data/curvature.json`）。以 11.5 u/s
 * 巡航时，这要求镜头以 1348°/s 的速度转向——比 95°/s 的上限高一个数量级。
 * 曲线参数化（centripetal / chordal / uniform）与加密控制点都试过，最小半径
 * 只从 0.27 变到 0.62，因为「过定点 + 大折角」本身就意味着尖端。
 *
 * 所以平滑必须付出**位置**的代价：圆弧在拐点处让开
 * `R · (1/sin(θ/2) − 1)`，星辰留在原位不动，只是不再严格落在轨道上。
 * 这个量不是实现细节，是几何恒等式——报告里必须如实写出来。
 *
 * 圆角半径还受**较短一侧的可用长度**限制：切点距离 `d = R·tan(θ/2)`，
 * `d` 不能超过相邻段长的一半。151.5° 的折角在 13.8 个单位的短边上，
 * 半径上限只有 1.57——**这就是「局部圆角也救不了这个折角」的算术**。
 */

export type FilletOptions = {
  /** 圆角半径上限（世界单位）。实际半径还要受相邻段长限制。 */
  maxRadius: number;
  /** 每段圆弧采几个点。点太稀会让折线自己变成新的棱角。 */
  arcSamples?: number;
  /** 重采样步长（世界单位）。轨道是折线，取样密度决定「看起来圆不圆」。 */
  resampleStep?: number;
};

export type FilletCorner = {
  /** 拐点（星辰）在输入点列里的下标。 */
  index: number;
  /** 折角（度）。 */
  turnDeg: number;
  /** 实际使用的圆角半径（世界单位）。 */
  radius: number;
  /** 切点到拐点的距离（世界单位）。 */
  tangentLength: number;
  /** 圆弧让开的距离 = 星心到轨道的最近距离（世界单位）。 */
  offset: number;
  /** 是否被相邻段长限制到了半径上限以下。 */
  limitedBySegment: boolean;
};

export type FilletedRoute = {
  curve: Curve<Vector3>;
  /** 每颗星最近落在轨道的哪个参数上（0→1）。 */
  starU: number[];
  /** 每颗星到轨道的最近距离（世界单位）：0 表示轨道仍穿过星心。 */
  starOffset: number[];
  corners: FilletCorner[];
  totalLength: number;
};

/** 折线曲线：按弧长均匀取点，速度与切向都由折线本身给出。 */
class PolylineCurve extends Curve<Vector3> {
  private readonly points: Vector3[];
  private readonly lengths: number[];
  private readonly total: number;

  constructor(points: Vector3[]) {
    super();
    this.points = points;
    this.lengths = [0];
    let total = 0;
    for (let index = 0; index < points.length - 1; index += 1) {
      total += points[index]!.distanceTo(points[index + 1]!);
      this.lengths.push(total);
    }
    this.total = total;
    this.arcLengthDivisions = 640;
  }

  override getLength(): number {
    return this.total;
  }

  override getLengths(): number[] {
    return this.lengths;
  }

  override getPoint(t: number, target = new Vector3()): Vector3 {
    const clamped = Math.min(1, Math.max(0, t));
    const scaled = clamped * (this.points.length - 1);
    const index = Math.min(this.points.length - 2, Math.floor(scaled));
    const local = scaled - index;
    return target.copy(this.points[index]!).lerp(this.points[index + 1]!, local);
  }
}

function resampleEven(points: Vector3[], step: number): Vector3[] {
  const lengths: number[] = [0];
  let total = 0;
  for (let index = 0; index < points.length - 1; index += 1) {
    total += points[index]!.distanceTo(points[index + 1]!);
    lengths.push(total);
  }

  if (total < 1e-6) {
    return points.map((point) => point.clone());
  }

  const count = Math.max(2, Math.ceil(total / Math.max(0.02, step)));
  const out: Vector3[] = [];

  for (let k = 0; k <= count; k += 1) {
    const target = (k / count) * total;
    let index = 0;
    while (index < lengths.length - 2 && lengths[index + 1]! < target) index += 1;
    const span = lengths[index + 1]! - lengths[index]!;
    const local = span > 1e-9 ? (target - lengths[index]!) / span : 0;
    out.push(points[index]!.clone().lerp(points[index + 1]!, local));
  }

  return out;
}

/** 把折线按「拐点圆弧化」重建；两端点不动。 */
function buildFilletPolyline(
  stars: Vector3[],
  options: FilletOptions,
): { points: Vector3[]; corners: FilletCorner[] } {
  const arcSamples = Math.max(2, options.arcSamples ?? 10);
  const points: Vector3[] = [stars[0]!.clone()];
  const corners: FilletCorner[] = [];

  for (let index = 1; index < stars.length - 1; index += 1) {
    const a = stars[index - 1]!;
    const p = stars[index]!;
    const b = stars[index + 1]!;
    const uIn = new Vector3().subVectors(p, a);
    const uOut = new Vector3().subVectors(b, p);
    const lenIn = uIn.length();
    const lenOut = uOut.length();

    if (lenIn < 1e-9 || lenOut < 1e-9) {
      points.push(p.clone());
      continue;
    }

    uIn.normalize();
    uOut.normalize();
    const turn = uIn.angleTo(uOut);

    if (turn < 1e-3) {
      points.push(p.clone());
      corners.push({
        index,
        turnDeg: 0,
        radius: Number.POSITIVE_INFINITY,
        tangentLength: 0,
        offset: 0,
        limitedBySegment: false,
      });
      continue;
    }

    const halfTan = Math.tan(turn / 2);
    // 切点不能吃到隔壁拐角：两侧各留一半，短边决定上限。
    const allowed = Math.min(0.45 * lenIn, 0.45 * lenOut, halfTan * options.maxRadius);
    const radius = allowed / halfTan;

    if (!(radius > 1e-6)) {
      points.push(p.clone());
      continue;
    }

    const t1 = p.clone().addScaledVector(uIn, -allowed);
    const t2 = p.clone().addScaledVector(uOut, allowed);
    // 圆心在「转弯内侧的角平分线」上，到拐点的距离是 R / cos(θ/2)。
    const bisector = new Vector3().subVectors(uOut, uIn).normalize();
    const center = p.clone().addScaledVector(bisector, radius / Math.cos(turn / 2));

    const from = new Vector3().subVectors(t1, center);
    const to = new Vector3().subVectors(t2, center);
    const axis = new Vector3().crossVectors(from, to).normalize();
    const sweep = from.angleTo(to);

    for (let k = 1; k <= arcSamples; k += 1) {
      const angle = (sweep * k) / (arcSamples + 1);
      points.push(
        from.clone().applyAxisAngle(axis, angle).normalize().multiplyScalar(radius).add(center),
      );
    }

    corners.push({
      index,
      turnDeg: (turn * 180) / Math.PI,
      radius,
      tangentLength: allowed,
      offset: radius / Math.sin(turn / 2) - radius,
      limitedBySegment: halfTan * options.maxRadius > allowed + 1e-9,
    });
  }

  points.push(stars[stars.length - 1]!.clone());
  return { points, corners };
}

/** 建一条圆角化轨道：星辰坐标不变，轨道在有折角的地方让开、并给出每颗星的落点参数。 */
export function createFilletedRoute(stars: Vector3[], options: FilletOptions): FilletedRoute {
  const { points, corners } = buildFilletPolyline(stars, options);
  const dense = resampleEven(points, options.resampleStep ?? 0.15);
  const curve = new PolylineCurve(dense);
  const lengths = curve.getLengths();
  const total = curve.getLength();

  const starU: number[] = [];
  const starOffset: number[] = [];
  let cursor = 0;

  for (const star of stars) {
    let best = Number.POSITIVE_INFINITY;
    let bestIndex = cursor;

    // 只在「上一颗星之后的区间」里找：路线可以自交，全局最近点会跳到最后一段去。
    for (let index = cursor; index < dense.length; index += 1) {
      const distance = dense[index]!.distanceTo(star);
      if (distance < best) {
        best = distance;
        bestIndex = index;
      }
    }

    starU.push(total > 1e-9 ? (lengths[bestIndex] ?? 0) / total : 0);
    starOffset.push(best);
    cursor = bestIndex;
  }

  return { curve, starU, starOffset, corners, totalLength: total };
}
