import { Vector3 } from 'three';
import { describe, expect, it } from 'vitest';

import { CAMERA_TUNING, type CameraTuning } from './CameraConfig';
import {
  lookAheadFraction,
  resolveLookAhead,
  resolveLookAheadDistance,
  type LookAheadResult,
} from './CameraLookAhead';
import { createEntryLeg, createOrbitLeg, createOrbitPlan, type OrbitPlan } from '../orbit/OrbitPlan';
import { OrbitSampler } from '../orbit/OrbitSampler';

/**
 * 动态前视的单元测试。
 *
 * 这一层决定「镜头此刻看向哪里」，五种错误都会直接变成用户看得见的现象：
 *
 * - 忘了反向的切向符号 → 倒着飞（实测航向误差 173°）；
 * - 不补伴轨偏移 → 镜头全程斜着眼睛看，直线航段也有 22° 假侧偏；
 * - 前视越过本段 → 短段上提前看见下一个节点，抵达前扭头；
 * - 弦角不设上限 → 急弯上看向 20 个单位外，所需角速度超过上限，只能滞后；
 * - 入场段越过终点 → 到站前看向星星身后的空处。
 *
 * 每条用例都给一个**可复算的几何读数**（夹角、距离、参数区间），
 * 不依赖求解器内部状态，因此「实现换了但行为对」也不会误红。
 */

const degrees = (radians: number): number => (radians * 180) / Math.PI;

const STRAIGHT = [
  ['a', [0, 0, 0]],
  ['b', [0, 0, -16]],
  ['c', [0, 0, -32]],
  ['d', [0, 0, -48]],
] as const;

/** 一条明显左转的弯路：b → c 之间转约 58°，c → d 再转 30°。 */
const LEFT_BEND = [
  ['a', [0, 0, 0]],
  ['b', [0, 0, -16]],
  ['c', [-13, 0, -26]],
  ['d', [-30, 0, -30]],
] as const;

/**
 * 四分之一圆：半径 12，弧长 18.85。
 *
 * 弦角限幅必须用**单向持续转弯**的夹具来测：ZIGZAG 那种 S 形上，走了 20 个单位
 * 的弦可能因为先左后右又转回切向附近，弦角反而是 0——用它测限幅会假绿。
 */
const QUARTER_ARC = [
  ['a', [0, 0, 0]],
  ['b', [0, 0, -12]],
  ['c', [-0.913, 0, -16.59]],
  ['d', [-3.515, 0, -20.485]],
  ['e', [-7.408, 0, -23.087]],
  ['f', [-12, 0, -24]],
] as const;

type Anchor = readonly (readonly [string, readonly [number, number, number]])[];

function build(anchors: Anchor): { plan: OrbitPlan; sampler: OrbitSampler } {
  const plan = createOrbitPlan(anchors.map(([id, position]) => ({ id, position: [...position] })));
  return { plan, sampler: new OrbitSampler(plan) };
}

function blank(): LookAheadResult {
  return { target: new Vector3(), u: null, distance: 0, requested: 0 };
}

function withLookAhead(patch: Partial<CameraTuning['lookAhead']>): CameraTuning {
  return { ...CAMERA_TUNING, lookAhead: { ...CAMERA_TUNING.lookAhead, ...patch } };
}

describe('前视距离：跟着速度走，两端都有硬边界', () => {
  it('静止时是基础距离，速度越高越远，但不越过上限', () => {
    expect(resolveLookAheadDistance(0, CAMERA_TUNING)).toBeCloseTo(CAMERA_TUNING.lookAhead.base, 9);
    expect(resolveLookAheadDistance(10, CAMERA_TUNING)).toBeCloseTo(6.5 + 3.2, 6);
    expect(resolveLookAheadDistance(1000, CAMERA_TUNING)).toBeCloseTo(CAMERA_TUNING.lookAhead.max, 9);
  });

  it('异常速度（NaN / 负数）退回基础距离，不把 NaN 传进几何', () => {
    expect(resolveLookAheadDistance(Number.NaN, CAMERA_TUNING)).toBeCloseTo(
      CAMERA_TUNING.lookAhead.base,
      9,
    );
    expect(resolveLookAheadDistance(-40, CAMERA_TUNING)).toBeCloseTo(CAMERA_TUNING.lookAhead.base, 9);
  });

  it('隐含的上下界（参数被改坏时也不会出现 0 距离或无限远）', () => {
    const tiny = withLookAhead({ base: 0, speedGain: 0 });
    expect(resolveLookAheadDistance(0, tiny)).toBeCloseTo(CAMERA_TUNING.lookAhead.min, 9);

    const huge = withLookAhead({ base: 999, speedGain: 0 });
    expect(resolveLookAheadDistance(0, huge)).toBeCloseTo(CAMERA_TUNING.lookAhead.max, 9);
  });
});

