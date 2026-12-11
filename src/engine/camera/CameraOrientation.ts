import { Quaternion, Vector3 } from 'three';

import { smoothstep } from '../math/easing';
import type { OrientationTuning } from './CameraConfig';
import {
  basisQuaternion,
  quaternionAngleStable,
  dampTowards,
  dampingWeight,
  minimalArcRotation,
  orthonormalizeUp,
  stepTowards,
} from './CameraRotation';

/**
 * 朝向求解器：把「看向哪里」变成「镜头此刻朝哪」。
 *
 * 三层结构，各管一件事：
 *
 * 1. **路径标架（平行传输）**。上方向靠最小弧跟着视线搬，不查世界向上。
 *    这既保证近天顶 / 近天底不出现绕视轴的自转发散，也保证整段飞行没有
 *    意外的滚转积累——滚转只来自出发机位，不会被路径「拧」出来。
 *
 * 2. **两段融合**。出发段从**当前真实视角**（`startQuaternion`）融到路径标架，
 *    抵达段从路径标架融到目标构图（`endQuaternion`）。两个窗口按时长算，
 *    不按进度百分比：短航段上百分比窗口只有几十毫秒，转身会硬。
 *
 * 3. **软阻尼 + 硬限速**。阻尼让追踪不抖（帧率无关的指数收敛），
 *    限速兜住「改道到反向目标」这类瞬时需求。差额由航段时长吸收
 *    （`CameraMotion` 会延长时长并记录原因），不靠末帧硬转。
 */

/**
 * 求解器的**只读量测快照**（RED 阶段新增，见 `docs/reports/M01-CAMERA-03-RED.md` §3）。
 *
 * 为什么必须由求解器自己报：⑥（`out.copy(endQuaternion)`）在 `solve` 内部执行，
 * 调用方拿到的 `out` 已经是对齐后的结果，因此「⑥ 之前残差多大」在外面**读不到**。
 * 在外部用「末帧整步转角减一个限速步长」推算是错的（那会把控制器正常走的一步
 * 也算成强制对齐）。所以只在这里记一次：**先量、后对齐**。
 *
 * 它不参与任何判定与求解，字段全部只写不读——生产路径的行为与只读快照前逐位相同
 * （由 `tests/engine/camera-measurement-parity.test.ts` 的位姿序列对照证明）。
 */
export type OrientationProbe = {
  /** ④ 融合后的目标朝向（「限速前」）。 */
  demand: Quaternion;
  /** ⑤ 限速后的输出（「限速后」）。 */
  limited: Quaternion;
  /** ⑥ 之后的输出（末帧等于 `endQuaternion`，其余帧等于 `limited`）。 */
  aligned: Quaternion;
  /** ⑤ 本帧实际转过的角（rad）。 */
  limitedStepRad: number;
  /** ⑤ 输出与 ④ 目标的夹角（rad）：本帧被限速截掉的需求量。 */
  limitShortfallRad: number;
  /** ⑤ 输出与 `endQuaternion` 的夹角（rad），**⑥ 执行之前**取样。 */
  preSnapResidualRad: number;
  /** 本帧是否执行了 ⑥（`raw >= 1 - 1e-9`）。 */
  snapped: boolean;
  /** 本帧是否走了正常的 ⑤ 限速路径（`false` = 「目标与镜头重合」的早退帧）。 */
  stepped: boolean;
  /**
   * 本帧是否因「视线落点与镜头重合」而提前返回（`TO_TARGET.lengthSq() < 1e-12`）。
   *
   * 它等价于 `!stepped`，但**必须单独记**：RED 复审要求把「没跑限速」与
   * 「跑了限速但转角为零」写清楚。只报 `stepped` 时，读的人得自己推出
   * 「所以这一帧 ⑤ 和 ⑥ 都没执行」——那正是 R2 误判 `arrivalSnapAngle` 的地方。
   */
  degenerateLookTarget: boolean;
  /** 本帧是否执行了 ⑤（限速器）。早退帧为 false。 */
  limiterExecuted: boolean;
  /** 本帧是否执行了 ⑥（求解器内末帧对齐）。正常路径、`raw ≥ 1-1e-9` 且**在预算内**才为 true。 */
  solverSnapExecuted: boolean;
  /**
   * 本帧的 ⑥ 是否**被预算拒绝**（R1-04 负对照的判别量）。
   *
   * 与 `solverSnapExecuted` 互补但不同时成立：末帧残差装不下时会看到
   * `solverSnapRefused = true, solverSnapExecuted = false`。
   */
  solverSnapRefused: boolean;
  /** 本帧 ⑥ 的预算判定结果（只写只读；早退帧为 false）。 */
  solverSnapAllowed: boolean;
  /**
   * **本帧交付姿态相对帧前真实姿态转过的角**（rad，含 ⑤ 的步进与 ⑥ 的对齐）。
   *
   * E03 的判别量：它必须 ≤ `frameBudgetRad`。旧实现里 ⑤ 用掉一整帧预算、
   * ⑥ 又拿同一份预算再对一次齐，于是这里会出现接近 `2 × ω·Δt` 的值，
   * 而所有既有判据（都只看 ⑥ 之前的残差）都读不出来。
   */
  deliveredTurnRad: number;
  /** 本帧的角度预算 `ω·Δt`（rad）。 */
  frameBudgetRad: number;
  /** 本帧传入的 `raw`（归一化时间进度）：量测要能复算判定条件，不能靠猜。 */
  raw: number;
  /** 本帧的时间步长（秒）。 */
  delta: number;
};

