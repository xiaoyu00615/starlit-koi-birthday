import { Quaternion, Vector3, type CatmullRomCurve3 } from 'three';

import { clamp, easeInOutCubic, smoothstep } from '../math/easing';
import { forwardOf, lookRotation, sameHemisphere, slerpDirection } from '../math/vector';
import { CAMERA_TUNING, type CameraTuning } from './CameraConfig';
import { buildTravelCurve } from './CameraPath';

export type TravelTarget = {
  position: Vector3;
  lookAt: Vector3;
  /** 显式指定时长；默认按距离 / 巡航速度推算。 */
  duration?: number;
};

export type MotionFrame = {
  /** 内部复用的向量，读取时请立即复制，不要长期持有。 */
  position: Vector3;
  quaternion: Quaternion;
  /** 0→1 的线性进度（按时间，不按弧长，便于断言单调）。 */
  progress: number;
  /** 本帧瞬时速度（世界单位 / 秒）。 */
  speed: number;
  traveling: boolean;
  /** 仅在这一帧为 true：刚刚完成一段位移。 */
  arrived: boolean;
};

export type CameraMotionOptions = {
  tuning?: CameraTuning;
  /** 减少动效模式：位移瞬时完成，但仍保证位姿合法。 */
  instant?: boolean;
};

const EPS = 1e-9;

/**
 * 摄像机运动控制器。
 *
 * 设计要点：
 * - 纯时间驱动：位置完全由 elapsed / duration 决定，与帧率无关。
 * - 起点永远是「当前位姿」，所以行程中途改目标也不会跳变。
 * - 朝向由连续的视线方向场推导，而不是拼接关键帧，因此不会突然转头。
 * - 每帧不分配对象（除 three 内部曲线采样），避免 GC 抖动。
 */
export class CameraMotion {
  private readonly tuning: CameraTuning;
  private instant: boolean;

  private readonly position = new Vector3();
  private readonly quaternion = new Quaternion();
  private readonly previousPosition = new Vector3();

  private curve: CatmullRomCurve3 | null = null;
  private elapsed = 0;
  private duration = 0;
  private traveling = false;
  private speed = 0;
  private progress = 0;

  private readonly startDirection = new Vector3(0, 0, -1);
  private readonly finalDirection = new Vector3(0, 0, -1);
  private readonly finalLookAt = new Vector3();
  private readonly finalPosition = new Vector3();
  private readonly endQuaternion = new Quaternion();

  private readonly scratchDirection = new Vector3();
  private readonly scratchForward = new Vector3();

  private readonly frame: MotionFrame = {
    position: this.position,
    quaternion: this.quaternion,
    progress: 0,
    speed: 0,
    traveling: false,
    arrived: false,
  };

  constructor(options: CameraMotionOptions = {}) {
    this.tuning = options.tuning ?? CAMERA_TUNING;
    this.instant = options.instant ?? false;
  }

  get isTraveling(): boolean {
    return this.traveling;
  }

