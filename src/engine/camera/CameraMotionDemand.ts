import { Quaternion, Vector3 } from 'three';

import { smoothstep } from '../math/easing';
import type { OrbitLeg } from '../orbit/OrbitPlan';
import type { LookField, MotionPathSource } from './MotionPathSource';
import { CAMERA_TUNING, type CameraTuning } from './CameraConfig';
import { resolveLookAhead, resolveLookFieldTarget, type LookAheadSettle } from './CameraLookAhead';
import { createPathState, evaluatePathInto, JOIN_WINDOW } from './CameraPathEvaluation';
import {
  basisQuaternion,
  minimalArcRotation,
  orthonormalizeUp,
  quaternionAngleStable,
} from './CameraRotation';

/**
 * 时间需求的**可信量测**（CAMERA-03-C-R1 / R1-01）。
 *
 * ## 它替换掉了什么
 *
 * C 阶段的 `analyzePathDemand` 有三处量测缺陷（F28 / F31）：
 *
 * 1. **量纲混用**：角度密度按**镜头实际路径**的差分弧长算（`|P(q+h) − P(q−h)|`），
 *    积分却乘 `leg.arcLength`（轨道弧长）。伴轨偏移让镜头路径比轨道长 1.4–3 倍，
 *    两段弧长混着用，需求时长就没有确定含义。
 * 2. **端点欠积分**：循环从 `i = 1` 起、只累加到 `count − 1`，首尾各半个区间从未进入
 *    积分；`q ≈ 0` 与 `q ≈ 1` 恰好是出发/抵达融合的所在，那正是最需要时间的两段。
 * 3. **32 点上最陡步 × 32 当连续上界**：`steepest` 是「一步转角 × 步数」，
 *    它不是任何连续区间的上界（折角宽度小于步长时会被低估，加密后又发散）。
 *    实测把一段 1.5 s 的航段推到 40 s，又或者只给出 8.54–113.12 s 的上下界。
 *
 * ## 本模块的坐标系
 *
 * | 记号 | 含义 | 字段 |
 * | --- | --- | --- |
 * | `q` | 航段归一化**空间**进度 0→1 | `q` |
 * | `sRail` | `q · arcLength`：轨道物理弧长 | `sRail` |
 * | `sCamera` | `∫‖dP‖`：镜头实际路径弧长（逐点累积） | `sCamera` |
 * | `P(q)` | 实际位置 `R + O + D` | `position` |
 * | `Q(q)` | 计划朝向（平行传输标架 + 两段融合，不含阻尼/限速） | `quaternion` |
 * | `t` | 航段局部**时间**：由 `sCamera` 与速度决定，本模块只给需求 | — |
 *
 * ## 三条硬规则
 *
 * - **密度与积分必须同一弧长**：角度密度除以 `ΔsCamera`，时长按 `ΔsCamera / cap` 累加。
 *   不许再出现「镜头路径的角度密度 × 轨道弧长」。
 * - **方向角与完整四元数分开**：滚转需求只能在四元数口径里看见；
 *   方向角口径是「构图朝向」的下界，两者都报，取更紧的。
 * - **退化点不得按零需求处理**：`valid=false` 的区间不参与积分，但会让 `complete=false`；
 *   调用方据此报 `UNRESOLVED_NUMERICS`，而不是把「量不出来」当成「不需要时间」。
 *
 * 纯函数：不读墙钟、不读 DOM、不写全局状态。
 */

/** 一个采样点上的**全部**几何事实（生产与夹具共用同一种结构）。 */
export type DemandFrame = {
  /** 归一化空间进度。 */
  q: number;
  /** 轨道物理弧长位置 `q · arcLength`。 */
  sRail: number;
  /** 镜头实际路径弧长（从段首累积，世界单位）。 */
  sCamera: number;
  /** 实际位置 `P`。 */
  position: Vector3;
  /** 前视方向（单位向量）。 */
  direction: Vector3;
  /** 计划朝向 `Q`（平行传输标架 + 出发/抵达融合）。 */
  quaternion: Quaternion;
  /** 前视方向是否可定义（`false` = 落点与镜头重合等退化）。 */
  directionValid: boolean;
  /** 朝向是否可定义（目前恒为 true；保留给夹具显式制造退化）。 */
  quaternionValid: boolean;
};

