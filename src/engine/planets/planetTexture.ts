import { CanvasTexture, SRGBColorSpace, type Texture } from 'three';

import { createSeededRandom } from '../starfield/generateStars';
import type { PlanetProfile } from './planetTypes';

/**
 * 程序化行星纹理（G22）：canvas 等距柱状投影 + value noise fbm，
 * 零外部图片、零新依赖。
 *
 * 参考（只借算法思想，代码自写）：
 * - value noise / fbm：格点哈希 + quintic fade 平滑插值，
 *   多倍频叠加（persistence≈0.5、lacunarity≈2）
 *   https://www.mysimulator.uk/content/tutorials/procedural-textures-tutorial.html
 * - 气态巨行星纬向条纹 + 湍流扰动 + 大红斑式风暴眼：
 *   条纹由纬度函数生成、边缘以噪声扭曲
 *   （ProceduralPlanets, MIT, https://github.com/ZyFou/ProceduralPlanets
 *   仅作形态参考，未复制代码、未引入依赖）
 * 经度方向格点周期包裹，纹理左右接缝无痕；纹理按
 * 档案+种子变体缓存，重复打开不重复生成。
 */

const WIDTH = 256;
const HEIGHT = 128;

type Rgb = [number, number, number];

function hexToRgb(hex: string): Rgb {
  const value = parseInt(hex.replace('#', ''), 16);
  return [(value >> 16) & 255, (value >> 8) & 255, value & 255];
}

function mix(a: Rgb, b: Rgb, t: number): Rgb {
  const clamped = Math.min(1, Math.max(0, t));
  return [
    a[0] + (b[0] - a[0]) * clamped,
    a[1] + (b[1] - a[1]) * clamped,
    a[2] + (b[2] - a[2]) * clamped,
  ];
}

/** 经度周期包裹的 value noise（x 方向 period 格点循环）。 */
function makeNoise(seed: number): (x: number, y: number, period: number) => number {
  const random = createSeededRandom(seed >>> 0);
  const table = new Float32Array(256);
  for (let i = 0; i < 256; i += 1) table[i] = random();
  const hash = (ix: number, iy: number, period: number): number => {
    const wrappedX = ((ix % period) + period) % period;
    return table[(wrappedX * 73 + iy * 149) & 255]!;
  };
  const fade = (t: number) => t * t * t * (t * (t * 6 - 15) + 10);
  return (x, y, period) => {
    const ix = Math.floor(x);
    const iy = Math.floor(y);
    const fx = x - ix;
    const fy = y - iy;
    const u = fade(fx);
    const v = fade(fy);
    const top = hash(ix, iy, period) + (hash(ix + 1, iy, period) - hash(ix, iy, period)) * u;
    const bottom = hash(ix, iy + 1, period)
      + (hash(ix + 1, iy + 1, period) - hash(ix, iy + 1, period)) * u;
    return top + (bottom - top) * v;
  };
}

function fbm(
  noise: ReturnType<typeof makeNoise>,
  x: number,
  y: number,
  basePeriod: number,
  octaves = 4,
): number {
  let value = 0;
  let amplitude = 0.5;
  let period = basePeriod;
  for (let i = 0; i < octaves; i += 1) {
    value += amplitude * noise(x * period, y * period * 0.5, period);
    period *= 2;
    amplitude *= 0.5;
  }
  return value; // 约 0–0.94
}

