import { PerspectiveCamera, Vector3, type Quaternion } from 'three';

import { CameraRig } from '../camera/CameraRig';
import { CameraMotion } from '../camera/CameraMotion';
import { CAMERA_TUNING } from '../camera/CameraConfig';
import { lookRotation } from '../math/vector';
import { IGNITION_SECONDS, type StarNodeSpec } from '../nodes/StarNodeConfig';
import { projectNodes, type ProjectedNode } from '../nodes/StarNodeInteraction';
import {
  createEntryLeg,
  createOrbitLegFromU,
  createOrbitPlan,
  segmentsCovering,
  type OrbitLeg,
  type OrbitPlan,
  type OrbitStance,
} from '../orbit/OrbitPlan';
import { OrbitSampler } from '../orbit/OrbitSampler';

import {
  QUALITY_BUDGETS,
  detectQuality,
  readPalette,
  resolvePixelRatio,
  type QualityLevel,
} from './StarfieldConfig';
import { StarfieldLifecycle } from './StarfieldLifecycle';
import { createRenderer, supportsWebGL, type RendererHandle } from './StarfieldRenderer';
import { StarfieldScene } from './StarfieldScene';

export type StageStatus = 'ready' | 'unsupported' | 'context-lost';

export type StageMetrics = {
  fps: number;
  pixelRatio: number;
  quality: QualityLevel;
};

/** 供端到端与证据采集读取的位姿快照（纯数值，不含 three 对象）。 */
export type StagePoseSnapshot = {
  position: [number, number, number];
  quaternion: [number, number, number, number];
  /** 当前轨道参数（0→1 等弧长）。 */
  railU: number | null;
  /** 摄像机到金轨的距离。 */
  railOffset: number;
  progress: number;
  /** 剩余飞行时间（秒）；暂停时不再减少。 */
  remaining: number;
  traveling: boolean;
  paused: boolean;
  /** 当前高亮的轨段 id。 */
  activeOrbit: string[];
};

export type StarfieldStageOptions = {
  /** 画布挂载容器（由装配层提供，引擎不依赖路由）。 */
  host: HTMLElement;
  nodes: readonly StarNodeSpec[];
  reducedMotion: boolean;
  onArrive?: (nodeId: string) => void;
  onMetrics?: (metrics: StageMetrics) => void;
  onStatusChange?: (status: StageStatus) => void;
};

/**
 * 三维舞台。
 *
 * 生命周期：create() → start() → …每帧… → dispose()。
 * 对外只暴露「前往某颗星 / 设置节点状态 / 报告屏幕坐标」，
 * 不暴露 three 对象，页面拿不到场景图也就无法绕过轨道规划改摄像机。
 *
 * 轨道契约：可见星轨与摄像机取位共用同一个 `OrbitPlan`，
 * 摄像机位置 = 轨道点 + 伴轨偏移，偏移上界见 `COMPANION.maxOffset`。
 */
export class StarfieldStage {
  private readonly options: StarfieldStageOptions;
  private readonly host: HTMLElement;
  private readonly canvas: HTMLCanvasElement;
  private readonly renderer: RendererHandle;
  private readonly scene: StarfieldScene;
  private readonly camera: PerspectiveCamera;
  private readonly rig: CameraRig;
  private readonly motion: CameraMotion;
  private readonly lifecycle: StarfieldLifecycle;
  private readonly plan: OrbitPlan;

  private quality: QualityLevel;
  private pointerX = 0;
  private pointerY = 0;
  private elapsed = 0;
  private disposed = false;

  private pendingArrival: string | null = null;
  private pendingAnnounce: { id: string; at: number; done: boolean } | null = null;
  private lastMetricsAt = 0;
  private width = 1;
  private height = 1;

