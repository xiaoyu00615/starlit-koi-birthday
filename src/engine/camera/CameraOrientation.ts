import { Quaternion, Vector3 } from 'three';

import { smoothstep } from '../math/easing';
import type { OrientationTuning } from './CameraConfig';
import {
  basisQuaternion,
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
};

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
    const outro = smoothstep(Math.min(1, input.outroStart), 1, input.raw);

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
    const maxAngle = input.tuning.maxTurnRate * Math.max(0, input.delta);
    stepTowards(this.output, TARGET, maxAngle, out);

    // ⑥ 末帧对齐到精确解。上面已经让残差收敛到零，所以这一步的幅度
    //    是**可测量**的：`CameraMotion` 会把它的角度记进 `arrivalSnapAngle`。
    //    它不是「硬转」，而是消除累积浮点误差的收尾对齐——判据见测试
    //    「末帧对齐幅度必须小到看不见」。
    if (input.raw >= 1 - 1e-9) {
      out.copy(input.endQuaternion);
    }

    this.output.copy(out);
    this.transportForward.copy(DESIRED);
    return out;
  }
}
