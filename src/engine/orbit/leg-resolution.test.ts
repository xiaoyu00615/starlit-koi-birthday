import { Quaternion, Vector3 } from 'three';
import { describe, expect, it } from 'vitest';

import { CAMERA_TUNING } from '../camera/CameraConfig';
import { CameraMotion } from '../camera/CameraMotion';

import {
  createOrbitLegFromU,
  createOrbitPlan,
  MIN_LEG_LENGTH,
  type OrbitPlan,
} from './OrbitPlan';
import { OrbitSampler } from './OrbitSampler';
import {
  isAtStance,
  resolveTravelDecision,
  STANCE_ANGLE_EPS,
  STANCE_POSITION_EPS,
  stanceQuaternion,
} from './leg-resolution';

/**
 * F01：极短距离航段与改道边界。
 *
 * 缺陷原型：`StarfieldStage.travelTo()` 只要拿不到航段就 `completeArrival()`。
 * 而「拿不到航段」有两个完全不同的原因：
 *   - 真的就停在目标停靠位上（该直接收尾）；
 *   - 弧长只有 0.35 以下的**一点点**（镜头还差一截，却照样揭晓）。
 *
 * 更麻烦的是第三种：暂停中的旧飞行任务从来没有被取消。`completeArrival()` 只
 * 清了 `pendingArrival`、点亮星体、排上揭晓倒计时，`motion` 里那段飞行还活着；
 * 之后用户按「继续」，镜头会接着飞上一段的目标——而 UI 已经宣称抵达了。
 *
 * 这一组把「什么时候允许直接收尾」变成可枚举的断言。
 */

/** 与 `features/journey/data/nodes.ts` 的 LAYOUT 一致（复制，避免 engine→features 依赖）。 */
const NODES = [
  { id: 'departure', position: [0, 0, 0] as const },
  { id: 'encounter', position: [7.6, 2.2, -11.5] as const },
  { id: 'fortune', position: [-6.4, 3.4, -21.5] as const },
  { id: 'courage', position: [4.6, -2.7, -31.5] as const },
  { id: 'guardian', position: [-8.8, 1.1, -41.5] as const },
  { id: 'wish', position: [6.6, 4.1, -52] as const },
  { id: 'eternity', position: [0.4, -1.4, -63] as const },
];

const PLAN: OrbitPlan = createOrbitPlan(NODES, CAMERA_TUNING);
const SAMPLER = new OrbitSampler(PLAN, CAMERA_TUNING);
const FRAME = 1 / 60;

/** 抵达时的视线落点（桌面偏移，与 `StarfieldStage.lookAtFor` 同口径）。 */
function lookAtFor(nodeId: string): Vector3 {
  const stance = PLAN.stances.get(nodeId);
  if (!stance) throw new Error(`缺少停靠位：${nodeId}`);
  return stance.lookAt.clone().add(new Vector3(...CAMERA_TUNING.desktopLookOffset));
}

function stanceOf(nodeId: string) {
  const stance = PLAN.stances.get(nodeId);
  if (!stance) throw new Error(`缺少停靠位：${nodeId}`);
  return stance;
}

/** 构造「停在停靠位上」的位姿。 */
function atStancePose(nodeId: string) {
  const stance = stanceOf(nodeId);
  return {
    position: stance.position.clone(),
    quaternion: stanceQuaternion(stance, lookAtFor(nodeId)),
  };
}

/**
 * 把镜头真的飞到「离目标只差 shortfall 个世界单位」的地方再暂停。
 *
 * 不能手搓位姿：摄像机从来不在金轨上（伴轨偏移把端点收拢到停靠位），
 * 手搓出来的点会离停靠位六七个单位，测的就不是缺陷窗口了。
 * 这里用生产同一条路径推进到真实帧，再取它的位姿。
 */
function pauseNearTarget(toId: string, shortfall: number) {
  const fromId = 'departure';
  const leg = createOrbitLegFromU(PLAN, stanceOf(fromId).u, toId, CAMERA_TUNING);
  if (!leg) throw new Error('缺少轨段');

  const motion = new CameraMotion({ sampler: SAMPLER });
  const start = atStancePose(fromId);
  motion.setPose(start.position.clone(), start.quaternion.clone(), stanceOf(fromId).u);
  motion.travelOrbit(leg, lookAtFor(toId));

  const stance = stanceOf(toId);
  const tolerance = shortfall / PLAN.totalLength;

  for (let frame = 0; frame < 600; frame += 1) {
    if (Math.abs(stance.u - (motion.currentRailU ?? 0)) <= tolerance) break;
    motion.update(FRAME);
  }
  motion.pause();

  const u = motion.currentRailU;
  if (u === null) throw new Error('没有主轨参数');

  return {
    u,
    leg,
    motion,
    pose: { position: motion.getPosition(), quaternion: motion.getQuaternion() },
  };
}

