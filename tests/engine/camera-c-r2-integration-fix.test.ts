import { Vector3 } from 'three';
import { describe, expect, it } from 'vitest';

import { CAMERA_TUNING } from '../../src/engine/camera/CameraConfig';
import { endLookAtFor } from '../../src/engine/camera/CameraLegTrace';
import { CameraMotion } from '../../src/engine/camera/CameraMotion';
import { createPathCandidate, type PathCandidateId } from '../../src/engine/camera/CameraPathCandidates';
import {
  CandidatePathSource,
  candidateLookField,
  type LookField,
  type MotionPathSource,
} from '../../src/engine/camera/MotionPathSource';
import { MAX_MOTION_STEP } from '../../src/engine/camera/CameraMotion';
import { lookRotation } from '../../src/engine/math/vector';
import { resolveArrivalFrame } from '../../src/engine/orbit/OrbitPlan';
import { OrbitSampler } from '../../src/engine/orbit/OrbitSampler';
import { buildLegs, plan } from './red-harness';

/**
 * M01-CAMERA-03-C-R2-INTEGRATION-FIX §2 / §3：**真实调用方式**下的路径源一致性。
 *
 * ## 这一套与 `camera-c-r2-lab-pipeline.test.ts` 的区别（这是关键）
 *
 * 上一轮的夹具是这样建的：
 *
 * ```ts
 * new CameraMotion({ sampler: candidateSource })   // ← 把候选当构造参数
 * motion.travelOrbit(leg, endLookAt, { pathSource: candidateSource })
 * ```
 *
 * 于是 `this.sampler` 本身就是候选，`this.active` 与它相等——**接线错了也测不出来**。
 * 真实舞台 `StarfieldStage` 不是这样：它永远用**原始 `OrbitSampler`** 构造控制器，
 * 只在 `travelOrbit` 的第三个参数里给出本段的候选覆盖。
 *
 * 本文件里凡是 `stage*` 前缀的调用都照抄舞台：原始采样器 + 第三参数覆盖。
 * 凡是 `direct*` 前缀的调用是上一轮那种夹具，只用来做**对照**（它现在的结论是对的，
 * 但它的方式盖住了接线缺陷）。
 */

const target = plan();
const baseSampler = new OrbitSampler(target, CAMERA_TUNING);
const legs = buildLegs(target);

function findLeg(pair: string) {
  const spec = legs.find((item) => item.pair === pair);
  if (!spec) throw new Error(`缺少航段 ${pair}`);
  return spec;
}

/** 舞台 `snapTo(nodeId)` 的位姿：正向抵达机位 + 朝构图点的姿态。 */
function snapPose(nodeId: string) {
  const frame = resolveArrivalFrame(target, nodeId, false);
  if (!frame) throw new Error(`缺少 ${nodeId} 的抵达机位`);
  const direction = endLookAtFor(frame.railPoint, CAMERA_TUNING).sub(frame.position).normalize();
  return { position: frame.position.clone(), quaternion: lookRotation(frame.position, direction), u: frame.u };
}

type Wiring = {
  id: PathCandidateId;
  candidate: ReturnType<typeof createPathCandidate> | null;
  source: MotionPathSource;
  field: LookField | null;
  endLookAt: Vector3;
  start: { position: Vector3; quaternion: ReturnType<typeof lookRotation>; u: number };
};

function wiringOf(nodeId: string, leg: Parameters<typeof baseSampler.arrivalFrame>[0], id: PathCandidateId): Wiring {
  const start = snapPose(nodeId);
  const arrival = baseSampler.arrivalFrame(leg);
  if (!arrival) throw new Error('缺少抵达构图');
  const endLookAt = endLookAtFor(arrival.railPoint, CAMERA_TUNING);

  if (id === 'G2') {
    return { id, candidate: null, source: baseSampler, field: null, endLookAt, start };
  }

  const candidate = createPathCandidate(id, {
    plan: target,
    leg,
    tuning: CAMERA_TUNING,
    // 候选的起点必须**就是**镜头此刻的真实位姿（舞台传的是 `pose.position`）。
    startPosition: start.position,
  });
  return {
    id,
    candidate,
    source: new CandidatePathSource(candidate, baseSampler),
    field: candidateLookField(candidate),
    endLookAt,
    start,
  };
}

