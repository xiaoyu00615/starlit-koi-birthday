import { Vector3 } from 'three';

import { pointAtArc, tangentAtArc } from '../orbit/ArcTable';
import { OrbitSampler } from '../orbit/OrbitSampler';
import { isCoreCandidate, PATH_CANDIDATE_IDS, type PathCandidateId } from './candidate';
import { PATH_CANDIDATES, type PathCandidateMeta } from './candidateMeta';
import { createG12Candidate } from './candidates/core';
import { createG7Candidate } from './candidates/g7';
import { createG8Candidate } from './candidates/g8';
import { createG9Candidate } from './candidates/g9';
import {
  buildPath,
  clamp01,
  DEFAULT_TUNING,
  fingerprintPath,
  G4_CONTROL_SPACING,
  G5_CONTROL_SPACING,
  G5_LOOK_DISTANCE,
  G5_LOOK_MAX_DEVIATION,
  mapQ,
  sampleStations,
  type CameraPathCandidate,
  type CandidateEndpoints,
  type CandidateInput,
} from './candidates/shared';
import { createTrackCandidate } from './candidates/track';

export { PATH_CANDIDATES, PATH_CANDIDATE_IDS };
export type { PathCandidateId, PathCandidateMeta };
export {
  candidateMotionAssembly,
  EASE_PEAK_RATE,
  type CameraPathCandidate,
  type CandidateEndpoints,
  type CandidateInput,
  type CandidateMotionAssembly,
  type CandidateTimeTable,
} from './candidates/shared';

/**
 * G22 模块化：本文件只保留候选分发（createPathCandidate）与
 * 构建标识/正式默认；构造器拆到 candidates/（g7/g8/g9/track/core），
 * 共享类型与工具在 candidates/shared.ts，身份目录在
 * candidateMeta.ts，家族分类在 candidate.ts。旧导入路径不变。
 */

/**
 * 独立镜头路径候选（M01-CAMERA-03-C-R2 §4）。
 *
 * ## 三者分别在改什么
 *
 * | 候选 | 路径 | 前视方向 | 可见星轨 |
 * | --- | --- | --- | --- |
 * | **G2**（对照） | 金轨 + 伴轨偏移（现状） | 瞬时切向 | 不变 |
 * | **G4** | 在 G2 采样点上重建**等弧长样条** | 样条自身切向 | **不变** |
 * | **G5** | 同 G4，但重建时用更粗的控制点（更平） | **独立前视样条**，允许不等于路径切向 | **不变** |
 *
 * ## 为什么不是「删伴轨」或「移星辰」
 *
 * G2 的镜头位置是 `rail + offset`。两处缺陷都长在这条路径上，而不在星辰上：
 *
 * - **接缝**：可见星轨在 `fortune` 有一个曲率近奇点（曲率半径 ~1e-4，
 *   见 `docs/reports/M01-CAMERA-03-C-R2.md §5-①`），偏移方向恒等于瞬时切向，
 *   穿过它时一圈 3.2 世界单位的刚性偏移就要在极短弧内转 157°；
 * - **格子**：`‖dR/du‖` 在 320 格弧长表下摆动 +107%，那是采样误差（§5-②）。
 *
 * 两者都不是「星轨画错了」。所以 G4 / G5 **只重画镜头自己的那条线**：
 * 七颗星的坐标、访问顺序、可见星轨一个点都不动（`railAt` 直接读 `plan.curve`）。
 *
 * ## 端点契约（不满足就不是候选）
 *
 * 1. `q = 0` 的位置**严格等于**出发真实位姿（`plan.start.position`）；
 * 2. `q = 1` 的位置**严格等于**抵达构图（`sampler.arrivalFrame(leg).position`）；
 * 3. 两端的前视方向分别钉在出发朝向 / 抵达朝向（用虚拟控制点钉切向）；
 * 4. 内部节点只是**路过**：不产生停靠，不插入静止段（时间轴只有一条 q）。
 *
 * 速度不是路径的属性：这三个候选都只回答「第 q 个空间位置在哪里、朝哪里看」，
 * 时间映射仍由 `CameraMotionPlan` 决定（B01 的分离不能破坏）。
 */


/**
 * 构建版本标识（基线防呆）：Lab 面板与俯视图常驻显示，
 * 「现在飞的是哪一版」一眼可见，避免把旧基线/G2 截图当新候选。
 * 每轮候选迭代更新此串；正式默认仍由 DEFAULT_PATH_CANDIDATE_ID 决定。
 */
export const CAMERA_BUILD_TAG = 'G22 · 2027-01-01 · exp/m01-camera-g7';

