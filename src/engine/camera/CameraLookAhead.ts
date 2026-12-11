import { Vector3 } from 'three';

import { smoothstep } from '../math/easing';
import type { CameraTuning } from './CameraConfig';
import type { OrbitLeg } from '../orbit/OrbitPlan';
import type { LookField, MotionPathSource } from './MotionPathSource';

/**
 * 动态前视：决定「这一段飞行中，镜头此刻应该看向哪里」。
 *
 * 只做几何，不碰时间、不碰姿态：输入当前位置与当前轨道参数，输出一个世界坐标点。
 *
 * 四个必须处理对的情形：
 *
 * 1. **反向行程**。`OrbitSampler.tangentAt` 给的是沿 u 增大方向的切线；
 *    反向飞的时候真正的前进方向是 `-tangent`。漏掉这个符号，前视点会落到
 *    身后——镜头就会「倒着看」，实测航向误差 173°。
 *
 * 2. **伴轨偏移**。镜头中段横向贴着轨道侧面飞（`midLateral` 2.6）。
 *    若直接瞄准「最近的轨道点」，镜头会一直朝侧面偏 12°～14°，
 *    像在斜着眼睛走路。这里用「轨道点 + 镜头当前的偏移量」作目标，
 *    于是直线航段上的前视方向正好与轨道平行，不产生假侧偏。
 *
 * 3. **不越过有效轨段**。前视目标必须夹在本段的 u 区间内：
 *    越过去就会提前看见下一段的形状，短段上尤其明显（目标落在节点另一侧）。
 *
 * 4. **入场 / 收尾直线段**。它们没有主轨道参数，前视点只能沿直线取，
 *    并且不能穿过终点。
 *
 * 5. **急弯不「斜着看」**。弦角上限（`maxChord`）：前视点越远，视线与瞬时
 *    切向的夹角越大。在半径 9 个单位的弯上看向 13 个单位外，夹角就有 50°，
 *    而且那个方向在 0.3 秒内就变了——需要的角速度超过上限，镜头只能滞后。
 *    这里在超限时把前视距离往回收，直到弦角回到上限以内。
 */

export type LookAheadResult = {
  /** 世界坐标前视目标。 */
  target: Vector3;
  /** 前视目标对应的主轨道参数；直线段为 null。 */
  u: number | null;
  /** 实际前视距离（世界单位）。夹紧后可能小于请求值。 */
  distance: number;
  /** 请求的前视距离（夹紧前）。 */
  requested: number;
  /**
   * 在**最短有效前视弧长**处仍然超过 `maxChord` 的那部分（弧度，≥ 0）。
   *
   * R1-06 的契约：限幅只允许「把距离收回来」，**不许**为了满足上限去放宽上限。
   * 收到下限还不满足时，这里如实报出超出量，而不是继续缩短（那会让方向不可定义），
   * 也不是悄悄放过（那会让角速度预算失效）。
   *
   * 选填是**为了不改动既有构造点**（`CameraMotionPlan` / `CameraSpeedProfile`
   * 等处各有一个只填四个字段的临时对象）；`resolveLookAhead` 出去的每一份都填。
   */
  chordOverflowRad?: number;
};

/**
 * 前视距离：基础值 + 速度增益，夹在 [min, max] 内。
 *
 * 为什么跟着速度走：慢速短段上 16 个单位的前视会看到两段以外去，
 * 高速长段上 4 个单位的前视又等于没提前量。用「距离 + 时间」的组合，
 * 让提前量随速度自然变大，同时两端都有硬边界。
 */
export function resolveLookAheadDistance(speed: number, tuning: CameraTuning): number {
  const { lookAhead } = tuning;
  const safeSpeed = Number.isFinite(speed) ? Math.max(0, speed) : 0;
  const raw = lookAhead.base + lookAhead.speedGain * safeSpeed;
  return Math.min(lookAhead.max, Math.max(lookAhead.min, raw));
}

