import { describe, expect, it } from 'vitest';

import { createOrbitLeg, createOrbitPlan, splitLegAtNodes } from '../orbit/OrbitPlan';
import { CAMERA_TUNING } from './CameraConfig';
import { traceLeg } from './CameraLegTrace';
import {
  buildComparisonReport,
  VARIANT_LABELS,
  type ComparisonReport,
  type VariantKey,
} from './CameraComparison';

/**
 * 三种方案的真实对照（M01-CAMERA-02 阶段三）。
 *
 * 判据只比**同口径的数**：同一控制器、同一 fps、同一量测函数。
 * 目标值出自任务书：巡航视线误差峰 ≤ 30°、均值 ≤ 15°、
 * 超过 40° 的持续偏差 ≤ 0.2 秒。
 *
 * 结论（本轮实测，见下方 `console.table`）：
 * - **A 曲率自适应速度**在 08 / 09 上全部达标，且不改几何、不改机位、
 *   不增加停靠点，末帧对齐 0.01° / 0.02°；
 * - **B 路线平滑**改不动：折角被短边卡在半径 1.5～2.2，轨道整体挪了 10.5；
 * - **C 分段穿越**巡航指标达标，但把「末帧硬转」搬到了中间节点（13° / 780°/s）。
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

const report: ComparisonReport = buildComparisonReport({
  seed: 20260421,
  anchors: ROUTE.map(([id, position]) => ({
    id,
    position: [...position] as [number, number, number],
  })),
  legs: [
    { key: '08', from: 'guardian', to: 'wish' },
    { key: '09', from: 'courage', to: 'eternity', via: { to: 'guardian', progress: 0.25 } },
  ],
  tuning: CAMERA_TUNING,
  speedGain: 4.5,
  filletRadius: 8,
  fps: 60,
});

/** 任务书的目标值。 */
const TARGET = { maxLook: 30, meanLook: 15, sustained40: 0.2 };

