import type { Vec3Tuple } from '../math/vector';

/**
 * 摄像机参数。
 * 只在这里调数值：镜头高度、停留距离、速度区间、轨道采样精度。
 */
export type CameraTuning = {
  /** 垂直视场角（度）。55° 在 16:9 下接近人眼舒适区。 */
  fov: number;
  near: number;
  far: number;
  /** 抵达节点时，镜头停在节点前方多远（沿轨道切向后撤）。 */
  arrivalDistance: number;
  /** 停留点相对节点抬升的高度，避免正对中心显得呆板。 */
  arrivalRise: number;
  /** 单段飞行时长上下限（秒）。 */
  minDuration: number;
  maxDuration: number;
  /** 巡航速度（世界单位 / 秒），决定时长。 */
  cruiseSpeed: number;
  /**
   * 最大**平均**速度（世界单位 / 秒）：跨整条轨道的大跳不能一秒钟飞完，
   * 用 `length / maxMeanSpeed` 反算时长下限。
   *
   * 注意这不是瞬时速度上限。位移进度用 `easeInOutCubic`，其导数峰值是 3
   * （见 `EASE_IN_OUT_CUBIC_PEAK_RATE`），所以**瞬时峰值速度的解析上界
   * 是 `maxMeanSpeed × 3`**。字段名带 `Mean` 就是为了不再被读成瞬时值；
   * 需要瞬时上界时用 `instantaneousSpeedLimit()`，需要单段平均值时用
   * `legMeanSpeed()`（都在 `engine/orbit/OrbitPlan`）。
   */
  maxMeanSpeed: number;
  /** 曲线采样精度，影响 getPointAt 的等弧长精度。 */
  arcLengthDivisions: number;
  /** 桌面端视线偏移：让星体偏离正中，给左侧文字留位置。 */
  desktopLookOffset: Vec3Tuple;
  /** 竖屏视线偏移：星体上移，给底部面板留位置。 */
  portraitLookOffset: Vec3Tuple;
};

export const CAMERA_TUNING: CameraTuning = {
  fov: 55,
  near: 0.1,
  far: 2400,
  arrivalDistance: 7.2,
  arrivalRise: 0.85,
  minDuration: 1.5,
  maxDuration: 3.4,
  cruiseSpeed: 11.5,
  maxMeanSpeed: 42,
  arcLengthDivisions: 320,
  desktopLookOffset: [-1.35, -0.28, 0],
  portraitLookOffset: [0, -0.95, 0],
};
