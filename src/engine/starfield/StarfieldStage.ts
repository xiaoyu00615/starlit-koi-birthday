import { PerspectiveCamera, Vector3 } from 'three';

import { CameraRig } from '../camera/CameraRig';
import { CameraMotion } from '../camera/CameraMotion';
import { CAMERA_TUNING } from '../camera/CameraConfig';
import {
  computeArrivalPoses,
  computeOverviewPose,
  type ArrivalPose,
  type NodeAnchor,
} from '../camera/CameraPath';
import { lookRotation } from '../math/vector';
import { IGNITION_SECONDS, type StarNodeSpec } from '../nodes/StarNodeConfig';
import { projectNodes, type ProjectedNode } from '../nodes/StarNodeInteraction';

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

export type StarfieldStageOptions = {
  /** 画布挂载容器（由装配层提供，引擎不依赖路由）。 */
  host: HTMLElement;
  nodes: readonly StarNodeSpec[];
  reducedMotion: boolean;
  onArrive?: (nodeId: string) => void;
  onMetrics?: (metrics: StageMetrics) => void;
  onStatusChange?: (status: StageStatus) => void;
};

export type TravelOptions = {
  /** 覆盖时长；不传则按距离推算。 */
  duration?: number;
};

/**
 * 三维舞台。
 *
 * 生命周期：create() → start() → …每帧… → dispose()。
 * 对外只暴露「前往某颗星 / 设置节点状态 / 报告屏幕坐标」，
 * 不暴露 three 对象，页面拿不到场景图也就无法绕过运动系统改摄像机。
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
  private readonly poses = new Map<string, ArrivalPose>();
  private readonly overview: ArrivalPose;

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
    poses: ArrivalPose[],
    overview: ArrivalPose,
  ) {
    this.options = options;
    this.host = options.host;
    this.canvas = canvas;
    this.renderer = renderer;
    this.scene = scene;
    this.quality = quality;
    this.overview = overview;

    poses.forEach((pose) => this.poses.set(pose.nodeId, pose));

    const size = this.measure();

    this.camera = new PerspectiveCamera(
      CAMERA_TUNING.fov,
      size.width / Math.max(size.height, 1),
      CAMERA_TUNING.near,
      CAMERA_TUNING.far,
    );

    this.rig = new CameraRig(this.camera);
    this.motion = new CameraMotion({ instant: options.reducedMotion });

    this.applyPose(this.overview);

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

    const scene = new StarfieldScene({ palette, budget, nodes: options.nodes });
    scene.setQuality(quality);

    const anchors: NodeAnchor[] = options.nodes.map((node) => ({
      id: node.id,
      position: node.position,
    }));

    const poses = computeArrivalPoses(anchors, CAMERA_TUNING);
    const overview = computeOverviewPose(anchors, CAMERA_TUNING);

    const stage = new StarfieldStage(
      options,
      canvas,
      renderer,
      scene,
      quality,
      poses,
      overview,
    );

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
    this.applyPose(this.overview);
    this.scene.nodeRenderer.setFocus(null);
    this.scene.setTrailIntensity(0.24);
    this.pendingArrival = null;
    this.pendingAnnounce = null;
  }

  /**
   * 前往一颗星。
   * 起点永远是「镜头此刻的位置」，所以行程中途改目标也是连续的。
   */
  travelTo(nodeId: string, options: TravelOptions = {}): void {
    const pose = this.poses.get(nodeId);

    if (!pose) {
      return;
    }

    this.pendingArrival = nodeId;
    this.pendingAnnounce = null;
    this.scene.nodeRenderer.setFocus(nodeId);
    this.scene.setTrailIntensity(0.62);

    const duration = this.motion.travelTo({
      position: pose.position,
      lookAt: this.lookAtFor(pose),
      duration: options.duration,
    });

    if (duration === 0) {
      this.completeArrival(nodeId);
    }
  }

  setVisited(ids: readonly string[]): void {
    this.scene.nodeRenderer.setVisited(ids);
  }

  /**
   * 直接落位到某颗星（刷新恢复 / 深链进入）。
   * 这是唯一允许「瞬移」的入口，且只用于初始化，不参与任何交互过程。
   */
  snapTo(nodeId: string): void {
    const pose = this.poses.get(nodeId);

    if (!pose) {
      return;
    }

    this.applyPose(pose);
    this.scene.nodeRenderer.setFocus(nodeId);
    this.scene.nodeRenderer.ignite(nodeId, this.elapsed);
    this.scene.setTrailIntensity(0.24);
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

  private lookAtFor(pose: ArrivalPose): Vector3 {
    const portrait = this.camera.aspect < 1;
    const offset = portrait ? CAMERA_TUNING.portraitLookOffset : CAMERA_TUNING.desktopLookOffset;

    return pose.lookAt
      .clone()
      .add(new Vector3(offset[0], offset[1], offset[2]));
  }

  private applyPose(pose: ArrivalPose): void {
    const direction = new Vector3().subVectors(this.lookAtFor(pose), pose.position).normalize();
    const quaternion = lookRotation(pose.position, direction);
    this.motion.setPose(pose.position, quaternion);
  }

  private completeArrival(nodeId: string): void {
    this.pendingArrival = null;
    this.scene.nodeRenderer.ignite(nodeId, this.elapsed);
    this.scene.setTrailIntensity(0.24);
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