describe('正向飞行：沿路看', () => {
  it('直线航段上前视方向与切线重合，且落在前方', () => {
    const { plan, sampler } = build(STRAIGHT);
    const leg = createOrbitLeg(plan, 'a', 'd')!;
    const u = (leg.uFrom + leg.uTo) / 2;
    const position = sampler.railPointAt(u, new Vector3());

    const look = resolveLookAhead(sampler, leg, position, u, 0, CAMERA_TUNING, blank());
    const tangent = sampler.tangentAt(u, new Vector3());
    const direction = look.target.clone().sub(position).normalize();

    expect(look.u).not.toBeNull();
    expect(look.u!).toBeGreaterThan(u);
    expect(degrees(direction.angleTo(tangent))).toBeLessThan(1);
    // 直线段的弦长就是请求距离：没有限幅、没有夹紧。
    expect(look.requested).toBeCloseTo(CAMERA_TUNING.lookAhead.base, 9);
    expect(look.distance).toBeCloseTo(CAMERA_TUNING.lookAhead.base, 5);
  });

  it('速度越快前视越远（提前量随时间增大）', () => {
    const { plan, sampler } = build(STRAIGHT);
    const leg = createOrbitLeg(plan, 'a', 'd')!;
    const u = (leg.uFrom + leg.uTo) / 2;
    const position = sampler.railPointAt(u, new Vector3());

    const slow = resolveLookAhead(sampler, leg, position, u, 0, CAMERA_TUNING, blank());
    const slowDistance = slow.distance;
    const fast = resolveLookAhead(sampler, leg, position, u, 20, CAMERA_TUNING, blank());

    expect(fast.requested).toBeGreaterThan(slow.requested);
    expect(fast.distance).toBeGreaterThan(slowDistance);
  });
});

describe('反向飞行：前视跟着新的前进方向', () => {
  it('反向航段的前视参数变小（朝 u 减小方向），方向与 -切向 重合', () => {
    const { plan, sampler } = build(STRAIGHT);
    const leg = createOrbitLeg(plan, 'd', 'a')!;
    const u = (leg.uFrom + leg.uTo) / 2;
    const position = sampler.railPointAt(u, new Vector3());

    const look = resolveLookAhead(sampler, leg, position, u, 0, CAMERA_TUNING, blank());
    const travel = sampler.tangentAt(u, new Vector3()).negate();
    const direction = look.target.clone().sub(position).normalize();

    expect(leg.backward).toBe(true);
    expect(look.u!).toBeLessThan(u);
    // 直线段上弦与切向重合，所以这里可以要求 1° 以内。
    expect(degrees(direction.angleTo(travel))).toBeLessThan(1);
  });

  it('反向航段在弯道上同样朝着 -切向：弦与切向的夹角只是提前量，不是反向', () => {
    const { plan, sampler } = build(LEFT_BEND);
    const leg = createOrbitLeg(plan, 'd', 'a')!;
    const u = (leg.uFrom + leg.uTo) / 2;
    const position = sampler.railPointAt(u, new Vector3());

    const look = resolveLookAhead(sampler, leg, position, u, 0, CAMERA_TUNING, blank());
    const travel = sampler.tangentAt(u, new Vector3()).negate();
    const direction = look.target.clone().sub(position).normalize();

    expect(degrees(direction.angleTo(travel))).toBeLessThan(10);
    // 关键：接着往前走，不是回头。
    expect(direction.dot(travel)).toBeGreaterThan(0.98);
  });

  it('负对照：漏掉反向符号会整整差 180°（镜头倒着看）', () => {
    const { plan, sampler } = build(STRAIGHT);
    const leg = createOrbitLeg(plan, 'd', 'a')!;
    const u = (leg.uFrom + leg.uTo) / 2;
    const position = sampler.railPointAt(u, new Vector3());

    const correct = resolveLookAhead(sampler, leg, position, u, 0, CAMERA_TUNING, blank())
      .target.clone()
      .sub(position)
      .normalize();
    // 旧写法：不看 `leg.backward`，一律按 u 增大方向取前视点。
    const wrong = resolveLookAhead(sampler, createOrbitLeg(plan, 'a', 'd')!, position, u, 0, CAMERA_TUNING, blank())
      .target.clone()
      .sub(position)
      .normalize();

    expect(correct.dot(wrong)).toBeLessThan(-0.99);
    expect(Math.abs(degrees(correct.angleTo(wrong)) - 180)).toBeLessThan(1);
  });
});

