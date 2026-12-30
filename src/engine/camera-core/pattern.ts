import { Vector3 } from 'three';

import { CAMERA_TUNING, type CameraTuning } from '../camera/CameraConfig';
import { createOrbitPlan, type OrbitPlan } from '../orbit/OrbitPlan';
import { createG11Track } from '../orbit/G11Track';
import { createSeededRandom } from '../starfield/generateStars';
import { createTrackNetwork, type TrackNetwork } from './network';

/**
 * G13 七顶点随机图案（用户 2026-12-29 授权：「七个顶点可以随机
 * 生成一个图案」）。只在 G13 候选生效；旧候选与正式默认仍用
 * 原布局，金色星轨随图案协调更新（同一 OrbitPlan 派生）。
 *
 * 生成方法：确定性种子（mulberry32，同种子同图案可复现）+
 * 最小间距拒绝采样（Poisson-disk 思想：任意两顶点距离 ≥ r，
 * Bridson 2007 的硬约束；只有 7 个点，dart-throwing 足够，
 * 不引入网格加速）。顶点落在与原布局同量级的体积内
 * （沿 -z 纵深排布、x/y 交替起伏），保证主线大外圈闭环的
 * 少弯折形态不劣于 G11 量级；生成后逐项量测（总曲率/方向
 * 反转/最小半径/自交净空/停靠距离），不合格继续抽同一种子流
 * 的下一组（确定性不变）。
 */

export const G13_DEFAULT_SEED = 20261229;

/** 图案变体：g13 = 旧交替左右图案（G13/G14 对照保留）；g15 = 无尖角图案。 */
export type StarPatternVariant = 'g13' | 'g15' | 'g17';

/**
 * G15 无尖角硬约束（用户 2026-12-29：「不要有这种小角度的」）。
 *
 * 旧图案 x 逐颗交替左右（±3.5–9.5u）而 z 只退 10.5u，相邻弦
 * 方向夹角中位 114°、顶点内角中位仅 66°（60 种子实测最小
 * 54°）；金轨是穿过顶点的 centripetal Catmull-Rom（Yuksel et
 * al. 2011 保证段内无尖点/自交，但不限制顶点处转角集中度），
 * 于是 2u 窗口内切向转角中位 77°、金轨最小半径中位仅 1.1u，
 * 俯视图就是一串尖角。主线大外圈本身没问题（最小半径中位
 * 14.3u）。G15 因此在**生成层**加硬约束（曲率上限 κ≤1/Rmin
 * 的最小转弯半径思想，连续曲率路径规划通用口径）：
 * 顶点内角、俯视内角、金轨切向转角集中度、金轨最小半径、
 * 主线最小半径全部达标才接受该组图案，不达标继续抽同一种子流。
 */
export const G15_SHARP_FREE_LIMITS = {
  minInteriorDeg: 128,
  minTopInteriorDeg: 128,
  goldMaxTurn2uDeg: 30,
  goldMinRadius: 4,
  mainMinRadius: 11,
  minSeparation: 11,
} as const;

/**
 * G17 大角度图案（用户 2026-12-30 真机确认 G16 后：「现在角度
 * 很小，视觉冲击不好」）。G15 图案实测（24 种子）：相邻弦最大
 * 转角中位仅 24.6°、航向摆幅中位 47°、x 跨度中位 13.4u、
 * y 跨度中位 5.9u、脊线 Rmin 中位 18.4u——一条缓弧，太平。
 *
 * G17 把弯曲幅度整体加大：x 谐波幅值/频率与 y 起伏幅值/频率
 * 同步提高，路线呈明显 S 弯 + 高低起伏；同时守无尖点硬约束：
 * - 顶点内角下限 112°（G13 尖角图案中位仅 66°，112° 仍远离
 *   尖点；比 G15 的 128° 放宽换取转角幅度，取舍如实记录）；
 * - 俯视内角下限 108°、金轨 2u 转角 ≤34°、金轨 Rmin ≥3.5u
 *   （曲率上限口径，防转角集中成尖）；
 * - 冲击力下限（不只是放宽上限）：最大弦转角 ≥38°、航向
 *   摆幅 ≥85°、x 跨度 ≥19u、y 跨度 ≥8.5u、俯仰摆幅 ≥26°、
 *   航向反转 ≥1 次（真 S 弯，不是单侧大弧）。
 * 采样器探索（4000 组）：通过率约 38%，接受组最大转角中位
 * 约 59°、航向摆幅中位约 94°、x 跨度中位约 21.6u。
 */
