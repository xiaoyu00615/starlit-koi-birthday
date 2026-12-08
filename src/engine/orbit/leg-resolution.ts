import { angleBetween, lookRotation } from '../math/vector';

import type { CameraTuning } from '../camera/CameraConfig';
import { CAMERA_TUNING } from '../camera/CameraConfig';
import {
  createEntryLeg,
  createOrbitLegFromU,
  createSettleEntryLeg,
  resolveArrivalFrame,
  type ArrivalFrame,
  type OrbitLeg,
  type OrbitPlan,
  type OrbitStance,
} from './OrbitPlan';

import type { Quaternion, Vector3 } from 'three';

/**
 * 「飞向某颗星」这一动作的解析结果。
 *
 * F01 的核心不是「怎么飞」，而是**允许直接收尾的条件**：
 * 早先 `travelTo()` 只要 `createOrbitLegFromU()` 返回 null 就 `completeArrival()`，
 * 而 null 只说明「弧长小于 0.35」，并不说明镜头已经停在目标停靠位上。
 * 于是三种情况被混为一谈：
 *
 *   1. 真的抵达了（位姿就是停靠位）；
 *   2. 轨道参数很接近，但镜头还差一点点；
 *   3. 正在执行上一段飞行任务（暂停中），旧任务并没有被取消。
 *
 * 这个模块把判断从舞台里抽出来，变成可枚举、可断言的四种结果：
 * `arrive` / `rail` / `entry` / `settle-*`。
 */

/** 位置判据：小于这个距离才算「就在停靠位上」（世界单位）。 */
export const STANCE_POSITION_EPS = 1e-3;

/** 朝向判据：小于这个夹角才算「朝向也对」（弧度，约 1.15°）。 */
export const STANCE_ANGLE_EPS = 0.02;

export type TravelPose = {
  position: Vector3;
  quaternion: Quaternion;
};

export type TravelDecision =
  | { kind: 'arrive'; reason: 'at-stance'; stance: OrbitStance; frame: ArrivalFrame }
  | { kind: 'travel'; reason: 'rail' | 'entry' | 'settle-entry'; leg: OrbitLeg };

/** 抵达该节点时镜头应有的朝向（含竖屏 / 桌面视线偏移，由调用方给定 lookAt）。 */
export function stanceQuaternion(
  stance: OrbitStance,
  endLookAt: Vector3,
  out: Quaternion = lookRotation(stance.position, endLookAt.clone().sub(stance.position).normalize()),
): Quaternion {
  return out;
}

/**
 * 镜头是否真的停在这颗星的停靠位上。
 *
 * 两个条件都要满足：位置在 `STANCE_POSITION_EPS` 内，朝向在 `STANCE_ANGLE_EPS` 内。
 * 只看位置会漏掉「位置到了但还歪着」这种中途状态；只看朝向更没意义。
 */
export function isAtStance(stance: OrbitStance, endLookAt: Vector3, pose: TravelPose): boolean {
  if (pose.position.distanceTo(stance.position) > STANCE_POSITION_EPS) {
    return false;
  }
  const expected = stanceQuaternion(stance, endLookAt);
  return angleBetween(expected, pose.quaternion) <= STANCE_ANGLE_EPS;
}

/**
 * 镜头是否真的停在**这一侧**的抵达位上。
 *
 * 与 `isAtStance` 的区别只有一处：位置与朝向都取自 `ArrivalFrame`，
 * 于是反向抵达（停在星星的前进方向一侧）也能被判对。
 *
 * 为什么必须区分：`plan.stances` 是按正向抵达定义的。若反向飞完仍拿它比对，
 * 会得出「没到」——然后触发一段 14 个世界单位的绕飞，把镜头从星星前面
 * 拽到后面去。那不是修复，是把「飞过星星」换成「绕到星星背后」。
 */
export function isAtArrivalFrame(
  frame: ArrivalFrame,
  lookAt: Vector3,
  pose: TravelPose,
): boolean {
  if (pose.position.distanceTo(frame.position) > STANCE_POSITION_EPS) {
    return false;
  }
  const direction = lookAt.clone().sub(frame.position);
  if (direction.lengthSq() < 1e-9) {
    return true;
  }
  const expected = lookRotation(frame.position, direction.normalize());
  return angleBetween(expected, pose.quaternion) <= STANCE_ANGLE_EPS;
}

