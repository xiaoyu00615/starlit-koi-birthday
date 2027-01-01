import type { Vector3 } from 'three';

import type { CameraTuning } from '../../camera/CameraConfig';
import { buildPatternResult } from './build';
import { patternAestheticScore, patternImpact, patternSharpness } from './geometry';
import { G18_SPIRAL_LIMITS } from './limits';
import { sampleG20Family } from './samplers';
import type { PatternFamily, StarPattern } from './types';

/**
 * G20 多候选美学择优生成器（G22 模块化拆分自 pattern.ts，行为不变；
 * 组装改走 buildPatternResult 共享口径）。
 */
/**
 * G20 图案生成：四家族 × 多候选，硬约束过滤后按美学评分
 * 择优（见 patternAestheticScore）。同种子同结果；换种子
 * （Lab「换图案」）即换一组候选重新择优。硬约束与 G18
 * 同口径（无尖角/间距/大角度），另加线段净空下限防打结；
 * 终局构图由既有 fitOverviewPose 适配，不改飞行逻辑。
 */
export function generateG20Pattern(
  seed: number,
  orderedIds: readonly string[],
  tuning: CameraTuning,
  random: () => number,
  generateFallback: () => StarPattern,
): StarPattern {
  const families: PatternFamily[] = [
    'golden-spiral', 'galaxy-arm', 'crescent', 'constellation', 'spiral',
  ];
  const totalCandidates = 450;
  type Candidate = {
    points: Vector3[];
    family: PatternFamily;
    scored: ReturnType<typeof patternAestheticScore>;
  };
  const pool: Candidate[] = [];
  for (let index = 0; index < totalCandidates; index += 1) {
    const family = families[index % families.length]!;
    const points = sampleG20Family(random, orderedIds.length, family);
    const sharp = patternSharpness(points);
    const impact = patternImpact(points);
    if (
      sharp.minInteriorDeg < G18_SPIRAL_LIMITS.minInteriorDeg
      || sharp.minTopInteriorDeg < G18_SPIRAL_LIMITS.minTopInteriorDeg
      || sharp.minSeparation < G18_SPIRAL_LIMITS.minSeparation
      || sharp.maxChordTurnDeg < 34
      || impact.xSpan < 18
      || impact.zSpan < 15
      || impact.ySpan < 5
      || impact.totalHeadingChangeDeg < 120
    ) {
      continue;
    }
    const scored = patternAestheticScore(points);
    if (scored.segmentClearance < 2.2) continue;
    pool.push({ points, family, scored });
  }
  pool.sort((a, b) => b.scored.score - a.scored.score);
  // 局部精修（hill climbing）：对评分前列做小步扰动爬山，
  // 只接受「硬约束仍成立且评分更高」的扰动——多候选择优
  // 之上再优化间距/节奏/构图的细节，同种子确定性不变。
  const hardOk = (points: Vector3[]): boolean => {
    const sharp = patternSharpness(points);
    const impact = patternImpact(points);
    return sharp.minInteriorDeg >= G18_SPIRAL_LIMITS.minInteriorDeg
      && sharp.minTopInteriorDeg >= G18_SPIRAL_LIMITS.minTopInteriorDeg
      && sharp.minSeparation >= G18_SPIRAL_LIMITS.minSeparation
      && sharp.maxChordTurnDeg >= 34
      && impact.xSpan >= 18 && impact.zSpan >= 15 && impact.ySpan >= 5
      && impact.totalHeadingChangeDeg >= 120;
  };
  for (const candidate of pool.slice(0, 8)) {
    let bestPoints = candidate.points;
    let bestScore = candidate.scored;
    for (let iteration = 0; iteration < 260; iteration += 1) {
      const scale = 1.5 * (1 - iteration / 320);
      const trial = bestPoints.map((point) => point.clone());
      const index = Math.floor(random() * trial.length);
      trial[index]!.x += (random() - 0.5) * 2 * scale;
      trial[index]!.z += (random() - 0.5) * 2 * scale;
      trial[index]!.y += (random() - 0.5) * scale;
      if (!hardOk(trial)) continue;
      const scored = patternAestheticScore(trial);
      if (scored.segmentClearance < 2.2) continue;
      if (scored.score > bestScore.score) {
        bestPoints = trial;
        bestScore = scored;
      }
    }
    candidate.points = bestPoints;
    candidate.scored = bestScore;
  }
  pool.sort((a, b) => b.scored.score - a.scored.score);
  // 评分前列逐个建几何验金轨曲率，第一个达标者胜出；
  // 全部不达标则取评分最高者并如实暴露指标（不假装达标）。
  let fallback: StarPattern | null = null;
  for (const candidate of pool.slice(0, 16)) {
    const result = buildPatternResult({
      seed,
      attempts: totalCandidates,
      points: candidate.points,
      orderedIds,
      tuning,
      extra: {
        aesthetics: {
          score: candidate.scored.score,
          family: candidate.family,
          candidates: pool.length,
          parts: candidate.scored.parts,
          chordCv: candidate.scored.chordCv,
          turnMeanDeg: candidate.scored.turnMeanDeg,
          turnCv: candidate.scored.turnCv,
          aspectRatio: candidate.scored.aspectRatio,
          segmentClearance: candidate.scored.segmentClearance,
        },
      },
    });
    const metrics = result.metrics;
    if (!fallback) fallback = result;
    if (
      metrics.goldMaxTurn2uDeg <= G18_SPIRAL_LIMITS.goldMaxTurn2uDeg
      && metrics.goldMinRadius >= G18_SPIRAL_LIMITS.goldMinRadius
    ) {
      return result;
    }
  }
  if (fallback) return fallback;
  // 候选池为空（极端种子）：退回 G18 星旋生成，保证可用。
  return generateFallback();
}