  private constructor(
    options: StarfieldStageOptions,
    canvas: HTMLCanvasElement,
    renderer: RendererHandle,
    scene: StarfieldScene,
    quality: QualityLevel,
    plan: OrbitPlan,
  ) {
    this.options = options;
    this.host = options.host;
    this.canvas = canvas;
    this.renderer = renderer;
    this.scene = scene;
    this.quality = quality;
    this.plan = plan;

    const size = this.measure();

    this.camera = new PerspectiveCamera(
      CAMERA_TUNING.fov,
      size.width / Math.max(size.height, 1),
      CAMERA_TUNING.near,
      CAMERA_TUNING.far,
    );

    this.rig = new CameraRig(this.camera);
    this.motion = new CameraMotion({
      instant: options.reducedMotion,
      sampler: new OrbitSampler(plan),
    });

    // 初始位姿：全景机位，且不在轨道上（railU = null）。
    this.motion.setPose(
      plan.overview.position.clone(),
      lookRotation(
        plan.overview.position,
        new Vector3().subVectors(plan.overview.lookAt, plan.overview.position).normalize(),
      ),
      null,
    );

    this.lifecycle = new StarfieldLifecycle({
      quality,
      onFrame: this.handleFrame,
      onQualityChange: this.handleQualityChange,
    });

    this.resize();

    canvas.addEventListener('webglcontextlost', this.handleContextLost, false);
  }

  static create(options: StarfieldStageOptions): StarfieldStage | null {
    if (!supportsWebGL()) {
      options.onStatusChange?.('unsupported');
      return null;
    }

    const canvas = document.createElement('canvas');
    canvas.className = 'memoria-stage-canvas';
    canvas.setAttribute('aria-hidden', 'true');
    canvas.dataset.stage = 'starfield';
    options.host.appendChild(canvas);

    const palette = readPalette();
    const quality = StarfieldStage.resolveInitialQuality(options.reducedMotion);
    const budget = QUALITY_BUDGETS[quality];
    const pixelRatio = resolvePixelRatio(window.devicePixelRatio || 1, quality, budget);

    const renderer = createRenderer(canvas, palette, {
      antialias: quality === 'high',
      pixelRatio,
    });

    if (!renderer) {
      canvas.remove();
      options.onStatusChange?.('unsupported');
      return null;
    }

    // 计划在这里生成一次：之后场景画它、摄像机贴着它飞，都是同一份几何。
    const plan = createOrbitPlan(
      options.nodes.map((node) => ({ id: node.id, position: node.position })),
      CAMERA_TUNING,
    );

    const scene = new StarfieldScene({ palette, budget, nodes: options.nodes, plan });
    scene.setQuality(quality);

    const stage = new StarfieldStage(options, canvas, renderer, scene, quality, plan);

    stage.resize();
    options.onStatusChange?.('ready');
    return stage;
  }

  private static resolveInitialQuality(reducedMotion: boolean): QualityLevel {
    const coarse = typeof window.matchMedia === 'function'
      ? window.matchMedia('(pointer: coarse)').matches
      : false;

    return detectQuality({
      devicePixelRatio: window.devicePixelRatio || 1,
      hardwareConcurrency: navigator.hardwareConcurrency ?? 4,
      coarsePointer: coarse,
      reducedMotion,
      minViewportSide: Math.min(window.innerWidth, window.innerHeight),
    });
  }

  private measure(): { width: number; height: number } {
    const width = this.host.clientWidth || window.innerWidth;
    const height = this.host.clientHeight || window.innerHeight;
    return { width: Math.max(1, width), height: Math.max(1, height) };
  }

  start(): void {
    this.lifecycle.start();
  }

  stop(): void {
    this.lifecycle.stop();
  }

  getFps(): number {
    return this.lifecycle.fps;
  }

  getCanvas(): HTMLCanvasElement {
    return this.canvas;
  }

  getQuality(): QualityLevel {
    return this.quality;
  }

  /** 回到全景机位（首页 / 重新开始）。 */
  showOverview(): void {
    // 全景机位不在这条轨道上（它是轨道起点的延长线），
    // 所以把 railU 置空：下一次出发必须走「入口段」，而不是零长度轨段。
    this.motion.setPose(this.overviewPose(), this.overviewQuaternion(), null);
    this.scene.nodeRenderer.setFocus(null);
    this.scene.setTrailIntensity(0.24, 0.86);
    this.scene.clearActiveOrbit();
    this.pendingArrival = null;
    this.pendingAnnounce = null;
  }

  private overviewPose(): Vector3 {
    return this.plan.overview.position.clone();
  }

  private overviewQuaternion(): Quaternion {
    const overview = this.plan.overview;
    const direction = new Vector3().subVectors(this.lookAtFor(overview), overview.position).normalize();
    return lookRotation(overview.position, direction);
  }

