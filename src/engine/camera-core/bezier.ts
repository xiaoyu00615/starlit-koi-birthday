/**
 * G17 节点间贝塞尔变速（用户 2026-12-30 真机确认 G16 平滑后要求：
 * 「两个节点中间完成一次贝塞尔曲线变速运行，加强穿梭感/速度感」）。
 *
 * ## 数学构造
 *
 * 每两个节点之间是一次完整的变速：出发加速 → 中段达峰 → 接近
 * 减速。距离进度用 CSS cubic-bezier 缓动（W3C CSS Easing
 * Functions Level 1）：
 *
 *   B(t) = (1−t)³P0 + 3(1−t)²t·P1 + 3(1−t)t²·P2 + t³P3
 *   P0=(0,0), P1=(x1,0), P2=(x2,1), P3=(1,1)
 *
 * 取 y1=0、y2=1 使两端斜率 dy/dx = 0（出发/抵达速度为零、
 * 无速度阶跃），形状只剩 x1/x2 两个自由度：
 * - x1=x2=1/3、2/3 → smoothstep，峰值/均速比 1.50；
 * - x1=x2=0.5 → 峰值/均速比 2.00（穿梭感最强、jerk 系数大）；
 * - 默认 x1=0.45、x2=0.55 → 峰值/均速比约 1.82，加速度系数
 *   约 4.7（对比 minimum-jerk 五次剖面 Flash & Hogan 1985 的
 *   峰值比 1.875 / 加速度系数 5.77 / jerk 系数 60；本形状
 *   jerk 系数约 35，出发更利落、峰值对比接近）。
 * - x1<x2 对称时峰值在中点；x1≠1−x2 时峰值位置前后移
 *   （早达峰/晚达峰），Lab 可调。
 *
 * 速度钟形是缓动的导数 s′(τ)=Y′(t)/X′(t)（τ=X(t) 为归一化
 * 时间）。规划时按**距离分数** u=s(τ) 查钟形：v_target(u) =
 * gate + (vPeak−gate)·s′(τ(u))/peakRatio。u→0 时 v∝√u，
 * 即出发段近似恒加速度起步（出发即动、不等待后冲刺），
 * 与 jerk 受限追踪器（profile.ts）叠加后交付速度连续、
 * 加速度/jerk 有界。
 *
 * ## 与安全包络的关系（不冲刺、不乱飞的构造保证）
 *
 * 贝塞尔钟形只是**目标速度上限曲线**：实际 allowance =
 * min(贝塞尔钟形, 巡航上限, 曲率限速 √(aLat/κ), 切向转角率
 * 上限/κ, κ′ 侧向 jerk 限速)，再经制动/加速双向扫掠与
 * jerk 受限追踪交付。交叉帽/急弯处曲率限速自动压低速度，
 * 贝塞尔峰值不会冲进弯道；改道时以当前速度为首段速度门
 * 继承，不瞬移、不原地掉头。跨多星时每个中间星是一个
 * 「速度门」：降到 gateFraction×峰值过站（不停车），
 * 下一段重新加速——逐节点一次完整贝塞尔变速。
 */

export type BezierSpeedShape = {
  /** 控制点 P1.x（0.2–0.7）：越大出发越缓、峰值对比越强。 */
  x1: number;
  /** 控制点 P2.x（0.3–0.8）：越小接近减速越晚、峰值越靠后。 */
  x2: number;
  /** 中间星速度门占峰值比例（0.25–0.7）：过站降速不停车。 */
  gateFraction: number;
  /** 峰值速度整体缩放（0.7–1.3）：Lab 调穿梭强度。 */
  peakScale: number;
};

export const G17_BEZIER_DEFAULT: BezierSpeedShape = {
  x1: 0.45,
  x2: 0.55,
  gateFraction: 0.66,
  peakScale: 1,
};

