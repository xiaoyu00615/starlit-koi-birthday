import { Quaternion, Vector3 } from 'three';

import { lookRotation } from '../math/vector';
import { buildDebugSnapshot, type DebugSnapshot } from './debug';
import { planFreeFlight, type FreeFlightPlan } from './freeflight';
import type { EntrySequencePlan } from './entrySequence';
import type { BezierSpeedShape } from './bezier';
import {
  CAMERA_CORE_LIMITS,
  g13LimitsForLength,
  g14LimitsForLength,
  g16LimitsForLength,
  g17LimitsForLength,
  g18LimitsForLength,
  type CameraCoreLimits,
} from './limits';
import { buildFigureEightRoute, isFigureEightNetwork } from './figureEight';
import type { TrackNetwork } from './network';
import { planFlight, type FlightPlan } from './profile';
import { buildRoute, type CameraRoute } from './route';

/**
 * G12 统一状态机：入场 / 出发 / 巡航 / 抵达 / 停靠 / 改道 / 暂停。
 *
 * 与旧控制器（CameraMotion）的根本区别：没有融合窗口、转身预算、
 * steepest 或朝向限速求解器。飞行在出发瞬间被规划成一条 jerk
 * 受限的完整轨迹（profile.ts），状态机只按 elapsed 播放、暂停
 * 冻结、改道时以当前全状态（位置/朝向/线速度/角速度/加速度/
 * 角加速度）重规划——交界处构造性连续（R9）。
 *
 * 节点生成与摄影机共用 TrackNetwork 数据模型（network.ts）：
 * 路线、停靠位、车道都从同一份网络派生。
 */

export type CameraCorePhase =
  | 'docked'
  | 'entry'
  | 'depart'
  | 'cruise'
  | 'arrive'
  | 'paused'
  | 'free';

export type CameraCoreFrame = {
  position: Vector3;
  quaternion: Quaternion;
  progress: number;
  speed: number;
  traveling: boolean;
  paused: boolean;
  arrived: boolean;
  arrivalReached: boolean;
  railU: number | null;
  railOffset: number | null;
  phase: CameraCorePhase;
};

export type CameraCoreTravelInput = {
  network: TrackNetwork;
  targetStationId: string;
  /** 抵达构图落点（星辰 + 构图偏移；停靠位由路线车道决定）。 */
  endLookAt: Vector3;
  /** 目标星位置（接近段吸引）。 */
  targetStar: Vector3;
  limits?: CameraCoreLimits;
  /**
   * 剖面模式：g12 = 原设计值；g13 = 距离缩放限速（近短时不冲刺）
   * + 边飞边转（转头跟随距离进度）；g14 = 出发即动（更高 jerk/
   * 加速度预算 + 转头进度前移，点击后画面立刻平滑动起来）。
   * 缺省 g12，旧候选行为不变。
   */
  profile?: 'g12' | 'g13' | 'g14' | 'g16' | 'g17' | 'g18' | 'g19';
  /** G17 贝塞尔变速形状（profile='g17' 时生效，Lab 可调）。 */
  bezierShape?: Partial<BezierSpeedShape>;
  /** 预规划好的飞行（起点状态须与当前一致，调用方校验）。 */
  precomputedPlan?: FlightPlan;
};

export class CameraCoreController {
  private readonly position = new Vector3();
  private readonly quaternion = new Quaternion();
  private plan: FlightPlan | null = null;
  private freePlan: FreeFlightPlan | EntrySequencePlan | null = null;
  private network: TrackNetwork | null = null;
  private elapsed = 0;
  private traveling = false;
  private paused = false;
  private instant = false;
  private readonly velocity = new Vector3();
  private readonly angularVelocity = new Vector3();
  private readonly accelVector = new Vector3();
  private readonly angularAccel = new Vector3();
  private readonly jerkVector = new Vector3();
  private readonly angularJerk = new Vector3();
  private readonly prevAccel = new Vector3();
  private readonly prevAngularAccel = new Vector3();
  private speed = 0;
  private lastStep = 0;
  private targetStationId: string | null = null;