/** 舞台的建法：原始采样器 + `travelOrbit` 第三参数覆盖。 */
function stageMotion(wiring: Wiring, leg: Parameters<typeof baseSampler.arrivalFrame>[0]): CameraMotion {
  const motion = new CameraMotion({ sampler: baseSampler, tuning: CAMERA_TUNING });
  motion.setPose(wiring.start.position, wiring.start.quaternion, wiring.start.u);
  motion.travelOrbit(leg, wiring.endLookAt, { pathSource: wiring.source, lookField: wiring.field });
  return motion;
}

/** 上一轮夹具的建法：把候选当构造参数（只作对照）。 */
function directMotion(wiring: Wiring, leg: Parameters<typeof baseSampler.arrivalFrame>[0]): CameraMotion {
  const motion = new CameraMotion({
    sampler: wiring.source,
    tuning: CAMERA_TUNING,
    lookField: wiring.field,
  });
  motion.setPose(wiring.start.position, wiring.start.quaternion, wiring.start.u);
  motion.travelOrbit(leg, wiring.endLookAt, { pathSource: wiring.source, lookField: wiring.field });
  return motion;
}

/** 跑到抵达（或超时），返回逐帧的「交付位置 vs 候选位置」最大偏差。 */
function runToArrival(motion: CameraMotion, onFrame?: (index: number) => void) {
  const dt = 1 / 60;
  let frames = 0;
  while (motion.isTraveling && frames < 4000) {
    motion.update(dt);
    onFrame?.(frames);
    frames += 1;
  }
  return frames;
}

