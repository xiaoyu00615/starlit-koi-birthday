import { Vector3 } from 'three';
import type { Quaternion } from 'three';

import type { OrbitLeg, OrbitPlan } from '../orbit/OrbitPlan';
import { pathFingerprint } from './CameraPathEvaluation';
import type { MotionPathSource } from './MotionPathSource';
import { COMPANION_NODE_ANCHOR_WINDOW } from '../orbit/OrbitSampler';
import type { CameraTuning } from './CameraConfig';

/**
 * 一次运动的**不可变路径计划**（CAMERA-03-B / B01）。
 *
 * ## 为什么要把「起飞那一刻的决定」收成一个对象
 *
 * 在这之前，一次飞行的全部约定散在 `CameraMotion` 的十几个私有字段里：
 * 时长、两个融合窗口、终点构图、伴轨参数引用、起点偏离、时间映射……
 * 它们各自都对，但**没有任何一处能回答「这一段是按什么计划飞的」**。
 * 于是出现了 B-03 这类问题：飞行途中换参数，一部分字段跟着变、另一部分不变，
 * 而没有一条边界说明「哪些该变、哪些不该变」。
 *
 * 这个对象就是那条边界：**计划一旦建成，字段全部只读**（`Object.freeze`），
 * 里面存的是**值**与**冻结的配置拷贝**，不是「当前舞台收到的引用」。
 *
 * ## 契约
 *
 * 1. **不可变**：`freeze` 之后任何写入都抛（严格模式）。要改就重新建一份计划
 *    ——那正是「下一次合法起飞」的定义。
 * 2. **纯空间函数**：`position(q)` 只依赖计划本身（轨道几何 + 伴轨配置 +
 *    起点偏离），不读墙钟、不读 UI、不读上一帧。
 * 3. **无速度依赖**：计划里没有速度。速度是时间映射的产物，而时间映射
 *    属于控制器（`CameraMotion`），不进路径计划——否则就会出现
 *    「速度依赖路径、路径又依赖速度」的循环（B01 明令禁止）。
 * 4. **可追责**：`policy` 与 `revision` 说明「这份计划是哪一版策略、哪一版参数」，
 *    证据里要能对得上。
 */

/** 内部节点的锚定信息：伴轨偏移在这里必须收敛到停靠几何（B03）。 */
export type PlannedNode = {
  /** 节点标识。 */
  id: string;
  /** 节点在整条轨道上的等弧长参数。 */
  u: number;
  /** 节点处的轨道点（金轨上的点）。 */
  railPoint: Vector3;
  /** 该节点停靠位相对轨道点的偏移（含反向镜像）：锚定目标就是它。 */
  dockingOffset: Vector3;
};

/** 本段用到的伴轨配置（**值**，不是引用）。 */
export type PlannedCompanion = {
  midPullBack: number;
  midRise: number;
  midLateral: number;
  edge: number;
  arrivalDistance: number;
  arrivalRise: number;
};

export type PathPlanPolicy = {
  /** 路径求值策略的身份（"single-leg-evaluate"）。 */
  pathPolicy: string;
  /**
   * 伴轨方向策略的身份。
   *
   * - `"tangent"`：偏移方向恒等于瞬时切向（G0，RED 阶段的基线）；
   * - `"node-anchored"`：内部节点附近把偏移收敛到停靠几何（G2，B03 采用）。
   */
  companionPolicy: 'tangent' | 'node-anchored';
  /** 节点锚定窗口（世界单位）：`companionPolicy === 'tangent'` 时无意义。 */
  nodeAnchorWindow: number;
  /** 起点偏离补偿的衰减窗口（航段进度）。 */
  joinWindow: number;
};

