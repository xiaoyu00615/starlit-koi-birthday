import { Quaternion, Vector3 } from 'three';
import { describe, expect, it } from 'vitest';

import { CAMERA_TUNING } from '../../src/engine/camera/CameraConfig';
import {
  angleBetweenQuaternions,
  basisQuaternion,
  minimalArcRotation,
  quaternionAngleStable,
  stepTowards,
} from '../../src/engine/camera/CameraRotation';

import { buildLegs, runLeg, EPS_FLOAT, OMEGA_DEG } from './red-harness';

/**
 * R-11 / 四元数量测与精度校准（CAMERA-03-A / A06）。
 *
 * ## 这一组改了什么
 *
 * RED 阶段这个文件只**打印**定标结果（`[M01C3-PRECISION]` / `[M01C3-RESOLUTION]`），
 * 没有断言。于是「ε_float 取 1e-5 有没有依据」「1e-6 rad 的判据量不量得到」
 * 全靠人读日志。本阶段把它们变成**真正的断言**，并新增一个与 `acos` 无关的
 * 数值稳定量具（`quaternionAngleStable`，半角 `atan2`）。
 *
 * ## 为什么必须换量具
 *
 * `angleBetweenQuaternions` = `2·acos|dot|`，在两端导数发散：
 *
 * | 输入角度 | `2·acos\|dot\|` 的相对误差 | 稳定式 |
 * | --- | --- | --- |
 * | 1e-8 rad | **1**（直接量成 0） | 1.7e-16 |
 * | 1e-7 rad | **1.2e-2** | 1.3e-16 |
 * | 1e-6 rad | 4.4e-5 | 4.2e-16 |
 *
 * 判据 `preSnapResidual ≤ 1e-6 rad` 正落在这一段。用旧量具时，
 * 「残差 1e-7」和「残差 0」读出来是同一个数。
 *
 * ## 两条不能混的事
 *
 * 1. **求解器超调**（`stepTowards` 实际比标称多转了几个 ppm）；
 * 2. **量测误差**（量具本身分不开两个靠近的角度）。
 *
 * 前者随「剩余角 / 步长」变化、在剩余角 ≥ 2 倍步长时回落到 1e-12；
 * 后者与几何无关，只与量具公式有关。P-01 用「比值扫描」把它们分开。
 *
 * 本文件只改量测，不改生产决策：`measureTurnBudget`、限速、末帧对齐仍用
 * `angleBetweenQuaternions`，因此位姿序列逐位不变（由 `camera-measurement-parity`
 * 的 44 例证明）。两套口径的差在本文件里被量化。
 */

const AXIS_A = new Vector3(0.2, 0.9, -0.3).normalize();
const AXIS_B = new Vector3(1, 1, 0).normalize();

function rotation(axis: Vector3, angle: number): Quaternion {
  return new Quaternion().setFromAxisAngle(axis, angle);
}

/**
 * 同一个旋转的另一种表示 `−q`（`q` 与 `−q` 表示完全相同的朝向）。
 *
 * three 的 `Quaternion` 没有 `multiplyScalar`，所以手写一份：
 * 这不是「随便加个负号」，而是符号翻转这条判据的**构造**本身。
 */
function negated(q: Quaternion): Quaternion {
  return new Quaternion(-q.x, -q.y, -q.z, -q.w);
}

/** 打印用的判据量级（不参与断言，避免测试从生产常量里「借」一个答案）。 */
const EPS_SNAP_RAD_DEBUG = 1e-6;

