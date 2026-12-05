export type Star = {
  id: string;
  /** 视口百分比坐标 0–100。 */
  x: number;
  y: number;
  /** 直径，px。 */
  size: number;
  opacity: number;
  twinkleDelay: number;
  twinkleDuration: number;
};

/** mulberry32：确定性伪随机，保证同一 seed 渲染出同一片星空。 */
export function createSeededRandom(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function round(value: number, digits: number): number {
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

/**
 * 生成静态星空点位。
 * 本轮只做「有呼吸感的静态星层」，真正的星轨穿梭在 M01 由引擎接管。
 */
export function generateStars(count: number, seed = 20251205): Star[] {
  const random = createSeededRandom(seed);
  const safeCount = Math.max(0, Math.floor(count));

  return Array.from({ length: safeCount }, (_, index) => ({
    id: `star-${index}`,
    x: round(random() * 100, 3),
    y: round(random() * 100, 3),
    size: round(1 + random() * 1.6, 2),
    opacity: round(0.28 + random() * 0.62, 2),
    twinkleDelay: round(random() * 9, 2),
    twinkleDuration: round(4.5 + random() * 6, 2),
  }));
}