  get durationSeconds(): number {
    return this.duration;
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

  /** 直接落位（首帧、恢复进度、降级模式）。 */
  setPose(position: Vector3, quaternion: Quaternion): void {
    this.position.copy(position);
    this.previousPosition.copy(position);
    this.quaternion.copy(quaternion);
    this.traveling = false;
    this.speed = 0;
    this.progress = 1;
  }

  setInstant(instant: boolean): void {
    this.instant = instant;
  }

  /**
   * 前往目标位姿。
   * 若不指定 duration，按曲线实际长度与巡航速度推算，并夹到 [min, max]。
   * 返回本段行程时长（秒），即时模式返回 0。
   */
  travelTo(target: TravelTarget): number {
    const from = this.position.clone();
    const forward = forwardOf(this.quaternion, this.scratchForward.clone());

    this.startDirection.copy(forward);
    this.finalPosition.copy(target.position);
    this.finalLookAt.copy(target.lookAt);
    this.finalDirection.copy(target.lookAt).sub(target.position).normalize();

    if (this.finalDirection.lengthSq() < 0.5) {
      this.finalDirection.copy(forward);
    }

    const curve = buildTravelCurve(from, target.position, forward, this.tuning);
    const distance = curve.getLength();

    this.endQuaternion.copy(
      lookRotation(target.position, this.finalDirection).normalize(),
    );
    sameHemisphere(this.quaternion, this.endQuaternion);

    if (this.instant) {
      this.position.copy(target.position);
      this.previousPosition.copy(target.position);
      this.quaternion.copy(this.endQuaternion);
      this.curve = null;
      this.traveling = false;
      this.progress = 1;
      this.speed = 0;
      this.duration = 0;
      this.elapsed = 0;
      return 0;
    }

    this.curve = curve;
    this.duration =
      target.duration ??
      clamp(
        distance / this.tuning.cruiseSpeed,
        this.tuning.minDuration,
        this.tuning.maxDuration,
      );
    this.elapsed = 0;
    this.progress = 0;
    this.speed = 0;
    this.traveling = true;

    return this.duration;
  }

  /** 中断位移，停在当前位姿。 */
  stop(): void {
    this.traveling = false;
    this.curve = null;
    this.speed = 0;
  }

  /**
   * 推进一帧。
   * delta 为秒；异常值（NaN / 负数 / 超大）一律夹紧，防止一次卡顿把镜头甩出去。
   */
  update(delta: number): MotionFrame {
    const dt = Number.isFinite(delta) ? clamp(delta, 0, 0.1) : 0;

    this.previousPosition.copy(this.position);

    if (!this.traveling || this.curve === null) {
      this.speed = 0;
      return this.emit(false);
    }

    this.elapsed = Math.min(this.elapsed + dt, this.duration);
    const raw = this.duration > EPS ? this.elapsed / this.duration : 1;
    const eased = easeInOutCubic(raw);
    this.progress = raw;

    this.curve.getPointAt(eased, this.position);

    // 朝向 = 出发视线 → 终点视线的一次球面插值。
    //
    // 为什么不是「出发视线 → 前进切线 → 终点视线」的三段串联：
    // 七颗星的抵达机位都在节点后方，终点视线几乎总是指向航线纵深（同为 -Z 方向），
    // 而反向行程（点回身后的一颗星）的切线恰好反向。把切线当中间航点，
    // 镜头就必须先转 180° 再转回来——实测单帧转角可达 96°。
    // 去掉这个航点后，全程转角被限制在两条视线之间（实测 ≤ 55°），单调且无折返。
    //
    // 权重在两端为 0/1：段首与上一段末尾朝向严格衔接，段尾精确落在终点视线上。
    const settleWeight = smoothstep(0.12, 0.92, eased);
    slerpDirection(this.startDirection, this.finalDirection, settleWeight, this.scratchDirection);

    if (this.scratchDirection.lengthSq() < 1e-10) {
      this.scratchDirection.copy(this.finalDirection);
    }

    this.scratchDirection.normalize();
    lookRotation(this.position, this.scratchDirection, this.quaternion);

    this.speed = dt > 0 ? this.position.distanceTo(this.previousPosition) / dt : 0;

    const arrived = this.elapsed >= this.duration - 1e-9;

    if (arrived) {
      // 收尾对齐到精确解，避免累积误差让构图每段漂一点点。
      this.position.copy(this.finalPosition);
      this.quaternion.copy(this.endQuaternion);
      this.traveling = false;
      this.progress = 1;
      this.speed = 0;
    }

    return this.emit(arrived);
  }

  private emit(arrived: boolean): MotionFrame {
    this.frame.progress = this.progress;
    this.frame.speed = this.speed;
    this.frame.traveling = this.traveling;
    this.frame.arrived = arrived;
    return this.frame;
  }
}
