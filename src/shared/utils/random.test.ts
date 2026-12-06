import { describe, expect, it } from 'vitest';

import {
  createRandom,
  createSeed,
  hashSeed,
  normalizeSeed,
  pickOne,
  randomInt,
  shuffle,
} from './random';

describe('hashSeed：把任意输入折叠成确定种子', () => {
  it('同一个字符串永远得到同一个值', () => {
    expect(hashSeed('memoria')).toBe(hashSeed('memoria'));
    expect(hashSeed('journey-order:20260421')).toBe(hashSeed('journey-order:20260421'));
  });

  it('不同字符串得到不同的值（抽样验证，不靠巧合）', () => {
    const inputs = ['departure', 'encounter', 'fortune', 'courage', 'guardian', 'wish', 'eternity'];
    const values = new Set(inputs.map((input) => hashSeed(input)));
    expect(values.size).toBe(inputs.length);
  });

  it('结果始终是 32 位无符号整数', () => {
    for (const input of ['', 'a', '很长的一串中文种子', 'x'.repeat(500)]) {
      const value = hashSeed(input);
      expect(Number.isInteger(value)).toBe(true);
      expect(value).toBeGreaterThanOrEqual(0);
      expect(value).toBeLessThanOrEqual(0xffffffff);
    }
  });

  it('数字输入保留小数差异，非有限值退回 0', () => {
    expect(hashSeed(1)).not.toBe(hashSeed(2));
    expect(hashSeed(1.5)).not.toBe(hashSeed(1));
    expect(hashSeed(Number.NaN)).toBe(0);
    expect(hashSeed(Number.POSITIVE_INFINITY)).toBe(0);
  });
});

describe('createRandom：mulberry32 伪随机源', () => {
  it('同一个种子产生完全相同的序列', () => {
    const a = createRandom(20260421);
    const b = createRandom(20260421);

    for (let index = 0; index < 50; index += 1) {
      expect(a()).toBe(b());
    }
  });

  it('不同种子产生不同序列', () => {
    const a = createRandom(1);
    const b = createRandom(2);
    const first = Array.from({ length: 20 }, () => a());
    const second = Array.from({ length: 20 }, () => b());

    expect(first).not.toEqual(second);
  });

  it('取值落在 [0, 1)，且分布不至于退化', () => {
    const random = createRandom(7);
    const values = Array.from({ length: 2000 }, () => random());

    for (const value of values) {
      expect(value).toBeGreaterThanOrEqual(0);
      expect(value).toBeLessThan(1);
    }

    const unique = new Set(values);
    expect(unique.size).toBeGreaterThan(1900);

    const mean = values.reduce((sum, value) => sum + value, 0) / values.length;
    expect(mean).toBeGreaterThan(0.4);
    expect(mean).toBeLessThan(0.6);
  });

  it('种子的 32 位截断不影响正确性（负数 / 超过 2^32 都能用）', () => {
    expect(() => createRandom(-1)()).not.toThrow();
    expect(() => createRandom(0x1_0000_0001)()).not.toThrow();
  });
});

describe('createSeed：新会话种子', () => {
  it('来源注入后结果可预测', () => {
    expect(createSeed(() => 0.5)).toBe(Math.floor(0.5 * 0xffffffff) >>> 0);
    expect(createSeed(() => 0)).toBe(0);
  });

  it('默认来源返回一个 32 位整数', () => {
    const seed = createSeed();
    expect(Number.isInteger(seed)).toBe(true);
    expect(seed).toBeGreaterThanOrEqual(0);
  });
});

describe('randomInt / pickOne', () => {
  it('randomInt 落在 [min, max)', () => {
    const random = createRandom(11);
    for (let index = 0; index < 500; index += 1) {
      const value = randomInt(random, 3, 9);
      expect(value).toBeGreaterThanOrEqual(3);
      expect(value).toBeLessThan(9);
      expect(Number.isInteger(value)).toBe(true);
    }
  });

  it('randomInt 的区间非法时退回 min', () => {
    expect(randomInt(createRandom(1), 5, 5)).toBe(5);
    expect(randomInt(createRandom(1), 5, 2)).toBe(5);
  });

  it('pickOne 空数组返回 undefined', () => {
    expect(pickOne([], createRandom(1))).toBeUndefined();
  });

  it('pickOne 只返回数组内的元素', () => {
    const random = createRandom(3);
    const items = ['a', 'b', 'c'] as const;
    for (let index = 0; index < 100; index += 1) {
      expect(items).toContain(pickOne(items, random));
    }
  });
});

describe('shuffle：Fisher–Yates', () => {
  it('不修改原数组', () => {
    const source = ['a', 'b', 'c', 'd'];
    const copy = source.slice();
    shuffle(source, createRandom(1));
    expect(source).toEqual(copy);
  });

  it('结果是原数组的一个排列（不丢项、不重复）', () => {
    const source = ['a', 'b', 'c', 'd', 'e', 'f', 'g'];
    const result = shuffle(source, createRandom(42));

    expect(result).toHaveLength(source.length);
    expect(result.slice().sort()).toEqual(source.slice().sort());
  });

  it('同一种子洗出同一顺序，换种子换顺序', () => {
    const source = ['a', 'b', 'c', 'd', 'e', 'f', 'g'];
    expect(shuffle(source, createRandom(9))).toEqual(shuffle(source, createRandom(9)));
    expect(shuffle(source, createRandom(9))).not.toEqual(shuffle(source, createRandom(10)));
  });

  it('空数组与单元素数组安全', () => {
    expect(shuffle([], createRandom(1))).toEqual([]);
    expect(shuffle(['only'], createRandom(1))).toEqual(['only']);
  });
});

describe('normalizeSeed：外部输入的收敛', () => {
  it('合法数字原样保留（取无符号 32 位）', () => {
    expect(normalizeSeed(20260421)).toBe(20260421);
    expect(normalizeSeed(0)).toBe(0);
  });

  it('纯数字字符串按数字解析', () => {
    expect(normalizeSeed('20260421')).toBe(20260421);
    expect(normalizeSeed('  42  ')).toBe(42);
  });

  it('非数字字符串折叠成哈希', () => {
    expect(normalizeSeed('memoria')).toBe(hashSeed('memoria'));
  });

  it('空串、空白、非有限数字、其它类型都返回 null', () => {
    expect(normalizeSeed('')).toBeNull();
    expect(normalizeSeed('   ')).toBeNull();
    expect(normalizeSeed(Number.NaN)).toBeNull();
    expect(normalizeSeed(undefined)).toBeNull();
    expect(normalizeSeed(null)).toBeNull();
    expect(normalizeSeed({})).toBeNull();
  });
});