export type PathPlan = {
  readonly leg: OrbitLeg;
  readonly identity: {
    fromId: string;
    toId: string;
    kind: 'rail' | 'entry';
    backward: boolean;
    uFrom: number | null;
    uTo: number | null;
    arcLength: number;
    /**
     * **这条账本描述的是哪条路**（IF04）。
     *
     * 与 `MotionPlan.identity` 同源同值：计划说的路与账本说的路必须是同一条，
     * 否则「节点几何按 A 算、位置按 B 走」在证据里看不出来。
     */
    pathSourceId: string;
    fingerprint: number;
  };
  readonly start: {
    /** 起飞那一刻摄像机的真实位置（不是轨道点）。 */
    position: Vector3;
    quaternion: Quaternion;
    railU: number | null;
  };
  readonly end: {
    /** 终点机位（与 `arrivalFrame` 同源）。 */
    position: Vector3;
    quaternion: Quaternion;
    /** 终点视线落点（抵达构图）。 */
    lookAt: Vector3;
    /** 终点前进方向（已含反向）。 */
    travelDirection: Vector3;
    railU: number | null;
  };
  /** 起点与计划位的差（满额）：段首按 `joinWindow` 衰减到 0。 */
  readonly deviation: Vector3;
  readonly companion: PlannedCompanion;
  /** 本段经过的内部节点（不含首尾）。空数组表示「相邻段，没有中途节点」。 */
  readonly nodes: readonly PlannedNode[];
  readonly windows: {
    introEnd: number;
    outroStart: number;
    /**
     * 抵达融合**真正结束**的进度（`< 1`，C04）。
     *
     * `[outroStart, outroSettleEnd]` 是「从航向融到终点构图」，
     * `[outroSettleEnd, 1]` 是收尾窗口：目标恒等于终点构图，限速器在这里
     * 精确收敛，末帧的对齐因此只是**验证**而不是补转。
     */
    outroSettleEnd: number;
  };
  readonly duration: {
    base: number;
    actual: number;
    capped: boolean;
    reason: 'turn' | 'none';
  };
  /** 计划时长里给曲率自适应留的位置（`null` = 未启用）。 */
  readonly speedShaping: { gain: number; applied: boolean; skipped: boolean };
  readonly policy: PathPlanPolicy;
  /** 本段使用的配置版本（`TuningTracker` 的版本号；0 = 从未装载过）。 */
  readonly revision: number;
};

/**
 * 建一份计划。
 *
 * 入参全部是**已经在起飞那一刻算好的值**：本函数不重新求时长、不重新定构图。
 * 它只做「收拢 + 冻结」，这样计划与控制器当下的计算之间不存在第二套口径。
 */
export function createPathPlan(input: {
  leg: OrbitLeg;
  start: { position: Vector3; quaternion: Quaternion; railU: number | null };
  end: { position: Vector3; quaternion: Quaternion; lookAt: Vector3; travelDirection: Vector3; railU: number | null };
  deviation: Vector3;
  tuning: CameraTuning;
  plan: OrbitPlan;
  sampler: MotionPathSource;
  windows: { introEnd: number; outroStart: number; outroSettleEnd?: number };
  duration: { base: number; actual: number; capped: boolean; reason: 'turn' | 'none' };
  speedShaping: { gain: number; applied: boolean; skipped: boolean };
  policy: PathPlanPolicy;
  revision: number;
}): PathPlan {
  const companion: PlannedCompanion = Object.freeze({
    midPullBack: input.tuning.companion.midPullBack,
    midRise: input.tuning.companion.midRise,
    midLateral: input.tuning.companion.midLateral,
    edge: input.tuning.companion.edge,
    arrivalDistance: input.tuning.arrivalDistance,
    arrivalRise: input.tuning.arrivalRise,
  });

  const nodes = freezeNodes(collectNodes(input.leg, input.plan, input.sampler, input.tuning));

  return Object.freeze({
    leg: input.leg,
    identity: Object.freeze({
      fromId: input.leg.fromId,
      toId: input.leg.toId,
      kind: input.leg.kind,
      pathSourceId: input.sampler.pathSourceId,
      fingerprint: pathFingerprint(input.sampler, input.leg, companion, {
        distance: input.tuning.arrivalDistance,
        rise: input.tuning.arrivalRise,
      }),
      backward: input.leg.kind === 'rail' ? input.leg.backward : false,
      uFrom: input.leg.kind === 'rail' ? input.leg.uFrom : null,
      uTo: input.leg.kind === 'rail' ? input.leg.uTo : null,
      arcLength: input.leg.arcLength,
    }),
    start: Object.freeze({
      position: input.start.position.clone(),
      quaternion: input.start.quaternion.clone(),
      railU: input.start.railU,
    }),
    end: Object.freeze({
      position: input.end.position.clone(),
      quaternion: input.end.quaternion.clone(),
      lookAt: input.end.lookAt.clone(),
      travelDirection: input.end.travelDirection.clone(),
      railU: input.end.railU,
    }),
    deviation: input.deviation.clone(),
    companion,
    nodes,
    windows: Object.freeze({
      introEnd: input.windows.introEnd,
      outroStart: input.windows.outroStart,
      outroSettleEnd: input.windows.outroSettleEnd ?? 1,
    }),
    duration: Object.freeze({ ...input.duration }),
    speedShaping: Object.freeze({ ...input.speedShaping }),
    policy: Object.freeze({ ...input.policy }),
    revision: input.revision,
  });
}

