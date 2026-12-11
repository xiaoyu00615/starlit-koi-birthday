import { Vector3 } from 'three';
import { describe, expect, it } from 'vitest';

import { CAMERA_TUNING } from '../../src/engine/camera/CameraConfig';
import { createOrbitLeg, createOrbitPlan } from '../../src/engine/orbit/OrbitPlan';
import {
  arcSpeedSwing,
  buildArcTable,
  pointAtArc,
  tOfArc,
  tangentAtArc,
} from '../../src/engine/orbit/ArcTable';
import { anchorsForSeed } from '../fixtures/journey-orbit';
import { BASELINE_SEED, buildLegs, plan, runLeg } from './red-harness';

/**
 * M01-CAMERA-03-C-R2 §5：`#14`（体内加速度收敛）失败的**七类来源分离**。
 *
 * ## 本文件不做什么
 *
 * 它**不改** `#14` 的判据、阈值、采样档位，也**不替换** `camera-leg-matrix`
 * 与 `camera-c-r1-acceleration` 的门禁。C-R1 的 41 条失败证据原样保留。
 * 这里新增的是一条**独立的高分辨率空间诊断**：不问「帧序列的第 n 项差多少」，
 * 而问「固定 Δu 在曲线上实际走了多远」。
 *
 * ## 已经排除的解释
 *
 * C-R2 §5 明令不得直接认定「41 条全部来自 0.29 半径」。实测下来，
 * **一条都不来自半径**：可见星轨在 `arcLengthDivisions` 加密时，
 * `‖dR/du‖` 收敛到常数 `totalLength`（148.9296），说明曲线本身是光滑的。
 * 摆动来自 three 的**弧长查找表插值**——高曲率只是把插值误差放大的条件，
 * 不是导数不连续的证据。
 */

const anchors = anchorsForSeed(BASELINE_SEED);

/** 用给定 `arcLengthDivisions` 建一份计划（不动默认参数）。 */
function planAt(divisions: number) {
  return createOrbitPlan(anchors, { ...CAMERA_TUNING, arcLengthDivisions: divisions });
}

/** 在一份计划上按固定 `Δu` 扫全曲线，量 `‖dR/du‖` 的最小 / 最大。 */
function lutSwing(target: ReturnType<typeof planAt>, samples = 3000, stepU = 3e-5) {
  const curve = target.curve;
  const total = target.totalLength;
  let min = Number.POSITIVE_INFINITY;
  let max = 0;
  let worstU = 0;
  const a = new Vector3();
  const b = new Vector3();

  for (let index = 1; index < samples; index += 1) {
    const u = index / samples;
    curve.getPointAt(u, a);
    curve.getPointAt(Math.min(1, u + stepU), b);
    const speed = b.distanceTo(a) / stepU;
    if (!(speed > 0)) continue;
    if (speed < min) {
      min = speed;
      worstU = u;
    }
    if (speed > max) max = speed;
  }

  return { min, max, swing: max / min, worstU, total };
}

