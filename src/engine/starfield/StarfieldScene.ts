import { Color, Scene, Vector3 } from 'three';

import { StarNodeRenderer } from '../nodes/StarNodeRenderer';
import { PlanetNodeRenderer } from '../planets/PlanetNodeRenderer';
import type { PlanetAssignment } from '../planets/planetTypes';
import type { TrackMode } from '../orbit/OrbitRenderer';
import type { StarNodeSpec } from '../nodes/StarNodeConfig';
import { createOrbitRenderer, type OrbitRenderer } from '../orbit/OrbitRenderer';
import { createTrackNetwork, type TrackNetwork } from '../camera-core/network';
import {
  createCameraDebugRenderer,
  type CameraDebugRenderer,
} from '../camera-core/debugRenderer';
import type { OrbitPlan } from '../orbit/OrbitPlan';
import { createParticleField, type ParticleField } from '../particles/ParticleField';
import {
  createNebulae,
  createStarCloud,
  type NebulaField,
  type StarCloud,
} from '../scene/SceneObjects';

import {
  RECESSION_LAYER_WRAP,
  recessionGainFor,
  recessionStreakFor,
  type StarRecessionSettings,
} from '../camera-core/starRecession';
import {
  QUALITY_BUDGETS,
  type QualityLevel,
  type StarfieldBudget,
  type StarfieldPalette,
} from './StarfieldConfig';

export type StarfieldSceneInput = {
  palette: StarfieldPalette;
  budget: StarfieldBudget;
  nodes: readonly StarNodeSpec[];
  /** 轨道计划：可见星轨与摄像机取位共用这一份几何。 */
  plan: OrbitPlan;
};

/**
 * 场景装配。
 *
 * 图层顺序（由远及近）：星云 → 远景星壳 → 中景星群 → 星轨 → 节点 → 近景微粒。
 * 所有几何体只在这里构建一次；之后每帧只推进 uniform。
 */
export class StarfieldScene {
  readonly root = new Scene();
  nodeRenderer: StarNodeRenderer | PlanetNodeRenderer;
  /** G22 行星分配（null = 星点渲染，旧候选不变）。 */
  private planetAssignment: PlanetAssignment | null = null;
  private planetSeed = 0;
  private nodeSpecs: readonly StarNodeSpec[];
  private readonly palette: StarfieldPalette;

  private readonly farStars: StarCloud;
  private readonly midStars: StarCloud;
  private readonly brightStars: StarCloud;
  private readonly dust: ParticleField | null;
  private readonly nebulae: NebulaField;
  private orbit: OrbitRenderer;
  private plan: OrbitPlan;
  private debugEnabled = false;
  private finaleBoost = false;
  /** G19 主线生长进度（几何重建后重放）。 */
  private spineReveal = 1;
  /** G19 节点显现（几何重建后重放）。 */
  private nodeReveal: ReadonlyMap<string, number> | null = null;
  private viewportPx: [number, number] | null = null;
  private debugRenderer: CameraDebugRenderer | null = null;

  private budget: StarfieldBudget;

