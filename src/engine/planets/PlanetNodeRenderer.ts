import {
  AdditiveBlending,
  Color,
  DoubleSide,
  Group,
  Mesh,
  MeshBasicMaterial,
  RingGeometry,
  ShaderMaterial,
  SphereGeometry,
  Sprite,
  SpriteMaterial,
  type Vector3,
} from 'three';

import { damp } from '../math/easing';
import type { StarNodeSpec } from '../nodes/StarNodeConfig';
import { IGNITION_SECONDS } from '../nodes/StarNodeConfig';
import { createGlowTexture, createRingTexture } from '../scene/TextureFactory';
import { planetTexture, ringTexture } from './planetTexture';
import type { PlanetAssignment, PlanetProfile } from './planetTypes';

/**
 * 行星节点渲染器（G22，仅 G22 启用；旧候选仍用 StarNodeRenderer）。
 *
 * 每节点 = 程序化纹理球体（共享几何、纹理缓存）+ 大气光晕
 * 精灵 + 可选行星环 + 访问环。光照用轻量自定义 shader
 * （固定光向漫反射 + fresnel 大气 rim），不依赖场景灯光；
 * 7 颗星共 7 个 draw call 量级，像素比沿用舞台上限。
 * 状态接口与 StarNodeRenderer 对齐（hover/focus/visited/
 * reveal/ignite），舞台与场景无需分叉逻辑。
 */

const PLANET_RADIUS = 0.8;
/** 共享球几何：7 颗行星同一份，半径靠 scale 区分。 */
const sharedSphere = new SphereGeometry(1, 40, 28);

const VERTEX = /* glsl */ `
  varying vec2 vUv;
  varying vec3 vNormal;
  varying vec3 vViewDir;
  void main() {
    vUv = uv;
    vec4 worldPos = modelMatrix * vec4(position, 1.0);
    vNormal = normalize(mat3(modelMatrix) * normal);
    vViewDir = normalize(cameraPosition - worldPos.xyz);
    gl_Position = projectionMatrix * viewMatrix * worldPos;
  }
`;

const FRAGMENT = /* glsl */ `
  uniform sampler2D uMap;
  uniform vec3 uTint;
  uniform vec3 uAtmosphere;
  uniform float uOpacity;
  uniform float uBoost;
  varying vec2 vUv;
  varying vec3 vNormal;
  varying vec3 vViewDir;
  void main() {
    vec3 tex = texture2D(uMap, vUv).rgb * uTint;
    vec3 lightDir = normalize(vec3(0.55, 0.75, 0.65));
    float diffuse = clamp(dot(normalize(vNormal), lightDir), 0.0, 1.0);
    float wrap = clamp((diffuse + 0.35) / 1.35, 0.0, 1.0);
    vec3 color = tex * (0.34 + 0.82 * wrap) * uBoost;
    float fresnel = pow(1.0 - clamp(dot(normalize(vNormal), normalize(vViewDir)), 0.0, 1.0), 2.6);
    color += uAtmosphere * fresnel * (0.55 + 0.45 * wrap);
    gl_FragColor = vec4(color, uOpacity);
  }
`;

type Entry = {
  spec: StarNodeSpec;
  profile: PlanetProfile;
  position: Vector3;
  group: Group;
  planet: Mesh;
  material: ShaderMaterial;
  halo: Sprite;
  visitedRing: Sprite;
  spinSpeed: number;
  scale: number;
  opacity: number;
  ignition: number;
  igniteFrom: number | null;
};

export class PlanetNodeRenderer {
  readonly group = new Group();
  private readonly entries: Entry[] = [];
  private hoveredId: string | null = null;
  private focusId: string | null = null;
  private readonly visited = new Set<string>();
  private readonly reveal = new Map<string, number>();

  constructor(
    specs: readonly StarNodeSpec[],
    assignment: PlanetAssignment,
    variantSeed: number,
  ) {
    const glow = createGlowTexture();
    const ringTex = createRingTexture();
    specs.forEach((spec, index) => {
      const profile = assignment.get(spec.id)!;
      const texture = planetTexture(profile, variantSeed);
      const material = new ShaderMaterial({
        vertexShader: VERTEX,
        fragmentShader: FRAGMENT,
        transparent: true,
        uniforms: {
          uMap: { value: texture },
          uTint: {
            value: texture
              ? new Color(0xffffff)
              : new Color(profile.palette[0]),
          },
          uAtmosphere: { value: new Color(profile.atmosphere) },
          uOpacity: { value: 1 },
          uBoost: { value: 1 },
        },
      });
      const planet = new Mesh(sharedSphere, material);
      planet.renderOrder = 9;
      const group = new Group();
      group.position.set(spec.position[0], spec.position[1], spec.position[2]);
      // 自转轴倾角各异（档案种子派生，确定性）。
      group.rotation.z = ((profile.seedOffset % 24) - 12) * (Math.PI / 180);
      group.add(planet);

      if (profile.ring) {
        const ringGeo = new RingGeometry(1.45, 2.25, 64, 1);
        // RingGeometry UV 是平面映射；改成径向 u 以贴条带纹理。
        const pos = ringGeo.attributes.position!;
        const uv = ringGeo.attributes.uv!;
        for (let i = 0; i < pos.count; i += 1) {
          const radius = Math.hypot(pos.getX(i), pos.getY(i));
          uv.setXY(i, (radius - 1.45) / (2.25 - 1.45), 0.5);
        }
        const ring = new Mesh(ringGeo, new MeshBasicMaterial({
          map: ringTexture(profile),
          color: new Color(profile.ringColor),
          transparent: true,
          opacity: 0.85,
          side: DoubleSide,
          depthWrite: false,
        }));
        ring.rotation.x = Math.PI / 2 - profile.ringTiltDeg * (Math.PI / 180);
        ring.renderOrder = 8;
        group.add(ring);
      }

      const halo = new Sprite(new SpriteMaterial({
        map: glow,
        color: new Color(profile.atmosphere),
        transparent: true,
        opacity: 0.5,
        depthWrite: false,
        depthTest: false,
        blending: AdditiveBlending,
      }));
      halo.renderOrder = 10;
      group.add(halo);

      const visitedRing = new Sprite(new SpriteMaterial({
        map: ringTex,
        color: new Color(profile.atmosphere),
        transparent: true,
        opacity: 0,
        depthWrite: false,
        depthTest: false,
        blending: AdditiveBlending,
      }));
      visitedRing.renderOrder = 10;
      group.add(visitedRing);

      this.group.add(group);
      this.entries.push({
        spec,
        profile,
        position: group.position.clone(),
        group,
        planet,
        material,
        halo,
        visitedRing,
        spinSpeed: 0.03 + (index % 3) * 0.012,
        scale: 1,
        opacity: 1,
        ignition: 0,
        igniteFrom: null,
      });
    });
  }

