/**
 * G12 新摄影机核心的运动学上限（设计值）。
 *
 * 数值依据见 `docs/engine/CAMERA-SMOOTHNESS.md`（丝滑规则 R1–R14）：
 * 规则值是交付量测硬上限，设计值在其内留余量。2026-12-29 原型量测后
 * 设计切向加速度/jerk 由初版 4.8/12 提到 6.0/15：初版 42 组时长中位
 * 8.49s 超 R14 护栏（≤7.74s）；新设计值下中位 7.65s，且向量合成由
 * 动态预算守住（切向与侧向不同时取满，见 profile.ts）：
 * - 加速度向量设计上限 6.3u/s²（规则 R2 ≤7.0）；
 * - jerk 向量设计上限 16.5u/s³（规则 R3 ≤22），切向 jerk 按侧向
 *   jerk 估计动态扣减；
 * - G11 平滑诊断加速度中位 9.7/max 23.6u/s²、jerk 中位 3670u/s³，
 *   新设计仍低一个量级以上。最终以真机 A/B 校准（实验值）。
 */
export type CameraCoreLimits = {
  /** 巡航速度上限（u/s）。 */
  cruiseSpeed: number;
  /** 切向加速度上限（u/s²）。 */
  maxAccel: number;
  /** 切向 jerk 上限（u/s³）；加速度爬升时间 = maxAccel/maxJerk。 */
  maxJerk: number;
  /** 侧向加速度上限（u/s²）：曲率限速 v ≤ √(aLat/κ)。 */
  maxLateralAccel: number;
  /** 加速度向量设计上限（u/s²）：切向预算按侧向占用动态扣减。 */
  maxAccelVector: number;
  /** jerk 向量设计上限（u/s³）：切向 jerk 预算按侧向 jerk 动态扣减。 */
  maxJerkVector: number;
  /** 切向转角率上限（rad/s）：v·κ 不超过它，弯道不甩。 */
  maxTangentRate: number;
  /** 角速度上限（rad/s）。 */
  maxAngularSpeed: number;
  /** 角加速度上限（rad/s²）。 */
  maxAngularAccel: number;
  /** 角 jerk 上限（rad/s³）；角加速度爬升时间 = α/J。 */
  maxAngularJerk: number;
};

export const CAMERA_CORE_LIMITS: CameraCoreLimits = {
  cruiseSpeed: 17.5,
  maxAccel: 6.6,
  maxJerk: 16,
  maxLateralAccel: 4.9,
  maxAccelVector: 6.6,
  maxJerkVector: 17,
  maxTangentRate: 0.75,
  maxAngularSpeed: 0.8, // ≈46°/s
  maxAngularAccel: 0.6, // ≈34°/s²
  maxAngularJerk: 2.0, // ≈115°/s³
};

/**
 * 时间拉伸：把全部上限按时间尺度 k 缩放（时长约 ×k）。
 * 速度 /k、加速度 /k²、jerk /k³，角量同理。
 * 观察方向装不进速度剖面时长时，用它整体放慢而不是末端补转。
 */
export function scaleLimits(limits: CameraCoreLimits, k: number): CameraCoreLimits {
  return {
    cruiseSpeed: limits.cruiseSpeed / k,
    maxAccel: limits.maxAccel / (k * k),
    maxJerk: limits.maxJerk / (k * k * k),
    maxLateralAccel: limits.maxLateralAccel / (k * k),
    maxAccelVector: limits.maxAccelVector / (k * k),
    maxJerkVector: limits.maxJerkVector / (k * k * k),
    maxTangentRate: limits.maxTangentRate / k,
    maxAngularSpeed: limits.maxAngularSpeed / k,
    maxAngularAccel: limits.maxAngularAccel / (k * k),
    maxAngularJerk: limits.maxAngularJerk / (k * k * k),
  };
}

