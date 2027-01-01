import { CAMERA_TUNING, type CameraTuning } from '../camera/CameraConfig';
import { createSeededRandom } from '../starfield/generateStars';
import { buildPatternResult } from './pattern/build';
import { generateG21Pattern } from './pattern/designed';
import { generateG20Pattern } from './pattern/g20';
import { patternImpact, patternSharpness } from './pattern/geometry';
import {
  G15_SHARP_FREE_LIMITS,
  G21_DEFAULT_PATTERN_STYLE,
  G17_BOLD_LIMITS,
  G18_SPIRAL_LIMITS,
} from './pattern/limits';
import { generateG22Pattern } from './pattern/randomRoute';
import {
  sampleBoldPositions,
  samplePositions,
  sampleSharpFreePositions,
  sampleSpiralPositions,
} from './pattern/samplers';
import type {
  G21PatternStyle,
  StarPattern,
  StarPatternVariant,
} from './pattern/types';

/**
 * 七顶点图案生成入口（G22 模块化后本文件只做分发 + G13–G18
 * 核心变体；其余职责拆到 pattern/ 子模块）：
 * - pattern/types.ts      类型层
 * - pattern/limits.ts     硬约束与设计方案表
 * - pattern/geometry.ts   尖角/冲击/金轨量测 + 美学评分
 * - pattern/samplers.ts   各家族采样器
 * - pattern/build.ts      七点 → plan/network/指标组装
 * - pattern/g20.ts        G20 多候选美学择优
 * - pattern/designed.ts   G21 四设计方案
 * - pattern/randomRoute.ts G22 随机不重复线路（指纹/历史避重）
 * 旧导入路径不变：下方 barrel 转出全部公开符号。
 */

export const G13_DEFAULT_SEED = 20261229;

export type {
  G21PatternStyle,
  PatternAesthetics,
  PatternFamily,
  StarPattern,
  StarPatternVariant,
} from './pattern/types';
export {
  G15_SHARP_FREE_LIMITS,
  G17_BOLD_LIMITS,
  G18_SPIRAL_LIMITS,
  G21_DEFAULT_PATTERN_STYLE,
  G21_PATTERN_LIMITS,
  G21_PATTERN_STYLES,
} from './pattern/limits';
export {
  goldTrailSharpness,
  patternAestheticScore,
  patternImpact,
  patternSharpness,
  segmentClearance,
} from './pattern/geometry';
export {
  G22_HISTORY_LIMIT,
  G22_HISTORY_STORAGE_KEY,
  G22_MIN_GEOMETRY_DISTANCE,
  G22_ROUTE_FAMILIES,
  chooseRandomRoute,
  freshRouteSeed,
  generateG22Pattern,
  geometryDistance,
  loadRouteHistory,
  routeFingerprint,
  saveRouteHistory,
  type ChosenRoute,
  type RouteHistoryEntry,
} from './pattern/randomRoute';