  constructor(input: StarfieldSceneInput) {
    const { palette, budget } = input;

    this.budget = budget;
    this.palette = palette;
    this.plan = input.plan;
    this.root.background = new Color(palette.void);

    this.nebulae = createNebulae(budget.nebulae, 'memoria-nebula', palette);
    this.root.add(this.nebulae.group);

    this.farStars = createStarCloud({
      count: budget.farStars,
      seed: 'memoria-far',
      palette,
      distribution: 'shell',
      innerRadius: 150,
      outerRadius: 720,
      sizeRange: [0.8, 2.6],
      opacityRange: [0.22, 0.95],
      sizeBias: 1.9,
      depthReference: 0,
      twinkle: budget.twinkle,
    });
    this.root.add(this.farStars.points);

    // 亮星层：几十颗大星撑起景深，比把整层星都放大更像真实星空。
    this.brightStars = createStarCloud({
      count: budget.brightStars,
      seed: 'memoria-bright',
      palette,
      distribution: 'shell',
      innerRadius: 90,
      outerRadius: 540,
      sizeRange: [5, 13],
      opacityRange: [0.42, 0.95],
      sizeBias: 0.55,
      depthReference: 0,
      twinkle: budget.twinkle,
    });
    this.root.add(this.brightStars.points);

    this.midStars = createStarCloud({
      count: budget.midStars,
      seed: 'memoria-mid',
      palette,
      distribution: 'shell',
      innerRadius: 42,
      outerRadius: 160,
      sizeRange: [1.1, 3.2],
      opacityRange: [0.2, 0.8],
      sizeBias: 2.2,
      depthReference: 42,
      twinkle: budget.twinkle,
    });
    this.root.add(this.midStars.points);

    // 星轨 = 轨道计划里的那条曲线，和摄像机取位用的完全是同一份几何。
    this.orbit = createOrbitRenderer(input.plan, palette);
    this.root.add(this.orbit.group);

    this.nodeSpecs = input.nodes;
    this.nodeRenderer = new StarNodeRenderer(input.nodes);
    this.root.add(this.nodeRenderer.group);

    this.dust = createParticleField(palette, undefined, budget.dust);
    if (this.dust) {
      this.root.add(this.dust.points);
    }
  }

  /** G17 星尘流速：近景微粒漂移幅度倍率（1 = 原始，≤2.2）。 */
  setDustFlow(multiplier: number): void {
    this.dust?.setFlow(multiplier);
  }

  /**
   * G19 星空后退：四层（远/亮/中/近）按各自增益后退+拖尾。
   * settings.enabled=false 时增益/拖尾/wrap 全 0，回到原星空。
   */
  setStarRecession(input: {
    cameraPosition: Vector3;
    settings: StarRecessionSettings;
    speedNorm: number;
    /**
     * G20 积分后退偏移（每层）；缺省时按 G19 公式
     * 相机位置×增益计算，G19 画面逐位不变。
     */
    offsets?: Record<string, { x: number; y: number; z: number }>;
  }): void {
    const offsetFor = (layer: 'far' | 'bright' | 'mid' | 'dust'): Vector3 => {
      const integral = input.offsets?.[layer];
      if (integral) return new Vector3(integral.x, integral.y, integral.z);
      return input.cameraPosition.clone()
        .multiplyScalar(recessionGainFor(layer, input.settings, input.speedNorm));
    };
    const layers = [
      ['far', this.farStars],
      ['bright', this.brightStars],
      ['mid', this.midStars],
    ] as const;
    for (const [layer, cloud] of layers) {
      cloud.setRecession({
        cameraPosition: input.cameraPosition,
        offset: offsetFor(layer),
        wrapBox: input.settings.enabled ? RECESSION_LAYER_WRAP[layer] : 0,
        streak: recessionStreakFor(layer, input.settings, input.speedNorm),
      });
    }
    this.dust?.setRecession({
      cameraPosition: input.cameraPosition,
      offset: offsetFor('dust'),
      wrapBox: input.settings.enabled ? RECESSION_LAYER_WRAP.dust : 0,
      streak: recessionStreakFor('dust', input.settings, input.speedNorm),
    });
  }

  /** G20 入场首星迎面变大（approach-grow 节点 id，null 关闭）。 */
  setApproachGrow(nodeId: string | null): void {
    this.nodeRenderer.setApproachGrow(nodeId);
  }

  /** G19 主线生长显现 0–1。 */
  setSpineReveal(fraction: number): void {
    this.spineReveal = fraction;
    this.orbit.setSpineReveal(fraction);
  }

  /** G19 节点显现（id → 0–1）。 */
  setNodeReveal(values: ReadonlyMap<string, number>): void {
    this.nodeReveal = values;
    this.nodeRenderer.setReveal(values);
  }

  getNodeRevealState(): Record<string, number> {
    return this.nodeRenderer.getRevealState();
  }

