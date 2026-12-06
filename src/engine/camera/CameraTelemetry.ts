import { Quaternion, Vector3 } from 'three';

import { forwardOf, rightOf, WORLD_UP } from '../math/vector';

/**
 * 摄像机朝向的**测量**工具（纯函数 + 一个有状态探针）。
 *
 * 为什么这些量要放进生产代码而不是测试目录：
 * Camera Lab 的可视化调试需要完全相同的数字（视线偏差角、角速度、实际视线）。
 * 若测试自己另算一遍，面板上看到的和门禁断言的就不是同一件事，
 * 「面板显示很好」与「测试说有问题」会长期打架。
 *
 * 这里**不做任何决策**，只回答「现在偏了多少」。朝向怎么算在
 * `CameraOrientation`，取哪个点看由 `CameraLookAhead` 决定。
 */

/** 一帧的朝向读数。向量是复用的，读取方需要保留就自己 copy。 */
export type OrientationReading = {
  position: Vector3;
  forward: Vector3;
  up: Vector3;
  right: Vector3;
};

const READING_TMP: OrientationReading = {
  position: new Vector3(),
  forward: new Vector3(),
  up: new Vector3(),
  right: new Vector3(),
};

/** 从位姿读出前 / 上 / 右三个正交方向（相机约定：-Z 为前）。 */
export function readOrientation(
  position: Vector3,
  quaternion: Quaternion,
  out: OrientationReading = READING_TMP,
): OrientationReading {
  out.position.copy(position);
  out.forward = forwardOf(quaternion, out.forward);
  out.up.set(0, 1, 0).applyQuaternion(quaternion).normalize();
  out.right = rightOf(quaternion, out.right);
  return out;
}

/**
 * 视线与「指向某点」的方向之间的夹角（弧度）。
 *
 * 这就是观感上「镜头有没有看向那里」的直接量化：0 表示正对着。
 */
export function angleToTarget(forward: Vector3, position: Vector3, target: Vector3): number {
  const toTarget = new Vector3().subVectors(target, position);
  const length = toTarget.length();
  if (length < 1e-9) return 0;
  const cosine = forward.dot(toTarget.divideScalar(length));
  return Math.acos(Math.min(1, Math.max(-1, cosine)));
}

/** 两个单位方向之间的夹角（弧度）。 */
export function angleBetweenDirections(a: Vector3, b: Vector3): number {
  const cosine = a.dot(b);
  return Math.acos(Math.min(1, Math.max(-1, cosine)));
}

/**
 * 航向误差：视线与本段**前进方向**的夹角（弧度）。
 *
 * `travelDirection` 必须是「这一段实际往前走的方向」——反向行程要用 `-tangent`，
 * 否则会得到 180° 的假误差。
 *
 * 为什么用切向而不是「某个前视点」：伴轨偏移让镜头横向贴着轨道飞（中段实测
 * 横移 2.6 个世界单位）。这时「平行于轨道前看」完全正常，而「盯着轨道上某一点」
 * 反而会得到 12°～14° 的假偏差——那是量测口径的问题，不是运镜的问题。
 */
export function headingError(forward: Vector3, travelDirection: Vector3): number {
  return angleBetweenDirections(forward, travelDirection);
}

/**
 * 视线与本帧**自身位移方向**的夹角（弧度）。
 *
 * 完全从渲染出来的位姿反推：相邻两帧的位置差就是「实际往哪走」。
 * 它比切向更朴素——不需要相信任何几何元数据，因此可以独立校验切向本身。
 */
export function velocityFollowError(
  forward: Vector3,
  previousPosition: Vector3,
  position: Vector3,
): number | null {
  const velocity = new Vector3().subVectors(position, previousPosition);
  if (velocity.lengthSq() < 1e-12) return null;
  return angleBetweenDirections(forward, velocity.normalize());
}

/**
 * 方向跟随误差：在若干**候选前视点**上取最小夹角。
 *
 * 保留给 Camera Lab：面板上「视线偏差角」量的是「镜头与它声称在看的目标」的差，
 * 用来观察阻尼收敛与转向滞后。**门禁不用它**——它依赖目标怎么选，
 * 作为正确性判据会把调参结果当成行为正确性。
 */
export function lookAheadError(
  forward: Vector3,
  position: Vector3,
  candidates: readonly Vector3[],
): number {
  let best = Math.PI;
  for (const candidate of candidates) {
    const error = angleToTarget(forward, position, candidate);
    if (error < best) best = error;
  }
  return best;
}

/** 两帧之间转过的角度（弧度，非负）。 */
export function rotationBetween(a: Quaternion, b: Quaternion): number {
  return a.angleTo(b);
}

/**
 * 角速度（弧度 / 秒）。
 *
 * `dt` 为 0 时返回 null 而不是 0：没走时间就没有速度，报 0 会把
 * 「两个不同朝向」说成「没动」，是一种伪造。
 */