  /**
   * 前往一颗星。
   *
   * 起点永远是「镜头此刻的轨道位置」：中途改目标时从当前 u 取到目标的 u，
   * 因此不会回起点、不会瞬移，也不需要为「任意两颗星」再造一条曲线。
   */
  travelTo(nodeId: string): void {
    const stance = this.plan.stances.get(nodeId);

    if (!stance) {
      return;
    }

    this.pendingArrival = nodeId;
    this.pendingAnnounce = null;
    this.scene.nodeRenderer.setFocus(nodeId);
    this.scene.setTrailIntensity(0.3, 0.92);

    const fromU = this.motion.currentRailU;
    const leg: OrbitLeg | null =
      fromU === null
        ? createEntryLeg(this.plan, nodeId, CAMERA_TUNING)
        : createOrbitLegFromU(this.plan, fromU, nodeId, CAMERA_TUNING);

    if (!leg) {
      // 已经停在这颗星上：没有可飞的段，直接收尾（不制造一段原地飞行）。
      this.completeArrival(nodeId);
      return;
    }

    const covered = segmentsCovering(this.plan, leg.uFrom, leg.uTo);
    if (covered.length > 0) {
      this.scene.setActiveOrbit(leg.uFrom, leg.uTo);
    } else {
      this.scene.clearActiveOrbit();
    }

    const duration = this.motion.travelOrbit(leg, this.lookAtFor(stance));

    if (duration === 0) {
      this.completeArrival(nodeId);
    }
  }

  /** 暂停穿梭：不销毁场景、不重建曲线、不改当前位置。 */
  pauseTravel(): void {
    this.motion.pause();
  }

  /** 恢复穿梭：从冻结的那一帧继续。 */
  resumeTravel(): void {
    this.motion.resume();
  }

  isPaused(): boolean {
    return this.motion.isPaused;
  }

  /** 剩余飞行时间（秒）。暂停时不变。 */
  getRemainingSeconds(): number {
    return this.motion.remainingSeconds;
  }

  setVisited(ids: readonly string[]): void {
    this.scene.nodeRenderer.setVisited(ids);
  }

  /**
   * 直接落位到某颗星（刷新恢复 / 深链进入）。
   * 这是唯一允许「瞬移」的入口，且只用于初始化，不参与任何交互过程。
   */
  snapTo(nodeId: string): void {
    const stance = this.plan.stances.get(nodeId);

    if (!stance) {
      return;
    }

    this.applyStance(stance);
    this.scene.nodeRenderer.setFocus(nodeId);
    this.scene.nodeRenderer.ignite(nodeId, this.elapsed);
    this.scene.setTrailIntensity(0.24, 0.86);
    this.scene.clearActiveOrbit();
    this.pendingArrival = null;
    this.pendingAnnounce = null;
  }

  setHovered(nodeId: string | null): void {
    this.scene.nodeRenderer.setHovered(nodeId);
  }

  setPointer(normalizedX: number, normalizedY: number): void {
    this.pointerX = Math.max(-1, Math.min(1, normalizedX));
    this.pointerY = Math.max(-1, Math.min(1, normalizedY));
  }

  getScreenNodes(): ProjectedNode[] {
    return projectNodes(this.camera, this.scene.nodeRenderer.getAnchors(), this.width, this.height);
  }

  /**
   * 实际写进 PerspectiveCamera 的位姿快照。
   * 注意读的是 `camera` 而不是 `motion`：验收要的是「屏幕上真正渲染的位姿」，
   * 包含 CameraRig 的呼吸与指针偏移。
   */
  getPoseSnapshot(): StagePoseSnapshot {
    return {
      position: [this.camera.position.x, this.camera.position.y, this.camera.position.z],
      quaternion: [
        this.camera.quaternion.x,
        this.camera.quaternion.y,
        this.camera.quaternion.z,
        this.camera.quaternion.w,
      ],
      railU: this.motion.currentRailU,
      railOffset: this.motion.getRailOffset(),
      progress: this.motion.getProgress(),
      remaining: this.motion.remainingSeconds,
      traveling: this.motion.isTraveling,
      paused: this.motion.isPaused,
      activeOrbit: this.scene.getActiveOrbit(),
    };
  }

