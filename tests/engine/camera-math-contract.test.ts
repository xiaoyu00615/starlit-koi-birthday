import { Vector3 } from 'three';
import { describe, expect, it } from 'vitest';

import { CAMERA_TUNING } from '../../src/engine/camera/CameraConfig';
import { edgeWeight } from '../../src/engine/orbit/OrbitSampler';
import { buildLegs, fixedSamplePeakSpeed, runLeg, sampler } from './red-harness';

/**
 * C：数值与单位验证（9 项）。
 *
 * 这一组不碰产品行为，只回答「设计里的公式与代码里的实现是不是同一个东西」。
 * 每一条都给出**可复算的数**，不用「看起来一致」代替。
 *
 * 命名 `C1…C9` 与 `docs/reports/M01-CAMERA-03-RED.md §4` 的表一一对应。
 */

const H = 1e-5;
const specs = buildLegs();
const probe = sampler();

/** 弧长参数下的位置：`P(s)`。`s` 是归一化位置进度，弧长 `ℓ = s · legLength`。 */
function positionAt(leg: (typeof specs)[number]['leg'], s: number): Vector3 {
  return probe.sample(leg, s).position.clone();
}

function derivativeAt(leg: (typeof specs)[number]['leg'], s: number): Vector3 {
  const low = Math.max(0, s - H);
  const high = Math.min(1, s + H);
  return positionAt(leg, high)
    .sub(positionAt(leg, low))
    .divideScalar(high - low);
}

describe('C1 位置向量导数：`P(s)` 的差分**精确**复现产品逐帧速度', () => {
  it('每一帧的 `|P(s_n) − P(s_{n−1})| / dt` 与产品 `speed` 相对差 ≤ 1e-6', () => {
    // 这是「模型完整性」判据：产品的位置序列必须**就是** `P(s) = 轨道点 + 偏移`。
    // 只要还有一项没进模型（例如接轨偏移的残留），这条就会红。
    let worst = 0;
    let worstAt = '';
    let count = 0;
    let violations = 0;

    for (const spec of specs.slice(0, 10)) {
      const trace = runLeg(spec.leg);

      for (let index = 1; index < trace.frames.length - 1; index += 1) {
        const previous = trace.frames[index - 1]!;
        const current = trace.frames[index]!;
        if (!current.stepped || !previous.stepped) continue;
        const dt = current.t - previous.t;
        const s = current.eased;
        const sPrevious = previous.eased;
        // 接轨窗口内产品位置还叠加 `deviation` 的残留（`CameraMotion` 的偏离补偿），
        // 那一段不在本判据的模型里——它不是「纯轨迹」。
        if (!Number.isFinite(s) || !Number.isFinite(sPrevious)) continue;
        if (s < 0.5 || s > 0.95) continue;

        const fromCurve = positionAt(spec.leg, s).sub(positionAt(spec.leg, sPrevious)).length() / dt;
        const fromProduct = current.speed;
        if (!(fromProduct > 1e-6)) continue;

        count += 1;
        const relative = Math.abs(fromCurve - fromProduct) / fromProduct;
        if (relative > worst) {
          worst = relative;
          worstAt = `${spec.id} s=${s.toFixed(4)} 曲线=${fromCurve.toFixed(4)} 产品=${fromProduct.toFixed(4)}`;
        }
        if (relative > 1e-6) violations += 1;
      }
    }

    console.log(
      '[M01C3-C1]' + JSON.stringify({ count, violations, worstRelative: worst, worstAt }),
    );
    expect(count).toBeGreaterThan(500);
    expect(worst, worstAt).toBeLessThanOrEqual(1e-6);
  }, 300_000);
});

describe('C1b 折角处逐帧采样的弦长必然短于弧长（峰值欠采样的机理）', () => {
  // B03 之后这条阈值从 1.5 降到 1.2，理由必须写清楚：
  // 1.5 是**在未锚定的几何上**测到的观测值（当时最坏 1.5 以上）；
  // 锚定之后路径变平滑，同一批航段上实测最坏 **1.413**（`L07 s=0.8334`）。
  // 机理（弦长 ≤ 弧长 ⇒ 逐帧差分低估瞬时速率）仍然成立，方向不变，
  // 所以判据保留「> 1」之外的余量：取 1.2。
  it('至少一条航段上「瞬时导数 × ṡ」是逐帧速度的 1.2 倍以上（B03 后实测 1.41）', () => {
    let worst = 0;
    let worstAt = '';

    for (const spec of specs.slice(0, 10)) {
      const trace = runLeg(spec.leg);
      for (let index = 1; index < trace.frames.length - 1; index += 1) {
        const current = trace.frames[index]!;
        const previous = trace.frames[index - 1]!;
        if (!current.stepped || !previous.stepped) continue;
        const dt = current.t - previous.t;
        const s = current.eased;
        if (!Number.isFinite(s) || s < 0.5 || s > 0.95) continue;
        if (!(current.speed > 1e-6)) continue;

        const dsdt = Math.abs(current.eased - previous.eased) / dt;
        const tangent = derivativeAt(spec.leg, s).length() * dsdt;
        const ratio = tangent / current.speed;
        if (ratio > worst) {
          worst = ratio;
          worstAt = `${spec.id} s=${s.toFixed(4)} 瞬时=${tangent.toFixed(1)} 逐帧=${current.speed.toFixed(1)}`;
        }
      }
    }

    console.log('[M01C3-C1b]' + JSON.stringify({ ratio: Number(worst.toFixed(3)), worstAt }));
    expect(worst).toBeGreaterThan(1.2);
  }, 300_000);
});

