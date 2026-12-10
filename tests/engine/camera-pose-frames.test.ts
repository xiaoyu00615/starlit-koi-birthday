import { describe, expect, it } from 'vitest';

import {
  classifyFramePair,
  frameSecondsOf,
  poseFramePairs,
  shouldMeasureFramePair,
  type PoseSample,
} from '../../scripts/m01c3-pose-frames.mjs';

/**
 * R1-08 / C00-4a：**浏览器边界帧分类**的判据。
 *
 * ## 事故形状
 *
 * `m01c3-browser-poses.mjs` 的连续性统计写的是：
 *
 * ```js
 * if (!prev.traveling || !next.traveling) continue;
 * ```
 *
 * 抵达那一帧 `traveling` 已经翻成 `false`，于是**跨进抵达的那一对帧被整对丢掉**。
 * 而抵达正是转角最大的地方（R1-04 之前实测一帧 101.99°）。这不是「少算一点」，
 * 是**把最该看的样本按状态字段过滤掉了**——分析器对自己要抓的东西失明。
 *
 * ## 判据
 *
 * 1. 五种边界（真实起飞 / 暂停 / 恢复 / 改道 / 最终抵达）都必须被**分类出来**；
 * 2. `arrival` 帧对必须进统计（`shouldMeasureFramePair === true`），
 *    哪怕 `nextTraveling === false`；
 * 3. 只有 `pause` 与 `rest` 不进统计；
 * 4. 抵达帧的时间步长取 `frameDelta`（`motionDelta` 已清零），预算不许退化成 0；
 * 5. 抵达真超预算时分析器必须报得出来（不是「不报」也不是「永远报」）。
 */

/** 绕 Y 轴转 `deg` 度的四元数（`quatAngleDeg` 的逆）。 */
function spin(deg: number): [number, number, number, number] {
  const half = (deg * Math.PI) / 360;
  return [0, Math.sin(half), 0, Math.cos(half)];
}

const IDENTITY = spin(0);
/** 与浏览器脚本同源的角速度上限（度/秒）。 */
const OMEGA_DEG = (1.66 * 180) / Math.PI;
const DT = 1 / 60;

const LEG_A = ['departure', 'encounter', 'rail'] as const;
const LEG_B = ['encounter', 'wish', 'rail'] as const;

interface SeqOptions {
  /** 抵达那一帧相对前一帧转了多少度。 */
  arrivalDeg: number;
  /** 抵达帧是否仍报 `traveling`（真实产品里是 `false`）。 */
  arrivalTraveling?: boolean;
}

/**
 * 一条「起飞 → 巡航 → 暂停 → 恢复 → 改道 → 巡航 → 抵达」的合成样本序列。
 *
 * 每一段都只造**必要**的帧数：暂停段至少 2 帧才能分类出两对 `pause`，
 * 抵达帧必须是**最后一帧**（分析器本来就是这么取末帧的）。
 */