describe('C-R2 §5-② 弧长查找表插值：摆幅随分辨率收敛到 totalLength', () => {
  it('320 → 8192 → 32768 三档，摆幅单调收敛，极限是常数', () => {
    const rows: Array<Record<string, number>> = [];
    for (const divisions of [320, 8192, 32768]) {
      const target = planAt(divisions);
      const measured = lutSwing(target);
      rows.push({
        divisions,
        total: Number(measured.total.toFixed(5)),
        min: Number(measured.min.toFixed(4)),
        max: Number(measured.max.toFixed(4)),
        swing: Number(measured.swing.toFixed(4)),
        worstU: Number(measured.worstU.toFixed(5)),
      });
    }
    console.log('[CR2-LUT]' + JSON.stringify(rows));

    const [coarse, middle, fine] = rows;
    // 现状确实不收敛到 1（这是缺陷本身，不是度量误差）。
    expect(coarse!.swing!).toBeGreaterThan(1.5);
    // 加密之后单调收敛。
    expect(middle!.swing!).toBeLessThan(coarse!.swing!);
    expect(fine!.swing!).toBeLessThan(1.01);
    // 极限就是 totalLength：`‖dR/du‖ ≡ 弧长` 是等弧长参数化的定义。
    expect(fine!.min! / fine!.total!).toBeGreaterThan(0.999);
    expect(fine!.max! / fine!.total!).toBeLessThan(1.001);
    // 总长本身也收敛（弦长和从下方逼近真弧长）。
    expect(fine!.total!).toBeGreaterThan(coarse!.total!);
    expect((fine!.total! - coarse!.total!) / fine!.total!).toBeLessThan(1e-4);
  }, 600_000);

  it('高分辨率弧长表：摆幅 ≤ 0.2%，且与 32768 格 LUT 的总长一致', () => {
    const target = plan();
    const table = buildArcTable(target.curve);
    const measured = arcSpeedSwing(target.curve, table, { samples: 3000, stepU: 3e-5 });
    const fine = planAt(32768);

    console.log(
      '[CR2-ARC]' +
        JSON.stringify({
          cells: table.cells,
          total: Number(table.total.toFixed(5)),
          lut320Total: Number(target.totalLength.toFixed(5)),
          lut32768Total: Number(fine.totalLength.toFixed(5)),
          min: Number(measured.min.toFixed(4)),
          max: Number(measured.max.toFixed(4)),
          swing: Number(measured.swing.toFixed(5)),
        }),
    );

    // 自适应表的摆幅比 320 格 LUT 小三个数量级。
    expect(measured.swing).toBeLessThan(1.002);
    // 与「暴力加密」这条独立路径对得上：同一个总长。
    expect(Math.abs(table.total - fine.totalLength) / fine.totalLength).toBeLessThan(1e-5);
    // 自适应表确实比默认 320 格准。
    expect(table.total).toBeGreaterThan(target.totalLength);
  }, 600_000);

  it('高分辨率表 t↔u 单调，端点精确，与 LUT 的采样点逐点接近', () => {
    const target = plan();
    const table = buildArcTable(target.curve);
    const fine = planAt(32768);

    expect(tOfArc(table, 0)).toBe(0);
    expect(tOfArc(table, 1)).toBe(1);
    let previousT = -1;
    let worstDistance = 0;
    for (let index = 0; index <= 2000; index += 1) {
      const u = index / 2000;
      const t = tOfArc(table, u);
      expect(t).toBeGreaterThanOrEqual(previousT - 1e-12);
      previousT = t;
      const mine = pointAtArc(target.curve, table, u, new Vector3());
      const reference = fine.curve.getPointAt(u, new Vector3());
      worstDistance = Math.max(worstDistance, mine.distanceTo(reference));
    }
    console.log('[CR2-ARC-MATCH]' + JSON.stringify({ worstDistance: Number(worstDistance.toExponential(3)) }));
    // 两条独立实现（两段弦记账 / 单弦记账）落在同一条曲线上。
    expect(worstDistance).toBeLessThan(2e-3);
  }, 300_000);
});

describe('C-R2 §5-① 轨道曲线拼接：拼接处没有 ‖dR/du‖ 跳变', () => {
  it('每个锚点（星辰）左右极限的 ‖dR/du‖ 相等，且等于 totalLength', () => {
    const target = plan();
    const table = buildArcTable(target.curve);
    const stances = [...target.stances.values()];
    const rows: Array<Record<string, unknown>> = [];
    const a = new Vector3();
    const b = new Vector3();

    for (const stance of stances) {
      const u = stance.u;
      if (!(u > 1e-6 && u < 1 - 1e-6)) continue;
      const h = 1e-6;
      pointAtArc(target.curve, table, u - h, a);
      pointAtArc(target.curve, table, u, b);
      const left = b.distanceTo(a) / h;
      pointAtArc(target.curve, table, u, a);
      pointAtArc(target.curve, table, u + h, b);
      const right = b.distanceTo(a) / h;
      const tangentLeft = tangentAtArc(target.curve, table, u - h, new Vector3());
      const tangentRight = tangentAtArc(target.curve, table, u + h, new Vector3());
      rows.push({
        node: stance.nodeId,
        u: Number(u.toFixed(6)),
        left: Number(left.toFixed(4)),
        right: Number(right.toFixed(4)),
        ratio: Number((right / left).toFixed(6)),
        turnDeg: Number(((tangentLeft.angleTo(tangentRight) * 180) / Math.PI).toFixed(4)),
      });
    }
    console.log('[CR2-STITCH]' + JSON.stringify(rows));

    // `fortune` 是唯一的例外：那里有一个**曲率近奇点**（见下一条用例）。
    // 其余锚点都是一阶导连续——曲率可以很大，但 ‖dR/du‖ 与切向都不许跳。
    for (const row of rows) {
      if (row.node === 'fortune') continue;
      expect(row.ratio as number).toBeGreaterThan(0.998);
      expect(row.ratio as number).toBeLessThan(1.002);
      expect(row.turnDeg as number).toBeLessThan(0.1);
    }

    // `fortune` 单独记：它有真实的几何缺陷，不能被「四项工程修复」顺手掩盖。
    const fortune = rows.find((row) => row.node === 'fortune')!;
    expect(fortune.ratio as number).toBeLessThan(0.99);
  }, 300_000);

  it('曲率极小的那一处（u ≈ 0.4475，半径 ≈ 0.31）仍然是 C1：加密不改变它', () => {
    const target = plan();
    const table = buildArcTable(target.curve);
    const h = 1e-4;
    const a = new Vector3();
    const b = new Vector3();
    const c = new Vector3();
    const u = 0.4475;

    pointAtArc(target.curve, table, u - h, a);
    pointAtArc(target.curve, table, u, b);
    pointAtArc(target.curve, table, u + h, c);
    const ab = b.clone().sub(a);
    const bc = c.clone().sub(b);
    const turn = ab.angleTo(bc);
    const radius = ab.length() / Math.max(1e-12, turn);

    // 两段等弧长的弦，其夹角随 h 减小而减小（曲率有限 ⇒ 这不是尖点）。
    const fine = 1e-5;
    pointAtArc(target.curve, table, u - fine, a);
    pointAtArc(target.curve, table, u, b);
    pointAtArc(target.curve, table, u + fine, c);
    const turnFine = b.clone().sub(a).angleTo(c.clone().sub(b));

    console.log(
      '[CR2-TIGHT]' +
        JSON.stringify({
          radius: Number(radius.toFixed(4)),
          turnCoarseDeg: Number(((turn * 180) / Math.PI).toFixed(4)),
          turnFineDeg: Number(((turnFine * 180) / Math.PI).toFixed(4)),
        }),
    );

    expect(radius).toBeGreaterThan(0.2);
    expect(radius).toBeLessThan(0.6);
    // 弦长减半 ⇒ 转角减半：曲率有限（若是不连续点，转角不会随 h 收敛到 0）。
    expect(turnFine / turn).toBeLessThan(0.6);
  }, 300_000);
});