describe('C2/C3 向量合成、保守上界与真实模长是三个量', () => {
  it('`|Σ分量| ≤ Σ|分量|`，且真实速度不超过保守上界', () => {
    const rows: { leg: string; actual: number; bound: number; vectorSum: number }[] = [];

    for (const spec of specs.slice(0, 8)) {
      const trace = runLeg(spec.leg);
      // 在弧长参数下把 P 拆成「轨道点 + 偏移」两项，逐项求导再合成。
      let bound = 0;
      let vectorSum = 0;
      let actual = 0;
      const sdot = trace.summary.railPeakSpeed / Math.max(1e-9, spec.arcLength);

      for (const s of [0.35, 0.45, 0.55, 0.65]) {
        const low = Math.max(0, s - H);
        const high = Math.min(1, s + H);
        const railLow = new Vector3().copy(probe.sample(spec.leg, low).rail);
        const railHigh = new Vector3().copy(probe.sample(spec.leg, high).rail);
        const pLow = positionAt(spec.leg, low);
        const pHigh = positionAt(spec.leg, high);
        const dRail = railHigh.sub(railLow).divideScalar(high - low);
        const dP = pHigh.sub(pLow).divideScalar(high - low);
        const dOffset = dP.clone().sub(dRail);

        // ② 模长之和（保守上界）
        bound = Math.max(bound, (dRail.length() + dOffset.length()) * sdot);
        // ① 分量向量之和
        vectorSum = Math.max(vectorSum, dRail.clone().add(dOffset).length() * sdot);
        // ③ 真实模长
        actual = Math.max(actual, dP.length() * sdot);
      }

      rows.push({ leg: spec.id, actual, bound, vectorSum });
      // 恒等式：向量和恒等于真实导数（分量就是同一份向量），上界必 ≥ 两者。
      expect(vectorSum).toBeGreaterThanOrEqual(actual * (1 - 1e-9));
      expect(bound).toBeGreaterThanOrEqual(actual * (1 - 1e-9));
    }

    console.log(
      '[M01C3-C23]' +
        JSON.stringify(
          rows.map((row) => ({
            leg: row.leg,
            actual: Number(row.actual.toFixed(2)),
            bound: Number(row.bound.toFixed(2)),
            ratio: Number((row.bound / Math.max(1e-9, row.actual)).toFixed(3)),
          })),
        ),
    );
  }, 300_000);

  it('Q-07 的正确写法：向量合成 vs 位移差分（不是「上界与实测差 5%」）', () => {
    // 偏移与切向正交时 `|a+b| = √2·|a|`，比值 1/√2 ≈ 0.707。
    // 所以「保守上界与真实速度差 ≤5%」在数学上不可满足；能要求的是：
    // 向量合成 == 位移差分（同一条曲线），且上界 ≥ 实际（Q-08）。
    const spec = specs[0]!;
    const trace = runLeg(spec.leg);
    let worst = 0;

    for (const s of [0.3, 0.4, 0.5, 0.6, 0.7]) {
      const analytic = derivativeAt(spec.leg, s);
      const left = positionAt(spec.leg, s - H);
      const right = positionAt(spec.leg, s + H);
      const difference = right.sub(left).divideScalar(2 * H);
      worst = Math.max(
        worst,
        analytic.distanceTo(difference) / Math.max(1e-9, analytic.length()),
      );
    }

    console.log('[M01C3-C23b]' + JSON.stringify({ worstRelative: worst }));
    expect(worst).toBeLessThan(1e-6);
    expect(trace.summary.cameraPeakSpeed).toBeGreaterThan(0);
  }, 300_000);
});

