import { AdditiveBlending, Group, Sprite, SpriteMaterial, type Texture, type Vector3 } from 'three';

import { damp } from '../math/easing';
import { toVector3 } from '../math/vector';
import { createGlowTexture, createRingTexture } from '../scene/TextureFactory';

import {
  CORE_SCALE_RATIO,
  IGNITION_SECONDS,
  NODE_VISUALS,
  RING_SCALE_RATIO,
  type NodeVisualState,
  type StarNodeSpec,
} from './StarNodeConfig';

type Entry = {
  spec: StarNodeSpec;
  position: Vector3;
  halo: Sprite;
  core: Sprite;
  ring: Sprite;
  scale: number;
  opacity: number;
  ringOpacity: number;
  ignition: number;
  igniteFrom: number | null;
};

export type NodeAnchor = { id: string; position: Vector3 };

/**
 * 星辰节点的渲染器。
 *
 * 每个节点 = 光晕 + 核心 + 访问环，共三个精灵。
 * 七颗星二十一个精灵，比起给每颗星建一套自定义 shader 更省也更好调；
 * 状态变化通过插值逼近目标值，因此「点亮」是渐亮而不是硬切。
 */
export class StarNodeRenderer {
  readonly group = new Group();

  private readonly entries: Entry[] = [];
  private readonly glowTexture: Texture | null;
  private readonly ringTexture: Texture | null;

  private hoveredId: string | null = null;
  private focusId: string | null = null;
  private readonly visited = new Set<string>();
  /**
   * G19 入场显现：每颗星 0–1（0 = 隐藏不剧透，1 = 完全显现）。
   * 缺省全 1（旧候选行为不变）；舞台按入场/旅程进度写入，
   * update 里缩放+透明度乘显现因子（小到大、暗到亮）。
   */
  private readonly reveal = new Map<string, number>();
  /**
   * G20 入场首星迎面变大：该节点尺寸补偿改 sqrt(距离) 口径。
   * 原补偿 ∝ 距离使角尺寸近恒定——相机迎面接近时星不变大，
   * 是入场「感觉向后跑」的机制之一；sqrt 口径下角尺寸
   * ∝ 1/sqrt(距离)，接近时明确变大又不爆炸。
   */
  private approachGrowId: string | null = null;

  constructor(specs: readonly StarNodeSpec[]) {
    this.glowTexture = createGlowTexture();
    this.ringTexture = createRingTexture();

    specs.forEach((spec) => {
      const halo = this.createSprite(spec.tint, 1, this.glowTexture);
      const core = this.createSprite(0xffffff, 1, this.glowTexture);
      const ring = this.createSprite(spec.tint, 0, this.ringTexture);

      this.group.add(halo, core, ring);

      this.entries.push({
        spec,
        position: toVector3(spec.position),
        halo,
        core,
        ring,
        scale: NODE_VISUALS.idle.scale,
        opacity: NODE_VISUALS.idle.opacity,
        ringOpacity: 0,
        ignition: 0,
        igniteFrom: null,
      });
    });
  }

  private createSprite(tint: number, opacity: number, texture: Texture | null): Sprite {
    const material = new SpriteMaterial({
      map: texture,
      color: tint,
      transparent: true,
      opacity,
      depthWrite: false,
      depthTest: false,
      blending: AdditiveBlending,
    });

    const sprite = new Sprite(material);
    sprite.renderOrder = 10;
    return sprite;
  }

  setHovered(id: string | null): void {
    this.hoveredId = id;
  }

  setFocus(id: string | null): void {
    this.focusId = id;
  }

  setVisited(ids: readonly string[]): void {
    this.visited.clear();
    ids.forEach((id) => this.visited.add(id));
  }

  /** G19 显现进度（id → 0–1；未写入的星默认 1）。 */
  setReveal(values: ReadonlyMap<string, number>): void {
    this.reveal.clear();
    for (const [id, value] of values) {
      this.reveal.set(id, Math.min(1, Math.max(0, value)));
    }
  }

  setApproachGrow(nodeId: string | null): void {
    this.approachGrowId = nodeId;
  }

  /** 显现状态（验收读数：每颗星当前显现 0–1）。 */
  getRevealState(): Record<string, number> {
    const state: Record<string, number> = {};
    for (const entry of this.entries) {
      state[entry.spec.id] = this.reveal.get(entry.spec.id) ?? 1;
    }
    return state;
  }

  /** 开始点亮动画；实际强度在 update() 里按经过时间推进。 */
  ignite(id: string, elapsed: number): void {
    const entry = this.entries.find((item) => item.spec.id === id);
    if (!entry) {
      return;
    }
    entry.igniteFrom = elapsed;
    entry.ignition = 0;
  }

