import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { Vector3 } from 'three';
import { describe, expect, it } from 'vitest';

import { CAMERA_TUNING } from '../../src/engine/camera/CameraConfig';
import {
  PATH_CANDIDATE_IDS,
  createPathCandidate,
  type PathCandidateId,
} from '../../src/engine/camera/CameraPathCandidates';
import { arrivalPoseAt } from '../../src/engine/camera/CameraLegTrace';
import { BASELINE_SEED, buildLegs, plan } from '../engine/red-harness';

/**
 * C-R2 §6 原型数据生成器（**可复算的实验入口**，不是判据）。
 *
 * 它把 §6 的代表航线 × 三个候选导出成两份东西：
 * 1. `docs/evidence/m01-camera-03/c-r2/paths.json`——机器可读，报告与复审用；
 * 2. `docs/evidence/m01-camera-03/c-r2/camera-path-lab.html`——自包含、
 *    双击即可观看与切换的实验台（JSON 内联，不依赖网络与开发服务器）。
 *
 * 为什么生成器放在测试里：它必须走**产品自己的**代码路径
 * （`createOrbitPlan` → `createOrbitLeg` → `createPathCandidate`），
 * 而不是另写一份采样脚本。放成测试还顺带保证它在 CI 里天天被跑一遍。
 *
 * 它不做判定：断言只有「数据非空、端点与星轨契约成立」，几何比较留给
 * `camera-c-r2-candidates.test.ts` 与报告。
 */

const REPO_ROOT = join(__dirname, '..', '..');
const OUT_DIR = join(REPO_ROOT, 'docs', 'evidence', 'm01-camera-03', 'c-r2');
const SAMPLE_COUNT = 240;

/**
 * `easeInOutCubic` 的反函数（二分）。
 *
 * 产品里 `eased = easeInOutCubic(raw)`；实验台要显示「这一帧的真实速度」，
 * 就必须先知道它对应的 `raw`，才能取缓动导数。
 */
function rawOfEased(eased: number): number {
  let low = 0;
  let high = 1;
  for (let step = 0; step < 40; step += 1) {
    const mid = (low + high) / 2;
    const value = mid < 0.5 ? 4 * mid * mid * mid : 1 - Math.pow(-2 * mid + 2, 3) / 2;
    if (value < eased) low = mid;
    else high = mid;
  }
  return (low + high) / 2;
}

/**
 * 产物的**来源坐标**，写成固定值而不是「现在 / HEAD」。
 *
 * 第一版取 `new Date().toISOString()` 与 `git rev-parse HEAD`：每跑一次 `npx vitest run`
 * 就把已入库的 `paths.json` / `camera-path-lab.html` 改两行，报告里的 SHA-256 随即失效
 * ——**证据会自己过期**。现在归零成常量：要重新出图时显式给 env，
 * 让「产物变了」成为一次有意识的动作，而不是跑测试的副作用。
 */
const PROVENANCE = Object.freeze({
  sourceSha: process.env.M01C3_PROTOTYPE_SHA ?? '87f3e20ae6201a1a091ccbedcbd968d4fea22ebb',
  generatedAt: process.env.M01C3_PROTOTYPE_AT ?? '2026-12-11T02:28:45.975Z',
});

/** §6 的 8 类代表航线。 */
const REPRESENTATIVE: ReadonlyArray<{ key: string; label: string; pair: string }> = [
  { key: 'forward-near', label: '正向相邻', pair: 'departure→encounter' },
  { key: 'backward-near', label: '反向相邻', pair: 'encounter→departure' },
  { key: 'encounter-wish', label: 'L09 encounter→wish', pair: 'encounter→wish' },
  { key: 'wish-encounter', label: 'L20 wish→encounter', pair: 'wish→encounter' },
  { key: 'guardian-wish', label: 'guardian→wish', pair: 'guardian→wish' },
  { key: 'departure-guardian', label: 'departure→guardian', pair: 'departure→guardian' },
  { key: 'longest', label: '最长航段', pair: '' },
  { key: 'eternity-departure', label: '反向长段', pair: 'eternity→departure' },
];

function toTuple(vector: Vector3): [number, number, number] {
  return [
    Number(vector.x.toFixed(4)),
    Number(vector.y.toFixed(4)),
    Number(vector.z.toFixed(4)),
  ];
}