function buildSequence(options: SeqOptions): PoseSample[] {
  const samples: PoseSample[] = [];
  const push = (sample: Partial<PoseSample>): void => {
    samples.push({
      position: [0, 0, 0],
      quaternion: IDENTITY,
      traveling: false,
      paused: false,
      leg: LEG_A,
      frameDelta: DT,
      motionDelta: 0,
      ...sample,
    } as PoseSample);
  };

  // 停靠位：两帧静止（呼吸导致 1e-4 的位移）——应判 `rest`，不进统计。
  push({ position: [0, 0, 0] });
  push({ position: [0, 0, 0.0001] });

  // 真实起飞：`traveling` 由 false 翻 true。
  push({ traveling: true, motionDelta: DT, position: [0, 0, 0.6], quaternion: spin(6) });

  // 巡航：每帧 0.6 u、2°。
  for (let index = 1; index <= 6; index += 1) {
    push({
      traveling: true,
      motionDelta: DT,
      position: [0, 0, 0.6 * (index + 1)],
      quaternion: spin(6 + 2 * index),
    });
  }

  // 暂停：三帧完全冻结（`motionDelta` 归零）。
  const frozenPosition: [number, number, number] = [0, 0, 0.6 * 8];
  const frozenQuaternion = spin(6 + 2 * 6);
  for (let index = 0; index < 3; index += 1) {
    push({
      traveling: false,
      paused: true,
      motionDelta: 0,
      position: frozenPosition,
      quaternion: frozenQuaternion,
    });
  }

  // 恢复（航段没变）。
  push({
    traveling: true,
    paused: false,
    motionDelta: DT,
    position: [0, 0, 0.6 * 9],
    quaternion: spin(18),
  });

  // 飞行中改道：航段身份变了。
  push({
    traveling: true,
    motionDelta: DT,
    leg: LEG_B,
    position: [0, 0, 0.6 * 10],
    quaternion: spin(20),
  });
  push({
    traveling: true,
    motionDelta: DT,
    leg: LEG_B,
    position: [0, 0, 0.6 * 11],
    quaternion: spin(22),
  });

  // 最终抵达：位置交付到终点，姿态再转 `arrivalDeg`，`traveling` 翻 false，
  // `motionDelta` 归零（这是产品的真实写法——不在飞了就不再有运动时间步）。
  const lastQuaternion = spin(22 + options.arrivalDeg);
  push({
    traveling: options.arrivalTraveling ?? false,
    motionDelta: 0,
    leg: LEG_B,
    position: [0, 0, 0.6 * 12],
    quaternion: lastQuaternion,
  });

  return samples;
}