/**
 * 镜头是否停在**某一颗星**的抵达位上——正向与反向**都试**。
 *
 * 为什么两侧都试：`plan.stances` 只定义正向抵达位；从反方向飞来时镜头停在
 * 星星另一侧，两者相差两倍的 `arrivalDistance`。调用方（例如「重复选择同一颗星」
 * 的守卫）手上没有「上次从哪边来」的记录，所以这里把两侧都算一遍，命中任一侧即可。
 *
 * 两个候选 frame 都由计划确定性生成，不引入额外状态。
 *
 * 这一条从 `StarfieldStage` 提取出来（纯提取，逻辑逐字不变），原因只有一个：
 * 它是**反向抵达守卫**的唯一实现，而舞台需要 WebGL 才能构造，藏在私有方法里
 * 就永远测不到。RED-M08 的目标用例就是「只试正向」这一种退化。
 *
 * @param lookAt 抵达时的视线落点（含竖屏 / 桌面构图偏移），由调用方给定
 */
export function isAtNodeArrival(
  plan: OrbitPlan,
  nodeId: string,
  lookAt: Vector3,
  pose: TravelPose,
  tuning: CameraTuning = CAMERA_TUNING,
): boolean {
  const stance = plan.stances.get(nodeId);

  if (!stance) {
    return false;
  }

  return [false, true].some((backward) => {
    const frame = resolveArrivalFrame(plan, nodeId, backward, tuning);
    return frame !== null && isAtArrivalFrame(frame, lookAt, pose);
  });
}

/**
 * 解析一次「飞向 toId」。
 *
 * 判定顺序刻意写成「先找正常航段，再逐级降级」，因为**只有最后一档才允许直接收尾**：
 *
 *   1. 有正常航段（rail / entry）→ 飞过去；
 *   2. 拿不到正常航段，但位姿确实就在抵达位上（位置 + 朝向双判据）→ `arrive`；
 *   3. 拿不到正常航段，位姿还没到 → `settle-*`：一段真实存在、看得见的短途；
 *   4. 节点不存在 → `null`（保持既有语义）。
 *
 * 旧实现只有第 1 档和第 4 档，第 2、3 档被合并成「直接 `arrive`」。
 *
 * @param fromU   当前是否在主轨道上；`null` 表示不在（全景机位 / 入场途中）
 * @param pose    镜头此刻的真实位姿（改道的起点必须是它，不能是计划里的起点）
 * @param endLookAt 抵达时的视线落点（含竖屏 / 桌面偏移）
 */
export function resolveTravelDecision(
  plan: OrbitPlan,
  fromU: number | null,
  toId: string,
  pose: TravelPose,
  endLookAt: Vector3,
  tuning: CameraTuning = CAMERA_TUNING,
): TravelDecision | null {
  const stance = plan.stances.get(toId);

  if (!stance) {
    return null;
  }

  // 方向由「目标在轨道的哪一侧」决定：目标 u 落在当前位置之前就是反向。
  // 这一位同时决定航段、抵达机位与收尾段，三处必须是同一个判断。
  const backward = fromU !== null && stance.u < fromU;

  const leg =
    fromU === null
      ? createEntryLeg(plan, toId, tuning, pose.position, backward)
      : createOrbitLegFromU(plan, fromU, toId, tuning);

  if (leg) {
    return { kind: 'travel', reason: leg.kind, leg };
  }

  // 到这一步只说明「弧长 / 距离小于 0.35」，不说明已经站到抵达位上。
  const frame = resolveArrivalFrame(plan, toId, backward, tuning);

  if (frame && isAtArrivalFrame(frame, endLookAt, pose)) {
    return { kind: 'arrive', reason: 'at-stance', stance, frame };
  }

  // 还没到：用一段从当前位姿出发的短途收尾，而不是凭空揭晓。
  // 这段有真实长度、有可见时长，末帧落在抵达位上，全程连续。
  const settle = createSettleEntryLeg(plan, toId, pose.position, tuning, backward);

  if (settle && frame) {
    return { kind: 'travel', reason: 'settle-entry', leg: settle };
  }

  if (frame) {
    return { kind: 'arrive', reason: 'at-stance', stance, frame };
  }

  return null;
}