  private readonly frame: CameraCoreFrame = {
    position: this.position,
    quaternion: this.quaternion,
    progress: 1,
    speed: 0,
    traveling: false,
    paused: false,
    arrived: false,
    arrivalReached: false,
    railU: null,
    railOffset: null,
    phase: 'docked',
  };

  setInstant(instant: boolean): void {
    this.instant = instant;
  }

  /** 直接落位（初始化/恢复进度/切候选同步），清飞行状态。 */
  setPose(position: Vector3, quaternion: Quaternion): void {
    this.position.copy(position);
    this.quaternion.copy(quaternion);
    this.plan = null;
    this.freePlan = null;
    this.traveling = false;
    this.paused = false;
    this.elapsed = 0;
    this.speed = 0;
    this.velocity.set(0, 0, 0);
    this.angularVelocity.set(0, 0, 0);
    this.accelVector.set(0, 0, 0);
    this.angularAccel.set(0, 0, 0);
    this.jerkVector.set(0, 0, 0);
    this.angularJerk.set(0, 0, 0);
    this.prevAccel.set(0, 0, 0);
    this.prevAngularAccel.set(0, 0, 0);
    this.targetStationId = null;
  }

  /** 切候选同步：继承真实位姿与速度（改道/切换不瞬移、不丢速度）。 */
  inheritState(
    position: Vector3,
    quaternion: Quaternion,
    velocity: Vector3,
    angularVelocity: Vector3 = new Vector3(),
  ): void {
    this.setPose(position, quaternion);
    this.velocity.copy(velocity);
    this.speed = velocity.length();
    this.angularVelocity.copy(angularVelocity);
  }

  /** 预置网络（未飞过时调试快照也能报节点/车道事实）。 */
  ensureNetwork(network: TrackNetwork): void {
    if (!this.network) this.network = network;
  }

  /** 换网络（G13 图案种子切换时调试快照跟随新图案）。 */
  setNetwork(network: TrackNetwork): void {
    this.network = network;
  }

  get isTraveling(): boolean {
    return this.traveling;
  }

  get isPaused(): boolean {
    return this.paused;
  }

  get durationSeconds(): number {
    return this.freePlan?.duration ?? this.plan?.duration ?? 0;
  }

  get remainingSeconds(): number {
    const duration = this.durationSeconds;
    return this.traveling && duration > 0
      ? Math.max(0, duration - this.elapsed)
      : 0;
  }

  get isFreeFlight(): boolean {
    return this.freePlan !== null;
  }

  get currentFreePlan(): FreeFlightPlan | EntrySequencePlan | null {
    return this.freePlan;
  }

  get currentSpeed(): number {
    return this.speed;
  }

  get lastDelta(): number {
    return this.lastStep;
  }

  get currentPlan(): FlightPlan | null {
    return this.plan;
  }

  get currentRoute(): CameraRoute | null {
    return this.plan?.route ?? null;
  }

  get currentTargetStationId(): string | null {
    return this.targetStationId;
  }

  getPosition(): Vector3 {
    return this.position.clone();
  }

  getQuaternion(): Quaternion {
    return this.quaternion.clone();
  }

  getVelocity(): Vector3 {
    return this.velocity.clone();
  }

  getAngularVelocity(): Vector3 {
    return this.angularVelocity.clone();
  }

  getProgress(): number {
    const duration = this.durationSeconds;
    if (duration <= 0) return 1;
    return Math.min(1, this.elapsed / duration);
  }

  get phase(): CameraCorePhase {
    if (this.paused && this.traveling) return 'paused';
    if (this.traveling && this.freePlan) return 'free';
    if (!this.traveling || !this.plan) return 'docked';
    const state = this.plan.stateAt(this.elapsed);
    if (this.plan.route.isMergeAt(state.distance)) return 'entry';
    const remaining = this.plan.route.length - state.distance;
    if (remaining < Math.max(4, this.plan.route.length * 0.12) && state.accel < 0.2) {
      return 'arrive';
    }
    if (state.speed < this.plan.peakSpeed * 0.72 && state.accel > 0.2) return 'depart';
    return 'cruise';
  }

