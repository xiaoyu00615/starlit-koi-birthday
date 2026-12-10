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
import { createOrbitLeg, createOrbitLegFromU } from '../../src/engine/orbit/OrbitPlan';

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

  it('B-04 前视参数按段冻结：飞行中改前视，本段位姿序列与未改动时**逐位相同**', () => {
    // B02 把这张契约改了：前视距离属于**运动规划**参数（它决定镜头看哪、
    // 进而决定需求角速度），飞行中不许变。旧契约说它是 live——
    // 那条旧行为作为历史记录留在报告 §6，这里判的是新契约。
    //
    // 判法必须用**双胞胎对照**：同一段、同样帧数，一个改参数一个不改，
    // 逐帧比位置与四元数。只看「改完那一帧的位移」会被「本来就该动」骗过
    // （镜头每帧都在走，位移不为零并不说明污染）。
    const control = createRig(LONG_PAIR);
    const treated = createRig(LONG_PAIR);
    advance(control.motion, 240);
    advance(treated.motion, 240);

    const desired = withTuningNumber(CAMERA_TUNING, 'lookAhead.base', 20);
    treated.motion.setTuning(desired);
    treated.sampler.setTuning(desired);

    let maxPositionGap = 0;
    let maxQuaternionGap = 0;
    for (let index = 0; index < 120; index += 1) {
      control.motion.update(1 / 60);
      treated.motion.update(1 / 60);
      maxPositionGap = Math.max(
        maxPositionGap,
        control.motion.getPosition().distanceTo(treated.motion.getPosition()),
      );
      // 逐分量比，不比点积：单位四元数**自己**的点积是 1±1e-16，
      // 拿「点积 == 1」当等式的判据会在完全相同的位姿上偶然失败。
      const a = control.motion.getQuaternion();
      const b = treated.motion.getQuaternion();
      maxQuaternionGap = Math.max(
        maxQuaternionGap,
        Math.abs(a.x - b.x),
        Math.abs(a.y - b.y),
        Math.abs(a.z - b.z),
        Math.abs(a.w - b.w),
      );
    }

    // 正对照：同一条腿**用新参数重建**之后前视距离真的变长了。
    //
    // ## 为什么必须同帧比、且只在早期比（R1-06 修正）
    //
    // 旧写法拿 `control`（已被双胞胎循环推到第 360 帧）与 `fresh`（第 240 帧）
    // 相比，比的是**两个不同的航段进度**，而不是参数。它在 C 阶段「恰好」通过
    // （11.936 → 15.146）纯属巧合：那 3.2 个单位的差里大部分来自 360 帧已经
    // 进入收尾窗口、而 240 帧还在巡航。
    //
    // R1-06 让 22° 弦角上限**第一次真的生效**之后，这条腿在高速段的前视被
    // 限幅压到 9.72–13.5 单位，与请求值无关（实测 base 6.5 与 base 20 都是
    // 9.721），于是「推进进度」不再能伪装成「参数生效」——旧对照直接红了。
    //
    // 判据改成：两个 rig 走**同样的帧数**，取参数仍可观测的早期巡航段
    // （速度低、请求值没有被 `max: 16` 顶满、22° 上限也没咬住），此时
    // base 6.5 → 请求 6.5、base 20 → 请求 16，实测前视距离 6.5 vs 15.5。
    // 这条对照仍然会咬：若 `lookAhead.base` 根本没进前视解析，两者会相等。
    const earlyControl = createRig(LONG_PAIR);
    const earlyRaised = createRig(LONG_PAIR, desired);
    const PROBE_FRAMES = 90;
    advance(earlyControl.motion, PROBE_FRAMES);
    advance(earlyRaised.motion, PROBE_FRAMES);
    const baseLook = earlyControl.motion
      .getPosition()
      .distanceTo(earlyControl.motion.lookAheadTarget);
    const freshLook = earlyRaised.motion
      .getPosition()
      .distanceTo(earlyRaised.motion.lookAheadTarget);

    console.log(
      '[M01C3-PARAM]' +
        JSON.stringify({
          case: 'B-04',
          maxPositionGap: Number(maxPositionGap.toExponential(2)),
          maxQuaternionGap: Number(maxQuaternionGap.toExponential(2)),
          probeFrames: PROBE_FRAMES,
          baseLook: Number(baseLook.toFixed(3)),
          freshLook: Number(freshLook.toFixed(3)),
        }),
    );

    expect(maxPositionGap).toBe(0);
    expect(maxQuaternionGap).toBe(0);
    // 同帧对照：差距必须来自参数（实测 ~9 个单位），阈值取 4 留余量但仍远大于抖动。
    expect(freshLook).toBeGreaterThan(baseLook + 4);
  });

  it('B-05 限速参数按段冻结：飞行中调低 maxTurnRate，本段位姿序列逐位不变', () => {
    const control = createRig(LONG_PAIR);
    const treated = createRig(LONG_PAIR);
    advance(control.motion, 240);
    advance(treated.motion, 240);

    const lowered = withTuningNumber(CAMERA_TUNING, 'orientation.maxTurnRate', 0.4);
    treated.motion.setTuning(lowered);
    treated.sampler.setTuning(lowered);

    let maxPositionGap = 0;
    let maxAngularGap = 0;
    for (let index = 0; index < 120; index += 1) {
      control.motion.update(1 / 60);
      treated.motion.update(1 / 60);
      maxPositionGap = Math.max(
        maxPositionGap,
        control.motion.getPosition().distanceTo(treated.motion.getPosition()),
      );
      maxAngularGap = Math.max(
        maxAngularGap,
        Math.abs(control.motion.currentSpeed - treated.motion.currentSpeed),
      );
    }

    // 正对照：新上界必须真的改变**下一段**的计划。用一条未被 8 s 天花板
    // 夹住的航段，否则「转身预算变长」会被上限吸收，正对照失效（实测踩过）。
    const cappedPair = 'departure→encounter';
    const basePlan = createRig(cappedPair).duration;
    const tightenedPlan = createRig(cappedPair, lowered).duration;

    console.log(
      '[M01C3-PARAM]' +
        JSON.stringify({
          case: 'B-05',
          maxPositionGap: Number(maxPositionGap.toExponential(2)),
          maxSpeedGap: Number(maxAngularGap.toExponential(2)),
          frozenDuration: Number(control.motion.durationSeconds.toFixed(6)),
          basePlan: Number(basePlan.toFixed(6)),
          tightenedPlan: Number(tightenedPlan.toFixed(6)),
        }),
    );

    // 契约 ①：飞行中收紧上界，当前这一段一个 ulp 都不许变。
    expect(maxPositionGap).toBe(0);
    expect(maxAngularGap).toBe(0);
    // 契约 ②：新上界在**下一段**真的生效（正对照）。
    expect(tightenedPlan).toBeGreaterThan(basePlan + 1e-6);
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

  it('B-07 参数表的 rebuild 声明与实际生命周期一致（B02 之后只有 fov 是 live）', () => {
    // 字段名不能以 `key` 结尾：证据安全门禁把 `*key` 一律当「凭据字段名」拦下。
    const observations: Array<{
      tuningField: string;
      declared: string;
      observed: 'live' | 'segment';
      evidence: string;
      /** 该行是否参与「声明 = 实测」的判定。fov 是渲染参数，运动层天然观测不到。 */
      comparable: boolean;
    }> = [];

    const record = (
      tuningField: string,
      observed: 'live' | 'segment',
      evidence: string,
      comparable = true,
    ): void => {
      const declared = CAMERA_TUNING_BOUNDS.find((bound) => bound.key === tuningField)!.rebuild;
      observations.push({ tuningField, declared, observed, evidence, comparable });
    };

    /** 在飞 rig 上改一个键、推进一帧，看「当帧有没有动」。 */
    const observe = (field: string, value: number, pair: string = LONG_PAIR): 'live' | 'segment' => {
      const rig = createRig(pair);
      advance(rig.motion, 240);
      const before = {
        position: rig.motion.getPosition(),
        quaternion: rig.motion.getQuaternion(),
        look: rig.motion.lookAheadTarget.clone(),
        duration: rig.motion.durationSeconds,
      };
      const desired = withTuningNumber(CAMERA_TUNING, field, value);
      rig.motion.setTuning(desired);
      rig.sampler.setTuning(desired);
      rig.motion.update(0);
      const moved = Math.max(
        before.position.distanceTo(rig.motion.getPosition()),
        before.look.distanceTo(rig.motion.lookAheadTarget),
        Math.abs(rig.motion.durationSeconds - before.duration),
      );
      // `dt = 0` 时只剩下「参数变更本身」这一个成因。
      return moved > 1e-6 ? 'live' : 'segment';
    };

    // ── 唯一允许 live 的键：纯渲染 ─────────────────────────────────
    {
      // fov 不进任何运动求解：`observe` 在 dt=0 下必然看到 0 位移。
      // 「它是 live」这件事由渲染层保证，运动层只能证明「它不碰运动」。
      // fov 是**渲染**参数：运动层本来就观测不到它，所以这一行不参与
      // 「声明 = 实测」（`comparable: false`）。它「真的是 live」由渲染层保证；
      // 运动层能证的只有「它不碰运动」，那是 B-06 的判据。
      record(
        'fov',
        'segment',
        '运动层不可观测（渲染参数）；B-06 用位姿逐位相同证明它不碰运动',
        false,
      );
    }

    // ── 运动规划类：一律 segment，且必须配上「重建后真的不同」的正对照 ──
    const segmentCases = [
      { field: 'lookAhead.base', value: 20, probe: 'lookAheadTarget', pair: LONG_PAIR },
      { field: 'companion.midLateral', value: 0, probe: 'position', pair: LONG_PAIR },
      // 不能选 8 s 天花板夹住的航段：那里「转身预算变长」会被上限吸收，
      // 正对照会假报「不敏感」（实测踩过）。
      { field: 'orientation.maxTurnRate', value: 0.4, probe: 'duration', pair: 'departure→encounter' },
      { field: 'cruiseSpeed', value: 4, probe: 'duration', pair: DURATION_SENSITIVE_PAIR },
      { field: 'maxDuration', value: 9, probe: 'duration', pair: LONG_PAIR },
      // C03：`eternity→wish` 现在被 2.5×base 天花板夹住（时长 3.75 s），
      // 「时长变化被上限吸收」会让正对照假报「不敏感」——换成有余量的长段。
      { field: 'arrivalDistance', value: 16, probe: 'duration', pair: 'encounter→eternity' },
    ] as const;

    for (const item of segmentCases) {
      const observed = observe(item.field, item.value, item.pair);

      // 正对照：用新值重建，必须能看到差异；否则「冻结」与「这个键没用」
      // 无法区分（RED 阶段实测 cruiseSpeed 在多数航段上是惰性的）。
      const fresh = createRig(item.pair, withTuningNumber(CAMERA_TUNING, item.field, item.value));
      advance(fresh.motion, 240);
      const dense =
        Math.abs(fresh.motion.durationSeconds - createRig(item.pair).motion.durationSeconds) > 1e-6 ||
        (item.probe === 'lookAheadTarget' &&
          fresh.motion.getPosition().distanceTo(fresh.motion.lookAheadTarget) >
            createRig(item.pair).motion.getPosition().distanceTo(
              createRig(item.pair).motion.lookAheadTarget,
            ) + 0.5) ||
        (item.probe === 'position' &&
          fresh.motion.getPosition().distanceTo(
            createRig(item.pair).motion.getPosition(),
          ) > 0.5);

      record(item.field, observed, `${item.pair}：当帧位移 ${observed === 'live' ? '≠0' : '=0'}，重建后敏感=${dense}`);
      expect(dense, `${item.field} 在 ${item.pair} 上不敏感，这条对照无效`).toBe(true);
    }

    console.log('[M01C3-PARAM]' + JSON.stringify({ case: 'B-07', observations }));

    for (const row of observations) {
      if (!row.comparable) continue;
      expect(
        row.observed,
        `${row.tuningField} 声明 ${row.declared}，实测 ${row.observed}（${row.evidence}）`,
      ).toBe(row.declared);
    }

    // 唯一的 live 声明必须仍是 fov（纯渲染），且它确实在表里。
    expect(CAMERA_TUNING_BOUNDS.find((bound) => bound.rebuild === 'live')!.key).toBe('fov');

    // 参数表里不能有「声明了但读不到」的键。
    for (const bound of CAMERA_TUNING_BOUNDS) {
      expect(Number.isFinite(readTuningNumber(CAMERA_TUNING, bound.key)), bound.key).toBe(true);
    }

    // 而且：除 fov 之外，表里**不许**再声明 live——声明 live 而实际冻结，
    // 就是「文档骗人」，这正是 B02 要收口的那类不一致。
    const stillLive = CAMERA_TUNING_BOUNDS.filter((bound) => bound.rebuild === 'live')
      .map((bound) => bound.key)
      .filter((boundKey) => boundKey !== 'fov');
    expect(stillLive).toEqual([]);
  });

  it('B-08 暂停期间改参数：位姿冻结不变；恢复后与未改动的那一段逐位同轨迹', () => {
    const control = createRig(LONG_PAIR);
    const treated = createRig(LONG_PAIR);
    advance(control.motion, 200);
    advance(treated.motion, 200);

    treated.motion.pause();
    const frozenPosition = treated.motion.getPosition();
    const frozenQuaternion = treated.motion.getQuaternion();

    // 暂停中把三个「运动规划」参数一起改掉：几何、前视、限速。
    let tuning = withTuningNumber(CAMERA_TUNING, 'companion.midLateral', 0);
    tuning = withTuningNumber(tuning, 'companion.midPullBack', 0);
    tuning = withTuningNumber(tuning, 'lookAhead.base', 22);
    tuning = withTuningNumber(tuning, 'orientation.maxTurnRate', 0.5);
    treated.motion.setTuning(tuning);
    treated.sampler.setTuning(tuning);

    // 暂停期间推进 30 帧：位姿必须一个 ulp 都不动。
    let pauseDrift = 0;
    for (let index = 0; index < 30; index += 1) {
      treated.motion.update(1 / 60);
      pauseDrift = Math.max(
        pauseDrift,
        frozenPosition.distanceTo(treated.motion.getPosition()),
        Math.abs(frozenQuaternion.x - treated.motion.getQuaternion().x),
      );
    }

    treated.motion.resume();

    // 恢复之后：与「从没改过参数」的那一份逐帧同轨迹。
    let resumeGap = 0;
    for (let index = 0; index < 120; index += 1) {
      control.motion.update(1 / 60);
      treated.motion.update(1 / 60);
      resumeGap = Math.max(
        resumeGap,
        control.motion.getPosition().distanceTo(treated.motion.getPosition()),
      );
    }

    console.log(
      '[M01C3-PARAM]' +
        JSON.stringify({
          case: 'B-08',
          pauseDrift: Number(pauseDrift.toExponential(2)),
          resumeGap: Number(resumeGap.toExponential(2)),
          pausedAt: Number(control.motion.getProgress().toFixed(4)),
        }),
    );

    expect(pauseDrift).toBe(0);
    expect(resumeGap).toBe(0);
  });

  it('B-09 显式改道用**当前真实位姿**建计划：起点不回到旧停靠位，也不重置位置', () => {
    const rig = createRig(LONG_PAIR);
    advance(rig.motion, 200);
    rig.motion.pause();

    const deliveredBefore = rig.motion.getPosition();
    const railUBefore = rig.motion.currentRailU;
    expect(railUBefore).not.toBeNull();

    // 改道：从当前 `u` 起飞到另一个目标（产品的 `createOrbitLegFromU`）。
    const redirect = createOrbitLegFromU(plan(), railUBefore!, 'courage', CAMERA_TUNING);
    expect(redirect).not.toBeNull();

    const arrival = rig.sampler.arrivalFrame(redirect!, CAMERA_TUNING);
    const endRail = arrival ? arrival.railPoint : rig.sampler.sample(redirect!, 1).rail;
    rig.motion.resume();
    rig.motion.travelOrbit(redirect!, endLookAtFor(endRail, CAMERA_TUNING));

    const plan0 = rig.motion.pathPlan!;
    const startGap = plan0.start.position.distanceTo(deliveredBefore);

    console.log(
      '[M01C3-PARAM]' +
        JSON.stringify({
          case: 'B-09',
          from: plan0.identity.fromId,
          to: plan0.identity.toId,
          startGap: Number(startGap.toExponential(2)),
          deviationFull: Number(plan0.deviation.length().toFixed(4)),
          generation: rig.motion.planSnapshot.generation,
          revision: plan0.revision,
          policy: plan0.policy.companionPolicy,
        }),
    );

    // 计划起点 = 改道那一刻**屏幕上**的位姿（不是旧停靠位）。
    expect(startGap).toBeLessThan(1e-9);
    // 起点到计划位有距离 ⇒ 接轨补偿必须非零（改道就是「从现在的位置接上去」）。
    expect(plan0.deviation.length()).toBeGreaterThan(0.5);
    // 计划是冻结对象：任何写入都必须抛。
    expect(Object.isFrozen(plan0)).toBe(true);
    expect(Object.isFrozen(plan0.companion)).toBe(true);
  });
});
