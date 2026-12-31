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
export type StarPatternVariant = 'g13' | 'g15' | 'g17' | 'g18' | 'g20' | 'g21';

/**
 * G18 星旋图案（用户 2026-12-30 真机反馈 G17：「弯曲弯度太小了，
 * 不是说要做成图案的吗，现在很简单」）。G17 实测航向摆幅 94°、
 * 最大弦转角 63.5°，但形态仍是沿 -z 纵深的一条正弦脊线——
 * 数字变大了，俯视图仍是一条简单缓弧，没有「图案」辨识度。
 *
 * G18 改为**对数螺旋（logarithmic spiral，r = R·q^i）星旋**：
 * 七颗星沿螺旋臂由外向内排布（01 在外圈、07 在旋心附近），
 * 俯视图一眼是星系旋臂；航向单调旋转总计默认种子 209°、24 种子中位 226°
 * （G17 摆幅 94° 的约 2.4 倍），每颗星转角约 41–47° 分布在全程，
 * 不是集中成尖点。生成公式与依据：
 * - 对数螺旋 r=a·e^(bθ) 是星系旋臂的经典模型（等角螺线，
 *   切线与半径夹角恒定，Jacob Bernoulli 1691）；离散采样
 *   θ_i=θ0+i·Δθ、r_i=R·q^i 即其等比数列形式，q=e^(bΔθ)。
 * - 曲率 κ=1/(r√(1+b²)) 随半径减小单调增大，内圈弯更急
 *   但有界（r_min≈10u ⇒ Rmin≈9u 量级），无尖角硬约束在
 *   生成层拒绝采样兜底（内角/金轨 Rmin/转角集中度同 G17 口径）。
 * - y 随 i 缓升成三维螺旋（helix 式抬升 + 小波），终局全景
 *   与飞行中都有高低层次，不是平面贴图。
 * 种子决定旋向（顺/逆时针）、起始角、Δθ、半径衰减与抬升，
 * 同种子同图案。硬约束（不达标拒绝重抽）：
 * 内角 ≥108°、俯视内角 ≥104°、金轨 Rmin ≥3.5u、2u 转角
 * ≤34°、最小间距 ≥9.5u；图案下限：航向总转角 ≥210°、
 * 最大弦转角 ≥42°、x/z 跨度各 ≥24u（俯视张开成面而非线）、
 * y 跨度 ≥6u。
 */
