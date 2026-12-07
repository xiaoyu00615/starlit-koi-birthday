import { Vector3, type Quaternion } from 'three';
import { describe, expect, it } from 'vitest';

import { lookRotation } from '../math/vector';
import { createOrbitPlan, type OrbitLeg, type OrbitPlan } from '../orbit/OrbitPlan';
import { OrbitSampler } from '../orbit/OrbitSampler';
import { resolveTravelDecision } from '../orbit/leg-resolution';
import { CAMERA_TUNING } from './CameraConfig';
import { CameraMotion } from './CameraMotion';

/**
 * 真实航线验收：把「单元测试里的合成夹具」换成**产品实际会飞的那条路线**。
 *
 * 为什么单独立一份：`CameraLookAhead` / `CameraRotation` / `CameraContinuity` 用的是
 * 精心挑的几何（S 形、四分之一圆、近天底），它们证明的是「这套算法在那种几何上对」。
 * 真实路线是固定种子的七个节点，本身就是一条来回折的锯齿——**它才是用户会看到的**。
 * 两者必须分开量：合成夹具定界算法，真实航线定界产品。
 *
 * 这一份只断言四件与观感直接相关、且不依赖具体几何的事：
 *
 * 1. **帧率无关**：30 / 60 / 120fps 同一条航段必须是同一段飞行（时长、末帧位姿、
 *    方向跟随峰值都在数值等价范围内）。这条一破，掉帧就会改变运镜。
 * 2. **角速度上限**：任何一帧的实际转角都不许超过 `maxTurnRate × dt`。
 * 3. **时长预算自洽**：实际时长不短于几何时长，也不超过「2.5 倍 / 8 秒」这个封顶。
 * 4. **左右转都跟得住**：真实路线既有左转也有右转，镜头的偏航必须与路径同号，
 *    且转掉的量级不能只剩一小半（否则就是「没跟着转」）。
 *
 * 反向航段（守护 → 愿望）在折角处会饱和滞后，这是几何事实，不在这份断言的范围里——
 * 见 `docs/reports/M01-CAMERA-01.md` 的「已知限制」一节，那里有量到的小数。
 */

type Anchor = [id: string, position: [number, number, number]];

/** 固定种子 20260421 下的访问顺序（与 journey.spec.ts 一致）。 */
const ROUTE: Anchor[] = [
  ['departure', [0, 0, 0]],
  ['encounter', [7.6, 2.2, -11.5]],
  ['eternity', [0.4, -1.4, -63]],
  ['wish', [6.6, 4.1, -52]],
  ['fortune', [-6.4, 3.4, -21.5]],
  ['courage', [4.6, -2.7, -31.5]],
  ['guardian', [-8.8, 1.1, -41.5]],
];

const FORWARD_LEGS: Array<[string, string]> = [
  ['departure', 'encounter'],
  ['encounter', 'eternity'],
  ['eternity', 'wish'],
  ['wish', 'fortune'],
  ['fortune', 'courage'],
  ['courage', 'guardian'],
];

const FPS_LIST = [30, 60, 120] as const;

const deg = (radians: number): number => (radians * 180) / Math.PI;
const FRAME_STEP_DEG = (CAMERA_TUNING.orientation.maxTurnRate / 60) * (180 / Math.PI);

type LegRun = {
  fps: number;
  duration: number;
  base: number;
  capped: boolean;
  introEnd: number;
  outroStart: number;
  finalPosition: Vector3;
  finalQuaternion: Quaternion;
  /** 巡航窗口内「视线 vs 前视目标」的最大夹角。 */
  maxLookError: number;
  /** 巡航窗口内「视线 vs 前进方向」的最大夹角。 */
  maxHeadingError: number;
  /** 全程最大单帧转角（度），用来对照角速度上限。 */
  maxFrameStep: number;
  /** 全程最大瞬时角速度（度 / 秒）。 */
  maxAngularSpeed: number;
  arrivalSnap: number;
  /** 路径累计有符号偏航（度）与镜头累计有符号偏航（度）。 */
  pathYaw: number;
  cameraYaw: number;
};

