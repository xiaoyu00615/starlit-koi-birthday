import { Vector3 } from 'three';

import { clamp01, lerp, smoothstep } from '../math/easing';
import { horizontalPerpendicular, WORLD_UP } from '../math/vector';
import { CAMERA_TUNING, type CameraTuning } from '../camera/CameraConfig';

import { resolveArrivalFrame, type ArrivalFrame, type OrbitLeg, type OrbitPlan } from './OrbitPlan';

/**
 * 伴轨偏移（companion offset）参数。
 *
 * 摄像机的实际位置 = 轨道点 + 这组偏移。偏移量是 `u`、`s` 的确定函数，
 * 所以「镜头离金轨多远」可以逐帧算出来、也能被测住：
 *
 * - 端点（s = 0 / 1）：与出发 / 抵达机位**严格重合**——抵达构图就是它，
 *   不存在第二套机位定义；
 * - 中段：后撤、抬升、横向都收小，金轨从镜头侧前方掠过，
 *   既不会穿过镜头近平面，也不会让镜头偏离到「看不见轨」。
 *
 * 这组常量是 `CAMERA_TUNING.companion` 的默认快照，供测试与既有调用方使用；
 * 真正的运行值一律从 `tuning.companion` 读，这样 Camera Lab 改参数才会生效。
 */
export const COMPANION = {
  ...CAMERA_TUNING.companion,
  /**
   * **端点**偏移的上界（世界单位）。
   *
   * 端点偏移是 `−T·arrivalDistance + UP·arrivalRise`，模长
   * = √(d² + r² − 2·d·r·T.y)。切向水平时退化成 √(7.2² + 0.85²) ≈ 7.25，
   * 但真实航线里个别航段的切向竖直分量到 −0.6，实测端点偏移 7.81 ——
   * 早期把上界写成 7.25 是漏掉了 T.y 这一项。
   * 因为 |T.y| ≤ 1，解析上确界就是 d + r。
   *
   * 注意这只是**端点**的上界。段首 / 段尾锚定的对象是一个**固定点**，
   * 而轨道点还在前进，于是锚定窗口内的偏移会超过这个数
   * （实测 8.11 > 8.05）。整段的验收上界见 `OrbitSampler.maxOffset`。
   */
  endpointOffset: CAMERA_TUNING.arrivalDistance + CAMERA_TUNING.arrivalRise,
} as const;

/**
 * 端点权值：s = 0 / 1 时为 1，进入中段后衰减到 0。
 *
 * `edge` 可覆盖：Camera Lab 里能把它从 0.05 拖到 0.45，
 * 观察「收拢区」变宽变窄时端点附近的手感。
 */
export function edgeWeight(s: number, edge: number = COMPANION.edge): number {
  const clamped = clamp01(s);
  const distance = Math.min(clamped, 1 - clamped);
  return 1 - smoothstep(0, edge, distance);
}

/** 只在段首附近非零的权值（用于把偏移锚到出发机位）。 */
function startWeight(s: number, edge: number): number {
  return 1 - smoothstep(0, edge, clamp01(s));
}

/** 只在段尾附近非零的权值（用于把偏移锚到抵达机位）。 */
function endWeight(s: number, edge: number): number {
  return smoothstep(1 - edge, 1, clamp01(s));
}