/**
 * 段尾收敛：把前视目标在航段末段**混向抵达构图点**（CAMERA-03-C / C04）。
 *
 * ## 它修的是哪一条链
 *
 * 旧行为在 `q → 1` 时必然退化：`far` 被夹到本段末端，`RAIL_AHEAD === RAIL_HERE`，
 * 于是目标 = `RAIL_HERE + OFFSET`，而镜头位置正是 `RAIL_HERE + OFFSET`
 * ——**前视目标与镜头位置严格重合**。`CameraOrientationSolver` 因此走
 * 「目标与镜头重合」早退（不执行限速、不执行末帧对齐），最后由
 * `CameraMotion` 的抵达分支把姿态硬拷成 `endQuaternion`：实测最大一次
 * **101.99°**（`encounter→wish`），与「预算外强制补转」是同一件事。
 *
 * ## 为什么混向「构图点」而不是「加一个极小偏移」
 *
 * 构图点就是 `endQuaternion` 的视线落点本身（`travelOrbit` 用
 * `endLookAt − finalPosition` 构造终点朝向）。让前视目标收敛到它，
 * 等于让**前视方向、抵达构图、最终姿态**在段尾成为同一个几何事实，
 * 而不是三套各自差不多的东西。加极小偏移只是把退化推远一点，
 * 语义上仍然是「看着零距离处」。
 *
 * ## 窗口为什么不从 0 开始
 *
 * `from` 取抵达融合的起点（`outroStart`），到 `to`（略早于 1）为止。
 * 于是收敛只发生在**抵达融合窗口内**，不会侵入巡航量测；`to < 1`
 * 是让姿态在最后一帧之前就已经精确落在 `endQuaternion` 上——
 * 末帧的「对齐」于是退化成一次**验证**，而不是一次补转。
 */
export type LookAheadSettle = {
  /** 构图点（世界坐标）：必须与终点朝向所用的视线落点同源。 */
  target: Vector3;
  /** 收敛起点（航段进度）。 */
  from: number;
  /** 收敛终点（航段进度，**严格小于 1**）。 */
  to: number;
  /** 本帧的航段进度 `q`。 */
  progress: number;
};

const RAIL_HERE = new Vector3();
const RAIL_AHEAD = new Vector3();
const OFFSET = new Vector3();
const CHORD = new Vector3();
const TANGENT_HERE = new Vector3();

/** 弦角限幅后允许的最短前视弧长（世界单位）：再短方向就没有意义了。 */
const MIN_CHORD_ARC = 0.6;

/**
 * 比例缩放的迭代上限。
 *
 * 小角下弦角与弧长近似成正比，一次缩放就该落到上限附近；38° → 22° 已经不算
 * 小角，所以要留出几次修正。**迭代次数不是判据**——判据是末尾那次复核：
 * 收敛不了就报 `chordOverflowRad`，绝不把「迭代跑完了」当成「限幅成功」。
 */
const CHORD_SCALE_PASSES = 8;

/** 复用的结果对象：每帧调用，不新建。读取方需要保留请自行 copy。 */
const RESULT: LookAheadResult = {
  target: new Vector3(),
  u: null,
  distance: 0,
  requested: 0,
  chordOverflowRad: 0,
};

/**
 * 直线段的前视：沿「当前点 → 终点」方向取 `requested`，且**绝不越过终点**。
 *
 * 「不越过终点」是这条规则的硬边界：越过去了，镜头就会在抵达前扭头看向
 * 星星身后的空处，最后再转回来——看起来就像到站时甩了一下头。
 */
function straightAhead(
  position: Vector3,
  target: Vector3,
  requested: number,
  out: LookAheadResult,
): LookAheadResult {
  OFFSET.subVectors(target, position);
  const remaining = OFFSET.length();

  if (remaining < 1e-9) {
    // 位置已经在终点上（收尾段的最后一帧）：目标就是终点本身，误差异常为零。
    out.target.copy(target);
    out.u = null;
    out.distance = 0;
    out.chordOverflowRad = 0;
    return out;
  }

  const step = Math.min(requested, remaining);
  out.target.copy(position).addScaledVector(OFFSET.divideScalar(remaining), step);
  out.u = null;
  out.distance = step;
  // 直线段没有「弦角」这回事：方向与路径方向共线。
  out.chordOverflowRad = 0;
  return out;
}