describe('only-at-stance 才允许直接收尾', () => {
  it('真的停在停靠位上 → arrive', () => {
    const pose = atStancePose('encounter');
    const decision = resolveTravelDecision(
      PLAN,
      stanceOf('encounter').u,
      'encounter',
      pose,
      lookAtFor('encounter'),
    );

    expect(decision?.kind).toBe('arrive');
  });

  it('轨道参数接近但未抵达 → 必须飞一段收尾，不能直接 arrive', () => {
    const { u, pose } = pauseNearTarget('encounter', 0.9 * MIN_LEG_LENGTH);

    // 先确认这个夹具真的落在缺陷窗口里。
    expect(createOrbitLegFromU(PLAN, u, 'encounter', CAMERA_TUNING)).toBeNull();
    expect(pose.position.distanceTo(stanceOf('encounter').position)).toBeGreaterThan(
      STANCE_POSITION_EPS,
    );

    const decision = resolveTravelDecision(PLAN, u, 'encounter', pose, lookAtFor('encounter'));

    expect(decision?.kind).toBe('travel');
    expect(decision?.kind === 'travel' ? decision.reason : null).toBe('settle-entry');
  });

  it('入场模式下距离极短但没到 → 走短途收尾', () => {
    const stance = stanceOf('encounter');
    // 从停靠位往回挪 0.2：小于 MIN_LEG_LENGTH，但远大于位置判据。
    const position = stance.position.clone().add(new Vector3(0.2, 0, 0));
    const quaternion = stanceQuaternion(stance, lookAtFor('encounter'));
    const pose = { position, quaternion };

    const decision = resolveTravelDecision(PLAN, null, 'encounter', pose, lookAtFor('encounter'));

    expect(decision?.kind).toBe('travel');
    expect(decision?.kind === 'travel' ? decision.reason : null).toBe('settle-entry');
  });

  it('入场模式下真的在停靠位 → arrive', () => {
    const pose = atStancePose('encounter');
    const decision = resolveTravelDecision(PLAN, null, 'encounter', pose, lookAtFor('encounter'));

    expect(decision?.kind).toBe('arrive');
  });

  it('位置到了但朝向歪着 → 不能算抵达', () => {
    const stance = stanceOf('encounter');
    const pose = {
      position: stance.position.clone(),
      quaternion: stanceQuaternion(stance, lookAtFor('encounter'))
        .clone()
        .multiply(new Quaternion().setFromAxisAngle(new Vector3(0, 1, 0), 1.2)),
    };

    expect(isAtStance(stance, lookAtFor('encounter'), pose)).toBe(false);

    const decision = resolveTravelDecision(
      PLAN,
      stance.u,
      'encounter',
      pose,
      lookAtFor('encounter'),
    );

    expect(decision?.kind).toBe('travel');
  });

  it('未知节点 → null（保持既有语义）', () => {
    const pose = atStancePose('encounter');
    expect(resolveTravelDecision(PLAN, 0.5, 'nope', pose, lookAtFor('encounter'))).toBeNull();
  });
});

