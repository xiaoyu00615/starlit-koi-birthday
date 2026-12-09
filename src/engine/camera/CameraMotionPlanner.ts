import type { Quaternion } from 'three';
import { Vector3 } from 'three';

import { clamp } from '../math/easing';
import type { OrbitLeg } from '../orbit/OrbitPlan';
import type { OrbitSampler } from '../orbit/OrbitSampler';
import { CAMERA_TUNING, type CameraTuning } from './CameraConfig';
import { resolveLookAhead } from './CameraLookAhead';
import { createPathState, evaluatePathInto } from './CameraPathEvaluation';
import {
  CRUISE_BUDGET_FROM,
  CRUISE_BUDGET_TO,
  DEVIATION_JOIN_WINDOW,
  TURN_BUDGET_SAMPLES,
  durationCeiling,
  measureTurnBudget,
  type TurnBudget,
} from './CameraMotion';
import { positionProgress } from './CameraSpeedProfile';

/**
 * 运动规划（CAMERA-03-C / C01 · C02）。
 *
 * ## 这个模块只做一件事：把「这一段到底要多久、为什么」
 *
 * 在此之前，时长是三个互不知情的地方各算一半拼出来的：`resolveWindows` 里的
 * 转身预算、`durationCeiling` 的上界、以及速度剖面自己的 `meanWeight`。
 * 三者之间没有一份可以独立复核的账，于是「这一段为什么被截到 8 秒」只能靠读代码回答。
 *
 * 这里把它变成**一份可验证的计划**：
 *
 * 1. **需求分析**（`analyzePathDemand`）：沿实际路径 `P = R + O + D` 采样，
 *    量「每单位弧长需要转多少角度」与「这个需求要求的速度上限」，
 *    并用**自适应加密**证明峰值已经收敛——不用固定的 96 点当连续区间的上界。
 * 2. **时长账本**（`planMotion`）：出发 / 巡航 / 抵达 / 收尾四段的时间需求、
 *    上限、以及**到底是哪一条限制**在起作用（`limiting`）。
 * 3. **可行性裁决**：`FEASIBLE` 或 `INFEASIBLE_*`，附上「差多少」。
 *
 * ## 为什么不能由控制器顺手算完
 *
 * 控制器只知道自己这一帧；它没法回答「如果时长给到 12 秒会怎样」，
 * 也没法在被上限截断时说「我本来需要 11.4 秒」。而 C02 要的正是这句话。
 *
 * ## 纯函数
 *
 * 不读墙钟、不读 DOM、不写任何全局状态。同一份入参反复调用逐位相同。
 */

/** 五类候选运动策略的身份（C06）。每一个都能被同一套量测跑一遍。 */
export type MotionStrategyId = 'V0' | 'V1' | 'V2' | 'V3' | 'V4';

export type MotionStrategy = {
  id: MotionStrategyId;
  label: string;
  /** 这条策略**改的是什么**（便于报告逐条对账，不是营销描述）。 */
  changes: string;
  /** 是否已在本阶段接线（否则只作为具名实验参数）。 */
  wired: boolean;
};

export const MOTION_STRATEGIES: readonly MotionStrategy[] = Object.freeze([
  Object.freeze({
    id: 'V0' as const,
    label: '历史原始运动基线',
    changes: '等速缓动（easeInOutCubic）+ 转身预算定时长；无速度规划',
    wired: true,
  }),
  Object.freeze({
    id: 'V1' as const,
    label: '曲率/朝向需求自适应降速',
    changes: '方案 A：时间密度 = 1 + gain·max(0, 需求−1)，时长按 meanWeight 放大',
    wired: true,
  }),
  Object.freeze({
    id: 'V2' as const,
    label: 'B 阶段连续伴轨几何 + 现有时间映射',
    changes: 'G2 节点锚定几何（已并入生产）+ V0 的时间映射',
    wired: true,
  }),
  Object.freeze({
    id: 'V3' as const,
    label: '实际速度预算包络',
    changes: '按空间速度上限分配时间（不加速度，只改分配）',
    wired: true,
  }),
  Object.freeze({
    id: 'V4' as const,
    label: '几何/速度/朝向联合规划',
    changes: '在 V3 的速度上限基础上，同时满足转向预算与时长可行性',
    wired: false,
  }),
]);