function shadePixel(
  profile: PlanetProfile,
  u: number,
  v: number,
  noise: ReturnType<typeof makeNoise>,
  spotCenter: { u: number; v: number },
): Rgb {
  const [base, light, deep] = profile.palette.map(hexToRgb) as [Rgb, Rgb, Rgb];
  const scale = profile.features.noiseScale;
  const n = fbm(noise, u, v, Math.max(2, Math.round(scale * 2)));
  const lat = Math.abs(v - 0.5) * 2; // 0 赤道 → 1 极地

  switch (profile.type) {
    case 'gas-giant':
    case 'ringed': {
      // 纬向条纹：纬度正弦 + 噪声扭曲边缘（湍流感）。
      const warp = (fbm(noise, u, v, 4, 3) - 0.47) * 0.16;
      const band = 0.5 + 0.5 * Math.sin((v + warp) * Math.PI * 2 * profile.features.bandCount);
      let color = mix(deep, base, 0.35 + band * 0.55);
      color = mix(color, light, Math.max(0, band - 0.72) * 1.8);
      // 风暴眼：椭圆斑点（大红斑/心形风暴的抽象）。
      const du = Math.min(Math.abs(u - spotCenter.u), 1 - Math.abs(u - spotCenter.u));
      const dv = (v - spotCenter.v) * 2.2;
      const spotDist = Math.hypot(du * 3.2, dv);
      if (profile.features.spot > 0 && spotDist < 0.22) {
        color = mix(color, light, (1 - spotDist / 0.22) * 0.75 * profile.features.spot);
      }
      return mix(color, deep, lat * lat * 0.35);
    }
    case 'ice': {
      let color = mix(base, light, 0.12 + n * 0.5);
      // 冰裂纹：ridged noise 细线。
      const crack = Math.pow(1 - Math.abs(n * 2 - 0.94), 14);
      color = mix(color, deep, Math.min(0.55, crack * 0.8));
      // 极光/条纹档案带纬向光幕感。
      if (profile.features.bandCount > 0) {
        const curtain = Math.max(0, Math.sin(v * Math.PI * profile.features.bandCount)) * lat;
        color = mix(color, light, curtain * 0.35);
      }
      return mix(color, light, lat * 0.28);
    }
    case 'lava': {
      // 暗色地壳 + 发光熔岩裂纹（ridged fbm）。
      const ridge = Math.pow(1 - Math.abs(fbm(noise, u, v, 6, 5) * 2 - 0.94), 6);
      let color = mix(deep, base, n * 0.8);
      color = mix(color, light, Math.min(1, ridge * 1.35) * (0.42 + profile.features.spot * 0.38));
      return color;
    }
    case 'ocean':
    case 'emerald': {
      // 海陆：fbm 阈值分大陆，浅滩过渡，极地冰盖（海洋）。
      const land = n > 0.52;
      let color = land
        ? mix(base, light, (n - 0.52) * 2.4)
        : mix(deep, base, n * 1.5);
      if (!land && n > 0.47) color = mix(color, light, 0.35); // 浅滩/云絮
      const cloud = fbm(noise, u + 0.37, v, 6, 3);
      if (cloud > 0.62) color = mix(color, [255, 255, 255], (cloud - 0.62) * 1.6);
      if (profile.type === 'ocean') color = mix(color, [240, 248, 255], Math.max(0, lat - 0.78) * 3.2);
      return color;
    }
    case 'desert': {
      // 沙丘波纹：纬向细纹 + 大尺度色斑。
      const dune = 0.5 + 0.5 * Math.sin((v * 26 + n * 6) * Math.PI);
      let color = mix(deep, base, 0.3 + n * 0.7);
      color = mix(color, light, dune * 0.28);
      return mix(color, light, Math.max(0, lat - 0.82) * 1.4);
    }
    case 'amethyst': {
      // 晶面：fbm 量化分级成切面 + 高光闪点。
      const facet = Math.floor(n * 7) / 7;
      let color = mix(deep, base, facet * 1.15);
      color = mix(color, light, Math.max(0, facet - 0.62) * 1.7);
      const sparkle = noise(u * 64, v * 32, 64);
      if (sparkle > 0.93) color = mix(color, [255, 255, 255], 0.7);
      return color;
    }
    default:
      return mix(deep, light, n);
  }
}

const textureCache = new Map<string, Texture>();

/**
 * 生成（或取缓存）行星表面纹理。无 canvas 环境（单测 jsdom）
 * 返回 null，渲染层退回纯色材质，不报错。
 */
export function planetTexture(profile: PlanetProfile, variantSeed: number): Texture | null {
  const key = `${profile.id}:${variantSeed >>> 0}`;
  const cached = textureCache.get(key);
  if (cached) return cached;
  if (typeof document === 'undefined') return null;
  const canvas = document.createElement('canvas');
  canvas.width = WIDTH;
  canvas.height = HEIGHT;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  const seed = (variantSeed ^ (profile.seedOffset * 2654435761)) >>> 0;
  const random = createSeededRandom(seed);
  const noise = makeNoise(seed);
  const spotCenter = { u: random(), v: 0.32 + random() * 0.36 };
  const image = ctx.createImageData(WIDTH, HEIGHT);
  for (let y = 0; y < HEIGHT; y += 1) {
    for (let x = 0; x < WIDTH; x += 1) {
      const [r, g, b] = shadePixel(profile, x / WIDTH, y / HEIGHT, noise, spotCenter);
      const offset = (y * WIDTH + x) * 4;
      image.data[offset] = r;
      image.data[offset + 1] = g;
      image.data[offset + 2] = b;
      image.data[offset + 3] = 255;
    }
  }
  ctx.putImageData(image, 0, 0);
  const texture = new CanvasTexture(canvas);
  texture.colorSpace = SRGBColorSpace;
  texture.anisotropy = 4;
  // 缓存上限：18 档案 × 少量变体，超限清最旧。
  if (textureCache.size >= 36) {
    const oldest = textureCache.keys().next().value;
    if (oldest) {
      textureCache.get(oldest)?.dispose();
      textureCache.delete(oldest);
    }
  }
  textureCache.set(key, texture);
  return texture;
}

/** 环纹理：径向条带 alpha（1D 渐变画在环面上）。 */
export function ringTexture(profile: PlanetProfile): Texture | null {
  const key = `ring:${profile.id}`;
  const cached = textureCache.get(key);
  if (cached) return cached;
  if (typeof document === 'undefined') return null;
  const canvas = document.createElement('canvas');
  canvas.width = 128;
  canvas.height = 8;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  const random = createSeededRandom(profile.seedOffset * 97 + 13);
  for (let x = 0; x < 128; x += 1) {
    const t = x / 128;
    const alpha = Math.sin(t * Math.PI) * (0.35 + random() * 0.5);
    ctx.fillStyle = profile.ringColor;
    ctx.globalAlpha = alpha;
    ctx.fillRect(x, 0, 1, 8);
  }
  const texture = new CanvasTexture(canvas);
  texture.colorSpace = SRGBColorSpace;
  textureCache.set(key, texture);
  return texture;
}