/**
 * 弦角限幅：把前视距离收到「视线与瞬时切向的夹角 ≤ maxChord」为止。
 *
 * 为什么不能只看距离：距离决定「看多远」，弦角决定「看得有多斜」。
 * 同一条 13 个单位的前视距离，在直线航段上弦角是 0，在半径 9 的弯上是 46°——
 * 后者不但让观众觉得镜头斜着看，还要求角速度超过上限（那个方向 0.3 秒就变了），
 * 于是镜头只能滞后。
 *
 * ## C01：为什么不再是「二分 6 次」
 *
 * 旧实现是二分：每次都把候选弧长夹到 `[MIN_CHORD_ARC, |far − here|]` 里折半。
 * 它在 **`MIN_CHORD_ARC` 这个下限处不连续**：当半径 0.29 的折角让 0.6 世界单位
 * 的弦角本身已经超过上限时，二分只能一路把 `hi` 压到 `lo`（= 下限）；
 * 而只要 `here` 稍微移动、让 0.6 处的弦角回到上限以内，返回值就跳到更大的弧长。
 * 实测 `departure→fortune` 在 `u ≈ 0.4485` 处**单帧跳 70°**——那不是「转得快」，
 * 是前视目标自己瞬移（`angDemLook` 66.8°，`lookError` 12.3° → 81.5°）。
 * 42 条航段的巡航误差峰 100°+ 全部落在这种跳变上。
 *
 * 新实现用**比例缩放**：弦角与弧长在小角下近似成正比，于是按 `maxChord / angle`
 * 缩弧长，迭代两次。它在 `here` 上是连续的（没有阈值的折半），下限处只剩一个
 * 斜率折点，不再是阶跃。方向因此连续，角速度不再是「一帧 70°」。
 */
