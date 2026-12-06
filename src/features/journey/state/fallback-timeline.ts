/**
 * 降级抵达的**时间线记账**（M01-FINAL-CLOSURE / E01）。
 *
 * 为什么需要它：R1.3 的验收只报了三个数（按钮挂载 / 按下 / 恢复后多久抵达），
 * 然后拿「恢复后墙钟耗时」直接减 1200ms 当预算误差。那个口径把四件不同的事
 * 混成了一个数：
 *
 *   1. 页面在 `setTimeout` 里被调度了多久没执行（定时器延迟）；
 *   2. React 提交与 DOM 更新花了多久（渲染延迟）；
 *   3. 预算本身被消耗了多少（暂停前 / 恢复后）；
 *   4. 暂停期间墙钟走了多久（这段**不该**消耗预算）。
 *
 * 这里把它们分开记：八个时刻各自打点，再由 `summarizeFallbackMarks()` 算出
 * 五项互不重叠的统计。时刻一律用**单调时钟**（`performance.now()`），
 * 系统墙钟被 NTP 校正或用户改时间都不会污染计算。
 */

export type FallbackMarkKind =
  | 'ui-ready'
  | 'clock-start'
  | 'pause-click'
  | 'clock-freeze'
  | 'resume-click'
  | 'clock-resume'
  | 'due'
  | 'reveal-render';

export type FallbackMark = {
  kind: FallbackMarkKind;
  /** 单调时钟读数（毫秒）。 */
  t: number;
  /** 打点时时钟剩余多少毫秒预算（只有 start / resume 带）。 */
  remainingMs?: number;
};

export type FallbackTimeline = {
  /** 八个时刻各自第一次出现的读数；缺失为 null。 */
  marks: Record<FallbackMarkKind, number | null>;
  /** 暂停前真正消耗的预算（时钟启动 → 冻结）。 */
  consumedBeforePauseMs: number | null;
  /** 恢复后真正消耗的预算（时钟恢复 → 到期）。 */
  consumedAfterResumeMs: number | null;
  /** 暂停期间墙钟走了多久（这段不消耗预算，只用于核对「冻住了」）。 */
  pausedWallMs: number | null;
  /** 到期比应到时刻晚了多久 = 定时器调度延迟。 */
  timerDelayMs: number | null;
  /** 揭晓渲染比到期晚了多久 = React 提交 + DOM 更新延迟。 */
  revealRenderDelayMs: number | null;
  /** 完整预算（本轮为 1200ms），供报告对照。 */
  budgetMs: number;
};

/** 单调时钟：优先 `performance.now()`，退化到 `Date.now()`（Node / 极老浏览器）。 */
export function monotonicNow(): number {
  if (typeof performance !== 'undefined' && typeof performance.now === 'function') {
    return performance.now();
  }
  return Date.now();
}

let marks: FallbackMark[] = [];

/**
 * 打一个点。
 *
 * 刻意**不去重**：一次旅程有多跳，每跳都会打一遍同样的时刻。
 * `summarizeFallbackMarks()` 取每个 kind 的**第一次**，所以单跳的口径不受影响；
 * 需要看第二跳时把 `due` 之后的片段切出来再喂给它。
 */
export function recordFallbackMark(kind: FallbackMarkKind, remainingMs?: number): void {
  marks.push(
    remainingMs === undefined ? { kind, t: monotonicNow() } : { kind, t: monotonicNow(), remainingMs },
  );
}

export function readFallbackMarks(): readonly FallbackMark[] {
  return marks;
}

export function resetFallbackMarks(): void {
  marks = [];
}

function firstOf(source: readonly FallbackMark[], kind: FallbackMarkKind): FallbackMark | null {
  return source.find((mark) => mark.kind === kind) ?? null;
}

/**
 * 把一段墙钟**裁到预算刻度上**。
 *
 * 为什么要裁：`due.t - resume.t` 是「从恢复点击到定时器真的跑起来」的墙钟，
 * 它同时包含两件事——预算被走完的那段（≤ 当时剩余量）+ 定时器没能准时触发的
 * 那段。如果不裁，`consumedAfterResumeMs` 会把调度延迟也算成「预算被消耗」，
 * `timerDelayMs` 再把同一段时间算一遍，两项互相包含、加不出总量。
 *
 * 裁掉之后两者严格互斥：`consumedAfterResumeMs + timerDelayMs = due.t - resume.t`。
 */
function budgetedWall(elapsedMs: number, remainingMs: number | undefined): number | null {
  if (remainingMs === undefined) {
    return Number.isFinite(elapsedMs) ? Math.max(0, elapsedMs) : null;
  }
  return Math.max(0, Math.min(elapsedMs, remainingMs));
}

/** 时钟**真正在走**的一段：启动/恢复 → 冻结/到期。 */
type ClockSegment = {
  from: number;
  to: number;
  remainingMs: number | undefined;
  endedBy: 'freeze' | 'due';
};

/**
 * 按顺序走一遍打点，还原时钟的若干个运行区段。
 *
 * 为什么不能「各取第一次出现」：React StrictMode 在开发环境会把 effect
 * 挂载-卸载-再挂载，于是一次真实的启动会留下
 * `clock-start → clock-freeze → clock-start` 三个点。若按 kind 各取第一个，
 * 就会把紧随其后那次 `clock-freeze`（消耗 0ms 的记账噪声）当成用户按下的暂停，
 * 得出「暂停前消耗 0ms、暂停期间走了整趟」的荒谬结论。
 *
 * 走区段就没有这个问题：噪声段的长度本来就是 0，加进总和不影响任何统计；
 * 而「暂停期间」是拿 `resume-click` 之后第一次 `clock-resume` 去减它**之前最近**
 * 的那个冻结，噪声冻结早被真正的暂停冻结覆盖掉了。
 */
