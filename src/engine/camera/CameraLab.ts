import {
  CAMERA_TUNING,
  CAMERA_TUNING_BOUNDS,
  readTuningNumber,
  withTuningNumber,
  type CameraTuning,
} from './CameraConfig';

/**
 * Camera Lab 的参数管理：序列化、安全导入、恢复默认、变更清单。
 *
 * 这一层是**纯函数 + 无 IO**：不读 localStorage、不碰 DOM、不改全局参数。
 * 这么切的原因很实际——「安全导入」是这个工作台里唯一可能把生产参数改坏的
 * 入口（用户在文本框里粘一份脏 JSON），它必须能脱离浏览器被逐条断言。
 *
 * 三条硬规则：
 * 1. **未知字段一律拒绝**：拼错的键名不能被静默忽略，否则用户以为改生效了。
 * 2. **只接受有限数**：`NaN` / `Infinity` / 字符串 / `null` 全部拒绝并说明原因。
 * 3. **区间由 `CAMERA_TUNING_BOUNDS` 决定**，不在本文件另写一套上下界——
 *    滑块能拖到哪、导入允许到哪，必须是同一个数。
 */

export const CAMERA_LAB_STORAGE_KEY = 'memoria.camera-lab.tuning.v1';

export type LabRejection = {
  /** 被拒绝的字段（点号路径，或整份文本的标识）。 */
  field: string;
  /** 面向人的原因，直接显示在面板上。 */
  reason: string;
};

export type LabParseResult = {
  /** 校验后得到的参数。被拒绝的字段保留基准值。 */
  tuning: CameraTuning;
  /** 实际被接受的字段。 */
  applied: string[];
  /** 被拒绝的字段及原因。 */
  rejected: LabRejection[];
};

/** 只导出可调参数，且按 `CAMERA_TUNING_BOUNDS` 的顺序——导出物本身就是一份对照表。 */
export function serializeLabTuning(tuning: CameraTuning = CAMERA_TUNING): string {
  const flat: Record<string, number> = {};

  for (const bound of CAMERA_TUNING_BOUNDS) {
    const value = readTuningNumber(tuning, bound.key);
    if (Number.isFinite(value)) {
      flat[bound.key] = value;
    }
  }

  return `${JSON.stringify(flat, null, 2)}\n`;
}

/**
 * 安全导入：逐字段校验，能收的收、该拒的拒，绝不放宽到「整份替换」。
 *
 * 为什么不做「一份 JSON 直接覆盖 tuning」：`CameraTuning` 里除了可调参数还有
 * 视线偏移、近远裁剪面这类**不该被调**的字段。整份替换等于把面板变成了
 * 一个可以改任何东西的后门，而它只需要改 17 个数。
 */
export function parseLabTuning(text: string, base: CameraTuning = CAMERA_TUNING): LabParseResult {
  const applied: string[] = [];
  const rejected: LabRejection[] = [];
  let parsed: unknown;

  try {
    parsed = JSON.parse(text);
  } catch {
    return {
      tuning: base,
      applied,
      rejected: [{ field: 'JSON', reason: '不是合法的 JSON：解析失败' }],
    };
  }

  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return {
      tuning: base,
      applied,
      rejected: [{ field: 'JSON', reason: '顶层必须是对象（形如 {"fov": 55}）' }],
    };
  }

  const known = new Map(CAMERA_TUNING_BOUNDS.map((bound) => [bound.key, bound]));
  let tuning = base;

  for (const [key, raw] of Object.entries(parsed as Record<string, unknown>)) {
    const bound = known.get(key);

    if (!bound) {
      rejected.push({ field: key, reason: '未知字段：不在可调参数表里，已忽略' });
      continue;
    }

    if (typeof raw !== 'number' || !Number.isFinite(raw)) {
      rejected.push({ field: key, reason: '必须是有限数' });
      continue;
    }

    if (raw < bound.min || raw > bound.max) {
      rejected.push({
        field: key,
        reason: `超出范围 ${bound.min}～${bound.max}${bound.unit ? ` ${bound.unit}` : ''}`,
      });
      continue;
    }

    tuning = withTuningNumber(tuning, key, raw);
    applied.push(key);
  }

  return { tuning, applied, rejected };
}

/** 恢复默认：返回官方默认值本身，不是它的拷贝——调用方不得就地修改。 */
export function resetLabTuning(): CameraTuning {
  return CAMERA_TUNING;
}

/** 与默认值相比改过哪些字段（用来提示「哪些需要重新生成轨道计划才生效」）。 */
export function changedKeys(tuning: CameraTuning, base: CameraTuning = CAMERA_TUNING): string[] {
  return CAMERA_TUNING_BOUNDS.filter(
    (bound) => Math.abs(readTuningNumber(tuning, bound.key) - readTuningNumber(base, bound.key)) > 1e-9,
  ).map((bound) => bound.key);
}

/**
 * 改过、且需要**重建轨道计划**才生效的字段。
 *
 * 这些字段参与 `plan.stances` 的几何（停靠位 = 轨道点后撤 + 抬升），
 * 计划在舞台创建时生成一次，所以它们只能等下一次创建生效。
 * 面板必须把这件事说出来，而不是让用户拖了滑块看不出变化。
 */
export function reloadRequiredKeys(
  tuning: CameraTuning,
  base: CameraTuning = CAMERA_TUNING,
): string[] {
  const pending = new Set(changedKeys(tuning, base));

  return CAMERA_TUNING_BOUNDS.filter(
    (bound) => bound.rebuild === 'segment' && pending.has(bound.key),
  ).map((bound) => bound.key);
}