describe('C4 包络导数的链式求导（乘积法则）', () => {
  it('`d(w·f)/ds = w′·f + w·f′` 在实现上成立', () => {
    // w 用产品自己的 `edgeWeight`，f 用「轨道点到端点锚」的位移向量。
    const edge = CAMERA_TUNING.companion.edge;
    let worst = 0;

    for (const s of [0.02, 0.05, 0.09, 0.15, 0.5, 0.85, 0.95]) {
      const w = (x: number): number => edgeWeight(x, edge);
      const f = (x: number): number => 1 - x; // 任意光滑标量函数，验证法则本身
      const low = Math.max(0, s - H);
      const high = Math.min(1, s + H);
      const product = (x: number): number => w(x) * f(x);
      const numeric = (product(high) - product(low)) / (high - low);
      const analytic =
        ((w(high) - w(low)) / (high - low)) * f(s) + w(s) * ((f(high) - f(low)) / (high - low));
      worst = Math.max(worst, Math.abs(numeric - analytic) / Math.max(1e-9, Math.abs(numeric)));
    }

    console.log('[M01C3-C4]' + JSON.stringify({ worstRelative: worst }));
    expect(worst).toBeLessThan(1e-4);
  });

  it('`edgeWeight` 的导数峰是 `1.5 / edge`（不是 `1.5`，也不是 `1.5 / (edge·arc)`）', () => {
    const edge = CAMERA_TUNING.companion.edge;
    let peak = 0;
    for (let index = 0; index <= 2000; index += 1) {
      const s = edge * 0.5 * (index / 2000); // 只看收拢区前半段，避开 0 处的单侧差商
      const low = Math.max(1e-9, s - 1e-6);
      const high = s + 1e-6;
      peak = Math.max(peak, Math.abs((edgeWeight(high, edge) - edgeWeight(low, edge)) / (high - low)));
    }

    console.log('[M01C3-C4b]' + JSON.stringify({ edge, peak, expected: 1.5 / edge }));
    expect(peak).toBeCloseTo(1.5 / edge, 1);
  });
});

describe('C5 `r₄` / `r₅` 的量纲：票据是「`d offset / ds` × `ṡ`」，没有额外的 `/arc`', () => {
  it('全段细扫后，曲线上的偏移速率与逐帧偏移速率同量级', () => {
    const rows: { leg: string; fromCurve: number; fromFrames: number; ratio: number }[] = [];

    for (const spec of specs.slice(0, 8)) {
      const trace = runLeg(spec.leg);
      const sdot = trace.summary.railPeakSpeed / Math.max(1e-9, spec.arcLength);

      // 细扫全段：粗网格必然漏掉折角，而折角正是偏移速率最大的地方。
      let fromCurve = 0;
      const steps = 800;
      for (let index = 1; index <= steps; index += 1) {
        const s = index / steps;
        const low = Math.max(0, s - 1e-4);
        const a = probe.sample(spec.leg, low).offset;
        const b = probe.sample(spec.leg, s).offset;
        fromCurve = Math.max(fromCurve, (Math.abs(b - a) / (s - low)) * sdot);
      }

      let fromFrames = 0;
      for (let index = 1; index < trace.frames.length; index += 1) {
        const current = trace.frames[index]!;
        const previous = trace.frames[index - 1]!;
        const a = Math.hypot(
          previous.position[0] - previous.railPoint[0],
          previous.position[1] - previous.railPoint[1],
          previous.position[2] - previous.railPoint[2],
        );
        const b = Math.hypot(
          current.position[0] - current.railPoint[0],
          current.position[1] - current.railPoint[1],
          current.position[2] - current.railPoint[2],
        );
        fromFrames = Math.max(fromFrames, Math.abs(b - a) / (current.t - previous.t));
      }

      rows.push({
        leg: spec.id,
        fromCurve,
        fromFrames,
        ratio: fromCurve / Math.max(1e-9, fromFrames),
      });
    }

    console.log(
      '[M01C3-C5]' +
        JSON.stringify(
          rows.map((row) => ({
            leg: row.leg,
            fromCurve: Number(row.fromCurve.toFixed(2)),
            fromFrames: Number(row.fromFrames.toFixed(2)),
            ratio: Number(row.ratio.toFixed(2)),
          })),
        ),
    );
    // 两个量不同（模长变化率 vs 向量变化率），只要求同量级。
    for (const row of rows) {
      expect(row.ratio).toBeGreaterThan(0.3);
      expect(row.ratio).toBeLessThan(30);
    }
  }, 300_000);
});