  reset(): void {
    this.entries.forEach((entry) => {
      entry.igniteFrom = null;
      entry.ignition = 0;
      entry.scale = NODE_VISUALS.idle.scale;
      entry.opacity = NODE_VISUALS.idle.opacity;
      entry.ringOpacity = 0;
    });
    this.visited.clear();
    this.focusId = null;
    this.hoveredId = null;
  }

  getAnchors(): NodeAnchor[] {
    return this.entries.map((entry) => ({ id: entry.spec.id, position: entry.position }));
  }

  /**
   * @param cameraPosition 用于抑制透视放大：星体是"光源"，不该因为镜头靠近
   *        就变成一颗行星。按距离做一次反向补偿，让视觉尺寸接近恒定。
   */
  update(elapsed: number, delta: number, cameraPosition?: Vector3): void {
    const lambda = 7;

    this.entries.forEach((entry) => {
      if (entry.igniteFrom !== null) {
        const progress = Math.min(1, Math.max(0, (elapsed - entry.igniteFrom) / IGNITION_SECONDS));
        // 先冲高再回落，避免「线性变亮」那种仪表盘感。
        entry.ignition = 1 - (1 - progress) ** 2.2;
        if (progress >= 1) {
          entry.igniteFrom = null;
          entry.ignition = 1;
        }
      }

      const state = this.resolveState(entry);
      const visual = NODE_VISUALS[state];

      // 旅程中正在靠近的节点：轻微呼吸，提示「这是目标」。
      const breathing =
        entry.spec.id === this.focusId && state === 'focused'
          ? 1 + Math.sin(elapsed * 2.1) * 0.045
          : 1;

      const reveal = this.reveal.get(entry.spec.id) ?? 1;
      const targetScale = visual.scale * breathing
        * (state === 'lit' ? 0.88 + entry.ignition * 0.3 : 1)
        * (0.3 + 0.7 * reveal);
      const targetOpacity = visual.opacity * reveal;
      const targetRing = this.visited.has(entry.spec.id) && reveal > 0.9
        ? Math.max(visual.ringOpacity, 0.55)
        : 0;

      entry.scale = damp(entry.scale, targetScale, lambda, delta);
      entry.opacity = damp(entry.opacity, targetOpacity, lambda, delta);
      entry.ringOpacity = damp(entry.ringOpacity, targetRing, lambda, delta);

      const distance = cameraPosition ? cameraPosition.distanceTo(entry.position) : 24;
      const sizeCompensation = entry.spec.id === this.approachGrowId
        ? Math.min(1.3, Math.max(0.5, Math.sqrt(distance / 28)))
        : Math.min(1.3, Math.max(0.4, distance / 28));

      const haloSize = entry.spec.haloRadius * 2 * entry.scale * sizeCompensation;
      const coreSize =
        entry.spec.haloRadius * 2 * CORE_SCALE_RATIO * entry.scale * sizeCompensation;
      const ringSize = entry.spec.haloRadius * 2 * RING_SCALE_RATIO * entry.scale * sizeCompensation;

      entry.halo.scale.set(haloSize, haloSize, 1);
      entry.core.scale.set(coreSize, coreSize, 1);
      entry.ring.scale.set(ringSize, ringSize, 1);

      entry.halo.position.copy(entry.position);
      entry.core.position.copy(entry.position);
      entry.ring.position.copy(entry.position);

      // 光晕随显现渐强（入场首星光晕渐强），核心同步渐亮。
      (entry.halo.material as SpriteMaterial).opacity = entry.opacity * 0.85;
      (entry.core.material as SpriteMaterial).opacity = Math.min(1, entry.opacity * 1.05);
      (entry.ring.material as SpriteMaterial).opacity = entry.ringOpacity * 0.65;
      entry.ring.visible = entry.ringOpacity > 0.01;
      const visible = reveal > 0.01;
      entry.halo.visible = visible;
      entry.core.visible = visible;
    });
  }

  private resolveState(entry: Entry): NodeVisualState {
    const id = entry.spec.id;

    if (this.focusId === id) {
      return entry.ignition > 0.35 ? 'lit' : 'focused';
    }

    if (this.visited.has(id)) {
      return 'visited';
    }

    if (this.hoveredId === id) {
      return 'hovered';
    }

    return 'idle';
  }

  dispose(): void {
    this.entries.forEach((entry) => {
      (entry.halo.material as SpriteMaterial).dispose();
      (entry.core.material as SpriteMaterial).dispose();
      (entry.ring.material as SpriteMaterial).dispose();
    });

    this.group.clear();
    this.entries.length = 0;

    this.glowTexture?.dispose();
    this.ringTexture?.dispose();
  }
}
