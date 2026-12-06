/**
 * M01-R1.3 指标计算：从 `docs/evidence/m01-r13/evidence.json` 算出
 * 「首跳降级暂停」的预算口径与「入场改道」的运动口径。
 *
 * 用法：node scripts/m01r13-metrics.mjs
 * 产出：`docs/evidence/m01-r13/metrics.json`，并把关键读数打到 stdout。
 *
 * 口径说明（和 e2e 保持一致）：
 *   - 「没有瞬移」用**速度**判（位移 / 实测 dt），不用单帧位移判——
 *     浏览器掉帧时一帧可能覆盖 100ms，位移自然更大。
 *   - 入场段的解析瞬时上界是 maxMeanSpeed × 3 = 126；这里只报告实测值，
 *     判定线由 e2e 守（200）。
 */
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';

const DIR = path.resolve('docs/evidence/m01-r13');
const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);

/** 点到线段距离：入场引导线是直线（起点→终点）。 */
function distanceToSegment(point, from, to) {
  const ab = [to[0] - from[0], to[1] - from[1], to[2] - from[2]];
  const ap = [point[0] - from[0], point[1] - from[1], point[2] - from[2]];
  const lengthSq = ab[0] ** 2 + ab[1] ** 2 + ab[2] ** 2;
  const raw = lengthSq === 0 ? 0 : (ap[0] * ab[0] + ap[1] * ab[1] + ap[2] * ab[2]) / lengthSq;
  const t = Math.max(0, Math.min(1, raw));
  const closest = [from[0] + ab[0] * t, from[1] + ab[1] * t, from[2] + ab[2] * t];
  return { distance: dist(point, closest), along: t };
}

function degradedMetrics(block) {
  const timeline = block.timeline ?? [];
  const prematureReveals = timeline.filter(
    (frame) => frame.revealId !== null && frame.t < (block.marks.buttonAt ?? Number.POSITIVE_INFINITY),
  );
  // 「就绪标记先出现、暂停按钮还没挂载」的帧数：必须是 0（就绪的定义就是按钮可交互）。
  const readyWithoutButton = timeline.filter(
    (frame) => frame.ready === 'true' && !frame.pause,
  ).length;
  // 按钮挂载之后、被按下之前，进度文本必须一直是 — / 07（没有偷偷推进）。
  const advancedBeforePause = timeline.filter(
    (frame) =>
      frame.t < (block.marks.pausedAt ?? Number.POSITIVE_INFINITY) &&
      frame.progress !== null &&
      frame.progress !== '— / 07',
  ).length;

  const buttonAt = block.marks.buttonAt;
  const pausedAt = block.marks.pausedAt;

  return {
    budgetMs: block.budgetMs,
    buttonAt,
    readyAt: block.marks.readyAt,
    pausedAt,
    consumedBeforePause: buttonAt != null && pausedAt != null ? pausedAt - buttonAt : null,
    clicks: block.clicks,
    trackerErrors: block.errors?.length ?? 0,
    holdMs: block.hold.holdMs,
    revealsDuringHold: block.hold.revealAfterHold,
    progressDuringHold: block.hold.progressAfterHold,
    resumeToRevealMs: block.resume1.ms,
    revealId: block.resume1.revealId,
    progressAfterResume: block.progressAfterResume,
    budgetDeltaMs: block.resume1.ms - block.budgetMs,
    prematureRevealFrames: prematureReveals.length,
    readyWithoutButtonFrames: readyWithoutButton,
    advancedBeforePauseFrames: advancedBeforePause,
    secondHop: {
      buttonAt: block.hop2.buttonAt,
      pausedAt: block.hop2.pausedAt,
      holdMs: block.hold2.holdMs,
      revealsDuringHold: block.hold2.revealAfterHold2,
      resumeToRevealMs: block.resume2.ms,
      consumedBeforePause:
        block.hop2.pausedAt != null && block.hop2.buttonAt != null
          ? block.hop2.pausedAt - block.hop2.buttonAt
          : null,
      revealId: block.resume2.revealId,
      progress: block.progressHop2,
    },
    totalFrames: timeline.length,
  };
}