export function generateStarPattern(
  seed: number,
  orderedIds: readonly string[],
  tuning: CameraTuning = CAMERA_TUNING,
  variant: StarPatternVariant = 'g13',
  g21Style: G21PatternStyle = G21_DEFAULT_PATTERN_STYLE,
): StarPattern {
  const random = createSeededRandom(seed >>> 0);
  if (variant === 'g22') {
    return generateG22Pattern(seed, orderedIds, tuning);
  }
  if (variant === 'g21') {
    return generateG21Pattern(seed, orderedIds, tuning, random, g21Style, () =>
      generateG20Pattern(seed, orderedIds, tuning, random, () =>
        generateStarPattern(seed, orderedIds, tuning, 'g18')));
  }
  if (variant === 'g20') {
    return generateG20Pattern(seed, orderedIds, tuning, random, () =>
      generateStarPattern(seed, orderedIds, tuning, 'g18'));
  }
  const maxAttempts = variant === 'g15' || variant === 'g17' || variant === 'g18' ? 400 : 60;
  let best: StarPattern | null = null;
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    const sampled = variant === 'g18'
      ? sampleSpiralPositions(random, orderedIds.length)
      : variant === 'g17'
        ? sampleBoldPositions(random, orderedIds.length)
        : variant === 'g15'
          ? sampleSharpFreePositions(random, orderedIds.length)
          : samplePositions(random, orderedIds.length);
    if (!sampled) continue;
    const sharp = patternSharpness(sampled);
    const impact = patternImpact(sampled);
    if (variant === 'g18') {
      // 星旋硬约束：无尖点下限 + 图案下限（航向总转角/俯视成面）。
      if (
        sharp.minInteriorDeg < G18_SPIRAL_LIMITS.minInteriorDeg
        || sharp.minTopInteriorDeg < G18_SPIRAL_LIMITS.minTopInteriorDeg
        || sharp.minSeparation < G18_SPIRAL_LIMITS.minSeparation
        || sharp.maxChordTurnDeg < G18_SPIRAL_LIMITS.minMaxChordTurnDeg
        || impact.totalHeadingChangeDeg < G18_SPIRAL_LIMITS.minTotalHeadingChangeDeg
        || impact.xSpan < G18_SPIRAL_LIMITS.minXSpan
        || impact.zSpan < G18_SPIRAL_LIMITS.minZSpan
        || impact.ySpan < G18_SPIRAL_LIMITS.minYSpan
      ) {
        continue;
      }
    }
    if (variant === 'g17') {
      // 便宜硬约束先拒：无尖点下限 + 冲击力下限（角度必须真的变大）。
      if (
        sharp.minInteriorDeg < G17_BOLD_LIMITS.minInteriorDeg
        || sharp.minTopInteriorDeg < G17_BOLD_LIMITS.minTopInteriorDeg
        || sharp.minSeparation < G17_BOLD_LIMITS.minSeparation
        || sharp.maxChordTurnDeg < G17_BOLD_LIMITS.minMaxChordTurnDeg
        || impact.xSpan < G17_BOLD_LIMITS.minXSpan
        || impact.ySpan < G17_BOLD_LIMITS.minYSpan
        || impact.headingSwingDeg < G17_BOLD_LIMITS.minHeadingSwingDeg
        || impact.pitchSwingDeg < G17_BOLD_LIMITS.minPitchSwingDeg
        || impact.headingReversals < G17_BOLD_LIMITS.minHeadingReversals
      ) {
        continue;
      }
    }
    if (variant === 'g15') {
      // 便宜硬约束先拒：内角/俯视内角/最小间距不达标不建几何。
      // x 跨度太小 = 近直线图案（无趣），同样拒绝。
      const xs = sampled.map((point) => point.x);
      const xSpan = Math.max(...xs) - Math.min(...xs);
      if (
        sharp.minInteriorDeg < G15_SHARP_FREE_LIMITS.minInteriorDeg
        || sharp.minTopInteriorDeg < G15_SHARP_FREE_LIMITS.minTopInteriorDeg
        || sharp.minSeparation < G15_SHARP_FREE_LIMITS.minSeparation
        || xSpan < 8
      ) {
        continue;
      }
    }
    const built = buildPatternResult({
      seed, attempts: attempt, points: sampled, orderedIds, tuning,
    });
    const metrics = built.metrics;
    // 少弯折护栏（G11 量级：总曲率 6.42、反转 0、Rmin 15.1）：
    // 图案随机但轨道形态不许退化成 G10 式折返。
    const baseAcceptable = metrics.totalCurvature <= 7.4
      && metrics.directionReversals === 0
      && metrics.minRadius >= 10.5
      && metrics.selfClearance >= 7
      && metrics.dockDistanceMin >= 4.5
      && metrics.dockDistanceMax <= 13.5;
    // G17 只走八字环（无外圈），外圈网络的少弯折护栏
    // （baseAcceptable）不适用——大 S 弯必然让外圈总曲率上升，
    // 那正是用户要的角度；G17 只守无尖点 + 金轨曲率上限 +
    // 停靠距离基本盘，八字环几何由 figureEight 量测与测试锁定。
    // G18 同 G17 只走八字环：外圈网络停靠距离不适用（星旋俯视
    // 成面，外圈停靠必然远），只守金轨曲率上限；八字停靠距离
    // 由 figureEight 量测与 G18 测试锁定（实测 5.3–6.6u）。
    const acceptable = variant === 'g18'
      ? metrics.goldMaxTurn2uDeg <= G18_SPIRAL_LIMITS.goldMaxTurn2uDeg
        && metrics.goldMinRadius >= G18_SPIRAL_LIMITS.goldMinRadius
      : variant === 'g17'
        ? metrics.goldMaxTurn2uDeg <= G17_BOLD_LIMITS.goldMaxTurn2uDeg
          && metrics.goldMinRadius >= G17_BOLD_LIMITS.goldMinRadius
          && metrics.dockDistanceMin >= 3.5
          && metrics.dockDistanceMax <= 16
      : variant === 'g15'
        ? baseAcceptable
          && metrics.minRadius >= G15_SHARP_FREE_LIMITS.mainMinRadius
          && metrics.goldMaxTurn2uDeg <= G15_SHARP_FREE_LIMITS.goldMaxTurn2uDeg
          && metrics.goldMinRadius >= G15_SHARP_FREE_LIMITS.goldMinRadius
        : baseAcceptable;
    const result: StarPattern = built;
    if (acceptable) return result;
    // 兜底保留内角最大的一组（指标如实暴露，不假装达标）；
    // 正常种子应在尝试上限内命中硬约束，测试跨 60 种子锁定。
    if (!best || metrics.minInteriorDeg > best.metrics.minInteriorDeg) best = result;
    if (attempt === maxAttempts && best) return best;
  }
  if (best) return best;
  throw new Error('unreachable');
}