/** Lab 预设：柔和（近 smoothstep）/ 穿梭（默认）/ 凌厉（峰值比 2）。 */
export const G17_BEZIER_PRESETS: Record<'gentle' | 'shuttle' | 'sharp', BezierSpeedShape> = {
  gentle: { x1: 0.38, x2: 0.62, gateFraction: 0.68, peakScale: 0.92 },
  shuttle: { ...G17_BEZIER_DEFAULT },
  sharp: { x1: 0.5, x2: 0.5, gateFraction: 0.45, peakScale: 1.1 },
};

function clamp(value: number, low: number, high: number): number {
  return Math.min(high, Math.max(low, value));
}

export function normalizeBezierShape(shape: Partial<BezierSpeedShape> | undefined): BezierSpeedShape {
  const base = { ...G17_BEZIER_DEFAULT, ...(shape ?? {}) };
  return {
    x1: clamp(base.x1, 0.2, 0.7),
    x2: clamp(base.x2, 0.3, 0.8),
    gateFraction: clamp(base.gateFraction, 0.25, 0.7),
    peakScale: clamp(base.peakScale, 0.7, 1.3),
  };
}

/** 贝塞尔分量：P0=0、P3=1 时的标量三次贝塞尔。 */
function bezierComponent(p1: number, p2: number, t: number): number {
  const u = 1 - t;
  return 3 * u * u * t * p1 + 3 * u * t * t * p2 + t * t * t;
}

function bezierDerivative(p1: number, p2: number, t: number): number {
  const u = 1 - t;
  return 3 * u * u * p1 + 6 * u * t * (p2 - p1) + 3 * t * t * (1 - p2);
}

export type BezierShapeMetrics = {
  /** 峰值速度 / 均速（纯缓动口径）。 */
  peakRatio: number;
  /** 峰值出现在归一化时间 τ（0.5 = 正中）。 */
  peakTau: number;
  /** 加速度系数：a_peak = coeff · L / T²。 */
  accelCoeff: number;
  /** jerk 系数：j_peak = coeff · L / T³。 */
  jerkCoeff: number;
  /** τ=1/6 时的距离分数（出发即动口径，越大起步越利落）。 */
  earlyFraction: number;
};

const TABLE_SIZE = 512;

type ShapeTable = {
  /** 距离分数 u 网格上的归一化钟形（峰值=1）。 */
  bellByDistance: Float64Array;
  metrics: BezierShapeMetrics;
};

const tableCache = new Map<string, ShapeTable>();

