import { describe, expect, it } from 'vitest';

import {
  PALETTE_FALLBACK,
  QUALITY_BUDGETS,
  detectQuality,
  parseCssColor,
  readPalette,
  resolvePixelRatio,
  type QualityLevel,
} from './StarfieldConfig';

describe('parseCssColor：设计变量解析', () => {
  it('解析六位与三位十六进制', () => {
    expect(parseCssColor('#d8a54a')).toBe(0xd8a54a);
    expect(parseCssColor('#fff')).toBe(0xffffff);
    expect(parseCssColor('  #04060c  ')).toBe(0x04060c);
  });

  it('解析 rgb() / rgba()', () => {
    expect(parseCssColor('rgb(4, 6, 12)')).toBe(0x04060c);
    expect(parseCssColor('rgba(255, 255, 255, 0.5)')).toBe(0xffffff);
  });

  it('无法解析时返回 null，交给调用方退回常量', () => {
    expect(parseCssColor('')).toBeNull();
    expect(parseCssColor('tomato')).toBeNull();
    expect(parseCssColor('#12345')).toBeNull();
    expect(parseCssColor('var(--x)')).toBeNull();
  });
});

describe('readPalette：从文档读取设计变量', () => {
  it('读不到变量时整份退回同值常量', () => {
    expect(readPalette(null)).toEqual(PALETTE_FALLBACK);
  });

  it('文档里注入变量后能读到实际颜色', () => {
    const root = document.createElement('div');
    root.style.setProperty('--memoria-gold', '#ff0000');
    document.body.appendChild(root);

    const palette = readPalette(root);
    expect(palette.gold).toBe(0xff0000);
    // 未注入的仍然走常量。
    expect(palette.void).toBe(PALETTE_FALLBACK.void);

    root.remove();
  });
});

describe('detectQuality：初始画质判定', () => {
  const desktop = {
    devicePixelRatio: 2,
    hardwareConcurrency: 8,
    coarsePointer: false,
    reducedMotion: false,
    minViewportSide: 900,
  };

  it('桌面高配给 high', () => {
    expect(detectQuality(desktop)).toBe('high');
  });

  it('粗指针（手机 / 平板）一律 medium，不冒险给 high', () => {
    expect(detectQuality({ ...desktop, coarsePointer: true })).toBe('medium');
  });

  it('窄视口按手持设备处理', () => {
    expect(detectQuality({ ...desktop, minViewportSide: 390 })).toBe('medium');
  });

  it('核心数少的桌面机降到 medium', () => {
    expect(detectQuality({ ...desktop, hardwareConcurrency: 4 })).toBe('medium');
    expect(detectQuality({ ...desktop, hardwareConcurrency: 0 })).toBe('medium');
  });
});

describe('resolvePixelRatio：DPR 上限', () => {
  it('桌面最高 2 倍，移动最高 1.5 倍，低画质 1 倍', () => {
    expect(resolvePixelRatio(3, 'high', QUALITY_BUDGETS.high)).toBe(2);
    expect(resolvePixelRatio(3, 'medium', QUALITY_BUDGETS.medium)).toBe(1.5);
    expect(resolvePixelRatio(3, 'low', QUALITY_BUDGETS.low)).toBe(1);
  });

  it('低于 1 的设备像素比被抬到 1（不做降采样）', () => {
    expect(resolvePixelRatio(0.8, 'high', QUALITY_BUDGETS.high)).toBe(1);
  });

  it('正常值原样保留', () => {
    expect(resolvePixelRatio(1.25, 'high', QUALITY_BUDGETS.high)).toBe(1.25);
  });
});

describe('QUALITY_BUDGETS：画质预算的单调性', () => {
  const levels: QualityLevel[] = ['low', 'medium', 'high'];

  it('粒子数随画质档单调递增', () => {
    const far = levels.map((level) => QUALITY_BUDGETS[level].farStars);
    expect(far[1]).toBeGreaterThan(far[0]!);
    expect(far[2]).toBeGreaterThan(far[1]!);

    const dust = levels.map((level) => QUALITY_BUDGETS[level].dust);
    expect(dust[0]).toBe(0);
    expect(dust[2]).toBeGreaterThan(dust[1]!);
  });

  it('低画质仍保留远景星空（氛围主体不能砍）', () => {
    expect(QUALITY_BUDGETS.low.farStars).toBeGreaterThan(1000);
    expect(QUALITY_BUDGETS.low.nebulae).toBeGreaterThan(0);
  });

  it('低画质关掉闪烁与漂移，省下顶点计算', () => {
    expect(QUALITY_BUDGETS.low.twinkle).toBe(false);
    expect(QUALITY_BUDGETS.low.dustDrift).toBe(false);
    expect(QUALITY_BUDGETS.high.twinkle).toBe(true);
  });
});
