import { Quaternion, Vector3 } from 'three';
import { describe, expect, it } from 'vitest';

import { CAMERA_TUNING } from '../../src/engine/camera/CameraConfig';
import { buildLegFrames, framesFromProbe, integrateFrames, analyzeLegDemand } from '../../src/engine/camera/CameraMotionDemand';
import { lookRotation } from '../../src/engine/math/vector';
import { OrbitSampler } from '../../src/engine/orbit/OrbitSampler';
import { arrivalPoseAt, endLookAtFor } from '../../src/engine/camera/CameraLegTrace';
import { buildLegs, plan } from './red-harness';

/**
 * R1-01：时间需求的**数值夹具**。
 *
 * 这一套不跑产品航段，只用已知解析解的几何，证明「量测算出来的数 = 数学答案」。
 * 八类夹具对应任务书点名要求：直线、恒定半径圆弧、非均匀伴轨、已知起点偏差、
 * 不同路径长度、已知完整四元数旋转、局部高曲率、退化前视方向。
 *
 * 关键判据不是「有没有算出来」，而是：
 * - 弧长、转角、时长与解析值一致（相对误差 ≤ 1–2%）；
 * - **方向角与完整四元数分开**：纯滚转的夹具上方向需求为 0、四元数需求为正；
 * - 退化采样点让 `complete = false`，**不**被当成零需求。
 */

const V_MAX = 40;
const MAX_TURN = CAMERA_TUNING.orientation.maxTurnRate;

/** 数值参考积分（Simpson）：夹具的「真值」由它给出。 */
function simpson(fn: (t: number) => number, from: number, to: number, steps = 20000): number {
  const n = steps % 2 === 0 ? steps : steps + 1;
  const h = (to - from) / n;
  let sum = fn(from) + fn(to);
  for (let index = 1; index < n; index += 1) {
    sum += fn(from + index * h) * (index % 2 === 1 ? 4 : 2);
  }
  return (sum * h) / 3;
}

