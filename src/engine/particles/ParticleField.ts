import type { Points, Vector3 } from 'three';

import type { StarfieldPalette } from '../starfield/StarfieldConfig';
import { createStarCloud } from '../scene/SceneObjects';
import { DUST_CONFIG, type ParticleConfig } from './ParticleConfig';

export type ParticleField = {
  points: Points;
  setTime: (elapsed: number) => void;
  /** G17 星尘流速倍率：漂移幅度 ×multiplier（1 = 原始）。 */
  setFlow: (multiplier: number) => void;
  /** G19 星空后退（近层增益最高，见 starRecession.ts）。 */
  setRecession: (input: {
    cameraPosition: Vector3;
    offset: Vector3;
    wrapBox: number;
    streak: number;
  }) => void;
  setViewport: (pixelRatio: number, height: number) => void;
  setVisible: (visible: boolean) => void;
  dispose: () => void;
};

/**
 * 近景微粒层。
 * 位置只在初始化时生成一次；运行期漂浮由顶点着色器里的 sin 位移完成，
 * CPU 每帧只更新一个 uniform，不存在「持续创建几何体」。
 */
export function createParticleField(
  palette: StarfieldPalette,
  config: ParticleConfig = DUST_CONFIG,
  count: number = config.count,
): ParticleField | null {
  if (count <= 0) {
    return null;
  }

  const cloud = createStarCloud({
    count,
    seed: config.seed,
    palette,
    distribution: 'slab',
    spread: config.spread,
    offset: config.offset,
    sizeRange: config.sizeRange,
    opacityRange: config.opacityRange,
    depthReference: config.depthReference,
    twinkle: false,
    drift: config.drift,
  });

  return {
    points: cloud.points,
    setTime: cloud.setTime,
    setFlow: (multiplier: number) => {
      cloud.setDrift(config.drift * Math.min(2.2, Math.max(1, multiplier)));
    },
    setRecession: cloud.setRecession,
    setViewport: cloud.setViewport,
    setVisible: (visible: boolean) => {
      cloud.points.visible = visible;
    },
    dispose: cloud.dispose,
  };
}