describe('IF01 路径源统一：舞台的第三参数覆盖必须与构造期注入得到同一份计划', () => {
  it('同一段同一候选：舞台接法与夹具接法的计划逐字段一致（时长 / 指纹 / 方向场身份）', () => {
    for (const pair of ['departure→encounter', 'encounter→departure', 'encounter→wish']) {
      const spec = findLeg(pair);
      for (const id of ['G4', 'G5'] as const) {
        const wiring = wiringOf(spec.leg.fromId, spec.leg, id);
        const staged = stageMotion(wiring, spec.leg);
        const direct = directMotion(wiring, spec.leg);

        const stagedPlan = staged.motionPlan;
        const directPlan = direct.motionPlan;
        expect(stagedPlan, `${pair}/${id} 舞台接法没有计划`).not.toBeNull();
        expect(directPlan, `${pair}/${id} 夹具接法没有计划`).not.toBeNull();

        // 计划必须由**候选**那条路算出来：指纹覆盖采样几何。
        expect(
          stagedPlan!.identity.fingerprint,
          `${pair}/${id} 舞台接法的路径指纹不是候选的（说明 planLegMotion 仍在用原始采样器）`,
        ).toBe(directPlan!.identity.fingerprint);
        expect(stagedPlan!.duration.required).toBeCloseTo(directPlan!.duration.required, 9);
        expect(stagedPlan!.duration.planned).toBeCloseTo(directPlan!.duration.planned, 9);
        // `cameraLength` 是**镜头路径**长度（不是轨道弧长）：它必须跟着候选走。
        expect(stagedPlan!.demand.cameraLength).toBeCloseTo(directPlan!.demand.cameraLength, 9);
        expect(stagedPlan!.speed.meanWeight).toBeCloseTo(directPlan!.speed.meanWeight, 9);
        expect(stagedPlan!.lookFieldId).toBe(directPlan!.lookFieldId);
        // 路径计划的账本（指纹 + 节点几何）也必须同源：`createPathPlan` 若还拿
        // 原始采样器，指纹会退回金轨那一份——这正是 IF-C 要咬住的那条缝。
        expect(staged.pathPlan!.identity.fingerprint, `${pair}/${id} 路径计划账本不是候选的`).toBe(
          direct.pathPlan!.identity.fingerprint,
        );
        expect(staged.pathPlan!.identity.fingerprint).toBe(stagedPlan!.identity.fingerprint);
      }
    }
  });

  it('路径身份进指纹：G4/G5 与 G2 不同，G4 与 G5 相同（同一条曲线、不同前视）', () => {
    const spec = findLeg('departure→encounter');
    const g2 = wiringOf(spec.leg.fromId, spec.leg, 'G2');
    const g4 = wiringOf(spec.leg.fromId, spec.leg, 'G4');
    const g5 = wiringOf(spec.leg.fromId, spec.leg, 'G5');
    const p2 = stageMotion(g2, spec.leg).motionPlan!;
    const p4 = stageMotion(g4, spec.leg).motionPlan!;
    const p5 = stageMotion(g5, spec.leg).motionPlan!;

    expect(p4.identity.fingerprint, 'G4 与 G2 撞成同一份路径配置').not.toBe(p2.identity.fingerprint);
    expect(p5.identity.fingerprint).not.toBe(p2.identity.fingerprint);
    // G5 与 G4 走的是同一条曲线：路径身份必须相同，差别只能在 `lookFieldId` 上。
    expect(p5.identity.fingerprint).toBe(p4.identity.fingerprint);
    expect(p4.lookFieldId).not.toBe(p5.lookFieldId);
    // 镜头路径长度也必须跟着候选走，而不是照抄轨道弧长。
    expect(p4.demand.cameraLength).not.toBeCloseTo(p2.demand.cameraLength, 1);
  });

  it('舞台接法下，逐帧交付位置就是候选曲线的点（不是金轨的点）', () => {
    for (const pair of ['departure→encounter', 'encounter→wish']) {
      const spec = findLeg(pair);
      for (const id of ['G4', 'G5'] as const) {
        const wiring = wiringOf(spec.leg.fromId, spec.leg, id);
        const motion = stageMotion(wiring, spec.leg);
        const candidate = wiring.candidate!;
        const mapping = motion.activeTimeMapping!;

        let worst = 0;
        // 中段离金轨的最大距离：端点必然与金轨重合（候选穿过真实起终点），
        // 所以「有没有走候选」只能在中段看，且看**最大**值不是最小值。
        let midRail = 0;
        runToArrival(motion, () => {
          // 位置来自 `eased`（时间映射后的空间进度），不是 `raw`。
          const eased = mapping.progressAt(motion.getProgress());
          const expected = candidate.positionAt(eased, new Vector3());
          worst = Math.max(worst, motion.getPosition().distanceTo(expected));
          if (eased > 0.35 && eased < 0.65) {
            const railPoint = baseSampler.sample(spec.leg, eased).position.clone();
            midRail = Math.max(midRail, motion.getPosition().distanceTo(railPoint));
          }
        });

        expect(motion.currentArrivalStatus, `${pair}/${id} 未抵达`).toBe('reached');
        expect(worst, `${pair}/${id} 交付位置偏离候选曲线`).toBeLessThan(1e-6);
        // 反向证据：中段确实没贴着金轨（否则「走了候选」这句话没被验证）。
        expect(midRail, `${pair}/${id} 中段仍贴着金轨`).toBeGreaterThan(0.5);
      }
    }
  }, 300_000);

  it('G2 行为不变：不传覆盖参数时，计划与逐帧位置仍就是金轨那一条', () => {
    const spec = findLeg('departure→encounter');
    const wiring = wiringOf(spec.leg.fromId, spec.leg, 'G2');
    const motion = new CameraMotion({ sampler: baseSampler, tuning: CAMERA_TUNING });
    motion.setPose(wiring.start.position, wiring.start.quaternion, wiring.start.u);
    motion.travelOrbit(spec.leg, wiring.endLookAt);

    const planWithSampler = new CameraMotion({ sampler: baseSampler, tuning: CAMERA_TUNING });
    planWithSampler.setPose(wiring.start.position, wiring.start.quaternion, wiring.start.u);
    planWithSampler.travelOrbit(spec.leg, wiring.endLookAt, { pathSource: null, lookField: null });

    expect(motion.motionPlan!.identity.fingerprint).toBe(planWithSampler.motionPlan!.identity.fingerprint);
    expect(motion.motionPlan!.duration.planned).toBeCloseTo(planWithSampler.motionPlan!.duration.planned, 12);

    const mapping = motion.activeTimeMapping!;
    let worst = 0;
    runToArrival(motion, () => {
      const eased = mapping.progressAt(motion.getProgress());
      worst = Math.max(worst, motion.getPosition().distanceTo(baseSampler.sample(spec.leg, eased).position));
    });
    expect(worst).toBeLessThan(1e-6);
  });
});