  setHovered(id: string | null): void { this.hoveredId = id; }
  setFocus(id: string | null): void { this.focusId = id; }
  setVisited(ids: readonly string[]): void {
    this.visited.clear();
    ids.forEach((id) => this.visited.add(id));
  }
  setReveal(values: ReadonlyMap<string, number>): void {
    this.reveal.clear();
    for (const [id, value] of values) {
      this.reveal.set(id, Math.min(1, Math.max(0, value)));
    }
  }
  /** 行星是真实物体，不做距离补偿；接口保留与星点渲染器对齐。 */
  setApproachGrow(): void { /* no-op：行星不做距离补偿 */ }
  getRevealState(): Record<string, number> {
    const state: Record<string, number> = {};
    for (const entry of this.entries) {
      state[entry.spec.id] = this.reveal.get(entry.spec.id) ?? 1;
    }
    return state;
  }
  getAnchors(): { id: string; position: Vector3 }[] {
    return this.entries.map((entry) => ({ id: entry.spec.id, position: entry.position }));
  }
  ignite(id: string, elapsed: number): void {
    const entry = this.entries.find((item) => item.spec.id === id);
    if (!entry) return;
    entry.igniteFrom = elapsed;
    entry.ignition = 0;
  }
  reset(): void {
    this.entries.forEach((entry) => {
      entry.igniteFrom = null;
      entry.ignition = 0;
      entry.scale = 1;
      entry.opacity = 1;
    });
    this.visited.clear();
    this.focusId = null;
    this.hoveredId = null;
  }

  update(elapsed: number, delta: number): void {
    for (const entry of this.entries) {
      if (entry.igniteFrom !== null) {
        const progress = Math.min(1, Math.max(0, (elapsed - entry.igniteFrom) / IGNITION_SECONDS));
        entry.ignition = 1 - (1 - progress) ** 2.2;
        if (progress >= 1) {
          entry.igniteFrom = null;
          entry.ignition = 1;
        }
      }
      const reveal = this.reveal.get(entry.spec.id) ?? 1;
      const isFocus = this.focusId === entry.spec.id;
      const isHovered = this.hoveredId === entry.spec.id;
      const isVisited = this.visited.has(entry.spec.id);
      const breathing = isFocus ? 1 + Math.sin(elapsed * 2.1) * 0.02 : 1;
      const targetScale = (isHovered ? 1.1 : isFocus ? 1.05 : 1)
        * breathing
        * (0.25 + 0.75 * reveal);
      entry.scale = damp(entry.scale, targetScale, 7, delta);
      entry.opacity = damp(entry.opacity, reveal, 7, delta);

      const radius = PLANET_RADIUS * entry.profile.radiusScale * entry.scale;
      entry.planet.scale.setScalar(radius);
      entry.planet.rotation.y += delta * entry.spinSpeed * (isFocus ? 1.6 : 1);
      entry.material.uniforms.uOpacity!.value = entry.opacity;
      entry.material.uniforms.uBoost!.value = 0.92
        + entry.ignition * 0.35
        + (isHovered ? 0.18 : 0)
        + (isVisited ? 0.08 : 0);

      const haloSize = radius * (isFocus || isHovered ? 4.6 : 3.9);
      entry.halo.scale.set(haloSize, haloSize, 1);
      (entry.halo.material as SpriteMaterial).opacity = entry.opacity
        * (0.2 + entry.ignition * 0.22 + (isHovered ? 0.16 : 0));

      const ringSize = radius * 2.9;
      entry.visitedRing.scale.set(ringSize, ringSize, 1);
      (entry.visitedRing.material as SpriteMaterial).opacity = isVisited && reveal > 0.9
        ? 0.34
        : 0;
      entry.group.visible = reveal > 0.01;
    }
  }

  dispose(): void {
    for (const entry of this.entries) {
      entry.material.dispose();
      (entry.halo.material as SpriteMaterial).dispose();
      (entry.visitedRing.material as SpriteMaterial).dispose();
      entry.group.traverse((child) => {
        if (child instanceof Mesh && child.geometry !== sharedSphere) {
          child.geometry.dispose();
          (child.material as MeshBasicMaterial).dispose();
        }
      });
    }
    this.group.clear();
    this.entries.length = 0;
  }
}
