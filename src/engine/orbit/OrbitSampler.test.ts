import { Vector3 } from 'three';
import { describe, expect, it } from 'vitest';

import { CAMERA_TUNING } from '../camera/CameraConfig';

import { createOrbitLeg, createOrbitPlan, resolveArrivalFrame, type OrbitPlan } from './OrbitPlan';
import { COMPANION, edgeWeight, OrbitSampler } from './OrbitSampler';
import { COMPANION_NODE_ANCHOR_WINDOW } from './OrbitSampler';

/**
 * 伴轨偏移：摄像机的实际位置 = 轨道点 + 这个偏移。
 *
 * 偏移不是随手加的抖动，而是一组有明确端点的函数：
 * 两端必须精确复现停靠位（否则「抵达构图」会出现第二套定义），
 * 中段必须收敛到一个小量（否则「沿着线飞」只是说法）。
 */

const ANCHORS = [
  { id: 'alpha', position: [0, 0, 0] as const },
  { id: 'beta', position: [6.2, 2.1, -10.4] as const },
  { id: 'gamma', position: [-5.1, 3.3, -22.8] as const },
];

const PLAN: OrbitPlan = createOrbitPlan(ANCHORS, CAMERA_TUNING);
const SAMPLER = new OrbitSampler(PLAN, CAMERA_TUNING);

describe('端点必须等于停靠位', () => {
  it('s = 0 与 s = 1 精确落在两端 stance 上', () => {
    const leg = createOrbitLeg(PLAN, 'alpha', 'beta', CAMERA_TUNING)!;

    const start = SAMPLER.sample(leg, 0);
    expect(start.position.distanceTo(PLAN.stances.get('alpha')!.position)).toBeLessThan(1e-6);

    const end = SAMPLER.sample(leg, 1);
    expect(end.position.distanceTo(PLAN.stances.get('beta')!.position)).toBeLessThan(1e-6);
  });

  it('反向 leg 的端点落在**反向抵达位**，不是正向停靠位', () => {
    const leg = createOrbitLeg(PLAN, 'gamma', 'alpha', CAMERA_TUNING)!;
    const forward = PLAN.stances.get('alpha')!;
    const backward = resolveArrivalFrame(PLAN, 'alpha', true, CAMERA_TUNING)!;

    // 段首仍是出发机位（改道的起点就是镜头此刻所在处）。
    expect(SAMPLER.sample(leg, 0).position.distanceTo(PLAN.stances.get('gamma')!.position))
      .toBeLessThan(1e-6);

    // 段尾是**这一侧**的抵达位。这是本次改动有意变更的契约：
    // `plan.stances` 按「沿 u 增大方向抵达」定义，后撤到 `−tangent` 侧；
    // 反向飞时那个位置在前进方向的**前方**，镜头会飞过星星再回头 180°。
    // 所以反向抵达停在 `+tangent` 一侧，位置与正向停靠位相距 2 × arrivalDistance。
    const end = SAMPLER.sample(leg, 1).position;
    expect(end.distanceTo(backward.position)).toBeLessThan(1e-6);
    expect(end.distanceTo(forward.position)).toBeCloseTo(CAMERA_TUNING.arrivalDistance * 2, 1);
  });
});

describe('切向：零分配实现与 three 逐位一致', () => {
  it('tangentAt 与 curve.getTangentAt 结果相同（1e-12）', () => {
    const out = new Vector3();

    for (const u of [0, 0.013, 0.25, 0.5, 0.6667, 0.9, 0.999, 1]) {
      const reference = PLAN.curve.getTangentAt(u, new Vector3());
      const actual = SAMPLER.tangentAt(u, out);

      expect(actual).toBe(out);
      expect(actual.distanceTo(reference)).toBeLessThan(1e-12);
    }
  });

  it('越界 u 被夹紧，不会读到曲线之外', () => {
    const low = SAMPLER.tangentAt(-3, new Vector3());
    const high = SAMPLER.tangentAt(4, new Vector3());

    expect(low.distanceTo(PLAN.curve.getTangentAt(0, new Vector3()))).toBeLessThan(1e-12);
    expect(high.distanceTo(PLAN.curve.getTangentAt(1, new Vector3()))).toBeLessThan(1e-12);
  });

  it('连续调用复用同一批临时量：结果不累积、不残留', () => {
    const out = new Vector3();
    const first = SAMPLER.tangentAt(0.3, out).clone();
    SAMPLER.tangentAt(0.8, out);

    expect(SAMPLER.tangentAt(0.3, out).distanceTo(first)).toBeLessThan(1e-12);
  });
});

describe('端点权值', () => {
  it('s = 0 / 1 为 1，中段为 0', () => {
    expect(edgeWeight(0)).toBeCloseTo(1, 9);
    expect(edgeWeight(1)).toBeCloseTo(1, 9);
    expect(edgeWeight(0.5)).toBe(0);
  });

  it('收拢区之外恒为 0，不会出现「忽远忽近」的抖动', () => {
    for (let s = COMPANION.edge; s <= 1 - COMPANION.edge; s += 0.05) {
      expect(edgeWeight(s)).toBe(0);
    }
  });
});

