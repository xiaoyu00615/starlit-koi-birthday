import {
  AdditiveBlending,
  BufferAttribute,
  BufferGeometry,
  Group,
  Line,
  Points,
  ShaderMaterial,
  Sprite,
  SpriteMaterial,
  Vector3,
} from 'three';

import { createRandom, hashSeed, type RandomSource } from '@/shared/utils/random';

import { createStarPointMaterial } from '../particles/StarPointMaterial';
import type { StarfieldPalette } from '../starfield/StarfieldConfig';
import { createNebulaTexture } from './TextureFactory';

/** 16 进制 → 0–1 的显示空间分量（不做线性化，理由见 StarPointMaterial）。 */
export function channels(hex: number): [number, number, number] {
  return [((hex >> 16) & 0xff) / 255, ((hex >> 8) & 0xff) / 255, (hex & 0xff) / 255];
}

function pickTint(random: RandomSource, palette: StarfieldPalette): [number, number, number] {
  const roll = random();

  if (roll < 0.58) {
    return channels(palette.ink);
  }
  if (roll < 0.82) {
    return channels(palette.champagne);
  }
  if (roll < 0.94) {
    return channels(palette.goldBright);
  }
  return channels(palette.cool);
}

export type StarCloudConfig = {
  count: number;
  seed: string;
  palette: StarfieldPalette;
  /** shell：球壳均布；slab：长方体体积内均布（近景尘埃用）。 */
  distribution: 'shell' | 'slab';
  /** shell 用：内 / 外半径。 */
  innerRadius?: number;
  outerRadius?: number;
  /** slab 用：半宽。 */
  spread?: [number, number, number];
  /** slab 用：中心偏移。 */
  offset?: [number, number, number];
  sizeRange: [number, number];
  opacityRange: [number, number];
  /** 0 表示屏幕固定大小，>0 为透视参考距离。 */
  depthReference: number;
  twinkle: boolean;
  /** 顶点着色器里的漂浮幅度，0 表示完全静止。 */
  drift?: number;
  /** 星等分布指数：>1 偏向小星，<1 偏向大星。默认 1.8。 */
  sizeBias?: number;
};

export type StarCloud = {
  points: Points;
  setTime: (elapsed: number) => void;
  /** 视口变化时同步像素比与画布高度补偿。 */
  setViewport: (pixelRatio: number, height: number) => void;
  setDrift: (drift: number) => void;
  dispose: () => void;
};

/**
 * 一次性构建点云。
 * 位置与颜色在初始化时算完，运行期只改 uniform，
 * 因此每帧不会产生新的几何体、材质或数组。
 */
export function createStarCloud(config: StarCloudConfig): StarCloud {
  const random = createRandom(hashSeed(config.seed));
  const { count } = config;

  const positions = new Float32Array(count * 3);
  const colors = new Float32Array(count * 3);
  const sizes = new Float32Array(count);
  const opacities = new Float32Array(count);
  const phases = new Float32Array(count);

  const inner = config.innerRadius ?? 120;
  const outer = config.outerRadius ?? 800;
  const spread = config.spread ?? [40, 30, 120];
  const offset = config.offset ?? [0, 0, 0];

  for (let index = 0; index < count; index += 1) {
    let x = 0;
    let y = 0;
    let z = 0;

    if (config.distribution === 'shell') {
      // 球面均匀采样（避免极点堆积用 acos 分布）。
      const theta = random() * Math.PI * 2;
      const u = random() * 2 - 1;
      const phi = Math.acos(u);
      const radius = inner + (outer - inner) * Math.cbrt(random());
      x = radius * Math.sin(phi) * Math.cos(theta);
      y = radius * Math.cos(phi) * 0.72;
      z = radius * Math.sin(phi) * Math.sin(theta);
    } else {
      x = offset[0] + (random() * 2 - 1) * spread[0];
      y = offset[1] + (random() * 2 - 1) * spread[1];
      z = offset[2] + (random() * 2 - 1) * spread[2];
    }

    positions[index * 3] = x;
    positions[index * 3 + 1] = y;
    positions[index * 3 + 2] = z;

    const tint = pickTint(random, config.palette);
    colors[index * 3] = tint[0];
    colors[index * 3 + 1] = tint[1];
    colors[index * 3 + 2] = tint[2];

    // 星等分布：多数是小暗星，少数是醒目的大星。
    // 均匀分布会让星场看起来像噪点，幂律分布才有"星空"的层次。
    const magnitude = random() ** (config.sizeBias ?? 1.8);

    sizes[index] =
      config.sizeRange[0] + (config.sizeRange[1] - config.sizeRange[0]) * magnitude;
    opacities[index] =
      config.opacityRange[0] +
      (config.opacityRange[1] - config.opacityRange[0]) * (0.34 + 0.66 * magnitude);
    phases[index] = random();
  }

  const geometry = new BufferGeometry();
  geometry.setAttribute('position', new BufferAttribute(positions, 3));
  geometry.setAttribute('aColor', new BufferAttribute(colors, 3));
  geometry.setAttribute('aSize', new BufferAttribute(sizes, 1));
  geometry.setAttribute('aOpacity', new BufferAttribute(opacities, 1));
  geometry.setAttribute('aPhase', new BufferAttribute(phases, 1));

  const { material, uniforms } = createStarPointMaterial({
    depthReference: config.depthReference,
    twinkle: config.twinkle ? 1 : 0,
  });

  const driftUniform = material.uniforms.uDrift;

  if (driftUniform) {
    driftUniform.value = config.drift ?? 0;
  }

  const points = new Points(geometry, material);
  points.frustumCulled = false;
  points.matrixAutoUpdate = false;

  return {
    points,
    setTime: (elapsed: number) => {
      uniforms.uTime.value = elapsed;
    },
    setViewport: (pixelRatio: number, height: number) => {
      uniforms.uPixelRatio.value = pixelRatio;
      // 以 900px 高为基准补偿，保证不同屏幕上行星密度观感一致。
      uniforms.uSizeScale.value = Math.max(height, 1) / 900;
    },
    setDrift: (drift: number) => {
      const uniform = material.uniforms.uDrift;

      if (uniform) {
        uniform.value = drift;
      }
    },
    dispose: () => {
      geometry.dispose();
      material.dispose();
    },
  };
}