/** 需求分析的产物：**只有积分与收敛事实**，不含任何「最陡步 × 步数」外推。 */
export type DemandIntegral = {
  /** 最终采样点数。 */
  samples: number;
  /**
   * 加密是否收敛：相邻两档 `requiredSeconds` 相对差 ≤ `DEMAND_CONVERGENCE`。
   *
   * 收敛的是**积分**，不是峰值。积分对折角只差 O(1/n)，收敛比峰值快得多，
   * 也更接近「这一段到底要多久」这个问题本身。
   */
  converged: boolean;
  /** 相邻两档的最大相对变化（诊断「收敛到什么程度」）。 */
  maxRelativeChange: number;
  /** 轨道弧长（世界单位）。 */
  railLength: number;
  /** 镜头实际路径长度（世界单位，逐点折线积分）。 */
  cameraLength: number;
  /**
   * **四元数口径**的最短可行时长（秒）：
   * `Σ max(Δθ_quat / maxTurnRate, ΔsCamera / vMax)`。
   *
   * 它同时吃掉「转向需求」与「绝对速度上限」，且是**逐区间**的：
   * 某个折角要多花时间，不会平摊到整段，也不会被全局峰值一票否决。
   */
  requiredSeconds: number;
  /** 只按方向角（不含滚转）算的同一积分：构图朝向需求的下界。 */
  requiredSecondsDirection: number;
  /** 每单位**镜头路径**弧长的方向转角峰值（rad / u）。 */
  peakDirectionPerCamera: number;
  /** 每单位**镜头路径**弧长的四元数转角峰值（rad / u，含滚转）。 */
  peakQuaternionPerCamera: number;
  /** 峰值所在的空间进度。 */
  peakAt: number;
  /** 因退化被排除的区间数（> 0 ⇒ `complete = false`，需求是**下界**）。 */
  invalidIntervals: number;
  /** 是否所有区间都可量（`invalidIntervals === 0`）。 */
  complete: boolean;
  /** 需求使用的绝对速度上限（世界单位 / 秒）。 */
  vMax: number;
  /** 需求使用的角速度上限（rad / s）。 */
  maxTurnRate: number;
};

/** 加密收敛判据：相邻两档积分相对差 ≤ 0.5%。 */
export const DEMAND_CONVERGENCE = 0.005;

/** 自适应加密的起点与上限（点数）。 */
export const DEMAND_START_SAMPLES = 64;
export const DEMAND_MAX_SAMPLES = 8192;

/** 单个区间可用的最小镜头弧长（世界单位）：低于它不参与峰值，但计入退化。 */
export const MIN_CAMERA_ARC = 1e-6;

/** 构造采样帧的入参（生产路径）。 */
export type LegFramesInput = {
  sampler: MotionPathSource;
  leg: OrbitLeg;
  tuning?: CameraTuning;
  /** 起点偏离补偿（满额值，未按 q 衰减）。 */
  deviation?: Vector3 | null;
  /** 起飞那一刻的真实姿态：`Q(0)` 的融合起点。 */
  startQuaternion: Quaternion;
  /** 抵达构图的目标姿态：`Q(1)` 的融合终点。 */
  endQuaternion: Quaternion;
  /** 出发融合结束的进度（公开窗口）。 */
  introEnd: number;
  /** 抵达融合开始的进度。 */
  outroStart: number;
  /** 抵达融合真正结束的进度（收尾窗口起点）。 */
  outroSettleEnd: number;
  /** 段尾前视收敛的构图点；`null` = 不做收敛（历史口径）。 */
  settleTarget?: Vector3 | null;
  /** 采样点数（`buildLegFrames` 用；`analyzeLegDemand` 自己覆盖它）。 */
  count?: number;
  /**
   * 前视**方向场**（G4 / G5 等候选专用）。
   *
   * 省略时走「沿金轨的前视」——也就是 G2 / 生产路径。给了它，需求积分
   * 与控制器就必须用同一条方向场，否则时长预算按旧前视定、执行按新前视走。
   */
  lookField?: LookField | null;
};