function limitChord(
  sampler: MotionPathSource,
  here: number,
  far: number,
  sign: number,
  low: number,
  high: number,
  maxChord: number,
): { u: number; overflowRad: number } {
  const span = Math.abs(far - here);
  if (!(maxChord > 0) || span < 1e-9) {
    return { u: far, overflowRad: 0 };
  }

  // 下限必须是**同一个空间**里的量，而且要用**本段的局部标度**换算。
  //
  // 旧写法 `Math.min(MIN_CHORD_ARC, span)` 把 0.6 **世界单位**直接当成了
  // 0.6 **参数 u**：在总长 148.9 的轨道上 0.6 u 是 89 世界单位，于是下限
  // 永远大于请求弧长（16 世界单位 ≈ 0.107 u），比例缩放每次都被 `Math.max`
  // 夹回原值——限幅形同虚设。实测：`QUARTER_ARC` 夹具上弦角 **34.55°**，
  // 上限 22°，前视距离 14.77 与「完全不限幅」逐位相同；42 条航段上同样一次
  // 都没生效（`maxChord` 从来没起过作用）。
  //
  // 用全局 `totalLength` 换算也不够：`u` 在各段上的世界密度不同（入场段、
  // 半径 0.29 的折角段差一个量级）。这里直接用**实测弦长**定标：
  // 先把整段请求弧长的弦量出来，再按 `MIN_CHORD_ARC / 弦长` 同比缩。
  sampler.railPointAt(here, RAIL_HERE);
  sampler.tangentAt(here, TANGENT_HERE);
  if (sign < 0) TANGENT_HERE.negate();

  const uAt = (arcU: number): number => Math.min(high, Math.max(low, here + sign * arcU));

  /** 在参数弧长 `arcU` 处量弦长与弦角；弦长退化时 `angle` 为 `null`。 */
  const probe = (arcU: number): { u: number; chord: number; angle: number | null } => {
    const u = uAt(arcU);
    sampler.railPointAt(u, RAIL_AHEAD);
    CHORD.subVectors(RAIL_AHEAD, RAIL_HERE);
    const chord = CHORD.length();
    if (chord < 1e-6) return { u, chord, angle: null };
    CHORD.divideScalar(chord);
    return { u, chord, angle: TANGENT_HERE.angleTo(CHORD) };
  };

  const full = probe(span);
  if (full.angle === null) return { u: full.u, overflowRad: 0 };
  const minArcU =
    full.chord > MIN_CHORD_ARC ? span * (MIN_CHORD_ARC / full.chord) : span;

  // ① 比例缩放：弦角 ∝ 弧长（小角），按超出比例收，连续无阶跃。
  //
  // **不做二分。** C01 已经用实测否掉了二分：二分在「下限处弦角仍超限」的
  // 边界上会一帧跳到下限、下一帧跳回大弧长，实测 `departure→fortune` 在
  // `u ≈ 0.4485` 单帧跳 70°。比例缩放没有阈值，`here` 连续时返回值也连续。
  // 于是这里改成「多迭代 + 末尾复核」，而不是「迭代跑完就当成功」。
  let arc = span;
  let angle = full.angle;
  for (let step = 0; step < CHORD_SCALE_PASSES; step += 1) {
    if (angle <= maxChord) return { u: uAt(arc), overflowRad: 0 };
    const scaled = arc * (maxChord / angle);
    const next = Math.max(minArcU, scaled);
    if (!(Math.abs(next - arc) > 1e-12)) {
      arc = next;
      break;
    }
    arc = next;
    const probed = probe(arc).angle;
    if (probed === null) return { u: uAt(arc), overflowRad: 0 };
    angle = probed;
  }

  // ② 复核：缩放只是「估」，判据是**实测弦角**。
  //
  // R1-06 要求「比例缩放后确认实际弦角满足上限」。收到下限（0.6 世界单位）
  // 仍然超限时，不再缩短——那会让方向不可定义；也不再假装成功——那会让
  // 角速度预算失效。如实报出超出量，由调用方决定是「接受」还是「换策略」。
  //
  // ## 已实测并**否决**的候选策略：把下限抬到 `lookAhead.min`（3.5）
  //
  // 动机：0.6 个单位的前视目标几乎贴在镜头上，急弯上方向每帧乱跳。
  // 实测（42 条航段、同一批轨迹）：下限抬到 3.5 之后
  // `L09` 79.76°→75.66°（抬下限之前是 38.46°）、`L20` 出发残余
  // 72.68°→42.79°（之前 8.75°），而 `L17` 71.96°→92.56°、
  // `L23` 71.74°→88.98°、`L34` 62.61°→80.83°。
  // 也就是说：抬下限**把两处回归的修复又丢了**，换来的只是别处的部分改善。
  // 两条路都通不过，说明 22° 上限与这条路径的折角半径本身冲突——
  // 那是产品参数问题（见报告 §POLICY），不是这里再调一个数能解决的。
  if (angle <= maxChord) return { u: uAt(arc), overflowRad: 0 };
  return { u: uAt(arc), overflowRad: angle - maxChord };
}

/**
 * 解析本帧的前视目标。
 *
 * @param railU   当前主轨道参数；入场 / 收尾直线段为 null
 * @param speed   本帧瞬时速度（世界单位 / 秒），参与前视距离计算
 */