function walkClockSegments(source: readonly FallbackMark[]): ClockSegment[] {
  const segments: ClockSegment[] = [];
  let running: { from: number; remainingMs: number | undefined } | null = null;

  for (const mark of source) {
    if (mark.kind === 'clock-start' || mark.kind === 'clock-resume') {
      // 已经在走的重复启动是幂等调用，不另开区段。
      if (!running) {
        running = { from: mark.t, remainingMs: mark.remainingMs };
      }
      continue;
    }

    if (mark.kind !== 'clock-freeze' && mark.kind !== 'due') {
      continue;
    }

    if (!running) {
      continue;
    }

    segments.push({
      from: running.from,
      to: mark.t,
      remainingMs: running.remainingMs,
      endedBy: mark.kind === 'due' ? 'due' : 'freeze',
    });
    running = null;
  }

  return segments;
}

function sumSegments(list: readonly ClockSegment[]): number | null {
  if (list.length === 0) {
    return null;
  }
  return list.reduce((total, segment) => total + (budgetedWall(segment.to - segment.from, segment.remainingMs) ?? 0), 0);
}

/**
 * 把八个时刻折成五项统计。
 *
 * 关键约定：**「恢复后的墙钟耗时」不是预算误差**。恢复后墙钟里包含定时器延迟与
 * 渲染延迟，而预算只认时钟真正走的那一段。要判「预算守恒」，看
 * `consumedBeforePauseMs + consumedAfterResumeMs` 与 `budgetMs` 的差；
 * 那两项各自只统计时钟运行期间、且不超过剩余预算的时间。
 */
export function summarizeFallbackMarks(source: readonly FallbackMark[], budgetMs: number): FallbackTimeline {
  const start = firstOf(source, 'clock-start');
  const freeze = firstOf(source, 'clock-freeze');
  const resume = firstOf(source, 'clock-resume');
  const due = firstOf(source, 'due');
  const reveal = firstOf(source, 'reveal-render');
  const pauseClick = firstOf(source, 'pause-click');
  const resumeClick = firstOf(source, 'resume-click');

  const segments = walkClockSegments(source);

  // 拆分点按**用户意图**定，不按时钟自己的标注。
  //
  // 慢加载就是反例：用户可能在时钟还没启动时就按下了暂停，恢复时时钟是第一次启动，
  // 老老实实打了 `clock-start`。若拿 `clock-resume` 当拆分点，这一跳就找不到分界，
  // 「恢复后消耗」会变成 null——恰好是最该被观测的一条路径。
  const pivot = resumeClick?.t ?? resume?.t ?? null;

  const beforeSegments = pivot === null ? segments : segments.filter((segment) => segment.to <= pivot);
  const afterSegments = pivot === null ? [] : segments.filter((segment) => segment.from >= pivot);

  const consumedBeforePauseMs = sumSegments(beforeSegments);
  const consumedAfterResumeMs = sumSegments(afterSegments);

  // 暂停期间墙钟 = 用户按下暂停 → 用户点下恢复。与时钟有没有跑过无关：
  // 时钟没跑的那一跳，这段墙上时间照样发生了，只是预算一毫秒都没花。
  const pausedWallMs =
    pauseClick && resumeClick && resumeClick.t >= pauseClick.t
      ? resumeClick.t - pauseClick.t
      : null;

  // 调度延迟只在「真的走到 `due`」的那一段上有定义：
  // 该段墙钟超出当时剩余量的部分，就是定时器没能准时的量。
  const last = segments[segments.length - 1];
  const timerDelayMs =
    last && last.endedBy === 'due' && last.remainingMs !== undefined
      ? Math.max(0, last.to - last.from - last.remainingMs)
      : null;

  const revealRenderDelayMs = due && reveal ? Math.max(0, reveal.t - due.t) : null;

  const marksRecord: Record<FallbackMarkKind, number | null> = {
    'ui-ready': firstOf(source, 'ui-ready')?.t ?? null,
    'clock-start': start?.t ?? null,
    'pause-click': firstOf(source, 'pause-click')?.t ?? null,
    'clock-freeze': freeze?.t ?? null,
    'resume-click': firstOf(source, 'resume-click')?.t ?? null,
    'clock-resume': resume?.t ?? null,
    due: due?.t ?? null,
    'reveal-render': reveal?.t ?? null,
  };

  return {
    marks: marksRecord,
    consumedBeforePauseMs,
    consumedAfterResumeMs,
    pausedWallMs,
    timerDelayMs,
    revealRenderDelayMs,
    budgetMs,
  };
}

/** 把记账接口挂到 window 上，供真实浏览器验收读取（仅开发 / 证据构建）。 */
export function exposeFallbackTimeline(target: Window & typeof globalThis): void {
  (target as unknown as { __MEMORIA_FALLBACK__?: unknown }).__MEMORIA_FALLBACK__ = {
    read: () => readFallbackMarks(),
    reset: resetFallbackMarks,
    summarize: (budgetMs: number) => summarizeFallbackMarks(readFallbackMarks(), budgetMs),
  };
}
