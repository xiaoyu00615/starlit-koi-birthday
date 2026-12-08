import { Quaternion, Vector3 } from 'three';
import { describe, expect, it } from 'vitest';

import { angleBetweenQuaternions } from '../../src/engine/camera/CameraRotation';

import {
  DEG_PER_RAD,
  EPS_FLOAT,
  EPS_SNAP_RAD,
  OMEGA_DEG,
  buildLegs,
  runLeg,
} from './red-harness';

/**
 * R-07 / 抵达判据的**正式裁决**与四分量记录（RED 阶段，§IV）。
 *
 * ## 裁决：`1e-6 rad` 保留，不放宽
 *
 * 它的约束对象是「**未纳入合法逐帧角度预算**的强制对齐修正」——也就是
 * 「这一帧本来该用动画走过去的角度，却靠最后一帧直接贴上」。它不是
 * 「末帧允许转多少」的预算，所以不能用「95°/s × dt」去折算它。
 *
 * 允许 GREEN 后续在**合法角度预算内**精确抵达：只要每一步都在 ω·dt 以内，
 * 累计起来把残差压到 1e-6 以下，就是通过。
 *
 * ## 42 条失败必须分成三类，不能混为一种视觉严重度
 *
 * - `numeric`：残差 ≤ 1e-6 rad。今天一条都没有——这一档是 GREEN 的目标。
 * - `within-budget`：残差超阈值，但**整步转角仍在 ω·dt 预算内**。
 *   视觉上是一次正常的收尾转动，只是「没提前收敛」。修复方式是把收敛提前一帧，
 *   而不是加大转角。
 * - `hard-turn`：整步转角**超出一帧预算**。这才是「硬转」，
 *   观众能看见镜头在一帧里被拽过去。
 *
 * 三类混在一起报，就会把「差一点点」与「硬拽 100°」写成同一个数字，
 * 于是修复优先级也无从判断。
 */

const legs = buildLegs();

