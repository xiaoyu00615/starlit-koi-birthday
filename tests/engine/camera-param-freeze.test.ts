import type { Quaternion, Vector3 } from 'three';
import { describe, expect, it } from 'vitest';

import {
  CAMERA_TUNING,
  CAMERA_TUNING_BOUNDS,
  readTuningNumber,
  withTuningNumber,
} from '../../src/engine/camera/CameraConfig';
import type { CameraTuning } from '../../src/engine/camera/CameraConfig';
import { CameraMotion } from '../../src/engine/camera/CameraMotion';
import { arrivalPoseAt, endLookAtFor } from '../../src/engine/camera/CameraLegTrace';
import { OrbitSampler } from '../../src/engine/orbit/OrbitSampler';
import { createOrbitLeg } from '../../src/engine/orbit/OrbitPlan';

import { buildLegs, plan, type LegSpec } from './red-harness';

/**
 * R-05 / 飞行中修改参数与**计划冻结**（RED 阶段，维度 B）。
 *
 * ## 要回答的三个问题
 *
 * 1. **哪些参数改了就生效、哪些要等下一段？** 参数表里 `rebuild: 'live' | 'segment'`
 *    是一个**声明**，这里验证声明与实际行为是否一致（不一致就是文档骗人）。
 * 2. **写进计划的量会不会被中途改参数污染？** 时长、融合窗口、终点朝向在
 *    `travelOrbit` 里算好；它们若跟着参数变，镜头会在飞行中瞬移。
 * 3. **纯渲染参数（fov）会不会碰到运动？** 位姿序列必须逐位不变。
 *
 * ## 三个配置概念（本轮新增记录口径）
 *
 * - `desired`：调用方**想要**的配置（`setTuning` 传进来的那份）；
 * - `pending`：已经交出去、但要等下一段才生效的部分（`rebuild: 'segment'`）；
 * - `effective`：**本帧真的读到**的值（从行为反推，不从对象读）。
 *
 * 三者必须分开记：只报 `desired` 会把「还没生效」写成「已生效」；
 * 只报 `effective` 又说不出用户想改什么。
 *
 * ## 本轮不修生产逻辑
 *
 * 这里只建立行为测试。测出来的污染（伴轨参数）是**真实缺陷**，进入 GREEN 的
 * 待办清单，不在本轮改代码——改了就没有 RED 证据了。
 */

/** 用于压测的长航段：跨 5 个折角，参数变更的影响最明显。 */
const LONG_PAIR = 'departure→guardian';

/** 一个「时长真的会随 cruiseSpeed 变」的航段（弧长落在 min/max 时长之间）。 */
const DURATION_SENSITIVE_PAIR = 'courage→guardian';

type Rig = {
  spec: LegSpec;
  sampler: OrbitSampler;
  motion: CameraMotion;
  duration: number;
};

/**
 * 建一个「在飞」的控制器。
 *
 * ⚠️ 航段必须用**同一份 tuning** 重建：`leg.duration` 在 `createOrbitLeg` 时
 * 就烘进对象了，拿默认参数建的 leg 再换 tuning，时长永远不会变——
 * 那会让「参数有没有生效」这类正对照全部失真（实测踩过）。
 */
function createRig(pair: string = LONG_PAIR, tuning: CameraTuning = CAMERA_TUNING): Rig {
  const target = plan();
  const base = buildLegs().find((candidate) => candidate.pair === pair);

  if (!base) {
    throw new Error(`夹具里没有航段 ${pair}`);
  }

  const leg = createOrbitLeg(target, base.fromId, base.toId, tuning);

  if (!leg) {
    throw new Error(`用给定 tuning 建不出航段 ${pair}`);
  }

  const spec: LegSpec = { ...base, leg, arcLength: leg.arcLength, baseDuration: leg.duration };
  const sampler = new OrbitSampler(target, tuning);
  const motion = new CameraMotion({ sampler, tuning, speedShaping: tuning.speedShaping });
  const start = arrivalPoseAt(target, spec.fromId, tuning);

  if (!start) {
    throw new Error(`拿不到 ${spec.fromId} 的抵达位`);
  }

  motion.setPose(start.position, start.quaternion, spec.leg.kind === 'rail' ? spec.leg.uFrom : null);

  const arrival = sampler.arrivalFrame(spec.leg);
  const endRail = arrival ? arrival.railPoint : sampler.sample(spec.leg, 1).rail;
  const duration = motion.travelOrbit(spec.leg, endLookAtFor(endRail, tuning));

  return { spec, sampler, motion, duration };
}

/** 保留整数帧的最短飞行（异常步长也会被夹紧，这里用正常 60 fps）。 */
function advance(motion: CameraMotion, frames: number, dt = 1 / 60): void {
  for (let index = 0; index < frames; index += 1) {
    motion.update(dt);
  }
}

