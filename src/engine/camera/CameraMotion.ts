import { Quaternion, Vector3 } from 'three';

import { clamp, easeInOutCubic, smoothstep } from '../math/easing';
import { forwardOf, lookRotation, sameHemisphere } from '../math/vector';
import type { OrbitLeg } from '../orbit/OrbitPlan';
import { COMPANION, type OrbitSampler } from '../orbit/OrbitSampler';

export type MotionFrame = {
  /** 内部复用的向量，读取时请立即复制，不要长期持有。 */
  position: Vector3;
  quaternion: Quaternion;
  /** 0→1 的线性进度（按时间，不按弧长，便于断言单调）。 */
  progress: number;
  /** 本帧瞬时速度（世界单位 / 秒）。 */
  speed: number;
  traveling: boolean;
  /** 用户暂停：时钟冻结，位姿与剩余时间都保持不变。 */
  paused: boolean;
  /** 仅在这一帧为 true：刚刚完成一段位移。 */
  arrived: boolean;
  /** 本帧在轨道上的等弧长参数；不在主轨道上（入场段 / 全景机位）时为 null。 */
  railU: number | null;
  /**
   * 本帧「摄像机到金轨的真实距离」。
   * railU 为 null 时同样为 null —— 没有参考位置就不报距离，不伪造成 0。
   */
  railOffset: number | null;
};

export type CameraMotionOptions = {
  /** 减少动效模式：位移瞬时完成，但仍保证位姿合法。 */
  instant?: boolean;
  /** 轨道采样器：位置只能来自这里，不得由外部直接写坐标。 */
  sampler: OrbitSampler;
};

const EPS = 1e-9;
/** 偏离补偿的衰减窗口：在这段进度内把「起点偏差」抹平。 */
const JOIN_WINDOW = 0.45;

/**
 * 摄像机运动控制器。
 *
 * 设计要点：
 * - 纯时间驱动：位置完全由 elapsed / duration 决定，与帧率无关。
 * - 位置来自 `OrbitSampler`（轨道 + 伴轨偏移），所以镜头永远贴着可见星轨飞。
 * - 起点永远是「当前位姿」：若它与轨道计划不一致，用一个在 45% 进度内衰减到 0
 *   的偏离量接上轨道——不会回起点，也不会瞬移。
 * - 入场段（`kind === 'entry'`）走的是被画出来的引导线，位置由引导线本身给出，
 *   偏离量恒为 0；所以开场没有「先冲到底再停住」的死等。
 * - 朝向由起止机位的四元数球面插值推导，而不是拼接关键帧，也不会在近天底
 *   掠过的航段上绕视轴自转发散，因此不会突然转头。
 * - 暂停只冻结 elapsed：位姿、轨段、目标、剩余时间、尚未触发的抵达全部原样保留。
 *   点亮动画期间的暂停不在这一层：那时位移已经结束，由 `StarfieldStage`
 *   的阶段机（flying / igniting / settled）负责冻结。
 */
export class CameraMotion {
  private readonly sampler: OrbitSampler;
  private instant: boolean;

  private readonly position = new Vector3();
  private readonly quaternion = new Quaternion();
  private readonly previousPosition = new Vector3();

  private leg: OrbitLeg | null = null;
  private elapsed = 0;
  private duration = 0;
  private traveling = false;
  private paused = false;
  private speed = 0;
  private progress = 0;
  private railU: number | null = null;
  private railOffset: number | null = null;

  private readonly startQuaternion = new Quaternion();
  private readonly finalDirection = new Vector3();
  private readonly finalPosition = new Vector3();
  private readonly endQuaternion = new Quaternion();

  /** 起点与轨道计划的差值，在 JOIN_WINDOW 内衰减到 0。 */
  private readonly deviation = new Vector3();
  private readonly scratchForward = new Vector3();
  private readonly scratchPosition = new Vector3();

  private readonly frame: MotionFrame = {
    position: this.position,
    quaternion: this.quaternion,
    progress: 0,
    speed: 0,
    traveling: false,
    paused: false,
    arrived: false,
    railU: null,
    railOffset: null,
  };

  constructor(options: CameraMotionOptions) {
    this.instant = options.instant ?? false;
    this.sampler = options.sampler;
  }

  get isTraveling(): boolean {
    return this.traveling;
  }

  get isPaused(): boolean {
    return this.paused;
  }

  get durationSeconds(): number {
    return this.duration;
  }

  /** 剩余飞行时间：暂停时不再减少，恢复后从原处继续。 */
  get remainingSeconds(): number {
    return this.traveling ? Math.max(0, this.duration - this.elapsed) : 0;
  }

