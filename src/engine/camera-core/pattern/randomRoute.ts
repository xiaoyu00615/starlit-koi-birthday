import { Vector3 } from 'three';

import type { CameraTuning } from '../../camera/CameraConfig';
import { createSeededRandom } from '../../starfield/generateStars';
import { buildPatternResult } from './build';
import { patternAestheticScore, patternSharpness } from './geometry';
import { G21_PATTERN_LIMITS } from './limits';
import { g21BasePoints, sampleG20Family } from './samplers';
import type { G21PatternStyle, PatternFamily, StarPattern } from './types';

/**
 * G22 随机不重复线路（用户 2027-01-01：「每次打开都是随机的
 * 线路算法不要重复」）。
 *
 * 每次打开/重开/手动换一条都抽新种子：家族在 9 个家族里随机
 * （G21 四设计形态 + G20 五采样家族），形态参数（旋转/缩放/
 * 镜像/抖动及家族内部参数）全部由种子随机；与最近 5 条历史
 * 对比——指纹（家族+参数量化+节点坐标量化哈希）必须不同，
 * 且几何差异（质心对齐后逐点 RMS）达阈值、家族与上一条
 * 不同，才接受。无尖角硬约束与 G21 同口径，不达标重抽。
 */

export const G22_ROUTE_FAMILIES: readonly { id: PatternFamily; label: string }[] = [
  { id: 'enso', label: '圆相 · 一笔' },
  { id: 'dipper', label: '北斗 · 勺形' },
  { id: 'koi', label: '锦鲤 · 双弧' },
  { id: 'vortex', label: '旋涡 · 星系臂' },
  { id: 'golden-spiral', label: '黄金螺旋' },
  { id: 'galaxy-arm', label: '星系旋臂' },
  { id: 'crescent', label: '月牙弧' },
  { id: 'constellation', label: '星座 S 弯' },
  { id: 'spiral', label: '星旋' },
];

/** 几何差异阈值（u，质心对齐逐点 RMS）：低于此值视为「同一条」。 */
export const G22_MIN_GEOMETRY_DISTANCE = 6;
/** 避开最近几条历史。 */
export const G22_HISTORY_LIMIT = 5;
export const G22_HISTORY_STORAGE_KEY = 'memoria.g22.route-history.v1';

export type RouteHistoryEntry = {
  seed: number;
  family: PatternFamily;
  fingerprint: string;
  /** 节点坐标快照（访问顺序），几何差异对比用。 */
  points: [number, number, number][];
  /** 行星组合指纹（与线路一起避重；旧记录可缺省）。 */
  planetFingerprint?: string;
};

const DESIGNED: readonly G21PatternStyle[] = ['enso', 'dipper', 'koi', 'vortex'];

function fnv1a(text: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i += 1) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(16).padStart(8, '0');
}

/**
 * 线路指纹：家族 + 参数量化（旋转 5°、缩放 0.02、镜像）+
 * 节点坐标量化（0.5u）哈希。坐标量化保证「看起来同一条」
 * 的线路指纹相同，参数量化保证同族同参可识别。
 */
export function routeFingerprint(
  family: PatternFamily,
  params: Record<string, number>,
  points: readonly Vector3[],
): string {
  const paramPart = [
    family,
    Math.round((params.rotDeg ?? 0) / 5),
    Math.round((params.scale ?? 1) / 0.02),
    params.flip ?? 0,
  ].join(':');
  const pointPart = points
    .map((p) => [p.x, p.y, p.z].map((v) => Math.round(v / 0.5)).join(','))
    .join(';');
  return `${family}-${fnv1a(`${paramPart}|${pointPart}`)}`;
}

/** 几何差异：质心对齐后逐点 RMS 距离（u）。旋转/镜像算差异。 */
export function geometryDistance(
  a: readonly Vector3[],
  b: readonly (Vector3 | [number, number, number])[],
): number {
  const centroid = (pts: readonly (Vector3 | [number, number, number])[]) => {
    const sum = new Vector3();
    for (const p of pts) {
      sum.add(Array.isArray(p) ? new Vector3(p[0], p[1], p[2]) : p);
    }
    return sum.divideScalar(Math.max(1, pts.length));
  };
  const ca = centroid(a);
  const cb = centroid(b);
  let sumSq = 0;
  const count = Math.min(a.length, b.length);
  for (let i = 0; i < count; i += 1) {
    const pa = a[i]!.clone().sub(ca);
    const raw = b[i]!;
    const pb = (Array.isArray(raw) ? new Vector3(raw[0], raw[1], raw[2]) : raw.clone()).sub(cb);
    sumSq += pa.distanceToSquared(pb);
  }
  return Math.sqrt(sumSq / Math.max(1, count));
}

type SampledRoute = {
  points: Vector3[];
  family: PatternFamily;
  params: Record<string, number>;
};

