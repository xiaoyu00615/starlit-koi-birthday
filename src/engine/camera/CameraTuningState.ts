import {
  CAMERA_TUNING,
  CAMERA_TUNING_BOUNDS,
  readTuningNumber,
  type CameraTuning,
} from './CameraConfig';

/**
 * 配置读取契约：`desired / pending / effective`（CAMERA-03-A / A09，遗留 V-03）。
 *
 * ## 为什么要分成三档
 *
 * 摄像机参数不是「一个当前值」。同一个时刻可以有三份不同的数在起作用：
 *
 * | 档 | 是什么 | 谁写 | 什么时候变 |
 * | --- | --- | --- | --- |
 * | `desired` | 用户最后一次请求的参数 | `setCameraTuning` | 每次拖动滑杆 |
 * | `effective` | **本段**真正使用的那份 | `travelOrbit` 抓的快照 | 每次起飞 |
 * | `pending` | `desired ≠ effective` | 由两者推出 | 改参数之后、下一次起飞之前 |
 *
 * 关键事实：**起飞之后改参数，本段的时长、融合窗口与终点构图不会重算**
 * （重算等于在飞行中改终点，那就是一次瞬移）。所以「本帧读到的参数」与
 * 「本段计划用的参数」在飞行中改参数之后必然不同。
 *
 * 把三者混成一个 `tuning` 会同时产生两种错误结论：
 * - 「改了参数却没生效」——其实生效了，只是要等下一段；
 * - 「参数自己变了」——其实是把下一次请求读成了本段的值。
 *
 * 这正是 V-03 的形状：`getOrbitSnapshot().tuning` 早期直接报 `CAMERA_TUNING`
 * 常量，于是 Camera Lab 改完参数后面板仍显示默认值，看起来像「没生效」。
 *
 * ## 为什么绑「对象身份」
 *
 * `CameraMotion` 在起飞时抓的是 tuning **引用**（不拷贝），事后没法从引用反查
 * 「这是第几版」。所以用一个 `WeakMap<CameraTuning, number>` 把对象身份与版本号
 * 绑起来：装载时登记，读取时反查。`withTuningNumber` 每次都产出新对象，
 * 因此身份与版本一一对应，不会串。
 *
 * ## 本阶段的范围
 *
 * 只建立**读取**契约与观测接口。参数冻结策略、过渡动画、Camera Lab UI 重构
 * 留给后续阶段（PRE §6.2 的顺序是「先有唯一真值来源，再谈冻结策略」）。
 */

/** 一份参数的扁平读数（键顺序由 `CAMERA_TUNING_BOUNDS` 决定，逐次可复现）。 */
export type TuningValues = Record<string, number>;

export type TuningSnapshot = {
  revision: number;
  values: TuningValues;
};

export type TuningState = {
  desired: TuningSnapshot;
  effective: TuningSnapshot & { generation: number };
  /** `desired` 与 `effective` 不是同一版：新参数要等下一次起飞才生效。 */
  pending: boolean;
};

/** 起飞时抓的那份快照（与 `CameraMotion.planSnapshot` 同形）。 */
export type PlannedTuning = { tuning: CameraTuning; generation: number };

/** 把一份 tuning 读成扁平键值；只读，不参与任何求解。 */
export function readTuningValues(tuning: CameraTuning): TuningValues {
  const values: TuningValues = {};
  for (const bound of CAMERA_TUNING_BOUNDS) {
    values[bound.key] = readTuningNumber(tuning, bound.key);
  }
  return values;
}

/** 参数版本登记表：对象身份 → 装载时的版本号。 */
export class TuningTracker {
  private readonly revisions = new WeakMap<CameraTuning, number>();
  private installed: CameraTuning;
  private revision: number;

  constructor(initial: CameraTuning = CAMERA_TUNING) {
    this.installed = initial;
    this.revision = 0;
    this.revisions.set(initial, 0);
  }

  /** 当前位置的请求版本号（只增不减）。 */
  get desiredRevision(): number {
    return this.revision;
  }

  /** 当前请求的参数对象。 */
  get desiredTuning(): CameraTuning {
    return this.installed;
  }

  /**
   * 装载一份新参数，返回它的版本号。
   *
   * 同一份对象重复装载也算新版本：调用方「又请求了一次」是事实，
   * 隐藏它会让 `pending` 判断不出来。
   */
  install(tuning: CameraTuning): number {
    this.installed = tuning;
    this.revision += 1;
    this.revisions.set(tuning, this.revision);
    return this.revision;
  }

  desired(): TuningSnapshot {
    return { revision: this.revision, values: readTuningValues(this.installed) };
  }

  /**
   * 本段生效的那份。
   *
   * `planned.generation === 0` 表示「还没有起飞过」——此时没有本段，
   * 如实退化为请求值，而不是伪造成「有一段生效配置」。
   */
  effective(planned: PlannedTuning): TuningSnapshot & { generation: number } {
    return {
      revision: this.revisions.get(planned.tuning) ?? this.revision,
      values: readTuningValues(planned.tuning),
      generation: planned.generation,
    };
  }

  state(planned: PlannedTuning): TuningState {
    const desired = this.desired();
    const effective = this.effective(planned);
    return {
      desired,
      effective,
      pending: effective.generation > 0 && effective.revision !== desired.revision,
    };
  }
}