export type OrbitCameraSample = {
  /** 轨道点（可见星轨上的一点）。入场段时就是引导线上的点。 */
  rail: Vector3;
  /** 路径切向（沿 u 增大方向；**反向行程还要取负**才是前进方向）。 */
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
  private tuning: CameraTuning;

  private readonly rail = new Vector3();
  private readonly tangent = new Vector3();
  private readonly travel = new Vector3();
  private readonly position = new Vector3();
  private readonly lateral = new Vector3();
  private readonly offset = new Vector3();
  private readonly midOffset = new Vector3();
  private readonly endOffset = new Vector3();
  private readonly startAnchor = new Vector3();
  private readonly scratch = new Vector3();
  /** 抵达机位按 leg 缓存：段尾窗口里每帧都要用，没必要每帧重建。 */
  private cachedLeg: OrbitLeg | null = null;
  private cachedFrame: ArrivalFrame | null = null;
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

  /**
   * 换参数（Camera Lab 用）。
   *
   * 只换 tuning 引用，不重建曲线：伴轨偏移是**逐样本读取**的，所以下一次
   * `sample()` 就用新值；而停靠位几何在计划里，不在这个类里——改它需要
   * 重建计划（见 `reloadRequiredKeys`）。
   */
  setTuning(tuning: CameraTuning): void {
    this.tuning = tuning;
  }

  /** 轨道总弧长：前视距离换算成 u 增量时需要。 */
  get totalLength(): number {
    return this.plan.totalLength;
  }

  /**
   * 整段伴轨偏移的验收上界（跟随 tuning 与本条轨道的弧长，不是常量快照）。
   *
   * 端点形态是 `endpointOffset`；段首 / 段尾的锚定则把位置拉向一个**固定点**，
   * 而轨道点仍在前进——在 `edge` 这个窗口内，偏移最多再长出一个
   * 「窗口内轨道前进量」，即 `edge × 弧长`。
   * 实测 alpha→gamma：8.11（本式给 8.05 + 0.18×23.4 ≈ 12.3）。
   */
  get maxOffset(): number {
    return COMPANION.endpointOffset + COMPANION.edge * this.plan.totalLength;
  }

  /**
   * 取 s ∈ [0,1] 处的摄像机位姿（不含偏离补偿）。
   *
   * 偏移的构造顺序是「先算中段形态，再向两端锚定」：
   * - 中段：沿**前进方向**后撤 + 抬升 + 横向偏移；
   * - 段首：锚到出发机位（`stanceOf(leg.fromId)`，自由改道时没有锚点则保持中段形态，
   *   由 `CameraMotion` 的偏离补偿接上）；
   * - 段尾：锚到抵达机位（反向时是镜像位，见 `resolveArrivalFrame`）。
   *
   * 为什么必须显式锚定：反向航段的出发机位在轨道点的 `-tangent` 侧，
   * 而抵达机位在 `+tangent` 侧——两者不在同一侧，靠一个「沿切向后撤」的
   * 公式算不出来。硬用一个公式的结果就是镜头飞过星星再回头。
   */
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

    // 前进方向：反向行程就是切向取负。伴轨偏移必须跟着它，
    // 否则反向航段的镜头会「倒着挂在轨道上」。
    this.travel.copy(this.tangent);
    if (leg.backward) this.travel.negate();

    const { companion } = this.tuning;
    const weight = edgeWeight(clamped, companion.edge);
    const pullBack = lerp(companion.midPullBack, this.tuning.arrivalDistance, weight);
    const rise = lerp(companion.midRise, this.tuning.arrivalRise, weight);
    const lateralAmount = companion.midLateral * (1 - weight);

    // 水平垂线自带竖直退化保护，也不分配临时对象（每帧调用）。
    horizontalPerpendicular(this.travel, this.lateral);

    this.midOffset
      .copy(this.travel)
      .multiplyScalar(-pullBack)
      .addScaledVector(WORLD_UP, rise)
      .addScaledVector(this.lateral, lateralAmount);

    this.offset.copy(this.midOffset);

    const startW = startWeight(clamped, companion.edge);
    if (startW > 0) {
      const stance = this.plan.stances.get(leg.fromId);
      if (stance) {
        this.startAnchor.copy(stance.position);
        this.scratch.subVectors(this.startAnchor, this.rail);
        this.offset.lerp(this.scratch, startW);
      }
    }

    const endW = endWeight(clamped, companion.edge);
    if (endW > 0) {
      const frame = this.arrivalFrameFor(leg);
      if (frame) {
        // 抵达机位相对**本段终点**轨道点的偏移：段尾偏移必须精确复现它，
        // 否则 `CameraMotion` 的末帧对齐会变成一次瞬移。
        this.railPointAt(leg.uTo, this.scratch);
        this.endOffset.subVectors(frame.position, this.scratch);
        this.offset.lerp(this.endOffset, endW);
      }
    }

    this.position.copy(this.rail).add(this.offset);

    this.result.u = u;
    this.result.offset = this.offset.length();

    return this.result;
  }

  /**
   * 抵达机位（含反向镜像）。上层用它对齐终点，不需要自己判断方向。
   *
   * 结果按 leg 缓存：`sample()` 在段尾窗口里每帧都要用到它，
   * 每帧重建一组 Vector3 是没必要的开销。
   */
  arrivalFrame(leg: OrbitLeg): ArrivalFrame | null {
    return this.arrivalFrameFor(leg);
  }

  private arrivalFrameFor(leg: OrbitLeg): ArrivalFrame | null {
    if (this.cachedLeg === leg && this.cachedFrame) return this.cachedFrame;

    let frame: ArrivalFrame | null;
    if (leg.kind === 'entry') {
      // 直线段：终点就是这一段自己声明的 `to`（入场 / 收尾 / 改道都一样）。
      const direction = this.scratch.subVectors(leg.to, leg.from);
      if (direction.lengthSq() < 1e-12) {
        frame = null;
      } else {
        frame = {
          position: leg.to.clone(),
          railPoint: leg.to.clone(),
          travelDirection: direction.clone().normalize(),
          u: leg.arrivalU,
        };
      }
    } else {
      frame = resolveArrivalFrame(this.plan, leg.toId, leg.backward, this.tuning);
    }

    this.cachedLeg = leg;
    this.cachedFrame = frame;
    return frame;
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
