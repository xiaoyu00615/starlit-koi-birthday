import type { G21PatternStyle } from './types';

/**
 * 图案硬约束与设计方案表（G22 模块化拆分自 pattern.ts，数值不变）。
 */

/**
 * G18 星旋图案（用户 2026-12-30 真机反馈 G17：「弯曲弯度太小了，
 * 不是说要做成图案的吗，现在很简单」）。G17 实测航向摆幅 94°、
 * 最大弦转角 63.5°，但形态仍是沿 -z 纵深的一条正弦脊线——
 * 数字变大了，俯视图仍是一条简单缓弧，没有「图案」辨识度。
 *
 * G18 改为**对数螺旋（logarithmic spiral，r = R·q^i）星旋**：
 * 七颗星沿螺旋臂由外向内排布（01 在外圈、07 在旋心附近），
 * 俯视图一眼是星系旋臂；航向单调旋转总计默认种子 209°、24 种子中位 226°
 * （G17 摆幅 94° 的约 2.4 倍），每颗星转角约 41–47° 分布在全程，
 * 不是集中成尖点。生成公式与依据：
 * - 对数螺旋 r=a·e^(bθ) 是星系旋臂的经典模型（等角螺线，
 *   切线与半径夹角恒定，Jacob Bernoulli 1691）；离散采样
 *   θ_i=θ0+i·Δθ、r_i=R·q^i 即其等比数列形式，q=e^(bΔθ)。
 * - 曲率 κ=1/(r√(1+b²)) 随半径减小单调增大，内圈弯更急
 *   但有界（r_min≈10u ⇒ Rmin≈9u 量级），无尖角硬约束在
 *   生成层拒绝采样兜底（内角/金轨 Rmin/转角集中度同 G17 口径）。
 * - y 随 i 缓升成三维螺旋（helix 式抬升 + 小波），终局全景
 *   与飞行中都有高低层次，不是平面贴图。
 * 种子决定旋向（顺/逆时针）、起始角、Δθ、半径衰减与抬升，
 * 同种子同图案。硬约束（不达标拒绝重抽）：
 * 内角 ≥108°、俯视内角 ≥104°、金轨 Rmin ≥3.5u、2u 转角
 * ≤34°、最小间距 ≥9.5u；图案下限：航向总转角 ≥210°、
 * 最大弦转角 ≥42°、x/z 跨度各 ≥24u（俯视张开成面而非线）、
 * y 跨度 ≥6u。
 */
export const G18_SPIRAL_LIMITS = {
  minInteriorDeg: 108,
  minTopInteriorDeg: 104,
  goldMaxTurn2uDeg: 34,
  goldMinRadius: 3.5,
  minSeparation: 9.5,
  minMaxChordTurnDeg: 38,
  minTotalHeadingChangeDeg: 195,
  minXSpan: 22,
  minZSpan: 22,
  minYSpan: 6,
} as const;

/**
 * G15 无尖角硬约束（用户 2026-12-29：「不要有这种小角度的」）。
 *
 * 旧图案 x 逐颗交替左右（±3.5–9.5u）而 z 只退 10.5u，相邻弦
 * 方向夹角中位 114°、顶点内角中位仅 66°（60 种子实测最小
 * 54°）；金轨是穿过顶点的 centripetal Catmull-Rom（Yuksel et
 * al. 2011 保证段内无尖点/自交，但不限制顶点处转角集中度），
 * 于是 2u 窗口内切向转角中位 77°、金轨最小半径中位仅 1.1u，
 * 俯视图就是一串尖角。主线大外圈本身没问题（最小半径中位
 * 14.3u）。G15 因此在**生成层**加硬约束（曲率上限 κ≤1/Rmin
 * 的最小转弯半径思想，连续曲率路径规划通用口径）：
 * 顶点内角、俯视内角、金轨切向转角集中度、金轨最小半径、
 * 主线最小半径全部达标才接受该组图案，不达标继续抽同一种子流。
 */
export const G15_SHARP_FREE_LIMITS = {
  minInteriorDeg: 128,
  minTopInteriorDeg: 128,
  goldMaxTurn2uDeg: 30,
  goldMinRadius: 4,
  mainMinRadius: 11,
  minSeparation: 11,
} as const;

/**
 * G17 大角度图案（用户 2026-12-30 真机确认 G16 后：「现在角度
 * 很小，视觉冲击不好」）。G15 图案实测（24 种子）：相邻弦最大
 * 转角中位仅 24.6°、航向摆幅中位 47°、x 跨度中位 13.4u、
 * y 跨度中位 5.9u、脊线 Rmin 中位 18.4u——一条缓弧，太平。
 *
 * G17 把弯曲幅度整体加大：x 谐波幅值/频率与 y 起伏幅值/频率
 * 同步提高，路线呈明显 S 弯 + 高低起伏；同时守无尖点硬约束：
 * - 顶点内角下限 112°（G13 尖角图案中位仅 66°，112° 仍远离
 *   尖点；比 G15 的 128° 放宽换取转角幅度，取舍如实记录）；
 * - 俯视内角下限 108°、金轨 2u 转角 ≤34°、金轨 Rmin ≥3.5u
 *   （曲率上限口径，防转角集中成尖）；
 * - 冲击力下限（不只是放宽上限）：最大弦转角 ≥38°、航向
 *   摆幅 ≥85°、x 跨度 ≥19u、y 跨度 ≥8.5u、俯仰摆幅 ≥26°、
 *   航向反转 ≥1 次（真 S 弯，不是单侧大弧）。
 * 采样器探索（4000 组）：通过率约 38%，接受组最大转角中位
 * 约 59°、航向摆幅中位约 94°、x 跨度中位约 21.6u。
 */
export const G17_BOLD_LIMITS = {
  minInteriorDeg: 112,
  minTopInteriorDeg: 108,
  goldMaxTurn2uDeg: 34,
  goldMinRadius: 3.5,
  minSeparation: 11,
  minMaxChordTurnDeg: 38,
  minHeadingSwingDeg: 85,
  minPitchSwingDeg: 26,
  minXSpan: 19,
  minYSpan: 8.5,
  minHeadingReversals: 1,
} as const;

export const G21_PATTERN_STYLES: readonly {
  id: G21PatternStyle;
  label: string;
  description: string;
}[] = [
  {
    id: 'enso',
    label: '圆相 · 一笔',
    description: '一笔未闭合的大圆：七星沿圆相走完大半圈，开口留给登录之后的故事。',
  },
  {
    id: 'dipper',
    label: '北斗 · 勺形',
    description: '四星成斗、三星成柄：从柄端一路走进斗口，终点落在勺心。',
  },
  {
    id: 'koi',
    label: '锦鲤 · 双弧',
    description: '两段反向大弧收腰成 S：像锦鲤摆尾划过星空，呼应星光锦鲤。',
  },
  {
    id: 'vortex',
    label: '旋涡 · 星系臂',
    description: '紧卷的对数螺旋：从旋臂外缘一路旋入旋心，终点最亮也最静。',
  },
];

/** G21 默认图案方案（未定版：相对最好的一版先上线，Lab 可换）。 */
export const G21_DEFAULT_PATTERN_STYLE: G21PatternStyle = 'enso';

export const G21_PATTERN_LIMITS = {
  minInteriorDeg: 102,
  minTopInteriorDeg: 100,
  minSeparation: 7.6,
  goldMaxTurn2uDeg: 36,
  goldMinRadius: 3.2,
} as const;

