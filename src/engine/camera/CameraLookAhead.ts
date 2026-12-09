import { Vector3 } from 'three';

import { smoothstep } from '../math/easing';
import type { CameraTuning } from './CameraConfig';
import type { OrbitLeg } from '../orbit/OrbitPlan';
import type { OrbitSampler } from '../orbit/OrbitSampler';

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

/** 复用的结果对象：每帧调用，不新建。读取方需要保留请自行 copy。 */
const RESULT: LookAheadResult = {
  target: new Vector3(),
  u: null,
  distance: 0,
  requested: 0,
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
    return out;
  }

  const step = Math.min(requested, remaining);
  out.target.copy(position).addScaledVector(OFFSET.divideScalar(remaining), step);
  out.u = null;
  out.distance = step;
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
  sampler: OrbitSampler,
  here: number,
  far: number,
  sign: number,
  low: number,
  high: number,
  maxChord: number,
): number {
  const span = Math.abs(far - here);
  if (!(maxChord > 0) || span < 1e-9) {
    return far;
  }

  // 下限：再短方向就没有意义了（弦长趋零时方向不可定义）。
  // 取「请求弧长」与常量里的较小者，避免在极短段上把下限顶到段外。
  const minArc = Math.min(MIN_CHORD_ARC, span);
  let arc = span;

  for (let step = 0; step < 3; step += 1) {
    const u = Math.min(high, Math.max(low, here + sign * arc));
    sampler.railPointAt(here, RAIL_HERE);
    sampler.railPointAt(u, RAIL_AHEAD);
    CHORD.subVectors(RAIL_AHEAD, RAIL_HERE);

    if (CHORD.lengthSq() < 1e-12) {
      return u;
    }

    CHORD.normalize();
    sampler.tangentAt(here, TANGENT_HERE);
    if (sign < 0) TANGENT_HERE.negate();

    const angle = TANGENT_HERE.angleTo(CHORD);
    if (angle <= maxChord) {
      // 记住夹紧后的**实际**弧长：`u` 可能被 `[low, high]` 夹过。
      arc = Math.abs(u - here);
      break;
    }

    // 比例缩放：弦角 ∝ 弧长（小角），按超出比例收，连续无阶跃。
    const scaled = arc * (maxChord / angle);
    if (!(Math.abs(scaled - arc) > 1e-6)) {
      break;
    }
    arc = Math.max(minArc, scaled);
  }

  return Math.min(high, Math.max(low, here + sign * arc));
}

/**
 * 解析本帧的前视目标。
 *
 * @param railU   当前主轨道参数；入场 / 收尾直线段为 null
 * @param speed   本帧瞬时速度（世界单位 / 秒），参与前视距离计算
 */
export function resolveLookAhead(
  sampler: OrbitSampler,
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
  const ahead = limitChord(sampler, here, far, sign, low, high, tuning.lookAhead.maxChord);

  sampler.railPointAt(here, RAIL_HERE);
  sampler.railPointAt(ahead, RAIL_AHEAD);

  // 镜头相对轨道点的真实偏移：把它加到前视点上，方向就与轨道平行，
  // 不会因为伴轨横移而「斜着眼睛看最近的轨道点」。
  OFFSET.subVectors(position, RAIL_HERE);
  out.target.copy(RAIL_AHEAD).add(OFFSET);
  out.u = ahead;
  out.distance = RAIL_AHEAD.distanceTo(RAIL_HERE);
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
  if (!settle) return out;

  const span = settle.to - settle.from;
  if (!(span > 1e-9)) return out;

  const raw = (settle.progress - settle.from) / span;
  const weight = smoothstep(0, 1, Math.min(1, Math.max(0, raw)));
  if (!(weight > 0)) return out;

  // 构图点与镜头重合：混过去只会把目标重新变回「零距离」，不混。
  if (settle.target.distanceToSquared(position) < 1e-12) return out;

  out.target.lerp(settle.target, weight);
  return out;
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