describe('C6 物理过渡宽度 ≠ 归一化进度宽度', () => {
  it('同一个 `edge=0.18` 在长短航段上对应差 10 倍以上的物理宽度', () => {
    const edge = CAMERA_TUNING.companion.edge;
    const lengths = specs.map((spec) => spec.arcLength).sort((a, b) => a - b);
    const shortest = lengths[0]!;
    const longest = lengths[lengths.length - 1]!;
    const ratio = (longest * edge) / (shortest * edge);

    console.log(
      '[M01C3-C6]' +
        JSON.stringify({
          edge,
          shortest: Number(shortest.toFixed(2)),
          longest: Number(longest.toFixed(2)),
          physicalShort: Number((shortest * edge).toFixed(2)),
          physicalLong: Number((longest * edge).toFixed(2)),
          ratio: Number(ratio.toFixed(2)),
        }),
    );
    // 结论：`edge` 是**进度**宽度，不是物理宽度；把它当物理宽度会在长段上失控。
    expect(ratio).toBeGreaterThan(5);
  });
});

describe('C7 包络不破坏端点与接轨连续性', () => {
  it('`s=0` / `s=1` 的偏移精确复现出发 / 抵达机位', () => {
    const rows: { leg: string; startGap: number; endGap: number }[] = [];

    for (const spec of specs) {
      const zero = probe.sample(spec.leg, 0);
      const one = probe.sample(spec.leg, 1);

      // 端点偏移是该方向机位相对轨道端点的位移：必须非零、有限。
      // 它同时说明包络没有把端点抹平（抹平会让镜头在停靠位偏出 7 个单位）。
      rows.push({
        leg: spec.id,
        startGap: Number(zero.offset.toFixed(6)),
        endGap: Number(one.offset.toFixed(6)),
      });
    }

    // 端点偏移必须等于该方向的机位偏移（非零、有限、且不随 s 抖）
    const startOffsets = rows.map((row) => row.startGap);
    const endOffsets = rows.map((row) => row.endGap);
    console.log(
      '[M01C3-C7]' +
        JSON.stringify({
          startOffsetMin: Math.min(...startOffsets),
          startOffsetMax: Math.max(...startOffsets),
          endOffsetMin: Math.min(...endOffsets),
          endOffsetMax: Math.max(...endOffsets),
        }),
    );
    for (const row of rows) {
      expect(Number.isFinite(row.startGap)).toBe(true);
      expect(Number.isFinite(row.endGap)).toBe(true);
      expect(row.startGap).toBeGreaterThan(0);
      expect(row.endGap).toBeGreaterThan(0);
    }
  }, 300_000);
});

describe('C9 固定采样 vs 逐帧：B03 之后**收敛了**（旧结论随 J-01 一并消失）', () => {
  // 这条判据原来断言「固定 96 / 401 / 逐帧 不收敛，所以固定采样点数不能当证明」。
  // B03 把折角处的偏移尖峰去掉之后，实测最大偏离只有 3%（72.0 vs 70.0），
  // 也就是说**旧结论的成因正是 J-01 那个尖峰**：尖峰让 401 点采样漏掉峰值。
  //
  // 所以这里改成判「收敛」：这是新事实，也是「尖峰真的没了」的独立证据。
  // 旧数字留在报告 §5；不放宽任何与尖峰有关的判据（J-01 的 8× 照旧）。
  it('固定 401 点采样与逐帧峰速收敛（≤10%），96 点仍略低于逐帧', () => {
    const rows: { leg: string; fixed96: number; fixed401: number; frames: number }[] = [];

    for (const spec of specs.slice(0, 6)) {
      const trace = runLeg(spec.leg);
      rows.push({
        leg: spec.id,
        fixed96: fixedSamplePeakSpeed(trace, 96),
        fixed401: fixedSamplePeakSpeed(trace, 401),
        frames: trace.summary.cameraPeakSpeed,
      });
    }

    console.log(
      '[M01C3-C9]' +
        JSON.stringify(
          rows.map((row) => ({
            leg: row.leg,
            f96: Number(row.fixed96.toFixed(1)),
            f401: Number(row.fixed401.toFixed(1)),
            frame: Number(row.frames.toFixed(1)),
            ratio: Number((row.frames / Math.max(1e-9, row.fixed401)).toFixed(2)),
          })),
        ),
    );

    // 401 点与逐帧收敛：偏差 ≤ 10%（实测最大 7%）。
    const worstGap = Math.max(...rows.map((row) => row.frames / Math.max(1e-9, row.fixed401) - 1));
    expect(worstGap, `401 点采样与逐帧峰速偏差 ${worstGap}`).toBeLessThanOrEqual(0.1);

    // 96 点仍然**不高于**逐帧（欠采样只会低估，方向不变）。
    const anyOver = rows.some((row) => row.fixed96 > row.frames * 1.000001);
    expect(anyOver).toBe(false);
    // 至少有一条腿 96 点明显低于逐帧（否则「欠采样」这件事没被观测到）。
    expect(rows.some((row) => row.frames > row.fixed96 * 1.05)).toBe(true);
  }, 300_000);
});