/**
 * jerk 受限 S 曲线从速度 v（加速度为 0）减速到静止的距离。
 * 七段剖面的减速半程：T_dec = v/A + A/J（v ≥ A²/J 时），
 * 距离 = v·T_dec/2；未达加速度上限时 T_dec = 2√(v/J)。
 */
export function stoppingDistance(speed: number, limits: CameraCoreLimits): number {
  const v = Math.abs(speed);
  if (v < 1e-9) return 0;
  const { maxAccel: a, maxJerk: j } = limits;
  const tDec = v >= (a * a) / j ? v / a + a / j : 2 * Math.sqrt(v / j);
  return (v * tDec) / 2;
}

/**
 * G13 距离缩放上限（2026-12-29 用户真机反馈：「距离近就时间短，
 * 距离远可以慢一些」；近距离「等一会再冲刺」不对）。
 *
 * G12 量测：最近航段弧长约 20u 却要约 5s，峰值速度约 8.2u/s、
 * 峰值/均值比约 2.05——加速爬升与减速占满全程，体感先等后冲。
 * G13 按路线长度缩放：短航段巡航上限更低（不冲刺），但切向
 * 加速度/jerk 上限更高（剖面更扁、更早进入巡航、总时长更短）；
 * 长航段回到 G12 设计值（远可以慢）。缩放是长度的单调函数，
 * 时长随距离单调变化的构造前提。短航段加速度向量可能略超
 * R2 规则值 7.0，如实量测报告（用户优先级：近短时、不等待）。
 */
export function g13LimitsForLength(routeLength: number): CameraCoreLimits {
  const length = Math.max(0, routeLength);
  const clamp = (value: number, low: number, high: number) =>
    Math.min(high, Math.max(low, value));
  // 短程因子：20u→1，60u→0，线性过渡。
  const shortness = clamp((60 - length) / 40, 0, 1);
  return {
    ...CAMERA_CORE_LIMITS,
    cruiseSpeed: clamp(6.8 + length * 0.145, 7.6, CAMERA_CORE_LIMITS.cruiseSpeed),
    maxAccel: CAMERA_CORE_LIMITS.maxAccel + 1.2 * shortness,
    maxJerk: CAMERA_CORE_LIMITS.maxJerk + 9 * shortness,
    maxAccelVector: CAMERA_CORE_LIMITS.maxAccelVector + 1.2 * shortness,
    maxJerkVector: CAMERA_CORE_LIMITS.maxJerkVector + 8 * shortness,
    maxLateralAccel: CAMERA_CORE_LIMITS.maxLateralAccel + 0.4 * shortness,
  };
}

/**
 * G14 出发即动上限（2026-12-29 用户真机反馈：「很多次停了很久
 * 才开始移动」）。G13 量测：首 0.5s 位移中位 0.36u、速度 <1u/s
 * 持续 0.34–0.53s、首秒转角中位 0.93°——剖面本身没停，但画面
 * 近乎静止约 0.7–1s，体感就是长停顿。G14 在 G13 距离缩放之上
 * 提高切向 jerk/加速度预算（加速度爬升时间 A/J 由 0.41s 缩到
 * 约 0.28s），出发更早形成可见位移；巡航上限不变（不冲刺），
 * 首帧速度仍为 0（无阶跃）。代价：向量 jerk/加速度峰值进一步
 * 超 R2/R3 规则值，如实量测报告——用户优先级明确取「点击后
 * 迅速但平滑开始移动」，规则值待真机校准后修订，不暗改判据。
 */
export function g14LimitsForLength(routeLength: number): CameraCoreLimits {
  const base = g13LimitsForLength(routeLength);
  return {
    ...base,
    maxAccel: base.maxAccel + 0.9,
    maxJerk: base.maxJerk + 11,
    maxAccelVector: base.maxAccelVector + 0.9,
    maxJerkVector: base.maxJerkVector + 10,
  };
}