export type DemandAnalysis = {
  /** 参与统计的采样点数（自适应加密之后的最终档）。 */
  samples: number;
  /** 加密过程中峰值是否收敛（相邻两档相对差 ≤ `PEAK_CONVERGENCE`）。 */
  converged: boolean;
  /** 相邻两档峰值相对差的最大值（诊断「收敛到什么程度」）。 */
  maxRelativeChange: number;
  /** 「每单位弧长需要转多少角度」的峰值（rad / 世界单位）。 */
  peakTurnPerArc: number;
  /** 峰值所在的空间进度。 */
  peakAt: number;
  /**
   * 要满足 `maxTurnRate`，该处允许的最大速度（世界单位 / 秒）。
   * `= maxTurnRate / peakTurnPerArc`；`peakTurnPerArc = 0` 时为 `Infinity`。
   */
  capSpeedAtPeak: number;
  /** 按速度上限积分出来的**最短匀速可行性时长**（秒）：`∫ ds / cap(s)`。 */
  speedBudgetSeconds: number;
  /** 本段物理弧长（世界单位）：与轨道弧长是同一个量，显式记下来防混用。 */
  arcLength: number;
  /** 镜头实际路径长度（世界单位）：`∫ ‖dP/ds‖ ds`，**不是**弧长。 */
  pathLength: number;
};

/**
 * 差分窗口的最小弧长（世界单位）：低于它就不参与峰值统计。
 *
 * 取值依据：最小可见折角半径是 0.29，一个折角的宽度约 0.1 单位，
 * 差分窗口要比它小一个量级才能分辨形状，但又要大到让 `atan` 不失真。
 * 0.01 对应 0.29 半径下 2° 的弧长——远小于折角，又不进入数值噪声。
 */
export const MIN_DEMAND_ARC = 0.01;

/** 峰值收敛判据：相邻两档相对差 ≤ 0.5%。 */
export const PEAK_CONVERGENCE = 0.005;

/** 自适应加密的起点与上限（点数）。 */
export const DEMAND_SAMPLES_START = 64;
export const DEMAND_SAMPLES_MAX = 8192;

/**
 * 需求分析：沿**实际路径**取「每单位弧长转多少角度」，并证明峰值已收敛。
 *
 * ## 为什么不能固定 96 点
 *
 * 峰值出现在半径 0.29 的折角上，宽度只有约 0.1 个世界单位。96 点在 148 u 的
 * 长段上是 1.5 u 一个点——**取不到峰**，于是「峰值速度没变」这类结论全是欠采样的
 * 产物（C02 明确禁止拿它当连续区间的证明）。这里改成逐档加倍，直到相邻两档的
 * 相对差 ≤ `PEAK_CONVERGENCE`，并把最终档与差值一并报出来。
 *
 * ## 为什么位置走 `evaluatePathInto`
 *
 * 只按轨道弧长求导会漏掉两件事：伴轨偏移 `O` 在折角处自己扫过的路，以及
 * 起点偏离补偿 `D` 在接轨窗口里抹掉的路。两者都能让「实际镜头路径」比轨道长，
 * 而需求角速度是镜头**实际**朝哪转——只能用实际路径算。
 */
