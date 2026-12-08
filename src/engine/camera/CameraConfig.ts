import type { Vec3Tuple } from '../math/vector';

/** 伴轨偏移：镜头相对金轨的横向 / 抬升 / 后撤。 */
export type CompanionTuning = {
  /** 段中段沿切向的后撤。 */
  midPullBack: number;
  /** 段中段的抬升。 */
  midRise: number;
  /** 段中段的横向偏移（世界单位）。 */
  midLateral: number;
  /** 端点收拢区间占整段的比例。 */
  edge: number;
};

/**
 * 动态前视参数。
 *
 * 全部按**世界距离**表达，不按「整段百分比」：百分比前视在长段上会看到很远处，
 * 在短段上几乎贴在眼前，同一个参数在两种航段上得到两种运镜，调不出稳定观感。
 */
export type LookAheadTuning = {
  /** 基础前视距离（世界单位）。 */
  base: number;
  /** 速度对前视距离的增益（秒）：飞得快就看得更远，提前量随之变大。 */
  speedGain: number;
  /** 前视距离下限。 */
  min: number;
  /** 前视距离上限。 */
  max: number;
  /**
   * 弦角上限（弧度）：视线方向与瞬时切向之间允许的最大提前量。
   *
   * 前视距离决定「看多远」，这个值决定「看多远之后还允许有多斜」。
   * 急弯上前视点再远就变成「斜着看」，而且需要的角速度会超过上限。
   */
  maxChord: number;
};

/**
 * 朝向求解参数。
 *
 * `maxTurnRate` 与 `damping` 一起决定「转头有多快、有多稳」：
 * - `maxTurnRate` 是硬上界，任何一帧都不许超过它；
 * - `damping` 是软收敛速度，让实际朝向以指数方式追向理想朝向。
 */
export type OrientationTuning = {
  /** 最大角速度（弧度 / 秒）。1.66 rad/s ≈ 95°/s。 */
  maxTurnRate: number;
  /** 阻尼系数（1/s）。越大越紧跟，越小越飘。 */
  damping: number;
  /** 出发融合窗口上下限（秒）：从当前真实视角转到航向所需的时间。 */
  introMin: number;
  introMax: number;
  /** 抵达融合窗口上下限（秒）：从航向转到目标星体构图所需的时间。 */
  outroMin: number;
  outroMax: number;
  /** 出发与抵达融合之间至少保留的巡航时间（秒）。 */
  minCruise: number;
};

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
  /**
   * 曲率自适应速度的增益（M01-CAMERA-02 方案 A）。**默认 0 = 关闭。**
   *
   * 时间密度 `w(s) = 1 + gain · max(0, 需求角速度 / 上限 − 1)`：
   * 只在「按巡航速度走、镜头一定跟不上」的地方多花时间。
   *
   * 4.5 是实测最优（08 / 09 的巡航误差峰从 131.7° / 104.0° 压到
   * 25.4° / 20.3°，均值 13.8° / 11.3°，超 40° 持续 0）。
   *
   * **为什么默认关着**：打开后整段时长会变长（直道保持原速、只有急弯降速），
   * 七个正向航段里有两条会越过既有的峰速判据（50 单位/秒）——
   * 这不是缺陷，是「不加速直道」的必然后果：时间不从直道挤，就只能整段变长，
   * 而 1.5 秒的短段被时长上限挡着，装不下急弯降速的时间。
   * 详见 `docs/reports/M01-CAMERA-02.md`：该值需要按航段类型分别决策，
   * 属于观感取舍，不应当由实现单方面改掉全局默认。
   */
  speedShaping: number;
  /** 曲线采样精度，影响 getPointAt 的等弧长精度。 */
  arcLengthDivisions: number;
  /** 桌面端视线偏移：让星体偏离正中，给左侧文字留位置。 */
  desktopLookOffset: Vec3Tuple;
  /** 竖屏视线偏移：星体上移，给底部面板留空间。 */
  portraitLookOffset: Vec3Tuple;
  companion: CompanionTuning;
  lookAhead: LookAheadTuning;
  orientation: OrientationTuning;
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
  speedShaping: 0,
  arcLengthDivisions: 320,
  desktopLookOffset: [-1.35, -0.28, 0],
  portraitLookOffset: [0, -0.95, 0],
  companion: {
    midPullBack: 2.2,
    midRise: 0.5,
    midLateral: 2.6,
    edge: 0.18,
  },
  lookAhead: {
    // 6.5 个世界单位约等于「一个停靠后撤距离」，即镜头看向下一段轨道的起点附近。
    base: 6.5,
    // 0.32 秒的提前量：巡航 11.5 单位/秒时约多出 3.7 个单位，
    // 弯道上刚好把「转过去才看见」提前成「转弯时已经看见」。
    speedGain: 0.32,
    min: 3.5,
    // 上限 16 ≈ 两个半停靠距离：再远就会在短段上看到别的航段去。
    max: 16,
    // 弦角上限 22°。急弯上「看向 13 个单位外」意味着视线要偏离瞬时切向 50°，
    // 而这条路在 0.3 秒内就转向了——需要的角速度超过上限，镜头只能滞后。
    // 22° 是「提前入弯看得出来、又不至于斜着看」的分界；实测把 S 形航段的
    // 前视误差峰值从 50.7° 压到 10° 量级。
    maxChord: 0.384,
  },
  orientation: {
    // 95°/s：180° 转身约 1.9 秒，与一记自然的「回头」同量级；
    // 逐帧角速度超过这个值时，转轴会显得生硬。
    maxTurnRate: 1.66,
    // 7/s 的指数收敛：约 0.14 秒走完 63% 的差值，肉眼是「顺着走」而不是「黏着走」。
    damping: 7,
    introMin: 0.28,
    // 1.9 秒只够转 120°（smoothstep 峰值是均值的 1.5 倍）。反向出发要转
    // 180°，就必须允许更长：宁可把航段延长 1 秒，也不要在末帧补那 60°。
    introMax: 3.4,
    outroMin: 0.32,
    outroMax: 2.6,
    minCruise: 0.55,
  },
};