/**
 * 本段**经过**的内部节点（不含首尾两端）。
 *
 * 「经过」= 该节点的 `u` 严格落在本段的开区间内。首尾节点的收拢由
 * `startWeight` / `endWeight` 负责，重复纳入会让锚定权重互相打架。
 */
function collectNodes(
  leg: OrbitLeg,
  plan: OrbitPlan,
  sampler: MotionPathSource,
  tuning: CameraTuning,
): PlannedNode[] {
  if (leg.kind !== 'rail') {
    return [];
  }

  const low = Math.min(leg.uFrom, leg.uTo);
  const high = Math.max(leg.uFrom, leg.uTo);
  const nodes: PlannedNode[] = [];

  for (const stance of plan.stances.values()) {
    if (!(stance.u > low + 1e-6 && stance.u < high - 1e-6)) continue;

    const railPoint = sampler.railPointAt(stance.u, new Vector3());
    // 锚定目标 = 该节点停靠位相对轨道点的偏移。方向必须含反向镜像：
    // 反向飞过节点时，镜头该停在该节点**前进侧**的后撤位。
    const travel = stance.tangent.clone();
    if (leg.kind === 'rail' && leg.backward) travel.negate();
    const docking = railPoint
      .clone()
      .addScaledVector(travel, -tuning.arrivalDistance)
      .addScaledVector(new Vector3(0, 1, 0), tuning.arrivalRise);

    nodes.push({
      id: stance.nodeId,
      u: stance.u,
      railPoint,
      dockingOffset: docking.sub(railPoint),
    });
  }

  nodes.sort((left, right) => (leg.kind === 'rail' && leg.backward ? right.u - left.u : left.u - right.u));

  return nodes;
}

function freezeNodes(nodes: PlannedNode[]): readonly PlannedNode[] {
  return Object.freeze(
    nodes.map((node) =>
      Object.freeze({
        id: node.id,
        u: node.u,
        railPoint: node.railPoint,
        dockingOffset: node.dockingOffset,
      }),
    ),
  );
}

/** 路径计划里记录的节点锚定窗口（几何常量在 `OrbitSampler` 里，见那里的事故说明）。 */
export { COMPANION_NODE_ANCHOR_WINDOW as NODE_ANCHOR_WINDOW } from '../orbit/OrbitSampler';

/** 路径计划的策略身份（写进证据，便于复审对账）。 *//** 路径计划的策略身份（写进证据，便于复审对账）。 */
export const CURRENT_POLICY: PathPlanPolicy = Object.freeze({
  pathPolicy: 'single-leg-evaluate',
  companionPolicy: 'node-anchored',
  nodeAnchorWindow: COMPANION_NODE_ANCHOR_WINDOW,
  joinWindow: 0.45,
});
