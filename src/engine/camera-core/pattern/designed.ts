import { Vector3 } from 'three';

import type { CameraTuning } from '../../camera/CameraConfig';
import { buildPatternResult } from './build';
import { patternAestheticScore, patternSharpness } from './geometry';
import { G21_PATTERN_LIMITS } from './limits';
import { g21BasePoints } from './samplers';
import type { G21PatternStyle, StarPattern } from './types';

/**
 * G21 设计图案生成器（G22 模块化拆分自 pattern.ts，行为不变）。
 * G22 随机线路复用同一批设计形态并加大随机变换，见 randomRoute.ts。
 *
 * G21 图案多方案探索（用户 2027-01-01 00:57 CST：「图案还是
 * 太简单了，没有设计感，你实在不会就找参考，要不就不确定我
 * 哪天有思路再跟你说」）。
 *
 * 不再随机采样择优（G20 评分高但形态仍是「一条螺旋线」），
 * 改为**有出处的设计语言 + 手工参数化形态**，四个方案 Lab
 * 可切换对比，默认先用相对最好的一版，**未定版**，等用户
 * 有思路再定。种子只做小幅旋转/缩放/抖动，保形态可辨识。
 *
 * 参考与借鉴（只借设计语言，坐标为本项目手工参数化）：
 * - 圆相 ensō：禅宗一笔未闭合圆，开口象征未完成与生长
 *   https://en.wikipedia.org/wiki/Ens%C5%8D
 * - 北斗七星：四星成斗、三星成柄的勺形星群（asterism），
 *   七颗星最经典的辨识形态 https://astrobackyard.com/the-big-dipper/
 * - 锦鲤双弧：太极 S 脊线/锦鲤摆尾的双半圆对位，呼应
 *   品牌「星光锦鲤」意象；两段反向大弧、中间收腰。
 * - 星系旋臂：对数螺旋螺距角实测双峰约 12°/23°，黄金
 *   螺旋 17.03°；本方案取紧卷入旋心的涡旋读法
 *   https://www.freeastroscience.com/what-is-golden-spiral/
 *
 * 硬约束（单向飞行可走）：最小内角 ≥102°（北斗斗口转角
 * 天然较大，实测约 108°）、俯视内角 ≥100°、最小间距
 * ≥7.6u（北斗柄部星距较近，如实放宽并记录）、金轨
 * 2u 转角 ≤36°、金轨最小半径 ≥3.2u；不达标换抖动重抽。
 */
export function generateG21Pattern(
  seed: number,
  orderedIds: readonly string[],
  tuning: CameraTuning,
  random: () => number,
  style: G21PatternStyle,
  generateFallback: () => StarPattern,
): StarPattern {
  if (orderedIds.length !== 7) {
    // 方案形态按七星设计；非七星退回 G20 择优保证可用。
    return generateFallback();
  }
  const base = g21BasePoints(style);
  let fallback: StarPattern | null = null;
  for (let attempt = 1; attempt <= 80; attempt += 1) {
    // 种子小幅变换：旋转 ±7°、缩放 0.96–1.04、逐点抖动
    // ±0.45u——形态可辨识不变，换种子仍有细微差别。
    const rot = (random() - 0.5) * 0.24;
    const scale = 0.96 + random() * 0.08;
    const cos = Math.cos(rot);
    const sin = Math.sin(rot);
    const sampled = base.map((point) => new Vector3(
      (point.x * cos - point.z * sin) * scale + (random() - 0.5) * 0.9,
      point.y + (random() - 0.5) * 0.6,
      (point.x * sin + point.z * cos) * scale + (random() - 0.5) * 0.9,
    ));
    const sharp = patternSharpness(sampled);
    if (
      sharp.minInteriorDeg < G21_PATTERN_LIMITS.minInteriorDeg
      || sharp.minTopInteriorDeg < G21_PATTERN_LIMITS.minTopInteriorDeg
      || sharp.minSeparation < G21_PATTERN_LIMITS.minSeparation
    ) {
      continue;
    }
    const scored = patternAestheticScore(sampled);
    const result = buildPatternResult({
      seed,
      attempts: attempt,
      points: sampled,
      orderedIds,
      tuning,
      extra: {
        patternStyle: style,
        aesthetics: {
          score: scored.score,
          family: style,
          candidates: attempt,
          parts: scored.parts,
          chordCv: scored.chordCv,
          turnMeanDeg: scored.turnMeanDeg,
          turnCv: scored.turnCv,
          aspectRatio: scored.aspectRatio,
          segmentClearance: scored.segmentClearance,
        },
      },
    });
    if (!fallback) fallback = result;
    if (
      result.metrics.goldMaxTurn2uDeg <= G21_PATTERN_LIMITS.goldMaxTurn2uDeg
      && result.metrics.goldMinRadius >= G21_PATTERN_LIMITS.goldMinRadius
    ) {
      return result;
    }
  }
  if (fallback) return fallback;
  return generateFallback();
}
