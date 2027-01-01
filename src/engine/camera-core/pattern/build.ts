import type { Vector3 } from 'three';

import type { CameraTuning } from '../../camera/CameraConfig';
import { createG11Track } from '../../orbit/G11Track';
import { createOrbitPlan } from '../../orbit/OrbitPlan';
import { createTrackNetwork } from '../network';
import { goldTrailSharpness, patternImpact, patternSharpness } from './geometry';
import type { StarPattern } from './types';

/**
 * 图案结果组装（G22 模块化）：七点坐标 → OrbitPlan + TrackNetwork +
 * 全量指标。G13–G22 所有生成器共用同一组装口径，指标不各算一份。
 */
export function buildPatternResult(input: {
  seed: number;
  attempts: number;
  points: readonly Vector3[];
  orderedIds: readonly string[];
  tuning: CameraTuning;
  extra?: Partial<Pick<StarPattern, 'aesthetics' | 'patternStyle' | 'route'>>;
}): StarPattern {
  const { seed, attempts, points, orderedIds, tuning } = input;
  const positions = new Map(orderedIds.map((id, i) => [id, points[i]!]));
  const plan = createOrbitPlan(
    orderedIds.map((id) => ({
      id,
      position: positions.get(id)!.toArray() as [number, number, number],
    })),
    tuning,
  );
  const network = createTrackNetwork(plan, tuning);
  // 弯折量测与 G11 同口径（其采样轨道 ds≈0.12u；主线是其
  // Fourier 低通，偏差约 0.02u 量级，弯折指标同量级）。
  const bending = createG11Track(plan, tuning).bending;
  const sharp = patternSharpness(points);
  const impact = patternImpact(points);
  const dockDistances = network.nodes.flatMap((node) => [
    node.outbound.dockDistance,
    node.return.dockDistance,
  ]);
  return {
    seed,
    attempts,
    positions,
    plan,
    network,
    ...input.extra,
    metrics: {
      minSeparation: sharp.minSeparation,
      totalCurvature: bending.totalCurvature,
      directionReversals: bending.directionReversals,
      minRadius: network.minRadius,
      selfClearance: Math.min(
        network.selfClearance.main,
        network.selfClearance.outbound,
        network.selfClearance.return,
      ),
      dockDistanceMin: Math.min(...dockDistances),
      dockDistanceMax: Math.max(...dockDistances),
      mainlineLength: network.totalLength,
      minInteriorDeg: sharp.minInteriorDeg,
      minTopInteriorDeg: sharp.minTopInteriorDeg,
      maxChordTurnDeg: sharp.maxChordTurnDeg,
      ...goldTrailSharpness(plan),
      ...impact,
    },
  };
}