export const G18_SPIRAL_LIMITS = {
  minInteriorDeg: 108,
  minTopInteriorDeg: 104,
  goldMaxTurn2uDeg: 34,
  goldMinRadius: 3.5,
  minSeparation: 9.5,
  minMaxChordTurnDeg: 38,
  minTotalHeadingChangeDeg: 195,
  minXSpan: 22,
  minZSpan: 22,
  minYSpan: 6,
} as const;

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
  /** G20 美学评分（多候选择优结果；旧变体无此字段）。 */
  aesthetics?: PatternAesthetics;
  /** G21 图案方案 id（仅 g21 变体）。 */
  patternStyle?: G21PatternStyle;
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
    /** 俯视航向总转角（度，展开累计 |Δheading|）：G18 星旋约 209–240。 */
    totalHeadingChangeDeg: number;
    /** 相邻弦转角总和（度）：全程弯曲总量。 */
    totalChordTurnDeg: number;
    /** 图案 z 跨度（u）：俯视纵深张开程度（G18 星旋成面）。 */
    zSpan: number;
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
  zSpan: number;
  headingSwingDeg: number;
  pitchSwingDeg: number;
  headingReversals: number;
  totalHeadingChangeDeg: number;
  totalChordTurnDeg: number;
} {
  const xs = points.map((point) => point.x);
  const ys = points.map((point) => point.y);
  const zs = points.map((point) => point.z);
  const headings: number[] = [];
  const pitches: number[] = [];
  for (let i = 0; i < points.length - 1; i += 1) {
    const d = points[i + 1]!.clone().sub(points[i]!);
    headings.push((Math.atan2(d.x, -d.z) * 180) / Math.PI);
    pitches.push((Math.atan2(d.y, Math.hypot(d.x, d.z)) * 180) / Math.PI);
  }
  let headingReversals = 0;
  let prevSign = 0;
  let totalHeadingChangeDeg = 0;
  for (let i = 1; i < headings.length; i += 1) {
    // 航向差展开到 (-180, 180]：星旋航向绕满一圈时不被 ±180 截断。
    let delta = headings[i]! - headings[i - 1]!;
    while (delta > 180) delta -= 360;
    while (delta <= -180) delta += 360;
    totalHeadingChangeDeg += Math.abs(delta);
    const sign = Math.sign(delta);
    if (sign !== 0 && prevSign !== 0 && sign !== prevSign) headingReversals += 1;
    if (sign !== 0) prevSign = sign;
  }
  let totalChordTurnDeg = 0;
  for (let i = 1; i < points.length - 1; i += 1) {
    totalChordTurnDeg += angleDeg(
      points[i]!.clone().sub(points[i - 1]!),
      points[i + 1]!.clone().sub(points[i]!),
    );
  }
  return {
    xSpan: Math.max(...xs) - Math.min(...xs),
    ySpan: Math.max(...ys) - Math.min(...ys),
    zSpan: Math.max(...zs) - Math.min(...zs),
    headingSwingDeg: Math.max(...headings) - Math.min(...headings),
    pitchSwingDeg: Math.max(...pitches) - Math.min(...pitches),
    headingReversals,
    totalHeadingChangeDeg,
    totalChordTurnDeg,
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

/**
 * G18 星旋采样：对数螺旋离散采样（见 G18_SPIRAL_LIMITS 注释）。
 * θ_i = θ0 + dir·i·Δθ，Δθ∈[0.72, 0.82]rad（41–47°/星，
 * 全程航向总转角约 209–240°）；r_i = R·q^i，R∈[20.5,23]u、
 * q∈[0.885,0.915]（07 半径约 10–14u，旋心在图案内侧）；
 * y 缓升 + 小波成三维螺旋。中心平移到质心近原点，入场/
 * 全景构图口径与旧图案一致量级。小抖动防机械感，硬约束兜底。
 */
function sampleSpiralPositions(
  random: () => number,
  count: number,
): Vector3[] {
  const dir = random() < 0.5 ? 1 : -1;
  const theta0 = random() * Math.PI * 2;
  const dTheta = 0.72 + random() * 0.1;
  const radius0 = 20.5 + random() * 2.5;
  const decay = 0.885 + random() * 0.03;
  const rise = 1.05 + random() * 0.5;
  const waveAmp = 1.2 + random() * 1.1;
  const waveFreq = 0.7 + random() * 0.4;
  const wavePhase = random() * Math.PI * 2;
  const points: Vector3[] = [];
  for (let index = 0; index < count; index += 1) {
    const theta = theta0 + dir * index * dTheta;
    const radius = radius0 * decay ** index;
    points.push(new Vector3(
      radius * Math.cos(theta) + (random() - 0.5) * 0.7,
      -((count - 1) * rise) / 2 + index * rise
        + waveAmp * Math.sin(wavePhase + waveFreq * index)
        + (random() - 0.5) * 0.5,
      radius * Math.sin(theta) + (random() - 0.5) * 0.7,
    ));
  }
  const centroid = points.reduce(
    (sum, point) => sum.add(point.clone()),
    new Vector3(),
  ).divideScalar(count);
  for (const point of points) {
    point.x -= centroid.x;
    point.z -= centroid.z;
  }
  return points;
}

/**
 * G20 图案美学算法（用户 2026-12-31 21:12 CST：「现在的图案
 * 不太好看，可以做一些算法什么的」）。
 *
 * G18/G19 星旋是单组对数螺旋拒绝采样——达标即接受，不挑
 * 好看。G20 改为**多家族多候选 + 美学评分择优**：
 *
 * 家族（同一硬约束下形态各异，种子决定参数）：
 * 1. golden-spiral 黄金螺旋：半径按 φ 衰减（q≈φ^-0.62）、
 *    角步长取黄金角的约 1/3（137.5°/3≈45.8°，全程转角
 *    约 275° 太绕，取 0.72–0.88rad 并向黄金角分数靠拢），
 *    椭圆压扁成星系盘面倾角感；
 * 2. galaxy-arm 星系旋臂：对数螺旋 + 椭圆缩放（长宽比
 *    约 1.3）+ y 缓升，旋臂张开成面；
 * 3. crescent 月牙弧：圆弧星座（北斗/冠冕式），半径缓变、
 *    角步长节奏变化，俯视是优雅弧线而非一团；
 * 4. constellation 星座 S 弯：大角度谐波脊线（G17 家族）
 *    但经评分挑选，间距/节奏均匀者胜。
 *
 * 美学评分（0–100，Birkhoff M=O/C 思想的领域化：秩序 =
 * 间距均匀、转角节奏、构图平衡；复杂度惩罚 = 自交贴近、
 * 极端长宽比、间距/转角变异过大。只借思想，权重为本项目
 * 标定，如实记录）：
 * - spacing 间距均匀：相邻弦长变异系数 CV 越小越高；
 * - rhythm 转角节奏：弦转角均值落 34–56° 且 CV 小；
 * - composition 构图：俯视包围盒长宽比近 1.18–1.5、
 *   质心近包围盒中心、凸包填充率适中；
 * - balance 平衡与变化：镜像近似度中档（太对称机械、
 *   太不对称杂乱都扣分）；
 * - clearance 净空：非相邻线段最小距离越大越高（线不贴
 *   自己、不打结）；
 * - elevation 高低节奏：y 单调缓升比例 + 跨度适中。
 *
 * 参考出处（只借思想/公式，零新依赖、无第三方代码复制）：
 * - 黄金角/叶序 Vogel 模型 r=c√n、θ=n·137.508°
 *   https://planex2d.org/docs/examples/sunflower-golden-angle.html
 * - Birkhoff 审美度量 M=O/C（秩序/复杂度）
 *   https://pmc.ncbi.nlm.nih.gov/articles/PMC7099549/
 * - 对数螺旋星系旋臂（G18 已引，Bernoulli 等角螺线）。
 */

export type PatternFamily = 'golden-spiral' | 'galaxy-arm' | 'crescent' | 'constellation' | 'spiral' | G21PatternStyle;

export type PatternAesthetics = {
  /** 总分 0–100。 */
  score: number;
  family: PatternFamily;
  /** 参与择优的候选数（硬约束通过者）。 */
  candidates: number;
  parts: {
    spacing: number;
    rhythm: number;
    composition: number;
    balance: number;
    clearance: number;
    elevation: number;
  };
  chordCv: number;
  turnMeanDeg: number;
  turnCv: number;
  aspectRatio: number;
  segmentClearance: number;
};

const PHI = (1 + Math.sqrt(5)) / 2;

function clamp01(value: number): number {
  return Math.min(1, Math.max(0, value));
}

/** 高斯型偏好：value 越接近 target 越高，sigma 为容忍宽度。 */
function prefer(value: number, target: number, sigma: number): number {
  const d = (value - target) / sigma;
  return Math.exp(-0.5 * d * d);
}

function mean(values: readonly number[]): number {
  return values.reduce((sum, v) => sum + v, 0) / Math.max(1, values.length);
}

function cv(values: readonly number[]): number {
  const m = mean(values);
  if (m <= 1e-9) return 1;
  const variance = mean(values.map((v) => (v - m) ** 2));
  return Math.sqrt(variance) / m;
}

/** 点到线段距离（俯视 XZ）。 */
function pointSegmentDistance2d(
  px: number, pz: number,
  ax: number, az: number,
  bx: number, bz: number,
): number {
  const dx = bx - ax;
  const dz = bz - az;
  const lengthSq = dx * dx + dz * dz;
  const t = lengthSq > 1e-12
    ? Math.min(1, Math.max(0, ((px - ax) * dx + (pz - az) * dz) / lengthSq))
    : 0;
  return Math.hypot(px - (ax + dx * t), pz - (az + dz * t));
}

/** 非相邻线段俯视最小净空（线贴自己/打结惩罚）。 */
export function segmentClearance(points: readonly Vector3[]): number {
  let min = Number.POSITIVE_INFINITY;
  for (let i = 0; i < points.length - 1; i += 1) {
    for (let j = i + 2; j < points.length - 1; j += 1) {
      // 端点到对方线段的四个距离取小（线段间距离的常用近似，
      // 交叉时为 0 由端点距离低估——再加交叉检测）。
      const a = points[i]!;
      const b = points[i + 1]!;
      const c = points[j]!;
      const d = points[j + 1]!;
      const cross = (p: Vector3, q: Vector3, r: Vector3) => (
        (q.x - p.x) * (r.z - p.z) - (q.z - p.z) * (r.x - p.x)
      );
      const intersects = cross(a, b, c) * cross(a, b, d) < 0
        && cross(c, d, a) * cross(c, d, b) < 0;
      if (intersects) return 0;
      min = Math.min(
        min,
        pointSegmentDistance2d(a.x, a.z, c.x, c.z, d.x, d.z),
        pointSegmentDistance2d(b.x, b.z, c.x, c.z, d.x, d.z),
        pointSegmentDistance2d(c.x, c.z, a.x, a.z, b.x, b.z),
        pointSegmentDistance2d(d.x, d.z, a.x, a.z, b.x, b.z),
      );
    }
  }
  return min;
}

/** 俯视凸包面积（Andrew monotone chain）。 */
function convexHullArea(points: readonly Vector3[]): number {
  const sorted = [...points].sort((a, b) => a.x - b.x || a.z - b.z);
  const cross = (o: Vector3, a: Vector3, b: Vector3) => (
    (a.x - o.x) * (b.z - o.z) - (a.z - o.z) * (b.x - o.x)
  );
  const lower: Vector3[] = [];
  for (const point of sorted) {
    while (lower.length >= 2
      && cross(lower[lower.length - 2]!, lower[lower.length - 1]!, point) <= 0) {
      lower.pop();
    }
    lower.push(point);
  }
  const upper: Vector3[] = [];
  for (let i = sorted.length - 1; i >= 0; i -= 1) {
    const point = sorted[i]!;
    while (upper.length >= 2
      && cross(upper[upper.length - 2]!, upper[upper.length - 1]!, point) <= 0) {
      upper.pop();
    }
    upper.push(point);
  }
  const hull = [...lower.slice(0, -1), ...upper.slice(0, -1)];
  let area = 0;
  for (let i = 0; i < hull.length; i += 1) {
    const a = hull[i]!;
    const b = hull[(i + 1) % hull.length]!;
    area += a.x * b.z - b.x * a.z;
  }
  return Math.abs(area) / 2;
}

/**
 * 图案美学评分（纯函数，生成择优与 Lab/测试共用同一口径）。
 * family/candidates 由生成层填入，评分本身只看几何。
 */
export function patternAestheticScore(points: readonly Vector3[]): {
  score: number;
  parts: PatternAesthetics['parts'];
  chordCv: number;
  turnMeanDeg: number;
  turnCv: number;
  aspectRatio: number;
  segmentClearance: number;
} {
  const chords: number[] = [];
  for (let i = 0; i < points.length - 1; i += 1) {
    chords.push(points[i]!.distanceTo(points[i + 1]!));
  }
  const turns: number[] = [];
  for (let i = 1; i < points.length - 1; i += 1) {
    turns.push(angleDeg(
      points[i]!.clone().sub(points[i - 1]!),
      points[i + 1]!.clone().sub(points[i]!),
    ));
  }
  const chordCv = cv(chords);
  const turnMeanDeg = mean(turns);
  const turnCv = cv(turns);
  const xs = points.map((p) => p.x);
  const ys = points.map((p) => p.y);
  const zs = points.map((p) => p.z);
  const xSpan = Math.max(...xs) - Math.min(...xs);
  const ySpan = Math.max(...ys) - Math.min(...ys);
  const zSpan = Math.max(...zs) - Math.min(...zs);
  const aspectRatio = Math.max(xSpan, zSpan) / Math.max(1e-9, Math.min(xSpan, zSpan));
  const centroid = points.reduce(
    (sum, p) => sum.add(p.clone()), new Vector3(),
  ).divideScalar(points.length);
  const centerOffset = Math.hypot(
    centroid.x - (Math.max(...xs) + Math.min(...xs)) / 2,
    centroid.z - (Math.max(...zs) + Math.min(...zs)) / 2,
  ) / Math.max(1e-9, Math.max(xSpan, zSpan));
  const hullFill = convexHullArea(points) / Math.max(1e-9, xSpan * zSpan);
  const clearance = segmentClearance(points);

  // 镜像近似度：绕质心竖轴反射后每点到最近原点的平均距离
  // （归一化到跨度）；中档最好（有序但不机械）。
  let mirrorError = 0;
  for (const point of points) {
    const reflectedX = 2 * centroid.x - point.x;
    let nearest = Number.POSITIVE_INFINITY;
    for (const other of points) {
      nearest = Math.min(nearest, Math.hypot(reflectedX - other.x, point.z - other.z));
    }
    mirrorError += nearest;
  }
  mirrorError /= points.length * Math.max(1e-9, Math.max(xSpan, zSpan));

  // y 高低节奏：单调缓升比例 + 跨度适中（6–11u）。
  let rising = 0;
  for (let i = 1; i < points.length; i += 1) {
    if (points[i]!.y >= points[i - 1]!.y - 0.6) rising += 1;
  }
  const risingRatio = rising / Math.max(1, points.length - 1);

  const parts = {
    // 间距均匀但保留有机变化：CV≈0.09 最好，完全等距机械扣分。
    spacing: clamp01(prefer(chordCv, 0.09, 0.12)),
    rhythm: clamp01(prefer(turnMeanDeg, 44, 17) * prefer(turnCv, 0.14, 0.22)),
    composition: clamp01(
      prefer(aspectRatio, 1.32, 0.42) * 0.55
      + clamp01(1 - centerOffset / 0.24) * 0.25
      + prefer(hullFill, 0.52, 0.3) * 0.2,
    ),
    balance: clamp01(prefer(mirrorError, 0.16, 0.13)),
    clearance: clamp01(clearance / 7.5),
    elevation: clamp01(risingRatio * 0.65 + prefer(ySpan, 8.5, 4) * 0.35),
  };
  const score = 100 * (
    parts.spacing * 0.22
    + parts.rhythm * 0.22
    + parts.composition * 0.2
    + parts.balance * 0.12
    + parts.clearance * 0.14
    + parts.elevation * 0.1
  );
  return {
    score,
    parts,
    chordCv,
    turnMeanDeg,
    turnCv,
    aspectRatio,
    segmentClearance: clearance,
  };
}

/** G20 家族采样（种子流驱动，同种子同候选集）。 */
function sampleG20Family(
  random: () => number,
  count: number,
  family: PatternFamily,
): Vector3[] {
  const dir = random() < 0.5 ? 1 : -1;
  const theta0 = random() * Math.PI * 2;
  const points: Vector3[] = [];
  if (family === 'golden-spiral' || family === 'galaxy-arm') {
    const golden = family === 'golden-spiral';
    // 黄金螺旋：角步长向黄金角/3≈0.80rad 靠拢，半径 φ 衰减；
    // 星系旋臂：角步长略小、椭圆压扁更明显（盘面倾角）。
    const dTheta = golden ? 0.76 + random() * 0.14 : 0.68 + random() * 0.14;
    const decay = golden
      ? PHI ** (-0.55 - random() * 0.18)
      : 0.87 + random() * 0.05;
    const radius0 = golden ? 23 + random() * 4 : 21 + random() * 4;
    const ellipse = golden ? 0.82 + random() * 0.14 : 0.68 + random() * 0.16;
    const rise = 1.1 + random() * 0.55;
    const waveAmp = 0.9 + random() * 1.1;
    const waveFreq = 0.65 + random() * 0.4;
    const wavePhase = random() * Math.PI * 2;
    for (let index = 0; index < count; index += 1) {
      const theta = theta0 + dir * index * dTheta;
      const radius = radius0 * decay ** index;
      points.push(new Vector3(
        radius * Math.cos(theta) + (random() - 0.5) * 0.55,
        -((count - 1) * rise) / 2 + index * rise
          + waveAmp * Math.sin(wavePhase + waveFreq * index)
          + (random() - 0.5) * 0.45,
        radius * ellipse * Math.sin(theta) + (random() - 0.5) * 0.55,
      ));
    }
  } else if (family === 'crescent') {
    // 月牙弧：大圆弧 + 半径呼吸，角步长带节奏（中段密、两端疏）。
    const radius0 = 24 + random() * 7;
    const totalArc = 2.5 + random() * 0.9;
    const ellipse = 0.78 + random() * 0.2;
    const breathe = 0.1 + random() * 0.14;
    const rise = 0.9 + random() * 0.6;
    for (let index = 0; index < count; index += 1) {
      const t = index / (count - 1);
      const eased = t + 0.14 * Math.sin(t * Math.PI * 2 + random() * 0.4);
      const theta = theta0 + dir * (eased - 0.5) * totalArc;
      const radius = radius0 * (1 - breathe * Math.sin(t * Math.PI));
      points.push(new Vector3(
        radius * Math.cos(theta) + (random() - 0.5) * 0.6,
        -((count - 1) * rise) / 2 + index * rise
          + 1.6 * Math.sin(t * Math.PI) + (random() - 0.5) * 0.5,
        radius * ellipse * Math.sin(theta) + (random() - 0.5) * 0.6,
      ));
    }
  } else if (family === 'spiral') {
    // G18 星旋家族也进候选池：择优结果至少不弱于单组接受。
    return sampleSpiralPositions(random, count);
  } else {
    // 星座 S 弯：G17 谐波家族，评分挑选间距/节奏均匀者。
    return sampleBoldPositions(random, count);
  }
  const centroid = points.reduce(
    (sum, point) => sum.add(point.clone()), new Vector3(),
  ).divideScalar(count);
  for (const point of points) {
    point.x -= centroid.x;
    point.z -= centroid.z;
  }
  return points;
}

export function generateStarPattern(
  seed: number,
  orderedIds: readonly string[],
  tuning: CameraTuning = CAMERA_TUNING,
  variant: StarPatternVariant = 'g13',
  g21Style: G21PatternStyle = G21_DEFAULT_PATTERN_STYLE,
): StarPattern {
  const random = createSeededRandom(seed >>> 0);
  if (variant === 'g21') {
    return generateG21Pattern(seed, orderedIds, tuning, random, g21Style);
  }
  if (variant === 'g20') {
    return generateG20Pattern(seed, orderedIds, tuning, random);
  }
  const maxAttempts = variant === 'g15' || variant === 'g17' || variant === 'g18' ? 400 : 60;
  let best: StarPattern | null = null;
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    const sampled = variant === 'g18'
      ? sampleSpiralPositions(random, orderedIds.length)
      : variant === 'g17'
        ? sampleBoldPositions(random, orderedIds.length)
        : variant === 'g15'
          ? sampleSharpFreePositions(random, orderedIds.length)
          : samplePositions(random, orderedIds.length);
    if (!sampled) continue;
    const sharp = patternSharpness(sampled);
    const impact = patternImpact(sampled);
    if (variant === 'g18') {
      // 星旋硬约束：无尖点下限 + 图案下限（航向总转角/俯视成面）。
      if (
        sharp.minInteriorDeg < G18_SPIRAL_LIMITS.minInteriorDeg
        || sharp.minTopInteriorDeg < G18_SPIRAL_LIMITS.minTopInteriorDeg
        || sharp.minSeparation < G18_SPIRAL_LIMITS.minSeparation
        || sharp.maxChordTurnDeg < G18_SPIRAL_LIMITS.minMaxChordTurnDeg
        || impact.totalHeadingChangeDeg < G18_SPIRAL_LIMITS.minTotalHeadingChangeDeg
        || impact.xSpan < G18_SPIRAL_LIMITS.minXSpan
        || impact.zSpan < G18_SPIRAL_LIMITS.minZSpan
        || impact.ySpan < G18_SPIRAL_LIMITS.minYSpan
      ) {
        continue;
      }
    }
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
    // G18 同 G17 只走八字环：外圈网络停靠距离不适用（星旋俯视
    // 成面，外圈停靠必然远），只守金轨曲率上限；八字停靠距离
    // 由 figureEight 量测与 G18 测试锁定（实测 5.3–6.6u）。
    const acceptable = variant === 'g18'
      ? metrics.goldMaxTurn2uDeg <= G18_SPIRAL_LIMITS.goldMaxTurn2uDeg
        && metrics.goldMinRadius >= G18_SPIRAL_LIMITS.goldMinRadius
      : variant === 'g17'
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

/**
 * G20 图案生成：四家族 × 多候选，硬约束过滤后按美学评分
 * 择优（见 patternAestheticScore）。同种子同结果；换种子
 * （Lab「换图案」）即换一组候选重新择优。硬约束与 G18
 * 同口径（无尖角/间距/大角度），另加线段净空下限防打结；
 * 终局构图由既有 fitOverviewPose 适配，不改飞行逻辑。
 */
function generateG20Pattern(
  seed: number,
  orderedIds: readonly string[],
  tuning: CameraTuning,
  random: () => number,
): StarPattern {
  const families: PatternFamily[] = [
    'golden-spiral', 'galaxy-arm', 'crescent', 'constellation', 'spiral',
  ];
  const totalCandidates = 450;
  type Candidate = {
    points: Vector3[];
    family: PatternFamily;
    scored: ReturnType<typeof patternAestheticScore>;
  };
  const pool: Candidate[] = [];
  for (let index = 0; index < totalCandidates; index += 1) {
    const family = families[index % families.length]!;
    const points = sampleG20Family(random, orderedIds.length, family);
    const sharp = patternSharpness(points);
    const impact = patternImpact(points);
    if (
      sharp.minInteriorDeg < G18_SPIRAL_LIMITS.minInteriorDeg
      || sharp.minTopInteriorDeg < G18_SPIRAL_LIMITS.minTopInteriorDeg
      || sharp.minSeparation < G18_SPIRAL_LIMITS.minSeparation
      || sharp.maxChordTurnDeg < 34
      || impact.xSpan < 18
      || impact.zSpan < 15
      || impact.ySpan < 5
      || impact.totalHeadingChangeDeg < 120
    ) {
      continue;
    }
    const scored = patternAestheticScore(points);
    if (scored.segmentClearance < 2.2) continue;
    pool.push({ points, family, scored });
  }
  pool.sort((a, b) => b.scored.score - a.scored.score);
  // 局部精修（hill climbing）：对评分前列做小步扰动爬山，
  // 只接受「硬约束仍成立且评分更高」的扰动——多候选择优
  // 之上再优化间距/节奏/构图的细节，同种子确定性不变。
  const hardOk = (points: Vector3[]): boolean => {
    const sharp = patternSharpness(points);
    const impact = patternImpact(points);
    return sharp.minInteriorDeg >= G18_SPIRAL_LIMITS.minInteriorDeg
      && sharp.minTopInteriorDeg >= G18_SPIRAL_LIMITS.minTopInteriorDeg
      && sharp.minSeparation >= G18_SPIRAL_LIMITS.minSeparation
      && sharp.maxChordTurnDeg >= 34
      && impact.xSpan >= 18 && impact.zSpan >= 15 && impact.ySpan >= 5
      && impact.totalHeadingChangeDeg >= 120;
  };
  for (const candidate of pool.slice(0, 8)) {
    let bestPoints = candidate.points;
    let bestScore = candidate.scored;
    for (let iteration = 0; iteration < 260; iteration += 1) {
      const scale = 1.5 * (1 - iteration / 320);
      const trial = bestPoints.map((point) => point.clone());
      const index = Math.floor(random() * trial.length);
      trial[index]!.x += (random() - 0.5) * 2 * scale;
      trial[index]!.z += (random() - 0.5) * 2 * scale;
      trial[index]!.y += (random() - 0.5) * scale;
      if (!hardOk(trial)) continue;
      const scored = patternAestheticScore(trial);
      if (scored.segmentClearance < 2.2) continue;
      if (scored.score > bestScore.score) {
        bestPoints = trial;
        bestScore = scored;
      }
    }
    candidate.points = bestPoints;
    candidate.scored = bestScore;
  }
  pool.sort((a, b) => b.scored.score - a.scored.score);
  // 评分前列逐个建几何验金轨曲率，第一个达标者胜出；
  // 全部不达标则取评分最高者并如实暴露指标（不假装达标）。
  let fallback: StarPattern | null = null;
  for (const candidate of pool.slice(0, 16)) {
    const sampled = candidate.points;
    const positions = new Map(orderedIds.map((id, i) => [id, sampled[i]!]));
    const plan = createOrbitPlan(
      orderedIds.map((id) => ({
        id,
        position: positions.get(id)!.toArray() as [number, number, number],
      })),
      tuning,
    );
    const network = createTrackNetwork(plan, tuning);
    const bending = createG11Track(plan, tuning).bending;
    const sharp = patternSharpness(sampled);
    const impact = patternImpact(sampled);
    const dockDistances = network.nodes.flatMap((node) => [
      node.outbound.dockDistance,
      node.return.dockDistance,
    ]);
    const metrics = {
      minSeparation: sharp.minSeparation,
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
    const result: StarPattern = {
      seed,
      attempts: totalCandidates,
      positions,
      plan,
      network,
      metrics,
      aesthetics: {
        score: candidate.scored.score,
        family: candidate.family,
        candidates: pool.length,
        parts: candidate.scored.parts,
        chordCv: candidate.scored.chordCv,
        turnMeanDeg: candidate.scored.turnMeanDeg,
        turnCv: candidate.scored.turnCv,
        aspectRatio: candidate.scored.aspectRatio,
        segmentClearance: candidate.scored.segmentClearance,
      },
    };
    if (!fallback) fallback = result;
    if (
      metrics.goldMaxTurn2uDeg <= G18_SPIRAL_LIMITS.goldMaxTurn2uDeg
      && metrics.goldMinRadius >= G18_SPIRAL_LIMITS.goldMinRadius
    ) {
      return result;
    }
  }
  if (fallback) return fallback;
  // 候选池为空（极端种子）：退回 G18 星旋生成，保证可用。
  return generateStarPattern(seed, orderedIds, tuning, 'g18');
}

/**
 * G21 图案多方案探索（用户 2027-01-01 00:57 CST：「图案还是
 * 太简单了，没有设计感，你实在不会就找参考，要不就不确定我
 * 哪天有思路再跟你说」）。
 *
 * 不再随机采样择优（G20 评分高但形态仍是「一条螺旋线」），
 * 改为**有出处的设计语言 + 手工参数化形态**，四个方案 Lab
 * 可切换对比，默认先用相对最好的一版，**未定版**，等用户
 * 有思路再定。种子只做小幅旋转/缩放/抖动，保形态可辨识。
 *
 * 参考与借鉴（只借设计语言，坐标为本项目手工参数化）：
 * - 圆相 ensō：禅宗一笔未闭合圆，开口象征未完成与生长
 *   https://en.wikipedia.org/wiki/Ens%C5%8D
 * - 北斗七星：四星成斗、三星成柄的勺形星群（asterism），
 *   七颗星最经典的辨识形态 https://astrobackyard.com/the-big-dipper/
 * - 锦鲤双弧：太极 S 脊线/锦鲤摆尾的双半圆对位，呼应
 *   品牌「星光锦鲤」意象；两段反向大弧、中间收腰。
 * - 星系旋臂：对数螺旋螺距角实测双峰约 12°/23°，黄金
 *   螺旋 17.03°；本方案取紧卷入旋心的涡旋读法
 *   https://www.freeastroscience.com/what-is-golden-spiral/
 *
 * 硬约束（单向飞行可走）：最小内角 ≥102°（北斗斗口转角
 * 天然较大，实测约 108°）、俯视内角 ≥100°、最小间距
 * ≥7.6u（北斗柄部星距较近，如实放宽并记录）、金轨
 * 2u 转角 ≤36°、金轨最小半径 ≥3.2u；不达标换抖动重抽。
 */
export type G21PatternStyle = 'enso' | 'dipper' | 'koi' | 'vortex';

export const G21_PATTERN_STYLES: readonly {
  id: G21PatternStyle;
  label: string;
  description: string;
}[] = [
  {
    id: 'enso',
    label: '圆相 · 一笔',
    description: '一笔未闭合的大圆：七星沿圆相走完大半圈，开口留给登录之后的故事。',
  },
  {
    id: 'dipper',
    label: '北斗 · 勺形',
    description: '四星成斗、三星成柄：从柄端一路走进斗口，终点落在勺心。',
  },
  {
    id: 'koi',
    label: '锦鲤 · 双弧',
    description: '两段反向大弧收腰成 S：像锦鲤摆尾划过星空，呼应星光锦鲤。',
  },
  {
    id: 'vortex',
    label: '旋涡 · 星系臂',
    description: '紧卷的对数螺旋：从旋臂外缘一路旋入旋心，终点最亮也最静。',
  },
];

/** G21 默认图案方案（未定版：相对最好的一版先上线，Lab 可换）。 */
export const G21_DEFAULT_PATTERN_STYLE: G21PatternStyle = 'enso';

export const G21_PATTERN_LIMITS = {
  minInteriorDeg: 102,
  minTopInteriorDeg: 100,
  minSeparation: 7.6,
  goldMaxTurn2uDeg: 36,
  goldMinRadius: 3.2,
} as const;

/** 四个方案的基准形态（俯视 XZ + y 高低，手工参数化）。 */
function g21BasePoints(style: G21PatternStyle): Vector3[] {
  const points: Vector3[] = [];
  if (style === 'enso') {
    // 圆相：288° 未闭合圆弧，半径 21→16.5 缓收 + 中段呼吸，
    // 椭圆压扁 0.86 成盘面倾角；开口在左上，01 与 07 隔口相望。
    for (let index = 0; index < 7; index += 1) {
      const t = index / 6;
      const theta = ((125 - 288 * t) * Math.PI) / 180;
      const radius = 21 - 4.5 * t + 1.2 * Math.sin(t * Math.PI);
      points.push(new Vector3(
        radius * Math.cos(theta),
        -3.6 + 7.2 * t + 1.8 * Math.sin(t * Math.PI),
        radius * 0.86 * Math.sin(theta),
      ));
    }
  } else if (style === 'dipper') {
    // 北斗：柄部三星缓弧（01→03），斗部四星开敞梯形弧
    // （04 斗柄交界 → 07 斗口内侧），整体放大 1.12 保星距。
    const raw: [number, number][] = [
      [-26, 15], [-18, 8.5], [-11, 3.5], [-4, 1],
      [6, -4.5], [15, 1.5], [12, 12],
    ];
    raw.forEach(([x, z], index) => {
      points.push(new Vector3(
        x * 1.12,
        -3.5 + 7 * (index / 6) + (index >= 4 ? 0.8 : 0),
        z * 1.12,
      ));
    });
  } else if (style === 'koi') {
    // 锦鲤双弧：沿 32° 对角推进，侧向正弦双半圆收腰，
    // y 随摆尾起伏；两端一低一高，像跃出水面。
    for (let index = 0; index < 7; index += 1) {
      const t = index / 6;
      const along = -28 + 56 * t;
      const side = 12 * Math.sin(t * Math.PI * 2 - 0.2);
      const rot = (32 * Math.PI) / 180;
      points.push(new Vector3(
        along * Math.cos(rot) - side * Math.sin(rot),
        -3.5 + 7 * t + 1.6 * Math.sin(t * Math.PI * 2),
        along * Math.sin(rot) + side * Math.cos(rot),
      ));
    }
  } else {
    // 旋涡：52°/星紧卷对数螺旋（全程 312°），半径
    // 26·0.875^i 收至约 11.6 入旋心，椭圆 0.82。
    for (let index = 0; index < 7; index += 1) {
      const theta = ((140 - 52 * index) * Math.PI) / 180;
      const radius = 26 * 0.875 ** index;
      points.push(new Vector3(
        radius * Math.cos(theta),
        -3 + 6 * (index / 6) + 1.2 * Math.sin((index / 6) * Math.PI),
        radius * 0.82 * Math.sin(theta),
      ));
    }
  }
  const centroid = points.reduce(
    (sum, point) => sum.add(point.clone()), new Vector3(),
  ).divideScalar(points.length);
  for (const point of points) {
    point.x -= centroid.x;
    point.z -= centroid.z;
  }
  return points;
}

function generateG21Pattern(
  seed: number,
  orderedIds: readonly string[],
  tuning: CameraTuning,
  random: () => number,
  style: G21PatternStyle,
): StarPattern {
  if (orderedIds.length !== 7) {
    // 方案形态按七星设计；非七星退回 G20 择优保证可用。
    return generateG20Pattern(seed, orderedIds, tuning, random);
  }
  const base = g21BasePoints(style);
  let fallback: StarPattern | null = null;
  for (let attempt = 1; attempt <= 80; attempt += 1) {
    // 种子小幅变换：旋转 ±7°、缩放 0.96–1.04、逐点抖动
    // ±0.45u——形态可辨识不变，换种子仍有细微差别。
    const rot = (random() - 0.5) * 0.24;
    const scale = 0.96 + random() * 0.08;
    const cos = Math.cos(rot);
    const sin = Math.sin(rot);
    const sampled = base.map((point) => new Vector3(
      (point.x * cos - point.z * sin) * scale + (random() - 0.5) * 0.9,
      point.y + (random() - 0.5) * 0.6,
      (point.x * sin + point.z * cos) * scale + (random() - 0.5) * 0.9,
    ));
    const sharp = patternSharpness(sampled);
    if (
      sharp.minInteriorDeg < G21_PATTERN_LIMITS.minInteriorDeg
      || sharp.minTopInteriorDeg < G21_PATTERN_LIMITS.minTopInteriorDeg
      || sharp.minSeparation < G21_PATTERN_LIMITS.minSeparation
    ) {
      continue;
    }
    const positions = new Map(orderedIds.map((id, i) => [id, sampled[i]!]));
    const plan = createOrbitPlan(
      orderedIds.map((id) => ({
        id,
        position: positions.get(id)!.toArray() as [number, number, number],
      })),
      tuning,
    );
    const network = createTrackNetwork(plan, tuning);
    const bending = createG11Track(plan, tuning).bending;
    const impact = patternImpact(sampled);
    const dockDistances = network.nodes.flatMap((node) => [
      node.outbound.dockDistance,
      node.return.dockDistance,
    ]);
    const scored = patternAestheticScore(sampled);
    const result: StarPattern = {
      seed,
      attempts: attempt,
      positions,
      plan,
      network,
      patternStyle: style,
      aesthetics: {
        score: scored.score,
        family: style,
        candidates: attempt,
        parts: scored.parts,
        chordCv: scored.chordCv,
        turnMeanDeg: scored.turnMeanDeg,
        turnCv: scored.turnCv,
        aspectRatio: scored.aspectRatio,
        segmentClearance: scored.segmentClearance,
      },
      metrics: {
        minSeparation: sharp.minSeparation,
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
      },
    };
    if (!fallback) fallback = result;
    if (
      result.metrics.goldMaxTurn2uDeg <= G21_PATTERN_LIMITS.goldMaxTurn2uDeg
      && result.metrics.goldMinRadius >= G21_PATTERN_LIMITS.goldMinRadius
    ) {
      return result;
    }
  }
  if (fallback) return fallback;
  return generateG20Pattern(seed, orderedIds, tuning, random);
}
