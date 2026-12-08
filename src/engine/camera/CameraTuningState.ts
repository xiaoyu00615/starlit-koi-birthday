import {
  CAMERA_TUNING,
  CAMERA_TUNING_BOUNDS,
  freezeTuning,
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
 * ## 为什么绑「对象身份」——以及 B00-4 修掉的那个坑
 *
 * `CameraMotion` 在起飞时抓的是 tuning **引用**，事后没法从引用反查
 * 「这是第几版」。所以用一个 `WeakMap<CameraTuning, number>` 把对象身份与版本号
 * 绑起来：装载时登记，读取时反查。
 *
 * ⚠️ A 阶段这里是**直接登记调用方给的对象**，于是有一条真实的串号路径：
 * 同一份对象被装载两次（例如 Camera Lab 先 `install(a)`、再拖一下滑块装回
 * 同一个被就地修改的 `a`），后一次会把前一次的版本号**覆盖**掉；而当时
 * 正在飞的那一段抓的正是同一个对象 ⇒ 它的 `effective` 版本号会凭空变成新版，
 * 「本段是哪一版」这件事再也答不对。
 *
 * B00-4 的修法不是「不许重复装载」，而是**每装载一次都冻结出一份新拷贝**：
 * - 拷贝 → 版本号一一对应，重复装载得到的是两个不同身份、两个不同版本；
 * - 冻结 → 外部继续改原对象也污染不到已装载的那份（B-03 的几何侧）；
 * - 于是「版本号」与「值」永远是同一件事的两面。
 *
 * ## 本阶段的范围
 *
 * 只建立**读取**契约与观测接口。过渡动画与 Camera Lab UI 重构留给后续阶段。
 * 参数**冻结策略**（哪些参数该在什么时候生效）属于 B02；这里只保证
 * 「一份快照就是一组不可变的值 + 一个版本号」。
 */

/** 一份参数的扁平读数（键顺序由 `CAMERA_TUNING_BOUNDS` 决定，逐次可复现）。 */
export type TuningValues = Record<string, number>;

export type TuningSnapshot = {
  revision: number;
  values: TuningValues;
};

export type TuningState = {
  desired: TuningSnapshot;
  /**
   * **本段计划时使用的那份**（与 `effective` 同源，别名只为让三档口径可读）。
   *
   * `planned` 是「起飞那一刻确定下来的值」，`effective` 是「此刻仍然在生效的
   * 那份」——在正确的冻结策略下两者恒等，`generation` 为 0 时都没有意义。
   */
  planned: TuningSnapshot & { generation: number };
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
   * 每次装载都**深冻结一份拷贝**：同一份对象重复装载会得到两个不同身份、
   * 两个不同版本（见模块注释里的 B00-4 串号路径）。调用方随后改自己的对象
   * 不会影响已经装载的这一份。
   */
  install(tuning: CameraTuning): number {
    const frozen = freezeTuning(tuning);
    this.installed = frozen;
    this.revision += 1;
    this.revisions.set(frozen, this.revision);
    return this.revision;
  }

  /**
   * 把任意一份 tuning 登记成「本段计划用的那份」，返回版本号。
   *
   * 只有在**不经过 `install`** 的快照上才需要它：例如测试直接构造一份
   * tuning 交给 `CameraMotion`，却仍想让 `effective` 报出正确版本。
   * 生产路径不走这里——生产是 `install` 之后再分发冻结拷贝。
   */
  register(tuning: CameraTuning): number {
    const existing = this.revisions.get(tuning);
    if (existing !== undefined) return existing;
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
      planned: effective,
      effective,
      pending: effective.generation > 0 && effective.revision !== desired.revision,
    };
  }
}
