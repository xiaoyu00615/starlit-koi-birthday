import { Vector3 } from 'three';

import type { ArrivalFrame, OrbitLeg, OrbitPlan } from '../orbit/OrbitPlan';
import type { OrbitCameraSample, OrbitSampler } from '../orbit/OrbitSampler';
import type { CameraTuning } from './CameraConfig';
import type { CameraPathCandidate } from './CameraPathCandidates';

/**
 * **运动中「位置从哪来」的唯一接口**（M01-CAMERA-03-C-R2-REVIEW-FIX §4）。
 *
 * ## 为什么要有这一层
 *
 * 在 G4 / G5 接入之前，整条链路（`CameraMotion` → `CameraMotionDemand` →
 * `CameraMotionPlan` → `CameraOrientation`）把 `OrbitSampler` 的类型写死在各处。
 * 于是「换一条镜头路径」只能换一张轨道曲线，而**不能**只换镜头自己那条线：
 * 可见星轨与镜头路径在类型上是同一个东西。
 *
 * 这一层把「采样出来的位置 / 轨道点 / 切向 / 轨道参数」收成一个结构接口。
 * `OrbitSampler` 原样满足它（结构类型，零改动），`CandidatePathSource` 则是
 * 「位置来自候选曲线、轨道点仍来自金轨」的那种实现。
 *
 * ## 它**不**做什么
 *
 * - 不含时间：`sample` 的第二参是**空间进度 q**，不是秒。时间映射仍由
 *   `CameraMotionPlan` 持有（B01 的分离不许在这里破）。
 * - 不含朝向：`forwardAt` 属于候选自己的方向场，是**前视方向**，不是交付姿态。
 * - 不复制需求积分：`CameraMotionDemand` 仍然只调 `sample`，
 *   所以 G4 / G5 用的是同一份逐区间数据建出来的时间表（E01）。
 */
export type MotionPathSource = {
  /** 取 `q ∈ [0,1]` 处的采样（返回**共享缓冲**，读取方需当场复制）。 */
  sample(leg: OrbitLeg, q: number, override?: CameraTuning): OrbitCameraSample;
  /** 抵达机位（含反向镜像）。 */
  arrivalFrame(leg: OrbitLeg, override?: CameraTuning): ArrivalFrame | null;
  /** 轨道参数 `u` 处的可见星轨点。 */
  railPointAt(u: number, out?: Vector3): Vector3;
  /** 轨道参数 `u` 处的切向（沿 `u` 增大方向）。 */
  tangentAt(u: number, out?: Vector3): Vector3;
  /** 某个位置到轨道参数 `u` 处轨道点的真实距离；`u === null` 时返回 null。 */
  distanceToRail(u: number | null, position: Vector3): number | null;
  /** 整条轨道弧长。 */
  readonly totalLength: number;
  /** 底层轨道计划（路径计划要把节点几何记进账本）。 */
  readonly orbitPlan: OrbitPlan;
  /** 伴轨偏移的验收上界。 */
  readonly maxOffset: number;
  /**
   * **路径身份**（IF04）：`rail` 或 `candidate:<曲线指纹>`。
   *
   * 为什么不能只靠 `totalLength` + `u` 区间：G4 / G5 换的是镜头自己那条线，
   * 轨道、`u` 区间、伴轨参数全都不变。缺了它，「计划用的哪条路」在审计里
   * 就答不出来——`pathFingerprint` 会把两个不同的计划压成同一个数。
   *
   * 同一条曲线必须得到同一个身份：所以 G4 与 G5（同路径、不同前视）在这里
   * 相同，差别在 `LookField.id` 上。
   */
  readonly pathSourceId: string;
};

/**
 * **前视方向场**：`q` 处的「往哪里看」。
 *
 * 它只回答方向（单位向量），不含距离、不含姿态、不含限速。距离仍由
 * `resolveLookAheadDistance` 按速度给；姿态仍由 `CameraOrientationSolver` 解。
 *
 * 为什么必须显式传进需求积分与控制器：G5 的定义就是「前视方向不等于瞬时切向」。
 * 如果只在渲染那一层改前视，需求积分算的是另一套方向，时长预算就会按
 * 「旧前视」定，然后控制器执行「新前视」——那正是 R1 反复修的「两套口径」。
 */
export type LookField = {
  /** 身份（进计划签名，防止「计划说 A、执行 B」）。 */
  readonly id: string;
  /** 从 `position` 指向的方向（单位向量）。 */
  directionAt(q: number, position: Vector3, out: Vector3): Vector3;
};