/**
 * 沿一段航段采样 `Q(q)` 与 `P(q)`。
 *
 * 为什么 `Q` 必须**顺序**算而不是逐点独立算：平行传输是路径相关的
 * （上方向靠最小弧搬运）。逐点从起点重建会让滚转在折角处跳变。
 *
 * 融合与 `CameraOrientationSolver.solve` 的 ①②④ 同一条规则，但**不含阻尼与限速**：
 * 这里要的是「需求轨迹」，不是「限速后的交付轨迹」。用交付轨迹算需求会循环。
 */
export function buildLegFrames(input: LegFramesInput): DemandFrame[] {
  const tuning = input.tuning ?? CAMERA_TUNING;
  const count = Math.max(1, Math.round(input.count ?? DEMAND_START_SAMPLES));
  const state = createPathState();
  const look = { target: new Vector3(), u: null as number | null, distance: 0, requested: 0 };
  const settle: LookAheadSettle | null = input.settleTarget
    ? {
        target: input.settleTarget,
        from: input.outroStart,
        to: input.outroSettleEnd,
        progress: 0,
      }
    : null;

  const forward = new Vector3(0, 0, -1).applyQuaternion(input.startQuaternion).normalize();
  const up = new Vector3(0, 1, 0).applyQuaternion(input.startQuaternion).normalize();
  orthonormalizeUp(forward, up, up);

  const basis = new Quaternion();
  const rotation = new Quaternion();
  const target = new Quaternion();
  const blended = new Quaternion();
  const direction = new Vector3();

  const frames: DemandFrame[] = [];
  let sCamera = 0;
  const previous = new Vector3();

  for (let index = 0; index <= count; index += 1) {
    const q = index / count;
    const path = evaluatePathInto(state, input.sampler, input.leg, q, input.deviation ?? null, JOIN_WINDOW, tuning);

    if (settle) settle.progress = q;
    if (input.lookField) {
      // 方向场：方向来自候选，距离仍按速度给，段尾仍混向构图点。
      resolveLookFieldTarget(
        input.lookField,
        q,
        path.position,
        tuning.cruiseSpeed,
        tuning,
        look.target,
        settle,
      );
      look.u = path.u;
      look.distance = look.target.distanceTo(path.position);
      look.requested = look.distance;
    } else {
      resolveLookAhead(
        input.sampler,
        input.leg,
        path.position,
        path.u,
        tuning.cruiseSpeed,
        tuning,
        look,
        settle,
      );
    }

    direction.subVectors(look.target, path.position);
    const directionValid = direction.lengthSq() > 1e-18;
    if (directionValid) direction.normalize();

    // ① 平行传输：只搬上方向（与求解器逐位同源）。
    if (directionValid) {
      minimalArcRotation(forward, direction, rotation);
      up.applyQuaternion(rotation);
      orthonormalizeUp(direction, up, up);
      forward.copy(direction);
    }
    basisQuaternion(forward, up, basis);

    // ④ 两段融合（不含阻尼、不含限速）。
    const intro = smoothstep(0, Math.max(1e-4, input.introEnd), q);
    target.copy(intro < 1 ? input.startQuaternion : basis);
    if (intro < 1) target.slerp(basis, intro);

    const outroEnd = Math.min(1, Math.max(input.outroStart + 1e-6, input.outroSettleEnd));
    const outro = smoothstep(Math.min(1, input.outroStart), outroEnd, q);
    if (outro > 0) {
      blended.copy(target).slerp(input.endQuaternion, outro);
      target.copy(blended);
    }

    if (index > 0) sCamera += previous.distanceTo(path.position);
    previous.copy(path.position);

    frames.push({
      q,
      sRail: path.arc,
      sCamera,
      position: path.position.clone(),
      direction: direction.clone(),
      quaternion: target.clone(),
      directionValid,
      quaternionValid: true,
    });
  }

  return frames;
}