export function analyzePathDemand(
  sampler: OrbitSampler,
  leg: OrbitLeg,
  tuning: CameraTuning = CAMERA_TUNING,
  deviation: Vector3 | null = null,
  options: { vMax?: number; safety?: number; settleTarget?: Vector3 | null; settleFrom?: number } = {},
): DemandAnalysis {
  const totalLength = Math.max(1e-9, sampler.totalLength);
  const vMax = Math.max(1e-3, options.vMax ?? 40);
  const safety = clamp(options.safety ?? 1.15, 1, 4);
  const stateA = createPathState();
  const stateB = createPathState();
  const look = { target: new Vector3(), u: null as number | null, distance: 0, requested: 0 };

  // 段尾前视必须**收敛到构图点**（与 `CameraMotion` 同一规则）：否则末帧的
  // 前视目标与镜头位置重合，方向变成「0/0」，需求会被量成几千 rad/u——
  // 那是量测的伪峰，不是几何需求（实测 1619 rad/u 全部落在 q ≈ 1）。
  const settle = options.settleTarget
    ? {
        target: options.settleTarget,
        from: options.settleFrom ?? 0.7,
        to: 0.999,
        progress: 0,
      }
    : null;

  const directionAt = (q: number, out: Vector3): boolean => {
    const state = evaluatePathInto(
      createPathState(),
      sampler,
      leg,
      q,
      deviation,
      DEVIATION_JOIN_WINDOW,
    );
    if (settle) settle.progress = q;
    resolveLookAhead(
      sampler,
      leg,
      state.position,
      state.u,
      tuning.cruiseSpeed,
      tuning,
      look,
      settle,
    );
    out.subVectors(look.target, state.position);
    if (out.lengthSq() < 1e-12) return false;
    out.normalize();
    return true;
  };

  const scan = (count: number): { peak: number; at: number; budget: number; pathLength: number } => {
    const dirA = new Vector3();
    const dirB = new Vector3();
    const pa = new Vector3();
    const pb = new Vector3();
    let peak = 0;
    let at = 0;
    let budget = 0;
    let pathLength = 0;

    // 端点不参与峰值统计：差分窗口在那里被夹紧，弧长趋零，除出来的
    // 「每单位弧长转角」没有意义（不是几何需求，是差分定义的边界）。
    // 差分窗口的下限：加密到很细时，`1/count` 的弧长会小于
    // `MIN_DEMAND_ARC`，除出来的值会退化成 0/噪声——峰值于是「加压反而不见」。
    // 让窗口至少覆盖 `MIN_DEMAND_ARC`，加密只提高**位置**分辨率，不缩窗口。
    const half = Math.max(0.5 / count, 0.5 * MIN_DEMAND_ARC / Math.max(1e-9, leg.arcLength));

    for (let index = 1; index < count; index += 1) {
      const q = index / count;

      // 需求：中心差分的方向转角 ÷ 弧长。
      let turnPerArc = 0;
      if (directionAt(q - half, dirA) && directionAt(q + half, dirB)) {
        const stateStart = evaluatePathInto(stateA, sampler, leg, q - half, deviation, DEVIATION_JOIN_WINDOW);
        const stateEnd = evaluatePathInto(stateB, sampler, leg, q + half, deviation, DEVIATION_JOIN_WINDOW);
        const arc = stateStart.position.distanceTo(stateEnd.position);
        turnPerArc = arc > MIN_DEMAND_ARC ? dirA.angleTo(dirB) / arc : 0;
      }

      // 峰值只在「弧长足够支撑一次差分」的点上更新。
      if (turnPerArc > peak) {
        peak = turnPerArc;
        at = q;
      }

      // 预算：∫ ds / cap，cap 取「转向上限」与「绝对速度上限」中更紧的。
      const cap = Math.min(vMax, turnPerArc > 1e-12 ? tuning.orientation.maxTurnRate / (turnPerArc * safety) : vMax);
      budget += leg.arcLength / (Math.max(1e-6, cap) * count);

      // 镜头实际路径长度：`‖dP/ds‖` 的积分。
      if (index > 0) {
        const statePrev = evaluatePathInto(stateA, sampler, leg, (index - 1) / count, deviation, DEVIATION_JOIN_WINDOW);
        pa.copy(statePrev.position);
        const stateNow = evaluatePathInto(stateB, sampler, leg, q, deviation, DEVIATION_JOIN_WINDOW);
        pb.copy(stateNow.position);
        pathLength += pa.distanceTo(pb);
      }
    }

    void totalLength;
    return { peak, at, budget, pathLength };
  };

  let count = DEMAND_SAMPLES_START;
  let previous = scan(count);
  let current = previous;
  let maxRelativeChange = 0;

  while (count < DEMAND_SAMPLES_MAX) {
    count *= 2;
    current = scan(count);
    const scale = Math.max(previous.peak, current.peak, 1e-9);
    maxRelativeChange = Math.abs(current.peak - previous.peak) / scale;
    if (maxRelativeChange <= PEAK_CONVERGENCE) break;
    previous = current;
  }

  const capAtPeak =
    current.peak > 1e-12 ? tuning.orientation.maxTurnRate / (current.peak * safety) : Number.POSITIVE_INFINITY;

  return {
    samples: count,
    converged: maxRelativeChange <= PEAK_CONVERGENCE,
    maxRelativeChange,
    peakTurnPerArc: current.peak,
    peakAt: current.at,
    capSpeedAtPeak: capAtPeak,
    speedBudgetSeconds: current.budget,
    arcLength: leg.arcLength,
    pathLength: current.pathLength,
  };
}

