import { describe, expect, it } from 'vitest';

import { CAMERA_TUNING } from '../../src/engine/camera/CameraConfig';
import { traceLeg } from '../../src/engine/camera/CameraLegTrace';
import {
  buildSpeedProfile,
  positionProgress,
} from '../../src/engine/camera/CameraSpeedProfile';
import { OrbitSampler } from '../../src/engine/orbit/OrbitSampler';

import { buildLegs, plan } from './red-harness';
import { signature } from './pose-signature';

/**
 * R-10 / 曲率自适应速度映射（CAMERA-03-A / A05，遗留 M-01）。
 *
 * ## 为什么必须另起一组
 *
 * RED 阶段的变异探针 M-01 把 `buildSpeedProfile` 的返回值换成 `null`（等于
 * 删掉时间—位置映射），**整个矩阵没有任何一条用例变红**——因为产品的默认
 * `speedShaping = 0`，映射根本不构造。于是「M-01 咬不住」被如实记成缺口。
 *
 * 缺口不是「测试少」，而是「`speedShaping > 0` 这条路径从来没有被测过」。
 * 这一组就补它：明确启用增益，然后分别验证
 *
 * 1. 映射**确实被构造**（`SpeedProfile` 非空、`meanWeight > 1`）；
 * 2. 映射**确实被运行时使用**（`frame.eased` 不等于纯缓动的结果）；
 * 3. 启用与禁用产生**可观察差异**（视线误差峰、镜头峰速）；
 * 4. 删掉映射的变异能被**本院的目标断言**识别（`run.shaped` 与 `eased` 两处）；
 * 5. **默认行为不受影响**（`speedShaping = 0` 与「不传」逐位相同）。
 *
 * 注意 4 与 5 是两件事：4 证明判据有判别力，5 证明没有为了判别力去动默认值。
 *
 * ## 不进入生产默认
 *
 * 本组只在测试里传 `speedShaping`，`CAMERA_TUNING.speedShaping` 一个数没改。
 * 正式是否启用属产品决策（PRE §7 P3），不在本阶段。
 */

const GAIN = 1;

/** 挑一条「有曲率、且时长还没撞天花板」的航段：曲率自适应只有在有额度时才生效。 */
function pickShapedLeg() {
  for (const spec of buildLegs()) {
    if (spec.leg.kind !== 'rail') continue;
    const flat = traceLeg(plan(), spec.leg, { fps: 60, geometryPoints: 2 });
    if (!(flat.summary.minRadius < 2)) continue;
    if (!(flat.summary.plannedDuration < flat.summary.ceiling - 1e-6)) continue;
    const sampler = new OrbitSampler(plan(), CAMERA_TUNING);
    const profile = buildSpeedProfile(sampler, spec.leg, GAIN, CAMERA_TUNING);
    if (!profile) continue;
    if (!(profile.meanWeight > 1.02)) continue;
    return { spec, flat, profile, sampler };
  }
  return null;
}