export type OrientationSolveInput = {
  position: Vector3;
  /** 本帧动态前视目标（世界坐标）。 */
  lookTarget: Vector3;
  /** 本段出发时的真实朝向。 */
  startQuaternion: Quaternion;
  /** 抵达构图的目标朝向。 */
  endQuaternion: Quaternion;
  /** 时间进度 0→1。 */
  raw: number;
  /** 出发融合结束的进度位置。 */
  introEnd: number;
  /** 抵达融合开始的进度位置。 */
  outroStart: number;
  /** 本帧时间步（秒）。 */
  delta: number;
  tuning: OrientationTuning;
  /**
   * 抵达融合**真正结束**的进度位置（CAMERA-03-C / C04）。
   *
   * 旧行为固定用 1：`outro = smoothstep(outroStart, 1, raw)`，于是
   * 只有最后一帧才 `outro = 1`、目标才等于 `endQuaternion`。前一帧的目标
   * 还差一段，限速器把这一步截断在 `maxTurnRate·dt`，残差留在末帧——
   * 42 条航段全部栽在这里（`preSnapResidual` 0.002°–101.99°）。
   *
   * 传一个**略早于 1** 的值（`CameraMotion` 按 `ARRIVAL_SETTLE_SECONDS` 折算），
   * 融合就会在最后若干帧之前完成；那之后目标恒等于 `endQuaternion`，
   * 限速器一旦收敛到目标内 `maxAngle` 就会**精确返回目标**（`stepTowards`
   * 的 `angle <= maxAngle` 分支），于是末帧残差是真正的 0，而不是「对齐补上去的」。
   *
   * 省略时退化为 1：既有调用方（测试、诊断）行为逐位不变。
   */
  outroEnd?: number;
};

import { EPS_SNAP_RAD } from './CameraMotionPlan';

const DESIRED = new Vector3();
const TO_TARGET = new Vector3();
const PATH_QUATERNION = new Quaternion();
const BLENDED = new Quaternion();
const TARGET = new Quaternion();

export class CameraOrientationSolver {
  /** 路径标架的前方向（上一帧的前视方向）。 */
  private readonly transportForward = new Vector3(0, 0, -1);
  /** 路径标架的上方向（最小弧搬运，永不查世界向上）。 */
  private readonly transportUp = new Vector3(0, 1, 0);
  /** 上一帧输出的朝向：限速以它为基准。 */
  private readonly output = new Quaternion();
  /** 阻尼后的路径标架朝向：抖动只留在这一层，不传给构图融合。 */
  private readonly dampedPath = new Quaternion();
  private primed = false;
  /** ⑤ 之前的朝向快照（只用于量测 ⑤ 实际转过的角）。 */
  private readonly beforeLimit = new Quaternion();
  /** 只读量测快照；生产路径不读它。 */
  private readonly probeState: OrientationProbe = {
    demand: new Quaternion(),
    limited: new Quaternion(),
    aligned: new Quaternion(),
    limitedStepRad: 0,
    limitShortfallRad: 0,
    preSnapResidualRad: 0,
    snapped: false,
    stepped: false,
    degenerateLookTarget: false,
    limiterExecuted: false,
    solverSnapExecuted: false,
    solverSnapRefused: false,
    solverSnapAllowed: false,
    deliveredTurnRad: 0,
    frameBudgetRad: 0,
    raw: 0,
    delta: 0,
  };

  /** 最近一帧的量测快照（同一对象复用，调用方读完即用）。 */
  get probe(): OrientationProbe {
    return this.probeState;
  }