  /**
   * 只规划不出发（G14 点击预规划）：停靠静止时提前算好下一段，
   * 点击瞬间直接 startPlanned，规划耗时不再堵在点击与移动之间
   * （「停了很久才开始移动」的一部分是同步规划冻结）。
   * 规划以当前全状态为起点；状态变了就必须重规划，调用方负责
   * 校验起点位姿未变。
   */
  planTravel(input: CameraCoreTravelInput): FlightPlan {
    const baseLimits = input.limits ?? CAMERA_CORE_LIMITS;
    const startForward = new Vector3(0, 0, -1).applyQuaternion(this.quaternion).normalize();
    // G16 八字网络走单向环路线；其余候选走外圈双车道路线。
    const routeInput = {
      targetStationId: input.targetStationId,
      startPosition: this.position.clone(),
      startForward,
      startVelocity: this.velocity.clone(),
      startAccel: this.accelVector.clone(),
      limits: baseLimits,
    };
    const route = isFigureEightNetwork(input.network)
      ? buildFigureEightRoute({ network: input.network, ...routeInput })
      : buildRoute({ network: input.network, ...routeInput });
    const limits = input.limits
      ? baseLimits
      : input.profile === 'g18' || input.profile === 'g19'
        ? g18LimitsForLength(route.length)
        : input.profile === 'g17'
          ? g17LimitsForLength(route.length)
        : input.profile === 'g16'
          ? g16LimitsForLength(route.length)
        : input.profile === 'g14'
          ? g14LimitsForLength(route.length)
          : input.profile === 'g13'
            ? g13LimitsForLength(route.length)
            : baseLimits;
    const endDirection = input.endLookAt.clone().sub(route.targetPosition).normalize();
    const endQuaternion = lookRotation(route.targetPosition, endDirection);
    const initialSpeed = Math.max(0, this.velocity.dot(route.startTangent));
    const initialAccel = this.accelVector.dot(route.startTangent);
    return planFlight({
      route,
      startQuaternion: this.quaternion.clone(),
      endQuaternion,
      targetStar: input.targetStar.clone(),
      initialSpeed,
      initialAccel,
      initialAngularVelocity: this.angularVelocity.clone(),
      initialAngularAccel: this.angularAccel.clone(),
      limits,
      // G17 转头更偏时间域均匀摊开（距离权重低）：大角度转头
      // 若跟随贝塞尔速度钟形，角速度会在中段叠峰触发拉伸。
      lookDistanceWeight: input.profile === 'g18' || input.profile === 'g19' ? 0.35 : input.profile === 'g17' ? 0.15 : input.profile === 'g14' || input.profile === 'g16' ? 0.35 : input.profile === 'g13' ? 0.5 : 0,
      lookProgressExponent: input.profile === 'g17' || input.profile === 'g18' || input.profile === 'g19' ? 0.9 : input.profile === 'g14' || input.profile === 'g16' ? 0.85 : 1,
      lookBiasFadeTau: input.profile === 'g14' || input.profile === 'g16' || input.profile === 'g17' || input.profile === 'g18' || input.profile === 'g19' ? 0.12 : 0.3,
      lookBiasScale: input.profile === 'g16' || input.profile === 'g17' || input.profile === 'g18' || input.profile === 'g19' ? 0 : undefined,
      bezier: input.profile === 'g17' || input.profile === 'g18' || input.profile === 'g19' ? (input.bezierShape ?? {}) : undefined,
      // G18 路线前视：回程视觉中心在路线前方，不以身后为轴心。
      // G19 正式飞行与 G18 完全同口径，只换入场序列与显现编排。
      lookAheadRoute: input.profile === 'g18' || input.profile === 'g19',
    });
  }