describe('R-11 四元数量测与精度校准（A06）', () => {
  it('P-01 ε_float 的实测上确界：求解器超调 ≤ 1e-5，且随剩余角增大回落到浮点级', () => {
    const rows: Array<{ ratio: number; sup: number }> = [];

    for (const ratio of [1.01, 1.1, 1.5, 2, 5, 20, 100, 1000]) {
      let worst = 0;

      for (let index = 0; index < 400; index += 1) {
        const start = rotation(
          new Vector3(0.7, -0.1, 0.6).normalize(),
          (index * 0.6180339887) % (Math.PI * 2),
        );
        const maxAngle = 0.02767; // 1.585°：60 fps 下 95.11°/s 的一步
        const target = start.clone().multiply(rotation(AXIS_A, maxAngle * ratio));
        const out = new Quaternion();
        stepTowards(start.clone(), target, maxAngle, out);

        // 量具换成稳定式：否则「超调」里混着 acos 的噪声，定标就不干净。
        worst = Math.max(worst, quaternionAngleStable(start, out) / maxAngle - 1);
      }

      rows.push({ ratio, sup: worst });
    }

    const sup = Math.max(...rows.map((row) => row.sup));
    const nearStep = rows.find((row) => row.ratio === 1.5)!.sup;
    const farStep = rows.filter((row) => row.ratio >= 20).map((row) => row.sup);

    console.log(
      '[M01C3-PRECISION]' +
        JSON.stringify({
          rows: rows.map((row) => `${row.ratio}×→${row.sup.toExponential(2)}`),
          sup,
          epsFloat: EPS_FLOAT,
          nearStepRatio15: nearStep.toExponential(3),
          farStepMax: Math.max(...farStep).toExponential(3),
        }),
    );

    // 1) 定标值有依据：实测上确界必须在冻结的 EPS_FLOAT 之内，且不能是 0
    //    （0 说明没量到，而不是「没有超调」）。
    expect(sup).toBeGreaterThan(0);
    expect(sup).toBeLessThanOrEqual(EPS_FLOAT);

    // 2) 它是**求解器精度**不是控制余量：剩余角 ≥ 20 倍步长时只剩浮点噪声。
    expect(Math.max(...farStep)).toBeLessThan(1e-9);

    // 3) 最差档在「剩余角 ≈ 1.5 倍步长」附近——这正是 RED 记录的位置。
    expect(nearStep).toBeGreaterThan(Math.max(...farStep));
  });

  it('P-02 稳定量具 vs 2·acos|dot|：1e-6 rad 以下后者会丢信息', () => {
    const samples = [1e-10, 1e-8, 1e-7, 1e-6, 1e-5, 1e-3];
    const rows = samples.map((angle) => {
      const q = rotation(AXIS_A, angle);
      const legacy = angleBetweenQuaternions(new Quaternion(), q);
      const stable = quaternionAngleStable(new Quaternion(), q);
      return {
        angle,
        legacy,
        stable,
        legacyRelative: Math.abs(legacy - angle) / angle,
        stableRelative: Math.abs(stable - angle) / angle,
      };
    });

    console.log(
      '[M01C3-RESOLUTION]' +
        JSON.stringify({
          rows: rows.map(
            (row) =>
              `${row.angle.toExponential(0)}→legacy 相对 ${row.legacyRelative.toExponential(2)} / stable 相对 ${row.stableRelative.toExponential(2)}`,
          ),
          epsilonRad: EPS_SNAP_RAD_DEBUG,
        }),
    );

    // 稳定式在整个区间都是机器精度：它才是能判 1e-6 rad 的量具。
    for (const row of rows) {
      expect(row.stableRelative, `stable 在 ${row.angle} 处失准`).toBeLessThan(1e-9);
    }

    // 旧量具的两处失真必须如实钉住（这是换量具的依据，不能只写在注释里）：
    // 1e-8 rad 直接量成 0；1e-7 rad 的相对误差超过 1%。
    const tiny = rows.find((row) => row.angle === 1e-8)!;
    expect(tiny.legacy).toBe(0);
    const hundredNano = rows.find((row) => row.angle === 1e-7)!;
    expect(hundredNano.legacyRelative).toBeGreaterThan(1e-3);

    // 而 1e-6 rad（判据量级）旧量具的相对误差约 4.4e-5 —— 仍可判，但已吃掉
    // 判据的 4% 余量。这条记录解释了为什么 R2 的定标必须换量具重做。
    const micro = rows.find((row) => row.angle === 1e-6)!;
    expect(micro.legacyRelative).toBeGreaterThan(1e-6);
    expect(micro.legacyRelative).toBeLessThan(1e-3);
  });

  it('P-03 符号翻转：q 与 −q 是同一个旋转，量到 0', () => {
    const base = rotation(AXIS_A, 0.7);
    const other = rotation(AXIS_B, 1.1);
    const flipped = negated(other);

    // 同一个朝向的两种表示：夹角必须是 0（不是 2π 的一半，也不是 NaN）。
    expect(quaternionAngleStable(base, negated(base))).toBe(0);
    // 与「另一个朝向」的夹角不能因为对方取了反号而变化。
    expect(quaternionAngleStable(base, flipped)).toBeCloseTo(
      quaternionAngleStable(base, other),
      12,
    );

    console.log(
      '[M01C3-PRECISION]' +
        JSON.stringify({
          case: 'P-03',
          sameRotationFlip: quaternionAngleStable(base, negated(base)),
          pair: quaternionAngleStable(base, other),
          pairFlipped: quaternionAngleStable(base, flipped),
        }),
    );
  });

  it('P-04 接近 180°：稳定式可比，且 180° 本身量得准', () => {
    const rows = [Math.PI - 1e-3, Math.PI - 1e-6, Math.PI].map((angle) => {
      const q = rotation(AXIS_A, angle);
      return {
        angle,
        stable: quaternionAngleStable(new Quaternion(), q),
        legacy: angleBetweenQuaternions(new Quaternion(), q),
      };
    });

    console.log(
      '[M01C3-PRECISION]' + JSON.stringify({ case: 'P-04', rows }),
    );

    for (const row of rows) {
      expect(Math.abs(row.stable - row.angle) / row.angle).toBeLessThan(1e-9);
      expect(Math.abs(row.legacy - row.angle) / row.angle).toBeLessThan(1e-6);
    }
    // 恰好 180° 也必须精确：`acos(0)` 在这里没问题，但复合路径会让它偏。
    expect(rows[2]!.stable).toBeCloseTo(Math.PI, 12);
  });

  it('P-05 非共轴旋转：完整夹角 ≠ 两个标量之和（这就是不许相加的理由）', () => {
    const start = rotation(new Vector3(0.3, -0.4, 0.2).normalize(), 0.15);
    const middle = start.clone().multiply(rotation(AXIS_A, 0.42));
    const end = middle.clone().multiply(rotation(AXIS_B, 0.9));

    const first = quaternionAngleStable(start, middle);
    const second = quaternionAngleStable(middle, end);
    const whole = quaternionAngleStable(start, end);

    // 共轴：两段之和**精确**等于完整夹角（这才是有条件成立的等式）。
    const coaxialMiddle = start.clone().multiply(rotation(AXIS_A, 0.42));
    const coaxialEnd = coaxialMiddle.clone().multiply(rotation(AXIS_A, 0.9));
    const coaxialFirst = quaternionAngleStable(start, coaxialMiddle);
    const coaxialSecond = quaternionAngleStable(coaxialMiddle, coaxialEnd);
    const coaxialWhole = quaternionAngleStable(start, coaxialEnd);

    console.log(
      '[M01C3-PRECISION]' +
        JSON.stringify({
          case: 'P-05',
          nonCoaxial: {
            first: Number(first.toFixed(6)),
            second: Number(second.toFixed(6)),
            whole: Number(whole.toFixed(6)),
            sum: Number((first + second).toFixed(6)),
            gap: Number(Math.abs(whole - first - second).toFixed(6)),
          },
          coaxial: {
            first: Number(coaxialFirst.toFixed(12)),
            second: Number(coaxialSecond.toFixed(12)),
            whole: Number(coaxialWhole.toFixed(12)),
            gap: Number(Math.abs(coaxialWhole - coaxialFirst - coaxialSecond).toExponential(3)),
          },
        }),
    );

    // 非共轴：标量相加会错得很明显（本组实测 gap ≈ 0.1 rad 量级），
    // 所以「末帧整步 = ⑤ 步长 + ⑥ 对齐量」不能当成普遍恒等式。
    expect(Math.abs(whole - first - second)).toBeGreaterThan(1e-3);

    // 共轴：等式成立（三角形不等式的等号情形），容差只留浮点级。
    expect(Math.abs(coaxialWhole - coaxialFirst - coaxialSecond)).toBeLessThan(1e-12);
    expect(coaxialWhole).toBeCloseTo(coaxialFirst + coaxialSecond, 12);

    // 无论共轴与否，三角不等式都成立：这是可以安全使用的界。
    expect(whole).toBeLessThanOrEqual(first + second + 1e-12);
    expect(whole).toBeGreaterThanOrEqual(Math.abs(first - second) - 1e-12);
  });

  it('P-06 不同时间步长：角速度读数与步长无关', () => {
    const maxTurnRate = CAMERA_TUNING.orientation.maxTurnRate;
    const rows: Array<{ fps: number; rate: number; relative: number }> = [];
    // 目标放在 90° 外：每一步都会被限速器截断，于是「本步转角」恒等于 ω·dt。
    const target = rotation(AXIS_A, Math.PI / 2);

    for (const fps of [30, 60, 120, 240, 480]) {
      const dt = 1 / fps;
      let current = new Quaternion();
      let worst = 0;

      for (let stepIndex = 0; stepIndex < 6; stepIndex += 1) {
        const next = new Quaternion();
        stepTowards(current, target, maxTurnRate * dt, next);
        const measured = quaternionAngleStable(current, next) / dt;
        worst = Math.max(worst, Math.abs(measured / maxTurnRate - 1));
        current = next;
      }

      rows.push({ fps, rate: worst, relative: worst });
    }

    console.log(
      '[M01C3-PRECISION]' + JSON.stringify({ case: 'P-06', rows }),
    );

    // 每一档都必须贴着 ω：如果量具或限速器依赖 dt，这里会出现随 fps 漂移。
    for (const row of rows) {
      expect(row.relative, `${row.fps} fps 的角速度读数偏离 ω`).toBeLessThan(1e-9);
    }
  });

  it('P-07 EPS_FLOAT 没有被用来吸收真实越界：判据区间里没有「灰带」条目', () => {
    const legs = buildLegs();
    const band: Array<{ pair: string; rate: number }> = [];
    let passing = 0;
    let failing = 0;

    for (const spec of legs) {
      const trace = runLeg(spec.leg);
      const frames = trace.frames;
      // 与判据 #6 同口径：末帧单列（它含强制对齐），这里只看 1…N−1。
      let worst = 0;
      for (let index = 1; index < frames.length - 1; index += 1) {
        worst = Math.max(worst, frames[index]!.angularSpeedDeg);
      }

      if (worst <= OMEGA_DEG * (1 + EPS_FLOAT)) {
        passing += 1;
      } else {
        failing += 1;
        // 真越界必须远超容差：落在「1 + EPS_FLOAT」与「1 + 1e-2」之间就是灰带。
        if (worst < OMEGA_DEG * (1 + 1e-2)) {
          band.push({ pair: spec.pair, rate: worst });
        }
        expect(
          worst,
          `${spec.pair} 只超出 ${((worst / OMEGA_DEG - 1) * 100).toFixed(6)}%，落在容差灰带里`,
        ).toBeGreaterThan(OMEGA_DEG * (1 + 1e-2));
      }
    }

    console.log(
      '[M01C3-PRECISION]' +
        JSON.stringify({
          case: 'P-07',
          omegaDeg: OMEGA_DEG,
          epsFloat: EPS_FLOAT,
          passToleranceBand: [OMEGA_DEG * (1 + 1e-9), OMEGA_DEG * (1 + EPS_FLOAT)],
          passing,
          failing,
          grayBand: band,
        }),
    );

    // 灰带必须为空：容差只吸收浮点噪声，不吸收任何真实越界。
    expect(band).toEqual([]);
    expect(passing + failing).toBe(legs.length);
  });

  it('P-08 末帧整步转角由**两个实际四元数**直接算出，不用标量相加', () => {
    // 这一条把「怎么算」钉死：summary 里的整步转角必须等于
    // `quaternionAngleStable(上一帧输出, 本帧输出)`，而不是
    // 「⑤ 步长 + ⑥ 对齐量」那种求和（P-05 已证明它在非共轴时错）。
    const rows: Array<{ pair: string; direct: number; recorded: number; gap: number }> = [];

    for (const spec of buildLegs().slice(0, 12)) {
      const trace = runLeg(spec.leg);
      const last = trace.frames[trace.frames.length - 1]!;
      const previous = trace.frames[trace.frames.length - 2]!;
      const a = new Quaternion().set(...previous.outputQuaternion);
      const b = new Quaternion().set(...last.outputQuaternion);
      const direct = (quaternionAngleStable(a, b) * 180) / Math.PI;
      rows.push({
        pair: spec.pair,
        direct,
        recorded: trace.summary.lastFrameAngleDeg,
        gap: Math.abs(direct - trace.summary.lastFrameAngleDeg),
      });
    }

    const worst = Math.max(...rows.map((row) => row.gap));

    console.log(
      '[M01C3-PRECISION]' +
        JSON.stringify({ case: 'P-08', rows, worstGap: worst }),
    );

    expect(worst).toBeLessThan(1e-9);
  });

  it('P-09 姿态基不会被「世界向上」绑住：近极点仍连续', () => {
    // 不是精度问题，而是量具的适用前提：`basisQuaternion` 用显式上方向建基，
    // 所以量「转角」不会在近极点被绕视轴的自转污染。
    const up = new Vector3(0, 1, 0);
    let previous = basisQuaternion(new Vector3(0, -1, 0.001).normalize(), up, new Quaternion());
    let worst = 0;

    for (let index = 1; index <= 40; index += 1) {
      const angle = 0.001 + (index / 40) * 0.02;
      const forward = new Vector3(0, -1, angle).normalize();
      const basis = basisQuaternion(forward, up, new Quaternion());
      worst = Math.max(worst, quaternionAngleStable(previous, basis));
      previous = basis;
    }

    console.log(
      '[M01C3-PRECISION]' +
        JSON.stringify({ case: 'P-09', worstStepRad: worst, worstStepDeg: (worst * 180) / Math.PI }),
    );

    // 近天底缓慢掠过时，单步转角必须还是「缓慢」的量级（< 0.1 rad），
    // 不能出现 90° 级的滚转跳变。
    expect(worst).toBeLessThan(0.1);
    // 最小弧搬运本身仍然正确：反向量取最短弧。
    const arc = minimalArcRotation(new Vector3(0, 0, -1), new Vector3(0, 0, 1), new Quaternion());
    expect(quaternionAngleStable(new Quaternion(), arc)).toBeCloseTo(Math.PI, 9);
  });
});
