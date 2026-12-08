import { describe, expect, it } from 'vitest';

import type { LegTrace } from '../../src/engine/camera/CameraLegTrace';
import {
  DEG_PER_RAD,
  EPS_FLOAT,
  EPS_SNAP_RAD,
  OMEGA_DEG,
  arrivalPosition,
  buildLegs,
  cornerClass,
  cruiseWindow,
  relativeDiff,
  runLeg,
  sampler,
  stancePosition,
  type LegSpec,
} from './red-harness';

/**
 * R-01 / 42 条有向航段 × 判据矩阵（RED 阶段）。
 *
 * 这个文件的产出**不是「全绿」**——它是缺陷的复现装置。今天跑出来的红，
 * 每一条都必须由**行为断言**触发（角度、速度、位移），不许由编译错误、
 * 模块缺失或超时冒充。
 *
 * 判据清单与阈值见 `docs/plans/M01-CAMERA-03-RED-MATRIX.md §2.2`；
 * 每条判据在 `docs/reports/M01-CAMERA-03-RED.md` §5 里都有
 * 「今天红 / 绿 / 记录 / 待授权 / 未实现」的归类。
 *
 * 三种非红非绿的结果必须分清，不许混进失败里：
 * - `record`：只记录数据，不判（例如 126 u/s 的恒等式）；
 * - `pending`：`POLICY_PENDING`，需要用户授权阈值（例如绝对速度预算 `V_max`）；
 * - `deferred`：`DEFERRED_TO_GREEN`，依赖尚未实现的候选算法。
 */

type Outcome = 'pass' | 'fail' | 'record' | 'pending' | 'deferred';

type Check = {
  id: string;
  label: string;
  value: number | null;
  threshold: string;
  outcome: Outcome;
  detail: string;
};

const legs = buildLegs();

/** 巡航段视线误差的中位数（诊断量 #9 的基准）。 */
function median(values: number[]): number {
  if (values.length === 0) return Number.NaN;
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1
    ? sorted[middle]!
    : (sorted[middle - 1]! + sorted[middle]!) / 2;
}

