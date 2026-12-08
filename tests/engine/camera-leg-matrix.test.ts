import { describe, expect, it } from 'vitest';

import { evaluateLeg, tallyChecks, type Check } from './leg-checks';
import {
  buildLegs,
  cornerClass,
  cruiseWindow,
  plan,
  runLeg,
} from './red-harness';

/**
 * R-01 / 42 条有向航段 × 判据矩阵（RED 阶段）。
 *
 * 这个文件的产出**不是「全绿」**——它是缺陷的复现装置。今天跑出来的红，
 * 每一条都必须由**行为断言**触发（角度、速度、位移），不许由编译错误、
 * 模块缺失或超时冒充。
 *
 * 判据清单与阈值见 `docs/plans/M01-CAMERA-03-RED-MATRIX.md §2.2`；
 * 15 条判据的**实现**在 `tests/engine/leg-checks.ts`（种子普查共用同一套，
 * 免得两处各写一遍再分叉）。
 *
 * 三种非红非绿的结果必须分清，不许混进失败里：
 * - `record`：只记录数据，不判（例如 126 u/s 的恒等式）；
 * - `pending`：`POLICY_PENDING`，需要用户授权阈值（例如绝对速度预算 `V_max`）；
 * - `deferred`：`DEFERRED_TO_GREEN`，依赖尚未实现的候选算法。
 */

const legs = buildLegs();
const basePlan = plan();

describe('R-01 42 条有向航段 × 判据矩阵', () => {
  it('枚举覆盖 42 条有向航段，且正向 / 反向都出现', () => {
    expect(legs.length).toBe(42);
    expect(legs.filter((spec) => spec.backward).length).toBe(21);
    expect(legs.filter((spec) => !spec.backward).length).toBe(21);
    expect(new Set(legs.map((spec) => spec.pair)).size).toBe(42);
  });

  const tally: Record<string, number> = {};

  for (const spec of legs) {
    it(`${spec.id} ${spec.pair}${spec.backward ? '（反向）' : ''}`, () => {
      const trace = runLeg(spec.leg);
      const checks: Check[] = evaluateLeg(basePlan, spec, trace);
      const window = cruiseWindow(trace);

      console.log(
        '[M01C3]' +
          JSON.stringify({
            id: spec.id,
            pair: spec.pair,
            backward: spec.backward,
            arcLength: Number(spec.arcLength.toFixed(4)),
            baseDuration: Number(spec.baseDuration.toFixed(4)),
            duration: Number(trace.summary.duration.toFixed(4)),
            capped: trace.summary.capped,
            introEnd: Number(trace.summary.introEnd.toFixed(5)),
            outroStart: Number(trace.summary.outroStart.toFixed(5)),
            cruiseWindow: {
              rawFrom: Number(window.rawFrom.toFixed(5)),
              rawTo: Number(window.rawTo.toFixed(5)),
              uFrom: window.uFrom === null ? null : Number(window.uFrom.toFixed(5)),
              uTo: window.uTo === null ? null : Number(window.uTo.toFixed(5)),
              frames: window.frames,
            },
            minRadius: Number(trace.summary.minRadius.toFixed(4)),
            corner: cornerClass(trace.summary.minRadius),
            maxAngularSpeedDeg: Number(trace.summary.maxAngularSpeedDeg.toFixed(4)),
            preSnapResidualDeg: Number(trace.summary.preSnapResidualDeg.toFixed(6)),
            lastFrameAngleDeg: Number(trace.summary.lastFrameAngleDeg.toFixed(4)),
            snapCorrectionDeg: Number(trace.summary.snapCorrectionDeg.toFixed(6)),
            introResidualDeg: Number(trace.summary.introResidualDeg.toFixed(4)),
            railPeakSpeed: Number(trace.summary.railPeakSpeed.toFixed(3)),
            cameraPeakSpeed: Number(trace.summary.cameraPeakSpeed.toFixed(3)),
            arrivalSnapDeg: Number(trace.summary.arrivalSnapDeg.toExponential(3)),
            checks,
          }),
      );

      tallyChecks(checks, tally);

      const failed = checks.filter((check) => check.outcome === 'fail');
      const message = failed.map((check) => `${check.id} ${check.label}: ${check.detail}`).join(' | ');

      // 断言必须由**行为量**触发：`message` 里只可能是角度 / 速度 / 位移。
      expect(message).toBe('');
    }, 120_000);
  }

  it('判据分布（红 / 绿 / 记录 / 待授权 / 未实现）', () => {
    // 单行输出：多行 JSON 只有第一行带标签，抽取器会把后几行丢掉（实测过）。
    console.log('[M01C3-TALLY]' + JSON.stringify(tally));
    expect(Object.keys(tally).length).toBeGreaterThan(0);
  });
});