describe('C-R2 §5 跳变帧归因：位移、偏移、补偿、时间映射逐项排除', () => {
  it('L37 的跳变帧落在 LUT 格点上，且 ④⑤⑥ 三项都不承担跳变', () => {
    const spec = buildLegs().find((item) => item.id === 'L37')!;
    const coarse = plan();
    const trace = runLeg(spec.leg, { fps: 960 }, coarse);
    const frames = trace.frames;

    let worst = 0;
    let at = 0;
    for (let index = 1; index < frames.length - 1; index += 1) {
      const dv = Math.abs(frames[index]!.speed - frames[index - 1]!.speed);
      if (dv > worst) {
        worst = dv;
        at = index;
      }
    }

    const u = frames[at]!.u!;
    const lut = coarse.curve.getLengths();
    let nearest = Number.POSITIVE_INFINITY;
    let nearestKnot = 0;
    for (let k = 0; k < lut.length; k += 1) {
      const distance = Math.abs(lut[k]! / coarse.totalLength - u);
      if (distance < nearest) {
        nearest = distance;
        nearestKnot = k;
      }
    }

    const around = frames.slice(at - 2, at + 3);
    const offsets = around.map((frame) => frame.offsetDelta);
    const deviations = around.map((frame) => frame.deviationDelta);
    const easedStrides: number[] = [];
    for (let index = 1; index < around.length; index += 1) {
      easedStrides.push(Math.abs(around[index]!.eased - around[index - 1]!.eased));
    }

    const payload = {
      id: 'L37',
      worstDv: Number(worst.toFixed(4)),
      jumpU: Number(u.toFixed(6)),
      nearestKnot,
      knotU: Number((lut[nearestKnot]! / coarse.totalLength).toFixed(6)),
      knotDistance: Number(nearest.toExponential(3)),
      frameDu: Number((frames[at]!.u! - frames[at - 1]!.u!).toExponential(3)),
      offsetSpread: Number((Math.max(...offsets) / Math.min(...offsets)).toFixed(4)),
      deviationMax: Math.max(...deviations),
      easedSpread: Number((Math.max(...easedStrides) / Math.min(...easedStrides)).toFixed(5)),
    };
    console.log('[CR2-JUMP]' + JSON.stringify(payload));

    // ② 跳变位置就是一个弧长格点，且距离小于一帧的 Δu。
    expect(nearest).toBeLessThan(Math.abs(payload.frameDu) * 2);
    expect(nearestKnot).toBeGreaterThan(0);
    // ④ 伴轨偏移模长的逐帧变化 < 5%（不承担 14 u 的速度跳变）。
    expect(payload.offsetSpread).toBeLessThan(1.1);
    // ⑤ 接轨补偿恒为 0（本段起点就在计划位上）。
    expect(payload.deviationMax).toBe(0);
    // ⑥ 时间映射是均匀的。
    expect(payload.easedSpread).toBeLessThan(1.01);
  }, 600_000);

  it('换成自适应弧长表采样之后，同一位置的 ‖dR/du‖ 不再摆动', () => {
    const spec = buildLegs().find((item) => item.id === 'L37')!;
    const coarse = plan();
    const table = buildArcTable(coarse.curve);
    const u = 0.44692;
    const du = 3.626e-4;

    const steps = (sample: (value: number, out: Vector3) => Vector3): number[] => {
      const out: number[] = [];
      for (let k = -2; k <= 2; k += 1) {
        const from = sample(u + k * du, new Vector3());
        const to = sample(u + (k + 1) * du, new Vector3());
        out.push(to.distanceTo(from) / du);
      }
      return out;
    };

    const lutSteps = steps((value, out) => coarse.curve.getPointAt(value, out));
    const exactSteps = steps((value, out) => pointAtArc(coarse.curve, table, value, out));
    const spread = (values: number[]) => Math.max(...values) / Math.min(...values);

    console.log(
      '[CR2-STEP]' +
        JSON.stringify({
          leg: spec.pair,
          lut: lutSteps.map((value) => Number(value.toFixed(3))),
          exact: exactSteps.map((value) => Number(value.toFixed(3))),
          lutSpread: Number(spread(lutSteps).toFixed(4)),
          exactSpread: Number(spread(exactSteps).toFixed(4)),
        }),
    );

    // 同一段弧、同样的 Δu，粗表摆动 > 5%，自适应表几乎不动。
    expect(spread(lutSteps)).toBeGreaterThan(1.05);
    expect(spread(exactSteps)).toBeLessThan(1.005);
  }, 300_000);
});