/** 按家族抽一组七点 + 强随机变换（全角度旋转/缩放/镜像/抖动）。 */
function sampleRoute(
  family: PatternFamily,
  random: () => number,
  count: number,
): SampledRoute {
  const base = DESIGNED.includes(family as G21PatternStyle)
    ? g21BasePoints(family as G21PatternStyle)
    : sampleG20Family(random, count, family);
  const rotDeg = random() * 360;
  const rot = (rotDeg * Math.PI) / 180;
  const designed = DESIGNED.includes(family as G21PatternStyle);
  const scale = designed ? 0.88 + random() * 0.24 : 0.94 + random() * 0.16;
  const flip = random() < 0.5 ? -1 : 1;
  const yScale = designed ? 0.8 + random() * 0.55 : 0.9 + random() * 0.3;
  const jitter = designed ? 0.5 + random() * 0.9 : 0.2 + random() * 0.5;
  const cos = Math.cos(rot);
  const sin = Math.sin(rot);
  const points = base.map((point) => new Vector3(
    ((point.x * flip) * cos - point.z * sin) * scale + (random() - 0.5) * jitter,
    point.y * yScale + (random() - 0.5) * jitter * 0.7,
    ((point.x * flip) * sin + point.z * cos) * scale + (random() - 0.5) * jitter,
  ));
  // 最小间距修复：黄金螺旋内圈/月牙弧中段天然贴近，
  // 斥力迭代把过近点对推开到 8.2u（形态保留，硬约束复检）。
  for (let iteration = 0; iteration < 80; iteration += 1) {
    let moved = false;
    for (let i = 0; i < points.length; i += 1) {
      for (let j = i + 1; j < points.length; j += 1) {
        const delta = points[j]!.clone().sub(points[i]!);
        const distance = delta.length();
        if (distance < 8.2 && distance > 1e-6) {
          const push = delta.normalize().multiplyScalar((8.2 - distance) / 2);
          points[i]!.sub(push);
          points[j]!.add(push);
          moved = true;
        }
      }
    }
    if (!moved) break;
  }
  return {
    points,
    family,
    params: {
      rotDeg: Math.round(rotDeg * 10) / 10,
      scale: Math.round(scale * 1000) / 1000,
      flip,
      yScale: Math.round(yScale * 1000) / 1000,
      jitter: Math.round(jitter * 1000) / 1000,
    },
  };
}

/**
 * 单种子生成一条 G22 线路（确定性：同种子同线路）。
 * 家族由种子抽取；硬约束（无尖角/间距/金轨曲率/跨度）不达标
 * 在同一种子流里换参数重抽，家族不变（指纹可复现）。
 */
export function generateG22Pattern(
  seed: number,
  orderedIds: readonly string[],
  tuning: CameraTuning,
  forcedFamily?: PatternFamily,
): StarPattern {
  const random = createSeededRandom(seed >>> 0);
  const family = forcedFamily
    ?? G22_ROUTE_FAMILIES[Math.floor(random() * G22_ROUTE_FAMILIES.length)]!.id;
  const familyLabel = G22_ROUTE_FAMILIES.find((f) => f.id === family)?.label ?? family;
  let fallback: StarPattern | null = null;
  for (let attempt = 1; attempt <= 320; attempt += 1) {
    const sampled = sampleRoute(family, random, orderedIds.length);
    const sharp = patternSharpness(sampled.points);
    const xs = sampled.points.map((p) => p.x);
    const zs = sampled.points.map((p) => p.z);
    if (
      sharp.minInteriorDeg < G21_PATTERN_LIMITS.minInteriorDeg
      || sharp.minTopInteriorDeg < G21_PATTERN_LIMITS.minTopInteriorDeg
      || sharp.minSeparation < G21_PATTERN_LIMITS.minSeparation
      || Math.max(...xs) - Math.min(...xs) < 15
      || Math.max(...zs) - Math.min(...zs) < 15
    ) {
      continue;
    }
    const fingerprint = routeFingerprint(family, sampled.params, sampled.points);
    const scored = patternAestheticScore(sampled.points);
    const result = buildPatternResult({
      seed,
      attempts: attempt,
      points: sampled.points,
      orderedIds,
      tuning,
      extra: {
        patternStyle: DESIGNED.includes(family as G21PatternStyle)
          ? (family as G21PatternStyle)
          : undefined,
        route: { family, familyLabel, params: sampled.params, fingerprint },
        aesthetics: {
          score: scored.score,
          family,
          candidates: attempt,
          parts: scored.parts,
          chordCv: scored.chordCv,
          turnMeanDeg: scored.turnMeanDeg,
          turnCv: scored.turnCv,
          aspectRatio: scored.aspectRatio,
          segmentClearance: scored.segmentClearance,
        },
      },
    });
    if (!fallback) fallback = result;
    if (
      result.metrics.goldMaxTurn2uDeg <= G21_PATTERN_LIMITS.goldMaxTurn2uDeg
      && result.metrics.goldMinRadius >= G21_PATTERN_LIMITS.goldMinRadius
    ) {
      return result;
    }
  }
  if (fallback) return fallback;
  // 极端情况：退回圆相设计形态，保证可用（指标如实暴露）。
  return generateG22Pattern(seed ^ 0x9e3779b9, orderedIds, tuning, 'enso');
}

