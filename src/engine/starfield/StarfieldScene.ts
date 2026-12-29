import { Color, Scene, type Vector3 } from 'three';

import { StarNodeRenderer } from '../nodes/StarNodeRenderer';
import type { StarNodeSpec } from '../nodes/StarNodeConfig';
import { createOrbitRenderer, type OrbitRenderer } from '../orbit/OrbitRenderer';
import type { OrbitPlan } from '../orbit/OrbitPlan';
import { createParticleField, type ParticleField } from '../particles/ParticleField';
import {
  createNebulae,
  createStarCloud,
  type NebulaField,
  type StarCloud,
} from '../scene/SceneObjects';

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
  readonly nodeRenderer: StarNodeRenderer;

  private readonly farStars: StarCloud;
  private readonly midStars: StarCloud;
  private readonly brightStars: StarCloud;
  private readonly dust: ParticleField | null;
  private readonly nebulae: NebulaField;
  private readonly orbit: OrbitRenderer;

  private budget: StarfieldBudget;

  constructor(input: StarfieldSceneInput) {
    const { palette, budget } = input;

    this.budget = budget;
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

    this.nodeRenderer = new StarNodeRenderer(input.nodes);
    this.root.add(this.nodeRenderer.group);

    this.dust = createParticleField(palette, undefined, budget.dust);
    if (this.dust) {
      this.root.add(this.dust.points);
    }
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

  /** 轨道模式（G10/G11）：双轨线常显（淡入），抑制金轨高亮/入场线跳变。 */
  setTrackMode(mode: 'G10' | 'G11' | null): void {
    this.orbit.setTrackMode(mode);
  }

  /** 轨道线状态（验收用）。 */
  getTrackState(): ReturnType<OrbitRenderer['getTrackState']> {
    return this.orbit.getTrackState();
  }

  setViewport(pixelRatio: number, height: number): void {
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
    this.nodeRenderer.dispose();

    this.root.clear();
  }
}
