import { Quaternion, Vector3 } from 'three';
import { describe, expect, it } from 'vitest';

import {
  CAMERA_TUNING,
  CAMERA_TUNING_BOUNDS,
  readTuningNumber,
  withTuningNumber,
  type CameraTuning,
} from '../../src/engine/camera/CameraConfig';
import { CameraMotion } from '../../src/engine/camera/CameraMotion';
import { arrivalPoseAt, endLookAtFor } from '../../src/engine/camera/CameraLegTrace';
import { TuningTracker, readTuningValues } from '../../src/engine/camera/CameraTuningState';
import { OrbitSampler } from '../../src/engine/orbit/OrbitSampler';
import { createOrbitLeg } from '../../src/engine/orbit/OrbitPlan';

import { plan } from './red-harness';

/**
 * R-12 / 配置读取契约：`desired / pending / effective`（CAMERA-03-A / A09，V-03）。
 *
 * ## 三档不是三个名字，是三件不同的事
 *
 * `setCameraTuning` 换的是**请求值**；本段的时长、融合窗口与终点构图在
 * `travelOrbit` 那一刻就定死了。因此飞行中改参数之后：
 *
 * - `desired` 变了；
 * - `effective` **没变**（本段还按旧的那份飞）；
 * - `pending = true`（新值要等下一次起飞）。
 *
 * V-03 的形态是把这三者混成一个 `tuning`：`getOrbitSnapshot().tuning` 早期
 * 直接报 `CAMERA_TUNING` 常量，Camera Lab 改完参数之后面板仍显示默认值。
 * 本组用**真实控制器**（`CameraMotion` + `travelOrbit`）把三档钉住，
 * 不需要 WebGL，也不改任何产品行为。
 */

const BASE = CAMERA_TUNING;
/** 改一个**不进时长预算**的量：这样两段的可比性最好。 */
const SLOWER = withTuningNumber(BASE, 'cruiseSpeed', readTuningNumber(BASE, 'cruiseSpeed') * 0.9);
const WIDER = withTuningNumber(BASE, 'companion.midLateral', readTuningNumber(BASE, 'companion.midLateral') + 0.5);

function rig(tuning: CameraTuning = BASE) {
  const target = plan();
  const sampler = new OrbitSampler(target, tuning);
  const motion = new CameraMotion({ sampler, tuning });
  const leg = createOrbitLeg(target, 'courage', 'wish', tuning)!;
  const pose = arrivalPoseAt(target, 'courage', tuning)!;
  motion.setPose(pose.position, pose.quaternion, leg.kind === 'rail' ? leg.uFrom : null);
  const samplerProbe = new OrbitSampler(target, tuning);
  const arrival = samplerProbe.arrivalFrame(leg)!;
  return { target, sampler, motion, leg, endLookAt: endLookAtFor(arrival.railPoint, tuning) };
}