  /** 启动一份已规划好的飞行（预规划缓存命中时零规划延迟出发）。 */
  startPlanned(plan: FlightPlan, network: TrackNetwork, targetStationId: string): number {
    this.network = network;
    this.plan = plan;
    this.freePlan = null;
    this.targetStationId = targetStationId;
    this.elapsed = 0;
    this.paused = false;
    if (this.instant || plan.duration <= 0) {
      plan.poseAt(plan.duration, this.position, this.quaternion);
      this.traveling = false;
      this.speed = 0;
      this.velocity.set(0, 0, 0);
      this.angularVelocity.set(0, 0, 0);
      this.accelVector.set(0, 0, 0);
      this.angularAccel.set(0, 0, 0);
      this.jerkVector.set(0, 0, 0);
      this.angularJerk.set(0, 0, 0);
      return 0;
    }
    this.traveling = true;
    return plan.duration;
  }

  /**
   * 飞向目标停靠节点。起点是当前真实位姿与全运动状态：
   * 飞行中调用即改道（继承线/角速度与加速度），静止调用即出发。
   * 返回计划时长（秒）；即时模式返回 0 并直接落位。
   */
  travelTo(input: CameraCoreTravelInput): number {
    if (input.precomputedPlan) {
      return this.startPlanned(input.precomputedPlan, input.network, input.targetStationId);
    }
    const plan = this.planTravel(input);
    return this.startPlanned(plan, input.network, input.targetStationId);
  }

  /**
   * 自由飞行（G13 终局拉远 / 返回前拉回视角）：minimum-jerk
   * 位置+朝向剖面，端点速度/加速度为零。抵达后 traveling=false、
   * arrived=true，与 travelTo 同一抵达语义；暂停/恢复同样生效。
   */
  travelFree(input: {
    endPosition: Vector3;
    endQuaternion: Quaternion;
    minDuration?: number;
    /** G14 起步时间弯折（位移前移，端点仍静止、jerk 有界）。 */
    shapeWarp?: number;
    limits?: CameraCoreLimits;
  }): number {
    const plan = planFreeFlight({
      startPosition: this.position.clone(),
      startQuaternion: this.quaternion.clone(),
      endPosition: input.endPosition,
      endQuaternion: input.endQuaternion,
      minDuration: input.minDuration,
      shapeWarp: input.shapeWarp,
      limits: input.limits,
    });
    this.freePlan = plan;
    this.plan = null;
    this.targetStationId = null;
    this.elapsed = 0;
    this.paused = false;
    if (this.instant || plan.duration <= 0) {
      plan.poseAt(plan.duration, this.position, this.quaternion);
      this.traveling = false;
      this.speed = 0;
      this.velocity.set(0, 0, 0);
      this.angularVelocity.set(0, 0, 0);
      return 0;
    }
    this.traveling = true;
    return plan.duration;
  }

  /**
   * G19 入场 dolly：播放 entrySequence 计划（空间贝塞尔 +
   * 时间 cubic-bezier 缓动）。与 travelFree 同一抵达/暂停语义；
   * 起点必须是当前位姿（舞台在入场构图处调用）。
   */
  travelEntry(plan: EntrySequencePlan): number {
    this.freePlan = plan;
    this.plan = null;
    this.targetStationId = null;
    this.elapsed = 0;
    this.paused = false;
    if (this.instant || plan.duration <= 0) {
      plan.poseAt(plan.duration, this.position, this.quaternion);
      this.traveling = false;
      this.speed = 0;
      this.velocity.set(0, 0, 0);
      this.angularVelocity.set(0, 0, 0);
      return 0;
    }
    this.traveling = true;
    return plan.duration;
  }

  pause(): void {
    if (this.traveling) this.paused = true;
  }

  resume(): void {
    this.paused = false;
  }

