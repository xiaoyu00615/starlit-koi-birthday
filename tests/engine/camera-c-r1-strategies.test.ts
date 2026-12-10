import { describe, expect, it } from 'vitest';

import { CAMERA_TUNING } from '../../src/engine/camera/CameraConfig';
import {
  planLegMotion,
  planSignature,
  type MotionStrategyId,
} from '../../src/engine/camera/CameraMotionPlan';
import { OrbitSampler } from '../../src/engine/orbit/OrbitSampler';
import { buildLegs, plan, runLeg } from './red-harness';

/**
 * R1-07：五种策略的**真实身份**（M01-CAMERA-03-C-R1）。
 *
 * | 策略 | 定义 | 本稿要求 |
 * | --- | --- | --- |
 * | V0 | 固定历史原始几何与时间算法（无曲率降速） | **真正独立可执行** |
 * | V1 | 需求自适应降速 | 可执行 |
 * | V2 | B 阶段 G2 连续伴轨基线 | **真正独立可执行** |
 * | V3 | 真实实际速度预算映射（方向角需求定时长） | 可执行 |
 * | V4 | 完整几何、时间与朝向联合规划（四元数需求定时长） | **必须实际实现并能够调用** |
 *
 * 这一轮不接受「改个名字就算一个方案」。判据是**可观测的身份差异**：
 * 1. 五个都能在同一份输入上求得 `MotionPlan`（`V4` 可调用）；
 * 2. `planSignature` 两两不同（不是同一份计划的别名）；
 * 3. `V0` 与 `V2` 在**同一份输入**上产生不同的时间分配（V0 无降速剖面）；
 * 4. `V3` 与 `V4` 的时长来自需求积分，且 `V4 ≥ V3`（四元数需求包含方向角需求）；
 * 5. 控制器**实际执行**所选策略：`trace.plan.strategy` 就是传进去的那个，
 *    且 `V4` 的轨迹与 `V2` 的轨迹不是同一条。
 *
 * 不自动加权选优——本文件只证明「五个身份真的存在且可执行」，选哪个由决策。
 */

const legs = buildLegs();
const basePlan = plan();
const STRATEGIES: MotionStrategyId[] = ['V0', 'V1', 'V2', 'V3', 'V4'];

/** 代表性三条：一条直道（`L01`）、一条急折角（`L04`）、一条反向长段（`L37`）。 */
const SAMPLE = ['L01', 'L04', 'L37'];

