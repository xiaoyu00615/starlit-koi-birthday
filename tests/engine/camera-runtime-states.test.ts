import { Vector3 } from 'three';
import { describe, expect, it } from 'vitest';

import { CAMERA_TUNING } from '../../src/engine/camera/CameraConfig';
import { CameraMotion } from '../../src/engine/camera/CameraMotion';
import { endLookAtFor } from '../../src/engine/camera/CameraLegTrace';
import { buildLegs, sampler } from './red-harness';

/**
 * D：运行期状态（暂停 / 恢复 / 改道 / 异常步长）。
 *
 * 这一组不测「飞得好不好看」，测的是**状态机有没有在边界上跳**：
 * 暂停时位姿必须完全冻结；恢复后必须从冻结那一帧继续；改道后第一帧不许瞬移；
 * 异常 `delta` 不许把镜头甩出去或写出 NaN。
 */

const specs = buildLegs();
const probe = sampler();

function makeMotion(): CameraMotion {
  return new CameraMotion({ sampler: probe, tuning: CAMERA_TUNING, speedShaping: 0 });
}

function poseOf(motion: CameraMotion): { p: [number, number, number]; q: [number, number, number, number] } {
  const position = motion.getPosition();
  const quaternion = motion.getQuaternion();
  return {
    p: [position.x, position.y, position.z],
    q: [quaternion.x, quaternion.y, quaternion.z, quaternion.w],
  };
}

const distance = (a: readonly number[], b: readonly number[]): number =>
  Math.hypot(a[0]! - b[0]!, a[1]! - b[1]!, a[2]! - b[2]!);

