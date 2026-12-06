/**
 * 可复现随机数。
 *
 * 为什么不用 Math.random：
 * 旅程路线、祝福文案必须能在测试里固定、在同一会话里稳定、在刷新后不变。
 * 所有随机都必须经过显式 seed，禁止在组件里直接调 Math.random。
 */

export type RandomSource = () => number;

/** 把任意字符串 / 数字折叠成 32 位无符号整数种子。 */
export function hashSeed(input: string | number): number {
  if (typeof input === 'number') {
    if (!Number.isFinite(input)) {
      return 0;
    }
    // 保留小数位差异，同时避免溢出。
    return Math.trunc(input * 1_000_003) >>> 0;
  }

  let hash = 2166136261;
  for (let index = 0; index < input.length; index += 1) {
    hash ^= input.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

/**
 * mulberry32：小而稳的 PRNG，序列完全由 seed 决定。
 * 返回 [0, 1) 的浮点数。
 */
export function createRandom(seed: number): RandomSource {
  let state = seed >>> 0;

  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let value = state;
    value = Math.imul(value ^ (value >>> 15), value | 1);
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
  };
}

/** 生成一个新的随机种子（新会话用）。非加密强度，只用于路线洗牌。 */
export function createSeed(source?: () => number): number {
  const next = source ?? defaultEntropy;
  return Math.floor(next() * 0xffffffff) >>> 0;
}

function defaultEntropy(): number {
  const globalCrypto = typeof globalThis === 'undefined' ? undefined : globalThis.crypto;

  if (globalCrypto && typeof globalCrypto.getRandomValues === 'function') {
    const buffer = new Uint32Array(1);
    globalCrypto.getRandomValues(buffer);
    return (buffer[0] ?? 0) / 0x100000000;
  }

  return Date.now() % 0xffffffff / 0xffffffff;
}

/** [min, max) 的整数。 */
export function randomInt(random: RandomSource, min: number, max: number): number {
  if (max <= min) {
    return min;
  }
  return min + Math.floor(random() * (max - min));
}

/** 不改原数组的 Fisher–Yates 洗牌。 */
export function shuffle<T>(items: readonly T[], random: RandomSource): T[] {
  const result = items.slice();

  for (let index = result.length - 1; index > 0; index -= 1) {
    const swapWith = Math.floor(random() * (index + 1));
    const current = result[index];
    const candidate = result[swapWith];

    if (current === undefined || candidate === undefined) {
      continue;
    }

    result[index] = candidate;
    result[swapWith] = current;
  }

  return result;
}

export function pickOne<T>(items: readonly T[], random: RandomSource): T | undefined {
  if (items.length === 0) {
    return undefined;
  }
  return items[Math.floor(random() * items.length)];
}

/** 把 URL / 环境变量里读到的值规范成合法种子；非法返回 null。 */
export function normalizeSeed(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) {
    return value >>> 0;
  }

  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (trimmed === '') {
      return null;
    }
    if (/^\d+$/.test(trimmed)) {
      return Number(trimmed) >>> 0;
    }
    return hashSeed(trimmed) >>> 0;
  }

  return null;
}