  /**
   * 写一帧的量测快照。**只写 `probeState`，不读、不改任何状态**。
   *
   * 为什么单独抽出来：`solve` 有两条出口（「目标与镜头重合」的早退，与正常的
   * ⑤→⑥ 路径）。早退那条如果不填快照，调用方会读到上一帧的旧值，表现为
   * 「求解器少跑了一帧」——RED 阶段实测就是这么误判过。两条出口都填，量测才闭合。
   */
  private fillProbe(
    input: OrientationSolveInput,
    demand: Quaternion,
    limited: Quaternion,
    limitedStepRad: number,
    /** 本帧是否走了正常的 ⑤ 限速路径（早退为 `false`）。 */
    stepped: boolean,
  ): void {
    this.probeState.demand.copy(demand);
    this.probeState.limited.copy(limited);
    // 三个残差量一律用**数值稳定式**（C04 之后末帧残差真的是 0）：
    // `2·acos|dot|` 在 0 附近导数发散，1 ulp 的点积误差会被放大成 1e-6 rad
    // 量级的假角度；而 `#7` 的判据恰好是 1e-6 rad，用发散式当量具就分不清
    // 「真的收敛」与「量具噪声」（实测 1.7e-6° 的恒等式缺口全部来自这里）。
    this.probeState.limitedStepRad = limitedStepRad;
    this.probeState.limitShortfallRad = quaternionAngleStable(demand, limited);
    this.probeState.preSnapResidualRad = quaternionAngleStable(limited, input.endQuaternion);
    this.probeState.snapped = input.raw >= 1 - 1e-9;
    // 每帧先清，再由 ⑥ 自己置位：早退路径不会走到 ⑥，读到的必须是 false
    // 而不是上一帧的旧值（R2 在 `probe.raw` 上踩过同一个坑）。
    this.probeState.solverSnapAllowed = false;
    this.probeState.solverSnapRefused = false;
    this.probeState.stepped = stepped;
    // 三个「执行了没有」的标志由同一个入口写：早退路径唯一，所以
    // `degenerateLookTarget === !stepped` 是恒等式而不是巧合。
    this.probeState.degenerateLookTarget = !stepped;
    this.probeState.limiterExecuted = stepped;
    // `solverSnapAllowed` 由 ⑥ 自己写（只有走到 ⑥ 才有意义）；早退路径为 false，
    // 于是 `solverSnapExecuted` 在早退帧同样为 false —— 与「没跑」的定义一致。
    this.probeState.solverSnapExecuted = stepped && this.probeState.snapped && this.probeState.solverSnapAllowed;
    this.probeState.frameBudgetRad = Math.max(0, input.tuning.maxTurnRate * Math.max(0, input.delta));
    // 早退帧：没有步进、没有对齐，交付转角恒为 0；正常帧由 ⑥ 之后覆写。
    this.probeState.deliveredTurnRad = 0;
    this.probeState.raw = input.raw;
    this.probeState.delta = input.delta;
  }

  /** 以某个真实姿态重置标架：新航段的第一帧必须从这里接着走，不能跳。 */
  reset(quaternion: Quaternion): void {
    this.output.copy(quaternion);
    this.dampedPath.copy(quaternion);
    this.transportForward.set(0, 0, -1).applyQuaternion(quaternion).normalize();
    this.transportUp.set(0, 1, 0).applyQuaternion(quaternion).normalize();
    orthonormalizeUp(this.transportForward, this.transportUp, this.transportUp);
    this.primed = true;
  }

  /** 当前输出的朝向（冻结 / 诊断用）。 */
  get current(): Quaternion {
    return this.output;
  }

  /** 当前路径标架的前方向（Camera Lab 画「轨道切向对照」时用）。 */
  get pathForward(): Vector3 {
    return this.transportForward;
  }