function clamp01(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return value < 0 ? 0 : value > 1 ? 1 : value;
}

/**
 * 候选路径的采样源：**位置来自候选**，轨道点 / 抵达机位 / 轨道参数来自金轨。
 *
 * 三件事必须同时成立，否则「候选」就成了另一条假轨道：
 *
 * 1. `position` 必须逐点等于 `candidate.positionAt(q)`——控制器走的路就是
 *    实验台画出来的那条线；
 * 2. `rail` 必须逐点等于金轨点——`offset` 才有意义，`railOffset` 才量得到
 *    「镜头离星轨多远」；
 * 3. `u` 必须与 `q` 单调对应——前视弧长换算、按轨道参数取景、场景高亮都靠它。
 *
 * `tangent` 的符号约定与 `OrbitSampler` 完全一致（沿 `u` 增大方向），
 * 所以 `evaluatePathInto` 里那句 `backward → negate` 对候选同样成立。
 */
export class CandidatePathSource implements MotionPathSource {
  private readonly position = new Vector3();
  private readonly rail = new Vector3();
  private readonly tangent = new Vector3();
  private readonly tangentOut = new Vector3();
  private readonly ahead = new Vector3();
  private readonly behind = new Vector3();

  private readonly result: OrbitCameraSample = {
    rail: this.rail,
    tangent: this.tangent,
    position: this.position,
    u: 0,
    offset: 0,
  };

  constructor(
    private readonly candidate: CameraPathCandidate,
    private readonly base: OrbitSampler,
  ) {}

  get totalLength(): number {
    return this.base.totalLength;
  }

  get orbitPlan(): OrbitPlan {
    return this.base.orbitPlan;
  }

  get maxOffset(): number {
    return this.base.maxOffset;
  }

  get pathSourceId(): string {
    return `candidate:${this.candidate.curveFingerprint.toString(16)}`;
  }

  sample(leg: OrbitLeg, q: number, override?: CameraTuning): OrbitCameraSample {
    const clamped = clamp01(q);
    this.candidate.positionAt(clamped, this.position);
    this.candidate.railAt(clamped, this.rail);

    // 切向用候选自身的位置中心差分：G4/G5 的路径已经不是金轨，
    // 拿金轨切向会让「前进方向」指向别处（反向段更明显）。
    const step = 1e-4;
    this.candidate.positionAt(Math.max(0, clamped - step), this.behind);
    this.candidate.positionAt(Math.min(1, clamped + step), this.ahead);
    this.tangentOut.subVectors(this.ahead, this.behind);
    if (this.tangentOut.lengthSq() < 1e-18) {
      // 退化（首尾重合）：退回候选自己的前视方向，绝不返回零向量。
      this.candidate.forwardAt(clamped, this.tangentOut);
    }
    this.tangentOut.normalize();

    // 采样器约定：沿 `u` 增大方向；反向行程由调用方取负。
    this.tangent.copy(this.tangentOut);
    if (leg.kind === 'rail' && leg.backward) this.tangent.negate();

    this.result.u = leg.kind === 'rail' ? leg.uFrom + (leg.uTo - leg.uFrom) * clamped : null;
    this.result.offset = this.position.distanceTo(this.rail);
    void override;
    return this.result;
  }

  arrivalFrame(leg: OrbitLeg, override?: CameraTuning): ArrivalFrame | null {
    return this.base.arrivalFrame(leg, override);
  }

  railPointAt(u: number, out?: Vector3): Vector3 {
    return this.base.railPointAt(u, out);
  }

  tangentAt(u: number, out?: Vector3): Vector3 {
    return this.base.tangentAt(u, out);
  }

  distanceToRail(u: number | null, position: Vector3): number | null {
    return this.base.distanceToRail(u, position);
  }
}

/**
 * 把候选自己的前视方向场包成 `LookField`。
 *
 * 注意：这是**前视方向**，不是交付姿态。G4 的 `forwardAt` 等于路径切向，
 * G5 的 `forwardAt` 是 25° 锥内的前视弦——两者都只是「看向哪」，
 * 最终姿态仍由出发 / 抵达融合与限速器决定。
 */
export function candidateLookField(candidate: CameraPathCandidate): LookField {
  return {
    id: `${candidate.meta.id}:${candidate.meta.forwardPolicy}`,
    directionAt: (q, _position, out) => out.copy(candidate.forwardAt(q)),
  };
}