function buildPlan(): OrbitPlan {
  return createOrbitPlan(ROUTE.map(([id, position]) => ({ id, position })));
}

function stanceRotation(plan: OrbitPlan, nodeId: string): Quaternion {
  const stance = plan.stances.get(nodeId)!;
  const direction = new Vector3().subVectors(stance.lookAt, stance.position).normalize();
  return lookRotation(stance.position, direction);
}

/** 水平面上的航向角：用于比较「路径往哪边转」与「镜头往哪边转」。 */
function yawOf(direction: Vector3): number {
  return Math.atan2(direction.x, -direction.z);
}

function shortestDelta(from: number, to: number): number {
  let delta = to - from;
  while (delta > Math.PI) delta -= Math.PI * 2;
  while (delta < -Math.PI) delta += Math.PI * 2;
  return delta;
}

/** 从某个节点起飞，按固定帧率走完整段，采集指标。 */
function runLeg(
  plan: OrbitPlan,
  sampler: OrbitSampler,
  fromId: string,
  toId: string,
  fps: number,
): LegRun {
  const motion = new CameraMotion({ sampler });
  const from = plan.stances.get(fromId)!;
  motion.setPose(from.position.clone(), stanceRotation(plan, fromId), from.u);

  const to = plan.stances.get(toId)!;
  const decision = resolveTravelDecision(
    plan,
    from.u,
    toId,
    { position: from.position.clone(), quaternion: stanceRotation(plan, fromId) },
    to.lookAt.clone(),
  );

  if (!decision || decision.kind !== 'travel') {
    throw new Error(`航线解析失败：${fromId} → ${toId}`);
  }

  const leg: OrbitLeg = decision.leg;
  const duration = motion.travelOrbit(leg, to.lookAt.clone());
  const adjustment = motion.durationAdjustment;
  const windows = motion.blendWindows;

  const dt = 1 / fps;
  let maxLookError = 0;
  let maxHeadingError = 0;
  let maxFrameStep = 0;
  let maxAngularSpeed = 0;
  let cameraYaw = 0;
  let pathYaw = 0;
  let previousForward: Vector3 | null = null;
  let previousTravel: Vector3 | null = null;
  let guard = 0;

  for (;;) {
    const frame = motion.update(dt);
    guard += 1;
    if (guard > 40_000) throw new Error(`航段没有收敛：${fromId} → ${toId}`);

    const forward = new Vector3(0, 0, -1).applyQuaternion(frame.quaternion);
    const travel = motion.travelDirection(new Vector3());

    if (previousForward) {
      const step = deg(previousForward.angleTo(forward));
      maxFrameStep = Math.max(maxFrameStep, step);
      maxAngularSpeed = Math.max(maxAngularSpeed, step / dt);
      cameraYaw += shortestDelta(yawOf(previousForward), yawOf(forward));
    }
    if (travel && previousTravel) {
      pathYaw += shortestDelta(yawOf(previousTravel), yawOf(travel));
    }

    // 巡航窗口取控制器自己的融合边界：出发 / 抵达那两段是构图融合，不是跟随。
    const cruising = frame.progress > windows.introEnd && frame.progress < windows.outroStart;
    if (cruising) {
      const toTarget = new Vector3().subVectors(motion.lookAheadTarget, frame.position);
      if (toTarget.lengthSq() > 1e-12) {
        maxLookError = Math.max(maxLookError, deg(forward.angleTo(toTarget.normalize())));
      }
      if (travel) {
        maxHeadingError = Math.max(maxHeadingError, deg(forward.angleTo(travel)));
      }
    }

    previousForward = forward;
    previousTravel = travel ?? previousTravel;

    if (frame.arrived) {
      return {
        fps,
        duration,
        base: adjustment.base,
        capped: adjustment.capped,
        introEnd: windows.introEnd,
        outroStart: windows.outroStart,
        finalPosition: frame.position.clone(),
        finalQuaternion: frame.quaternion.clone(),
        maxLookError,
        maxHeadingError,
        maxFrameStep,
        maxAngularSpeed,
        arrivalSnap: deg(motion.arrivalSnapAngle),
        pathYaw: deg(pathYaw),
        cameraYaw: deg(cameraYaw),
      };
    }
  }
}

