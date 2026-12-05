import { CanvasTexture, SRGBColorSpace, type Texture } from 'three';

import type { RandomSource } from '@/shared/utils/random';

/**
 * 程序化贴图。
 * 全部用 canvas 现场绘制：不引入任何外部素材文件，
 * 也就不会出现版权不明的光斑 / 星云图片。
 */

function createCanvas(size: number): CanvasRenderingContext2D | null {
  if (typeof document === 'undefined') {
    return null;
  }

  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;

  const context = canvas.getContext('2d');
  return context ?? null;
}

function finish(context: CanvasRenderingContext2D, size: number): CanvasTexture {
  const texture = new CanvasTexture(context.canvas);
  texture.colorSpace = SRGBColorSpace;
  texture.needsUpdate = true;
  void size;
  return texture;
}

/** 星体光晕：中心白热 → 中段有色 → 边缘完全透明。 */
export function createGlowTexture(size = 128): Texture | null {
  const context = createCanvas(size);
  if (!context) {
    return null;
  }

  const center = size / 2;
  const gradient = context.createRadialGradient(center, center, 0, center, center, center);

  gradient.addColorStop(0, 'rgba(255, 255, 255, 1)');
  gradient.addColorStop(0.08, 'rgba(255, 250, 236, 0.96)');
  gradient.addColorStop(0.22, 'rgba(255, 236, 198, 0.52)');
  gradient.addColorStop(0.44, 'rgba(242, 200, 125, 0.16)');
  gradient.addColorStop(0.7, 'rgba(216, 165, 74, 0.04)');
  gradient.addColorStop(1, 'rgba(216, 165, 74, 0)');

  context.fillStyle = gradient;
  context.fillRect(0, 0, size, size);

  return finish(context, size);
}

/** 已访问节点的细环。 */
export function createRingTexture(size = 128): Texture | null {
  const context = createCanvas(size);
  if (!context) {
    return null;
  }

  const center = size / 2;
  const radius = size * 0.36;

  context.strokeStyle = 'rgba(255, 244, 220, 0.85)';
  context.lineWidth = Math.max(1.2, size * 0.012);
  context.beginPath();
  context.arc(center, center, radius, 0, Math.PI * 2);
  context.stroke();

  // 外侧一层极淡的扩边，让细环在缩小时不至于锯齿过硬。
  context.strokeStyle = 'rgba(242, 200, 125, 0.3)';
  context.lineWidth = Math.max(2.4, size * 0.03);
  context.beginPath();
  context.arc(center, center, radius, 0, Math.PI * 2);
  context.stroke();

  return finish(context, size);
}

export type NebulaTint = { r: number; g: number; b: number };

/**
 * 星云：若干重叠的软斑 + 边缘遮罩。
 * 单张 256px，六张精灵的像素开销远小于一张全屏后处理。
 */
export function createNebulaTexture(
  random: RandomSource,
  tint: NebulaTint,
  size = 256,
): Texture | null {
  const context = createCanvas(size);
  if (!context) {
    return null;
  }

  const center = size / 2;
  const blobs = 5;

  for (let index = 0; index < blobs; index += 1) {
    const angle = random() * Math.PI * 2;
    const distance = random() * size * 0.18;
    const radius = size * (0.16 + random() * 0.24);
    const x = center + Math.cos(angle) * distance;
    const y = center + Math.sin(angle) * distance;
    const alpha = 0.26 + random() * 0.26;

    const gradient = context.createRadialGradient(x, y, 0, x, y, radius);
    gradient.addColorStop(0, `rgba(${tint.r}, ${tint.g}, ${tint.b}, ${alpha})`);
    gradient.addColorStop(0.55, `rgba(${tint.r}, ${tint.g}, ${tint.b}, ${alpha * 0.35})`);
    gradient.addColorStop(1, `rgba(${tint.r}, ${tint.g}, ${tint.b}, 0)`);

    context.fillStyle = gradient;
    context.beginPath();
    context.arc(x, y, radius, 0, Math.PI * 2);
    context.fill();
  }

  // 圆形遮罩：把方形的四角彻底抹掉，避免精灵边界露馅。
  const mask = context.createRadialGradient(center, center, size * 0.16, center, center, center);
  mask.addColorStop(0, 'rgba(255, 255, 255, 1)');
  mask.addColorStop(0.62, 'rgba(255, 255, 255, 0.72)');
  mask.addColorStop(1, 'rgba(255, 255, 255, 0)');

  context.globalCompositeOperation = 'destination-in';
  context.fillStyle = mask;
  context.fillRect(0, 0, size, size);
  context.globalCompositeOperation = 'source-over';

  return finish(context, size);
}
