/**
 * 星空引擎的常量与画质预算。
 *
 * 颜色不在 TS 里硬编码：初始化时从 tokens.css 的 CSS 变量读取，
 * 样式表仍是唯一色彩来源；读不到时（测试 / SSR）退回同值常量。
 */

export type QualityLevel = 'high' | 'medium' | 'low';

export type StarfieldPalette = {
  void: number;
  gold: number;
  goldBright: number;
  champagne: number;
  ink: number;
  cool: number;
};

export const PALETTE_FALLBACK: StarfieldPalette = {
  void: 0x04060c,
  gold: 0xd8a54a,
  goldBright: 0xf2c87d,
  champagne: 0xe7d6b3,
  ink: 0xf6f1e6,
  cool: 0xa8bde0,
};

const CSS_VARS: Record<keyof StarfieldPalette, string> = {
  void: '--memoria-void',
  gold: '--memoria-gold',
  goldBright: '--memoria-gold-bright',
  champagne: '--memoria-champagne',
  ink: '--memoria-ink',
  cool: '--memoria-star-cool',
};

/** 解析 `#rrggbb` / `#rgb` / `rgb(r, g, b)`；失败返回 null。 */
export function parseCssColor(value: string): number | null {
  const input = value.trim();
  if (input === '') {
    return null;
  }

  if (input.startsWith('#')) {
    const hex = input.slice(1);
    if (hex.length === 3) {
      const expanded = hex
        .split('')
        .map((char) => char + char)
        .join('');
      return Number.parseInt(expanded, 16);
    }
    if (hex.length === 6) {
      return Number.parseInt(hex, 16);
    }
    return null;
  }

  const rgb = /^rgba?\(\s*(\d+)[\s,]+(\d+)[\s,]+(\d+)/i.exec(input);
  if (rgb) {
    const r = Number(rgb[1]);
    const g = Number(rgb[2]);
    const b = Number(rgb[3]);
    return (r << 16) | (g << 8) | b;
  }

  return null;
}

/** 从文档根节点读取设计变量；任何一项缺失都退回同值常量。 */
export function readPalette(root?: HTMLElement | null): StarfieldPalette {
  const target = root ?? (typeof document === 'undefined' ? null : document.documentElement);
  const palette: StarfieldPalette = { ...PALETTE_FALLBACK };

  if (!target || typeof getComputedStyle !== 'function') {
    return palette;
  }

  const computed = getComputedStyle(target);

  (Object.keys(CSS_VARS) as (keyof StarfieldPalette)[]).forEach((key) => {
    const parsed = parseCssColor(computed.getPropertyValue(CSS_VARS[key]));
    if (parsed !== null) {
      palette[key] = parsed;
    }
  });

  return palette;
}

export type StarfieldBudget = {
  farStars: number;
  midStars: number;
  /** 少量「亮星」：负责画面的视觉锚点与景深，数量必须小。 */
  brightStars: number;
  dust: number;
  nebulae: number;
  maxPixelRatio: number;
  twinkle: boolean;
  dustDrift: boolean;
  nebulaBlur: boolean;
};

/**
 * 预算按「一次绘制多少点」给，不按设备型号猜。
 * 低配设备仍保留远景星空（它是氛围主体），只砍粒子与星云细节。
 */
export const QUALITY_BUDGETS: Record<QualityLevel, StarfieldBudget> = {
  high: {
    farStars: 6400,
    midStars: 1600,
    brightStars: 44,
    dust: 900,
    nebulae: 6,
    maxPixelRatio: 2,
    twinkle: true,
    dustDrift: true,
    nebulaBlur: true,
  },
  medium: {
    farStars: 3800,
    midStars: 900,
    brightStars: 30,
    dust: 480,
    nebulae: 4,
    maxPixelRatio: 1.5,
    twinkle: true,
    dustDrift: true,
    nebulaBlur: false,
  },
  low: {
    farStars: 2200,
    midStars: 520,
    brightStars: 18,
    dust: 0,
    nebulae: 3,
    maxPixelRatio: 1,
    twinkle: false,
    dustDrift: false,
    nebulaBlur: false,
  },
};

export type DeviceProfileInput = {
  devicePixelRatio: number;
  hardwareConcurrency: number;
  coarsePointer: boolean;
  reducedMotion: boolean;
  /** 屏幕较短的一边，用于识别手机。 */
  minViewportSide: number;
};

/**
 * 初始画质判定。只用来挑一个保守起点，
 * 真正的画质由运行时的 QualityGovernor 依据实测帧时间再调。
 */
export function detectQuality(input: DeviceProfileInput): QualityLevel {
  const isHandheld = input.coarsePointer || input.minViewportSide < 768;
  const cores = input.hardwareConcurrency || 4;

  if (isHandheld) {
    if (cores <= 4 || input.devicePixelRatio >= 3) {
      return 'medium';
    }
    return 'medium';
  }

  if (cores <= 4) {
    return 'medium';
  }

  return 'high';
}

/** 设备像素比上限：桌面 2、移动 1.5，禁止用过高的 DPR 换清晰度。 */
export function resolvePixelRatio(
  devicePixelRatio: number,
  quality: QualityLevel,
  budget: StarfieldBudget,
): number {
  const deviceCap = budget.maxPixelRatio;
  const hardCap = quality === 'low' ? 1 : 2;
  return Math.min(Math.max(devicePixelRatio, 1), deviceCap, hardCap);
}