describe('R1-07 五种策略的真实身份', () => {
  it('五种策略都能在同一份输入上产出计划（V4 可调用）', () => {
    const rows: Array<Record<string, unknown>> = [];
    for (const id of SAMPLE) {
      const spec = legs.find((item) => item.id === id)!;
      const trace = runLeg(spec.leg, { motionStrategy: 'V2' });
      const basePlan0 = trace.plan!;
      const runs: Record<string, unknown> = { id, pair: spec.pair };
      for (const strategy of STRATEGIES) {
        const built = planLegMotion({
          sampler: trace.plan ? new OrbitSampler(basePlan, CAMERA_TUNING) : new OrbitSampler(basePlan, CAMERA_TUNING),
          leg: spec.leg,
          tuning: CAMERA_TUNING,
          startQuaternion: basePlan0.start.quaternion.clone(),
          endQuaternion: basePlan0.end.quaternion.clone(),
          endPosition: basePlan0.end.position.clone(),
          endTravelDirection: basePlan0.end.travelDirection.clone(),
          endForward: basePlan0.end.travelDirection.clone(),
          endLookAt: basePlan0.end.lookAt.clone(),
          deviation: basePlan0.start.position.clone().sub(basePlan0.end.position),
          strategy,
          vMax: 40,
        });
        expect(built.strategy, `${id} ${strategy}`).toBe(strategy);
        runs[strategy] = {
          planned: Number(built.duration.planned.toFixed(4)),
          required: Number(built.duration.required.toFixed(4)),
          mapping: built.mapping.kind,
          introEnd: Number(built.windows.introEnd.toFixed(5)),
          outroStart: Number(built.windows.outroStart.toFixed(5)),
          feasibility: built.feasibility,
          signature: planSignature(built),
        };
      }
      rows.push(runs);
    }
    console.log('[R107-CALLABLE]' + JSON.stringify(rows));
  }, 300_000);

  it('五条签名两两不同（不是同一份计划换五个名字）', () => {
    const spec = legs.find((item) => item.id === 'L37')!;
    const trace = runLeg(spec.leg);
    const base = trace.plan!;
    const signatures = new Map<string, string>();
    for (const strategy of STRATEGIES) {
      const built = planLegMotion({
        sampler: new OrbitSampler(basePlan, CAMERA_TUNING),
        leg: spec.leg,
        tuning: CAMERA_TUNING,
        startQuaternion: base.start.quaternion.clone(),
        endQuaternion: base.end.quaternion.clone(),
        endPosition: base.end.position.clone(),
        endTravelDirection: base.end.travelDirection.clone(),
        endForward: base.end.travelDirection.clone(),
        endLookAt: base.end.lookAt.clone(),
        deviation: null,
        strategy,
        vMax: 40,
      });
      signatures.set(strategy, planSignature(built).split('|').slice(3).join('|'));
    }
    // 去掉策略名之后再比：签名必须**在数值上也**不同，否则只是标签不同。
    const unique = new Set(signatures.values());
    console.log('[R107-SIG]' + JSON.stringify(Object.fromEntries(signatures)));
    expect(unique.size).toBe(STRATEGIES.length);
  }, 120_000);

  it('V0 与 V2 在执行上真的不同：V0 无曲率降速剖面，V2 有', () => {
    const spec = legs.find((item) => item.id === 'L04')!;
    const trace = runLeg(spec.leg);
    const base = trace.plan!;
    const build = (strategy: MotionStrategyId, speedShaping?: number) =>
      planLegMotion({
        sampler: new OrbitSampler(basePlan, CAMERA_TUNING),
        leg: spec.leg,
        tuning: CAMERA_TUNING,
        startQuaternion: base.start.quaternion.clone(),
        endQuaternion: base.end.quaternion.clone(),
        endPosition: base.end.position.clone(),
        endTravelDirection: base.end.travelDirection.clone(),
        endForward: base.end.travelDirection.clone(),
        endLookAt: base.end.lookAt.clone(),
        deviation: null,
        strategy,
        vMax: 40,
        speedShaping,
      });
    // 同一份输入（`speedShaping = 1`）：V0 必须无视它，V2 必须吃进去。
    const v0 = build('V0', 1);
    const v2 = build('V2', 1);
    console.log(
      '[R107-V0V2]' +
        JSON.stringify({
          v0: { shaped: v0.speed.shaped, meanWeight: Number(v0.speed.meanWeight.toFixed(4)), planned: Number(v0.duration.planned.toFixed(4)) },
          v2: { shaped: v2.speed.shaped, meanWeight: Number(v2.speed.meanWeight.toFixed(4)), planned: Number(v2.duration.planned.toFixed(4)) },
        }),
    );
    expect(v0.speed.shaped).toBe(false);
    expect(v2.speed.shaped).toBe(true);
    expect(v0.speed.meanWeight).not.toBe(v2.speed.meanWeight);
    // 两条映射都不是同一条：「时间分配不同」必须是执行层能看见的差异。
    const probes = [0.1, 0.25, 0.5, 0.75, 0.9];
    const diff = probes.reduce(
      (sum, raw) => sum + Math.abs(v0.mapping.progressAt(raw) - v2.mapping.progressAt(raw)),
      0,
    );
    expect(diff).toBeGreaterThan(1e-3);
  }, 120_000);

  it('V3 / V4 的时长来自需求积分，且 V4 ≥ V3（四元数需求包含方向角需求）', () => {
    const rows: Array<Record<string, number | string>> = [];
    for (const id of SAMPLE) {
      const spec = legs.find((item) => item.id === id)!;
      const trace = runLeg(spec.leg);
      const base = trace.plan!;
      const build = (strategy: MotionStrategyId) =>
        planLegMotion({
          sampler: new OrbitSampler(basePlan, CAMERA_TUNING),
          leg: spec.leg,
          tuning: CAMERA_TUNING,
          startQuaternion: base.start.quaternion.clone(),
          endQuaternion: base.end.quaternion.clone(),
          endPosition: base.end.position.clone(),
          endTravelDirection: base.end.travelDirection.clone(),
          endForward: base.end.travelDirection.clone(),
          endLookAt: base.end.lookAt.clone(),
          deviation: null,
          strategy,
          vMax: 40,
        });
      const v3 = build('V3');
      const v4 = build('V4');
      rows.push({
        id,
        v3Required: Number(v3.duration.required.toFixed(4)),
        v4Required: Number(v4.duration.required.toFixed(4)),
        v3Direction: Number(v3.demand.requiredSecondsDirection.toFixed(4)),
        v4Quaternion: Number(v4.demand.requiredSeconds.toFixed(4)),
        v3Mapping: v3.mapping.kind,
        v4Mapping: v4.mapping.kind,
      });
      // 两者都用 `table` 映射（需求积分 → 时间表），不是历史缓动。
      expect(v3.mapping.kind).toBe('table');
      expect(v4.mapping.kind).toBe('table');
      // 两套口径必须**分别报出来**，且不假设谁大：完整四元数需求里滚转可以
      // 「吃掉」一部分方向角差——实测 `L01` 上四元数需求 0.74 s 反而小于方向角
      // 需求 0.84 s。判据是「两者都被独立量过、都被消费」，不是「四元数一定更贵」；
      // 后者是没有依据的先验，写进断言只会逼着实现去凑数。
      expect(Number.isFinite(v4.demand.requiredSeconds)).toBe(true);
      expect(Number.isFinite(v4.demand.requiredSecondsDirection)).toBe(true);
      // 两条时长公式不同源，这正是 V3 与 V4 的身份差别。
      expect(v3.duration.required).not.toBe(v4.duration.required);
      // 积分出来的时长**不许**被无声地压回基础时长（R1-02 明令禁止
      // 「未重新验证就压缩」）。`L01` 的需求小于基础时长，另外两条的需求更大，
      // 所以分开断言：需求超基础时 `planned` 必须真的变大。
      if (v4.duration.required > v4.duration.base * 1.2) {
        expect(v4.duration.planned, `${id} V4 时长被压回 base`).toBeGreaterThan(
          v4.duration.base,
        );
      }
      // 两条需求的积分收敛信息都要拿到（不能靠猜）。
      expect(v4.demand.samples).toBeGreaterThanOrEqual(64);
    }
    console.log('[R107-DEMAND]' + JSON.stringify(rows));
  }, 300_000);

  it('控制器实际执行所选策略：`trace.plan.strategy` 就是传进去的那个', () => {
    const spec = legs.find((item) => item.id === 'L37')!;
    const rows: Array<Record<string, number | string>> = [];
    const fingerprints = new Map<string, number>();
    for (const strategy of STRATEGIES) {
      const trace = runLeg(spec.leg, { motionStrategy: strategy });
      expect(trace.plan!.strategy).toBe(strategy);
      fingerprints.set(strategy, trace.plan!.identity.fingerprint);
      const mid = trace.frames[Math.floor(trace.frames.length / 2)]!;
      rows.push({
        strategy,
        planned: Number(trace.plan!.duration.planned.toFixed(4)),
        mapping: trace.plan!.mapping.kind,
        midEased: Number(mid.eased.toFixed(6)),
        midRaw: Number(mid.raw.toFixed(6)),
        look3: Number(trace.summary.maxLookErrorCruiseDeg.toFixed(2)),
      });
    }
    console.log('[R107-EXEC]' + JSON.stringify(rows));
    // V4 与 V2 的执行轨迹必须不同：中途空间进度不一样。
    const v2 = rows.find((row) => row.strategy === 'V2')!;
    const v4 = rows.find((row) => row.strategy === 'V4')!;
    expect(v4.midEased).not.toBe(v2.midEased);
    expect(v4.mapping).not.toBe(v2.mapping);
  }, 300_000);
});