describe('R-07 抵达判据裁决', () => {
  it('A-01 末帧四分量与四个求解分支标志自洽', () => {
    const rows: Array<Record<string, unknown>> = [];

    for (const spec of legs) {
      const trace = runLeg(spec.leg);
      const last = trace.frames[trace.frames.length - 1]!;
      const prev = trace.frames[trace.frames.length - 2]!;
      const dt = last.t - prev.t;
      const budgetDeg = OMEGA_DEG * dt * (1 + EPS_FLOAT);

      // 四个标志的**逻辑自洽**：早退 ⇔ 没跑限速；⑥ 执行 ⇒ raw 已到末帧。
      expect(last.degenerateLookTarget).toBe(!last.limiterExecuted);
      if (last.solverSnapExecuted) {
        expect(last.probeRaw).toBeGreaterThanOrEqual(1 - 1e-9);
        expect(last.limiterExecuted).toBe(true);
      }

      // 末帧整步 = ⑤ 限速步 + ⑥ 对齐量（早退帧则是 motion 对齐量）。
      const sum = last.limitedStepDeg + trace.summary.snapCorrectionDeg;
      expect(Math.abs(sum - trace.summary.lastFrameAngleDeg)).toBeLessThan(1e-6);

      rows.push({
        id: spec.id,
        pair: spec.pair,
        lastFrameAngleDeg: Number(trace.summary.lastFrameAngleDeg.toFixed(6)),
        limitedStepDeg: Number(last.limitedStepDeg.toFixed(6)),
        snapCorrectionDeg: Number(trace.summary.snapCorrectionDeg.toFixed(6)),
        preSnapResidualDeg: Number(trace.summary.preSnapResidualDeg.toFixed(6)),
        arrivalSnapDeg: Number(trace.summary.arrivalSnapDeg.toFixed(6)),
        budgetDeg: Number(budgetDeg.toFixed(6)),
        flags: {
          degenerateLookTarget: last.degenerateLookTarget,
          limiterExecuted: last.limiterExecuted,
          solverSnapExecuted: last.solverSnapExecuted,
          motionSnapExecuted: last.motionSnapExecuted,
        },
      });
    }

    const degenerate = rows.filter(
      (row) => (row.flags as { degenerateLookTarget: boolean }).degenerateLookTarget,
    ).length;
    const solverSnap = rows.filter(
      (row) => (row.flags as { solverSnapExecuted: boolean }).solverSnapExecuted,
    ).length;
    const motionSnap = rows.filter(
      (row) => (row.flags as { motionSnapExecuted: boolean }).motionSnapExecuted,
    ).length;

    console.log(
      '[M01C3-ARRIVAL]' +
        JSON.stringify({
          case: 'A-01',
          legs: rows.length,
          degenerateFinalFrames: degenerate,
          solverSnapFinalFrames: solverSnap,
          motionSnapFinalFrames: motionSnap,
          sample: rows.slice(0, 3),
        }),
    );

    // 如实记录今天的结构性事实：末帧全部走「视线落点与镜头重合」的早退，
    // 因此 ⑥ 一次都没执行，对齐改由 `CameraMotion` 抵达分支完成。
    expect(degenerate).toBe(legs.length);
    expect(solverSnap).toBe(0);
    expect(motionSnap).toBe(legs.length);

    // `arrivalSnapDeg` 不承担判据（决策 ③），但它必须**真的被量到**：
    // 42 条末帧都执行了 `CameraMotion` 的抵达对齐（`motionSnap = 42`），
    // 所以它不可能结构性恒 0。把「恒零」这条路钉死之后，M-05 那种
    // 「把该字段硬写 0」的伪造才会被抓住（否则它悄悄活下来也没有用例发觉）。
    const snaps = rows.map((row) => row.arrivalSnapDeg as number);
    const minSnap = Math.min(...snaps);
    expect(snaps.every((value) => value > 0), '存在 arrivalSnapDeg = 0 的航段').toBe(true);
    expect(minSnap).toBeGreaterThanOrEqual(EPS_SNAP_RAD * DEG_PER_RAD * 10);
  });

  it('A-02 42 条失败分三类：数值残差 / 预算内可吸收 / 硬转', () => {
    const numericBudgetDeg = EPS_SNAP_RAD * DEG_PER_RAD;
    const buckets: Record<'numeric' | 'withinBudget' | 'hardTurn', string[]> = {
      numeric: [],
      withinBudget: [],
      hardTurn: [],
    };
    const rows: Array<Record<string, unknown>> = [];

    for (const spec of legs) {
      const trace = runLeg(spec.leg);
      const frames = trace.frames;
      const last = frames[frames.length - 1]!;
      const prev = frames[frames.length - 2]!;
      const dt = last.t - prev.t;
      const budgetDeg = OMEGA_DEG * dt * (1 + EPS_FLOAT);
      const residual = trace.summary.preSnapResidualDeg;
      const step = trace.summary.lastFrameAngleDeg;

      const bucket: keyof typeof buckets =
        residual <= numericBudgetDeg ? 'numeric' : step <= budgetDeg ? 'withinBudget' : 'hardTurn';

      buckets[bucket].push(spec.pair);
      rows.push({
        id: spec.id,
        pair: spec.pair,
        residualDeg: Number(residual.toFixed(4)),
        stepDeg: Number(step.toFixed(4)),
        budgetDeg: Number(budgetDeg.toFixed(4)),
        bucket,
      });
    }

    console.log(
      '[M01C3-ARRIVAL]' +
        JSON.stringify({
          case: 'A-02',
          numericBudgetDeg,
          counts: {
            numeric: buckets.numeric.length,
            withinBudget: buckets.withinBudget.length,
            hardTurn: buckets.hardTurn.length,
          },
          buckets,
          rows,
        }),
    );

    // 三类互斥且覆盖全部 42 条。
    expect(
      buckets.numeric.length + buckets.withinBudget.length + buckets.hardTurn.length,
    ).toBe(legs.length);

    // 今天没有一条落在 `numeric`：这就是 GREEN 要达到的那一档。
    expect(buckets.numeric.length).toBe(0);
  });

  it('A-03 101.99° 的身份：R1 的 L-08 与本稿的 L09 是同一对航段', () => {
    // R1 普查稿的编号是 `L-08`，本稿重排后是 `L09`。跨稿对账只能用 `pair` 名字。
    const byPair = new Map(
      legs.map((spec) => [spec.pair, { id: spec.id, trace: runLeg(spec.leg) }]),
    );

    const encounterWish = byPair.get('encounter→wish')!;
    const encounterEternity = byPair.get('encounter→eternity')!;

    // 身份：`encounter→wish` 在本稿排到 L09（R1 叫 L-08）。
    expect(encounterWish.id).toBe('L09');
    expect(encounterEternity.id).toBe('L08');

    // 数值：101.99° 属于 `encounter→wish`，不属于 L08。
    expect(encounterWish.trace.summary.preSnapResidualDeg).toBeGreaterThan(100);
    expect(encounterWish.trace.summary.preSnapResidualDeg).toBeLessThan(103);
    expect(encounterEternity.trace.summary.preSnapResidualDeg).toBeLessThan(100);

    console.log(
      '[M01C3-ARRIVAL]' +
        JSON.stringify({
          case: 'A-03',
          r1Label: 'L-08',
          oursLabel: encounterWish.id,
          pair: 'encounter→wish',
          residualDeg: Number(encounterWish.trace.summary.preSnapResidualDeg.toFixed(4)),
          collision: {
            id: encounterEternity.id,
            pair: 'encounter→eternity',
            residualDeg: Number(encounterEternity.trace.summary.preSnapResidualDeg.toFixed(4)),
          },
        }),
    );
  });

  it('A-04 1e-6 rad 附近的四元数量测可靠性（含量化台阶）', () => {
    const axis = new Vector3(0.3, -0.5, 0.81).normalize();

    const measure = (angle: number): number => {
      const quaternion = new Quaternion().setFromAxisAngle(axis, angle);
      return angleBetweenQuaternions(new Quaternion(), quaternion);
    };

    // 可测区间：1e-6 及以上。
    const samples = [1e-6, 2e-6, 1e-5, 1e-4, 1e-3];
    const rows = samples.map((angle) => {
      const measured = measure(angle);
      return {
        angle,
        measured,
        relativeError: Math.abs(measured - angle) / angle,
        aboveThreshold: measured > EPS_SNAP_RAD,
      };
    });

    // 量化台阶：1e-6 rad 处实测与标称之差（绝对值）。
    const quantizationRad = Math.abs(measure(1e-6) - 1e-6);

    // 低于可测下限：1e-8 rad 转成四元数后 `w` 的四舍五入直接抹平，
    // 量到的就是 0。这是**双精度的地板**，不是判据的误差。
    const floorRad = measure(1e-8);

    console.log(
      '[M01C3-ARRIVAL]' +
        JSON.stringify({
          case: 'A-04',
          rows,
          quantizationRad,
          floorRad,
          thresholdRad: EPS_SNAP_RAD,
          thresholdInQuantizationSteps: EPS_SNAP_RAD / Math.max(1e-300, quantizationRad),
        }),
    );

    for (const row of rows) {
      expect(row.relativeError, `angle=${row.angle}`).toBeLessThan(1e-3);
    }

    // 量化台阶必须比判据小至少三个数量级：否则「残差是否 ≤1e-6」会被
    // 测量噪声左右。实测台阶 ~4.4e-11 rad。
    expect(quantizationRad).toBeLessThan(1e-9);
    expect(EPS_SNAP_RAD / quantizationRad).toBeGreaterThan(1000);

    // 判据的可分辨性只对**有意义的间距**成立：1e-6 与 1.5e-6 必须一真一假。
    // （1.0001e-6 与 0.9999e-6 落在同一个量化台阶里，分不开——如实记录。）
    expect(measure(1e-6) > EPS_SNAP_RAD).toBe(true);
    expect(measure(0.5e-6) > EPS_SNAP_RAD).toBe(false);

    // 地板如实记录：1e-8 rad 量成 0（不是判据问题，是双精度）。
    expect(floorRad).toBe(0);
  });

  it('A-05 阈值没有被放过：EPS_SNAP_RAD 仍是 1e-6 rad', () => {
    expect(EPS_SNAP_RAD).toBe(1e-6);
    // 换算成度的预算：5.7296e-5°。断言它与判据同源，而不是另抄一个数。
    expect(EPS_SNAP_RAD * DEG_PER_RAD).toBeCloseTo(5.729577951308232e-5, 12);
    // 42 条腿里，最小残差也远超这一档 ⇒ 不是「差一点点」。
    const residuals = legs.map((spec) => runLeg(spec.leg).summary.preSnapResidualDeg);
    const minResidual = Math.min(...residuals);
    expect(minResidual).toBeGreaterThan(EPS_SNAP_RAD * DEG_PER_RAD * 10);
    console.log(
      '[M01C3-ARRIVAL]' +
        JSON.stringify({
          case: 'A-05',
          epsRad: EPS_SNAP_RAD,
          epsDeg: EPS_SNAP_RAD * DEG_PER_RAD,
          minResidualDeg: Number(minResidual.toFixed(6)),
          ratio: Number((minResidual / (EPS_SNAP_RAD * DEG_PER_RAD)).toFixed(1)),
        }),
    );
  });
});