  solve(input: OrientationSolveInput, out = new Quaternion()): Quaternion {
    if (!this.primed) this.reset(input.startQuaternion);

    TO_TARGET.subVectors(input.lookTarget, input.position);
    if (TO_TARGET.lengthSq() < 1e-12) {
      // 目标与镜头重合：没有新的方向信息，保持上一帧。
      //
      // ⚠️ 这是一条**早退路径**，⑤ / ⑥ 都不会执行。量测快照必须在这里也填一遍，
      // 否则调用方拿到的是上一帧的旧值（RED 阶段实测：末帧 `probe.raw` 会落后
      // 一整帧，看起来像「求解器少跑了一帧」）。填法是**如实描述**：
      // 本帧没有需求、没有限速步、残差就是当前输出与终点构图的夹角。
      this.fillProbe(input, this.output, this.output, 0, false);
      return out.copy(this.output);
    }
    DESIRED.copy(TO_TARGET).normalize();

    // ① 平行传输：只搬上方向，不引入额外滚转。
    minimalArcRotation(this.transportForward, DESIRED, PATH_QUATERNION);
    this.transportUp.applyQuaternion(PATH_QUATERNION);
    orthonormalizeUp(DESIRED, this.transportUp, this.transportUp);

    // ② 用显式上方向建基（-Z 为前），完全不依赖世界向上。
    basisQuaternion(DESIRED, this.transportUp, PATH_QUATERNION);

    // ③ 阻尼：**只压路径标架的逐帧抖动**。
    //
    // 为什么阻尼放在这里、而不是放在最终输出上：指数低通对移动目标有稳态滞后
    // （≈ 目标角速度 / λ）。若把「构图融合」也一起滤，抵达段就会永远晚一步，
    // 然后在末帧补回来——实测近天底要在一帧里转 9.4°。
    // 压住标架抖动、让它去喂后面的融合，滞后只留在标架这一层，
    // 融合本身是时间的确定函数，末帧必然精确落在目标构图上。
    dampTowards(
      this.dampedPath,
      PATH_QUATERNION,
      dampingWeight(input.tuning.damping, input.delta),
      BLENDED,
    );
    this.dampedPath.copy(BLENDED);

    // ④ 两段融合：出发从真实视角融到标架，抵达从标架融到目标构图。
    const intro = smoothstep(0, Math.max(1e-4, input.introEnd), input.raw);
    // 抵达融合的终点可以是**略早于 1** 的进度（C04）：那之后目标恒等于终点构图，
    // 限速器因此能在末帧之前就精确收敛（见 `OrientationSolveInput.outroEnd`）。
    const outroEnd = Math.min(1, Math.max(input.outroStart + 1e-6, input.outroEnd ?? 1));
    const outro = smoothstep(Math.min(1, input.outroStart), outroEnd, input.raw);

    TARGET.copy(intro < 1 ? input.startQuaternion : this.dampedPath);
    if (intro < 1) {
      TARGET.slerp(this.dampedPath, intro);
    }
    if (outro > 0) {
      BLENDED.copy(TARGET).slerp(input.endQuaternion, outro);
      TARGET.copy(BLENDED);
    }

    // ⑤ 硬限速：兜住「改道到反方向目标」这类瞬时需求。
    //    它作用在**融合结果**上，所以不会像阻尼那样留下永久滞后。
    this.beforeLimit.copy(this.output);
    const maxAngle = input.tuning.maxTurnRate * Math.max(0, input.delta);
    stepTowards(this.output, TARGET, maxAngle, out);

    // ⑤′ 量测（只写快照，不改变任何状态）：限速前后各量一次，
    //    再把「⑥ 之前的残差」记下来——外面读到的 `out` 已经不是这个值。
    this.fillProbe(input, TARGET, out, quaternionAngleStable(this.beforeLimit, out), true);

    // ⑥ 末帧对齐到精确解 —— **只在合法剩余预算内**（CAMERA-03-C-R1 / R1-04），
    //    而且预算必须按**帧前真实姿态**算（CAMERA-03-C-R2 / E03）。
    //
    // R1 的守卫用的是 `out`（⑤ 之后）与终点的夹角。它挡住了「无条件硬转」，
    // 却没有挡住**重复消耗**：⑤ 已经朝目标转了 `ω·Δt`，残差随即变小，
    // ⑥ 于是永远判定「装得下」并把这一帧的总转角推到 `2 × ω·Δt`。
    // 复位判据只有一个：**从帧前姿态到最终交付姿态的整段转角 ≤ ω·Δt + ε**。
    // `this.beforeLimit` 正是帧前输出（⑤ 之前），所以用它作起点。
    const budget = Math.max(0, maxAngle);
    const neededFromFrameStart = quaternionAngleStable(this.beforeLimit, input.endQuaternion);
    const snapAllowed = input.raw >= 1 - 1e-9 && neededFromFrameStart <= budget + EPS_SNAP_RAD;
    this.probeState.solverSnapAllowed = snapAllowed;
    this.probeState.solverSnapRefused = input.raw >= 1 - 1e-9 && !snapAllowed;
    if (snapAllowed) {
      out.copy(input.endQuaternion);
    }
    this.probeState.aligned.copy(out);
    this.probeState.frameBudgetRad = budget;
    this.probeState.deliveredTurnRad = quaternionAngleStable(this.beforeLimit, out);

    this.output.copy(out);
    this.transportForward.copy(DESIRED);
    return out;
  }
}