export const G17_BOLD_LIMITS = {
  minInteriorDeg: 112,
  minTopInteriorDeg: 108,
  goldMaxTurn2uDeg: 34,
  goldMinRadius: 3.5,
  minSeparation: 11,
  minMaxChordTurnDeg: 38,
  minHeadingSwingDeg: 85,
  minPitchSwingDeg: 26,
  minXSpan: 19,
  minYSpan: 8.5,
  minHeadingReversals: 1,
} as const;

export type StarPattern = {
  seed: number;
  /** 尝试次数（1 = 第一组就合格）。 */
  attempts: number;
  /** 节点 id → 图案位置（访问顺序即传入顺序）。 */
  positions: ReadonlyMap<string, Vector3>;
  /** 图案金轨计划（访问顺序锚点）。 */
  plan: OrbitPlan;
  /** 图案主线/双车道/停靠网络（与摄影机共用）。 */
  network: TrackNetwork;
  metrics: {
    minSeparation: number;
    totalCurvature: number;
    directionReversals: number;
    minRadius: number;
    selfClearance: number;
    dockDistanceMin: number;
    dockDistanceMax: number;
    mainlineLength: number;
    /** 顶点最小内角（3D，度）：越小越尖。 */
    minInteriorDeg: number;
    /** 顶点最小俯视内角（XZ 投影，度）：截图里看到的尖角口径。 */
    minTopInteriorDeg: number;
    /** 相邻弦最大转角（度）= 180 − 最小内角（同口径）。 */
    maxChordTurnDeg: number;
    /** 金轨任意 2u 窗口内切向最大转角（度）：转角集中度。 */
    goldMaxTurn2uDeg: number;
    /** 金轨最小转弯半径（u）= 1/曲率峰值。 */
    goldMinRadius: number;
    /** 图案 x 跨度（u）：横向张开程度。 */
    xSpan: number;
    /** 图案 y 跨度（u）：高低起伏程度。 */
    ySpan: number;
    /** 相邻弦俯视航向摆幅（度）：路线左右摆动幅度。 */
    headingSwingDeg: number;
    /** 相邻弦俯仰角摆幅（度）：路线上下起伏幅度。 */
    pitchSwingDeg: number;
    /** 航向转向反转次数：≥1 = S 弯（左右都弯）。 */
    headingReversals: number;
  };
};

const MIN_SEPARATION = 14;

function samplePositions(random: () => number, count: number): Vector3[] | null {
  const points: Vector3[] = [];
  for (let index = 0; index < count; index += 1) {
    let placed: Vector3 | null = null;
    for (let attempt = 0; attempt < 240 && !placed; attempt += 1) {
      // 纵深排布与原布局同量级：z 逐颗后退约 10.5u 并抖动，
      // x 交替左右、y 起伏；图案因此仍是「浅弧纵深」而非一团。
      const side = index === 0 || index === count - 1
        ? (random() - 0.5) * 6
        : (index % 2 === 1 ? 1 : -1) * (3.5 + random() * 6);
      const candidate = new Vector3(
        side + (random() - 0.5) * 3,
        (random() - 0.5) * 8.6,
        -index * 10.5 + (random() - 0.5) * 5,
      );
      if (points.every((point) => point.distanceTo(candidate) >= MIN_SEPARATION)) {
        placed = candidate;
      }
    }
    if (!placed) return null;
    points.push(placed);
  }
  return points;
}

function angleDeg(a: Vector3, b: Vector3): number {
  const denom = a.length() * b.length();
  if (denom < 1e-12) return 0;
  const cos = Math.max(-1, Math.min(1, a.dot(b) / denom));
  return (Math.acos(cos) * 180) / Math.PI;
}