describe('弯道预判：入弯之前视线已经朝弯内侧偏', () => {
  /** 采样整段，返回「视线偏离瞬时切向」的峰值，以及峰值处的转向侧是否一致。 */
  function scan(anchors: Anchor, from: string, to: string) {
    const { plan, sampler } = build(anchors);
    const leg = createOrbitLeg(plan, from, to)!;
    const low = Math.min(leg.uFrom, leg.uTo);
    const high = Math.max(leg.uFrom, leg.uTo);
    const span = high - low;

    let maxDeg = 0;
    let sideMatches = true;

    for (let index = 2; index <= 62; index += 1) {
      const u = low + (span * index) / 64;
      const position = sampler.railPointAt(u, new Vector3());
      const look = resolveLookAhead(sampler, leg, position, u, 0, CAMERA_TUNING, blank());

      const tangent = sampler.tangentAt(u, new Vector3());
      const tangentAhead = sampler.tangentAt(Math.min(high, u + span * 0.06), new Vector3());
      const direction = look.target.clone().sub(position).normalize();
      const angle = degrees(direction.angleTo(tangent));

      if (angle <= maxDeg) {
        continue;
      }

      maxDeg = angle;
      // 弯的侧向：切向接下来往哪边转。视线应当朝同一侧偏（提前入弯）。
      const turnSide = Math.sign(tangent.clone().cross(tangentAhead).y);
      const lookSide = Math.sign(tangent.clone().cross(direction).y);
      sideMatches = turnSide === 0 || lookSide === turnSide;
    }

    return { maxDeg, sideMatches };
  }

  it('直线航段上没有任何「预判偏角」（否则说明前视被别的东西带歪了）', () => {
    const straight = scan(STRAIGHT, 'a', 'd');
    expect(straight.maxDeg).toBeLessThan(1);
  });

  it('弯道上视线在到达弯点前就偏向弯内侧，且不超过弦角上限', () => {
    const bend = scan(LEFT_BEND, 'a', 'd');
    // 8° 是「看得出在提前入弯」的下限：55° 视场下，3° 才刚有感觉。
    expect(bend.maxDeg).toBeGreaterThan(8);
    // 上限由 `maxChord` 给出：22° 是为了不让镜头「斜着看」。
    expect(bend.maxDeg).toBeLessThan(degrees(CAMERA_TUNING.lookAhead.maxChord) + 1.5);
    expect(bend.sideMatches).toBe(true);
  });
});

