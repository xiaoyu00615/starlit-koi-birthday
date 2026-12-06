import { Vector3 } from 'three';

import { clamp01, lerp, smoothstep } from '../math/easing';
import { horizontalPerpendicular, WORLD_UP } from '../math/vector';
import { CAMERA_TUNING, type CameraTuning } from '../camera/CameraConfig';

import type { OrbitLeg, OrbitPlan } from './OrbitPlan';

/**
 * 伴轨偏移（companion offset）参数。
 *
 * 摄像机的实际位置 = 轨道点 + 这组偏移。偏移量是
 * `u`、`s` 的确定函数，所以「镜头离金轨多远」可以逐帧算出来、也能被测住：
 *
 * - 端点（s = 0 / 1）：后撤 `arrivalDistance`、抬升 `arrivalRise`、无横向 →
 *   与 `OrbitStance` 完全重合（抵达构图就是它，不存在第二套机位定义）；
 * - 中段：后撤、抬升、横向都收小，金轨从镜头侧前方掠过，
 *   既不会穿过镜头近平面，也不会让镜头偏离到「看不见轨」。
 */
export const COMPANION = {
  /** 段中段沿切向的后撤。 */
  midPullBack: 2.2,
  /** 段中段的抬升。 */
  midRise: 0.5,
  /** 段中段的横向偏移（世界单位）。 */
  midLateral: 2.6,
  /** 端点收拢区间占整段的比例。 */
  edge: 0.18,
  /**
   * 偏移上界（世界单位）。
   *
   * 端点偏移是 `−T·arrivalDistance + UP·arrivalRise`，模长
   * = √(d² + r² − 2·d·r·T.y)。切向水平时退化成 √(7.2² + 0.85²) ≈ 7.25，
   * 但真实航线里个别航段的切向竖直分量到 −0.6，实测端点偏移 7.81 ——
   * 早期把上界写成 7.25 是漏掉了 T.y 这一项。
   * 因为 |T.y| ≤ 1，解析上确界就是 d + r，取它作为验收上界。
   */
  maxOffset: CAMERA_TUNING.arrivalDistance + CAMERA_TUNING.arrivalRise,
} as const;

/** 端点权值：s = 0 / 1 时为 1，进入中段后衰减到 0。 */
export function edgeWeight(s: number): number {
  const clamped = clamp01(s);
  const distance = Math.min(clamped, 1 - clamped);
  return 1 - smoothstep(0, COMPANION.edge, distance);
}

export type OrbitCameraSample = {
  /** 轨道点（可见星轨上的一点）。入场段时就是引导线上的点。 */
  rail: Vector3;
  /** 路径切向。 */
  tangent: Vector3;
  /** 摄像机应该在的位置 = rail + 伴轨偏移。 */
  position: Vector3;
  /** 本帧对应的主轨道等弧长参数；入场段没有主轨道参数，为 null。 */
  u: number | null;
  /** 伴轨偏移的设计模长（入场段恒为 0：位置就在引导线上）。 */
  offset: number;
};

/**
 * 轨道取位采样器。
 *
 * 只依赖计划与一段腿（leg），不持有相机对象，也不做缓动——
 * 缓动与时间推进属于 `CameraMotion`，两者职责分开才好分别测试。
 */
export class OrbitSampler {
  private readonly plan: OrbitPlan;
  private readonly tuning: CameraTuning;

  private readonly rail = new Vector3();
  private readonly tangent = new Vector3();
  private readonly position = new Vector3();
  private readonly lateral = new Vector3();
  private readonly offset = new Vector3();
  /** 供 `distanceToRail` 使用的独立临时量，避免覆盖 result.rail。 */
  private readonly probe = new Vector3();
  /** 供 `tangentAt` 复用的两个采样点（three 的 getTangent 内部会各建一个）。 */
  private readonly tangentA = new Vector3();
  private readonly tangentB = new Vector3();

  private readonly result: OrbitCameraSample = {
    rail: this.rail,
    tangent: this.tangent,
    position: this.position,
    u: 0,
    offset: 0,
  };

  constructor(plan: OrbitPlan, tuning: CameraTuning = CAMERA_TUNING) {
    this.plan = plan;
    this.tuning = tuning;
  }