  /** 中断飞行，停在当前位姿。 */
  stop(): void {
    this.traveling = false;
    this.paused = false;
    this.plan = null;
    this.freePlan = null;
    this.speed = 0;
    this.velocity.set(0, 0, 0);
    this.angularVelocity.set(0, 0, 0);
  }

  /**
   * 推进一帧。delta 只推进 elapsed（夹紧 0.1s 防卡顿甩飞），
   * 位姿由计划表插值——帧率波动不改变轨迹形状（R10）。
   */
  update(delta: number): CameraCoreFrame {
    this.lastStep = 0;
    if (!this.traveling || (!this.plan && !this.freePlan)) {
      this.speed = 0;
      return this.emit(false);
    }
    if (this.paused) {
      return this.emit(false);
    }
    const dt = Number.isFinite(delta) ? Math.min(Math.max(delta, 0), 0.1) : 0;
    this.lastStep = dt;
    this.elapsed += dt;

    if (this.freePlan) {
      const free = this.freePlan;
      free.poseAt(this.elapsed, this.position, this.quaternion);
      const state = free.stateAt(this.elapsed);
      const direction = free.endPosition.clone().sub(free.startPosition);
      const length = direction.length();
      if (length > 1e-9) direction.divideScalar(length);
      this.prevAccel.copy(this.accelVector);
      this.prevAngularAccel.copy(this.angularAccel);
      this.speed = state.speed;
      this.velocity.copy(direction).multiplyScalar(state.speed);
      this.accelVector.copy(direction).multiplyScalar(state.accel);
      this.angularVelocity.copy(state.angularVelocity);
      this.angularAccel.copy(state.angularAccel);
      if (dt > 1e-9) {
        this.jerkVector.copy(this.accelVector).sub(this.prevAccel).divideScalar(dt);
        this.angularJerk.copy(this.angularAccel).sub(this.prevAngularAccel).divideScalar(dt);
      }
      let arrived = false;
      if (this.elapsed >= free.duration) {
        this.elapsed = free.duration;
        free.poseAt(free.duration, this.position, this.quaternion);
        this.traveling = false;
        this.speed = 0;
        this.velocity.set(0, 0, 0);
        this.angularVelocity.set(0, 0, 0);
        this.accelVector.set(0, 0, 0);
        this.angularAccel.set(0, 0, 0);
        arrived = true;
      }
      return this.emit(arrived);
    }

    const plan = this.plan!;
    plan.poseAt(this.elapsed, this.position, this.quaternion);
    const state = plan.stateAt(this.elapsed);
    const tangent = plan.route.tangentAt(state.distance, new Vector3());
    const curvature = plan.route.curvatureAt(state.distance);
    // 加速度向量 = 切向 + 向心（法向由切向导数方向近似：T×(T×up) 侧）。
    const side = new Vector3().crossVectors(tangent, new Vector3(0, 1, 0)).normalize();
    const normal = new Vector3().crossVectors(side, tangent).normalize();
    // 法向指向弯内侧的符号由曲率中心决定：用路线二阶差分定侧。
    const ahead = plan.route.positionAt(Math.min(plan.route.length, state.distance + 0.3), new Vector3());
    const behind = plan.route.positionAt(Math.max(0, state.distance - 0.3), new Vector3());
    const second = ahead.add(behind).addScaledVector(this.position, -2);
    if (second.dot(normal) < 0) normal.negate();

    this.prevAccel.copy(this.accelVector);
    this.prevAngularAccel.copy(this.angularAccel);
    this.speed = state.speed;
    this.velocity.copy(tangent).multiplyScalar(state.speed);
    this.accelVector.copy(tangent).multiplyScalar(state.accel)
      .addScaledVector(normal, state.speed * state.speed * curvature);
    this.angularVelocity.copy(state.angularVelocity);
    this.angularAccel.copy(state.angularAccel);
    if (dt > 1e-9) {
      this.jerkVector.copy(this.accelVector).sub(this.prevAccel).divideScalar(dt);
      this.angularJerk.copy(this.angularAccel).sub(this.prevAngularAccel).divideScalar(dt);
    }

    let arrived = false;
    if (this.elapsed >= plan.duration) {
      this.elapsed = plan.duration;
      plan.poseAt(plan.duration, this.position, this.quaternion);
      this.traveling = false;
      this.speed = 0;
      this.velocity.set(0, 0, 0);
      this.angularVelocity.set(0, 0, 0);
      this.accelVector.set(0, 0, 0);
      this.angularAccel.set(0, 0, 0);
      arrived = true;
    }
    return this.emit(arrived);
  }