describe('弦角限幅：急弯上把前视距离收回来', () => {
  const tight = withLookAhead({ base: 16, speedGain: 0, max: 16 });

  /** 在四分之一圆上取一个点，返回风标读数（弦长 + 弦角）。 */
  function probe(maxChord: number) {
    const { plan, sampler } = build(QUARTER_ARC);
    const leg = createOrbitLeg(plan, 'b', 'f')!;
    const low = Math.min(leg.uFrom, leg.uTo);
    const high = Math.max(leg.uFrom, leg.uTo);
    // 刚进弯：往前 16 个单位的弦角约 38°，远超 22° 的上限。
    const u = low + (high - low) * 0.02;
    const position = sampler.railPointAt(u, new Vector3());

    const look = resolveLookAhead(
      sampler,
      leg,
      position,
      u,
      0,
      { ...tight, lookAhead: { ...tight.lookAhead, maxChord } },
      blank(),
    );
    const here = sampler.railPointAt(u, new Vector3());
    const ahead = sampler.railPointAt(look.u!, new Vector3());
    const chord = ahead.clone().sub(here);

    return {
      requested: look.requested,
      // `distance` 是**弦长**，不是弧长：急弯上它必然小于请求的弧长。
      distance: look.distance,
      chordDeg: degrees(chord.normalize().angleTo(sampler.tangentAt(u, new Vector3()))),
      u,
    };
  }

  it('限幅生效：弦角被压在 22°，前视距离随之收短（不是「看着很远其实斜着看」）', () => {
    const limited = probe(CAMERA_TUNING.lookAhead.maxChord);

    expect(limited.requested).toBeCloseTo(16, 9);
    const cap = degrees(CAMERA_TUNING.lookAhead.maxChord);
    // 上限必须**真的贴上**：如果这里只有 5°，说明这个夹具根本没进入限幅区，
    // 那么「小于上限」的断言就是假绿。
    expect(limited.chordDeg).toBeGreaterThan(cap - 2);
    expect(limited.chordDeg).toBeLessThanOrEqual(cap + 1);
    // 弦长 ≈ 2R·sin(cap) = 8.99，明显短于请求的 16。
    expect(limited.distance).toBeLessThan(limited.requested * 0.7);
    // 也不许收到「没有提前量」：下限是 0.6 个世界单位。
    expect(limited.distance).toBeGreaterThan(0.55);
  });

  it('负对照：同一位置不限幅时弦角 38°、前视距离多出三四个世界单位', () => {
    const limited = probe(CAMERA_TUNING.lookAhead.maxChord);
    const unlimited = probe(Math.PI);
    const cap = degrees(CAMERA_TUNING.lookAhead.maxChord);

    // 主证据是弦角：38° 对 22°，一眼就能看出「斜着看」。
    expect(unlimited.chordDeg).toBeGreaterThan(cap + 10);
    // 距离是次证据：Catmull-Rom 在圆上会被轻微压平（有效半径 > 12），
    // 所以弦长差不到两倍——这是几何事实，不为了凑倍数去改夹具。
    expect(unlimited.distance).toBeGreaterThan(limited.distance + 3);
  });
});

describe('不越过本段：短航段上不提前看下一段', () => {
  it('请求距离超过剩余航段时，前视点正好停在段尾', () => {
    const { plan, sampler } = build(STRAIGHT);
    const leg = createOrbitLeg(plan, 'a', 'b')!;
    const u = leg.uFrom + (leg.uTo - leg.uFrom) * 0.2;
    const position = sampler.railPointAt(u, new Vector3());

    const look = resolveLookAhead(sampler, leg, position, u, 0, withLookAhead({ base: 40, max: 40, speedGain: 0 }), blank());
    const high = Math.max(leg.uFrom, leg.uTo);
    const end = sampler.railPointAt(high, new Vector3());

    expect(look.u!).toBeCloseTo(high, 9);
    expect(lookAheadFraction(leg, look.u)).toBe(1);
    // 目标点就是段尾（没有越过到下一段去）。
    expect(look.target.distanceTo(end)).toBeLessThan(1e-6);
  });

  it('段尾处请求再远，也不会跑到下一段', () => {
    const { plan, sampler } = build(STRAIGHT);
    const leg = createOrbitLeg(plan, 'b', 'c')!;
    const position = sampler.railPointAt(leg.uTo, new Vector3());
    const look = resolveLookAhead(sampler, leg, position, leg.uTo, 0, CAMERA_TUNING, blank());

    expect(look.u!).toBeCloseTo(leg.uTo, 9);
    expect(lookAheadFraction(leg, look.u)).toBe(1);
  });
});

describe('伴轨偏移补偿：直线航段不许「斜着眼睛看」', () => {
  it('镜头横向偏移时，前视方向仍与轨道平行', () => {
    const { plan, sampler } = build(STRAIGHT);
    const leg = createOrbitLeg(plan, 'a', 'd')!;
    const u = (leg.uFrom + leg.uTo) / 2;
    // 与 `OrbitSampler` 中段偏移同量级：横向 2.6、抬升 0.5。
    const position = sampler.railPointAt(u, new Vector3()).add(new Vector3(2.6, 0.5, 0));

    const look = resolveLookAhead(sampler, leg, position, u, 0, CAMERA_TUNING, blank());
    const direction = look.target.clone().sub(position).normalize();
    const tangent = sampler.tangentAt(u, new Vector3());

    expect(degrees(direction.angleTo(tangent))).toBeLessThan(1);
  });

  it('负对照：瞄准最近的轨道点会带出 20° 量级的假侧偏', () => {
    const { plan, sampler } = build(STRAIGHT);
    const leg = createOrbitLeg(plan, 'a', 'd')!;
    const u = (leg.uFrom + leg.uTo) / 2;
    const position = sampler.railPointAt(u, new Vector3()).add(new Vector3(2.6, 0.5, 0));

    const look = resolveLookAhead(sampler, leg, position, u, 0, CAMERA_TUNING, blank());
    // 旧做法：目标点直接用轨道点，不补镜头偏移。
    const naive = sampler.railPointAt(look.u!, new Vector3()).sub(position).normalize();
    const tangent = sampler.tangentAt(u, new Vector3());

    expect(degrees(naive.angleTo(tangent))).toBeGreaterThan(8);
  });
});