describe('C00-4a 边界帧分类', () => {
  it('五种边界都被分类出来（起飞 / 暂停 / 恢复 / 改道 / 抵达）', () => {
    const scan = poseFramePairs(buildSequence({ arrivalDeg: 0.5 }), OMEGA_DEG);
    const roles = scan.roles;

    console.log('[C004A-ROLES]' + JSON.stringify({ roles, frames: scan.pairs.length }));

    expect(roles.takeoff).toBeGreaterThanOrEqual(1);
    expect(roles.pause).toBeGreaterThanOrEqual(1);
    expect(roles.resume).toBeGreaterThanOrEqual(1);
    expect(roles.redirect).toBeGreaterThanOrEqual(1);
    expect(roles.arrival).toBe(1);
    expect(roles.rest).toBeGreaterThanOrEqual(1);
    expect(roles.cruise).toBeGreaterThanOrEqual(1);
  });

  it('抵达帧对**必须**进统计：`traveling` 只用于分类，不许用于过滤', () => {
    const samples = buildSequence({ arrivalDeg: 0.5 });
    const scan = poseFramePairs(samples, OMEGA_DEG);
    const arrival = scan.pairs.find((pair) => pair.role === 'arrival')!;

    // 前提：抵达帧确实不在飞（否则这条用例证明不了过滤的事）。
    expect(arrival.nextTraveling).toBe(false);
    expect(arrival.last).toBe(true);
    console.log(
      '[C004A-ARRIVAL]' +
        JSON.stringify({
          role: arrival.role,
          nextTraveling: arrival.nextTraveling,
          measured: shouldMeasureFramePair(arrival),
          angleDeg: Number(arrival.angleDeg.toFixed(6)),
          deltaSeconds: Number(arrival.deltaSeconds.toFixed(6)),
          budgetDeg: Number(arrival.budgetDeg.toFixed(6)),
        }),
    );

    // 契约：分类成 `arrival` 之后，它照样进连续性统计。
    expect(shouldMeasureFramePair(arrival)).toBe(true);
    expect(scan.measured.some((pair) => pair.role === 'arrival')).toBe(true);
    // 抵达帧的转角与它前一帧的差就是 `arrivalDeg`——统计里不许被抹成 0。
    expect(arrival.angleDeg).toBeCloseTo(0.5, 6);
  });

  it('只排除暂停段与停靠位静止；两者的 `traveling` 一律为 false 也一样排除', () => {
    const scan = poseFramePairs(buildSequence({ arrivalDeg: 0.5 }), OMEGA_DEG);
    for (const pair of scan.pairs) {
      const expected = pair.role !== 'pause' && pair.role !== 'rest';
      expect(shouldMeasureFramePair(pair), `role=${pair.role}`).toBe(expected);
    }
    // 暂停段真的被排除了（否则「排除暂停」只是空话）。
    expect(scan.pairs.filter((pair) => pair.role === 'pause').length).toBeGreaterThanOrEqual(2);
    expect(scan.measured.filter((pair) => pair.role === 'pause')).toEqual([]);
  });

  it('抵达帧的时间步长退回 `frameDelta`（`motionDelta` 已清零），预算不退化成 0', () => {
    const samples = buildSequence({ arrivalDeg: 0.5 });
    const arrival = samples[samples.length - 1]!;

    expect(arrival.motionDelta).toBe(0);
    expect(frameSecondsOf(arrival)).toBeCloseTo(DT, 12);

    const scan = poseFramePairs(samples, OMEGA_DEG);
    const pair = scan.pairs.find((item) => item.role === 'arrival')!;
    expect(pair.deltaSeconds).toBeCloseTo(DT, 12);
    expect(pair.budgetDeg).toBeCloseTo(OMEGA_DEG * DT, 9);
    // 「预算 0 ⇒ 任何旋转都超预算」会让判据变成恒假红，这里必须不是那条路。
    expect(pair.budgetDeg).toBeGreaterThan(1);

    // 两个时间步都拿不到时才给 0（诚实：不知道就别编 1/60）。
    expect(frameSecondsOf({ position: [0, 0, 0], quaternion: IDENTITY })).toBe(0);
  });

  it('抵达真超预算时报得出来，预算内不误报（分析器不是恒报也不是不报）', () => {
    const good = poseFramePairs(buildSequence({ arrivalDeg: 0.5 }), OMEGA_DEG);
    const bad = poseFramePairs(buildSequence({ arrivalDeg: 12 }), OMEGA_DEG);

    const goodPair = good.measured.find((pair) => pair.role === 'arrival')!;
    const badPair = bad.measured.find((pair) => pair.role === 'arrival')!;

    console.log(
      '[C004A-CAPABILITY]' +
        JSON.stringify({
          withinBudget: { deg: Number(goodPair.angleDeg.toFixed(4)), ratio: Number(goodPair.ratio.toFixed(4)) },
          overBudget: { deg: Number(badPair.angleDeg.toFixed(4)), ratio: Number(badPair.ratio.toFixed(4)) },
        }),
    );

    expect(goodPair.ratio).toBeLessThan(1);
    expect(badPair.ratio).toBeGreaterThan(7);
  });

  it('旧写法（按 `traveling` 过滤）到底丢掉了多少转角——缺口必须可量化', () => {
    const samples = buildSequence({ arrivalDeg: 12 });
    const scan = poseFramePairs(samples, OMEGA_DEG);
    // 旧判据：`!prev.traveling || !next.traveling` 就丢掉。
    const legacy = scan.pairs.filter((pair) => pair.prevTraveling && pair.nextTraveling);
    const current = scan.measured;

    const maxLegacy = Math.max(0, ...legacy.map((pair) => pair.angleDeg));
    const maxCurrent = Math.max(0, ...current.map((pair) => pair.angleDeg));

    console.log(
      '[C004A-GAP]' +
        JSON.stringify({
          legacyCounted: legacy.length,
          currentCounted: current.length,
          legacyMaxDeg: Number(maxLegacy.toFixed(4)),
          currentMaxDeg: Number(maxCurrent.toFixed(4)),
        }),
    );

    // 旧写法连 12° 的抵达转角都看不到：它眼里的最大转角是巡航的 2°。
    expect(maxLegacy).toBeLessThan(3);
    expect(maxCurrent).toBeGreaterThan(11);
  });

  it('分类不看航段缺失：`leg === null` 不会被误判成改道', () => {
    const a: PoseSample = { position: [0, 0, 0], quaternion: IDENTITY, leg: null, traveling: true };
    const b: PoseSample = { position: [0, 0, 1], quaternion: spin(2), leg: null, traveling: true };
    expect(classifyFramePair(a, b)).toBe('cruise');
  });
});