describe('R1-01 解析夹具', () => {
  it('直线：镜头路径长度 = L，方向不变，需求时长 = L / V_max', () => {
    const L = 30;
    const positionAt = (q: number, out: Vector3): Vector3 => out.set(L * q, 0, 0);
    const directionAt = (_q: number, _p: Vector3, out: Vector3): Vector3 => out.set(1, 0, 0);
    const quaternionAt = (q: number, out: Quaternion): Quaternion =>
      lookRotation(positionAt(q, new Vector3()), new Vector3(1, 0, 0), out);

    const frames = framesFromProbe({ positionAt, directionAt, quaternionAt, railLength: L });
    const result = integrateFrames(frames, { vMax: V_MAX, maxTurnRate: MAX_TURN });

    expect(result.complete).toBe(true);
    expect(result.cameraLength).toBeCloseTo(L, 2);
    expect(result.requiredSeconds).toBeCloseTo(L / V_MAX, 3);
    expect(result.requiredSecondsDirection).toBeCloseTo(L / V_MAX, 3);
    expect(result.peakQuaternionPerCamera).toBeLessThan(1e-6);
  });

  it('恒定半径圆弧：dθ/ds = 1/R（解析），需求时长 = L / (maxTurnRate·R)', () => {
    const R = 2;
    const L = 10;
    const positionAt = (q: number, out: Vector3): Vector3 => {
      const phi = (L * q) / R;
      return out.set(R * Math.sin(phi), 0, R * (1 - Math.cos(phi)));
    };
    const directionAt = (q: number, _p: Vector3, out: Vector3): Vector3 => {
      const phi = (L * q) / R;
      return out.set(Math.cos(phi), 0, Math.sin(phi));
    };
    const quaternionAt = (q: number, out: Quaternion): Quaternion =>
      lookRotation(positionAt(q, new Vector3()), directionAt(q, new Vector3(), new Vector3()), out);

    const result = integrateFrames(
      framesFromProbe({ positionAt, directionAt, quaternionAt, railLength: L }, 2048),
      { vMax: V_MAX, maxTurnRate: MAX_TURN },
    );

    const expectedTurn = L / (MAX_TURN * R);
    expect(result.cameraLength).toBeCloseTo(L, 2);
    // 平面圆周上「四元数夹角」与「方向夹角」逐区间相等（滚转为零）。
    expect(result.peakQuaternionPerCamera).toBeCloseTo(1 / R, 4);
    expect(result.requiredSecondsDirection / expectedTurn).toBeCloseTo(1, 2);
    expect(result.requiredSeconds / expectedTurn).toBeCloseTo(1, 2);
  });

  it('非均匀伴轨：镜头路径长度 = ∫‖dP/dq‖dq（≠ 轨道弧长），按同一条弧长积分', () => {
    const L = 20;
    const amp = 1.5;
    const positionAt = (q: number, out: Vector3): Vector3 =>
      out.set(L * q, Math.sin(2 * Math.PI * q) * amp, 0);
    const directionAt = (_q: number, _p: Vector3, out: Vector3): Vector3 => out.set(1, 0, 0);
    const quaternionAt = (q: number, out: Quaternion): Quaternion =>
      lookRotation(positionAt(q, new Vector3()), new Vector3(1, 0, 0), out);

    const result = integrateFrames(
      framesFromProbe({ positionAt, directionAt, quaternionAt, railLength: L }, 4096),
      { vMax: V_MAX, maxTurnRate: MAX_TURN },
    );

    const expected = simpson((q) => {
      const dy = 2 * Math.PI * amp * Math.cos(2 * Math.PI * q);
      return Math.hypot(L, dy);
    }, 0, 1);

    expect(expected).toBeGreaterThan(L);
    expect(result.cameraLength / expected).toBeCloseTo(1, 2);
    // 积分用的是**镜头弧长**，不是轨道弧长：需求时长必须按前者算。
    expect(result.requiredSeconds).toBeCloseTo(expected / V_MAX, 2);
  });

  it('已知起点偏差：D 在 JOIN 窗口内衰减，路径长度与解析积一致', () => {
    const L = 20;
    const D = 2;
    const join = 0.45;
    const smooth = (x: number): number => {
      const t = Math.min(1, Math.max(0, x));
      return t * t * (3 - 2 * t);
    };
    const positionAt = (q: number, out: Vector3): Vector3 =>
      out.set(L * q, D * (1 - smooth(q / join)), 0);
    const directionAt = (_q: number, _p: Vector3, out: Vector3): Vector3 => out.set(1, 0, 0);
    const quaternionAt = (q: number, out: Quaternion): Quaternion =>
      lookRotation(positionAt(q, new Vector3()), new Vector3(1, 0, 0), out);

    const result = integrateFrames(
      framesFromProbe({ positionAt, directionAt, quaternionAt, railLength: L }, 4096),
      { vMax: V_MAX, maxTurnRate: MAX_TURN },
    );

    const expected = simpson((q) => {
      const t = Math.min(1, Math.max(0, q / join));
      const derivative = t >= 1 ? 0 : (-D * (6 * t - 6 * t * t)) / join;
      return Math.hypot(L, derivative);
    }, 0, 1);

    expect(result.cameraLength / expected).toBeCloseTo(1, 2);
    expect(result.requiredSeconds).toBeCloseTo(expected / V_MAX, 2);
  });

  it('不同路径长度：长度 ×4 ⇒ 需求时长 ×4（线性）', () => {
    const make = (L: number) => {
      const positionAt = (q: number, out: Vector3): Vector3 => out.set(L * q, 0, 0);
      const directionAt = (_q: number, _p: Vector3, out: Vector3): Vector3 => out.set(1, 0, 0);
      const quaternionAt = (q: number, out: Quaternion): Quaternion =>
        lookRotation(positionAt(q, new Vector3()), new Vector3(1, 0, 0), out);
      return framesFromProbe({ positionAt, directionAt, quaternionAt, railLength: L });
    };

    const short = integrateFrames(make(10), { vMax: V_MAX, maxTurnRate: MAX_TURN });
    const long = integrateFrames(make(40), { vMax: V_MAX, maxTurnRate: MAX_TURN });
    expect(long.requiredSeconds / short.requiredSeconds).toBeCloseTo(4, 2);
    expect(long.cameraLength / short.cameraLength).toBeCloseTo(4, 3);
  });

  it('已知完整四元数旋转：纯滚转 ⇒ 方向需求 0、四元数需求为正', () => {
    const L = 10;
    const rollPerUnit = 0.5;
    const positionAt = (q: number, out: Vector3): Vector3 => out.set(L * q, 0, 0);
    const directionAt = (_q: number, _p: Vector3, out: Vector3): Vector3 => out.set(1, 0, 0);
    const base = new Quaternion();
    const roll = new Quaternion();
    const axis = new Vector3(1, 0, 0);
    const quaternionAt = (q: number, out: Quaternion): Quaternion => {
      lookRotation(positionAt(q, new Vector3()), new Vector3(1, 0, 0), base);
      roll.setFromAxisAngle(axis, rollPerUnit * L * q);
      return out.copy(roll).multiply(base);
    };

    const result = integrateFrames(
      framesFromProbe({ positionAt, directionAt, quaternionAt, railLength: L }, 4096),
      { vMax: V_MAX, maxTurnRate: MAX_TURN },
    );

    // 方向恒定 ⇒ 方向口径只剩速度下限。
    expect(result.requiredSecondsDirection).toBeCloseTo(L / V_MAX, 3);
    // 滚转是**只能**在四元数口径里看见的需求。
    expect(result.peakDirectionPerCamera).toBeLessThan(1e-6);
    expect(result.peakQuaternionPerCamera).toBeCloseTo(rollPerUnit, 3);
    expect(result.requiredSeconds).toBeCloseTo((rollPerUnit * L) / MAX_TURN, 2);
    expect(result.requiredSeconds).toBeGreaterThan(result.requiredSecondsDirection * 5);
  });

  it('局部高曲率：总变差 = π/2（解析），积分在折角处只差 O(1/n)', () => {
    const L = 10;
    const positionAt = (q: number, out: Vector3): Vector3 => out.set(L * q, 0, 0);
    const theta = (q: number): number => {
      if (q <= 0.45) return 0;
      if (q >= 0.5) return Math.PI / 2;
      return ((q - 0.45) / 0.05) * (Math.PI / 2);
    };
    const directionAt = (q: number, _p: Vector3, out: Vector3): Vector3 =>
      out.set(Math.cos(theta(q)), 0, Math.sin(theta(q)));
    const quaternionAt = (q: number, out: Quaternion): Quaternion =>
      lookRotation(positionAt(q, new Vector3()), directionAt(q, new Vector3(), new Vector3()), out);

    const result = integrateFrames(
      framesFromProbe({ positionAt, directionAt, quaternionAt, railLength: L }, 2048),
      { vMax: V_MAX, maxTurnRate: MAX_TURN },
    );

    // 逐区间取更紧者：拐弯段 0.5 u 由转向主导，其余 9.5 u 由速度主导。
    // 所以总时长 = 9.5 / V_max + (π/2) / maxTurnRate —— 两者**不能**合并成
    // 「总转角 ÷ 角速度」，也不能把平移时间省掉（区间是顺序的）。
    const expected = (L - 0.5) / V_MAX + (Math.PI / 2) / MAX_TURN;
    expect(result.requiredSeconds / expected).toBeCloseTo(1, 3);
    expect(result.requiredSeconds).toBeGreaterThan(L / V_MAX);
    // 峰值按**镜头弧长**报，按 q 的采样密度给出（2048 点跨 10 u ⇒ 0.0049 u 一步）。
    expect(result.peakQuaternionPerCamera).toBeGreaterThan(1);
    expect(result.peakAt).toBeGreaterThan(0.44);
    expect(result.peakAt).toBeLessThan(0.52);
  });

  it('退化前视方向：掉点不会被当成零需求，而是 complete = false', () => {
    const L = 12;
    const positionAt = (q: number, out: Vector3): Vector3 => out.set(L * q, 0, 0);
    const directionAt = (q: number, _p: Vector3, out: Vector3): Vector3 => {
      // q = 0.5 附近的前视目标与镜头重合：方向不可定义。
      if (Math.abs(q - 0.5) < 1e-9) return out.set(0, 0, 0);
      return out.set(1, 0, 0);
    };
    const quaternionAt = (q: number, out: Quaternion): Quaternion =>
      lookRotation(positionAt(q, new Vector3()), new Vector3(1, 0, 0), out);

    const frames = framesFromProbe({ positionAt, directionAt, quaternionAt, railLength: L }, 100);
    const result = integrateFrames(frames, { vMax: V_MAX, maxTurnRate: MAX_TURN });

    expect(frames[50]!.directionValid).toBe(false);
    expect(result.invalidIntervals).toBeGreaterThanOrEqual(2);
    expect(result.complete).toBe(false);
    // 缺掉的区间不会让时长变大；它让结论变成「量不出来」，由调用方判 UNRESOLVED。
    expect(result.requiredSeconds).toBeLessThan(L / V_MAX);
  });
});