/** 图案折线尖角指标（便宜，先于建 plan/network 做拒绝）。 */
export function patternSharpness(points: readonly Vector3[]): {
  minInteriorDeg: number;
  minTopInteriorDeg: number;
  maxChordTurnDeg: number;
  minSeparation: number;
} {
  let minInteriorDeg = 180;
  let minTopInteriorDeg = 180;
  let maxChordTurnDeg = 0;
  let minSeparation = Number.POSITIVE_INFINITY;
  for (let i = 0; i < points.length; i += 1) {
    for (let j = i + 1; j < points.length; j += 1) {
      minSeparation = Math.min(minSeparation, points[i]!.distanceTo(points[j]!));
    }
  }
  for (let i = 1; i < points.length - 1; i += 1) {
    const incoming = points[i]!.clone().sub(points[i - 1]!);
    const outgoing = points[i + 1]!.clone().sub(points[i]!);
    minInteriorDeg = Math.min(
      minInteriorDeg,
      angleDeg(incoming.clone().negate(), outgoing),
    );
    minTopInteriorDeg = Math.min(
      minTopInteriorDeg,
      angleDeg(
        new Vector3(-incoming.x, 0, -incoming.z),
        new Vector3(outgoing.x, 0, outgoing.z),
      ),
    );
    maxChordTurnDeg = Math.max(maxChordTurnDeg, angleDeg(incoming, outgoing));
  }
  return { minInteriorDeg, minTopInteriorDeg, maxChordTurnDeg, minSeparation };
}

/** 图案视觉冲击指标（便宜，生成层拒绝采样用）：跨度/航向/俯仰摆幅。 */
export function patternImpact(points: readonly Vector3[]): {
  xSpan: number;
  ySpan: number;
  headingSwingDeg: number;
  pitchSwingDeg: number;
  headingReversals: number;
} {
  const xs = points.map((point) => point.x);
  const ys = points.map((point) => point.y);
  const headings: number[] = [];
  const pitches: number[] = [];
  for (let i = 0; i < points.length - 1; i += 1) {
    const d = points[i + 1]!.clone().sub(points[i]!);
    headings.push((Math.atan2(d.x, -d.z) * 180) / Math.PI);
    pitches.push((Math.atan2(d.y, Math.hypot(d.x, d.z)) * 180) / Math.PI);
  }
  let headingReversals = 0;
  let prevSign = 0;
  for (let i = 1; i < headings.length; i += 1) {
    const sign = Math.sign(headings[i]! - headings[i - 1]!);
    if (sign !== 0 && prevSign !== 0 && sign !== prevSign) headingReversals += 1;
    if (sign !== 0) prevSign = sign;
  }
  return {
    xSpan: Math.max(...xs) - Math.min(...xs),
    ySpan: Math.max(...ys) - Math.min(...ys),
    headingSwingDeg: Math.max(...headings) - Math.min(...headings),
    pitchSwingDeg: Math.max(...pitches) - Math.min(...pitches),
    headingReversals,
  };
}

/** 金轨（穿顶点样条）转角集中度与最小半径：等弧长采样切向。 */
export function goldTrailSharpness(plan: OrbitPlan): {
  goldMaxTurn2uDeg: number;
  goldMinRadius: number;
} {
  const samples = 800;
  const step = plan.totalLength / samples;
  const tangents: Vector3[] = [];
  for (let i = 0; i <= samples; i += 1) {
    tangents.push(plan.curve.getTangentAt(i / samples, new Vector3()));
  }
  const window = Math.max(1, Math.round(2 / step));
  let goldMaxTurn2uDeg = 0;
  let maxCurvature = 0;
  for (let i = 0; i + window <= samples; i += 1) {
    goldMaxTurn2uDeg = Math.max(
      goldMaxTurn2uDeg,
      angleDeg(tangents[i]!, tangents[i + window]!),
    );
  }
  for (let i = 0; i < samples; i += 1) {
    const turnRad = (angleDeg(tangents[i]!, tangents[i + 1]!) * Math.PI) / 180;
    maxCurvature = Math.max(maxCurvature, turnRad / step);
  }
  return {
    goldMaxTurn2uDeg,
    goldMinRadius: maxCurvature > 0 ? 1 / maxCurvature : Number.POSITIVE_INFINITY,
  };
}

/**
 * G15 图案采样：低频谐波脊线而非逐颗交替左右。
 *
 * x/y 都是 1–2 个低频正弦谐波（随机幅值/频率/相位）+ 小抖动，
 * 相邻弦方向只能缓变（构造性限转角），再叠加硬约束拒绝采样
 * 兜底。图案仍随机（弧线、S 弯、偏侧各异），只是不再左右
 * 横跳成尖角。z 纵深步长与旧图案同量级。
 */