function evaluate(spec: LegSpec, trace: LegTrace): Check[] {
  const { summary, frames } = trace;
  const dt = summary.frames > 1 ? frames[1]!.t - frames[0]!.t : 1 / 60;
  const checks: Check[] = [];

  // #1 起点严格等于出发停靠位。
  const start = frames[0]!;
  const startDistance = Math.hypot(
    start.position[0] - stancePosition(spec.fromId).x,
    start.position[1] - stancePosition(spec.fromId).y,
    start.position[2] - stancePosition(spec.fromId).z,
  );
  checks.push({
    id: '#1',
    label: '起点 = 出发停靠位',
    value: startDistance,
    threshold: '≤ 1e-9',
    outcome: startDistance <= 1e-9 ? 'pass' : 'fail',
    detail: `${startDistance.toExponential(3)} u`,
  });

  // #2 终点严格等于该方向的抵达位。
  const end = frames[frames.length - 1]!;
  const expectedEnd = arrivalPosition(spec.leg);
  const endDistance = Math.hypot(
    end.position[0] - expectedEnd.x,
    end.position[1] - expectedEnd.y,
    end.position[2] - expectedEnd.z,
  );
  checks.push({
    id: '#2',
    label: '终点 = 该方向抵达位',
    value: endDistance,
    threshold: '≤ 1e-9',
    outcome: endDistance <= 1e-9 ? 'pass' : 'fail',
    detail: `${endDistance.toExponential(3)} u`,
  });

  // #3 巡航前视误差峰。
  checks.push({
    id: '#3',
    label: '巡航前视误差峰',
    value: summary.maxLookErrorCruiseDeg,
    threshold: '≤ 30°',
    outcome: summary.maxLookErrorCruiseDeg <= 30 ? 'pass' : 'fail',
    detail: `${summary.maxLookErrorCruiseDeg.toFixed(2)}°`,
  });

  // #4 巡航前视误差均值。
  checks.push({
    id: '#4',
    label: '巡航前视误差均值',
    value: summary.meanLookErrorCruiseDeg,
    threshold: '≤ 15°',
    outcome: summary.meanLookErrorCruiseDeg <= 15 ? 'pass' : 'fail',
    detail: `${summary.meanLookErrorCruiseDeg.toFixed(2)}°`,
  });

  // #5 超 40° 持续时长（巡航段）。
  checks.push({
    id: '#5',
    label: '巡航超 40° 持续',
    value: summary.maxSustainedOverBudgetCruiseSec,
    threshold: '≤ 0.2 s',
    outcome: summary.maxSustainedOverBudgetCruiseSec <= 0.2 ? 'pass' : 'fail',
    detail: `${summary.maxSustainedOverBudgetCruiseSec.toFixed(2)} s`,
  });

  // #6 逐帧角速度（限速器有没有守住）。末帧单列进 #7：
  //    末帧的转角包含「强制对齐」，与限速器不是同一件事。
  const nonFinal = frames.slice(1, Math.max(1, frames.length - 1));
  let worstRate = 0;
  for (const frame of nonFinal) {
    if (Number.isFinite(frame.angularSpeedDeg)) {
      worstRate = Math.max(worstRate, frame.angularSpeedDeg);
    }
  }
  const rateBudget = OMEGA_DEG * (1 + EPS_FLOAT);
  checks.push({
    id: '#6',
    label: '非末帧角速度',
    value: worstRate,
    threshold: `≤ ${rateBudget.toFixed(6)}°/s`,
    outcome: worstRate <= rateBudget ? 'pass' : 'fail',
    detail: `${worstRate.toFixed(4)}°/s（上界 ${OMEGA_DEG.toFixed(6)}）`,
  });

  // #7 抵达：⑥ 之前的残差 + 末帧整步转角。
  const residualDeg = summary.preSnapResidualDeg;
  const residualBudgetDeg = EPS_SNAP_RAD * DEG_PER_RAD;
  const lastStepBudget = OMEGA_DEG * dt * (1 + EPS_FLOAT);
  const snapOk = residualDeg <= residualBudgetDeg;
  const stepOk = summary.lastFrameAngleDeg <= lastStepBudget;
  checks.push({
    id: '#7',
    label: '抵达强制对齐残差',
    value: residualDeg,
    threshold: `残差 ≤ ${residualBudgetDeg.toExponential(2)}° 且整步 ≤ ${lastStepBudget.toFixed(4)}°`,
    outcome: snapOk && stepOk ? 'pass' : 'fail',
    detail: `preSnap=${residualDeg.toFixed(4)}° 整步=${summary.lastFrameAngleDeg.toFixed(4)}°`,
  });

  // #8 出发绝对误差（判据；R2 把口径从「减中位数」换成绝对值）。
  checks.push({
    id: '#8',
    label: '出发绝对残余',
    value: summary.introResidualDeg,
    threshold: '≤ 30°',
    outcome:
      Number.isFinite(summary.introResidualDeg) && summary.introResidualDeg <= 30 ? 'pass' : 'fail',
    detail: `${summary.introResidualDeg.toFixed(2)}°`,
  });

  // #9 出发超额（诊断：只记录，不判红也不判绿）。
  const cruiseErrors = frames.filter((frame) => frame.cruise).map((frame) => frame.lookErrorDeg);
  const cruiseMedian = median(cruiseErrors);
  const excess = summary.introResidualDeg - cruiseMedian;
  checks.push({
    id: '#9',
    label: '出发超额（诊断）',
    value: excess,
    threshold: '仅记录',
    outcome: 'record',
    detail: `残余 ${summary.introResidualDeg.toFixed(2)}° − 巡航中位数 ${cruiseMedian.toFixed(2)}°`,
  });

  // #10 偏移模长上界（几何量，与时间无关）。
  const probe = sampler();
  let maxOffset = 0;
  for (let index = 0; index <= 64; index += 1) {
    const sample = probe.sample(spec.leg, index / 64);
    maxOffset = Math.max(maxOffset, sample.offset);
  }
  checks.push({
    id: '#10',
    label: '伴轨偏移模长',
    value: maxOffset,
    threshold: `≤ ${probe.maxOffset.toFixed(3)} u`,
    outcome: maxOffset <= probe.maxOffset ? 'pass' : 'fail',
    detail: `${maxOffset.toFixed(3)} u`,
  });

  // #11 轨道参考速度（记录量：`3·arc/dur` 在 easeInOutCubic 下是恒等式）。
  checks.push({
    id: '#11',
    label: '轨道参考速度',
    value: summary.railPeakSpeed,
    threshold: '≤ 126 是恒等式，不作为判据',
    outcome: 'record',
    detail: `${summary.railPeakSpeed.toFixed(2)} u/s，arc/dur=${(spec.arcLength / summary.duration).toFixed(2)}`,
  });

  // #12 镜头绝对速度（POLICY_PENDING：V_max 未获授权，只记录数据）。
  checks.push({
    id: '#12',
    label: '镜头绝对速度',
    value: summary.cameraPeakSpeed,
    threshold: 'POLICY_PENDING（V_max 未授权）',
    outcome: 'pending',
    detail: `${summary.cameraPeakSpeed.toFixed(2)} u/s = 轨道参考速的 ${(summary.cameraPeakSpeed / Math.max(1e-9, summary.railPeakSpeed)).toFixed(2)}×`,
  });

  // #13 相对速度（空间对齐）：依赖尚未实现的候选 D ⇒ 本轮不执行。
  const step = [30, 60, 120, 240].map((fps) => runLeg(spec.leg, { fps }).summary.maxAccelBody);
  checks.push({
    id: '#13',
    label: '镜头相对速度（空间对齐）',
    value: null,
    threshold: 'ρ = 1.00，同 s',
    outcome: 'deferred',
    detail: '候选 D 未实现 ⇒ DEFERRED_TO_GREEN；链式求导的数值自检见 camera-math-contract #C4',
  });

  // #14 加速度序列收敛（30/60/120/240 相邻档 ≤ 10%）。
  let worstDiff = 0;
  for (let index = 1; index < step.length; index += 1) {
    worstDiff = Math.max(worstDiff, relativeDiff(step[index - 1]!, step[index]!));
  }
  checks.push({
    id: '#14',
    label: '体内加速度收敛（4 档帧率）',
    value: worstDiff,
    threshold: '相邻档 ≤ 10%',
    outcome: worstDiff <= 0.1 ? 'pass' : 'fail',
    detail: step.map((value) => value.toFixed(1)).join(' / '),
  });

  // #15 末端前视退化（RED 阶段新增，F16）：末帧的视线落点不许等于镜头位置。
  let worstTargetDistance = Number.POSITIVE_INFINITY;
  let degenerateFrames = 0;
  for (const frame of frames) {
    const distance = Math.hypot(
      frame.lookTarget[0] - frame.position[0],
      frame.lookTarget[1] - frame.position[1],
      frame.lookTarget[2] - frame.position[2],
    );
    if (distance < 1e-6) degenerateFrames += 1;
    worstTargetDistance = Math.min(worstTargetDistance, distance);
  }
  checks.push({
    id: '#15',
    label: '末端前视退化',
    value: degenerateFrames,
    threshold: '0 帧（视线落点与镜头距离 > 1e-6 u）',
    outcome: degenerateFrames === 0 ? 'pass' : 'fail',
    detail: `${degenerateFrames} 帧退化，最小距离 ${worstTargetDistance.toExponential(2)} u`,
  });

  return checks;
}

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
      const checks = evaluate(spec, trace);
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

      for (const check of checks) {
        const key = `${check.id}:${check.outcome}`;
        tally[key] = (tally[key] ?? 0) + 1;
      }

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