/**
 * 正式默认摄影机候选（单一事实源）。
 *
 * 舞台初始值与 Camera Lab 面板初始值都读它：正式路径与 Lab 验证过的
 * 是同一套组装（见 `candidateMotionAssembly`），不是只换一个枚举值。
 * G2/G4/G5 保留为 Lab 对照。
 */
export const DEFAULT_PATH_CANDIDATE_ID: PathCandidateId = 'G7';


export function createPathCandidate(id: PathCandidateId, input: CandidateInput): CameraPathCandidate {
  const tuning = input.tuning ?? DEFAULT_TUNING;
  const sampler = new OrbitSampler(input.plan, tuning);
  const leg = input.leg;
  const startPosition = input.startPosition.clone();
  const arrival = sampler.arrivalFrame(leg);

  // —— G2：现状（金轨 + 伴轨偏移；前视 = 瞬时前进方向）——
  if (id === 'G2') {
    let arcLength = 0;
    let railDeviation = 0;
    const grain = 1024;
    let previous: Vector3 | null = null;
    for (let index = 0; index <= grain; index += 1) {
      const sample = sampler.sample(leg, index / grain);
      const position = sample.position.clone();
      railDeviation = Math.max(railDeviation, position.distanceTo(sample.rail));
      if (previous) arcLength += position.distanceTo(previous);
      previous = position;
    }

    const tangentAtQ = (q: number): Vector3 => {
      const sample = sampler.sample(leg, q);
      const tangent = sample.tangent.clone();
      if (leg.kind === 'rail' && leg.backward) tangent.negate();
      return tangent.normalize();
    };
    const endpoints: CandidateEndpoints = {
      startPosition: sampler.sample(leg, 0).position.clone(),
      endPosition: arrival ? arrival.position.clone() : sampler.sample(leg, 1).position.clone(),
      startSource: 'path-native',
      startTangent: tangentAtQ(0),
      endTangent: tangentAtQ(1),
      orientationSource: 'controller-fusion',
    };

    const positionAt = (q: number, out = new Vector3()): Vector3 =>
      out.copy(sampler.sample(leg, clamp01(q)).position);
    return {
      meta: {
        id,
        label: 'G2 连续伴轨（对照）',
        pathPolicy: 'rail+companion',
        forwardPolicy: 'instant-tangent',
        controlSpacing: 0,
        note: '现状基线：位置 = 金轨点 + 伴轨偏移，前视 = 瞬时切向。',
      },
      arcLength,
      maxRailDeviation: railDeviation,
      endpoints,
      curveFingerprint: fingerprintPath(positionAt),
      positionAt,
      forwardAt: (q, out = new Vector3()) => {
        const sample = sampler.sample(leg, clamp01(q));
        return out.copy(sample.tangent).multiplyScalar(leg.kind === 'rail' && leg.backward ? -1 : 1).normalize();
      },
      railAt: (q, out = new Vector3()) => out.copy(sampler.sample(leg, clamp01(q)).rail),
    } satisfies CameraPathCandidate;
  }

  // —— G7：独立电影式路径（不采样金轨）——
  if (id === 'G7') {
    return createG7Candidate(input, sampler, leg, startPosition, arrival);
  }

  // —— G8：外圈转弯 + 变速剖面（Lab 实验候选，默认仍 G7）——
  if (id === 'G8') {
    return createG8Candidate(input, sampler, leg, startPosition, arrival);
  }

  // —— G9：全程外圈弧 + 边飞边转（Lab 实验候选，默认仍 G7，G8 v1 保留对照）——
  if (id === 'G9') {
    return createG9Candidate(input, sampler, leg, startPosition, arrival);
  }

  // —— G12：新摄影机核心（Lab 实验候选，默认仍 G7）——
  // 候选对象只暴露新核心路线几何（俯视图/量测/端点契约）；真正的
  // 时间剖面与观察方向由 CameraCoreController 执行，舞台对 G12
  // 绕开旧 CameraMotion 组装，不给 suggestedDuration/timeTable。
  if (isCoreCandidate(id)) {
    return createG12Candidate(input, sampler, leg, startPosition, id);
  }

  // —— G10/G11：轨道候选（Lab 实验候选，默认仍 G7）——
  if (id === 'G10' || id === 'G11') {
    return createTrackCandidate(id, input, sampler, leg, startPosition, arrival);
  }

  // 控制点间距是**空间尺度**，不是路径长度的比例：短航段上也要能看见「圆过去」，
  // 否则一条 22 u 的段会被 11 u 间距压成直线（那就是「取消伴轨」，不是平滑）。
  const baseSpacing = id === 'G4' ? G4_CONTROL_SPACING : G5_CONTROL_SPACING;
  const rawPoints = sampleStations(sampler, leg, baseSpacing, startPosition);
  const rawLength = rawPoints.points.reduce(
    (sum, point, index) => (index === 0 ? 0 : sum + point.distanceTo(rawPoints.points[index - 1]!)),
    0,
  );
  const spacing = Math.min(baseSpacing, Math.max(2.5, rawLength / 4));
  const { points } = spacing < baseSpacing
    ? sampleStations(sampler, leg, spacing, startPosition)
    : rawPoints;
  // 端点朝向**不插虚拟控制点**：虚拟点会在端点附近造出一个新的锐弯
  // （实测 L07 的转向密度因此从 3 跳到 21 rad/u）。样条穿过首尾真实控制点
  // 就已经保证位置精确；朝向由控制器在出发 / 抵达窗口里收敛，不属于路径。
  //
  // 这也意味着**没有** `startForward` / `endForward` 入参：那会是一个
  // 「听起来像契约、实际没人实现」的假接口（复审 R2-REVIEW-FIX §3 点名）。
  const path = buildPath(points, null, null);

  // 前视方向场：G4 用路径切向；G5 用**前视弦**——朝路径前方 7.5 世界单位的一点看。
  //
  // 为什么不用「平滑切向向量」：对一条转过 180° 的路径做向量平均，和会趋近零，
  // 归一化之后方向随机（实测出现过前视与切向差 178° 的读数，等于倒着看）。
  // 前视弦没有这个毛病：`P(q + d) − P(q)` 在 d > 0 时恒不为零，连续、单调、
  // 天然平滑——它把一段弧的转向摊到整段弦上，这正是真实运镜里的「看前方」。
  //
  // 它**不等于**瞬时切向：急弯处弦会切到弯内侧，镜头提前一点点看向拐过去的方向。
  // 这就是 G5 相对 G4 多出来的那一个自由度，也是「允许偏离去星轨切向」的含义。

  const toWorldQ = (q: number): number => mapQ(path, clamp01(q));
  // 前视距离换算成 q 的增量（路径弧长是 `path.qEnd - path.qStart` 那一段）。
  const pathSpan = Math.max(1e-6, path.curveLength * (path.qEnd - path.qStart));
  const lookQ = id === 'G5' ? Math.min(0.25, G5_LOOK_DISTANCE / pathSpan) : 0;

  let railDeviation = 0;
  const grain = 1024;
  const scratch = new Vector3();
  for (let index = 0; index <= grain; index += 1) {
    const q = index / grain;
    pointAtArc(path.curve, path.table, toWorldQ(q), scratch);
    const rail = sampler.sample(leg, clamp01(q)).rail;
    railDeviation = Math.max(railDeviation, scratch.distanceTo(rail));
  }

  const forwardAt = (q: number, out = new Vector3()): Vector3 => {
    // 样条是**沿 q 建的**，它的切向已经是前进方向：反向航段在这里**不再取负**。
    // （G2 的 `sample.tangent` 是沿 +u 的金轨切向，所以那边必须取负。）
    const clamped = clamp01(q);
    const tangent = tangentAtArc(path.curve, path.table, toWorldQ(clamped), out);
    if (lookQ <= 0) return tangent;

    // G5：看向路径前方 `G5_LOOK_DISTANCE` 处的一点。
    //
    // 发夹弯上「前方 7.5 u」在空间上可能落在身后（实测弦与切向差 160°，
    // 等于倒着看）。所以前视距离**按偏离上限收缩**：弦与切向的夹角一旦超过
    // `G5_LOOK_MAX_DEVIATION`，就把距离减半再试。这样方向场的天花板是显式的，
    // 而不是「看运气」。
    const here = pointAtArc(path.curve, path.table, toWorldQ(clamped), new Vector3());
    const ahead = pointAtArc(
      path.curve,
      path.table,
      toWorldQ(Math.min(1, clamped + lookQ)),
      new Vector3(),
    );
    const chord = ahead.sub(here);
    const chordLength = chord.length();

    // ① 弦长权值：发夹弯上「前方 7.5 u」可能落回身后，弦长会趋近 0。
    //    用 `min(1, len / 0.5)` 连续地退回切向——**不能**写 `if (len < eps) return tangent`，
    //    那是一个开关，实测在 L20 上造出 28.6 rad/u 的方向跳变。
    const lengthWeight = Math.min(1, chordLength / 0.5);
    const raw = chordLength > 1e-9
      ? tangent.clone().lerp(chord.divideScalar(chordLength), lengthWeight).normalize()
      : tangent.clone();

    // ② 偏离上限：`w = min(1, cap / θ)` 是 θ 的连续函数，所以这里既把前视钉在
    //    25° 的锥内，又不会在阈值处跳变。
    const theta = raw.angleTo(tangent);
    if (theta <= G5_LOOK_MAX_DEVIATION) return out.copy(raw);
    const weight = G5_LOOK_MAX_DEVIATION / Math.max(theta, 1e-9);
    return out.copy(tangent).lerp(raw, weight).normalize();
  };

  const positionAtQ = (q: number, out = new Vector3()): Vector3 =>
    pointAtArc(path.curve, path.table, toWorldQ(q), out);
  const pathTangentAt = (q: number): Vector3 => {
    const step = 1e-4;
    const clamped = clamp01(q);
    const behind = positionAtQ(Math.max(0, clamped - step), new Vector3());
    const ahead = positionAtQ(Math.min(1, clamped + step), new Vector3());
    const tangent = ahead.sub(behind);
    if (tangent.lengthSq() < 1e-18) return new Vector3(0, 0, -1);
    return tangent.normalize();
  };
  const endpoints: CandidateEndpoints = {
    startPosition: startPosition.clone(),
    endPosition: arrival ? arrival.position.clone() : positionAtQ(1, new Vector3()),
    startSource: 'caller',
    startTangent: pathTangentAt(0),
    endTangent: pathTangentAt(1),
    orientationSource: 'controller-fusion',
  };

  return {
    meta: {
      id,
      label: id === 'G4' ? 'G4 等弧长样条（星轨不变）' : 'G5 样条 + 前视弦',
      pathPolicy: `spline(${spacing.toFixed(1)}u)`,
      forwardPolicy: id === 'G4' ? 'path-tangent' : 'look-field',
      controlSpacing: spacing,
      note:
        id === 'G4'
          ? '在 G2 采样点上重建等弧长样条：路径连续过渡，可见星轨一点不动，前视 = 样条切向。'
          : `路径更平（控制点 ${spacing.toFixed(1)}u），前视看向前方 ${G5_LOOK_DISTANCE}u 的点，允许偏离瞬时切向。`,
    },
    arcLength: path.curveLength * (path.qEnd - path.qStart),
    maxRailDeviation: railDeviation,
    endpoints,
    curveFingerprint: fingerprintPath(positionAtQ),
    positionAt: positionAtQ,
    forwardAt,
    railAt: (q, out = new Vector3()) => out.copy(sampler.sample(leg, clamp01(q)).rail),
  } satisfies CameraPathCandidate;
}