/**
 * 从采样帧算需求积分。
 *
 * 端点**必须**参与：区间就是 `[frame[i−1], frame[i]]`，`i` 从 1 到 `n`。
 * 这是 C 阶段漏掉的首尾半区间（F31）。整段 `[0, 1]` 因此被完整覆盖。
 */
export function integrateFrames(
  frames: readonly DemandFrame[],
  options: { vMax?: number; maxTurnRate?: number } = {},
): DemandIntegral {
  return integrateFramesDetailed(frames, options).integral;
}

/**
 * 逐区间时间 `dt_i = max(Δθ/ω, Δs/v)`（CAMERA-03-C-R2 / E01）。
 *
 * ## 为什么必须和积分一起给
 *
 * E01 的毛病是「需求积分正确、实际时间映射错误」两套算法：需求按 `ΔsCamera`
 * 积分，映射却按 `1/count` 对 `q` 加权——等 `q` 区间不等弧长，于是时间表
 * 与需求曲线不是同一条东西。修法不是「把映射也写对」，而是**只留一次计算**：
 * 这张逐区间数组就是需求积分本身，映射只能对它的累积和做归一化。
 *
 * `ds` 与 `dQuat` 同时留下，是为了让「参考速度」（E02 的相对上限）能由同一次
 * 量测定义：`v_ref,i = ds_i / dt_i`。没有它，相对上限只能再算一份，又分叉。
 */
export type IntervalReport = {
  /** 区间数（= `frames.length − 1`）。 */
  count: number;
  /** `dt_i`（秒）：长度 `count`，`i` 对应区间 `[i, i+1]`。 */
  seconds: Float64Array;
  /** `ds_i`（镜头路径弧长）。 */
  cameraArc: Float64Array;
  /** `Δθ_i`（四元数转角，rad）。 */
  quaternionAngle: Float64Array;
  /** 该区间是否可量（退化区间为 false，`dt` 仍按速度下限给值）。 */
  valid: Uint8Array;
};

/** 需求积分 + 逐区间明细：**同一个循环**产出，二者不可能分叉。 */
export type DetailedIntegral = { integral: DemandIntegral; intervals: IntervalReport };

/**
 * 需求积分与逐区间时间的**唯一实现**。
 *
 * 端点必须参与：区间就是 `[frame[i−1], frame[i]]`，`i` 从 1 到 `n`（F31）。
 */
