import { CAMERA_TUNING } from '../../src/engine/camera/CameraConfig';

/**
 * 位姿序列的**确定性指纹**（B：量测接线不得改变运动行为）。
 *
 * 为什么不用 `node:crypto`：测试跑在浏览器 lib 的 program 里（`tsconfig.json`
 * 的 `types` 只有 `vite/client`），引 Node 内置模块会让 `tsc` 直接报错。
 * 这里的 FNV-1a 只是一把**指纹尺**，不承担密码学职责：它的用途是「同一段
 * 飞行在两次构建里是否逐位相同」，碰撞概率对本用途无意义。
 *
 * 量化到 `toExponential(17)`：双精度能表示的全部十进制位，不做任何舍入。
 */
export function fnv1a(text: string): string {
  let hash = 0x811c9dc5;

  for (let index = 0; index < text.length; index += 1) {
    hash ^= text.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }

  return hash.toString(16).padStart(8, '0');
}

/** 把一串双精度数折成指纹；`-0` 与 `0` 视为同一个值（它们位姿相同）。 */
export function signature(values: readonly number[]): string {
  const text = values
    .map((value) => (Object.is(value, -0) ? '0' : value.toExponential(17)))
    .join(',');
  return fnv1a(text);
}

/** 本仓库相机默认参数的指纹：证据要能证明「跑的是哪一套配置」。 */
export const TUNING_SIGNATURE = signature([
  CAMERA_TUNING.minDuration,
  CAMERA_TUNING.maxDuration,
  CAMERA_TUNING.cruiseSpeed,
  CAMERA_TUNING.maxMeanSpeed,
  CAMERA_TUNING.arrivalDistance,
  CAMERA_TUNING.arrivalRise,
  CAMERA_TUNING.orientation.maxTurnRate,
  CAMERA_TUNING.orientation.damping,
  CAMERA_TUNING.companion.edge,
  CAMERA_TUNING.companion.midPullBack,
  CAMERA_TUNING.companion.midRise,
  CAMERA_TUNING.companion.midLateral,
]);
