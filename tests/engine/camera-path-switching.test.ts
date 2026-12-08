import { Vector3 } from 'three';
import { describe, expect, it } from 'vitest';

import { CAMERA_TUNING } from '../../src/engine/camera/CameraConfig';
import { CameraMotion } from '../../src/engine/camera/CameraMotion';
import { arrivalPoseAt, endLookAtFor, traceLeg } from '../../src/engine/camera/CameraLegTrace';
import { createPathState, referencePathInto } from '../../src/engine/camera/CameraPathEvaluation';
import { DEVIATION_JOIN_WINDOW } from '../../src/engine/camera/CameraMotion';
import {
  createEntryLeg,
  createOrbitLeg,
  createOrbitLegFromU,
  resolveArrivalFrame,
  type OrbitLeg,
  type OrbitPlan,
} from '../../src/engine/orbit/OrbitPlan';
import { OrbitSampler } from '../../src/engine/orbit/OrbitSampler';

import { buildLegs, plan } from './red-harness';

/**
 * B05：正反向、中途改道与接轨。
 *
 * ## 判据的形状
 *
 * 这些场景的共同要求只有三句话：
 *
 * 1. **不回起点**：新计划的起点是「此刻屏幕上那个位姿」，不是上一个停靠位；
 * 2. **不重置位置**：切换的那一帧不许出现位移（`travelOrbit` 不改当前位姿）；
 * 3. **不重复业务事件**：穿过中间节点不算抵达，`arrived` 只在真正的终点触发一次。
 *
 * 它们都不需要「跑完一整段」才能判，所以这里用**短片段 + 精确断言**，
 * 而不是又录一条完整轨迹。
 */

const specs = buildLegs();
const specOf = (pair: string) => {
  const found = specs.find((row) => row.pair === pair);
  if (!found) throw new Error(`缺少航段 ${pair}`);
  return found;
};

type Rig = {
  plan: OrbitPlan;
  sampler: OrbitSampler;
  motion: CameraMotion;
};

function createRig(): Rig {
  const target = plan();
  const sampler = new OrbitSampler(target, CAMERA_TUNING);
  const motion = new CameraMotion({ sampler, tuning: CAMERA_TUNING });
  return { plan: target, sampler, motion };
}

/** 把镜头放到某个节点的停靠位（产品里「上一段刚抵达」的状态）。 */
function placeAt(rig: Rig, nodeId: string): void {
  const pose = arrivalPoseAt(rig.plan, nodeId);
  if (!pose) throw new Error(`拿不到 ${nodeId} 的停靠位`);
  rig.motion.setPose(pose.position, pose.quaternion, rig.plan.stances.get(nodeId)!.u);
}

function lookAtFor(rig: Rig, leg: OrbitLeg): Vector3 {
  const arrival = rig.sampler.arrivalFrame(leg, CAMERA_TUNING);
  const rail = arrival ? arrival.railPoint : rig.sampler.sample(leg, 1, CAMERA_TUNING).rail;
  return endLookAtFor(rail, CAMERA_TUNING);
}

/** 推进 n 帧，返回「抵达」发生的帧号（0 起）。 */
function advanceCountingArrivals(motion: CameraMotion, frames: number): number[] {
  const arrivals: number[] = [];
  for (let index = 0; index < frames; index += 1) {
    const frame = motion.update(1 / 60);
    if (frame.arrived) arrivals.push(index);
  }
  return arrivals;
}

