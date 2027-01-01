import { Vector3 } from 'three';
import type { OrbitLeg } from '../../orbit/OrbitPlan';
import { type OrbitSampler } from '../../orbit/OrbitSampler';
import { CAMERA_CORE_LIMITS } from '../../camera-core/limits';
import { createTrackNetwork } from '../../camera-core/network';
import { buildRoute } from '../../camera-core/route';
import { buildFigureEightRoute } from '../../camera-core/figureEight';
import { createFigureEightNetwork } from '../../camera-core/figureEight';
import { isFigureEightCandidate } from '../candidate';
import { isTerminalDockCandidate } from '../candidate';
import type { PathCandidateId } from '../candidate';
import { PATH_CANDIDATES } from '../candidateMeta';
import {
  type CandidateInput,
  type CameraPathCandidate,
  DEFAULT_TUNING,
  clamp01,
  slerpDirection,
  fingerprintPath,
} from './shared';

/** createG12Candidate 构造器（G22 模块化拆分自 CameraPathCandidates.ts，行为不变）。 */
export function createG12Candidate(
  input: CandidateInput,
  sampler: OrbitSampler,
  leg: OrbitLeg,
  startPosition: Vector3,
  id: PathCandidateId = 'G12',
): CameraPathCandidate {
  const tuning = input.tuning ?? DEFAULT_TUNING;
  // G16/G17 八字网络（脊线+双车道+交叉帽）；其余为外圈网络。
  const figureEight = isFigureEightCandidate(id)
    ? createFigureEightNetwork(input.plan, { terminalDock: isTerminalDockCandidate(id) })
    : null;
  const network = figureEight ?? createTrackNetwork(input.plan, tuning);
  const targetNode = network.nodeById(leg.toId);
  const startForward = input.startForward?.clone().normalize()
    ?? targetNode.star.clone().sub(startPosition).normalize();
  const routeInput = {
    targetStationId: leg.toId,
    startPosition: startPosition.clone(),
    startForward,
    startVelocity: input.startVelocity?.clone() ?? new Vector3(),
    startAccel: new Vector3(),
    limits: CAMERA_CORE_LIMITS,
  };
  const route = figureEight
    ? buildFigureEightRoute({ network: figureEight, ...routeInput })
    : buildRoute({ network, ...routeInput });
  const endLookAt = input.endLookAt?.clone() ?? targetNode.star.clone();
  const endForward = endLookAt.sub(route.targetPosition).normalize();
  const positionAt = (q: number, out = new Vector3()): Vector3 => {
    if (q <= 0) return out.copy(startPosition);
    if (q >= 1) return out.copy(route.targetPosition);
    return route.positionAt(clamp01(q) * route.length, out);
  };
  let railDeviation = 0;
  const scratch = new Vector3();
  for (let index = 0; index <= 256; index += 1) {
    const q = index / 256;
    positionAt(q, scratch);
    railDeviation = Math.max(railDeviation, scratch.distanceTo(sampler.sample(leg, q).rail));
  }
  const dockSide = route.lane === 'outbound' ? targetNode.outbound : targetNode.return;
  return {
    meta: PATH_CANDIDATES.find((entry) => entry.id === id)!,
    arcLength: route.length,
    maxRailDeviation: railDeviation,
    endpoints: {
      startPosition: startPosition.clone(),
      endPosition: route.targetPosition.clone(),
      startSource: 'caller',
      startTangent: route.startTangent.clone(),
      endTangent: route.endTangent.clone(),
      orientationSource: 'controller-fusion',
    },
    curveFingerprint: fingerprintPath(positionAt),
    positionAt,
    forwardAt: (q, out = new Vector3()) => {
      const u = clamp01(q);
      const weight = u * u * u * (u * (u * 6 - 15) + 10);
      return out.copy(slerpDirection(startForward, endForward, weight));
    },
    railAt: (q, out = new Vector3()) => out.copy(sampler.sample(leg, clamp01(q)).rail),
    trackRoute: {
      intermediateIds: route.intermediateIds,
      mainTrackDeviation: route.laneDeviation,
      maxTrackDeviation: route.maxMainOffset,
      seatOffset: network.laneOffset,
      direction: route.direction,
      turnaround: route.turnaround,
      trackLength: network.totalLength,
      closedLoop: true,
      dockDistance: dockSide.dockDistance,
      arcDistance: route.length,
    },
    arrivalOverride: {
      position: route.targetPosition.clone(),
      travelDirection: route.endTangent.clone(),
    },
  } satisfies CameraPathCandidate;
}