/**
 * G7 · 独立电影式摄影机路径（M01 摄影机穿越独立重构候选）。
 *
 * ## 与 G2/G4/G5 的根本区别
 *
 * G4/G5 的控制点是从 G2（金轨 + 伴轨偏移）上按弧长抽的，所以它们只是
 * 把金轨的折返低通了一遍，形状仍由洗牌访问顺序决定，时长仍按金轨弧长。
 * G7 **不采样金轨**：它只用三个真实量设计一条新弧线——
 *
 * 1. 出发真实位姿与朝向（起飞连续，不横切、不瞬移）；
 * 2. 目标星的抵达构图（`arrivalFrame`，端点契约与旧候选一致）；
 * 3. 金轨中点只用来决定「往哪一侧弯」，让弧线与可见星轨保持视觉呼应，
 *    但不被它的折角绑架。中间星辰不强制停靠、不强制经过。
 *
 * ## 三个系统在 G7 里的分工
 *
 * - A 可见星轨：完全不动，`railAt` 仍逐点读金轨（偏离可量测）；
 * - B 路径：一条 centripetal Catmull-Rom，控制点 = 出发点、起飞点
 *   （沿出发朝向）、两个带横移+抬升的弧中点、进近点（沿抵达方向）、
 *   抵达点。横移/抬升随航程缩放并封顶，总转向被几何本身压小，
 *   不需要靠限速器硬扛；
 * - C 观察方向：前视弦（看前方约 6u）随进度平滑让位给「看向目标星」，
 *   转弯前已经在看拐过去的方向，接近时视觉重心自然落到星上。
 *
 * ## 时间组装（G7 与旧候选的第二处区别）
 *
 * 路径变短之后若仍按金轨弧长定时，速度会被压得忽快忽慢。所以 G7
 * 同时给出 `suggestedDuration`（按自身弧长、目标均速随航程缓增，
 * 峰值速度 ≈ 3×均速仍在舒适区）与 `speedShapingGain`（组装
 * CAMERA-02 已证明有效但一直默认关闭的曲率降速）。调用方把两者
 * 喂给计划层。G7 已是正式默认（`DEFAULT_PATH_CANDIDATE_ID`），
 * 组装口径由 `candidateMotionAssembly` 单一事实源给出，正式与 Lab 共用。
 */