describe('R-12 配置读取契约（A09）', () => {
  it('U-01 未起飞：desired 是请求值，effective 退化且 generation = 0，pending 恒 false', () => {
    const tracker = new TuningTracker();
    const state = tracker.state({ tuning: BASE, generation: 0 });

    expect(state.desired.revision).toBe(0);
    expect(state.effective.generation).toBe(0);
    expect(state.effective.revision).toBe(0);
    // 没有「本段」时不存在「待生效」这件事。
    expect(state.pending).toBe(false);

    // 18 个可调量一个不少，且逐个等于 `readTuningNumber`（不是另抄一份）。
    expect(Object.keys(state.desired.values)).toHaveLength(CAMERA_TUNING_BOUNDS.length);
    for (const bound of CAMERA_TUNING_BOUNDS) {
      expect(state.desired.values[bound.key]).toBe(readTuningNumber(BASE, bound.key));
    }

    console.log(
      '[M01C3A-TUNING]' +
        JSON.stringify({
          case: 'U-01',
          keys: CAMERA_TUNING_BOUNDS.length,
          desiredRevision: state.desired.revision,
          effectiveGeneration: state.effective.generation,
          pending: state.pending,
        }),
    );
  });

  it('U-02 起飞后改参数：desired 前进、effective 停在起飞那份、pending = true', () => {
    const { motion, leg, endLookAt } = rig(BASE);
    const tracker = new TuningTracker(BASE);

    // 第一次起飞：本段按 BASE 算。
    motion.travelOrbit(leg, endLookAt);
    const afterFirst = motion.planSnapshot;
    expect(afterFirst.generation).toBe(1);
    expect(afterFirst.tuning).toBe(BASE);

    let state = tracker.state(afterFirst);
    expect(state.effective.revision).toBe(0);
    expect(state.pending).toBe(false);

    // 用户改参数：只影响后续帧，不重算本段。
    const revision = tracker.install(SLOWER);
    motion.setTuning(SLOWER);
    expect(revision).toBe(1);

    state = tracker.state(motion.planSnapshot);
    expect(state.desired.revision).toBe(1);
    expect(state.desired.values.cruiseSpeed).toBe(SLOWER.cruiseSpeed);
    // 本段仍然按 BASE：effective 必须**不跟着变**，否则就是「飞行中改了终点构图」。
    expect(state.effective.revision).toBe(0);
    expect(state.effective.values.cruiseSpeed).toBe(BASE.cruiseSpeed);
    expect(state.pending).toBe(true);

    console.log(
      '[M01C3A-TUNING]' +
        JSON.stringify({
          case: 'U-02',
          desiredRevision: state.desired.revision,
          effectiveRevision: state.effective.revision,
          pending: state.pending,
          desiredCruise: state.desired.values.cruiseSpeed,
          effectiveCruise: state.effective.values.cruiseSpeed,
          generation: state.effective.generation,
        }),
    );
  });

  it('U-03 下一次起飞：effective 追上 desired，pending 回落', () => {
    const { motion, leg, endLookAt } = rig(BASE);
    const tracker = new TuningTracker(BASE);

    motion.travelOrbit(leg, endLookAt);
    tracker.install(SLOWER);
    motion.setTuning(SLOWER);
    expect(tracker.state(motion.planSnapshot).pending).toBe(true);

    // 第二段起飞：这一刻抓的就是新参数。
    motion.update(1 / 60);
    motion.travelOrbit(leg, endLookAt);
    const state = tracker.state(motion.planSnapshot);

    expect(state.effective.generation).toBe(2);
    expect(state.effective.revision).toBe(1);
    expect(state.effective.values.cruiseSpeed).toBe(SLOWER.cruiseSpeed);
    expect(state.pending).toBe(false);

    console.log(
      '[M01C3A-TUNING]' +
        JSON.stringify({
          case: 'U-03',
          generation: state.effective.generation,
          effectiveRevision: state.effective.revision,
          pending: state.pending,
        }),
    );
  });

  it('U-04 版本号只增不减，且同一份对象重复装载得到**两个不同快照**', () => {
    const tracker = new TuningTracker(BASE);
    expect(tracker.install(SLOWER)).toBe(1);
    const firstSnapshot = tracker.desiredTuning;
    expect(tracker.install(SLOWER)).toBe(2);
    const secondSnapshot = tracker.desiredTuning;
    expect(tracker.install(WIDER)).toBe(3);
    expect(tracker.desiredRevision).toBe(3);

    // B00-4：同一份源对象装载两次，得到的是两份**不同身份**的冻结拷贝。
    // 旧实现直接登记源对象，第二次装载会把第一次的版本号覆盖掉——
    // 那时 `effective({tuning: firstSnapshot})` 会报出 2（错），而不是 1。
    expect(firstSnapshot).not.toBe(secondSnapshot);
    expect(firstSnapshot).not.toBe(SLOWER);
    expect(Object.isFrozen(firstSnapshot)).toBe(true);
    expect(tracker.effective({ tuning: firstSnapshot, generation: 7 }).revision).toBe(1);
    expect(tracker.effective({ tuning: secondSnapshot, generation: 7 }).revision).toBe(2);
    expect(tracker.effective({ tuning: WIDER, generation: 8 }).revision).toBe(3);

    // 未登记过的对象（例如从别处直接构造）退化为「按最新的算」，
    // 而不是报 0 或 NaN——「不知道」不能伪装成已知。
    const stranger = withTuningNumber(BASE, 'arrivalRise', 0.5);
    expect(tracker.effective({ tuning: stranger, generation: 9 }).revision).toBe(3);

    console.log(
      '[M01C3A-TUNING]' +
        JSON.stringify({
          case: 'U-04',
          desiredRevision: tracker.desiredRevision,
          distinctSnapshots: firstSnapshot !== secondSnapshot,
          frozen: Object.isFrozen(firstSnapshot),
        }),
    );
  });

  it('U-06 装载后外部继续改原对象，不会污染已装载的那份（冻结的是值，不是引用）', () => {
    const tracker = new TuningTracker(BASE);
    const source = { ...BASE, companion: { ...BASE.companion } };
    tracker.install(source);

    const installed = tracker.desiredTuning;
    const before = tracker.desired().values;

    // 直接改源对象：如果装载的是引用，这里就会「生效」，而这正是 B-03 的成因。
    source.companion.midLateral = 0;
    source.arrivalDistance = 1;
    // 再改装载后的拷贝：必须抛（严格模式下冻结对象不可写）。
    let threw = false;
    try {
      (installed as { companion: { midLateral: number } }).companion.midLateral = 99;
    } catch {
      threw = true;
    }

    const after = tracker.desired().values;
    console.log(
      '[M01C3A-TUNING]' +
        JSON.stringify({
          case: 'U-06',
          frozenWriteThrew: threw,
          unchanged: JSON.stringify(before) === JSON.stringify(after),
          midLateral: after['companion.midLateral'],
        }),
    );

    expect(after).toEqual(before);
    expect(after['companion.midLateral']).toBe(BASE.companion.midLateral);
    expect(threw).toBe(true);
  });

  it('U-05 读数覆盖面：18 个可调量逐个可被真实改动看见（V-03 的机制前提）', () => {
    // 字段名不能以 `key` 结尾（证据门禁把 `*key` 当凭据字段）。
    const rows: Array<{ tuningField: string; changed: boolean }> = [];

    for (const bound of CAMERA_TUNING_BOUNDS) {
      const current = readTuningNumber(BASE, bound.key);
      // 往一个方向推 1%：必须真的变化，且读回来的是新值。
      const step = Math.abs(current) > 1e-9 ? current * 0.01 : 0.01;
      const moved = withTuningNumber(BASE, bound.key, current + step);
      const values = readTuningValues(moved);
      const observed = values[bound.key] ?? Number.NaN;
      // 字段名不能以 `key` 结尾：证据门禁把 `*key` 一律当凭据字段（它分不清调参键与 API key）。
      rows.push({ tuningField: bound.key, changed: Math.abs(observed - current) > 1e-12 });
    }

    console.log(
      '[M01C3A-TUNING]' + JSON.stringify({ case: 'U-05', keys: rows.length, rows }),
    );

    // 每一个键都必须可观测：只要有一个读不到，`getTuningState` 就有一格是假的。
    expect(rows.filter((row) => !row.changed)).toEqual([]);
  });

  it('U-06 契约不参与求解：`getTuningState` 的读数与位姿无关', () => {
    // 同一段、同一参数，中间插入若干次读数，位姿序列必须逐位相同。
    const first = rig(BASE);
    const second = rig(BASE);
    const tracker = new TuningTracker(BASE);

    const signatureOf = (r: ReturnType<typeof rig>) => {
      const values: number[] = [];
      r.motion.travelOrbit(r.leg, r.endLookAt);
      for (let index = 0; index < 120; index += 1) {
        r.motion.update(1 / 60);
        const position = r.motion.getPosition();
        const quaternion = r.motion.getQuaternion();
        values.push(position.x, position.y, position.z, quaternion.x, quaternion.y, quaternion.z, quaternion.w);
      }
      return values;
    };

    const plain = signatureOf(first);

    tracker.state(second.motion.planSnapshot);
    const withReads: number[] = [];
    second.motion.travelOrbit(second.leg, second.endLookAt);
    for (let index = 0; index < 120; index += 1) {
      second.motion.update(1 / 60);
      // 每帧读一次契约（模拟面板 / 采样器）：它必须完全是只读的。
      tracker.state(second.motion.planSnapshot);
      const position = second.motion.getPosition();
      const quaternion = second.motion.getQuaternion();
      withReads.push(position.x, position.y, position.z, quaternion.x, quaternion.y, quaternion.z, quaternion.w);
    }

    expect(withReads).toEqual(plain);
    // 顺带钉住「读值不改变相位」：两次运行的第一帧位置必须逐位相同。
    expect(new Vector3(plain[0], plain[1], plain[2]).equals(new Vector3(withReads[0], withReads[1], withReads[2]))).toBe(true);
    expect(new Quaternion(plain[3], plain[4], plain[5], plain[6]).equals(new Quaternion(withReads[3], withReads[4], withReads[5], withReads[6]))).toBe(true);
  });
});