  get currentRailU(): number | null {
    return this.railU;
  }

  /**
   * 本帧摄像机到金轨的**真实距离**（不是伴轨偏移的设计值）。
   * railU 为 null 时返回 null。
   */
  getRailOffset(): number | null {
    return this.railOffset;
  }

  /** 伴轨偏移的验收上界。 */
  getMaxCompanionOffset(): number {
    return COMPANION.maxOffset;
  }

  /**
   * 当前轨道参数处的金轨点；没有轨道参数（入场段 / 全景机位）时返回 null。
   * 供上层用**实际渲染的**摄像机位置复算贴轨距离。
   */
  railPoint(out: Vector3): Vector3 | null {
    return this.railU === null ? null : this.sampler.railPointAt(this.railU, out);
  }

  getProgress(): number {
    return this.progress;
  }

  getPosition(): Vector3 {
    return this.position.clone();
  }

  getQuaternion(): Quaternion {
    return this.quaternion.clone();
  }

  /**
   * 直接落位（首帧、恢复进度、降级模式）。
   *
   * railU 给出时必须同时算出**真实**的贴轨距离：抵达停靠位离金轨是
   * `arrivalDistance` 量级，不是 0。早期这里硬写 0，等于伪造了一个
   * 「镜头就在金轨上」的距离。
   */
  setPose(position: Vector3, quaternion: Quaternion, railU: number | null = null): void {
    this.position.copy(position);
    this.previousPosition.copy(position);
    this.quaternion.copy(quaternion);
    this.traveling = false;
    this.paused = false;
    this.leg = null;
    this.speed = 0;
    this.progress = 1;
    this.railU = railU;
    this.railOffset = this.sampler.distanceToRail(railU, this.position);
    this.deviation.set(0, 0, 0);
  }

  setInstant(instant: boolean): void {
    this.instant = instant;
  }

  /**
   * 沿轨道飞一段。
   * 返回本段时长（秒），即时模式返回 0。
   */
  travelOrbit(leg: OrbitLeg, endLookAt: Vector3): number {
    this.startQuaternion.copy(this.quaternion);
    // 终点必须与这一段自己声明的终点同源：
    // - rail 段：目标节点的停靠位（`stanceOf`）；
    // - entry 段：引导线的终点。
    // 早期 entry 段固定用 `stanceOf(leg.toId)`，而引导线端点写死第一颗星，
    // 改道后两者不是同一个点，最后一帧只能靠 `position.copy(finalPosition)` 瞬移。
    this.finalPosition.copy(
      leg.kind === 'entry' ? leg.to : this.sampler.stanceOf(leg.toId) ?? this.position,
    );
    this.finalDirection.copy(endLookAt).sub(this.finalPosition);

    if (this.finalDirection.lengthSq() < 0.5) {
      this.finalDirection.copy(forwardOf(this.quaternion, this.scratchForward));
    }
    this.finalDirection.normalize();

    this.endQuaternion.copy(lookRotation(this.finalPosition, this.finalDirection).normalize());
    sameHemisphere(this.startQuaternion, this.endQuaternion);

    // 起点偏差：正常情况下为 0（摄像机就停在上一个节点的停靠位）。
    const startSample = this.sampler.sample(leg, 0);
    this.deviation.copy(this.position).sub(startSample.position);

    if (this.instant) {
      this.position.copy(this.finalPosition);
      this.previousPosition.copy(this.finalPosition);
      this.quaternion.copy(this.endQuaternion);
      this.leg = null;
      this.traveling = false;
      this.paused = false;
      this.progress = 1;
      this.speed = 0;
      this.duration = 0;
      this.elapsed = 0;
      this.railU = leg.kind === 'entry' ? leg.arrivalU : leg.uTo;
      this.railOffset = this.sampler.distanceToRail(this.railU, this.position);
      this.deviation.set(0, 0, 0);
      return 0;
    }

    this.leg = leg;
    this.duration = Math.max(EPS, leg.duration);
    this.elapsed = 0;
    this.progress = 0;
    this.speed = 0;
    this.traveling = true;
    this.paused = false;

    return this.duration;
  }

  /** 暂停：冻结时钟，其余全部保留。 */
  pause(): void {
    if (!this.traveling || this.paused) {
      return;
    }
    this.paused = true;
    this.speed = 0;
  }

  /** 恢复：从冻结的那一帧继续，不重建曲线、不回起点。 */
  resume(): void {
    if (!this.traveling || !this.paused) {
      return;
    }
    this.paused = false;
  }