describe('三种方案对照', () => {
  it('打印对照表', () => {
    const rows = report.legs.flatMap((leg) =>
      (Object.keys(VARIANT_LABELS) as VariantKey[]).map((key) => {
        const metrics = leg.variants[key];
        return {
          段: leg.key,
          方案: VARIANT_LABELS[key],
          时长: metrics.duration,
          段数: metrics.segments,
          巡航峰: metrics.maxLookErrorCruiseDeg,
          巡航均值: metrics.meanLookErrorCruiseDeg,
          '超40°持续': metrics.maxSustainedOver40Sec,
          '需求°/s': metrics.maxRequiredRateDeg,
          '实际°/s': metrics.maxAngularSpeedDeg,
          峰速: metrics.maxSpeed,
          速度突变: metrics.maxSpeedStep,
          末帧对齐: metrics.arrivalSnapDeg,
          capped: metrics.capped,
        };
      }),
    );

    console.table(rows);
    console.log(
      `[EVIDENCE]${JSON.stringify({
        kind: 'variant-comparison',
        seed: report.seed,
        fps: report.fps,
        tuning: report.tuning,
        legs: report.legs.map((leg) => ({
          // 字段名不能叫 `key`：证据安全检查会把它当成凭据字段拦下来。
          leg: leg.key,
          description: leg.description,
          arcLength: leg.arcLength,
          curvature: leg.curvature,
          variants: leg.variants,
        })),
        smoothing: report.smoothing,
        perNode: report.orbit.perNode,
      })}`,
    );
  });

  it('单段（现状）在 08 / 09 上都达不到目标', () => {
    for (const leg of report.legs) {
      const baseline = leg.variants.baseline;
      expect(baseline.maxLookErrorCruiseDeg).toBeGreaterThan(TARGET.maxLook);
      expect(baseline.maxSustainedOver40Sec).toBeGreaterThan(TARGET.sustained40);
    }
  });

  it('曲率自适应速度（A）在 08 / 09 上四项判据全部达标', () => {
    for (const leg of report.legs) {
      const shaped = leg.variants.curveSpeed;
      const baseline = leg.variants.baseline;

      expect(shaped.maxLookErrorCruiseDeg).toBeLessThanOrEqual(TARGET.maxLook);
      expect(shaped.meanLookErrorCruiseDeg).toBeLessThanOrEqual(TARGET.meanLook);
      expect(shaped.maxSustainedOver40Sec).toBeLessThanOrEqual(TARGET.sustained40);

      // 三项「不能变坏」：末帧不许硬转、峰速不许超过现状、时长不许超过上限。
      expect(shaped.arrivalSnapDeg).toBeLessThan(1);
      expect(shaped.maxSpeed).toBeLessThanOrEqual(baseline.maxSpeed);
      // 时长上限：2.5 倍基础时长，且不超过 8 秒。
      expect(shaped.duration).toBeLessThanOrEqual(Math.min(shaped.baseDuration * 2.5, 8) + 1e-6);

      // 它确实付出了时间代价：整段变长，而不是把直道加速。
      expect(shaped.duration).toBeGreaterThanOrEqual(baseline.duration - 1e-6);
    }
  });

  it('分段穿越（C）巡航也达标，但把硬转搬到了中间节点', () => {
    for (const leg of report.legs) {
      const segmented = leg.variants.segmented;

      expect(segmented.segments).toBeGreaterThan(1);
      expect(segmented.maxLookErrorCruiseDeg).toBeLessThan(TARGET.maxLook);
      expect(segmented.meanLookErrorCruiseDeg).toBeLessThan(TARGET.meanLook);
      expect(segmented.maxSustainedOver40Sec).toBeLessThanOrEqual(TARGET.sustained40);
    }

    // 代价一：它在每个中间节点「到站」——08 / 09 是**穿越**航线，
    // 本来不该在 courage / fortune 停靠。分段的段数就是多停的次数。
    expect(report.legs[0]!.variants.segmented.segments).toBe(3);

    // 代价二：最短的那一段撞上时长上限，末帧只能硬转。
    // 逐段量出来：08 的第一段（guardian→courage，17.5 单位）要转 175°，
    // 2.5 倍基础时长只够 3.8 秒，剩下的 13° 只能在一帧里补。
    const plan = createOrbitPlan(
      ROUTE.map(([id, position]) => ({ id, position: [...position] as [number, number, number] })),
      CAMERA_TUNING,
    );
    const leg = createOrbitLeg(plan, 'guardian', 'wish', CAMERA_TUNING)!;
    const segments = splitLegAtNodes(plan, leg).map((segment) =>
      traceLeg(plan, segment, { fps: 60 }),
    );

    expect(segments).toHaveLength(3);
    expect(segments[0]!.summary.capped).toBe(true);
    expect(segments[0]!.summary.arrivalSnapDeg).toBeGreaterThan(10);
    // 同一帧里的角速度也远超 95°/s 的上限——这不是「对齐」，是硬转。
    expect(segments[0]!.summary.maxAngularSpeedDeg).toBeGreaterThan(
      (CAMERA_TUNING.orientation.maxTurnRate * 180) / Math.PI + 1,
    );
  });

  it('路线平滑（B）被短边长度卡住：曲率有改善但仍不够', () => {
    const smoothing = report.smoothing;
    expect(smoothing).not.toBeNull();

    // 折角处的圆角半径受较短一侧限制，151.5° 的折角只能做到 1–2 个单位。
    const tight = smoothing!.corners.filter((corner) => corner.turnDeg > 120);
    expect(tight.length).toBeGreaterThanOrEqual(2);
    for (const corner of tight) {
      expect(corner.radius).toBeLessThan(4);
    }

    // 轨道整体被挪动了：这就是「星辰不动」的代价，必须如实报出来。
    expect(smoothing!.railShift).toBeGreaterThan(0.5);
    expect(smoothing!.stanceShift).toBeGreaterThan(0.5);

    for (const leg of report.legs) {
      const smoothed = leg.variants.smoothedRoute;
      expect(smoothed.maxLookErrorCruiseDeg).toBeGreaterThan(TARGET.maxLook);
    }
  });
});