/** 计划可行性：不允许「报告成功但其实没做到」。 */
export type MotionFeasibility =
  | 'FEASIBLE'
  | 'INFEASIBLE_DURATION_CEILING'
  | 'INFEASIBLE_TURN_RATE'
  | 'INFEASIBLE_SPEED_BUDGET';

export type MotionPlan = {
  strategy: MotionStrategyId;
  baseDuration: number;
  /** 转身预算要求的最短时长（秒）。 */
  requiredDuration: number;
  /** 实际采用的时长（秒）。 */
  plannedDuration: number;
  ceiling: number;
  capped: boolean;
  turn: {
    introDeg: number;
    cruiseDeg: number;
    outroDeg: number;
  };
  /** 四段的时间需求（秒）。 */
  budget: {
    intro: number;
    cruise: number;
    outro: number;
    introSettle: number;
    arrivalSettle: number;
  };
  windows: { introEnd: number; outroStart: number; outroSettleEnd: number };
  feasibility: MotionFeasibility;
  /** 到底哪一条限制在起作用：`none` 表示预算内自洽。 */
  limiting: 'none' | 'duration-ceiling' | 'turn-rate' | 'speed-budget';
  /** 差多少（秒）：`requiredDuration − plannedDuration`，可行时为 0。 */
  shortfallSeconds: number;
  /** 人读的说明（进报告与证据）。 */
  notes: string[];
  demand: DemandAnalysis;
};

/**
 * 给一段航段算计划账本。
 *
 * 与 `CameraMotion.resolveWindows` **同源**：同一个 `measureTurnBudget`、
 * 同一套窗口两轮迭代、同一个 `durationCeiling`。差别只在它是只读的、
 * 可对任意策略反复调用——生产路径不能为了「报告」而重算，量测可以。
 */