describe('入场直线段：沿引导线看，不穿过终点', () => {
  it('接近终点时前视点就是终点本身，剩下的距离如实报出', () => {
    const { plan, sampler } = build(STRAIGHT);
    const leg = createEntryLeg(plan, 'b', CAMERA_TUNING, new Vector3(0, 12, 45))!;
    const position = leg.from.clone().lerp(leg.to, 0.97);
    const remaining = position.distanceTo(leg.to);

    const look = resolveLookAhead(sampler, leg, position, null, 0, CAMERA_TUNING, blank());

    expect(look.target.distanceTo(leg.to)).toBeLessThan(1e-9);
    expect(look.distance).toBeCloseTo(remaining, 6);
    expect(look.u).toBeNull();
  });

  it('已经在终点上时距离为 0，目标就是终点（不沿用上一帧的旧目标）', () => {
    const { plan, sampler } = build(STRAIGHT);
    const leg = createEntryLeg(plan, 'b', CAMERA_TUNING, new Vector3(0, 12, 45))!;
    const look = resolveLookAhead(sampler, leg, leg.to.clone(), null, 0, CAMERA_TUNING, blank());

    expect(look.distance).toBe(0);
    expect(look.target.distanceTo(leg.to)).toBeLessThan(1e-9);
  });

  it('远离终点时取请求距离，但不越过终点', () => {
    const { plan, sampler } = build(STRAIGHT);
    const leg = createEntryLeg(plan, 'b', CAMERA_TUNING, new Vector3(0, 12, 45))!;
    const position = leg.from.clone().lerp(leg.to, 0.1);

    const look = resolveLookAhead(sampler, leg, position, null, 0, CAMERA_TUNING, blank());
    const remaining = position.distanceTo(leg.to);

    expect(look.distance).toBeCloseTo(Math.min(CAMERA_TUNING.lookAhead.base, remaining), 6);
    expect(position.distanceTo(look.target)).toBeLessThanOrEqual(remaining + 1e-9);
  });
});

describe('防御分支：主轨道参数缺失时朝本段抵达位看', () => {
  it('railU 为 null 时目标指向本段抵达位，而不是留着上一帧的目标', () => {
    const { plan, sampler } = build(LEFT_BEND);
    const leg = createOrbitLeg(plan, 'a', 'd')!;
    const u = (leg.uFrom + leg.uTo) / 2;
    const position = sampler.railPointAt(u, new Vector3());
    const arrival = sampler.arrivalFrame(leg)!;

    const stale = blank();
    stale.target.set(999, 999, 999);
    const look = resolveLookAhead(sampler, leg, position, null, 0, CAMERA_TUNING, stale);

    const direction = look.target.clone().sub(position).normalize();
    expect(look.u).toBeNull();
    expect(look.target.x).toBeLessThan(900);
    expect(direction.dot(arrival.travelDirection)).toBeGreaterThan(0.95);
  });
});

describe('前视点的段内相对位置', () => {
  it('入场段没有主轨道参数，返回 null 而不是 0', () => {
    const { plan } = build(STRAIGHT);
    const leg = createEntryLeg(plan, 'b', CAMERA_TUNING, new Vector3(0, 12, 45))!;
    expect(lookAheadFraction(leg, 0.5)).toBeNull();
    expect(lookAheadFraction(leg, null)).toBeNull();
  });

  it('主轨道上映射到 0…1，越界时夹紧', () => {
    const { plan } = build(STRAIGHT);
    const leg = createOrbitLeg(plan, 'a', 'c')!;
    const low = Math.min(leg.uFrom, leg.uTo);
    const high = Math.max(leg.uFrom, leg.uTo);

    expect(lookAheadFraction(leg, low)).toBe(0);
    expect(lookAheadFraction(leg, high)).toBe(1);
    expect(lookAheadFraction(leg, (low + high) / 2)).toBeCloseTo(0.5, 6);
    expect(lookAheadFraction(leg, high + 1)).toBe(1);
    expect(lookAheadFraction(leg, low - 1)).toBe(0);
  });
});