export type NebulaField = {
  group: Group;
  dispose: () => void;
};

/** 少量星云：给画面加层次，但整体透明度压得很低，绝不遮住星体。 */
export function createNebulae(
  count: number,
  seed: string,
  palette: StarfieldPalette,
): NebulaField {
  const random = createRandom(hashSeed(`${seed}:nebula`));
  const group = new Group();
  const disposables: { dispose: () => void }[] = [];

  // 暖金为主，冷色只做点缀：满天紫蓝会立刻变成"科幻壁纸"，
  // 与 MEMORIA 克制的暖调方向相悖。
  const tints: [number, number, number][] = [
    [216, 165, 74],
    [231, 214, 179],
    [120, 138, 168],
    [190, 150, 96],
  ];

  for (let index = 0; index < count; index += 1) {
    const tint = tints[index % tints.length] ?? FALLBACK_TINT;
    const texture = createNebulaTexture(random, { r: tint[0], g: tint[1], b: tint[2] });

    if (!texture) {
      continue;
    }

    const material = new SpriteMaterial({
      map: texture,
      transparent: true,
      opacity: 0.13 + random() * 0.12,
      depthWrite: false,
      depthTest: true,
      blending: AdditiveBlending,
    });

    const sprite = new Sprite(material);
    const angle = random() * Math.PI * 2;
    const distance = 300 + random() * 380;
    const scale = 320 + random() * 380;

    sprite.position.set(
      Math.cos(angle) * distance,
      (random() * 2 - 1) * 120,
      Math.sin(angle) * distance - 120,
    );
    sprite.scale.set(scale, scale * (0.7 + random() * 0.5), 1);
    sprite.renderOrder = -20;

    group.add(sprite);
    disposables.push(material, texture);
  }

  void palette;

  return {
    group,
    dispose: () => {
      disposables.forEach((item) => item.dispose());
      group.clear();
    },
  };
}

const FALLBACK_TINT: [number, number, number] = [216, 165, 74];

const ROUTE_VERTEX = /* glsl */ `
  attribute float aProgress;
  varying float vProgress;

  void main() {
    vProgress = aProgress;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;

const ROUTE_FRAGMENT = /* glsl */ `
  uniform vec3 uColor;
  uniform float uPhase;
  uniform float uOpacity;
  varying float vProgress;

  void main() {
    float pulse = exp(-pow((vProgress - uPhase) * 7.5, 2.0));
    float alpha = (0.2 + pulse * 0.85) * uOpacity;
    gl_FragColor = vec4(uColor * (0.85 + pulse * 1.5), alpha);
  }
`;

export type RouteTrail = {
  line: Line;
  uniforms: { uPhase: { value: number }; uOpacity: { value: number } };
  dispose: () => void;
};

/**
 * 星轨光带：一条 1px 细线，带一道沿轨道流动的亮带。
 * 这就是「方向性」的来源——线路本身很轻，动的是光。
 */
export function createRouteTrail(
  points: Vector3[],
  palette: StarfieldPalette,
  options?: { color?: number },
): RouteTrail {
  const positions = new Float32Array(points.length * 3);
  const progress = new Float32Array(points.length);

  points.forEach((point, index) => {
    positions[index * 3] = point.x;
    positions[index * 3 + 1] = point.y;
    positions[index * 3 + 2] = point.z;
    progress[index] = points.length > 1 ? index / (points.length - 1) : 0;
  });

  const geometry = new BufferGeometry();
  geometry.setAttribute('position', new BufferAttribute(positions, 3));
  geometry.setAttribute('aProgress', new BufferAttribute(progress, 1));

  const uniforms = {
    uColor: { value: new Vector3(...channels(options?.color ?? palette.goldBright)) },
    uPhase: { value: 0 },
    uOpacity: { value: 0.55 },
  };

  const material = new ShaderMaterial({
    uniforms,
    vertexShader: ROUTE_VERTEX,
    fragmentShader: ROUTE_FRAGMENT,
    transparent: true,
    depthWrite: false,
    blending: AdditiveBlending,
  });

  const line = new Line(geometry, material);
  line.frustumCulled = false;
  line.renderOrder = -5;

  return {
    line,
    uniforms,
    dispose: () => {
      geometry.dispose();
      material.dispose();
    },
  };
}
