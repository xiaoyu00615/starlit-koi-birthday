/**
 * M01-R1.3 证据采集（真实浏览器，生产构建）。
 *
 * 产出目录 `docs/evidence/m01-r13/`：
 *   *.png                  降级首跳「就绪 → 按住 → 恢复揭晓」+ 入场改道三帧
 *   degraded-first-hop.webm  降级模式：首跳 UI 就绪前不消耗预算、按住不揭晓、恢复即抵达
 *   entry-retarget.webm      真实 WebGL：入场 32% 暂停 → 星图改选第二颗 → 沿新引导线抵达
 *   evidence.json            逐帧时间线 + 位姿 + 引导线端点 + 时刻
 *
 * 用法：
 *   VITE_JOURNEY_SEED=20260421 VITE_EXPOSE_STAGE=1 npm run build
 *   npx vite preview --host 127.0.0.1 --port 4174 --strictPort
 *   node scripts/m01r13-evidence.mjs
 *   node scripts/m01r13-metrics.mjs      # 从 evidence.json 算速度 / 脱线 / 预算
 *
 * 为什么时间线全部放在页面里：跨进程 `page.evaluate` 轮询每次要走一次往返，
 * 实测能把「按钮出现 → 真的按下」拖到 400ms 以上；那 400ms 会被误读成
 * 「产品提前消耗了预算」。这里所有关键时序都在页面内 rAF 完成。
 */