function retargetMetrics(block) {
  const frames = block.frames ?? [];
  const { entryFrom, entryTo } = block.retargeted;

  // 改道那一刻：引导线端点相对「暂停位姿」的变化。
  const lineOriginShift = dist(entryFrom, block.pausePosition);
  const lineTargetShift = dist(entryTo, block.oldEntryTo);

  // 只统计「画在新引导线上」的帧：entryTo 与最终终点一致的帧。
  const onNewLine = frames.filter(
    (frame) => frame.entryTo !== null && dist(frame.entryTo, entryTo) < 1e-6,
  );

  let maxSpeed = 0;
  let maxSpeedAt = null;
  let maxStep = 0;
  let maxDeviAll = 0;
  let maxDeviAllAt = null;
  let maxDeviFlight = 0;
  let maxDeviFlightAt = null;
  let closestToDeparture = Number.POSITIVE_INFINITY;
  let departureClosestAt = null;

  for (let index = 1; index < onNewLine.length; index += 1) {
    const previous = onNewLine[index - 1];
    const current = onNewLine[index];
    if (previous.paused || current.paused) continue;

    const dt = (current.t - previous.t) / 1000;
    if (dt <= 0) continue;

    const step = dist(current.position, previous.position);
    if (step > maxStep) maxStep = step;
    const speed = step / dt;
    if (speed > maxSpeed) {
      maxSpeed = speed;
      maxSpeedAt = current.t;
    }
  }

  for (const frame of onNewLine) {
    const { distance } = distanceToSegment(frame.position, entryFrom, entryTo);
    if (distance > maxDeviAll) {
      maxDeviAll = distance;
      maxDeviAllAt = frame.t;
    }
    // 飞行段（`flying`）才是「沿引导线走」的判定区间；抵达后镜头会带停靠偏移。
    if (frame.phase === 'flying' && distance > maxDeviFlight) {
      maxDeviFlight = distance;
      maxDeviFlightAt = frame.t;
    }
    const toDeparture = dist(frame.position, block.oldEntryTo);
    if (toDeparture < closestToDeparture) {
      closestToDeparture = toDeparture;
      departureClosestAt = frame.t;
    }
  }

  // 引导线切换的那一帧：entryTo 从「启程星」变成「相遇星」。
  const switchIndex = frames.findIndex(
    (frame) => frame.entryTo !== null && dist(frame.entryTo, entryTo) < 1e-6,
  );
  const beforeSwitch = switchIndex > 0 ? frames[switchIndex - 1] : null;
  const afterSwitch = switchIndex >= 0 ? frames[switchIndex] : null;

  return {
    pauseProgress: block.paused.progress,
    pausePosition: block.pausePosition,
    defaultEntryTarget: block.oldEntryTo,
    retargetEntryFrom: entryFrom,
    retargetEntryTo: entryTo,
    railU: block.retargeted.railU,
    lineOriginShift,
    lineTargetShift,
    lineSwitch: {
      frameIndex: switchIndex,
      atMs: afterSwitch?.t ?? null,
      positionDelta:
        beforeSwitch && afterSwitch ? dist(afterSwitch.position, beforeSwitch.position) : null,
      beforeEntryTo: beforeSwitch?.entryTo ?? null,
      afterEntryTo: afterSwitch?.entryTo ?? null,
    },
    onNewLineFrames: onNewLine.length,
    totalFrames: frames.length,
    maxSpeed,
    maxSpeedAt,
    maxStep,
    maxDeviationAll: maxDeviAll,
    maxDeviationAllAt: maxDeviAllAt,
    maxDeviationFlight: maxDeviFlight,
    maxDeviationFlightAt: maxDeviFlightAt,
    closestToDeparture,
    departureClosestAt,
    arrival: {
      revealId: block.arrival.revealId,
      progressText: block.arrival.progressText,
      distanceToEntryTo: block.arrival.distanceToEntryTo,
    },
  };
}

const raw = await readFile(path.join(DIR, 'evidence.json'), 'utf8');
const evidence = JSON.parse(raw);

const metrics = {
  generatedAt: new Date().toISOString(),
  seed: evidence.seed,
  degradedFirstHop: degradedMetrics(evidence.degradedFirstHop),
  entryRetarget: retargetMetrics(evidence.entryRetarget),
};

await writeFile(path.join(DIR, 'metrics.json'), JSON.stringify(metrics, null, 2), 'utf8');

const d = metrics.degradedFirstHop;
const r = metrics.entryRetarget;

const lines = [
  `降级首跳（预算 ${d.budgetMs}ms）`,
  `  按钮挂载 ${d.buttonAt}ms / 就绪 ${d.readyAt}ms / 按下 ${d.pausedAt}ms → 就绪到按下 ${d.consumedBeforePause}ms`,
  `  按住 ${d.holdMs}ms：揭晓 ${d.revealsDuringHold} 次，进度 ${d.progressDuringHold}`,
  `  恢复 → 揭晓 ${d.resumeToRevealMs}ms（与预算差 ${d.budgetDeltaMs >= 0 ? '+' : ''}${d.budgetDeltaMs}ms），揭晓 ${d.revealId}，进度 ${d.progressAfterResume}`,
  `  提前揭晓帧 ${d.prematureRevealFrames} / 就绪无按钮帧 ${d.readyWithoutButtonFrames} / 按下前进度已推进帧 ${d.advancedBeforePauseFrames}`,
  `  第二跳：按钮 ${d.secondHop.buttonAt}ms / 按下 + ${d.secondHop.consumedBeforePause}ms，按住 ${d.secondHop.holdMs}ms 揭晓 ${d.secondHop.revealsDuringHold} 次，恢复 ${d.secondHop.resumeToRevealMs}ms，${d.secondHop.progress}`,
  '',
  `入场改道（暂停于 ${(r.pauseProgress * 100).toFixed(1)}%）`,
  `  引导线起点与暂停位置距离 ${r.lineOriginShift.toExponential(3)}（要求 ~0）`,
  `  引导线终点位移 ${r.lineTargetShift.toFixed(3)}（默认目标 → 相遇星）`,
  `  切换帧 ${r.lineSwitch.frameIndex}（${r.lineSwitch.atMs}ms），该帧位移 ${r.lineSwitch.positionDelta.toFixed(6)}`,
  `  新线上帧 ${r.onNewLineFrames} / 总帧 ${r.totalFrames}`,
  `  最大速度 ${r.maxSpeed.toFixed(2)} 单位/秒（@${r.maxSpeedAt}ms），最大单帧位移 ${r.maxStep.toFixed(3)}`,
  `  最大脱线（飞行段）${r.maxDeviationFlight.toFixed(6)}（@${r.maxDeviationFlightAt}ms）／全段 ${r.maxDeviationAll.toFixed(6)}（@${r.maxDeviationAllAt}ms）`,
  `  与启程星最近距离 ${r.closestToDeparture.toFixed(3)}（@${r.departureClosestAt}ms）`,
  `  抵达 ${r.arrival.revealId} / ${r.arrival.progressText}，距终点 ${r.arrival.distanceToEntryTo.toFixed(4)}`,
];

for (const line of lines) console.log(line);