  /** 轨道参数（供证据采集：可见轨段的 u 区间）。 */
  getOrbitSnapshot(): {
    totalLength: number;
    segments: { id: string; uStart: number; uEnd: number; length: number }[];
    maxOffset: number;
  } {
    return {
      totalLength: this.plan.totalLength,
      segments: this.plan.segments.map((segment) => ({
        id: segment.id,
        uStart: segment.uStart,
        uEnd: segment.uEnd,
        length: segment.length,
      })),
      maxOffset: this.motion.getMaxCompanionOffset(),
    };
  }

  /** 视口变化：重算投影、像素比与点云尺寸补偿。 */
  resize(): void {
    if (this.disposed) {
      return;
    }

    const { width, height } = this.measure();
    this.width = width;
    this.height = height;

    const budget = QUALITY_BUDGETS[this.quality];
    const pixelRatio = resolvePixelRatio(window.devicePixelRatio || 1, this.quality, budget);

    this.rig.resize(width, height);
    this.renderer.setSize(width, height, pixelRatio);
    this.scene.setViewport(pixelRatio, height);
  }

  dispose(): void {
    if (this.disposed) {
      return;
    }
    this.disposed = true;

    this.canvas.removeEventListener('webglcontextlost', this.handleContextLost, false);
    this.lifecycle.dispose();
    this.scene.dispose();
    this.renderer.dispose();
    this.canvas.remove();
  }

  private lookAtFor(stance: OrbitStance): Vector3 {
    const portrait = this.camera.aspect < 1;
    const offset = portrait ? CAMERA_TUNING.portraitLookOffset : CAMERA_TUNING.desktopLookOffset;

    return stance.lookAt.clone().add(new Vector3(offset[0], offset[1], offset[2]));
  }

  private applyStance(stance: OrbitStance): void {
    const direction = new Vector3().subVectors(this.lookAtFor(stance), stance.position).normalize();
    const quaternion = lookRotation(stance.position, direction);
    this.motion.setPose(stance.position, quaternion, stance.u);
  }

  private completeArrival(nodeId: string): void {
    this.pendingArrival = null;
    this.scene.nodeRenderer.ignite(nodeId, this.elapsed);
    this.scene.setTrailIntensity(0.24, 0.86);
    this.scene.nodeRenderer.setFocus(nodeId);

    // 文字不早于「星体最亮」出现：等点亮动画走完一半再通知上层。
    this.pendingAnnounce = {
      id: nodeId,
      at: this.elapsed + IGNITION_SECONDS * 0.55,
      done: false,
    };
  }

  private handleFrame = (delta: number, elapsed: number): void => {
    if (this.disposed) {
      return;
    }

    this.elapsed = elapsed;

    const frame = this.motion.update(delta);

    this.rig.apply(frame, {
      delta,
      elapsed,
      pointerX: this.pointerX,
      pointerY: this.pointerY,
      reducedMotion: this.options.reducedMotion,
    });

    this.scene.update(elapsed, delta, this.camera.position);

    if (frame.arrived && this.pendingArrival) {
      this.completeArrival(this.pendingArrival);
    }

    if (this.pendingAnnounce && !this.pendingAnnounce.done && elapsed >= this.pendingAnnounce.at) {
      const { id } = this.pendingAnnounce;
      this.pendingAnnounce.done = true;
      this.options.onArrive?.(id);
    }

    this.renderer.renderer.render(this.scene.root, this.camera);

    if (elapsed - this.lastMetricsAt > 1) {
      this.lastMetricsAt = elapsed;
      this.options.onMetrics?.({
        fps: this.lifecycle.fps,
        pixelRatio: this.renderer.renderer.getPixelRatio(),
        quality: this.quality,
      });
    }
  };

  private handleQualityChange = (level: QualityLevel): void => {
    this.quality = level;
    this.scene.setQuality(level);

    const budget = QUALITY_BUDGETS[level];
    const pixelRatio = resolvePixelRatio(window.devicePixelRatio || 1, level, budget);
    this.renderer.setPixelRatio(pixelRatio);
    this.scene.setViewport(pixelRatio, this.height);
  };

  private handleContextLost = (event: Event): void => {
    // 阻止默认行为，浏览器才会在之后触发 restored；这里不自动恢复，
    // 交由装配层卸载并重建（重新走一次能力探测与预算评估更稳）。
    event.preventDefault();
    this.lifecycle.stop();
    this.options.onStatusChange?.('context-lost');
  };
}