  /** 星轨亮度：首页低调，穿梭中抬亮。 */
  setTrailIntensity(idle: number, active: number): void {
    this.orbit.setIntensity(idle, active);
  }

  /** 高亮当前正在使用的那几段轨（与摄像机取位用同一份 u 区间）。 */
  setActiveOrbit(uFrom: number, uTo: number): void {
    this.orbit.setActive(uFrom, uTo);
  }

  clearActiveOrbit(): void {
    this.orbit.clearActive();
  }

  /** 入场引导线是否正在被走（第一段飞行时抬亮）。 */
  setEntryActive(active: boolean): void {
    this.orbit.setEntryActive(active);
  }

  /**
   * 重画入场引导线的端点。
   *
   * 首次入场途中改选别的星时，镜头从**当前位置**飞向新目标，
   * 画出来的线必须同步换成这一条——否则画面上的轨迹和镜头路径分家。
   */
  setEntryLine(from: Vector3, to: Vector3): void {
    this.orbit.setEntry(from, to);
  }

  /** 复原成计划里的默认引导线（全景机位 → 第一颗星）。 */
  resetEntryLine(): void {
    this.orbit.resetEntry();
  }

  /** 当前画出来的引导线顶点（与摄像机采样逐点一致）。 */
  getEntryLinePoints(): [number, number, number][] {
    return this.orbit.getEntryPoints();
  }

  /** 当前画出来的引导线端点（逐帧遥测用）。 */
  getEntryLineEndpoints(): { from: [number, number, number]; to: [number, number, number] } {
    return this.orbit.getEntryEndpoints();
  }

  /** 当前被点亮的轨段 id，验收时用来确认「在飞的那条线」是哪几段。 */
  getActiveOrbit(): string[] {
    return this.orbit.getActiveSegments();
  }

  /** 入场引导线是否正在被走（入场段没有主轨参数，只能这样报）。 */
  isEntryOrbitActive(): boolean {
    return this.orbit.isEntryActive();
  }

  /** 轨道模式（G10/G11 双轨 / G12/G13 单主线）：常显淡入，抑制金轨高亮/入场线跳变。 */
  setTrackMode(mode: TrackMode | null): void {
    this.orbit.setTrackMode(mode);
  }

  /** G14 终局增亮（主线/金轨 ribbon 抬亮，几何重建后重放）。 */
  setFinaleBoost(enabled: boolean): void {
    this.finaleBoost = enabled;
    this.orbit.setFinaleBoost(enabled);
  }

  /**
   * G22 行星节点开关：assignment 非 null 时节点渲染为多样行星，
   * null 恢复星点（旧候选画面逐位不变）。几何重建后自动重放。
   */
  setPlanets(assignment: PlanetAssignment | null, seed = 0): void {
    const changed = (assignment === null) !== (this.planetAssignment === null)
      || (assignment !== null && assignment !== this.planetAssignment);
    this.planetAssignment = assignment;
    this.planetSeed = seed;
    if (!changed) return;
    this.root.remove(this.nodeRenderer.group);
    this.nodeRenderer.dispose();
    this.nodeRenderer = assignment
      ? new PlanetNodeRenderer(this.nodeSpecs, assignment, seed)
      : new StarNodeRenderer(this.nodeSpecs);
    if (this.nodeReveal) this.nodeRenderer.setReveal(this.nodeReveal);
    this.root.add(this.nodeRenderer.group);
  }