function sampleSharpFreePositions(
  random: () => number,
  count: number,
): Vector3[] {
  const ax1 = 5 + random() * 3.5;
  const wx = 0.65 + random() * 0.5;
  const phx = random() * Math.PI * 2;
  const ax2 = random() * 2.2;
  const wx2 = 1 + random() * 0.5;
  const phx2 = random() * Math.PI * 2;
  const ay1 = 2 + random() * 2.2;
  const wy = 0.45 + random() * 0.45;
  const phy = random() * Math.PI * 2;
  const stepZ = 10.8 + random() * 1.2;
  const points: Vector3[] = [];
  for (let index = 0; index < count; index += 1) {
    points.push(new Vector3(
      ax1 * Math.sin(phx + wx * index)
        + ax2 * Math.sin(phx2 + wx2 * index)
        + (random() - 0.5) * 1,
      ay1 * Math.sin(phy + wy * index) + (random() - 0.5) * 0.8,
      -index * stepZ + (random() - 0.5) * 1.4,
    ));
  }
  return points;
}

/**
 * G17 大角度采样：x/y 谐波幅值与频率同步加大（见
 * G17_BOLD_LIMITS 注释的量测依据）。x 主谐波幅值 9.5–12.5u、
 * 频率 0.95–1.3 rad/节点（七节点相位跨度 5.7–7.8 rad，
 * 必然左右各弯一次成 S 形）；y 幅值 4.5–6.5u、频率
 * 0.8–1.15 rad/节点（明显高低起伏）；z 步长略收紧使
 * 弦方向摆动更醒目。硬约束在生成层拒绝采样兜底。
 */
function sampleBoldPositions(
  random: () => number,
  count: number,
): Vector3[] {
  const ax1 = 9.5 + random() * 3;
  const wx = 0.95 + random() * 0.35;
  const phx = random() * Math.PI * 2;
  const ax2 = random() * 1.6;
  const wx2 = 1.6 + random() * 0.6;
  const phx2 = random() * Math.PI * 2;
  const ay1 = 4.5 + random() * 2;
  const wy = 0.8 + random() * 0.35;
  const phy = random() * Math.PI * 2;
  const stepZ = 10 + random() * 1.2;
  const points: Vector3[] = [];
  for (let index = 0; index < count; index += 1) {
    points.push(new Vector3(
      ax1 * Math.sin(phx + wx * index)
        + ax2 * Math.sin(phx2 + wx2 * index)
        + (random() - 0.5) * 0.8,
      ay1 * Math.sin(phy + wy * index) + (random() - 0.5) * 0.6,
      -index * stepZ + (random() - 0.5) * 1.2,
    ));
  }
  return points;
}

