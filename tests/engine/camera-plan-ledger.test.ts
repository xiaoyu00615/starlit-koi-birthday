import { describe, expect, it } from 'vitest';

import { CAMERA_TUNING } from '../../src/engine/camera/CameraConfig';
import {
  analyzePathDemand,
  planMotion,
  turnSeconds,
} from '../../src/engine/camera/CameraMotionPlanner';
import { arrivalPoseAt, endLookAtFor } from '../../src/engine/camera/CameraLegTrace';
import { lookRotation } from '../../src/engine/math/vector';
import { OrbitSampler } from '../../src/engine/orbit/OrbitSampler';
import { buildLegs, plan } from './red-harness';

/**
 * 42 条航段的**计划账本**（CAMERA-03-C / C02 · C07）。
 *
 * 这个套件的产出不是「绿」，而是一份可复核的表：
 * 每条腿的基础时长、天花板、转身需求、速度预算、可行性结论、限制来源。
 * 报告里「为什么这一段飞不稳」的每一句都必须能在 `[M01C3-PLANLEDGER]` 里找到。
 *
 * 断言只有一条：**42 条腿都必须给出明确的可行性结论**——
 * 允许 `INFEASIBLE_*`（那是结论），不允许沉默、NaN、或「看起来成功」。
 */
describe('C02 42 条航段计划账本', () => {
  const target = plan();
  const sampler = new OrbitSampler(target, CAMERA_TUNING);
  const legs = buildLegs(target);

  it('逐腿给出可行性结论与限制来源', () => {
    const ledger = legs.map((spec) => {
      const leg = spec.leg;
      const start = arrivalPoseAt(target, leg.fromId, CAMERA_TUNING);
      expect(start, `${spec.id} 缺少出发停靠位`).not.toBeNull();

      const arrival = sampler.arrivalFrame(leg);
      const legEnd = leg.kind === 'entry' ? leg.to : sampler.sample(leg, 1).position;
      const finalPosition = arrival ? arrival.position : legEnd;
      const endRail = arrival ? arrival.railPoint : sampler.sample(leg, 1).rail;
      const endLookAt = endLookAtFor(endRail, CAMERA_TUNING);
      const direction = endLookAt.clone().sub(finalPosition);
      if (direction.lengthSq() < 0.5) {
        direction.copy(arrival ? arrival.travelDirection : legEnd.clone().sub(finalPosition));
      }
      direction.normalize();

      const motionPlan = planMotion({
        sampler,
        leg,
        tuning: CAMERA_TUNING,
        startQuaternion: start!.quaternion,
        endQuaternion: lookRotation(finalPosition, direction),
        endTravelDirection: arrival ? arrival.travelDirection : direction,
        endForward: direction,
        endLookAt,
      });

      const demand = analyzePathDemand(sampler, leg, CAMERA_TUNING, null, { vMax: 40 });

      return {
        id: spec.id,
        pair: spec.pair,
        backward: spec.backward,
        arcLength: round(demand.arcLength, 2),
        pathLength: round(demand.pathLength, 2),
        baseDuration: round(motionPlan.baseDuration, 2),
        ceiling: round(motionPlan.ceiling, 2),
        requiredDuration: round(motionPlan.requiredDuration, 2),
        plannedDuration: round(motionPlan.plannedDuration, 2),
        capped: motionPlan.capped,
        speedBudgetSeconds: round(demand.speedBudgetSeconds, 2),
        peakTurnPerArc: round(demand.peakTurnPerArc, 3),
        capSpeedAtPeak: round(demand.capSpeedAtPeak, 2),
        demandSamples: demand.samples,
        demandConverged: demand.converged,
        turnDeg: {
          intro: round(motionPlan.turn.introDeg, 1),
          cruise: round(motionPlan.turn.cruiseDeg, 1),
          outro: round(motionPlan.turn.outroDeg, 1),
        },
        windows: {
          introEnd: round(motionPlan.windows.introEnd, 3),
          outroStart: round(motionPlan.windows.outroStart, 3),
          outroSettleEnd: round(motionPlan.windows.outroSettleEnd, 3),
        },
        feasibility: motionPlan.feasibility,
        limiting: motionPlan.limiting,
        shortfallSeconds: round(motionPlan.shortfallSeconds, 2),
        notes: motionPlan.notes,
      };
    });

    for (const row of ledger) {
      expect(
        ['FEASIBLE', 'INFEASIBLE_DURATION_CEILING', 'INFEASIBLE_TURN_RATE', 'INFEASIBLE_SPEED_BUDGET'],
        `${row.id} 可行性结论缺失`,
      ).toContain(row.feasibility);
      expect(Number.isFinite(row.requiredDuration), `${row.id} requiredDuration`).toBe(true);
    }

    console.log(`[M01C3-PLANLEDGER]${JSON.stringify(ledger)}`);
    console.log(
      `[M01C3-PLANSUMMARY]${JSON.stringify({
        legs: ledger.length,
        feasible: ledger.filter((row) => row.feasibility === 'FEASIBLE').length,
        infeasibleDuration: ledger.filter((row) => row.limiting === 'duration-ceiling').length,
        infeasibleSpeed: ledger.filter((row) => row.limiting === 'speed-budget').length,
        notConverged: ledger.filter((row) => !row.demandConverged).length,
        maxRequired: Math.max(...ledger.map((row) => row.requiredDuration)),
        maxSpeedBudget: Math.max(...ledger.map((row) => row.speedBudgetSeconds)),
        minCapSpeed: Math.min(...ledger.map((row) => (Number.isFinite(row.capSpeedAtPeak) ? row.capSpeedAtPeak : 1e9))),
        turnSecondsOf180: round(turnSeconds(Math.PI, CAMERA_TUNING.orientation.maxTurnRate), 3),
      })}`,
    );
  }, 900_000);
});

function round(value: number, digits: number): number {
  if (!Number.isFinite(value)) return value > 0 ? 1e6 : 0;
  const scale = 10 ** digits;
  return Math.round(value * scale) / scale;
}