  /**
   * G13 随机图案几何重建：金轨（OrbitPlan 曲线）、主线/车道、
   * 星辰节点整体换成图案版本；离开 G13 时以原 plan/节点重建还原。
   * 只换几何层，星空背景/粒子不动；visited/focus 由舞台重放。
   */
  rebuildGeometry(plan: OrbitPlan, nodes: readonly StarNodeSpec[]): void {
    this.plan = plan;
    this.root.remove(this.orbit.group);
    this.orbit.dispose();
    this.orbit = createOrbitRenderer(plan, this.palette);
    this.orbit.setFinaleBoost(this.finaleBoost);
    this.orbit.setSpineReveal(this.spineReveal);
    if (this.viewportPx) this.orbit.setViewport(this.viewportPx[0], this.viewportPx[1]);
    this.root.add(this.orbit.group);
    this.nodeSpecs = nodes;
    this.root.remove(this.nodeRenderer.group);
    this.nodeRenderer.dispose();
    this.nodeRenderer = this.planetAssignment
      ? new PlanetNodeRenderer(nodes, this.planetAssignment, this.planetSeed)
      : new StarNodeRenderer(nodes);
    if (this.nodeReveal) this.nodeRenderer.setReveal(this.nodeReveal);
    this.root.add(this.nodeRenderer.group);
    if (this.debugRenderer) {
      this.root.remove(this.debugRenderer.group);
      this.debugRenderer.dispose();
      this.debugRenderer = null;
    }
    this.debugNetwork = null;
    if (this.debugEnabled) this.setDebugView(true);
  }

  private debugNetwork: TrackNetwork | null = null;

  /** G12+ 开发者调试视图开关（多线 + 射线/向量 + 停靠标记）。
   * network 由舞台按候选传入（G16 为八字网络，调试多线随之切换）。 */
  setDebugView(enabled: boolean, network?: TrackNetwork): void {
    this.debugEnabled = enabled;
    if (network && network !== this.debugNetwork) {
      this.debugNetwork = network;
      if (this.debugRenderer) {
        this.root.remove(this.debugRenderer.group);
        this.debugRenderer.dispose();
        this.debugRenderer = null;
      }
    }
    if (enabled && !this.debugRenderer) {
      this.debugRenderer = createCameraDebugRenderer(
        this.debugNetwork ?? createTrackNetwork(this.plan),
      );
      this.root.add(this.debugRenderer.group);
    }
    this.debugRenderer?.setEnabled(enabled);
  }

  isDebugViewEnabled(): boolean {
    return this.debugRenderer?.isEnabled() ?? false;
  }

  /** 调试动态线更新（仅开启时调用，预分配缓冲原地写）。 */
  updateDebug(position: Vector3, forward: Vector3, velocity: Vector3): void {
    this.debugRenderer?.update(position, forward, velocity);
  }

  /** 轨道线状态（验收用）。 */
  getTrackState(): ReturnType<OrbitRenderer['getTrackState']> {
    return this.orbit.getTrackState();
  }

  setViewport(pixelRatio: number, height: number, width?: number): void {
    if (width) {
      this.viewportPx = [width * pixelRatio, height * pixelRatio];
      this.orbit.setViewport(this.viewportPx[0], this.viewportPx[1]);
    }
    this.farStars.setViewport(pixelRatio, height);
    this.midStars.setViewport(pixelRatio, height);
    this.brightStars.setViewport(pixelRatio, height);
    this.dust?.setViewport(pixelRatio, height);
  }

  /** 运行时降级：只调粒子层与 DPR，不重建几何体（重建会掉帧并让亮度突跳）。 */
  setQuality(level: QualityLevel): void {
    this.budget = QUALITY_BUDGETS[level];
    this.dust?.setVisible(this.budget.dust > 0);
    this.nebulae.group.visible = this.budget.nebulae > 0;
  }

  update(elapsed: number, delta: number, cameraPosition?: Vector3): void {
    this.farStars.setTime(elapsed);
    this.midStars.setTime(elapsed);
    this.brightStars.setTime(elapsed);
    this.dust?.setTime(elapsed);

    this.orbit.update(elapsed, delta);
    this.nodeRenderer.update(elapsed, delta, cameraPosition);
  }

  dispose(): void {
    this.farStars.dispose();
    this.midStars.dispose();
    this.brightStars.dispose();
    this.dust?.dispose();
    this.nebulae.dispose();
    this.orbit.dispose();
    this.debugRenderer?.dispose();
    this.nodeRenderer.dispose();

    this.root.clear();
  }
}