export function generateStarPattern(
  seed: number,
  orderedIds: readonly string[],
  tuning: CameraTuning = CAMERA_TUNING,
  variant: StarPatternVariant = 'g13',
): StarPattern {
  const random = createSeededRandom(seed >>> 0);
  const maxAttempts = variant === 'g15' || variant === 'g17' ? 400 : 60;
  let best: StarPattern | null = null;
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    const sampled = variant === 'g17'
      ? sampleBoldPositions(random, orderedIds.length)
      : variant === 'g15'
        ? sampleSharpFreePositions(random, orderedIds.length)
        : samplePositions(random, orderedIds.length);
    if (!sampled) continue;
    const sharp = patternSharpness(sampled);
    const impact = patternImpact(sampled);
    if (variant === 'g17') {
      // 便宜硬约束先拒：无尖点下限 + 冲击力下限（角度必须真的变大）。
      if (
        sharp.minInteriorDeg < G17_BOLD_LIMITS.minInteriorDeg
        || sharp.minTopInteriorDeg < G17_BOLD_LIMITS.minTopInteriorDeg
        || sharp.minSeparation < G17_BOLD_LIMITS.minSeparation
        || sharp.maxChordTurnDeg < G17_BOLD_LIMITS.minMaxChordTurnDeg
        || impact.xSpan < G17_BOLD_LIMITS.minXSpan
        || impact.ySpan < G17_BOLD_LIMITS.minYSpan
        || impact.headingSwingDeg < G17_BOLD_LIMITS.minHeadingSwingDeg
        || impact.pitchSwingDeg < G17_BOLD_LIMITS.minPitchSwingDeg
        || impact.headingReversals < G17_BOLD_LIMITS.minHeadingReversals
      ) {
        continue;
      }
    }
    if (variant === 'g15') {
      // 便宜硬约束先拒：内角/俯视内角/最小间距不达标不建几何。
      // x 跨度太小 = 近直线图案（无趣），同样拒绝。
      const xs = sampled.map((point) => point.x);
      const xSpan = Math.max(...xs) - Math.min(...xs);
      if (
        sharp.minInteriorDeg < G15_SHARP_FREE_LIMITS.minInteriorDeg
        || sharp.minTopInteriorDeg < G15_SHARP_FREE_LIMITS.minTopInteriorDeg
        || sharp.minSeparation < G15_SHARP_FREE_LIMITS.minSeparation
        || xSpan < 8
      ) {
        continue;
      }
    }
    const positions = new Map(orderedIds.map((id, index) => [id, sampled[index]!]));
    const plan = createOrbitPlan(
      orderedIds.map((id) => ({
        id,
        position: positions.get(id)!.toArray() as [number, number, number],
      })),
      tuning,
    );
    const network = createTrackNetwork(plan, tuning);
    // 弯折量测与 G11 同口径（其采样轨道 ds≈0.12u；主线是其
    // Fourier 低通，偏差约 0.02u 量级，弯折指标同量级）。
    const bending = createG11Track(plan, tuning).bending;
    let minSeparation = Number.POSITIVE_INFINITY;
    for (let i = 0; i < sampled.length; i += 1) {
      for (let j = i + 1; j < sampled.length; j += 1) {
        minSeparation = Math.min(minSeparation, sampled[i]!.distanceTo(sampled[j]!));
      }
    }
    const dockDistances = network.nodes.flatMap((node) => [
      node.outbound.dockDistance,
      node.return.dockDistance,
    ]);
    const metrics = {
      minSeparation,
      totalCurvature: bending.totalCurvature,
      directionReversals: bending.directionReversals,
      minRadius: network.minRadius,
      selfClearance: Math.min(
        network.selfClearance.main,
        network.selfClearance.outbound,
        network.selfClearance.return,
      ),
      dockDistanceMin: Math.min(...dockDistances),
      dockDistanceMax: Math.max(...dockDistances),
      mainlineLength: network.totalLength,
      minInteriorDeg: sharp.minInteriorDeg,
      minTopInteriorDeg: sharp.minTopInteriorDeg,
      maxChordTurnDeg: sharp.maxChordTurnDeg,
      ...goldTrailSharpness(plan),
      ...impact,
    };
    // 少弯折护栏（G11 量级：总曲率 6.42、反转 0、Rmin 15.1）：
    // 图案随机但轨道形态不许退化成 G10 式折返。
    const baseAcceptable = metrics.totalCurvature <= 7.4
      && metrics.directionReversals === 0
      && metrics.minRadius >= 10.5
      && metrics.selfClearance >= 7
      && metrics.dockDistanceMin >= 4.5
      && metrics.dockDistanceMax <= 13.5;
    // G17 只走八字环（无外圈），外圈网络的少弯折护栏
    // （baseAcceptable）不适用——大 S 弯必然让外圈总曲率上升，
    // 那正是用户要的角度；G17 只守无尖点 + 金轨曲率上限 +
    // 停靠距离基本盘，八字环几何由 figureEight 量测与测试锁定。
    const acceptable = variant === 'g17'
      ? metrics.goldMaxTurn2uDeg <= G17_BOLD_LIMITS.goldMaxTurn2uDeg
        && metrics.goldMinRadius >= G17_BOLD_LIMITS.goldMinRadius
        && metrics.dockDistanceMin >= 3.5
        && metrics.dockDistanceMax <= 16
      : variant === 'g15'
        ? baseAcceptable
          && metrics.minRadius >= G15_SHARP_FREE_LIMITS.mainMinRadius
          && metrics.goldMaxTurn2uDeg <= G15_SHARP_FREE_LIMITS.goldMaxTurn2uDeg
          && metrics.goldMinRadius >= G15_SHARP_FREE_LIMITS.goldMinRadius
        : baseAcceptable;
    const result: StarPattern = { seed, attempts: attempt, positions, plan, network, metrics };
    if (acceptable) return result;
    // 兜底保留内角最大的一组（指标如实暴露，不假装达标）；
    // 正常种子应在尝试上限内命中硬约束，测试跨 60 种子锁定。
    if (!best || metrics.minInteriorDeg > best.metrics.minInteriorDeg) best = result;
    if (attempt === maxAttempts && best) return best;
  }
  if (best) return best;
  throw new Error('unreachable');
}