describe('R-10 曲率自适应速度映射（speedShaping > 0）', () => {
  const picked = pickShapedLeg();

  it('T-01 增益 > 0 时必须真的构造出时间—位置映射（增益 0 时必须是 null）', () => {
    expect(picked, '找不到一条「有曲率且还有时长额度」的航段，A05 的前提不成立').not.toBeNull();
    const { spec, profile, sampler } = picked!;

    // 1) 映射被构造：非空、时间密度积分 > 1（说明真的在某些位置多花了时间）。
    expect(profile.meanWeight).toBeGreaterThan(1);
    expect(profile.maxDemand).toBeGreaterThan(0);

    // 2) 增益 0 时**不构造**：这是「默认行为不受影响」的机制前提。
    const off = buildSpeedProfile(sampler, spec.leg, 0, CAMERA_TUNING);
    expect(off).toBeNull();

    console.log(
      '[M01C3A-SHAPING]' +
        JSON.stringify({
          case: 'T-01',
          pair: spec.pair,
          gain: GAIN,
          meanWeight: Number(profile.meanWeight.toFixed(4)),
          maxDemand: Number(profile.maxDemand.toFixed(3)),
          maxCurvature: Number(profile.maxCurvature.toFixed(4)),
          minRadius: Number((1 / Math.max(1e-9, profile.maxCurvature)).toFixed(4)),
        }),
    );
  });

  it('T-02 映射必须被运行时使用：eased 不等于纯缓动', () => {
    const { spec } = picked!;
    const shaped = traceLeg(plan(), spec.leg, { fps: 60, geometryPoints: 2, speedShaping: GAIN });
    const flat = traceLeg(plan(), spec.leg, { fps: 60, geometryPoints: 2, speedShaping: 0 });

    // 账本必须如实报「本段启用了时间映射」——M-01 把映射换成 null 时这里先红。
    expect(shaped.legRuns[0]!.shaped).toBe(true);
    expect(flat.legRuns[0]!.shaped).toBe(false);

    let worstMapping = 0;
    const count = Math.min(shaped.frames.length, flat.frames.length);
    for (let index = 0; index < count; index += 1) {
      const shapedFrame = shaped.frames[index]!;
      const identity = positionProgress(null, shapedFrame.raw);
      worstMapping = Math.max(worstMapping, Math.abs(shapedFrame.eased - identity));
    }

    // 纯缓动的映射恒等于 `ease(raw)`；启用之后必须偏离，否则「映射存在但没用」。
    expect(worstMapping).toBeGreaterThan(1e-3);

    console.log(
      '[M01C3A-SHAPING]' +
        JSON.stringify({
          case: 'T-02',
          pair: spec.pair,
          frames: count,
          shapedFlag: shaped.legRuns[0]!.shaped,
          worstEasedDeviation: Number(worstMapping.toFixed(6)),
        }),
    );
  });

  it('T-03 启用与禁用产生可观察差异：视线误差与峰速都必须变好', () => {
    // 用 `guardian→wish`（M01-CAMERA-02 的 08 段）：它时长已撞 8 s 天花板，
    // 所以「延长时长」这条不适用，但曲率自适应**重新分配**时间仍然生效。
    const wish = buildLegs().find((spec) => spec.pair === 'guardian→wish')!;
    const shaped = traceLeg(plan(), wish.leg, { fps: 60, geometryPoints: 2, speedShaping: GAIN });
    const flat = traceLeg(plan(), wish.leg, { fps: 60, geometryPoints: 2, speedShaping: 0 });

    // 时长不变（已撞天花板），但时间分配变了 ⇒ 位姿序列不同。
    expect(shaped.summary.plannedDuration).toBe(flat.summary.plannedDuration);
    expect(shaped.legRuns[0]!.shaped).toBe(true);

    const fingerprint = (trace: typeof flat) => {
      const values: number[] = [];
      for (const frame of trace.frames) {
        values.push(frame.raw, frame.eased, frame.position[0], frame.position[1], frame.position[2]);
      }
      return signature(values);
    };
    expect(fingerprint(shaped)).not.toBe(fingerprint(flat));

    // 判它的理由：急弯处的跟随误差显著下降。
    expect(shaped.summary.maxLookErrorCruiseDeg).toBeLessThan(
      flat.summary.maxLookErrorCruiseDeg * 0.8,
    );
    // 而且镜头峰速同步下降（不是拿「直道加速」换来的）。
    expect(shaped.summary.cameraPeakSpeed).toBeLessThan(flat.summary.cameraPeakSpeed);

    console.log(
      '[M01C3A-SHAPING]' +
        JSON.stringify({
          case: 'T-03',
          pair: wish.pair,
          flat: {
            duration: Number(flat.summary.plannedDuration.toFixed(4)),
            peakSpeed: Number(flat.summary.cameraPeakSpeed.toFixed(2)),
            cruiseMaxLook: Number(flat.summary.maxLookErrorCruiseDeg.toFixed(2)),
            cruiseMeanLook: Number(flat.summary.meanLookErrorCruiseDeg.toFixed(2)),
          },
          shaped: {
            duration: Number(shaped.summary.plannedDuration.toFixed(4)),
            peakSpeed: Number(shaped.summary.cameraPeakSpeed.toFixed(2)),
            cruiseMaxLook: Number(shaped.summary.maxLookErrorCruiseDeg.toFixed(2)),
            cruiseMeanLook: Number(shaped.summary.meanLookErrorCruiseDeg.toFixed(2)),
          },
        }),
    );
  });

  it('T-03b 【发现】采样峰与逐帧峰不是同一个量：另有一条腿「采样过、逐帧没过」', () => {
    // `resolveWindows` 用 `peakSpeedOf(…, 96)` 的**采样峰**判「不加速任何一处」，
    // 而交付判据用的是**逐帧差分峰**。在 departure→eternity 上两者分叉：
    // 采样口径通过、逐帧口径超出 —— 这是 F02（缺 pointwise confirm）的实证，
    // 不属于本阶段修复范围（需要 V_max 与 ρ 的授权），此处只如实记录。
    expect(picked, '缺少候选航段').not.toBeNull();
    const { spec } = picked!;
    const shaped = traceLeg(plan(), spec.leg, { fps: 60, geometryPoints: 2, speedShaping: GAIN });
    const flat = traceLeg(plan(), spec.leg, { fps: 60, geometryPoints: 2, speedShaping: 0 });

    const peakRatio = shaped.summary.cameraPeakSpeed / Math.max(1e-9, flat.summary.cameraPeakSpeed);

    console.log(
      '[M01C3A-SHAPING]' +
        JSON.stringify({
          case: 'T-03b',
          pair: spec.pair,
          flatPeak: Number(flat.summary.cameraPeakSpeed.toFixed(2)),
          shapedPeak: Number(shaped.summary.cameraPeakSpeed.toFixed(2)),
          peakRatio: Number(peakRatio.toFixed(4)),
          relativeBudgetHolds: peakRatio <= 1 + 1e-6,
          note: '采样峰（peakSpeedOf/96）与逐帧峰的比较口径不同，F02 待 GREEN',
        }),
    );

    // 只要求这个比值是有限的实数：本用例的作用是把发现写进证据，不是判红。
    expect(Number.isFinite(peakRatio)).toBe(true);
    expect(peakRatio).toBeGreaterThan(0);
  });

  it('T-04 删掉映射会被识别：shaped 标志与 eased 偏离同时失效', () => {
    const { spec } = picked!;
    const shaped = traceLeg(plan(), spec.leg, { fps: 60, geometryPoints: 2, speedShaping: GAIN });

    // 这两条一起构成 M-01 的判别力：把 `buildSpeedProfile` 的返回值换成 null，
    // 第一条立刻红（账本报 shaped=false），第二条也红（eased 退回恒等映射）。
    const shapedFlags = shaped.legRuns.map((run) => run.shaped);
    const deviation = shaped.frames.reduce(
      (worst, frame) => Math.max(worst, Math.abs(frame.eased - positionProgress(null, frame.raw))),
      0,
    );

    expect(shapedFlags.some(Boolean)).toBe(true);
    expect(deviation).toBeGreaterThan(1e-3);
  });

  it('T-05 默认行为不受影响：speedShaping=0 与不传逐位相同', () => {
    const { spec } = picked!;
    const omitted = traceLeg(plan(), spec.leg, { fps: 60, geometryPoints: 2 });
    const zero = traceLeg(plan(), spec.leg, { fps: 60, geometryPoints: 2, speedShaping: 0 });

    const fingerprint = (trace: typeof omitted) => {
      const values: number[] = [];
      for (const frame of trace.frames) {
        values.push(
          frame.t,
          frame.raw,
          frame.position[0],
          frame.position[1],
          frame.position[2],
          frame.lookTarget[0],
          frame.lookTarget[1],
          frame.lookTarget[2],
        );
      }
      return signature(values);
    };

    expect(omitted.summary.plannedDuration).toBe(zero.summary.plannedDuration);
    expect(fingerprint(zero)).toBe(fingerprint(omitted));
    // 而且默认真的没开映射：产品的 18 个可调量一个都没动。
    expect(CAMERA_TUNING.speedShaping).toBe(0);

    console.log(
      '[M01C3A-SHAPING]' +
        JSON.stringify({
          case: 'T-05',
          pair: spec.pair,
          defaultShaping: CAMERA_TUNING.speedShaping,
          signature: fingerprint(zero),
          frames: zero.frames.length,
        }),
    );
  });
});