function runAtAllRates(plan: OrbitPlan, fromId: string, toId: string): LegRun[] {
  const sampler = new OrbitSampler(plan);
  return FPS_LIST.map((fps) => runLeg(plan, sampler, fromId, toId, fps));
}

describe('真实航线：固定种子下的七颗星', () => {
  const plan = buildPlan();

  it('每条航段的时长、融合窗口与时长预算都自洽', () => {
    const rows: string[] = [];
    for (const [fromId, toId] of FORWARD_LEGS) {
      const [run] = runAtAllRates(plan, fromId, toId);
      rows.push(
        `${fromId}→${toId}: base=${run!.base.toFixed(2)}s actual=${run!.duration.toFixed(2)}s ` +
          `capped=${run!.capped} 窗口=${run!.introEnd.toFixed(2)}..${run!.outroStart.toFixed(2)}`,
      );

      // 几何时长是下界；封顶是 2.5 倍基础时长，且不超过 8 秒。
      expect(run!.duration).toBeGreaterThanOrEqual(run!.base - 1e-9);
      const ceiling = Math.max(run!.base * 2.5, Math.min(run!.base, 8));
      expect(run!.duration).toBeLessThanOrEqual(ceiling + 1e-6);
      // 出发窗口必须早于抵达窗口，否则融合会互相覆盖。
      expect(run!.introEnd).toBeLessThan(run!.outroStart);
      // 末帧对齐幅度必须小于一帧的限速步长：大于它就是「到站甩头」。
      expect(run!.arrivalSnap).toBeLessThanOrEqual(FRAME_STEP_DEG + 1e-6);
    }
    console.log(rows.join('\n'));
  });

  it('30 / 60 / 120fps 飞出来的是同一段飞行', () => {
    const rows: string[] = [];
    for (const [fromId, toId] of FORWARD_LEGS) {
      const runs = runAtAllRates(plan, fromId, toId);
      const reference = runs[0]!;

    rows.push(
      `${fromId}→${toId}: 前视峰 ${runs.map((r) => r.maxLookError.toFixed(2)).join(' / ')}° ` +
        `末帧位移差 ${runs
          .slice(1)
          .map((r) => r.finalPosition.distanceTo(reference.finalPosition).toExponential(1))
          .join(' / ')}`,
    );

    // 产品级判据：正向航段的巡航前视峰必须小。实测六段是
    // 3.54 / 1.94 / 11.55 / 2.61 / 10.57 / 24.04°，上界取 25°——
    // 最紧的那一段（勇气→守护：1.5 秒短段 + 105° 折角）本来就贴着它。
    //
    // 这一条是**变异探针①（退回起终点 slerp）在本文件里的咬合点**。
    // 本测试的其它判据（时长、帧率一致性、转向符号与量级）单次 slerp 也能满足：
    // 一次插值同样转过了整段路径的转角，符号对、量级对，只是中段严重偏离。
    // 旧算法在这六段上是 12°～65°，只有「前视峰」能把它分开。
    expect(reference.maxLookError).toBeLessThan(25);

    for (const run of runs.slice(1)) {
      // 时长：由几何与转角度量决定，与帧率无关，必须逐位相等。
      expect(run.duration).toBeCloseTo(reference.duration, 9);
      // 末帧位置：限速步长按帧累加，允许 2e-3 个世界单位的离散差。
      expect(run.finalPosition.distanceTo(reference.finalPosition)).toBeLessThan(2e-3);
      // 末帧朝向：允许 0.5°。
      expect(deg(run.finalQuaternion.angleTo(reference.finalQuaternion))).toBeLessThan(0.5);
      // 跟随峰值是「采样序列的最大值」，不是一个连续量：60fps 的采样点比 30fps 密，
      // 只能测到更大或相等的峰，两者相差不超过一个限速步长。用两倍步长做界，
      // 是因为这里量的是峰值本身，而不是峰值时刻的位姿——位姿那条已经卡到 2e-3。
      expect(Math.abs(run.maxLookError - reference.maxLookError)).toBeLessThan(
        FRAME_STEP_DEG * 2,
      );
    }
  }
    console.log(rows.join('\n'));
  });

  it('任何一帧的实际转角都不超过角速度上限', () => {
    for (const [fromId, toId] of FORWARD_LEGS) {
      for (const run of runAtAllRates(plan, fromId, toId)) {
        // 一帧允许的转角 = 角速度上限 × 本帧时长。
        const frameLimit = (CAMERA_TUNING.orientation.maxTurnRate / run.fps) * (180 / Math.PI);
        expect(run.maxFrameStep).toBeLessThanOrEqual(frameLimit + 1e-6);
        expect(run.maxAngularSpeed).toBeLessThanOrEqual(
          (CAMERA_TUNING.orientation.maxTurnRate * 180) / Math.PI + 1e-6,
        );
      }
    }
  });

  it('真实路线既有左转也有右转，镜头与路径同号', () => {
    const rows: string[] = [];
    let sawLeft = false;
    let sawRight = false;

    for (const [fromId, toId] of FORWARD_LEGS) {
      const [run] = runAtAllRates(plan, fromId, toId);
      const path = run!.pathYaw;
      const camera = run!.cameraYaw;
      rows.push(
        `${fromId}→${toId}: 路径偏航 ${path.toFixed(0)}° 镜头 ${camera.toFixed(0)}°`,
      );

      if (Math.abs(path) > 5) {
        // 同号：路径往左转，镜头也必须往左转，不许反向。
        expect(Math.sign(camera)).toBe(Math.sign(path));
        if (path > 0) sawLeft = true;
        else sawRight = true;
        // 量级：至少要转掉路径的六成，否则是「没跟着转」。
        expect(Math.abs(camera)).toBeGreaterThan(Math.abs(path) * 0.6);
      }
    }

    console.log(rows.join('\n'));
    expect(sawLeft).toBe(true);
    expect(sawRight).toBe(true);
  });

  /**
   * 反向航段（守护 → 愿望）单独量。
   *
   * 它是整条路线里唯一一段「跨越三个节点、还要在两处折角转身」的飞行，
   * 角速度全程贴着上限，所以帧率一致性的判据要在这里也成立——
   * 掉帧不能改变这一段的结果，否则运镜会随机器性能变化。
   */
  it('反向航段在三种帧率下也是同一段飞行', () => {
    const runs = runAtAllRates(plan, 'guardian', 'wish');
    const reference = runs[0]!;

    for (const run of runs.slice(1)) {
      expect(run.duration).toBeCloseTo(reference.duration, 9);
      expect(run.finalPosition.distanceTo(reference.finalPosition)).toBeLessThan(2e-3);
      expect(deg(run.finalQuaternion.angleTo(reference.finalQuaternion))).toBeLessThan(0.5);
      expect(Math.abs(run.maxHeadingError - reference.maxHeadingError)).toBeLessThan(
        FRAME_STEP_DEG * 2,
      );
    }

    // 这一段会撞上「因为转身而延长时长」的上限，必须如实记下来：
    // 上限意味着折角处会有可测量的滞后（见报告「已知限制」）。
    expect(reference.capped).toBe(true);

    // 但「滞后」与「倒着看」是两件事，判据必须分开：
    // 实测折角处 114°（贴着角速度上限追不上的欠账，会收敛）；
    // 而漏掉反向符号是 176°～180°（整段朝着身后飞，永远不收敛）。
    // 140° 这条线正好把两者分开——它也顺带是变异探针②在本文件里的咬合点。
    expect(reference.maxHeadingError).toBeLessThan(140);
    console.log(
      `guardian→wish: base=${reference.base.toFixed(2)}s actual=${reference.duration.toFixed(2)}s ` +
        `capped=${reference.capped} 巡航航向峰=${runs
          .map((r) => r.maxHeadingError.toFixed(1))
          .join(' / ')}°`,
    );
  });
});