export type ChosenRoute = {
  pattern: StarPattern;
  entry: RouteHistoryEntry;
  /** 抽了几个种子才接受（1 = 第一个就与历史不同）。 */
  seedAttempts: number;
  /** 与最近历史的最小几何差异（u；无历史为 Infinity）。 */
  minHistoryDistance: number;
};

/** 新种子来源：优先 crypto，退回时间+Math.random。 */
export function freshRouteSeed(): number {
  const cryptoObj = (globalThis as { crypto?: Crypto }).crypto;
  if (cryptoObj?.getRandomValues) {
    const buffer = new Uint32Array(1);
    cryptoObj.getRandomValues(buffer);
    return buffer[0]! >>> 0;
  }
  return (Date.now() ^ Math.floor(Math.random() * 0xffffffff)) >>> 0;
}

/**
 * 抽一条与最近历史不同的线路：指纹不同 + 几何差异达阈值 +
 * 家族与上一条不同。抽满上限仍不达标时接受差异最大的一条
 * （如实返回其距离，不假装达标）。
 */
export function chooseRandomRoute(input: {
  orderedIds: readonly string[];
  tuning: CameraTuning;
  history: readonly RouteHistoryEntry[];
  nextSeed?: () => number;
  maxSeedAttempts?: number;
}): ChosenRoute {
  const nextSeed = input.nextSeed ?? freshRouteSeed;
  const maxAttempts = input.maxSeedAttempts ?? 60;
  const recent = input.history.slice(-G22_HISTORY_LIMIT);
  let best: ChosenRoute | null = null;
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    const seed = nextSeed() >>> 0;
    const pattern = generateG22Pattern(seed, input.orderedIds, input.tuning);
    const route = pattern.route!;
    const points = input.orderedIds.map((id) => pattern.positions.get(id)!);
    const minDistance = recent.length === 0
      ? Number.POSITIVE_INFINITY
      : Math.min(...recent.map((entry) => geometryDistance(points, entry.points)));
    const entry: RouteHistoryEntry = {
      seed,
      family: route.family,
      fingerprint: route.fingerprint,
      points: points.map((p) => p.toArray() as [number, number, number]),
    };
    const chosen: ChosenRoute = {
      pattern,
      entry,
      seedAttempts: attempt,
      minHistoryDistance: minDistance,
    };
    const fingerprintFresh = recent.every((e) => e.fingerprint !== route.fingerprint);
    const familyFresh = recent.length === 0
      || recent[recent.length - 1]!.family !== route.family;
    if (fingerprintFresh && familyFresh && minDistance >= G22_MIN_GEOMETRY_DISTANCE) {
      return chosen;
    }
    if (fingerprintFresh && (!best || minDistance > best.minHistoryDistance)) {
      best = chosen;
    }
  }
  if (best) return best;
  // 指纹全撞（理论上不可能）：返回最后一条并如实暴露。
  const seed = nextSeed() >>> 0;
  const pattern = generateG22Pattern(seed, input.orderedIds, input.tuning);
  const points = input.orderedIds.map((id) => pattern.positions.get(id)!);
  return {
    pattern,
    entry: {
      seed,
      family: pattern.route!.family,
      fingerprint: pattern.route!.fingerprint,
      points: points.map((p) => p.toArray() as [number, number, number]),
    },
    seedAttempts: maxAttempts + 1,
    minHistoryDistance: 0,
  };
}

type StorageLike = Pick<Storage, 'getItem' | 'setItem'>;

function defaultStorage(): StorageLike | null {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage;
  } catch {
    return null;
  }
}

/** 读最近线路历史（容错：损坏/缺失返回空，不抛）。 */
export function loadRouteHistory(storage: StorageLike | null = defaultStorage()): RouteHistoryEntry[] {
  if (!storage) return [];
  try {
    const raw = storage.getItem(G22_HISTORY_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((entry): entry is RouteHistoryEntry => (
      typeof entry === 'object' && entry !== null
      && typeof (entry as RouteHistoryEntry).fingerprint === 'string'
      && Array.isArray((entry as RouteHistoryEntry).points)
    )).slice(-G22_HISTORY_LIMIT);
  } catch {
    return [];
  }
}

/** 追加一条历史并只保留最近 5 条（写入失败静默，不影响旅程）。 */
export function saveRouteHistory(
  entry: RouteHistoryEntry,
  storage: StorageLike | null = defaultStorage(),
): RouteHistoryEntry[] {
  const history = [...loadRouteHistory(storage), entry].slice(-G22_HISTORY_LIMIT);
  if (storage) {
    try {
      storage.setItem(G22_HISTORY_STORAGE_KEY, JSON.stringify(history));
    } catch {
      // 隐私模式/配额满：避重退化为仅本会话，不报错。
    }
  }
  return history;
}