function shapeTable(shape: BezierSpeedShape): ShapeTable {
  const key = `${shape.x1.toFixed(4)}|${shape.x2.toFixed(4)}`;
  const cached = tableCache.get(key);
  if (cached) return cached;

  // 参数 t 网格上求 τ=X(t)、u=Y(t)、速度因子 s′=Y′/X′。
  const taus = new Float64Array(TABLE_SIZE + 1);
  const us = new Float64Array(TABLE_SIZE + 1);
  const speeds = new Float64Array(TABLE_SIZE + 1);
  let peakRatio = 0;
  let peakTau = 0.5;
  for (let i = 0; i <= TABLE_SIZE; i += 1) {
    const t = i / TABLE_SIZE;
    taus[i] = bezierComponent(shape.x1, shape.x2, t);
    us[i] = bezierComponent(0, 1, t);
    const dx = Math.max(1e-9, bezierDerivative(shape.x1, shape.x2, t));
    const dy = bezierDerivative(0, 1, t);
    speeds[i] = dy / dx;
    if (speeds[i]! > peakRatio) {
      peakRatio = speeds[i]!;
      peakTau = taus[i]!;
    }
  }
  // 加速度/jerk 系数：对 τ 有限差分（归一化 L=T=1）。
  let accelCoeff = 0;
  const accels = new Float64Array(TABLE_SIZE + 1);
  for (let i = 1; i < TABLE_SIZE; i += 1) {
    accels[i] = (speeds[i + 1]! - speeds[i - 1]!)
      / Math.max(1e-9, taus[i + 1]! - taus[i - 1]!);
    accelCoeff = Math.max(accelCoeff, Math.abs(accels[i]!));
  }
  let jerkCoeff = 0;
  for (let i = 2; i < TABLE_SIZE - 1; i += 1) {
    const jerk = (accels[i + 1]! - accels[i - 1]!)
      / Math.max(1e-9, taus[i + 1]! - taus[i - 1]!);
    jerkCoeff = Math.max(jerkCoeff, Math.abs(jerk));
  }
  let earlyFraction = 0;
  for (let i = 0; i <= TABLE_SIZE; i += 1) {
    if (taus[i]! >= 1 / 6) {
      earlyFraction = us[i]!;
      break;
    }
  }
  // 距离分数 → 归一化钟形表（u 单调，二分/线性扫描填充）。
  const bellByDistance = new Float64Array(TABLE_SIZE + 1);
  let cursor = 0;
  for (let i = 0; i <= TABLE_SIZE; i += 1) {
    const u = i / TABLE_SIZE;
    while (cursor < TABLE_SIZE && us[cursor + 1]! < u) cursor += 1;
    const u0 = us[cursor]!;
    const u1 = us[Math.min(TABLE_SIZE, cursor + 1)]!;
    const f = u1 > u0 ? clamp((u - u0) / (u1 - u0), 0, 1) : 0;
    const speed = speeds[cursor]!
      + (speeds[Math.min(TABLE_SIZE, cursor + 1)]! - speeds[cursor]!) * f;
    bellByDistance[i] = peakRatio > 0 ? speed / peakRatio : 0;
  }
  bellByDistance[0] = 0;
  bellByDistance[TABLE_SIZE] = 0;

  const table: ShapeTable = {
    bellByDistance,
    metrics: { peakRatio, peakTau, accelCoeff, jerkCoeff, earlyFraction },
  };
  tableCache.set(key, table);
  return table;
}

export function bezierShapeMetrics(shape: BezierSpeedShape): BezierShapeMetrics {
  return shapeTable(normalizeBezierShape(shape)).metrics;
}

/**
 * 距离分数 u 处的归一化贝塞尔钟形（0–1，峰值 1，两端 0）。
 * 这是「两节点中间一次完整变速」的形状函数。
 */
export function bezierBellAtDistanceFraction(
  shape: BezierSpeedShape,
  u: number,
): number {
  const { bellByDistance } = shapeTable(normalizeBezierShape(shape));
  const clamped = clamp(u, 0, 1);
  const index = Math.min(TABLE_SIZE - 1, Math.floor(clamped * TABLE_SIZE));
  const f = clamped * TABLE_SIZE - index;
  return bellByDistance[index]!
    + (bellByDistance[index + 1]! - bellByDistance[index]!) * f;
}

export type BezierSegment = {
  /** 段起止弧长（u，路线坐标）。 */
  start: number;
  end: number;
  /** 段峰值目标速度（u/s）。 */
  peakSpeed: number;
  /** 段首/段末速度门（u/s）：首末段为 0（或改道继承速度），中间星为 gate。 */
  startGate: number;
  endGate: number;
};

/**
 * 一段节点间路线的峰值速度：由加速度预算反解
 * （a_peak = accelCoeff·vPeak²/(peakRatio²·L) ≤ accelBudget），
 * 再夹在 [minPeak, maxPeak] 并乘 Lab 缩放。近距离段峰值低、
 * 时长短（不冲刺）；长段峰值高但受巡航上限封顶。
 */