  /** 中断位移，停在当前位姿。 */
  stop(): void {
    this.traveling = false;
    this.paused = false;
    this.leg = null;
    this.speed = 0;
  }

  /**
   * 推进一帧。
   * delta 为秒；异常值（NaN / 负数 / 超大）一律夹紧，防止一次卡顿把镜头甩出去。
   */
  update(delta: number): MotionFrame {
    const dt = Number.isFinite(delta) ? clamp(delta, 0, 0.1) : 0;

    this.previousPosition.copy(this.position);

    if (!this.traveling || this.leg === null) {
      this.speed = 0;
      return this.emit(false);
    }

    if (this.paused) {
      // 冻结：位置、朝向、elapsed、轨段、目标全部不动。
      this.speed = 0;
      return this.emit(false);
    }

    const leg = this.leg;

    this.elapsed = Math.min(this.elapsed + dt, this.duration);
    const raw = this.duration > EPS ? this.elapsed / this.duration : 1;
    const eased = easeInOutCubic(raw);
    this.progress = raw;

    const sample = this.sampler.sample(leg, eased);

    // 偏离补偿：段首为满额（正好等于用户此刻看到的位姿），45% 后归零。
    const join = smoothstep(0, JOIN_WINDOW, eased);
    const residual = 1 - join;

    this.scratchPosition.copy(sample.position);
    if (residual > 0) {
      this.scratchPosition.addScaledVector(this.deviation, residual);
    }
    this.position.copy(this.scratchPosition);

    this.railU = sample.u;
    // 真实距离：不是「伴轨偏移的设计值」，而是本帧镜头到轨道点的实际距离。
    // 接轨（起点与计划不一致）的窗口里这个数会偏大，这正是复审想看到的。
    this.railOffset = sample.u === null ? null : this.position.distanceTo(sample.rail);

    // 朝向 = 起止机位的一次四元数球面插值。
    //
    // 为什么不是「出发视线 → 前进切线 → 终点视线」的三段串联：
    // 抵达机位都在节点后方，终点视线几乎总是指向航线纵深（同为 -Z 方向），
    // 而反向行程（点回身后的一颗星）的切线恰好反向。把切线当中间航点，
    // 镜头就必须先转 180° 再转回来——实测单帧转角可达 96°。
    //
    // 为什么也不是「视线方向 slerp + 世界向上建基」：
    // 本项目的星体分布在很大的垂直区间里，个别航段的视线会掠过近天底
    // （实测俯仰 -79°）。这时「世界向上」在视轴上投影几乎为零，基向量
    // 绕视轴的自转速度发散，实测单帧转角尖峰达 29.8°（约 1700°/s），
    // 肉眼就是镜头猛地一扭。改成直接插值四元数后，角速度只由两端夹角与
    // 权重曲线决定，全程恒定且有界，端点与原来逐位相同。
    //
    // 权重按线性时间来取，不用 `eased`：`easeInOutCubic` 与 smoothstep 的
    // 峰值都在中点，两者相乘会把角速度峰值放大到 4.5 倍——在 140° 的回头
    // 航段上实测 8.6°/帧（约 520°/s）。改用 raw 后只剩 smoothstep 一个峰，
    // 同段实测 2.7°/帧，转身均匀铺满整段，不再在中点甩一下。
    const settleWeight = smoothstep(0.05, 0.95, raw);
    this.quaternion.slerpQuaternions(this.startQuaternion, this.endQuaternion, settleWeight);

    this.speed = dt > 0 ? this.position.distanceTo(this.previousPosition) / dt : 0;

    const arrived = this.elapsed >= this.duration - 1e-9;

    if (arrived) {
      // 收尾对齐到精确解，避免累积误差让构图每段漂一点点。
      this.position.copy(this.finalPosition);
      this.quaternion.copy(this.endQuaternion);
      this.traveling = false;
      this.paused = false;
      this.progress = 1;
      this.speed = 0;
      this.railU = leg.kind === 'entry' ? leg.arrivalU : leg.uTo;
      // 抵达时镜头停在停靠位，离金轨仍是 arrivalDistance 量级——如实报出来。
      this.railOffset = this.sampler.distanceToRail(this.railU, this.finalPosition);
      this.deviation.set(0, 0, 0);
    }

    return this.emit(arrived);
  }

  private emit(arrived: boolean): MotionFrame {
    this.frame.progress = this.progress;
    this.frame.speed = this.speed;
    this.frame.traveling = this.traveling;
    this.frame.paused = this.paused;
    this.frame.arrived = arrived;
    this.frame.railU = this.railU;
    this.frame.railOffset = this.railOffset;
    return this.frame;
  }
}
