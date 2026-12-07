import { Vector3 } from 'three';
import { describe, expect, it } from 'vitest';

import { clamp } from '../math/easing';
import { createOrbitLeg, createOrbitLegFromU, createOrbitPlan, type OrbitLeg } from '../orbit/OrbitPlan';
import { OrbitSampler } from '../orbit/OrbitSampler';
import { CAMERA_TUNING } from './CameraConfig';
import { CameraMotion, measureTurnBudget, TURN_BUDGET_SAMPLES } from './CameraMotion';
import { arrivalPoseAt, endLookAtFor, sampleLegGeometry, traceLeg } from './CameraLegTrace';

/**
 * M01-CAMERA-02 阶段二：**真实曲率调查**。
 *
 * 要回答的问题只有一个：08（`guardian → wish` 反向跨三节点）与 09（从
 * `courage → guardian` 中途改道到 `eternity`）为什么跟不住路线。
 *
 * 判据不能只看「节点间直线夹角」——真实轨道是 centripetal Catmull-Rom，
 * 它在这条 zig-zag 路线上把 146°–151° 的折角压进半径 0.34 / 0.40 个世界单位的
 * 圆弧里，而相邻两颗星之间相隔 14–52 个单位。直线夹角说「转了 151°」，
 * 曲率说的却是「这 151° 要在一米内转完」。
 *
 * 这里沿**实际曲线**取 1201 个点量曲率与切向，再用同一个控制器跑一遍
 * 拿真实视线误差；同时把转向预算按 32 点与 1200 点各算一次，看采样够不够。
 */

const ROUTE = [
  ['departure', [0, 0, 0]],
  ['encounter', [7.6, 2.2, -11.5]],
  ['eternity', [0.4, -1.4, -63]],
  ['wish', [6.6, 4.1, -52]],
  ['fortune', [-6.4, 3.4, -21.5]],
  ['courage', [4.6, -2.7, -31.5]],
  ['guardian', [-8.8, 1.1, -41.5]],
] as const;

const plan = createOrbitPlan(
  ROUTE.map(([id, position]) => ({ id, position: [...position] as [number, number, number] })),
  CAMERA_TUNING,
);

const round = (value: number, digits = 2): number => Number(value.toFixed(digits));

function legOf(fromId: string, toId: string): OrbitLeg {
  const leg = createOrbitLeg(plan, fromId, toId, CAMERA_TUNING);
  if (!leg) throw new Error(`拿不到航段 ${fromId} → ${toId}`);
  return leg;
}

function samplerNow(): OrbitSampler {
  return new OrbitSampler(plan, CAMERA_TUNING);
}

/**
 * 先飞一段、在指定**进度**处停下，再改道。
 *
 * 用进度而不是墙钟定暂停点：进度是引擎时间的确定函数，60fps 下逐帧推进
 * 得到的 u 每次都一样；墙钟会随机器负载漂（E2E 里吃过这个亏）。
 */
function poseAtProgress(leg: OrbitLeg, targetProgress: number) {
  const s = samplerNow();
  const motion = new CameraMotion({ sampler: s, tuning: CAMERA_TUNING });
  const start = arrivalPoseAt(plan, leg.fromId, CAMERA_TUNING);
  if (!start) throw new Error('没有起始位姿');
  motion.setPose(start.position, start.quaternion, leg.kind === 'rail' ? leg.uFrom : null);

  const arrival = s.arrivalFrame(leg);
  motion.travelOrbit(leg, arrival ? endLookAtFor(arrival.railPoint, CAMERA_TUNING) : start.position);

  const dt = 1 / 60;
  for (let index = 0; index < 4000 && motion.getProgress() < targetProgress; index += 1) {
    motion.update(dt);
  }

  return {
    position: motion.getPosition(),
    quaternion: motion.getQuaternion(),
    u: motion.currentRailU,
    progress: motion.getProgress(),
  };
}

function budgetOf(leg: OrbitLeg, steps: number) {
  const s = samplerNow();
  const start = arrivalPoseAt(plan, leg.fromId, CAMERA_TUNING);
  if (!start) throw new Error('没有起始位姿');
  const arrival = s.arrivalFrame(leg);
  const endRail = arrival ? arrival.railPoint : s.sample(leg, 1).rail;
  const endLookAt = endLookAtFor(endRail, CAMERA_TUNING);

  const motion = new CameraMotion({ sampler: s, tuning: CAMERA_TUNING });
  motion.setPose(start.position, start.quaternion, leg.kind === 'rail' ? leg.uFrom : null);
  motion.travelOrbit(leg, endLookAt);

  const endForward = new Vector3()
    .subVectors(endLookAt, arrival ? arrival.position : endRail)
    .normalize();
  const endTravel = arrival ? arrival.travelDirection : endForward;

  return measureTurnBudget(
    s,
    leg,
    CAMERA_TUNING,
    start.quaternion,
    motion.getQuaternion(),
    endTravel,
    endForward,
    steps,
  );
}