describe('偏移上界', () => {
  it('声明上界就是解析上确界 d + r（切向竖直分量不允许被漏掉）', () => {
    const d = CAMERA_TUNING.arrivalDistance;
    const r = CAMERA_TUNING.arrivalRise;
    // 端点偏移 = √(d² + r² − 2·d·r·T.y)，|T.y| ≤ 1 时上确界是 d + r。
    expect(COMPANION.endpointOffset).toBeCloseTo(d + r, 10);

    // 水平切向只是它的一个特例：早期版本把上界写成 √(d²+r²)，真线路上会破。
    const horizontal = Math.hypot(d, r);
    expect(COMPANION.endpointOffset).toBeGreaterThan(horizontal);
    expect(COMPANION.endpointOffset / horizontal).toBeLessThan(1.2);
  });

  it('端点偏移等于逐节点的精确解析值（不是「不超过上界」那么松）', () => {
    for (const anchor of PLAN.anchors) {
      const stance = PLAN.stances.get(anchor.id);
      if (!stance) continue;

      const exact = Math.sqrt(
        CAMERA_TUNING.arrivalDistance ** 2 +
          CAMERA_TUNING.arrivalRise ** 2 -
          2 * CAMERA_TUNING.arrivalDistance * CAMERA_TUNING.arrivalRise * stance.tangent.y,
      );

      expect(SAMPLER.stanceOf(anchor.id)?.distanceTo(stance.position) ?? Infinity).toBeLessThan(1e-9);
      expect(exact).toBeLessThanOrEqual(COMPANION.endpointOffset + 1e-9);
    }
  });

  it('整段采样中，偏移模长不超过声明上界', () => {
    const leg = createOrbitLeg(PLAN, 'alpha', 'gamma', CAMERA_TUNING)!;

    for (let index = 0; index <= 200; index += 1) {
      const sample = SAMPLER.sample(leg, index / 200);
      expect(sample.offset).toBeLessThanOrEqual(SAMPLER.maxOffset + 1e-6);
    }
  });

  it('偏移上界：中段可能被节点锚定（B03），任何位置都不超过端点偏移', () => {
    // ⚠️ 这条契约在 B03 之后**变了**，必须写清楚：
    //
    // 旧契约是「中段偏移收敛到 3.5 以内（贴着轨道飞）」。锚定窗口取 18 个世界单位，
    // 而本文件的两条路线段长只有 23–46 —— 窗口把整段都盖住了，于是**中段也会**
    // 被锚到停靠几何（7.2 量级）。这不是实现写错，而是「锚定窗口相对段长偏大」
    // 这个**已声明的代价**（报告 §5）：它换来的是折角处不再出现单帧 47 倍位移。
    //
    // 所以这里判两件事：
    // 1. 任何位置的偏移都不得超过端点偏移上界（几何硬边界，一直成立）；
    // 2. 节点附近的偏移必须**真的**收敛到停靠几何（否则锚定没接上）。
    const leg = createOrbitLeg(PLAN, 'alpha', 'gamma', CAMERA_TUNING)!;
    const betaU = PLAN.stances.get('beta')!.u;

    let maxAny = 0;
    let maxNearNode = 0;

    for (let index = 0; index <= 400; index += 1) {
      const s = index / 400;
      if (!(s > COMPANION.edge && s < 1 - COMPANION.edge)) continue;
      const sample = SAMPLER.sample(leg, s);
      maxAny = Math.max(maxAny, sample.offset);
      const u = leg.uFrom + (leg.uTo - leg.uFrom) * s;
      if (Math.abs(u - betaU) * PLAN.totalLength <= COMPANION_NODE_ANCHOR_WINDOW) {
        maxNearNode = Math.max(maxNearNode, sample.offset);
      }
    }

    // 硬边界：端点偏移上界（d + r = 8.05）。
    expect(maxAny).toBeLessThanOrEqual(COMPANION.endpointOffset + 1e-6);
    // 锚定确实接上了：节点附近的偏移到了停靠几何的量级，而不是中段的小量。
    expect(maxNearNode).toBeGreaterThan(CAMERA_TUNING.arrivalDistance * 0.9);
  });
});

describe('采样连续性与分配', () => {
  it('相邻采样的位置差随步长收敛，没有尖点', () => {
    const leg = createOrbitLeg(PLAN, 'alpha', 'gamma', CAMERA_TUNING)!;
    const step = 1 / 400;
    const positions: Vector3[] = [];

    for (let index = 0; index <= 400; index += 1) {
      positions.push(SAMPLER.sample(leg, index * step).position.clone());
    }

    const deltas: number[] = [];
    for (let index = 1; index < positions.length; index += 1) {
      deltas.push(positions[index]!.distanceTo(positions[index - 1]!));
    }

    const average = deltas.reduce((sum, value) => sum + value, 0) / deltas.length;
    expect(Math.max(...deltas)).toBeLessThan(Math.max(average * 3, 0.5));
  });

  it('同一实例反复采样返回同一个结果对象（每帧不新建对象）', () => {
    const leg = createOrbitLeg(PLAN, 'alpha', 'beta', CAMERA_TUNING)!;
    const first = SAMPLER.sample(leg, 0.3);
    const second = SAMPLER.sample(leg, 0.6);

    expect(first).toBe(second);
    expect(first.position).toBe(second.position);
  });

  it('s 越界被夹紧', () => {
    const leg = createOrbitLeg(PLAN, 'alpha', 'beta', CAMERA_TUNING)!;

    const low = SAMPLER.sample(leg, -1).position.distanceTo(PLAN.stances.get('alpha')!.position);
    const high = SAMPLER.sample(leg, 5).position.distanceTo(PLAN.stances.get('beta')!.position);

    expect(low).toBeLessThan(1e-6);
    expect(high).toBeLessThan(1e-6);
  });

  it('stanceOf 暴露计划的停靠位，供运动控制器对齐终点', () => {
    expect(SAMPLER.stanceOf('beta')!.distanceTo(PLAN.stances.get('beta')!.position)).toBeLessThan(
      1e-9,
    );
    expect(SAMPLER.stanceOf('nope')).toBeNull();
  });
});