  /** 取 s ∈ [0,1] 处的摄像机位姿（不含偏离补偿）。 */
  sample(leg: OrbitLeg, s: number): OrbitCameraSample {
    const clamped = clamp01(s);

    if (leg.kind === 'entry') {
      // 入场段：位置就在**被画出来的**引导线上，因此没有主轨道参数。
      // 这里不借用 `uFrom/uTo` 伪造一个固定的 u——那正是「镜头与可见轨迹
      // 脱节」的来源：遥测里 u 不动，画面上却走了二十多个世界单位。
      this.rail.lerpVectors(leg.from, leg.to, clamped);
      this.tangent.subVectors(leg.to, leg.from).normalize();
      this.position.copy(this.rail);
      this.result.u = null;
      this.result.offset = 0;
      return this.result;
    }

    const u = leg.uFrom + (leg.uTo - leg.uFrom) * clamped;

    this.plan.curve.getPointAt(u, this.rail);
    this.tangentAt(u, this.tangent);

    const weight = edgeWeight(clamped);
    const pullBack = lerp(COMPANION.midPullBack, this.tuning.arrivalDistance, weight);
    const rise = lerp(COMPANION.midRise, this.tuning.arrivalRise, weight);
    const lateralAmount = COMPANION.midLateral * (1 - weight);

    // 水平垂线自带竖直退化保护，也不分配临时对象（每帧调用）。
    horizontalPerpendicular(this.tangent, this.lateral);

    this.offset
      .copy(this.tangent)
      .multiplyScalar(-pullBack)
      .addScaledVector(WORLD_UP, rise)
      .addScaledVector(this.lateral, lateralAmount);

    this.position.copy(this.rail).add(this.offset);

    this.result.u = u;
    this.result.offset = this.offset.length();

    return this.result;
  }

  /** 轨道参数 u 处的轨道点（可见星轨上的点）；u 越界夹紧。 */
  railPointAt(u: number, out = new Vector3()): Vector3 {
    return this.plan.curve.getPointAt(clamp01(u), out);
  }

  /**
   * 轨道参数 u 处的切向，**数学上与 `curve.getTangentAt(u, out)` 完全一致**，
   * 但每帧零分配。
   *
   * three 的 `Curve#getTangent` 用 `getPoint(t1)` / `getPoint(t2)` 各建一个
   * Vector3（没传 target），每帧采一次就是两个临时对象、60fps 下 120 个/秒。
   * 这里把同样的有限差分写在两个常驻临时量上：同一个 delta、同一段 t 夹紧、
   * 同一个归一化，结果逐位相同（`OrbitSampler.test.ts` 用 1e-12 对账）。
   */
  tangentAt(u: number, out = new Vector3()): Vector3 {
    const curve = this.plan.curve;
    // @types/three 把第二参标成必填，但实现里是 `if (distance) … else u * total`；
    // 传 NaN（falsy）走的就是 u 分支，与 `getTangentAt` 内部的调用逐位等价。
    const t = curve.getUtoTmapping(clamp01(u), Number.NaN);
    const delta = 1e-4;
    const t1 = Math.max(0, t - delta);
    const t2 = Math.min(1, t + delta);

    curve.getPoint(t1, this.tangentA);
    curve.getPoint(t2, this.tangentB);

    return out.copy(this.tangentB).sub(this.tangentA).normalize();
  }

  /**
   * 某个位置到轨道参数 u 处轨道点的**真实距离**。
   *
   * u 为 null 表示「当前没有主轨道参考位置」（入场段 / 全景机位），
   * 此时返回 null 而不是 0——不存在的距离不能被伪造成 0。
   */
  distanceToRail(u: number | null, position: Vector3): number | null {
    if (u === null) {
      return null;
    }
    return this.railPointAt(u, this.probe).distanceTo(position);
  }

  /** 某个节点停靠位姿是否与计划严格一致（供测试与调试使用）。 */
  stanceOf(nodeId: string): Vector3 | null {
    const stance = this.plan.stances.get(nodeId);
    return stance ? stance.position : null;
  }
}