describe('真实航线曲率调查（08 / 09）', () => {
  it('轨道几何：折角把 151° 压进半径 0.34 的圆弧', () => {
    const s = samplerNow();
    const total = plan.totalLength;
    const rows = ROUTE.map(([id]) => {
      const stance = plan.stances.get(id)!;
      const du = 0.6 / total;
      const before = s.tangentAt(clamp(stance.u - du, 0, 1), new Vector3());
      const after = s.tangentAt(clamp(stance.u + du, 0, 1), new Vector3());

      let minRadius = Number.POSITIVE_INFINITY;
      for (let k = -20; k <= 20; k += 1) {
        const u = clamp(stance.u + (k * 0.1) / total, 0, 1);
        const low = clamp(u - 0.05 / total, 0, 1);
        const high = clamp(u + 0.05 / total, 0, 1);
        const arc = (high - low) * total;
        if (arc < 1e-9) continue;
        const a = s.tangentAt(low, new Vector3());
        const b = s.tangentAt(high, new Vector3());
        const curvature = a.angleTo(b) / arc;
        if (curvature > 1e-9) minRadius = Math.min(minRadius, 1 / curvature);
      }

      return {
        node: id,
        u: round(stance.u, 4),
        arc: round(stance.u * total, 1),
        turnDeg: round((before.angleTo(after) * 180) / Math.PI, 1),
        minRadius: round(minRadius, 2),
      };
    });

    console.table(rows);
    console.log(
      `[EVIDENCE]${JSON.stringify({ kind: 'orbit-geometry', totalLength: round(total, 2), nodes: rows })}`,
    );

    // 至少两处折角的半径小于一个停靠距离（7.2）——这就是「跟不住」的几何来源。
    expect(rows.filter((row) => row.minRadius < CAMERA_TUNING.arrivalDistance).length).toBeGreaterThanOrEqual(2);
    expect(Math.min(...rows.map((row) => row.minRadius))).toBeLessThan(1);
  });

  it('08 guardian → wish：曲率峰、需求角速度、滞后时长', () => {
    const leg = legOf('guardian', 'wish');
    const geometry = sampleLegGeometry(samplerNow(), leg, 1200);
    const trace = traceLeg(plan, leg, { fps: 60, geometryPoints: 1200 });

    const evidence08 = {
      arc: round(leg.arcLength, 2),
      samples: geometry.length,
      duration: round(trace.summary.duration, 2),
      capped: trace.summary.capped,
      cruiseMaxLook: round(trace.summary.maxLookErrorCruiseDeg, 1),
      cruiseOver40: round(trace.summary.maxSustainedOverBudgetCruiseSec, 2),
      maxDemand: Math.round(trace.summary.maxRequiredRateDeg),
      maxActual: round(trace.summary.maxAngularSpeedDeg, 1),
    };
    console.log(
      `[EVIDENCE]${JSON.stringify({ kind: 'leg-baseline', leg: '08', from: 'guardian', to: 'wish', ...evidence08 })}`,
    );

    expect(geometry.length).toBe(1201);
    expect(trace.summary.capped).toBe(true);
    // 需求远超 95°/s 的上限：这不是控制器参数问题。
    expect(trace.summary.maxRequiredRateDeg).toBeGreaterThan(
      (CAMERA_TUNING.orientation.maxTurnRate * 180) / Math.PI * 5,
    );
    // 巡航里确实出现过「持续对着别处」：这正是要修的现象，不能被抹平。
    expect(trace.summary.maxSustainedOverBudgetCruiseSec).toBeGreaterThan(0.2);
  });

  it('09 courage → guardian 中途改道 eternity', () => {
    const pre = legOf('courage', 'guardian');
    const pose = poseAtProgress(pre, 0.25);
    const redirect = createOrbitLegFromU(plan, pose.u ?? 0, 'eternity', CAMERA_TUNING);
    if (!redirect) throw new Error('拿不到改道航段');

    const trace = traceLeg(plan, redirect, {
      fps: 60,
      startPosition: pose.position,
      startQuaternion: pose.quaternion,
    });

    console.log(
      `[EVIDENCE]${JSON.stringify({
        kind: 'leg-baseline',
        leg: '09',
        from: 'courage',
        via: 'guardian@0.25',
        to: 'eternity',
        startProgress: round(pose.progress, 3),
        startU: round(pose.u ?? 0, 4),
        arc: round(redirect.arcLength, 2),
        duration: round(trace.summary.duration, 2),
        capped: trace.summary.capped,
        cruiseMaxLook: round(trace.summary.maxLookErrorCruiseDeg, 1),
        cruiseOver40: round(trace.summary.maxSustainedOverBudgetCruiseSec, 2),
        maxDemand: Math.round(trace.summary.maxRequiredRateDeg),
      })}`,
    );

    expect(trace.frames.length).toBeGreaterThan(10);
    expect(trace.summary.capped).toBe(true);
    expect(trace.summary.maxSustainedOverBudgetCruiseSec).toBeGreaterThan(0.2);
  });

  it('32 点转向预算不够：同一段路 32 点与 1200 点差三倍', () => {
    const rows = [
      { leg: '08', target: legOf('guardian', 'wish') },
      { leg: '09', target: legOf('courage', 'eternity') },
    ].map(({ leg, target }) => {
      const at32 = budgetOf(target, TURN_BUDGET_SAMPLES);
      const at1200 = budgetOf(target, 1200);
      return {
        leg,
        cruise32: round((at32.cruise * 180) / Math.PI, 1),
        cruise1200: round((at1200.cruise * 180) / Math.PI, 1),
        steepest32: round((at32.steepest * 180) / Math.PI, 1),
        steepest1200: round((at1200.steepest * 180) / Math.PI, 1),
      };
    });

    console.table(rows);
    console.log(`[EVIDENCE]${JSON.stringify({ kind: 'turn-budget-samples', rows })}`);

    for (const row of rows) {
      // 采样加密之后，巡航累计转角只增不减——少算的那部分就是被跳过的急弯。
      expect(row.cruise1200).toBeGreaterThan(row.cruise32);
      // `steepest` 是「每单位进度的转角」，采样越细它越大：32 点把急弯摊平了。
      expect(row.steepest1200).toBeGreaterThan(row.steepest32 * 2);
    }
  });
});