export function resolveLookAhead(
  sampler: MotionPathSource,
  leg: OrbitLeg,
  position: Vector3,
  railU: number | null,
  speed: number,
  tuning: CameraTuning,
  out: LookAheadResult = RESULT,
  settle: LookAheadSettle | null = null,
): LookAheadResult {
  const requested = resolveLookAheadDistance(speed, tuning);
  out.requested = requested;

  if (leg.kind === 'entry') {
    // 直线段：沿「当前点到终点」的方向取，绝不越过终点。
    const result = straightAhead(position, leg.to, requested, out);
    return applySettle(result, position, settle);
  }

  if (railU === null) {
    // 防御分支：rail 段的调用方一定给得出 `railU`（那是它自己的运动参数）。
    // 万一没有，就退化成「朝本段终点看」，而不是沿用上一帧的目标——
    // 沿用旧目标会让视线停在上一颗星上，正是本次要消除的现象。
    const arrival = sampler.arrivalFrame(leg);
    out.u = null;
    const result = straightAhead(position, arrival ? arrival.position : position, requested, out);
    return applySettle(result, position, settle);
  }

  // 走到这里 leg 一定是 rail（entry 已在上面返回），所以 u 区间取本段两端。
  const backward = leg.backward;
  const sign = backward ? -1 : 1;
  const low = Math.min(leg.uFrom, leg.uTo);
  const high = Math.max(leg.uFrom, leg.uTo);

  const here = Math.min(high, Math.max(low, railU));
  const du = (requested / Math.max(1e-9, sampler.totalLength)) * sign;
  const far = Math.min(high, Math.max(low, here + du));
  const limited = limitChord(sampler, here, far, sign, low, high, tuning.lookAhead.maxChord);
  const ahead = limited.u;

  sampler.railPointAt(here, RAIL_HERE);
  sampler.railPointAt(ahead, RAIL_AHEAD);

  // 镜头相对轨道点的真实偏移：把它加到前视点上，方向就与轨道平行，
  // 不会因为伴轨横移而「斜着眼睛看最近的轨道点」。
  OFFSET.subVectors(position, RAIL_HERE);
  out.target.copy(RAIL_AHEAD).add(OFFSET);
  out.u = ahead;
  out.distance = RAIL_AHEAD.distanceTo(RAIL_HERE);
  out.chordOverflowRad = limited.overflowRad;
  return applySettle(out, position, settle);
}

/**
 * 把前视目标按段尾窗口混向构图点。
 *
 * 退化保护：构图点与镜头位置重合时（例如构图偏移被配成零向量），
 * **不混合**——否则会把「退化」换成另一种退化。此时保持原来的轨道前视，
 * 由 `CameraMotion` 的构图兜底分支负责终点朝向。
 */
function applySettle(
  out: LookAheadResult,
  position: Vector3,
  settle: LookAheadSettle | null,
): LookAheadResult {
  blendSettle(out.target, position, settle);
  return out;
}

/**
 * 段尾混向构图点（**唯一实现**）。
 *
 * 抽出来是因为前视方向场（`LookField`）也要走同一条收敛规则：
 * 需求积分、控制器与几何量测三处如果有三份 `smoothstep`，段尾就会各混各的。
 */
export function blendSettle(
  target: Vector3,
  position: Vector3,
  settle: LookAheadSettle | null,
): Vector3 {
  if (!settle) return target;

  const span = settle.to - settle.from;
  if (!(span > 1e-9)) return target;

  const raw = (settle.progress - settle.from) / span;
  const weight = smoothstep(0, 1, Math.min(1, Math.max(0, raw)));
  if (!(weight > 0)) return target;

  // 构图点与镜头重合：混过去只会把目标重新变回「零距离」，不混。
  if (settle.target.distanceToSquared(position) < 1e-12) return target;

  return target.lerp(settle.target, weight);
}

/**
 * 前视**方向场**的落点（`LookField` 的唯一求值入口）。
 *
 * 距离仍按速度给（`resolveLookAheadDistance`，与轨道前视同一条规则），
 * 方向来自候选自己；随后按段尾窗口混向构图点。
 */
export function resolveLookFieldTarget(
  field: LookField,
  q: number,
  position: Vector3,
  speed: number,
  tuning: CameraTuning,
  out: Vector3,
  settle: LookAheadSettle | null,
): Vector3 {
  const requested = resolveLookAheadDistance(speed, tuning);
  field.directionAt(q, position, out);
  out.multiplyScalar(requested).add(position);
  return blendSettle(out, position, settle);
}

/**
 * 前视目标在轨段上的相对位置（0 = 段首，1 = 段尾）。
 *
 * 供 Camera Lab 与验收判据使用：它同时回答了「有没有越过有效轨段」
 * 这件事——值恒在 [0, 1] 内即没越过。
 */
export function lookAheadFraction(leg: OrbitLeg, u: number | null): number | null {
  if (u === null || leg.kind !== 'rail') return null;
  const low = Math.min(leg.uFrom, leg.uTo);
  const high = Math.max(leg.uFrom, leg.uTo);
  const span = high - low;
  if (span < 1e-9) return 0;
  return Math.min(1, Math.max(0, (u - low) / span));
}