describe('B05-1 正反向都连续（同一条轨道，两个方向）', () => {
  it('W-01 `encounter→departure` 与 `departure→encounter`：比值都 ≤ 8，且前进方向相反', () => {
    const forward = specOf('departure→encounter');
    const backward = specOf('encounter→departure');
    expect(forward.backward).toBe(false);
    expect(backward.backward).toBe(true);

    const measure = (spec: typeof forward) => {
      const trace = traceLeg(plan(), spec.leg, { fps: 60, geometryPoints: 2 });
      const steps = trace.frames
        .slice(1)
        .map((frame) => frame.step)
        .sort((left, right) => left - right);
      const median = steps[Math.floor(steps.length / 2)]!;
      // 前进方向必须在**同一个 u** 上比：两条腿的巡航帧落在不同位置，
      // 直接各取「第 10 帧巡航」会拿到相距十几单位的两个点（实测点积 -0.38，
      // 那是采样错位，不是方向不一致）。
      if (spec.leg.kind !== 'rail') throw new Error('W-01 只测轨段');
      const midU = (spec.leg.uFrom + spec.leg.uTo) / 2;
      const frames = trace.frames.filter((frame) => frame.u !== null);
      let pick = frames[0]!;
      let best = Number.POSITIVE_INFINITY;
      for (const frame of frames) {
        const gap = Math.abs((frame.u as number) - midU);
        if (gap < best) {
          best = gap;
          pick = frame;
        }
      }
      const index = trace.frames.indexOf(pick);
      const previous = trace.frames[Math.max(0, index - 1)]!;
      const direction = new Vector3(...pick.position)
        .sub(new Vector3(...previous.position))
        .normalize();
      const atU = pick.u as number;
      return {
        ratio: steps[steps.length - 1]! / Math.max(1e-12, median),
        direction,
        atU,
        frames: trace.frames.length,
      };
    };

    const a = measure(forward);
    const b = measure(backward);

    console.log(
      '[M01C3B-SWITCH]' +
        JSON.stringify({
          case: 'W-01',
          forward: { pair: forward.pair, ratio: Number(a.ratio.toFixed(2)), frames: a.frames },
          backward: { pair: backward.pair, ratio: Number(b.ratio.toFixed(2)), frames: b.frames },
          directionDot: Number(a.direction.dot(b.direction).toFixed(4)),
          atU: [Number(a.atU.toFixed(4)), Number(b.atU.toFixed(4))],
        }),
    );

    // 两个方向都连续。
    expect(a.ratio).toBeLessThanOrEqual(8);
    expect(b.ratio).toBeLessThanOrEqual(8);
    // 方向必须相反（这是「反向」的定义，不是靠 `backward` 标志自证）。
    // 容差放到 -0.9：两个采样点仍相差一帧的弧长，在曲线上会有 3–5° 的偏差。
    expect(a.direction.dot(b.direction)).toBeLessThan(-0.9);
  });
});

describe('B05-2 中途暂停改道：不回起点、不重置位置', () => {
  it('W-02 暂停后选另一颗星：新计划起点 = 暂停时的交付位姿，切换帧无位移', () => {
    const rig = createRig();
    placeAt(rig, 'departure');
    const first = createOrbitLeg(rig.plan, 'departure', 'guardian', CAMERA_TUNING)!;
    rig.motion.travelOrbit(first, lookAtFor(rig, first));

    const arrivalsBefore = advanceCountingArrivals(rig.motion, 200);
    expect(arrivalsBefore).toEqual([]);

    rig.motion.pause();
    const delivered = rig.motion.getPosition();
    const railU = rig.motion.currentRailU;
    expect(railU).not.toBeNull();

    // 改道：从当前 u 起，飞向另一颗星。
    const redirected = createOrbitLegFromU(rig.plan, railU!, 'courage', CAMERA_TUNING)!;
    rig.motion.resume();
    const beforeSwitch = rig.motion.getPosition();
    rig.motion.travelOrbit(redirected, lookAtFor(rig, redirected));

    // 切换只建计划，**不动当前位姿**。
    const switchGap = beforeSwitch.distanceTo(rig.motion.getPosition());
    const startGap = rig.motion.pathPlan!.start.position.distanceTo(delivered);

    const arrivals = advanceCountingArrivals(rig.motion, 600);

    console.log(
      '[M01C3B-SWITCH]' +
        JSON.stringify({
          case: 'W-02',
          from: rig.motion.pathPlan!.identity.fromId,
          to: rig.motion.pathPlan!.identity.toId,
          switchGap: Number(switchGap.toExponential(2)),
          startGap: Number(startGap.toExponential(2)),
          deviationFull: Number(rig.motion.pathPlan!.deviation.length().toFixed(4)),
          arrivals,
          generation: rig.motion.planSnapshot.generation,
        }),
    );

    expect(switchGap).toBe(0);
    expect(startGap).toBe(0);
    // 改道之后接轨补偿非零：镜头从半路接上新轨道，不是从停靠位重新起飞。
    expect(rig.motion.pathPlan!.deviation.length()).toBeGreaterThan(0.5);
    // `arrived` 只在真正的终点触发一次。
    expect(arrivals).toHaveLength(1);
    expect(rig.motion.pathPlan!.identity.toId).toBe('courage');
  });

  it('W-03 连续改目标（A→B 途中改成 C，再改成 D）：每次都从当前位姿起计划', () => {
    const rig = createRig();
    placeAt(rig, 'departure');
    const leg = createOrbitLeg(rig.plan, 'departure', 'guardian', CAMERA_TUNING)!;
    rig.motion.travelOrbit(leg, lookAtFor(rig, leg));
    advanceCountingArrivals(rig.motion, 120);

    const hops: Array<{ from: string; to: string; startGap: number; railU: number | null }> = [];

    for (const target of ['encounter', 'wish', 'fortune']) {
      const railU = rig.motion.currentRailU;
      expect(railU).not.toBeNull();
      const delivered = rig.motion.getPosition();
      const next = createOrbitLegFromU(rig.plan, railU!, target, CAMERA_TUNING)!;
      rig.motion.travelOrbit(next, lookAtFor(rig, next));
      hops.push({
        from: rig.motion.pathPlan!.identity.fromId,
        to: rig.motion.pathPlan!.identity.toId,
        startGap: rig.motion.pathPlan!.start.position.distanceTo(delivered),
        railU,
      });
      advanceCountingArrivals(rig.motion, 60);
    }

    console.log('[M01C3B-SWITCH]' + JSON.stringify({ case: 'W-03', hops }));

    // 每一次的起点都恰好是「切换那一刻的交付位姿」。
    for (const hop of hops) {
      expect(hop.startGap).toBe(0);
      // 起点是 `u:` 前缀（从轨道上的当前位置起），而不是某个节点名。
      expect(hop.from.startsWith('u:')).toBe(true);
    }
    expect(rig.motion.planSnapshot.generation).toBe(4);
  });

  it('W-04 首次入场改道：引导线从**当前位姿**出发，不是计划里那条固定引导线', () => {
    const rig = createRig();
    // 首次入场：从全景机位出发。
    const entry = createEntryLeg(rig.plan, 'departure', CAMERA_TUNING)!;
    rig.motion.setPose(entry.from.clone(), rig.motion.getQuaternion(), null);
    rig.motion.travelOrbit(entry, lookAtFor(rig, entry));
    // 推进到离机位足够远：入场段前 30 帧只走了 0.25 世界单位，
    // 「从当前位姿出发」与「从全景机位出发」在这点上分不开（实测踩过）。
    advanceCountingArrivals(rig.motion, 120);

    const delivered = rig.motion.getPosition();
    // 入场途中改选另一颗星。
    const redirected = createEntryLeg(rig.plan, 'guardian', CAMERA_TUNING, delivered)!;

    console.log(
      '[M01C3B-SWITCH]' +
        JSON.stringify({
          case: 'W-04',
          planEntryFrom: rig.plan.entry.from.toArray().map((value) => Number(value.toFixed(3))),
          redirectedFrom: redirected.from.toArray().map((value) => Number(value.toFixed(3))),
          startedAtOverview: redirected.from.distanceTo(rig.plan.entry.from),
          target: redirected.toId,
          length: Number(redirected.arcLength.toFixed(3)),
        }),
    );

    // 新引导线起点是「此刻镜头在哪」，与计划里的全景机位不是同一个点。
    expect(redirected.from.distanceTo(delivered)).toBe(0);
    expect(redirected.from.distanceTo(rig.plan.entry.from)).toBeGreaterThan(1);
    // 终点是新目标的停靠位（不是第一颗星）。
    const frame = resolveArrivalFrame(rig.plan, 'guardian', false, CAMERA_TUNING)!;
    expect(redirected.to.distanceTo(frame.position)).toBe(0);
  });
});