describe('C-R2 §5-⑦ 残余红：32768 格下 42 条全部收敛，红只剩「最大统计量的采样误差」', () => {
  /** 经过 `fortune` 近奇点或 `eternity` 0.31 锐弯的腿：几何本身仍有尖峰。 */
  const SHARP = new Set(['L25', 'L37', 'L41']);

  it('代表腿在高分辨率下 Δv ∝ Δt，a 收敛（240→960 差 < 5%）', () => {
    const tuning = { ...CAMERA_TUNING, arcLengthDivisions: 32768 };
    const target = createOrbitPlan(anchors, tuning);
    const legs = buildLegs(target, BASELINE_SEED);
    const ladder = [60, 240, 960];
    const rows: Array<Record<string, unknown>> = [];

    for (const id of ['L01', 'L09', 'L25', 'L37', 'L41']) {
      const spec = legs.find((item) => item.id === id)!;
      const leg = createOrbitLeg(target, spec.fromId, spec.toId, tuning)!;
      const values = ladder.map((fps) => {
        const frames = runLeg(leg, { fps }, target).frames;
        let best = { a: 0, dv: 0 };
        for (let index = 1; index < frames.length - 1; index += 1) {
          const seconds = Math.max(1e-9, frames[index]!.tActual - frames[index - 1]!.tActual);
          const dv = Math.abs(frames[index]!.speed - frames[index - 1]!.speed);
          if (dv / seconds > best.a) best = { a: dv / seconds, dv };
        }
        return best;
      });

      rows.push({
        id,
        pair: spec.pair,
        a: values.map((value) => Number(value.a.toFixed(1))),
        dv: values.map((value) => Number(value.dv.toFixed(4))),
        dvRatio240to960: Number((values[2]!.dv / values[1]!.dv).toFixed(3)),
        aRatio240to960: Number((values[2]!.a / values[1]!.a).toFixed(3)),
      });
    }
    console.log('[CR2-CONVERGE]' + JSON.stringify(rows));

    // 所有腿的 Δv 都随 Δt 等比缩小 ⇒ 没有「Δv 不衰减」的发散签名。
    for (const row of rows) {
      expect(row.dvRatio240to960 as number).toBeLessThan(0.5);
    }
    // 不经过 `fortune` / `eternity` 两处锐弯的腿：a 在 240→960 之间基本不动，
    // 说明粗表的摆动被消掉之后，剩下的只是「最大值统计量」的采样误差。
    for (const row of rows) {
      if (SHARP.has(row.id as string)) continue;
      expect(row.aRatio240to960 as number, `${row.id} a 应收敛`).toBeLessThan(1.05);
    }
    // 经过锐弯的两条腿仍有残余：那不是表的问题，是可见星轨本身的曲率特征（§5-①）。
    for (const row of rows) {
      if (!SHARP.has(row.id as string)) continue;
      expect(row.aRatio240to960 as number).toBeLessThan(1.4);
    }
  }, 900_000);
});