export function planMotion(input: {
  sampler: OrbitSampler;
  leg: OrbitLeg;
  tuning?: CameraTuning;
  startQuaternion: Quaternion;
  endQuaternion: Quaternion;
  endTravelDirection: Vector3;
  endForward: Vector3;
  /** 终点构图的视线落点：需求分析要用它做段尾收敛（与控制器同源）。 */
  endLookAt?: Vector3 | null;
  deviation?: Vector3 | null;
  strategy?: MotionStrategyId;
  speedShaping?: number;
  vMax?: number;
}): MotionPlan {
  const tuning = input.tuning ?? CAMERA_TUNING;
  const strategy = input.strategy ?? 'V0';
  const { orientation } = tuning;
  const leg = input.leg;
  const base = leg.duration;
  const ceiling = durationCeiling(base);
  const notes: string[] = [];

  const demand = analyzePathDemand(input.sampler, leg, tuning, input.deviation ?? null, {
    vMax: input.vMax,
    settleTarget: input.endLookAt ?? null,
    settleFrom: 0.7,
  });

  // —— 窗口 ↔ 时长两轮迭代（与 `CameraMotion.resolveWindows` 同一条链）——
  const easeOf = (value: number): number => positionProgress(null, value);
  let from = easeOf(CRUISE_BUDGET_FROM);
  let to = easeOf(CRUISE_BUDGET_TO);
  let outroFrom = 0.5;
  let budget: TurnBudget = { intro: 0, outro: 0, cruise: 0, steepest: 0 };
  let introSeconds = orientation.introMin;
  let outroSeconds = orientation.outroMin + 0.1;
  let settleOutro = 0.1;
  let required = base;
  let actual = base;
  let intro = 0.18;
  let outro = 0.72;

  for (let pass = 0; pass < 2; pass += 1) {
    budget = measureTurnBudget(
      input.sampler,
      leg,
      tuning,
      input.startQuaternion,
      input.endQuaternion,
      input.endTravelDirection,
      input.endForward,
      TURN_BUDGET_SAMPLES,
      { cruiseFrom: from, cruiseTo: to, outroFrom },
    );

    const requiredIntro = Math.min(
      orientation.introMax,
      Math.max(orientation.introMin, turnSeconds(budget.intro, orientation.maxTurnRate)),
    );
    const requiredOutro = Math.min(
      orientation.outroMax,
      Math.max(orientation.outroMin, turnSeconds(budget.outro, orientation.maxTurnRate)),
    );
    settleOutro = Math.min(0.45, Math.max(0.1, requiredOutro * 0.25));
    introSeconds = requiredIntro + 0.12;
    outroSeconds = requiredOutro + settleOutro;

    const steepestSeconds =
      (budget.steepest / orientation.maxTurnRate) * 3;
    const cruiseSeconds = Math.max(
      turnSeconds(budget.cruise, orientation.maxTurnRate),
      steepestSeconds,
    );
    required = introSeconds + outroSeconds + Math.max(orientation.minCruise, cruiseSeconds);
    actual = Math.max(base, Math.min(required, ceiling));

    intro = clamp(introSeconds / Math.max(1e-9, actual), 0.02, 0.6);
    outro = clamp(1 - outroSeconds / Math.max(1e-9, actual), 0.05, 0.98);
    if (intro > outro - 0.02) {
      const middle = (intro + outro) / 2;
      intro = middle - 0.01;
      outro = middle + 0.01;
    }
    from = easeOf(intro);
    to = easeOf(outro);
    outroFrom = Math.min(0.5, to);
  }

  const settleProgress = Math.min(
    Math.min(1, settleOutro / Math.max(1e-9, actual)),
    Math.max(0, (1 - outro) * 0.3),
  );

  // 可行性裁决：三条限制逐条判，取最紧的那条作 `limiting`。
  const requiredOver = required - ceiling;
  const speedOver = demand.speedBudgetSeconds - actual;
  let feasibility: MotionFeasibility = 'FEASIBLE';
  let limiting: MotionPlan['limiting'] = 'none';
  let shortfallSeconds = 0;

  if (requiredOver > 1e-6) {
    feasibility = 'INFEASIBLE_DURATION_CEILING';
    limiting = 'duration-ceiling';
    shortfallSeconds = Math.max(0, required - actual);
    notes.push(
      `转身预算需要 ${required.toFixed(2)} s，天花板 ${ceiling.toFixed(2)} s（base ${base.toFixed(2)} s）。`,
    );
  } else if (speedOver > 1e-6) {
    feasibility = 'INFEASIBLE_SPEED_BUDGET';
    limiting = 'speed-budget';
    shortfallSeconds = speedOver;
    notes.push(
      `按速度上限积分需要 ${demand.speedBudgetSeconds.toFixed(2)} s，实际 ${actual.toFixed(2)} s。`,
    );
  }

  if (demand.peakTurnPerArc > 0 && demand.capSpeedAtPeak < 1.2) {
    notes.push(
      `峰值需求 ${demand.peakTurnPerArc.toFixed(3)} rad/u 要求速度降到 ${demand.capSpeedAtPeak.toFixed(2)} u/s（位置 q=${demand.peakAt.toFixed(3)}）。`,
    );
  }
  if (!demand.converged) {
    notes.push(
      `需求峰值未收敛：加密到 ${demand.samples} 点仍有 ${(demand.maxRelativeChange * 100).toFixed(2)}% 变化。`,
    );
  }
  if (strategy === 'V1' || strategy === 'V3') {
    notes.push('候选策略：时长不变时只能重分配时间，直道速度会上升（`#12` POLICY_PENDING）。');
  }

  return {
    strategy,
    baseDuration: base,
    requiredDuration: required,
    plannedDuration: actual,
    ceiling,
    capped: requiredOver > 1e-6,
    turn: {
      introDeg: (budget.intro * 180) / Math.PI,
      cruiseDeg: (budget.cruise * 180) / Math.PI,
      outroDeg: (budget.outro * 180) / Math.PI,
    },
    budget: {
      intro: introSeconds - 0.12,
      cruise: Math.max(orientation.minCruise, required - introSeconds - outroSeconds),
      outro: outroSeconds - settleOutro,
      introSettle: 0.12,
      arrivalSettle: settleProgress * actual,
    },
    windows: {
      introEnd: intro,
      outroStart: outro,
      outroSettleEnd: Math.min(1, 1 - settleProgress),
    },
    feasibility,
    limiting,
    shortfallSeconds,
    notes,
    demand,
  };
}

/** 转身角 → 需要多少秒（与 `CameraMotion.turnSeconds` 同一口径：峰值 1.5×、余量 1.15）。 */
export function turnSeconds(radians: number, maxTurnRate: number): number {
  if (!(maxTurnRate > 0)) return 0;
  return (radians / maxTurnRate) * 1.5 * 1.15;
}