export function integrateFramesDetailed(
  frames: readonly DemandFrame[],
  options: { vMax?: number; maxTurnRate?: number } = {},
): DetailedIntegral {
  const vMax = Math.max(1e-6, options.vMax ?? 40);
  const maxTurnRate = Math.max(1e-6, options.maxTurnRate ?? CAMERA_TUNING.orientation.maxTurnRate);

  let requiredSeconds = 0;
  let requiredSecondsDirection = 0;
  let peakDirection = 0;
  let peakQuaternion = 0;
  let peakAt = 0;
  let invalidIntervals = 0;

  const count = Math.max(0, frames.length - 1);
  const seconds = new Float64Array(count);
  const cameraArc = new Float64Array(count);
  const quaternionAngles = new Float64Array(count);
  const valid = new Uint8Array(count);

  for (let index = 1; index < frames.length; index += 1) {
    const before = frames[index - 1]!;
    const after = frames[index]!;
    const ds = Math.max(0, after.sCamera - before.sCamera);
    const slot = index - 1;
    cameraArc[slot] = ds;

    // 退化到「同一点」的区间：确实没有可走的距离，`dt = 0` 是物理事实，
    // 但**必须**计入退化（`complete = false`），否则「量不出来」会被读成
    // 「不需要时间」。它不能 `continue`，否则时间表里会缺一格，
    // 归一化后等于把这一段的时间摊给别的区间——E01 禁止的正是这种隐性重分配。
    if (!(ds > MIN_CAMERA_ARC)) {
      invalidIntervals += 1;
      seconds[slot] = 0;
      continue;
    }

    const directionAngle = before.direction.angleTo(after.direction);
    const quaternionAngle = before.quaternionValid && after.quaternionValid
      ? quaternionAngleStable(before.quaternion, after.quaternion)
      : Number.NaN;

    const directionValid = before.directionValid && after.directionValid;

    if (!directionValid) {
      // 方向不可量但位置在动：**按速度下限给时间**，不当作零需求。
      // 时长因此只是下界，`complete = false` 会把这件事报出去。
      invalidIntervals += 1;
      seconds[slot] = ds / vMax;
      continue;
    }

    if (Number.isFinite(quaternionAngle)) {
      quaternionAngles[slot] = quaternionAngle;
      valid[slot] = 1;
      seconds[slot] = Math.max(quaternionAngle / maxTurnRate, ds / vMax);
      requiredSeconds += seconds[slot]!;
      const perCamera = quaternionAngle / ds;
      if (perCamera > peakQuaternion) {
        peakQuaternion = perCamera;
        peakAt = after.q;
      }
    } else {
      // 四元数不可量：只保证速度下限，并如实计入退化。
      invalidIntervals += 1;
      seconds[slot] = ds / vMax;
    }

    // 方向口径**必须显式按自己的退化判据**，不能沿用四元数的结果。
    requiredSecondsDirection += Math.max(directionAngle / maxTurnRate, ds / vMax);
    const perCameraDirection = directionAngle / ds;
    if (perCameraDirection > peakDirection) peakDirection = perCameraDirection;
  }

  return {
    integral: {
      samples: frames.length - 1,
      converged: false,
      maxRelativeChange: Number.POSITIVE_INFINITY,
      railLength: frames.length > 0 ? frames[frames.length - 1]!.sRail : 0,
      cameraLength: frames.length > 0 ? frames[frames.length - 1]!.sCamera : 0,
      requiredSeconds,
      requiredSecondsDirection,
      peakDirectionPerCamera: peakDirection,
      peakQuaternionPerCamera: peakQuaternion,
      peakAt,
      invalidIntervals,
      complete: invalidIntervals === 0,
      vMax,
      maxTurnRate,
    },
    intervals: { count, seconds, cameraArc, quaternionAngle: quaternionAngles, valid },
  };
}

/**
 * 自适应求需求积分，直到**积分**收敛。
 *
 * 为什么收敛的是积分而不是峰值：峰值在折角上是 O(1/Δs) 的，加密会一直变大
 * （C 阶段的 1619 rad/u 与 8192 点不收敛都是这个）；而积分是 O(1) 的，
 * 它才是「需要多少时间」的答案。峰值仍然报出来（诊断用），但不作为收敛判据。
 */
export function analyzeLegDemand(
  input: LegFramesInput,
  options: {
    vMax?: number;
    maxTurnRate?: number;
    /**
     * 采样上限覆盖（**仅测试与诊断**）。生产恒为 `DEMAND_MAX_SAMPLES`。
     *
     * 为什么要有这个口子：`converged === false` 这条分支在 42 条生产腿上
     * 可能一次都不触发（实测 V4 下 `UNRESOLVED_NUMERICS = 0`），于是
     * 「不收敛要被如实标记」这条判据**没有被执行的样例**——变异探针
     * `R1-NC4`（把 `converged` 恒置 true）因此判 `SURVIVED`。允许把上限
     * 压低，就能在真实航段上稳定制造「未收敛」，判据才有判别力。
     */
    maxSamples?: number;
  } = {},
): DemandIntegral {
  return analyzeLegDemandDetailed(input, options).integral;
}

/** 需求分析的全量产物：积分、采样帧与逐区间时间（E01 的单一口径）。 */
export type DemandAnalysis = {
  integral: DemandIntegral;
  /** 收敛档位上的采样帧（映射表只能由它建）。 */
  frames: DemandFrame[];
  intervals: IntervalReport;
};

/**
 * 自适应求需求，并**保留收敛档位的采样帧与逐区间时间**。
 *
 * E01 的关闭方式就是这个函数：规划器从这里拿到 `frames`，
 * 时间表只允许对 `intervals.seconds` 做累积归一化。于是「需求用一套、
 * 映射用另一套」在类型上就写不出来——`buildPlannedMapping` 只接受
 * `DemandAnalysis`，不接受任意重采样。
 */