describe('C-R2 原型数据生成器', () => {
  it('导出代表航线 × 全部候选的几何与实验台', () => {
    const target = plan();
    const legs = buildLegs(target);

    // 可见星轨：一整个回路，画面上唯一的「星轨」就是它，候选只读不改。
    const rail: Array<[number, number, number]> = [];
    for (let index = 0; index <= 600; index += 1) {
      rail.push(toTuple(target.curve.getPointAt(index / 600, new Vector3())));
    }

    const stars = [...target.stances.values()].map((stance) => ({
      name: stance.nodeId,
      position: toTuple(stance.lookAt),
      docked: toTuple(stance.position),
      u: Number(stance.u.toFixed(6)),
    }));

    const longest = legs.slice().sort((a, b) => b.arcLength - a.arcLength)[0]!;

    const exported = REPRESENTATIVE.map((entry) => {
      const spec = entry.key === 'longest'
        ? longest
        : legs.find((item) => item.pair === entry.pair)!;
      const candidates = PATH_CANDIDATE_IDS.map((id: PathCandidateId) => {
        // 起点必须是**真实出发位姿**（不是候选自己算出来的那个点）：
        // 端点契约（REVIEW-FIX §3）要求 q=0 严格落在产品自己的停靠位上。
        const start = arrivalPoseAt(target, spec.leg.fromId, CAMERA_TUNING);
        if (!start) throw new Error(`${spec.id} 缺少出发位姿`);
        const candidate = createPathCandidate(id, {
          plan: target,
          leg: spec.leg,
          tuning: CAMERA_TUNING,
          startPosition: start.position,
        });
        const path: Array<[number, number, number]> = [];
        const forward: Array<[number, number, number]> = [];
        const railDistance: number[] = [];
        const speed: number[] = [];
        const forwardPoints: Vector3[] = [];
        const positions: Vector3[] = [];

        for (let index = 0; index <= SAMPLE_COUNT; index += 1) {
          const q = index / SAMPLE_COUNT;
          const position = candidate.positionAt(q, new Vector3());
          const look = candidate.forwardAt(q, new Vector3());
          const railPoint = candidate.railAt(q, new Vector3());
          positions.push(position);
          forwardPoints.push(look);
          path.push(toTuple(position));
          forward.push(toTuple(look));
          railDistance.push(Number(position.distanceTo(railPoint).toFixed(3)));
          speed.push(index === 0 ? 0 : position.distanceTo(positions[index - 1]!));
        }

        const arc = candidate.arcLength;
        const duration = spec.baseDuration;
        const meanStep = speed.reduce((sum, value) => sum + value, 0) / Math.max(1, speed.length - 1);

        // 瞬时速度：`|dP/dq| · ease'(raw) / T`。
        // `q` 是**缓动之后**的进度（与产品一致：`eased = easeInOutCubic(raw)`），
        // 所以这里先把 q 反解回 raw，再乘缓动导数——不然「速度」会把缓动曲线
        // 算进几何里，跨候选比较就没有意义（C-R1 §8.1 的坑）。
        const normalizedSpeed = speed.map((value, index) => {
          if (index === 0) return 0;
          const raw = rawOfEased(index / SAMPLE_COUNT);
          const rate = 12 * (raw < 0.5 ? raw * raw : (1 - raw) * (1 - raw));
          // `value` 是每 Δq 的位移，`|dP/dq| = value / Δq`。
          const slope = value * SAMPLE_COUNT;
          return Number(((slope * rate) / Math.max(1e-6, duration)).toFixed(3));
        });

        // 前视转向率（rad / 世界单位），与时长无关。
        const turnRate: number[] = [];
        let turnDensity = 0;
        for (let index = 1; index <= SAMPLE_COUNT; index += 1) {
          const angle = forwardPoints[index]!.angleTo(forwardPoints[index - 1]!);
          const step = Math.max(1e-9, speed[index]!);
          const value = angle / step;
          turnRate.push(Number(value.toFixed(4)));
          turnDensity = Math.max(turnDensity, value);
        }
        turnRate.unshift(turnRate[0] ?? 0);

        // 参数化均匀度：只在有效步长上量（G2 有驻留点，那个另报）。
        const guard = meanStep * 0.05;
        let minStep = Number.POSITIVE_INFINITY;
        let maxStep = 0;
        let stall = 1;
        for (const value of speed) {
          if (value <= 0) continue;
          stall = Math.min(stall, value / Math.max(1e-9, meanStep));
          if (value < guard) continue;
          minStep = Math.min(minStep, value);
          maxStep = Math.max(maxStep, value);
        }

        return {
          id: candidate.meta.id,
          label: candidate.meta.label,
          pathPolicy: candidate.meta.pathPolicy,
          forwardPolicy: candidate.meta.forwardPolicy,
          controlSpacing: candidate.meta.controlSpacing,
          note: candidate.meta.note,
          arcLength: Number(arc.toFixed(3)),
          turnDensity: Number(turnDensity.toFixed(4)),
          stepJitter: Number((maxStep / Math.max(1e-9, minStep)).toFixed(5)),
          stall: Number(stall.toFixed(5)),
          maxRailDeviation: Number(candidate.maxRailDeviation.toFixed(3)),
          path,
          forward,
          railDistance,
          speed: normalizedSpeed,
          turnRate,
        };
      });

      return {
        id: spec.id,
        slug: entry.key,
        label: entry.label,
        pair: spec.pair,
        backward: spec.backward,
        arcLength: Number(spec.arcLength.toFixed(3)),
        baseDuration: Number(spec.baseDuration.toFixed(3)),
        duration: Number(spec.baseDuration.toFixed(3)),
        candidates,
      };
    });

    const payload = {
      meta: {
        stage: 'M01-CAMERA-03-C-R2',
        sourceSha: PROVENANCE.sourceSha,
        seed: BASELINE_SEED,
        generatedAt: PROVENANCE.generatedAt,
        sampleCount: SAMPLE_COUNT,
        note: '可见星轨与七颗星坐标固定；候选只重画镜头自己走的线。',
      },
      candidates: PATH_CANDIDATE_IDS,
      stars,
      rail,
      frameScreen: rail.concat(
        exported.flatMap((leg) => leg.candidates.flatMap((candidate) => candidate.path)),
      ),
      legs: exported,
    };

    writeFileSync(join(OUT_DIR, 'paths.json'), `${JSON.stringify(payload, null, 1)}\n`, 'utf8');

    const template = readFileSync(join(OUT_DIR, 'lab-template.html'), 'utf8');
    // 内联 JSON：`file://` 下 fetch 会被 CORS 拦掉，双击打不开的「实验台」不算入口。
    const html = template.replace('__PAYLOAD__', JSON.stringify(payload).replace(/</g, '\\u003c'));
    writeFileSync(join(OUT_DIR, 'camera-path-lab.html'), html, 'utf8');

    // —— 只断言契约，不判优劣 ——
    expect(payload.legs.length).toBe(REPRESENTATIVE.length);
    for (const leg of payload.legs) {
      // 候选数随实验推进增长（G12 新核心加入后为 9）；契约是「导出全部候选」，
      // 不是某个写死的数字——写死会让每次加候选都误报，且不检验导出完整性。
      expect(leg.candidates.length).toBe(PATH_CANDIDATE_IDS.length);
      const byId = new Map(leg.candidates.map((candidate) => [candidate.id, candidate]));
      const reference = byId.get('G2')!;

      for (const candidate of leg.candidates) {
        expect(candidate.path.length).toBe(SAMPLE_COUNT + 1);
        expect(candidate.forward.length).toBe(SAMPLE_COUNT + 1);
        expect(candidate.turnRate.length).toBe(SAMPLE_COUNT + 1);
        expect(candidate.speed.length).toBe(SAMPLE_COUNT + 1);
        expect(candidate.arcLength).toBeGreaterThan(0);
        // 前视必须是单位向量（否则画出来的射线长度会骗人）。
        for (let index = 0; index <= SAMPLE_COUNT; index += 3) {
          const [x, y, z] = candidate.forward[index]!;
          expect(Math.hypot(x, y, z)).toBeGreaterThan(0.99);
          expect(Math.hypot(x, y, z)).toBeLessThan(1.01);
        }
      }

      // 端点契约：三个候选都从同一个出发位姿起步、落在同一个抵达构图上。
      for (const id of ['G4', 'G5'] as const) {
        const mine = byId.get(id)!;
        const first = mine.path[0]!;
        const last = mine.path[mine.path.length - 1]!;
        const referenceFirst = reference.path[0]!;
        const referenceLast = reference.path[reference.path.length - 1]!;
        for (let axis = 0; axis < 3; axis += 1) {
          expect(Math.abs(first[axis]! - referenceFirst[axis]!)).toBeLessThan(1e-3);
          expect(Math.abs(last[axis]! - referenceLast[axis]!)).toBeLessThan(1e-3);
        }
      }
    }

    console.log(
      '[CR2-PROTOTYPE]' +
        JSON.stringify({
          legs: payload.legs.length,
          bytes: JSON.stringify(payload).length,
          htmlBytes: html.length,
          out: 'docs/evidence/m01-camera-03/c-r2/',
        }),
    );
  }, 300_000);
});