/**
 * 参数的可调范围。
 *
 * Camera Lab 只允许在这个表内取值；导入 JSON 时逐字段按它校验，
 * 越界或类型不对一律拒绝，绝不把无效参数写进生产控制器。
 *
 * `rebuild: 'live'` 表示改了立刻生效；`'segment'` 表示涉及轨道几何重建，
 * 只影响**下一段**航段（否则拖动滑块的一瞬间镜头会瞬移）。
 */
export type CameraTuningBound = {
  key: string;
  label: string;
  unit: string;
  min: number;
  max: number;
  step: number;
  rebuild: 'live' | 'segment';
};

export const CAMERA_TUNING_BOUNDS: readonly CameraTuningBound[] = [
  { key: 'fov', label: '视场角', unit: '°', min: 35, max: 85, step: 1, rebuild: 'live' },
  { key: 'cruiseSpeed', label: '巡航速度', unit: 'u/s', min: 4, max: 30, step: 0.5, rebuild: 'segment' },
  { key: 'minDuration', label: '最短航段时长', unit: 's', min: 0.6, max: 4, step: 0.1, rebuild: 'segment' },
  { key: 'maxDuration', label: '最长航段时长', unit: 's', min: 1.5, max: 9, step: 0.1, rebuild: 'segment' },
  { key: 'arrivalDistance', label: '抵达停靠距离', unit: 'u', min: 3, max: 16, step: 0.1, rebuild: 'segment' },
  { key: 'arrivalRise', label: '抵达抬升', unit: 'u', min: 0, max: 3, step: 0.05, rebuild: 'segment' },
  { key: 'speedShaping', label: '急弯降速增益', unit: '×', min: 0, max: 8, step: 0.1, rebuild: 'segment' },
  // —— CAMERA-03-B / B02：运动规划类参数一律 `segment` ——
  //
  // 为什么不是 `live`：前视决定镜头看哪、进而决定需求角速度；伴轨决定位置；
  // `maxTurnRate` 定时长预算。三者只要在飞行中变，本段的计划就不再成立——
  // 要么几何跟着滑块漂（B-03），要么「计划」这个词失去意义。
  // 旧契约把这些键标成 `live`，实测也确实当帧生效；那是**被修掉的行为**，
  // 历史记录留在 `docs/reports/M01-CAMERA-03-B.md` §6，不放宽。
  { key: 'lookAhead.base', label: '前视距离', unit: 'u', min: 1, max: 24, step: 0.1, rebuild: 'segment' },
  { key: 'lookAhead.speedGain', label: '速度→前视增益', unit: 's', min: 0, max: 1.2, step: 0.01, rebuild: 'segment' },
  { key: 'lookAhead.min', label: '前视下限', unit: 'u', min: 0.5, max: 12, step: 0.1, rebuild: 'segment' },
  { key: 'lookAhead.max', label: '前视上限', unit: 'u', min: 4, max: 40, step: 0.5, rebuild: 'segment' },
  { key: 'lookAhead.maxChord', label: '前视弦角上限', unit: 'rad', min: 0.09, max: 0.87, step: 0.01, rebuild: 'segment' },
  { key: 'orientation.maxTurnRate', label: '最大角速度', unit: 'rad/s', min: 0.4, max: 4, step: 0.01, rebuild: 'segment' },
  { key: 'orientation.damping', label: '旋转阻尼', unit: '1/s', min: 0.5, max: 20, step: 0.1, rebuild: 'segment' },
  { key: 'companion.midPullBack', label: '伴轨后撤', unit: 'u', min: 0, max: 8, step: 0.1, rebuild: 'segment' },
  { key: 'companion.midRise', label: '伴轨高度', unit: 'u', min: 0, max: 4, step: 0.05, rebuild: 'segment' },
  { key: 'companion.midLateral', label: '伴轨横向距离', unit: 'u', min: 0, max: 8, step: 0.1, rebuild: 'segment' },
  { key: 'companion.edge', label: '端点收拢区间', unit: '比例', min: 0.05, max: 0.45, step: 0.01, rebuild: 'segment' },
];