/** 丝滑规则的交付量测硬上限（docs/engine/CAMERA-SMOOTHNESS.md R1–R7）。 */
export const SMOOTHNESS_RULES = {
  maxSpeed: 18,
  maxAccelVector: 7.0,
  maxJerkVector: 22,
  maxAngularSpeedDeg: 52,
  maxAngularAccelDeg: 40,
  maxAngularJerkDeg: 160,
  maxPitchRateDeg: 30,
} as const;

/**
 * G16 八字回程上限：在 G14 出发即动之上提高切向转角率上限。
 * 交叉帽曲率 κ≈0.42/u（Rmin≈2.4u，横向位移 2δ 的几何上限），
 * G14 的 maxTangentRate=0.75 使帽内速度被压到 ≤1.8u/s、帽段
 * 近似等待；提到 1.05（切向转角率 ≈60°/s，观察角速度仍 ≤40°/s 实测）后帽内 ≈2.6u/s。
 * 观察方向角速度仍由 maxAngularSpeed=0.8rad/s（46°/s）与
 * profile 方向场约束，交付峰值角速度逐航段量测（规则 R4
 * ≤52°/s），超标如实报告、不暗改判据。
 */
export function g16LimitsForLength(routeLength: number): CameraCoreLimits {
  return {
    ...g14LimitsForLength(routeLength),
    maxTangentRate: 1.05,
  };
}

/**
 * G17 贝塞尔变速上限：在 G16 之上放宽巡航上限，让节点段贝塞尔
 * 峰值（由加速度预算反解，见 bezier.ts）不被距离缩放巡航
 * 提前削平——峰值/均速对比正是穿梭感来源。曲率/切向转角率/
 * 侧向 jerk 限速不变，弯道与交叉帽仍自动减速；峰值速度仍
 * 远低于丝滑规则 R1（18u/s）。加速度/jerk 预算沿用 G14
 * 出发即动口径，超 R2/R3 如实量测、不暗改判据。
 */
export function g17LimitsForLength(routeLength: number): CameraCoreLimits {
  const base = g16LimitsForLength(routeLength);
  return {
    ...base,
    cruiseSpeed: CAMERA_CORE_LIMITS.cruiseSpeed,
    // 大角度图案弯道曲率更高（脊线 Rmin 约 6.5u vs G15 约
    // 20u）：侧向加速度预算与切向转角率适度提高，弯中不至于
    // 爬行、banking 有量可感；观察角速度仍由方向场上限约束
    // 并逐航段量测（R4 ≤52°/s），超标如实报告。
    maxLateralAccel: base.maxLateralAccel + 0.9,
    maxTangentRate: 1.2,
    // 大角度图案相邻停靠视线夹角显著变大（转角中位约 59°
    // vs G15 约 25°）：角量预算同步提高，否则观察方向装不进
    // 航段时长、整体时间拉伸把速度感拖没。交付峰值角速度
    // 逐航段量测对 R4（52°/s），超标如实报告。
    maxAngularSpeed: 0.95,
    maxAngularAccel: 0.92,
    maxAngularJerk: 3.1,
  };
}

/**
 * G18 关键逻辑修复上限：在 G17 之上为路线前视观察与星旋
 * 恒定转弯调整。星旋脊线 Rmin 默认种子 9.7u、每段航向转约 44°，
 * 前视方向随路线前方点转动，角速度需求高于 G17 直达转头；
 * 角量预算适度提高（交付峰值对 R4 52°/s 逐航段量测、超标
 * 如实报告），切向转角率收紧到 0.95（弯中速度更克制，前视方向
 * 不甩），巡航 14 补长航段。前视模式不做时间拉伸（拉伸实测
 * 把相邻反向拖到 12–18s），正是用户否决的等待感。
 */
export function g18LimitsForLength(routeLength: number): CameraCoreLimits {
  const base = g17LimitsForLength(routeLength);
  return {
    ...base,
    cruiseSpeed: 14,
    maxTangentRate: 0.95,
    maxAngularSpeed: 1.25,
    maxAngularAccel: 1.15,
    maxAngularJerk: 3.8,
  };
}
