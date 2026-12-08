import type { OrbitPlan } from '../../src/engine/orbit/OrbitPlan';
import type { LegTrace } from '../../src/engine/camera/CameraLegTrace';
import {
  DEG_PER_RAD,
  EPS_FLOAT,
  EPS_SNAP_RAD,
  OMEGA_DEG,
  arrivalPosition,
  relativeDiff,
  runLeg,
  sampler,
  stancePosition,
  type LegSpec,
} from './red-harness';

/**
 * 15 条判据的**唯一实现**（从 `camera-leg-matrix.test.ts` 提取）。
 *
 * 为什么要提取：种子普查（`camera-seed-sweep.test.ts`）必须跑**同一套**判据，
 * 否则「换种子之后结论一致」这句话没有任何意义——两套判据各写一遍，
 * 迟早会分叉，而分叉之后谁对谁错没人能判定。
 *
 * 提取时对矩阵的产出做了对照：42 条腿的 tally 与提取前**逐键相同**
 * （见 `docs/reports/M01-CAMERA-03-RED.md` §12 的复核记录）。
 */

export type Outcome = 'pass' | 'fail' | 'record' | 'pending' | 'deferred';

export type Check = {
  id: string;
  label: string;
  value: number | null;
  threshold: string;
  outcome: Outcome;
  detail: string;
};

/** 巡航段视线误差的中位数（诊断量 #9 的基准）。 */
export function median(values: number[]): number {
  if (values.length === 0) return Number.NaN;
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1
    ? sorted[middle]!
    : (sorted[middle - 1]! + sorted[middle]!) / 2;
}

export type EvaluateOptions = {
  /**
   * 跳过哪些判据。
   *
   * 种子普查用 `['#10']`：那一条用**基准种子的** `sampler().maxOffset` 当上界，
   * 换种子之后几何变了，拿别处的上界来判就是错的。跳过比「改一个恰好能过的
   * 上界」诚实。
   */
  skip?: readonly string[];
};

export function evaluateLeg(
  target: OrbitPlan,
  spec: LegSpec,
  trace: LegTrace,
  options: EvaluateOptions = {},
): Check[] {
  const skip = new Set(options.skip ?? []);
  const { summary, frames } = trace;
  const dt = summary.frames > 1 ? frames[1]!.t - frames[0]!.t : 1 / 60;
  const checks: Check[] = [];

  // #1 起点严格等于出发停靠位。
  const start = frames[0]!;
  const startStance = stancePosition(spec.fromId, target);
  const startDistance = Math.hypot(
    start.position[0] - startStance.x,
    start.position[1] - startStance.y,
    start.position[2] - startStance.z,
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
  const expectedEnd = arrivalPosition(spec.leg, target);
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

  // #10 偏移模长上界（几何量，与时间无关）。上界来自**本计划**的 sampler。
  const probe = sampler(target);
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
  const step = [30, 60, 120, 240].map(
    (fps) => runLeg(spec.leg, { fps }, target).summary.maxAccelBody,
  );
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

  return skip.size === 0 ? checks : checks.filter((check) => !skip.has(check.id));
}

/** 把一批判据折成 `#id:outcome → 计数`。种子普查与矩阵共用同一种折叠。 */
export function tallyChecks(checks: readonly Check[], into: Record<string, number> = {}): Record<string, number> {
  for (const check of checks) {
    const key = `${check.id}:${check.outcome}`;
    into[key] = (into[key] ?? 0) + 1;
  }
  return into;
}