export function analyzeLegDemandDetailed(
  input: LegFramesInput,
  options: {
    vMax?: number;
    maxTurnRate?: number;
    maxSamples?: number;
  } = {},
): DemandAnalysis {
  const limit = Math.max(DEMAND_START_SAMPLES, options.maxSamples ?? DEMAND_MAX_SAMPLES);
  let count = DEMAND_START_SAMPLES;
  let frames = buildLegFrames({ ...input, count });
  let detailed = integrateFramesDetailed(frames, options);
  let previous = detailed.integral;
  // 初值必须是 `Infinity` 而不是 0：一次都没加密过的积分，**不知道**自己收敛没有。
  // 原先写 0 的时候，`maxSamples <= DEMAND_START_SAMPLES` 会让循环一次都不跑，
  // 于是「未加密」被读成「变化 0% ⇒ 已收敛」——这正是 R1-09 负对照④要抓的
  // 「忽略未收敛采样」，而它当时藏在**自己的实现**里（实测 42 条腿全部
  // `converged: true, maxRelativeChange: 0`）。
  let maxRelativeChange = Number.POSITIVE_INFINITY;

  while (count < limit) {
    count *= 2;
    frames = buildLegFrames({ ...input, count });
    detailed = integrateFramesDetailed(frames, options);
    const scale = Math.max(previous.requiredSeconds, detailed.integral.requiredSeconds, 1e-9);
    maxRelativeChange = Math.abs(detailed.integral.requiredSeconds - previous.requiredSeconds) / scale;
    if (maxRelativeChange <= DEMAND_CONVERGENCE) break;
    previous = detailed.integral;
  }

  return {
    integral: {
      ...detailed.integral,
      converged: maxRelativeChange <= DEMAND_CONVERGENCE,
      maxRelativeChange,
    },
    frames,
    intervals: detailed.intervals,
  };
}

/**
 * 解析夹具用：从**逐点函数**构造采样帧（不经过轨道/采样器）。
 *
 * 它存在的理由只有一个：让「数值结果 = 已知解析结果」可以被证明。
 * 生产线不走这里，所以它没有 settle / deviation / 伴轨概念——
 * 测试要自己把它们写进 `positionAt`。
 */
export type AnalyticProbe = {
  positionAt: (q: number, out: Vector3) => Vector3;
  directionAt: (q: number, position: Vector3, out: Vector3) => Vector3;
  quaternionAt: (q: number, out: Quaternion) => Quaternion;
  /** 轨道弧长（报告用）。 */
  railLength: number;
};

export function framesFromProbe(probe: AnalyticProbe, count = 1024): DemandFrame[] {
  const frames: DemandFrame[] = [];
  const position = new Vector3();
  const direction = new Vector3();
  const quaternion = new Quaternion();
  let sCamera = 0;
  const previous = new Vector3();

  for (let index = 0; index <= count; index += 1) {
    const q = index / count;
    probe.positionAt(q, position);
    if (index > 0) sCamera += previous.distanceTo(position);
    previous.copy(position);

    probe.directionAt(q, position, direction);
    const directionValid = direction.lengthSq() > 1e-18;
    if (directionValid) direction.normalize();

    probe.quaternionAt(q, quaternion);

    frames.push({
      q,
      sRail: probe.railLength * q,
      sCamera,
      position: position.clone(),
      direction: direction.clone(),
      quaternion: quaternion.clone(),
      directionValid,
      quaternionValid: true,
    });
  }

  return frames;
}

/**
 * 历史实验值的**降级记录**（R1-01 明确要求保留、但不再作严格上下界）。
 *
 * 它们来自 C 阶段的 `steepest` 外推（32 点最陡步 × 32）与逐点积分两套口径，
 * 相差三个数量级。保留是为了让复审能对账，不是为了继续使用。
 */
export const LEGACY_TIME_ESTIMATE = Object.freeze({
  lowerSeconds: 8.54,
  upperSeconds: 113.12,
  note: 'C 阶段旧估算（steepest × count 外推与逐点积分混用）；已被 R1-01 的积分口径取代，不再作为严格上下界。',
});
