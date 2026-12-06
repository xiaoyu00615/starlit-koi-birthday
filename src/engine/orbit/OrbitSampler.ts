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
  /** 轨道点（可见星轨上的一点）。 */
  rail: Vector3;
  /** 轨道切向。 */
  tangent: Vector3;
  /** 摄像机应该在的位置 = rail + 伴轨偏移。 */
  position: Vector3;
  /** 本帧对应的等弧长参数。 */
  u: number;
  /** 伴轨偏移的模长，用于验收与调试。 */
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
    const u = leg.uFrom + (leg.uTo - leg.uFrom) * clamped;

    this.plan.curve.getPointAt(u, this.rail);
    this.plan.curve.getTangentAt(u, this.tangent);

    const weight = edgeWeight(clamped);
    const pullBack = lerp(COMPANION.midPullBack, this.tuning.arrivalDistance, weight);
    const rise = lerp(COMPANION.midRise, this.tuning.arrivalRise, weight);
    const lateralAmount = COMPANION.midLateral * (1 - weight);

    // 水平垂线自带竖直退化保护，不再二次归一化（省掉每帧一次分配）。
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

  /** 某个节点停靠位姿是否与计划严格一致（供测试与调试使用）。 */
  stanceOf(nodeId: string): Vector3 | null {
    const stance = this.plan.stances.get(nodeId);
    return stance ? stance.position : null;
  }
}