describe('B05-3 临近节点改道与非目标节点穿越', () => {
  it('W-05 距节点 2% 处改道：接轨偏差小但非零，路径连续', () => {
    const rig = createRig();
    placeAt(rig, 'departure');
    const leg = createOrbitLeg(rig.plan, 'departure', 'guardian', CAMERA_TUNING)!;
    rig.motion.travelOrbit(leg, lookAtFor(rig, leg));

    // 推到「快到 fortune」的位置：进度由 u 决定，这里按 u 反推帧数不现实，
    // 所以用逐帧推进 + 条件停机，保证停在节点附近。
    const fortuneU = rig.plan.stances.get('fortune')!.u;

    let guard = 0;
    while (rig.motion.isTraveling && guard < 1200) {
      rig.motion.update(1 / 60);
      guard += 1;
      // 停机条件必须是**空间**量：`getProgress()` 是时间进度，
      // 按它停会直接跑到抵达（实测接轨偏差变成 13.5，等于从终点机位重新起飞）。
      const u = rig.motion.currentRailU;
      if (u !== null && Math.abs(u - fortuneU) * rig.plan.totalLength < 1) break;
    }

    const delivered = rig.motion.getPosition();
    const railU = rig.motion.currentRailU!;
    const nearNode = Math.abs(railU - fortuneU) * rig.plan.totalLength;

    const next = createOrbitLegFromU(rig.plan, railU, 'wish', CAMERA_TUNING)!;
    rig.motion.travelOrbit(next, lookAtFor(rig, next));

    const startGap = rig.motion.pathPlan!.start.position.distanceTo(delivered);
    const arrivals = advanceCountingArrivals(rig.motion, 600);

    console.log(
      '[M01C3B-SWITCH]' +
        JSON.stringify({
          case: 'W-05',
          arcFromNode: Number(nearNode.toFixed(3)),
          startGap: Number(startGap.toExponential(2)),
          deviationFull: Number(rig.motion.pathPlan!.deviation.length().toFixed(4)),
          arrivals,
        }),
    );

    expect(startGap).toBe(0);
    // 偏离非零（新段的 q=0 用中段伴轨形态，而此刻镜头在节点锚定形态上），
    // 但仍然是「接上去」而不是「重启」：量级不超过伴轨偏移上界的两倍。
    expect(rig.motion.pathPlan!.deviation.length()).toBeGreaterThan(0);
    expect(rig.motion.pathPlan!.deviation.length()).toBeLessThan(16);
    expect(arrivals).toHaveLength(1);
  });

  it('W-06 非目标节点连续穿越：穿 2 个节点只算 1 次抵达（终点）', () => {
    const rig = createRig();
    placeAt(rig, 'departure');
    const long = createOrbitLeg(rig.plan, 'departure', 'guardian', CAMERA_TUNING)!;
    rig.motion.travelOrbit(long, lookAtFor(rig, long));

    // 这条腿中途经过 encounter / eternity / wish / fortune / courage 五个节点。
    const arrivals = advanceCountingArrivals(rig.motion, 1200);
    const plan0 = rig.motion.pathPlan!;
    const interior = plan0.nodes.map((node) => node.id);

    console.log(
      '[M01C3B-SWITCH]' +
        JSON.stringify({
          case: 'W-06',
          pair: `${plan0.identity.fromId}→${plan0.identity.toId}`,
          interiorNodes: interior,
          arrivals,
          progress: Number(rig.motion.getProgress().toFixed(3)),
          deviationFull: Number(plan0.deviation.length().toFixed(4)),
        }),
    );

    // 计划里明确记下「中途会经过哪些节点」——它们是几何，不是事件。
    expect(interior.length).toBeGreaterThanOrEqual(2);
    // 而且穿越它们**不**产生 `arrived`：整段只抵达一次。
    expect(arrivals).toHaveLength(1);
    // 抵达之后位置就是终点机位（对齐过），进度到 1。
    expect(rig.motion.getProgress()).toBe(1);
  });

  it('W-07 接轨偏差取自**交付位姿**：不是从旧停靠点重算', () => {
    const rig = createRig();
    placeAt(rig, 'departure');
    const leg = createOrbitLeg(rig.plan, 'departure', 'wish', CAMERA_TUNING)!;
    rig.motion.travelOrbit(leg, lookAtFor(rig, leg));
    advanceCountingArrivals(rig.motion, 240);

    // 人为把镜头挪开一点（等价于「改道那一刻它不在计划位上」的极端情形）。
    const delivered = rig.motion.getPosition().add(new Vector3(1.5, 2.5, -1));
    const quaternion = rig.motion.getQuaternion();
    rig.motion.setPose(delivered, quaternion, rig.motion.currentRailU);

    const next = createOrbitLegFromU(rig.plan, rig.motion.currentRailU!, 'eternity', CAMERA_TUNING)!;
    rig.motion.travelOrbit(next, lookAtFor(rig, next));

    const plan1 = rig.motion.pathPlan!;
    // `start.position` 就是交付位姿本身，所以「偏差 = 交付 − 计划位」不能拿它当被减数；
    // 计划位是**参考路径在 q=0 的那个点**（`R + O`，不含偏离）。
    const referenceAtZero = referencePathInto(
      createPathState(),
      rig.sampler,
      next,
      0,
      DEVIATION_JOIN_WINDOW,
      CAMERA_TUNING,
    ).position.clone();
    const expected = delivered.clone().sub(referenceAtZero);
    // 起点就是交付位姿本身，所以「偏差 = 交付位姿 − 计划位」由产品算出来；
    // 这里验证它**等于**（不是「接近」）那个差。
    const gap = plan1.deviation.clone().sub(expected);

    console.log(
      '[M01C3B-SWITCH]' +
        JSON.stringify({
          case: 'W-07',
          deliveredToStart: Number(plan1.start.position.distanceTo(delivered).toExponential(2)),
          deviationFull: Number(plan1.deviation.length().toFixed(4)),
          expectedFull: Number(expected.length().toFixed(4)),
          gap: Number(gap.length().toExponential(2)),
          deviation: plan1.deviation.toArray().map((value) => Number(value.toFixed(4))),
          railU: rig.motion.currentRailU,
        }),
    );

    // 计划起点 = 交付位姿 ⇒ 偏差向量的定义就是交付位姿与计划位的差。
    expect(plan1.start.position.distanceTo(delivered)).toBe(0);
    expect(gap.length()).toBeLessThan(1e-9);
    // 而且偏差不为零：证明它取的是「此刻的位姿」，不是停靠位（停靠位上来就是 0）。
    expect(plan1.deviation.length()).toBeGreaterThan(0.5);
  });
});