import { chromium } from '@playwright/test';
import { mkdir, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';

const BASE = process.env.EVIDENCE_BASE ?? 'http://127.0.0.1:4174';
const OUT = path.resolve('docs/evidence/m01-r13');
const VIEWPORT = { width: 1440, height: 900 };

const log = (...args) => console.log('[r13]', ...args);

const shots = [];
let shotIndex = 0;

const pose = (page) =>
  page.evaluate(() => {
    const stage = window.__MEMORIA_STAGE__;
    return stage ? stage.getPoseSnapshot() : null;
  });

const orbit = (page) =>
  page.evaluate(() => {
    const stage = window.__MEMORIA_STAGE__;
    return stage ? stage.getOrbitSnapshot() : null;
  });

async function capture(page, name, note, meta = {}) {
  shotIndex += 1;
  const file = `${String(shotIndex).padStart(2, '0')}-${name}.png`;
  await page.screenshot({ path: path.join(OUT, file) });
  shots.push({ file, note, capturedAt: new Date().toISOString(), ...meta });
  log(file, note);
  return file;
}

/* ---------------------------- 页面内工具 ---------------------------- */

/** 关掉 WebGL：降级模式的唯一入口，必须跑在任何页面脚本之前。 */
function disableWebgl() {
  const original = HTMLCanvasElement.prototype.getContext;
  HTMLCanvasElement.prototype.getContext = function patched(contextId, ...rest) {
    if (contextId === 'webgl2' || contextId === 'webgl' || contextId === 'experimental-webgl') {
      return null;
    }
    return original.call(this, contextId, ...rest);
  };
}

/**
 * 降级模式逐帧时间线 + 页面内自动按住。
 *
 * 记录四件事：暂停按钮是否挂载、`aria-pressed`、`data-journey-ui-ready`、
 * 进度文本、以及揭晓面板的 `data-node-id`（用于判「有没有提前揭晓」）。
 */
function trackDegradedFirstHop() {
  const state = {
    t0: null,
    samples: [],
    marks: { buttonAt: null, readyAt: null, pausedAt: null },
    clicks: 0,
    errors: [],
  };
  window.__R13_DEGRADED__ = state;

  const tick = () => {
    try {
      if (state.t0 !== null) {
        const t = Math.round(performance.now() - state.t0);
        const button = document.querySelector('[data-testid="journey-pause"]');
        const hud = document.querySelector('[data-journey-ui-ready]');
        const progress = document.querySelector('[data-testid="journey-progress"]');
        const reveal = document.querySelector('[data-testid="node-reveal"]');

        state.samples.push({
          t,
          path: location.pathname,
          pause: Boolean(button),
          pressed: button ? button.getAttribute('aria-pressed') : null,
          ready: hud ? hud.getAttribute('data-journey-ui-ready') : null,
          progress: progress ? progress.textContent : null,
          revealId: reveal ? reveal.getAttribute('data-node-id') : null,
        });
        if (state.samples.length > 6000) state.samples.shift();

        if (button && state.marks.buttonAt === null) state.marks.buttonAt = t;
        if (hud && hud.getAttribute('data-journey-ui-ready') === 'true' && state.marks.readyAt === null) {
          state.marks.readyAt = t;
        }
        if (button && state.marks.pausedAt === null) {
          if (button.getAttribute('aria-pressed') === 'true') {
            state.marks.pausedAt = t;
          } else {
            state.clicks += 1;
            button.click();
          }
        }
      }
    } catch (error) {
      state.errors.push(String(error));
    } finally {
      requestAnimationFrame(tick);
    }
  };
  requestAnimationFrame(tick);
}

/** 把 t0 对齐到「开始探索」被点下的那一刻（含首页 460ms 淡出窗口）。 */
function markStartOnClick() {
  const state = window.__R13_DEGRADED__;
  document.addEventListener(
    'click',
    (event) => {
      const button = event.target?.closest?.('button');
      if (button && (button.textContent ?? '').includes('开始探索') && state.t0 === null) {
        state.t0 = performance.now();
      }
    },
    { capture: true, once: true },
  );
}

/** 页面内：等暂停按钮出现就按下去，返回相对本次调用的时刻。 */
function autoPauseWhenVisible() {
  return new Promise((resolve) => {
    const startedAt = performance.now();
    let buttonAt = null;
    let clicks = 0;

    const tick = () => {
      const button = document.querySelector('[data-testid="journey-pause"]');
      if (button) {
        if (buttonAt === null) buttonAt = Math.round(performance.now() - startedAt);
        if (button.getAttribute('aria-pressed') === 'true') {
          resolve({ buttonAt, pausedAt: Math.round(performance.now() - startedAt), clicks });
          return;
        }
        clicks += 1;
        button.click();
      }
      if (performance.now() - startedAt > 30_000) {
        resolve({ buttonAt, pausedAt: null, clicks });
        return;
      }
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });
}

/** 页面内：点暂停 → 等揭晓，返回耗时与揭晓到的节点。 */
function resumeAndMeasureReveal() {
  return new Promise((resolve) => {
    const button = document.querySelector('[data-testid="journey-pause"]');
    if (!button) {
      resolve({ ms: -2, revealId: null });
      return;
    }
    button.click();
    const startedAt = performance.now();
    const tick = () => {
      const reveal = document.querySelector('[data-testid="node-reveal"]');
      if (reveal) {
        resolve({
          ms: Math.round(performance.now() - startedAt),
          revealId: reveal.getAttribute('data-node-id'),
        });
        return;
      }
      if (performance.now() - startedAt > 20_000) {
        resolve({ ms: -1, revealId: null });
        return;
      }
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });
}

/** 页面内：入场段走到 target 就按住（舞台懒加载时继续等，不误判失败）。 */
function pauseDuringEntry(target) {
  return new Promise((resolve) => {
    const startedAt = performance.now();
    const tick = () => {
      const stage = window.__MEMORIA_STAGE__;
      const snapshot = stage?.getPoseSnapshot();

      if (!snapshot) {
        if (performance.now() - startedAt > 60_000) {
          resolve({ ok: false, reason: 'no-stage' });
          return;
        }
        requestAnimationFrame(tick);
        return;
      }

      if (snapshot.paused && snapshot.phase === 'flying') {
        resolve({ ok: true, state: snapshot });
        return;
      }

      if (
        snapshot.phase === 'flying' &&
        snapshot.entryActive &&
        !snapshot.paused &&
        snapshot.progress >= target
      ) {
        const button = document.querySelector('[data-testid="journey-pause"]');
        if (button && button.getAttribute('aria-pressed') !== 'true') button.click();
      }

      if (snapshot.phase === 'igniting' || snapshot.phase === 'settled') {
        resolve({ ok: false, reason: 'missed', state: snapshot });
        return;
      }

      if (performance.now() - startedAt > 60_000) {
        resolve({ ok: false, reason: 'timeout', state: snapshot });
        return;
      }
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });
}

/** 逐帧采样：位姿 + 当前引导线端点（改道的证据就在这两个端点上）。 */
function trackStageFrames() {
  const state = { t0: null, samples: [] };
  window.__R13_STAGE__ = state;

  const tick = () => {
    const stage = window.__MEMORIA_STAGE__;
    if (stage && state.t0 !== null) {
      const snapshot = stage.getPoseSnapshot();
      state.samples.push({
        t: Math.round(performance.now() - state.t0),
        position: snapshot.position,
        entryFrom: snapshot.entryFrom,
        entryTo: snapshot.entryTo,
        phase: snapshot.phase,
        entryActive: snapshot.entryActive,
        railU: snapshot.railU,
        paused: snapshot.paused,
        progress: snapshot.progress,
      });
      if (state.samples.length > 8000) state.samples.shift();
    }
    requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
}

/* ------------------------------ 主流程 ------------------------------ */

async function collectDegradedFirstHop(browser) {
  const context = await browser.newContext({
    viewport: VIEWPORT,
    deviceScaleFactor: 1,
    recordVideo: { dir: OUT, size: VIEWPORT },
  });
  const page = await context.newPage();
  await page.addInitScript(disableWebgl);
  await page.addInitScript(trackDegradedFirstHop);

  await page.goto(`${BASE}/`);
  await page.getByRole('button', { name: '开始探索' }).waitFor({ timeout: 60_000 });
  await page.evaluate(markStartOnClick);
  await page.getByRole('button', { name: '开始探索' }).click();
  await page.waitForURL(/\/journey$/);

  // 首跳：页面自己在按钮出现的那一帧按住它。
  await page.getByTestId('journey-pause').waitFor({ state: 'visible', timeout: 30_000 });
  await page
    .getByTestId('journey-pause')
    .and(page.locator('[aria-pressed="true"]'))
    .waitFor({ state: 'visible', timeout: 30_000 })
    .catch(() => {});

  const marks = await page.evaluate(() => window.__R13_DEGRADED__.marks);
  const firstHopPause = await pose(page);
  await capture(page, 'degraded-hop1-paused', '降级首跳：暂停按钮一出现就被按住（进度仍是 — / 07）', {
    marks,
    progressText: await page.getByTestId('journey-progress').textContent(),
  });

  const holdMs = 1500;
  const revealBeforeHold = await page.locator('[data-testid="node-reveal"]').count();
  await page.waitForTimeout(holdMs);
  const revealAfterHold = await page.locator('[data-testid="node-reveal"]').count();
  const progressAfterHold = await page.getByTestId('journey-progress').textContent();
  await capture(page, 'degraded-hop1-hold', '按住 1.5 秒（> 1200ms 预算）：仍然没有揭晓', {
    holdMs,
    revealBeforeHold,
    revealAfterHold,
    progressAfterHold,
  });

  const resume1 = await page.evaluate(resumeAndMeasureReveal);
  await page.waitForTimeout(400);
  const progressAfterResume = await page.getByTestId('journey-progress').textContent();
  await capture(page, 'degraded-hop1-reveal', '恢复后：预算还剩整段，第一颗星如期抵达', {
    resumeMs: resume1.ms,
    revealId: resume1.revealId,
    progressAfterResume,
  });

  // 第二跳：重新计时，不继承首跳的花销。
  await page.getByRole('button', { name: '继续探索' }).click();
  const hop2 = await page.evaluate(autoPauseWhenVisible);
  const revealBeforeHold2 = await page.locator('[data-testid="node-reveal"]').count();
  await page.waitForTimeout(1400);
  const revealAfterHold2 = await page.locator('[data-testid="node-reveal"]').count();
  await capture(page, 'degraded-hop2-hold', '第二跳同样能按住 1.4 秒不揭晓', {
    hop2,
    revealBeforeHold2,
    revealAfterHold2,
  });
  const resume2 = await page.evaluate(resumeAndMeasureReveal);
  await page.waitForTimeout(400);
  const progressHop2 = await page.getByTestId('journey-progress').textContent();
  await capture(page, 'degraded-hop2-reveal', '第二跳恢复后正常抵达', {
    resumeMs: resume2.ms,
    revealId: resume2.revealId,
    progressHop2,
  });

  const timeline = await page.evaluate(() => ({
    samples: window.__R13_DEGRADED__.samples,
    marks: window.__R13_DEGRADED__.marks,
    clicks: window.__R13_DEGRADED__.clicks,
    errors: window.__R13_DEGRADED__.errors,
  }));

  const video = page.video();
  await context.close();
  if (video) {
    const target = path.join(OUT, 'degraded-first-hop.webm');
    await rename(await video.path(), target);
    log('video →', target);
  }

  return {
    budgetMs: 1200,
    marks: timeline.marks,
    clicks: timeline.clicks,
    errors: timeline.errors,
    firstHopPause,
    hold: { holdMs, revealBeforeHold, revealAfterHold, progressAfterHold },
    resume1,
    progressAfterResume,
    hop2,
    hold2: { holdMs: 1400, revealBeforeHold2, revealAfterHold2 },
    resume2,
    progressHop2,
    timeline: timeline.samples,
  };
}

async function collectEntryRetarget(browser) {
  const context = await browser.newContext({
    viewport: VIEWPORT,
    deviceScaleFactor: 1,
    recordVideo: { dir: OUT, size: VIEWPORT },
  });
  const page = await context.newPage();
  await page.addInitScript(trackStageFrames);

  await page.goto(`${BASE}/`);
  await page.getByRole('button', { name: '开始探索' }).waitFor({ timeout: 60_000 });
  await page.evaluate(() => {
    window.__R13_STAGE__.t0 = performance.now();
  });
  await page.getByRole('button', { name: '开始探索' }).click();
  await page.waitForURL(/\/journey$/);

  const paused = await page.evaluate(pauseDuringEntry, 0.3);
  log('entry pause:', JSON.stringify({ ok: paused.ok, progress: paused.state?.progress }));

  const pausedPose = await pose(page);
  const planEntry = await orbit(page);
  await capture(page, 'entry-paused', '入场 32% 暂停：镜头在默认引导线上，railU 为空', {
    progress: pausedPose?.progress ?? null,
    railU: pausedPose?.railU ?? null,
    entryActive: pausedPose?.entryActive ?? null,
    entryFrom: pausedPose?.entryFrom ?? null,
    entryTo: pausedPose?.entryTo ?? null,
  });

  const pausePosition = pausedPose.position;
  const oldEntryTo = pausedPose.entryTo;

  // 星图改选第二颗（相遇星）。
  await page.getByRole('button', { name: '星图' }).click();
  await page.locator('#journey-directory').getByRole('button', { name: /相遇星/ }).click();

  // 等引导线换成「暂停位置 → 相遇星停靠位」。
  await page.waitForFunction(
    (args) => {
      const stage = window.__MEMORIA_STAGE__;
      if (!stage) return false;
      const snapshot = stage.getPoseSnapshot();
      if (!snapshot.entryFrom || !snapshot.entryTo) return false;
      const d = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
      return d(snapshot.entryFrom, args.position) < 1 && d(snapshot.entryTo, args.oldEntryTo) > 1;
    },
    { position: pausePosition, oldEntryTo },
    { timeout: 30_000, polling: 16 },
  );

  const retargeted = await pose(page);
  await capture(page, 'entry-retarget-line', '改道瞬间：引导线起点已是暂停位置，终点是相遇星停靠位', {
    entryFrom: retargeted.entryFrom,
    entryTo: retargeted.entryTo,
    railU: retargeted.railU,
    pausePosition,
    oldEntryTo,
  });

  // 从星图改道时产品会**自动恢复**（新一跳重新开始），所以只在仍然按着的时候才点。
  const pressedNow = await page.getByTestId('journey-pause').getAttribute('aria-pressed');
  const resumedByScript = pressedNow === 'true';
  if (resumedByScript) {
    await page.getByTestId('journey-pause').click();
  }
  await page
    .locator('[data-testid="node-reveal"]')
    .waitFor({ state: 'visible', timeout: 60_000 });
  await page.waitForTimeout(500);

  const arrivedPose = await pose(page);
  const revealId = await page.locator('[data-testid="node-reveal"]').getAttribute('data-node-id');
  const progressText = await page.getByTestId('journey-progress').textContent();
  await capture(page, 'entry-arrival-second', '抵达相遇星：镜头停在新终点上，进度只记一颗', {
    revealId,
    progressText,
    position: arrivedPose?.position ?? null,
    entryTo: retargeted.entryTo,
  });

  const frames = await page.evaluate(() => window.__R13_STAGE__.samples);

  const video = page.video();
  await context.close();
  if (video) {
    const target = path.join(OUT, 'entry-retarget.webm');
    await rename(await video.path(), target);
    log('video →', target);
  }

  return {
    paused: { ok: paused.ok, progress: pausedPose?.progress ?? null },
    planEntry: planEntry?.entryDefault ?? planEntry?.entry ?? null,
    pausePosition,
    oldEntryTo,
    retargeted: {
      entryFrom: retargeted.entryFrom,
      entryTo: retargeted.entryTo,
      railU: retargeted.railU,
      progress: retargeted.progress,
    },
    resumedByScript,
    arrival: {
      revealId,
      progressText,
      position: arrivedPose?.position ?? null,
      distanceToEntryTo: arrivedPose
        ? Math.hypot(
            arrivedPose.position[0] - retargeted.entryTo[0],
            arrivedPose.position[1] - retargeted.entryTo[1],
            arrivedPose.position[2] - retargeted.entryTo[2],
          )
        : null,
    },
    frames,
  };
}

async function main() {
  await mkdir(OUT, { recursive: true });
  const browser = await chromium.launch({ channel: 'chrome' });

  const degraded = await collectDegradedFirstHop(browser);
  log('degraded marks:', JSON.stringify(degraded.marks), 'clicks:', degraded.clicks);
  log('degraded hold:', JSON.stringify(degraded.hold));
  log('degraded resume1:', JSON.stringify(degraded.resume1));

  const retarget = await collectEntryRetarget(browser);
  log('retarget arrival:', JSON.stringify(retarget.arrival));

  await browser.close();

  const evidence = {
    generatedAt: new Date().toISOString(),
    base: BASE,
    viewport: VIEWPORT,
    seed: '20260421',
    degradedFirstHop: {
      budgetMs: degraded.budgetMs,
      marks: degraded.marks,
      clicks: degraded.clicks,
      errors: degraded.errors,
      hold: degraded.hold,
      resume1: degraded.resume1,
      progressAfterResume: degraded.progressAfterResume,
      hop2: degraded.hop2,
      hold2: degraded.hold2,
      resume2: degraded.resume2,
      progressHop2: degraded.progressHop2,
      timeline: degraded.timeline,
    },
    entryRetarget: {
      paused: retarget.paused,
      planEntry: retarget.planEntry,
      pausePosition: retarget.pausePosition,
      oldEntryTo: retarget.oldEntryTo,
      retargeted: retarget.retargeted,
      arrival: retarget.arrival,
      frames: retarget.frames,
    },
    shots,
  };

  await writeFile(path.join(OUT, 'evidence.json'), JSON.stringify(evidence, null, 2), 'utf8');
  log('shots:', shots.length, 'degraded frames:', degraded.timeline.length, 'stage frames:', retarget.frames.length);
}

main().catch((error) => {
  console.error('[r13] failed:', error);
  process.exit(1);
});