export function bezierPeakSpeedForSegment(
  segmentLength: number,
  shape: BezierSpeedShape,
  options: { accelBudget?: number; minPeak?: number; maxPeak?: number } = {},
): number {
  const normalized = normalizeBezierShape(shape);
  const { peakRatio, accelCoeff } = bezierShapeMetrics(normalized);
  const length = Math.max(1, segmentLength);
  const accelBudget = options.accelBudget ?? 8;
  const fromAccel = peakRatio * Math.sqrt((accelBudget * length) / Math.max(0.5, accelCoeff));
  const peak = clamp(
    fromAccel * normalized.peakScale,
    options.minPeak ?? 5.5,
    options.maxPeak ?? 12.5,
  );
  return peak;
}

/**
 * 把整条路线按速度门切成节点段并给出每段目标速度曲线。
 * gates 为中间星在路线上的弧长（升序）；initialSpeed 为改道
 * 继承速度（首段速度门取它，目标曲线不要求瞬间刹到钟形）。
 */
export function buildBezierSegments(input: {
  routeLength: number;
  gateDistances: readonly number[];
  shape: BezierSpeedShape;
  initialSpeed?: number;
  accelBudget?: number;
  maxPeak?: number;
  minPeak?: number;
}): BezierSegment[] {
  const shape = normalizeBezierShape(input.shape);
  const length = Math.max(0, input.routeLength);
  const gates = [...input.gateDistances]
    .filter((gate) => gate > 2.5 && gate < length - 2.5)
    .sort((a, b) => a - b)
    .filter((gate, index, all) => index === 0 || gate - all[index - 1]! > 4);
  const bounds = [0, ...gates, length];
  const segments: BezierSegment[] = [];
  for (let i = 0; i < bounds.length - 1; i += 1) {
    const start = bounds[i]!;
    const end = bounds[i + 1]!;
    const peakSpeed = bezierPeakSpeedForSegment(end - start, shape, {
      accelBudget: input.accelBudget,
      maxPeak: input.maxPeak,
      // 时间拉伸重规划时上限同步缩放，下限不能顶住峰值不降。
      minPeak: input.minPeak
        ?? Math.min(5.5, (input.maxPeak ?? 12.5) * 0.45),
    });
    segments.push({
      start,
      end,
      peakSpeed,
      startGate: 0,
      endGate: 0,
    });
  }
  // 速度门：中间门 = 相邻两段较小峰值 × gateFraction（过站降速）；
  // 首门 = 继承速度（静止出发为 0），末门 = 0（平稳抵达）。
  for (let i = 0; i < segments.length; i += 1) {
    const segment = segments[i]!;
    segment.startGate = i === 0
      ? Math.max(0, input.initialSpeed ?? 0)
      : Math.min(segments[i - 1]!.peakSpeed, segment.peakSpeed) * shape.gateFraction;
    segment.endGate = i === segments.length - 1
      ? 0
      : Math.min(segment.peakSpeed, segments[i + 1]!.peakSpeed) * shape.gateFraction;
  }
  return segments;
}

/** 路线弧长 d 处的贝塞尔目标速度（u/s）。 */
export function bezierTargetSpeedAt(
  segments: readonly BezierSegment[],
  shape: BezierSpeedShape,
  distance: number,
): number {
  if (segments.length === 0) return Number.POSITIVE_INFINITY;
  const d = clamp(distance, 0, segments[segments.length - 1]!.end);
  let segment = segments[segments.length - 1]!;
  for (const candidate of segments) {
    if (d <= candidate.end || candidate === segments[segments.length - 1]) {
      segment = candidate;
      break;
    }
  }
  const span = Math.max(1e-9, segment.end - segment.start);
  const u = clamp((d - segment.start) / span, 0, 1);
  const bell = bezierBellAtDistanceFraction(shape, u);
  // 速度门之间用钟形插值：两端恰为门速，中段达峰。
  // 门速不对称时以 (1−bell) 权重在两门间过渡，保证端点精确。
  const gateBlend = segment.startGate * (1 - u) + segment.endGate * u;
  return gateBlend + (segment.peakSpeed - gateBlend) * bell;
}