describe('R1-01 生产航段', () => {
  const target = plan();
  const sampler = new OrbitSampler(target, CAMERA_TUNING);
  const legs = buildLegs(target);

  it('真实航段：首尾区间都进积分，路径长度 ≥ 轨道弧长', () => {
    const spec = legs[4]!;
    const start = arrivalPoseAt(target, spec.leg.fromId, CAMERA_TUNING)!;
    const arrival = sampler.arrivalFrame(spec.leg);
    const endRail = arrival ? arrival.railPoint : sampler.sample(spec.leg, 1).rail;
    const endLookAt = endLookAtFor(endRail, CAMERA_TUNING);
    const finalPosition = arrival ? arrival.position : sampler.sample(spec.leg, 1).position;
    const direction = endLookAt.clone().sub(finalPosition).normalize();

    const frames = buildLegFrames({
      sampler,
      leg: spec.leg,
      tuning: CAMERA_TUNING,
      startQuaternion: start.quaternion,
      endQuaternion: lookRotation(finalPosition, direction),
      introEnd: 0.18,
      outroStart: 0.72,
      outroSettleEnd: 0.9,
      settleTarget: endLookAt,
      count: 512,
    });

    expect(frames.length).toBe(513);
    expect(frames[0]!.sCamera).toBe(0);
    expect(frames[0]!.sRail).toBe(0);
    expect(frames[frames.length - 1]!.sRail).toBeCloseTo(spec.arcLength, 6);
    const result = integrateFrames(frames, { vMax: V_MAX, maxTurnRate: MAX_TURN });
    expect(result.complete).toBe(true);
    expect(result.cameraLength).toBeGreaterThan(spec.arcLength * 0.9);
    // 任何映射的时长都不可能小于「逐区间速度下限」之和。
    expect(result.requiredSeconds).toBeGreaterThan(result.cameraLength / V_MAX - 1e-6);
  }, 240_000);

  it('自适应加密：收敛的是积分，且收敛时必须如实给出相对变化', () => {
    const spec = legs[4]!;
    const start = arrivalPoseAt(target, spec.leg.fromId, CAMERA_TUNING)!;
    const arrival = sampler.arrivalFrame(spec.leg);
    const endRail = arrival ? arrival.railPoint : sampler.sample(spec.leg, 1).rail;
    const endLookAt = endLookAtFor(endRail, CAMERA_TUNING);
    const finalPosition = arrival ? arrival.position : sampler.sample(spec.leg, 1).position;
    const direction = endLookAt.clone().sub(finalPosition).normalize();

    const demand = analyzeLegDemand(
      {
        sampler,
        leg: spec.leg,
        tuning: CAMERA_TUNING,
        startQuaternion: start.quaternion,
        endQuaternion: lookRotation(finalPosition, direction),
        introEnd: 0.18,
        outroStart: 0.72,
        outroSettleEnd: 0.9,
        settleTarget: endLookAt,
      },
      { vMax: V_MAX, maxTurnRate: MAX_TURN },
    );

    console.log(
      `[M01C3R1]${JSON.stringify({
        kind: 'demand-integral',
        id: spec.id,
        pair: spec.pair,
        samples: demand.samples,
        converged: demand.converged,
        change: demand.maxRelativeChange,
        cameraLength: Number(demand.cameraLength.toFixed(4)),
        railLength: Number(demand.railLength.toFixed(4)),
        requiredSeconds: Number(demand.requiredSeconds.toFixed(4)),
        requiredSecondsDirection: Number(demand.requiredSecondsDirection.toFixed(4)),
      })}`,
    );

    if (demand.converged) {
      expect(demand.maxRelativeChange).toBeLessThanOrEqual(0.005);
    } else {
      expect(demand.samples).toBe(8192);
    }
    expect(demand.complete).toBe(true);
    expect(demand.requiredSeconds).toBeGreaterThan(0);
  }, 240_000);

  it('未收敛必须**如实标记**：压低采样上限后 `converged = false` 且如实报相对变化', () => {
    // 这条用例的存在理由是一个真实的判据缺口：42 条生产腿在 V4 下**全部收敛**
    // （实测 `UNRESOLVED_NUMERICS = 0`），于是 `converged === false` 这条分支
    // 从来没有被执行过——把 `converged` 恒置 `true` 的变异探针（`R1-NC4`）
    // 因此判 `SURVIVED`。压低上限就能在**真实航段**上稳定制造未收敛。
    //
    // 逐条扫描而不是写死某一条腿：哪条腿在上限 64 点下没收敛，本身是会随几何
    // 与参数变化的量，写死一个 ID 只会让用例在下次调参时无声失效。
    const starving = [];
    for (const spec of legs) {
      const start = arrivalPoseAt(target, spec.leg.fromId, CAMERA_TUNING)!;
      const arrival = sampler.arrivalFrame(spec.leg);
      const endRail = arrival ? arrival.railPoint : sampler.sample(spec.leg, 1).rail;
      const endLookAt = endLookAtFor(endRail, CAMERA_TUNING);
      const finalPosition = arrival ? arrival.position : sampler.sample(spec.leg, 1).position;
      const direction = endLookAt.clone().sub(finalPosition).normalize();
      starving.push(
        analyzeLegDemand(
          {
            sampler,
            leg: spec.leg,
            tuning: CAMERA_TUNING,
            startQuaternion: start.quaternion,
            endQuaternion: lookRotation(finalPosition, direction),
            introEnd: 0.18,
            outroStart: 0.72,
            outroSettleEnd: 0.9,
            settleTarget: endLookAt,
          },
          { vMax: V_MAX, maxTurnRate: MAX_TURN, maxSamples: 64 },
        ),
      );
    }
    const unconverged = starving.filter((demand) => !demand.converged);
    console.log(
      `[M01C3R1]${JSON.stringify({
        kind: 'demand-starved',
        legs: starving.length,
        unconverged: unconverged.length,
        worst: Number(Math.max(...starving.map((demand) => demand.maxRelativeChange)).toFixed(6)),
        samples: [...new Set(starving.map((demand) => demand.samples))],
      })}`,
    );
    // 至少存在一条：否则「不收敛要被如实标记」这条判据在本仓库里没有样例。
    expect(unconverged.length).toBeGreaterThan(0);
    for (const demand of unconverged) {
      expect(demand.samples).toBe(64);
      // 一次都没加密时「相对变化」是**未知**（`Infinity`），不是 0：
      // 把未知写成 0 就等价于宣称已收敛。
      expect(demand.maxRelativeChange).toBe(Number.POSITIVE_INFINITY);
      // 不收敛时**不许**顺手把 `complete` 也置假：这两个是不同的事实。
      expect(demand.complete).toBe(true);
    }
  }, 240_000);
});