describe('IF02 真实路径一致性：正/反、暂停、恢复、改道，含接线负对照', () => {
  it('负对照：去掉覆盖参数（回到原始采样器）这条断言必须能发现它', () => {
    const spec = findLeg('guardian→wish');
    const wiring = wiringOf(spec.leg.fromId, spec.leg, 'G4');
    const candidate = wiring.candidate!;

    // 正确接线：交付位置贴着候选。
    const wired = stageMotion(wiring, spec.leg);
    const wiredMapping = wired.activeTimeMapping!;
    let wiredWorst = 0;
    runToArrival(wired, () => {
      const eased = wiredMapping.progressAt(wired.getProgress());
      wiredWorst = Math.max(wiredWorst, wired.getPosition().distanceTo(candidate.positionAt(eased, new Vector3())));
    });
    expect(wiredWorst).toBeLessThan(1e-6);

    // 断开接线：同一条航段、同一份候选，但**不传**第三参数。
    const unwired = new CameraMotion({ sampler: baseSampler, tuning: CAMERA_TUNING });
    unwired.setPose(wiring.start.position, wiring.start.quaternion, wiring.start.u);
    unwired.travelOrbit(spec.leg, wiring.endLookAt);
    const unwiredMapping = unwired.activeTimeMapping!;
    let unwiredWorst = 0;
    runToArrival(unwired, () => {
      const eased = unwiredMapping.progressAt(unwired.getProgress());
      unwiredWorst = Math.max(unwiredWorst, unwired.getPosition().distanceTo(candidate.positionAt(eased, new Vector3())));
    });

    // 断言有判别力：接线一断，偏差立刻是「米级」，不是「浮点级」。
    expect(unwiredWorst).toBeGreaterThan(1);
    expect(unwiredWorst / Math.max(wiredWorst, 1e-12)).toBeGreaterThan(1e6);
  }, 300_000);

  it('反向起飞：起点是真实位姿，q=0 与终点契约都对得上', () => {
    const spec = findLeg('encounter→departure');
    const wiring = wiringOf(spec.leg.fromId, spec.leg, 'G4');
    const candidate = wiring.candidate!;
    expect(spec.leg.kind === 'rail' ? spec.leg.backward : false).toBe(true);
    expect(candidate.positionAt(0, new Vector3()).distanceTo(wiring.start.position)).toBeLessThan(1e-6);
    expect(candidate.endpoints.startSource).toBe('caller');

    const motion = stageMotion(wiring, spec.leg);
    const mapping = motion.activeTimeMapping!;
    let worst = 0;
    runToArrival(motion, () => {
      const eased = mapping.progressAt(motion.getProgress());
      worst = Math.max(worst, motion.getPosition().distanceTo(candidate.positionAt(eased, new Vector3())));
    });
    expect(motion.currentArrivalStatus).toBe('reached');
    expect(worst).toBeLessThan(1e-6);
  }, 120_000);

  it('暂停冻结的是候选上的位置，恢复后继续沿候选飞到抵达', () => {
    const spec = findLeg('encounter→wish');
    const wiring = wiringOf(spec.leg.fromId, spec.leg, 'G5');
    const candidate = wiring.candidate!;
    const motion = stageMotion(wiring, spec.leg);
    const mapping = motion.activeTimeMapping!;

    const dt = 1 / 60;
    let frames = 0;
    while (motion.getProgress() < 0.4 && motion.isTraveling && frames < 3000) {
      motion.update(dt);
      frames += 1;
    }
    const frozen = motion.getPosition().clone();
    const frozenQuaternion = motion.getQuaternion();
    motion.pause();
    for (let index = 0; index < 30; index += 1) motion.update(dt);
    expect(motion.getPosition().distanceTo(frozen)).toBe(0);
    expect(motion.getQuaternion().angleTo(frozenQuaternion)).toBe(0);

    motion.resume();
    let worst = 0;
    let tail = 0;
    while (motion.isTraveling && tail < 6000) {
      motion.update(dt);
      const eased = mapping.progressAt(motion.getProgress());
      worst = Math.max(worst, motion.getPosition().distanceTo(candidate.positionAt(eased, new Vector3())));
      tail += 1;
    }
    expect(motion.currentArrivalStatus).toBe('reached');
    expect(worst).toBeLessThan(1e-6);
  }, 120_000);

  it('中途改道：新的一段也从候选 q=0 起笔，旧段覆盖不残留', () => {
    const first = findLeg('encounter→wish');
    const second = findLeg('wish→encounter');
    const wiring = wiringOf(first.leg.fromId, first.leg, 'G5');
    const motion = stageMotion(wiring, first.leg);

    const dt = 1 / 60;
    let frames = 0;
    while (motion.getProgress() < 0.45 && motion.isTraveling && frames < 3000) {
      motion.update(dt);
      frames += 1;
    }
    const paused = motion.getPosition().clone();
    const pausedQuaternion = motion.getQuaternion();
    const pausedRailU = motion.currentRailU;
    motion.stop();

    // 改道：新候选以**当前位姿**为起点（舞台 `travelTo` 也是这么传的）。
    const again = createPathCandidate('G5', {
      plan: target,
      leg: second.leg,
      tuning: CAMERA_TUNING,
      startPosition: paused,
    });
    expect(again.positionAt(0, new Vector3()).distanceTo(paused)).toBeLessThan(1e-6);
    const source = new CandidatePathSource(again, baseSampler);
    const field = candidateLookField(again);
    const arrival = baseSampler.arrivalFrame(second.leg)!;

    motion.setPose(paused, pausedQuaternion, pausedRailU);
    motion.travelOrbit(second.leg, endLookAtFor(arrival.railPoint, CAMERA_TUNING), {
      pathSource: source,
      lookField: field,
    });
    expect(motion.isTraveling).toBe(true);

    const mapping = motion.activeTimeMapping!;
    let worst = 0;
    let tail = 0;
    while (motion.isTraveling && tail < 6000) {
      motion.update(dt);
      const eased = mapping.progressAt(motion.getProgress());
      worst = Math.max(worst, motion.getPosition().distanceTo(again.positionAt(eased, new Vector3())));
      tail += 1;
    }
    expect(motion.currentArrivalStatus).toBe('reached');
    expect(worst).toBeLessThan(1e-6);
    expect(motion.getPosition().distanceTo(arrival.position)).toBeLessThan(1e-3);
  }, 120_000);

  it('G4 与 G5 同一空间进度上路径逐点相同、前视策略不同', () => {
    const spec = findLeg('departure→encounter');
    const g4 = wiringOf(spec.leg.fromId, spec.leg, 'G4');
    const g5 = wiringOf(spec.leg.fromId, spec.leg, 'G5');
    const c4 = g4.candidate!;
    const c5 = g5.candidate!;

    for (const q of [0, 0.15, 0.4, 0.65, 0.9, 1]) {
      const a = c4.positionAt(q, new Vector3());
      const b = c5.positionAt(q, new Vector3());
      expect(a.distanceTo(b), `q=${q} G4/G5 路径分家`).toBeLessThan(1e-9);
    }
    // 前视方向场不同：同一 q、同一位姿，看向的方向必须分开。
    const position = c4.positionAt(0.5, new Vector3());
    const look4 = g4.field!.directionAt(0.5, position, new Vector3()).clone();
    const look5 = g5.field!.directionAt(0.5, position, new Vector3()).clone();
    expect(g4.field!.id).not.toBe(g5.field!.id);
    expect(look4.angleTo(look5)).toBeGreaterThan(1e-4);
  });
});

