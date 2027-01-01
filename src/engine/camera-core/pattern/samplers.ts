import { Vector3 } from 'three';

import type { G21PatternStyle, PatternFamily } from './types';

/**
 * 图案采样器（G22 模块化拆分自 pattern.ts，行为不变）：
 * 各家族只负责「按种子抽一组七点」，硬约束/择优在生成层。
 */

const PHI = (1 + Math.sqrt(5)) / 2;
const MIN_SEPARATION = 14;

export function samplePositions(random: () => number, count: number): Vector3[] | null {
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

export function sampleSharpFreePositions(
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
export function sampleBoldPositions(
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
export function sampleSpiralPositions(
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


export function sampleG20Family(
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

export function g21BasePoints(style: G21PatternStyle): Vector3[] {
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