/** 读一个点号路径上的数值（Camera Lab 与导入校验共用）。 */
export function readTuningNumber(tuning: CameraTuning, key: string): number {
  const parts = key.split('.');
  let current: unknown = tuning;
  for (const part of parts) {
    if (current === null || typeof current !== 'object') return Number.NaN;
    current = (current as Record<string, unknown>)[part];
  }
  return typeof current === 'number' ? current : Number.NaN;
}

/**
 * 深冻结一份参数，返回**拷贝**（CAMERA-03-B / B00-4）。
 *
 * ## 为什么拷贝而不只是 `Object.freeze`
 *
 * `Object.freeze` 是浅的：`companion` / `lookAhead` / `orientation` 三组与
 * `desktopLookOffset` 仍然可写。而伴轨偏移恰好是最常被 Camera Lab 拖动的
 * 一组——只要那一组还能被外部改，「本段生效的几何」就仍然是一个活引用。
 *
 * ## 为什么必须冻结而不是「小心点别改」
 *
 * 起飞时控制器抓的是**引用**，不是值。外部（Camera Lab 的滑块、测试里的
 * `withTuningNumber`）随后改原对象，飞行中的几何会跟着变——这就是 B-03：
 * 参数污染当前航段。有了冻结拷贝，「本段用什么」在起飞那一刻就物理确定。
 *
 * 注意：拷贝会丢掉「调用方对象身份」。所以装载顺序必须是
 * 「先 `install`（得到冻结拷贝）→ 再把拷贝发给控制器」，而不是反过来。
 */
export function freezeTuning(tuning: CameraTuning): CameraTuning {
  const companion: CompanionTuning = Object.freeze({ ...tuning.companion });
  const lookAhead: LookAheadTuning = Object.freeze({ ...tuning.lookAhead });
  const orientation: OrientationTuning = Object.freeze({ ...tuning.orientation });

  return Object.freeze({
    ...tuning,
    desktopLookOffset: Object.freeze([...tuning.desktopLookOffset]) as Vec3Tuple,
    portraitLookOffset: Object.freeze([...tuning.portraitLookOffset]) as Vec3Tuple,
    companion,
    lookAhead,
    orientation,
  });
}

/**
 * 写一个点号路径上的数值。
 *
 * 返回新对象（不改原对象），避免热路径上被就地改参数导致
 * 「这一帧用旧值、下一帧用新值」的半新半旧状态。
 */
export function withTuningNumber(tuning: CameraTuning, key: string, value: number): CameraTuning {
  const parts = key.split('.');
  if (parts.length === 1) {
    return { ...tuning, [key]: value } as CameraTuning;
  }
  const [group] = parts;
  if (group !== 'lookAhead' && group !== 'orientation' && group !== 'companion') {
    return tuning;
  }
  const nested = { ...tuning[group], [parts[1]!]: value };
  return { ...tuning, [group]: nested };
}