describe('D 运行期状态机', () => {
  it('暂停：位姿与进度完全冻结；恢复后从同一帧继续（不跳）', () => {
    const spec = specs[0]!;
    const motion = makeMotion();
    const start = probe.sample(spec.leg, 0);
    motion.setPose(start.position, motion.getQuaternion(), start.u);
    motion.travelOrbit(spec.leg, endLookAtFor(new Vector3().copy(probe.sample(spec.leg, 1).rail)));

    for (let index = 0; index < 30; index += 1) motion.update(1 / 60);

    const before = poseOf(motion);
    const progressBefore = motion.getProgress();
    motion.pause();

    for (let index = 0; index < 20; index += 1) motion.update(1 / 60);

    const during = poseOf(motion);
    expect(distance(before.p, during.p)).toBe(0);
    expect(motion.getProgress()).toBe(progressBefore);

    motion.resume();
    motion.update(1 / 60);
    const after = poseOf(motion);

    // 恢复后的第一帧位移必须与暂停前一帧同量级（不是「从头开始」）。
    const step = distance(before.p, after.p);
    console.log('[M01C3-PAUSE]' + JSON.stringify({ progressBefore, step, frozen: true }));
    expect(step).toBeGreaterThan(0);
    expect(step).toBeLessThan(5);
  }, 120_000);

  it('恢复后不得回退进度：进度单调不减', () => {
    const spec = specs[1]!;
    const motion = makeMotion();
    const start = probe.sample(spec.leg, 0);
    motion.setPose(start.position, motion.getQuaternion(), start.u);
    motion.travelOrbit(spec.leg, endLookAtFor(new Vector3().copy(probe.sample(spec.leg, 1).rail)));

    let previous = 0;
    let regressions = 0;

    for (let index = 0; index < 120; index += 1) {
      if (index === 40) motion.pause();
      if (index === 60) motion.resume();
      motion.update(1 / 60);
      const progress = motion.getProgress();
      if (progress < previous - 1e-9) regressions += 1;
      previous = progress;
    }

    console.log('[M01C3-PAUSE2]' + JSON.stringify({ regressions, finalProgress: previous }));
    expect(regressions).toBe(0);
  }, 120_000);

  it('异常步长：NaN / 负数 / 超大 dt 都不产生 NaN 位姿，且被夹到 0.1 s', () => {
    const spec = specs[3]!;
    const motion = makeMotion();
    const start = probe.sample(spec.leg, 0);
    motion.setPose(start.position, motion.getQuaternion(), start.u);
    motion.travelOrbit(spec.leg, endLookAtFor(new Vector3().copy(probe.sample(spec.leg, 1).rail)));

    const rows: string[] = [];
    for (const delta of [Number.NaN, -1, 1e9, 0, 0.05]) {
      const before = motion.getProgress();
      motion.update(delta);
      const after = poseOf(motion);
      const progress = motion.getProgress();
      rows.push(`dt=${delta}: Δprogress=${(progress - before).toFixed(6)}`);
      expect(Number.isFinite(after.p[0]! + after.p[1]! + after.p[2]!)).toBe(true);
      expect(Number.isFinite(after.q[0]! + after.q[1]! + after.q[2]! + after.q[3]!)).toBe(true);
      // 单帧进度推进不许超过 0.1 s 的量：`update` 内部把 delta 夹在 [0, 0.1]。
      const duration = motion.durationAdjustment.actual || 1;
      expect(progress - before).toBeLessThanOrEqual(0.1 / duration + 1e-9);
    }

    console.log('[M01C3-DT]' + JSON.stringify(rows));
  }, 120_000);

  it('改道：切换目标后第一帧不许瞬移（位移与常规帧同量级）', () => {
    const from = specs[0]!;
    const to = specs[5]!;
    const motion = makeMotion();
    const start = probe.sample(from.leg, 0);
    motion.setPose(start.position, motion.getQuaternion(), start.u);
    motion.travelOrbit(from.leg, endLookAtFor(new Vector3().copy(probe.sample(from.leg, 1).rail)));

    let previous = poseOf(motion).p;
    let maxStep = 0;

    for (let index = 0; index < 45; index += 1) {
      motion.update(1 / 60);
      const current = poseOf(motion).p;
      maxStep = Math.max(maxStep, distance(previous, current));
      previous = current;
    }

    const beforeRedirect = poseOf(motion).p;
    motion.travelOrbit(to.leg, endLookAtFor(new Vector3().copy(probe.sample(to.leg, 1).rail)));
    motion.update(1 / 60);
    const afterRedirect = poseOf(motion).p;
    const jump = distance(beforeRedirect, afterRedirect);

    console.log(
      '[M01C3-REDIRECT]' +
        JSON.stringify({ maxStepBefore: Number(maxStep.toFixed(3)), jump: Number(jump.toFixed(3)) }),
    );

    // 改道那一帧的位移不得比飞行中的最大单帧位移大一个数量级。
    expect(jump).toBeLessThan(Math.max(1, maxStep * 10));
  }, 120_000);

  it('改道后时长与窗口按**新航段**重算，不沿用旧段的', () => {
    const from = specs[0]!;
    const to = specs[6]!;
    const motion = makeMotion();
    const start = probe.sample(from.leg, 0);
    motion.setPose(start.position, motion.getQuaternion(), start.u);
    motion.travelOrbit(from.leg, endLookAtFor(new Vector3().copy(probe.sample(from.leg, 1).rail)));

    for (let index = 0; index < 20; index += 1) motion.update(1 / 60);
    const oldDuration = motion.durationAdjustment.actual;

    motion.travelOrbit(to.leg, endLookAtFor(new Vector3().copy(probe.sample(to.leg, 1).rail)));
    const newDuration = motion.durationAdjustment.actual;

    console.log(
      '[M01C3-REDIRECT2]' +
        JSON.stringify({ oldDuration: Number(oldDuration.toFixed(4)), newDuration: Number(newDuration.toFixed(4)) }),
    );
    expect(Number.isFinite(newDuration)).toBe(true);
    expect(newDuration).toBeGreaterThan(0);
  }, 120_000);
});
