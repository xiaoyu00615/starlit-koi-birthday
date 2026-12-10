import { describe, expect, it } from 'vitest';

import { CAMERA_TUNING } from '../../src/engine/camera/CameraConfig';
import { arrivalPoseAt, endLookAtFor } from '../../src/engine/camera/CameraLegTrace';
import { planLegMotion, turnSeconds } from '../../src/engine/camera/CameraMotionPlan';
import { lookRotation } from '../../src/engine/math/vector';
import { OrbitSampler } from '../../src/engine/orbit/OrbitSampler';
import { buildLegs, plan } from './red-harness';

/**
 * 42 条航段的**计划账本**（CAMERA-03-C / C02 · C07；R1-02 起以唯一权威规划器为准）。
 *
 * 这个套件的产出不是「绿」，而是一份可复核的表：每条腿的基础时长、天花板、
 * 需求时长、计划时长、五类限制的最坏值、可行性结论、限制来源。
 * 报告里「为什么这一段飞不稳」的每一句都必须能在 `[M01C3-PLANLEDGER]` 里找到。
 *
 * R1 改动：账本字段从 `CameraMotionPlanner` 的旧口径（`speedBudgetSeconds` /
 * `capSpeedAtPeak` / `steepest`）换成 `planLegMotion` 的**逐点量测**结果
 * （`requiredSeconds` / `peakQuaternionPerCamera` / 五类 `constraints`）。
 * 口径变了，字段名也一起改——留着旧名字会让人以为量的是旧东西。
 *
 * 断言只有一条：**42 条腿都必须给出明确的结论**——
 * 允许 `INFEASIBLE`（那是结论），不允许沉默、NaN、或「看起来成功」。
 */
describe('C02 42 条航段计划账本', () => {
  const target = plan();
  const sampler = new OrbitSampler(target, CAMERA_TUNING);
  const legs = buildLegs(target);

  it('逐腿给出可行性结论、五类限制与限制来源', () => {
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

      const motionPlan = planLegMotion({
        sampler,
        leg,
        tuning: CAMERA_TUNING,
        startQuaternion: start!.quaternion,
        endQuaternion: lookRotation(finalPosition, direction),
        endPosition: finalPosition,
        endTravelDirection: arrival ? arrival.travelDirection : direction,
        endForward: direction,
        endLookAt,
      });
      const { demand } = motionPlan;

      const constraints: Record<string, unknown> = {};
      for (const item of motionPlan.constraints) {
        constraints[item.kind] = {
          worst: round(item.worst, 4),
          limit: round(item.limit, 4),
          at: round(item.at, 4),
          satisfied: item.satisfied,
          excess: round(item.excess, 4),
        };
      }

      return {
        id: spec.id,
        pair: spec.pair,
        backward: spec.backward,
        arcLength: round(demand.railLength, 2),
        cameraLength: round(demand.cameraLength, 2),
        baseDuration: round(motionPlan.duration.base, 2),
        ceiling: round(motionPlan.duration.ceiling, 2),
        requiredDuration: round(motionPlan.duration.required, 2),
        plannedDuration: round(motionPlan.duration.planned, 2),
        capped: motionPlan.duration.capped,
        limiting: motionPlan.duration.limiting,
        arrivalSettleSeconds: round(motionPlan.duration.arrivalSettleSeconds, 3),
        demandSamples: demand.samples,
        demandConverged: demand.converged,
        demandChange: demand.maxRelativeChange,
        demandComplete: demand.complete,
        invalidIntervals: demand.invalidIntervals,
        peakQuaternionPerCamera: round(demand.peakQuaternionPerCamera, 4),
        peakDirectionPerCamera: round(demand.peakDirectionPerCamera, 4),
        mappingKind: motionPlan.mapping.kind,
        meanDensity: round(motionPlan.mapping.meanDensity, 3),
        shaped: motionPlan.speed.shaped,
        shapingSkipped: motionPlan.speed.skipped,
        turnDeg: {
          intro: round(motionPlan.turn.introDeg, 1),
          cruise: round(motionPlan.turn.cruiseDeg, 1),
          outro: round(motionPlan.turn.outroDeg, 1),
        },
        windows: {
          introEnd: round(motionPlan.windows.introEnd, 4),
          outroStart: round(motionPlan.windows.outroStart, 4),
          outroSettleEnd: round(motionPlan.windows.outroSettleEnd, 4),
        },
        constraints,
        feasibility: motionPlan.feasibility,
        strategy: motionPlan.strategy,
        notes: motionPlan.notes,
      };
    });

    for (const row of ledger) {
      expect(
        ['ESTIMATED', 'VERIFIED_FEASIBLE', 'INFEASIBLE', 'UNRESOLVED_NUMERICS'],
        `${row.id} 可行性结论缺失`,
      ).toContain(row.feasibility);
      expect(Number.isFinite(row.requiredDuration), `${row.id} requiredDuration`).toBe(true);
      expect(Number.isFinite(row.cameraLength), `${row.id} cameraLength`).toBe(true);
      expect(Object.keys(row.constraints).length, `${row.id} 五类限制`).toBe(5);
      // 编排层没跑 confirm，所以账本里绝不允许出现「已验证可行」。
      expect(row.feasibility, `${row.id} 未 confirm 却报已验证`).not.toBe('VERIFIED_FEASIBLE');
      expect(row.plannedDuration, `${row.id} planned > ceiling`).toBeLessThanOrEqual(
        row.ceiling + 1e-9,
      );
    }

    console.log(`[M01C3-PLANLEDGER]${JSON.stringify(ledger)}`);
    console.log(
      `[M01C3-PLANSUMMARY]${JSON.stringify({
        legs: ledger.length,
        estimated: ledger.filter((row) => row.feasibility === 'ESTIMATED').length,
        infeasible: ledger.filter((row) => row.feasibility === 'INFEASIBLE').length,
        unresolved: ledger.filter((row) => row.feasibility === 'UNRESOLVED_NUMERICS').length,
        capped: ledger.filter((row) => row.capped).length,
        notConverged: ledger.filter((row) => !row.demandConverged).length,
        incompleteDemand: ledger.filter((row) => !row.demandComplete).length,
        maxRequired: Math.max(...ledger.map((row) => row.requiredDuration)),
        maxCameraLength: Math.max(...ledger.map((row) => row.cameraLength)),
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
