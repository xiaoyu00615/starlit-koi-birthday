/** 近景微粒参数。数值偏保守：微粒负责「速度感」，过多会变成雪花噪点。 */
export type ParticleConfig = {
  count: number;
  seed: string;
  /** 半宽 [x, y, z]，覆盖镜头可飞行的范围。 */
  spread: [number, number, number];
  offset: [number, number, number];
  sizeRange: [number, number];
  opacityRange: [number, number];
  /** 透视参考距离：越小，近处微粒越大。 */
  depthReference: number;
  /** 漂浮幅度（世界单位）。 */
  drift: number;
};

export const DUST_CONFIG: ParticleConfig = {
  count: 900,
  seed: 'memoria-dust',
  spread: [34, 22, 78],
  offset: [0, 0, -28],
  sizeRange: [0.9, 2.9],
  opacityRange: [0.06, 0.3],
  depthReference: 7,
  drift: 0.42,
};
