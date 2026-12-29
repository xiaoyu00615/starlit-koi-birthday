import { Vector3 } from 'three';

import { CAMERA_TUNING, type CameraTuning } from '../camera/CameraConfig';
import { createOrbitPlan, type OrbitPlan } from '../orbit/OrbitPlan';
import { createG11Track } from '../orbit/G11Track';
import { createSeededRandom } from '../starfield/generateStars';
import { createTrackNetwork, type TrackNetwork } from './network';

/**
 * G13 七顶点随机图案（用户 2026-12-29 授权：「七个顶点可以随机
 * 生成一个图案」）。只在 G13 候选生效；旧候选与正式默认仍用
 * 原布局，金色星轨随图案协调更新（同一 OrbitPlan 派生）。
 *
 * 生成方法：确定性种子（mulberry32，同种子同图案可复现）+
 * 最小间距拒绝采样（Poisson-disk 思想：任意两顶点距离 ≥ r，
 * Bridson 2007 的硬约束；只有 7 个点，dart-throwing 足够，
 * 不引入网格加速）。顶点落在与原布局同量级的体积内
 * （沿 -z 纵深排布、x/y 交替起伏），保证主线大外圈闭环的
 * 少弯折形态不劣于 G11 量级；生成后逐项量测（总曲率/方向
 * 反转/最小半径/自交净空/停靠距离），不合格继续抽同一种子流
 * 的下一组（确定性不变）。
 */

export const G13_DEFAULT_SEED = 20261229;

export type StarPattern = {
  seed: number;
  /** 尝试次数（1 = 第一组就合格）。 */
  attempts: number;
  /** 节点 id → 图案位置（访问顺序即传入顺序）。 */
  positions: ReadonlyMap<string, Vector3>;
  /** 图案金轨计划（访问顺序锚点）。 */
  plan: OrbitPlan;
  /** 图案主线/双车道/停靠网络（与摄影机共用）。 */
  network: TrackNetwork;
  metrics: {
    minSeparation: number;
    totalCurvature: number;
    directionReversals: number;
    minRadius: number;
    selfClearance: number;
    dockDistanceMin: number;
    dockDistanceMax: number;
    mainlineLength: number;
  };
};

const MIN_SEPARATION = 14;

function samplePositions(random: () => number, count: number): Vector3[] | null {
  const points: Vector3[] = [];
  for (let index = 0; index < count; index += 1) {
    let placed: Vector3 | null = null;
    for (let attempt = 0; attempt < 240 && !placed; attempt += 1) {
      // 纵深排布与原布局同量级：z 逐颗后退约 10.5u 并抖动，
      // x 交替左右、y 起伏；图案因此仍是「浅弧纵深」而非一团。
      const side = index === 0 || index === count - 1
        ? (random() - 0.5) * 6
        : (index % 2 === 1 ? 1 : -1) * (3.5 + random() * 6);
      const candidate = new Vector3(
        side + (random() - 0.5) * 3,
        (random() - 0.5) * 8.6,
        -index * 10.5 + (random() - 0.5) * 5,
      );
      if (points.every((point) => point.distanceTo(candidate) >= MIN_SEPARATION)) {
        placed = candidate;
      }
    }
    if (!placed) return null;
    points.push(placed);
  }
  return points;
}

export function generateStarPattern(
  seed: number,
  orderedIds: readonly string[],
  tuning: CameraTuning = CAMERA_TUNING,
): StarPattern {
  const random = createSeededRandom(seed >>> 0);
  for (let attempt = 1; attempt <= 60; attempt += 1) {
    const sampled = samplePositions(random, orderedIds.length);
    if (!sampled) continue;
    const positions = new Map(orderedIds.map((id, index) => [id, sampled[index]!]));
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
    let minSeparation = Number.POSITIVE_INFINITY;
    for (let i = 0; i < sampled.length; i += 1) {
      for (let j = i + 1; j < sampled.length; j += 1) {
        minSeparation = Math.min(minSeparation, sampled[i]!.distanceTo(sampled[j]!));
      }
    }
    const dockDistances = network.nodes.flatMap((node) => [
      node.outbound.dockDistance,
      node.return.dockDistance,
    ]);
    const metrics = {
      minSeparation,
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
    };
    // 少弯折护栏（G11 量级：总曲率 6.42、反转 0、Rmin 15.1）：
    // 图案随机但轨道形态不许退化成 G10 式折返。
    const acceptable = metrics.totalCurvature <= 7.4
      && metrics.directionReversals === 0
      && metrics.minRadius >= 10.5
      && metrics.selfClearance >= 7
      && metrics.dockDistanceMin >= 4.5
      && metrics.dockDistanceMax <= 13.5;
    if (acceptable || attempt === 60) {
      return { seed, attempts: attempt, positions, plan, network, metrics };
    }
  }
  throw new Error('unreachable');
}