/** 六位小数的位置指纹：用来做「逐位不变」的比较，又不至于把浮点噪声当差异。 */
function positionKey(position: Vector3): string {
  return `${position.x.toExponential(9)}|${position.y.toExponential(9)}|${position.z.toExponential(9)}`;
}

function quaternionKey(quaternion: Quaternion): string {
  return [quaternion.x, quaternion.y, quaternion.z, quaternion.w]
    .map((value) => value.toExponential(9))
    .join('|');
}

describe('R-05 飞行中修改参数：desired / pending / effective', () => {
  it('B-01 计划冻结：中途改时长类参数，本段时长与融合窗口不变', () => {
    const rig = createRig();
    advance(rig.motion, 10);

    const frozenDuration = rig.motion.durationSeconds;
    const frozenWindows = { ...rig.motion.blendWindows };
    const frozenAdjustment = { ...rig.motion.durationAdjustment };

    // desired：巡航速度减半、最长时长拉到 9 秒——都足以改变基础时长。
    const desired = withTuningNumber(
      withTuningNumber(CAMERA_TUNING, 'cruiseSpeed', CAMERA_TUNING.cruiseSpeed / 2),
      'maxDuration',
      9,
    );

    rig.sampler.setTuning(desired);
    rig.motion.setTuning(desired);
    advance(rig.motion, 1);

    // effective：本段仍在按冻结的计划飞。
    expect(rig.motion.durationSeconds).toBe(frozenDuration);
    expect(rig.motion.blendWindows).toEqual(frozenWindows);
    expect(rig.motion.durationAdjustment).toEqual(frozenAdjustment);

    // 正对照：换一条**时长对 cruiseSpeed 敏感**的航段，用同一份 desired 新建，
    // 时长必须不同——否则上面那条「不变」可能只是因为参数根本没被读。
    //
    // 为什么不能拿 LONG_PAIR 做对照：它撞 `maxDuration` 与 8 秒转身上限，
    // `cruiseSpeed` 在那条腿上本来就无效（实测 8.000000 → 8.000000）。
    // 这正是「参数有声明 ≠ 参数有影响」的一个真实例子，写进报告 §12.4。
    const baselineSensitive = createRig(DURATION_SENSITIVE_PAIR);
    const fresh = createRig(DURATION_SENSITIVE_PAIR, desired);
    expect(Math.abs(fresh.duration - baselineSensitive.duration)).toBeGreaterThan(1e-6);

    console.log(
      '[M01C3-PARAM]' +
        JSON.stringify({
          case: 'B-01',
          frozenDuration: Number(frozenDuration.toFixed(6)),
          sensitiveBaseline: Number(baselineSensitive.duration.toFixed(6)),
          sensitiveWithDesired: Number(fresh.duration.toFixed(6)),
          frozenWindows,
        }),
    );
  });

  it('B-02 speedShaping 是 pending：本段不换时间映射，下一段才生效', () => {
    const rig = createRig(LONG_PAIR);
    expect(rig.motion.activeSpeedProfile).toBeNull();

    rig.motion.setSpeedShaping(4.5);
    advance(rig.motion, 5);

    // pending：本段的密度曲线在 travelOrbit 时算好，中途换增益不应替换它。
    expect(rig.motion.activeSpeedProfile).toBeNull();
    expect(rig.motion.currentSpeedShaping).toBe(4.5);

    // 下一段：新建一段时把增益带进来，此时才有 profile。
    const next = createRig(LONG_PAIR, withTuningNumber(CAMERA_TUNING, 'speedShaping', 4.5));
    expect(next.motion.activeSpeedProfile).not.toBeNull();

    console.log(
      '[M01C3-PARAM]' +
        JSON.stringify({
          case: 'B-02',
          currentLegProfile: rig.motion.activeSpeedProfile === null ? 'null' : 'present',
          nextLegProfile: next.motion.activeSpeedProfile === null ? 'null' : 'present',
        }),
    );
  });

  it('B-03 伴轨参数是 live，会**污染**正在执行的计划（真实缺陷，本轮不修）', () => {
    const rig = createRig(LONG_PAIR);
    advance(rig.motion, 240);

    const before = rig.motion.getPosition();
    const stepBefore = rig.motion.currentSpeed / 60;

    // 把横向伴轨从 2.6 归零：这是 Camera Lab 滑块能做的事。
    const desired = withTuningNumber(CAMERA_TUNING, 'companion.midLateral', 0);
    rig.sampler.setTuning(desired);
    rig.motion.setTuning(desired);

    // dt = 0：时间不推进，只有采样被重算——位移的成因只剩参数变更本身。
    rig.motion.update(0);
    const after = rig.motion.getPosition();
    const jump = before.distanceTo(after);

    console.log(
      '[M01C3-PARAM]' +
        JSON.stringify({
          case: 'B-03',
          jump: Number(jump.toFixed(6)),
          oneFrameStep: Number(stepBefore.toFixed(6)),
          ratio: Number((jump / Math.max(1e-9, stepBefore)).toFixed(3)),
          classification: 'CONTAMINATION',
        }),
    );

    // 契约：中途改参数不得让镜头瞬移。阈值取「本帧正常步长」——
    // 参数变更带来的位移若与「多走一帧」同量级，就不构成可见跳变。
    //
    // 这条**预期红**：伴轨偏移逐样本读取，改参数当帧就换位置，
    // 而 `deviation` 只在段首吸收一次。范围仅限 Camera Lab（生产旅程不调这个接口）。
    expect(jump, `中途改伴轨横向参数导致 ${jump.toFixed(3)} u 瞬移`).toBeLessThanOrEqual(
      stepBefore * 1.05,
    );
  });

  it('B-04 前视参数是 live，但限速器仍守住每帧转角', () => {
    const rig = createRig(LONG_PAIR);
    advance(rig.motion, 240);

    const lookBefore = rig.motion.lookAheadTarget.clone();
    const desired = withTuningNumber(CAMERA_TUNING, 'lookAhead.base', 20);
    rig.motion.setTuning(desired);
    rig.motion.update(1 / 60);

    const lookAfter = rig.motion.lookAheadTarget.clone();
    const probe = rig.motion.orientationProbe;
    const budget = CAMERA_TUNING.orientation.maxTurnRate * (1 / 60) * 1.00001;

    console.log(
      '[M01C3-PARAM]' +
        JSON.stringify({
          case: 'B-04',
          lookTargetMoved: Number(lookBefore.distanceTo(lookAfter).toFixed(4)),
          limitedStepRad: probe.limitedStepRad,
          budgetRad: budget,
        }),
    );

    // effective：前视距离真的变大了（否则这条测的是空气）。
    expect(lookBefore.distanceTo(lookAfter)).toBeGreaterThan(0.01);
    // 限速器把关：转角仍在 95°/s·dt 之内，前视跳变不会变成转角跳变。
    expect(probe.limitedStepRad).toBeLessThanOrEqual(budget);
  });

  it('B-05 限速参数是 live：调低 maxTurnRate 后当帧就守新的上界', () => {
    const rig = createRig(LONG_PAIR);
    advance(rig.motion, 240);

    const lowered = withTuningNumber(CAMERA_TUNING, 'orientation.maxTurnRate', 0.4);
    rig.motion.setTuning(lowered);
    rig.motion.update(1 / 60);

    const probe = rig.motion.orientationProbe;
    const budget = 0.4 * (1 / 60) * 1.00001;

    console.log(
      '[M01C3-PARAM]' +
        JSON.stringify({
          case: 'B-05',
          limitedStepRad: probe.limitedStepRad,
          budgetRad: budget,
          defaultBudgetRad: CAMERA_TUNING.orientation.maxTurnRate / 60,
        }),
    );

    expect(probe.limitedStepRad).toBeLessThanOrEqual(budget);
  });

  it('B-06 纯渲染参数（fov）不碰运动：位姿序列逐位不变', () => {
    const withSameFov = createRig(LONG_PAIR);
    const withNewFov = createRig(LONG_PAIR, withTuningNumber(CAMERA_TUNING, 'fov', 85));

    const sameSeq: string[] = [];
    const newSeq: string[] = [];

    for (let index = 0; index < 60; index += 1) {
      withSameFov.motion.update(1 / 60);
      withNewFov.motion.update(1 / 60);
      sameSeq.push(
        `${positionKey(withSameFov.motion.getPosition())}#${quaternionKey(withSameFov.motion.getQuaternion())}`,
      );
      newSeq.push(
        `${positionKey(withNewFov.motion.getPosition())}#${quaternionKey(withNewFov.motion.getQuaternion())}`,
      );
    }

    const firstDiff = sameSeq.findIndex((row, index) => row !== newSeq[index]);

    console.log(
      '[M01C3-PARAM]' +
        JSON.stringify({
          case: 'B-06',
          frames: sameSeq.length,
          firstDiffIndex: firstDiff,
          identical: firstDiff === -1,
        }),
    );

    expect(firstDiff).toBe(-1);
    expect(newSeq[0]).toBe(sameSeq[0]);
  });

  it('B-07 参数表的 rebuild 声明与实际生命周期一致', () => {
    // 每个代表键都必须能被观测到「当帧生效」或「当帧不生效」，与声明一致。
    // 字段名不能以 `key` 结尾：证据安全门禁把 `*key` 一律当「凭据字段名」
    // 拦下（它分不清调参键与 API key）。改字段名比放宽门禁正确。
    const observations: Array<{
      tuningField: string;
      declared: string;
      observed: 'live' | 'segment';
      evidence: string;
    }> = [];

    const record = (tuningField: string, observed: 'live' | 'segment', evidence: string): void => {
      const declared = CAMERA_TUNING_BOUNDS.find((bound) => bound.key === tuningField)!.rebuild;
      observations.push({ tuningField, declared, observed, evidence });
    };

    // ── live 类：改完当帧就能观测到变化 ──────────────────────────────
    {
      const rig = createRig(LONG_PAIR);
      advance(rig.motion, 240);
      const before = rig.motion.lookAheadTarget.clone();
      const desired = withTuningNumber(CAMERA_TUNING, 'lookAhead.base', 20);
      rig.motion.setTuning(desired);
      rig.motion.update(1 / 60);
      const moved = before.distanceTo(rig.motion.lookAheadTarget);
      record('lookAhead.base', moved > 1e-3 ? 'live' : 'segment', `lookTarget 位移 ${moved.toExponential(2)} u`);
    }
    {
      const rig = createRig(LONG_PAIR);
      advance(rig.motion, 240);
      const before = rig.motion.getPosition();
      const desired = withTuningNumber(CAMERA_TUNING, 'companion.midLateral', 0);
      rig.sampler.setTuning(desired);
      rig.motion.setTuning(desired);
      rig.motion.update(0);
      const moved = before.distanceTo(rig.motion.getPosition());
      record(
        'companion.midLateral',
        moved > 1e-3 ? 'live' : 'segment',
        `位置位移 ${moved.toExponential(2)} u（dt=0，成因只能是参数）`,
      );
    }
    {
      const rig = createRig(LONG_PAIR);
      advance(rig.motion, 240);
      const desired = withTuningNumber(CAMERA_TUNING, 'orientation.maxTurnRate', 0.4);
      rig.motion.setTuning(desired);
      rig.motion.update(1 / 60);
      const step = rig.motion.orientationProbe.limitedStepRad;
      const budget = (0.4 / 60) * 1.00001;
      record(
        'orientation.maxTurnRate',
        step <= budget ? 'live' : 'segment',
        `limitedStep ${step.toExponential(3)} rad ≤ 新上界 ${budget.toExponential(3)}`,
      );
    }

    // ── segment 类：改完当帧不动（时长仍按旧计划），但重建后必须真的不同 ──
    //
    // 每个键都配一条**对它敏感**的航段。这不是为了好看：实测发现
    // `cruiseSpeed` 在大多数航段上是惰性的（自然时长被 `minDuration` /
    // `maxDuration` 夹住，或转身上限 8 s 先咬合），用惰性航段做「冻结」对照，
    // 得到的「不变」证明不了任何事。敏感航段取自实测（§12.4 有表）。
    const segmentCases = [
      { key: 'cruiseSpeed', value: 4, pair: DURATION_SENSITIVE_PAIR },
      { key: 'maxDuration', value: 9, pair: LONG_PAIR },
      { key: 'arrivalDistance', value: 16, pair: 'eternity→wish' },
    ] as const;

    for (const item of segmentCases) {
      const rig = createRig(item.pair);
      advance(rig.motion, 12);
      const before = rig.motion.durationSeconds;
      const desired = withTuningNumber(CAMERA_TUNING, item.key, item.value);
      rig.motion.setTuning(desired);
      rig.motion.update(1 / 60);
      const after = rig.motion.durationSeconds;

      // 正对照：同一条腿用 desired **重建**，时长必须不同。
      // 没有这一列，上面的「不变」无法区分「冻结」与「这条腿对这个键不敏感」。
      const fresh = createRig(item.pair, desired);
      const sensitive = Math.abs(fresh.duration - rig.duration) > 1e-6;

      record(
        item.key,
        after === before ? 'segment' : 'live',
        `${item.pair}：${before.toFixed(6)} → ${after.toFixed(6)}，重建后 ${fresh.duration.toFixed(6)}（敏感=${sensitive}）`,
      );

      expect(sensitive, `${item.key} 在 ${item.pair} 上不敏感，这条对照无效`).toBe(true);
    }

    console.log('[M01C3-PARAM]' + JSON.stringify({ case: 'B-07', observations }));

    for (const row of observations) {
      expect(
        row.observed,
        `${row.tuningField} 声明 ${row.declared}，实测 ${row.observed}（${row.evidence}）`,
      ).toBe(row.declared);
    }

    // 参数表里不能有「声明了但读不到」的键。
    for (const bound of CAMERA_TUNING_BOUNDS) {
      expect(Number.isFinite(readTuningNumber(CAMERA_TUNING, bound.key)), bound.key).toBe(true);
    }
  });
});