  /**
   * G17 速度感驱动量：真实交付速度、本段峰值、带符号侧向
   * 加速度（弯心在右为正，banking 用）。自由飞行（终局拉远）
   * 时侧向加速度为 0、峰值取当前速度，效果自然回落。
   */
  getFlightState(): {
    speed: number;
    peakSpeed: number;
    signedLateralAccel: number;
    curvature: number;
    distance: number;
    traveling: boolean;
  } {
    if (!this.plan || !this.traveling) {
      return {
        speed: this.speed,
        peakSpeed: this.freePlan?.peakSpeed ?? this.speed,
        signedLateralAccel: 0,
        curvature: 0,
        distance: 0,
        traveling: this.traveling,
      };
    }
    const state = this.plan.stateAt(this.elapsed);
    const frame = this.plan.route.frameAt(state.distance);
    const sideRight = new Vector3().crossVectors(frame.tangent, new Vector3(0, 1, 0));
    if (sideRight.lengthSq() < 1e-12) sideRight.set(1, 0, 0);
    sideRight.normalize();
    return {
      speed: state.speed,
      peakSpeed: this.plan.peakSpeed,
      signedLateralAccel: state.speed * state.speed
        * frame.curvatureVector.dot(sideRight),
      curvature: frame.curvature,
      distance: state.distance,
      traveling: true,
    };
  }

  /** 开发者调试快照（实时数据 + 路线/网络事实，JSON 可导出）。 */
  getDebugSnapshot(candidateId = 'G12'): DebugSnapshot {
    const route = this.currentRoute;
    const state = this.plan ? this.plan.stateAt(this.elapsed) : null;
    const projection = this.network ? this.network.project(this.position) : null;
    return buildDebugSnapshot({
      candidateId,
      phase: this.phase,
      traveling: this.traveling,
      paused: this.paused,
      targetStationId: this.targetStationId,
      lane: route?.lane ?? null,
      direction: route?.direction ?? null,
      position: this.position.clone(),
      forward: new Vector3(0, 0, -1).applyQuaternion(this.quaternion).normalize(),
      velocity: this.velocity.clone(),
      accel: this.accelVector.clone(),
      jerk: this.jerkVector.clone(),
      angularVelocity: this.angularVelocity.clone(),
      angularAccel: this.angularAccel.clone(),
      angularJerk: this.angularJerk.clone(),
      curvature: route && state ? route.curvatureAt(state.distance) : 0,
      arcPosition: state?.distance ?? 0,
      routeLength: route?.length ?? 0,
      mainArcPosition: projection?.s ?? null,
      lateralOffset: projection?.lateralOffset ?? null,
      progress: this.getProgress(),
      durationSeconds: this.durationSeconds,
      remainingSeconds: this.remainingSeconds,
      route,
      network: this.network,
      speedCurve: this.plan?.speedCurve ?? null,
      bezier: this.plan?.bezier
        ? {
          shape: this.plan.bezier.shape,
          peakRatio: this.plan.bezier.metrics.peakRatio,
          segments: this.plan.bezier.segments,
        }
        : null,
    });
  }

  private emit(arrived: boolean): CameraCoreFrame {
    this.frame.progress = this.getProgress();
    this.frame.speed = this.speed;
    this.frame.traveling = this.traveling;
    this.frame.paused = this.paused;
    this.frame.arrived = arrived;
    this.frame.arrivalReached = arrived;
    this.frame.phase = this.phase;
    return this.frame;
  }
}