describe('收尾段本身必须连续、可见、直达停靠位', () => {
  it('收尾段长度等于真实剩余距离，时长足够看清但不过分拖沓', () => {
    const { u, pose } = pauseNearTarget('encounter', 0.9 * MIN_LEG_LENGTH);

    const decision = resolveTravelDecision(PLAN, u, 'encounter', pose, lookAtFor('encounter'));
    if (decision?.kind !== 'travel') throw new Error('应当给出收尾段');

    const { leg } = decision;
    // 直线收尾：长度就是「此刻离停靠位还有多远」，不许虚报成弧长。
    expect(leg.arcLength).toBeCloseTo(pose.position.distanceTo(stanceOf('encounter').position), 9);
    expect(leg.arcLength).toBeGreaterThan(0);
    expect(leg.duration).toBeGreaterThanOrEqual(0.15);
    expect(leg.duration).toBeLessThanOrEqual(1.2);
  });

  it('收尾段从当前位姿出发、在停靠位结束，且逐帧位移不超过瞬时上界', () => {
    const { u, pose } = pauseNearTarget('encounter', 0.9 * MIN_LEG_LENGTH);
    const stance = stanceOf('encounter');

    const decision = resolveTravelDecision(PLAN, u, 'encounter', pose, lookAtFor('encounter'));
    if (decision?.kind !== 'travel') throw new Error('应当给出收尾段');

    const first = SAMPLER.sample(decision.leg, 0);
    expect(first.position.distanceTo(pose.position)).toBeLessThan(1e-6);

    const motion = new CameraMotion({ sampler: SAMPLER });
    motion.setPose(pose.position.clone(), pose.quaternion.clone(), u);
    motion.travelOrbit(decision.leg, lookAtFor('encounter'));

    const positions: Vector3[] = [];
    for (let frame = 0; frame < 240; frame += 1) {
      const result = motion.update(FRAME);
      positions.push(result.position.clone());
      if (result.arrived) break;
    }

    const last = positions[positions.length - 1];
    if (!last) throw new Error('没有采到帧');

    // 最后一帧必须已经在停靠位上——不是靠一帧瞬移补上去，而是这一路走到的。
    expect(last.distanceTo(stance.position)).toBeLessThan(1e-6);

    const limit = (CAMERA_TUNING.maxMeanSpeed * 3) * FRAME + 1e-6;
    for (let index = 1; index < positions.length; index += 1) {
      const previous = positions[index - 1];
      const current = positions[index];
      if (!previous || !current) continue;
      expect(previous.distanceTo(current)).toBeLessThanOrEqual(limit);
    }
  });
});

describe('改道必须取消旧任务的抵达资格', () => {
  it('暂停在末段后旧任务仍活着（缺陷成立的证据），取消后才不再继续', () => {
    const leg = createOrbitLegFromU(
      PLAN,
      stanceOf('departure').u,
      'encounter',
      CAMERA_TUNING,
    );
    if (!leg) throw new Error('缺少轨段');

    const motion = new CameraMotion({ sampler: SAMPLER });
    const start = atStancePose('departure');
    motion.setPose(start.position.clone(), start.quaternion.clone(), stanceOf('departure').u);
    motion.travelOrbit(leg, lookAtFor('encounter'));

    // 推进到 99% 再暂停——这就是「离目标只差一点点」的那个窗口。
    while (motion.remainingSeconds > 0.02) {
      motion.update(FRAME);
    }
    motion.pause();

    // 缺陷：暂停只冻结了时间，任务本身还在，`isTraveling` 依然是 true。
    expect(motion.isTraveling).toBe(true);

    const frozen = motion.getPosition().clone();
    motion.resume();
    motion.update(FRAME);
    expect(motion.getPosition().distanceTo(frozen)).toBeGreaterThan(0);

    // 修复路径：改道时先取消旧任务，之后 resume 不该再让镜头动。
    const cancelled = new CameraMotion({ sampler: SAMPLER });
    cancelled.setPose(start.position.clone(), start.quaternion.clone(), stanceOf('departure').u);
    cancelled.travelOrbit(leg, lookAtFor('encounter'));
    while (cancelled.remainingSeconds > 0.02) {
      cancelled.update(FRAME);
    }
    cancelled.pause();
    cancelled.stop();

    expect(cancelled.isTraveling).toBe(false);
    const held = cancelled.getPosition().clone();
    cancelled.resume();
    cancelled.update(FRAME);
    expect(cancelled.getPosition().distanceTo(held)).toBe(0);
  });
});

describe('判据阈值本身', () => {
  it('位置判据与朝向判据都是「差一点点就不算」', () => {
    const stance = stanceOf('fortune');
    const lookAt = lookAtFor('fortune');

    const exact = {
      position: stance.position.clone(),
      quaternion: stanceQuaternion(stance, lookAt),
    };
    expect(isAtStance(stance, lookAt, exact)).toBe(true);

    const nudged = {
      position: stance.position.clone().add(new Vector3(STANCE_POSITION_EPS * 2, 0, 0)),
      quaternion: exact.quaternion.clone(),
    };
    expect(isAtStance(stance, lookAt, nudged)).toBe(false);

    const tilted = {
      position: stance.position.clone(),
      quaternion: exact.quaternion
        .clone()
        .multiply(new Quaternion().setFromAxisAngle(new Vector3(1, 0, 0), STANCE_ANGLE_EPS * 2)),
    };
    expect(isAtStance(stance, lookAt, tilted)).toBe(false);
  });
});