export function angularSpeed(a: Quaternion, b: Quaternion, dt: number): number | null {
  if (!(dt > 1e-9)) return null;
  return rotationBetween(a, b) / dt;
}

/**
 * 有符号偏航角速度（弧度 / 秒，绕世界 Y 轴，右手系）。
 *
 * 只用于「左右转向是否发生」这类判据：正值表示向左（逆时针俯视），
 * 负值表示向右。视线接近竖直时水平分量退化，返回 null —— 那种航段上
 * 「偏航」本身没有意义，硬算会得到噪声。
 */
export function signedYawRate(
  previousForward: Vector3,
  forward: Vector3,
  dt: number,
): number | null {
  if (!(dt > 1e-9)) return null;
  if (Math.hypot(previousForward.x, previousForward.z) < 0.15) return null;
  if (Math.hypot(forward.x, forward.z) < 0.15) return null;

  const crossY = previousForward.z * forward.x - previousForward.x * forward.z;
  const dot = previousForward.x * forward.x + previousForward.z * forward.z;
  return Math.atan2(crossY, dot) / dt;
}

export type RollProbe = {
  /**
   * 本帧绕视轴的**扭转角增量**（弧度）。
   *
   * 做法：用最小弧把上一帧的参考「上」搬到当前视线方向上，再与摄像机真实的
   * 「上」比较。差值就是「镜头绕自己的视轴转了多少」——也就是滚转。
   *
   * 为什么不直接和世界向上比：星体分布覆盖很大的垂直区间，个别航段的视线
   * 会掠过近天顶 / 近天底，那时「世界向上」在视轴上几乎没有投影，
   * 这个比较会把正常运镜读成剧烈滚转。最小弧搬运对视线方向不挑剔，
   * 近极点同样有定义。
   */
  measure(forward: Vector3, up: Vector3): number;
  reset(): void;
};

const ROLL_AXIS = new Vector3();
const ROLL_ROTATION = new Quaternion();
const ROLL_TRANSPORTED = new Vector3();

/**
 * 建立滚转探针。
 *
 * 第一帧没有「上一帧」，返回 0 并记录初始帧——这是有意的：
 * 任何朝向都允许作为起点，滚转要看的是**变化**。
 */
export function createRollProbe(): RollProbe {
  const referenceForward = new Vector3();
  const referenceUp = new Vector3();
  let primed = false;

  return {
    reset() {
      primed = false;
    },
    measure(forward: Vector3, up: Vector3): number {
      if (!primed) {
        referenceForward.copy(forward).normalize();
        referenceUp.copy(up).normalize();
        primed = true;
        return 0;
      }

      // 参考上方向跟着视线走：只做最小弧旋转，不引入额外的滚转。
      ROLL_AXIS.crossVectors(referenceForward, forward);
      const axisLength = ROLL_AXIS.length();
      ROLL_TRANSPORTED.copy(referenceUp);

      if (axisLength > 1e-9) {
        ROLL_AXIS.divideScalar(axisLength);
        const angle = Math.acos(Math.min(1, Math.max(-1, referenceForward.dot(forward))));
        ROLL_ROTATION.setFromAxisAngle(ROLL_AXIS, angle);
        ROLL_TRANSPORTED.applyQuaternion(ROLL_ROTATION);
      }

      // 把搬运后的参考上方向与真实上方向都投到「垂直于当前视线」的平面上，
      // 再量它们之间的夹角 —— 这个夹角就是纯粹的绕视轴扭转。
      const reference = ROLL_TRANSPORTED.clone().addScaledVector(forward, -ROLL_TRANSPORTED.dot(forward));
      const actual = up.clone().addScaledVector(forward, -up.dot(forward));

      referenceForward.copy(forward).normalize();
      referenceUp.copy(up).normalize();

      const referenceLength = reference.length();
      const actualLength = actual.length();
      if (referenceLength < 1e-6 || actualLength < 1e-6) return 0;

      reference.divideScalar(referenceLength);
      actual.divideScalar(actualLength);

      const cross = new Vector3().crossVectors(reference, actual);
      const sine = cross.dot(forward);
      const cosine = reference.dot(actual);
      return Math.atan2(sine, cosine);
    },
  };
}

/**
 * 视线与水平面的夹角（弧度，正值为俯视）。
 * 近极点判断用得上：|pitch| 接近 π/2 时「世界向上」不可靠。
 */
export function pitchOf(forward: Vector3): number {
  const horizontal = Math.hypot(forward.x, forward.z);
  return Math.atan2(-forward.y, horizontal);
}

/** 世界向上在该视线方向上的可用程度（0 = 完全退化）。 */
export function upStability(forward: Vector3): number {
  return Math.abs(WORLD_UP.dot(forward));
}