describe('IF03 首帧：授权落位与飞行分开，首帧不得把落位差算成速度', () => {
  it('镜像落位（差 14.4u）下首帧仍连续：join 窗口吸收它，而不是把它算成速度', () => {
    const spec = findLeg('guardian→wish');
    const forward = snapPose(spec.leg.fromId);
    const mirror = resolveArrivalFrame(target, spec.leg.fromId, true);
    expect(mirror, '缺少反向抵达位').not.toBeNull();
    // 这个差就是「同一个节点的两侧停靠位」：真实落位与飞行起点可以差这么多。
    const gap = mirror!.position.distanceTo(forward.position);
    expect(gap).toBeGreaterThan(5);

    for (const id of ['G2', 'G4'] as const) {
      const wiring = wiringOf(spec.leg.fromId, spec.leg, id);
      const candidateStart = id === 'G2' ? null : mirror!.position.clone();
      const source =
        id === 'G2'
          ? baseSampler
          : new CandidatePathSource(
              createPathCandidate(id, {
                plan: target,
                leg: spec.leg,
                tuning: CAMERA_TUNING,
                startPosition: candidateStart!,
              }),
              baseSampler,
            );
      const field = id === 'G2' ? null : candidateLookField(wiring.candidate!);

      const motion = new CameraMotion({ sampler: baseSampler, tuning: CAMERA_TUNING });
      // 落位：镜头停在**镜像**那一侧（可行且授权），起点与飞行首点不同。
      motion.setPose(mirror!.position, wiring.start.quaternion, wiring.start.u);
      const before = motion.getPosition().clone();
      motion.travelOrbit(spec.leg, wiring.endLookAt, { pathSource: source, lookField: field });
      const afterTravel = motion.getPosition().clone();

      // ① `travelOrbit` **不动**位置：落位只发生在 `setPose`。
      expect(afterTravel.distanceTo(before), `${id} travelOrbit 偷偷挪了位置`).toBeLessThan(1e-12);
      // ② 起点偏差的**口径**：它必须相对「本段真正在走的那条路」算。
      //    - G2：路径就是金轨，金轨 q=0 在镜头的另一侧 ⇒ 偏差就是那 14.4u 的落位差；
      //    - G4：候选是从**镜头当前位姿**起笔的，所以 q=0 就是当前位姿 ⇒ 偏差 0，
      //      那 14.4u 的差落在「候选与世界」之间，不在「镜头与候选」之间。
      //    两种口径下的结论不同，但都必须是**自洽**的：偏差按谁算，位置就按谁走。
      //    混着算（偏差按候选、位置按金轨）正是 143.94 u/s 的来路。
      expect(motion.plannedDeviation.length(), `${id} 起点偏差口径不自洽`).toBeCloseTo(
        id === 'G2' ? gap : 0,
        6,
      );

      // ③ 第一帧（**计入**预算的那一帧）位移必须在一帧速度预算内。
      const dt = 1 / 60;
      motion.update(dt);
      const firstDelta = motion.getPosition().distanceTo(afterTravel);
      expect(firstDelta, `${id} 首帧位移超一帧预算`).toBeLessThan(MAX_MOTION_STEP * 40 * 1.05 + 1e-3);
      expect(firstDelta / dt, `${id} 首帧速度超上限`).toBeLessThan(40 * 1.05);

      // ④ 整段任何一帧都不得出现「一帧走完一大段」的位移。
      let worst = 0;
      let previous = motion.getPosition().clone();
      let frames = 1;
      while (motion.isTraveling && frames < 4000) {
        motion.update(dt);
        worst = Math.max(worst, motion.getPosition().distanceTo(previous));
        previous = motion.getPosition().clone();
        frames += 1;
      }
      expect(motion.currentArrivalStatus).toBe('reached');
      expect(worst, `${id} 飞行中出现瞬移`).toBeLessThan(40 * dt * 3);
    }
  }, 300_000);
});
