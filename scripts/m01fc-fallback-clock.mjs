/**
 * M01-FINAL-CLOSURE / E01：降级时钟的**真实浏览器**记账证据。
 *
 * 产出 `docs/evidence/m01-final-closure/fallback-clock.json`：
 *   八个时刻（DOM 就绪 / 时钟启动 / 暂停点击 / 时钟冻结 / 恢复点击 / 时钟恢复 / 实际到期 / 揭晓渲染）
 *   + 五项统计（暂停前消耗 / 恢复后消耗 / 暂停期间 / 定时器调度延迟 / 渲染延迟）
 *   + 两个场景（确定性慢加载 / 正常第二跳）。
 *
 * 用法：
 *   VITE_JOURNEY_SEED=20260421 VITE_EXPOSE_STAGE=1 npm run build
 *   npx vite preview --host 127.0.0.1 --port 4174 --strictPort
 *   node scripts/m01fc-fallback-clock.mjs
 *
 * 为什么时刻全部在页面内采集：`page.evaluate` 每次要走一次进程往返，实测能把
 * 「按钮出现 → 真的按下」拖到 400ms 以上；那 400ms 会被误读成「产品提前消耗预算」。
 * 这里按下、恢复、读取全在页面内完成，Node 侧只负责等待与落盘。
 *
 * 为什么用 `performance.now()`：系统墙钟会被 NTP 校正或用户改时间打断，
 * 而验收要判的是「预算走了多久」。单调时钟不受影响。
 */
import { chromium } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';

const BASE = process.env.EVIDENCE_BASE ?? 'http://127.0.0.1:4174';
const OUT = path.resolve('docs/evidence/m01-final-closure');
const BUDGET_MS = 1200;
/** 慢加载延迟：必须大于预算，才叫「就绪晚于预算」。 */
const SLOW_UI_DELAY_MS = 1400;
const HOLD_MS = 1500;

const log = (...args) => console.log('[e01]', ...args);

function commitSha() {
  try {
    return execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
  } catch {
    return null;
  }
}

/* ---------------------------- 页面内工具 ---------------------------- */

/** 降级模式的唯一入口：关掉 WebGL，必须跑在任何页面脚本之前。 */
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
 * 装驱动：
 *   - `t0` 对齐到「开始探索」点击的那一帧（捕获阶段先记，再交给 React）；
 *   - `autoPause` 打开时，暂停按钮一出现就在页面内按住；
 *   - `revealAt` 记第一次看到揭晓面板的时刻，用来判「就绪之前有没有提前抵达」。
 */
function installDriver(options) {
  const state = {
    t0: null,
    autoPause: options.autoPause,
    autoPauseClicks: [],
    revealAt: null,
    errors: [],
  };
  window.__MEMORIA_FC__ = state;

  document.addEventListener(
    'click',
    (event) => {
      const button = event.target?.closest?.('button');
      if (button && (button.textContent ?? '').includes('开始探索') && state.t0 === null) {
        state.t0 = performance.now();
      }
    },
    { capture: true },
  );

  const press = () => {
    try {
      const button = document.querySelector('[data-testid="journey-pause"]');
      if (!button) return;
      if (state.autoPause && button.getAttribute('aria-pressed') !== 'true') {
        state.autoPauseClicks.push(performance.now());
        button.click();
      }
    } catch (error) {
      state.errors.push(String(error));
    }
  };

  const noticeReveal = () => {
    try {
      if (state.revealAt === null && document.querySelector('[data-testid="node-reveal"]')) {
        state.revealAt = performance.now();
      }
    } catch (error) {
      state.errors.push(String(error));
    }
  };

  const observer = new MutationObserver(() => {
    press();
    noticeReveal();
  });
  observer.observe(document, {
    childList: true,
    subtree: true,
    attributes: true,
    attributeFilter: ['aria-pressed', 'data-journey-ui-ready'],
  });
  window.setInterval(() => {
    press();
    noticeReveal();
  }, 100);
}

/** 在页面内点暂停 / 继续。 */
function clickPause() {
  const button = document.querySelector('[data-testid="journey-pause"]');
  if (!button) return false;
  button.click();
  return true;
}

/** 等某个时刻出现（页面内 rAF 轮询，最多 30s）。 */
function waitForMark(kind) {
  return new Promise((resolve) => {
    const startedAt = performance.now();
    const tick = () => {
      const marks = window.__MEMORIA_FALLBACK__?.read() ?? [];
      if (marks.some((mark) => mark.kind === kind)) {
        resolve(true);
        return;
      }
      if (performance.now() - startedAt > 30_000) {
        resolve(false);
        return;
      }
      requestAnimationFrame(tick);
    };
    tick();
  });
}

/* ---------------------------- 采集流程 ---------------------------- */

async function openJourney(page) {
  await page.goto(BASE + '/');
  await page.getByRole('button', { name: '开始探索' }).click();
  await page.waitForURL(/\/journey$/, { timeout: 30_000 });
}

async function readProbe(page, label) {
  const probe = await page.evaluate((budget) => {
    const api = window.__MEMORIA_FALLBACK__;
    const driver = window.__MEMORIA_FC__ ?? {};
    if (!api) return { present: false };
    const marks = api.read();
    return {
      present: true,
      label: null,
      raw: marks,
      timeline: api.summarize(budget),
      t0: driver.t0 ?? null,
      autoPauseClicks: driver.autoPauseClicks ?? [],
      revealAt: driver.revealAt ?? null,
      errors: driver.errors ?? [],
    };
  }, BUDGET_MS);

  if (!probe.present) {
    throw new Error(`[${label}] 页面没有暴露 __MEMORIA_FALLBACK__：请用 VITE_EXPOSE_STAGE=1 构建`);
  }

  // 相对 t0 的读数，便于和「点开始探索」对齐（与绝对单调时刻同源）。
  const rel = (t) => (t === null || t === undefined || probe.t0 === null ? null : Math.round(t - probe.t0));

  return {
    label,
    marks: probe.timeline.marks,
    marksRelativeToStartClick: {
      'ui-ready': rel(probe.timeline.marks['ui-ready']),
      'clock-start': rel(probe.timeline.marks['clock-start']),
      'pause-click': rel(probe.timeline.marks['pause-click']),
      'clock-freeze': rel(probe.timeline.marks['clock-freeze']),
      'resume-click': rel(probe.timeline.marks['resume-click']),
      'clock-resume': rel(probe.timeline.marks['clock-resume']),
      due: rel(probe.timeline.marks.due),
      'reveal-render': rel(probe.timeline.marks['reveal-render']),
      'reveal-observed': rel(probe.revealAt),
    },
    stats: {
      consumedBeforePauseMs: probe.timeline.consumedBeforePauseMs,
      consumedAfterResumeMs: probe.timeline.consumedAfterResumeMs,
      pausedWallMs: probe.timeline.pausedWallMs,
      timerDelayMs: probe.timeline.timerDelayMs,
      revealRenderDelayMs: probe.timeline.revealRenderDelayMs,
      budgetMs: probe.timeline.budgetMs,
    },
    autoPauseClicks: probe.autoPauseClicks.length,
    rawMarkCount: probe.raw.length,
    errors: probe.errors,
  };
}

async function main() {
  await mkdir(OUT, { recursive: true });

  const browser = await chromium.launch({ channel: 'chrome' });
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await context.newPage();

  try {
    /* -------- 场景一：确定性慢加载（就绪信号晚于预算） -------- */
    await page.addInitScript(disableWebgl);
    await page.addInitScript(
      (options) => {
        window.__MEMORIA_UI_DELAY_MS__ = options.delay;
      },
      { delay: SLOW_UI_DELAY_MS },
    );
    await page.addInitScript(installDriver, { autoPause: true });

    log('slow-load: 打开旅程，就绪信号延迟', SLOW_UI_DELAY_MS, 'ms');
    await openJourney(page);

    // 按钮出现 → 立即按住（autoPause 在页面内完成）。
    await page.waitForSelector('[data-testid="journey-pause"][aria-pressed="true"]', {
      timeout: 30_000,
    });
    // 等就绪信号（被推迟到预算之外）真正出现。
    const ready = await page.evaluate(waitForMark, 'ui-ready');
    if (!ready) throw new Error('慢加载场景：30s 内没有等到 ui-ready');

    const slowLoadBeforeHold = await readProbe(page, 'slow-load-before-hold');
    const revealCountBeforeHold = await page.locator('[data-testid="node-reveal"]').count();

    await page.waitForTimeout(HOLD_MS);

    const slowLoadHeld = await readProbe(page, 'slow-load-held');
    const revealCountHeld = await page.locator('[data-testid="node-reveal"]').count();
    const progressHeld = await page.locator('[data-testid="journey-progress"]').textContent();

    // 恢复：先关掉 autoPause，否则它会在恢复后立刻又按下去。
    await page.evaluate(() => {
      if (window.__MEMORIA_FC__) window.__MEMORIA_FC__.autoPause = false;
    });
    await page.evaluate(clickPause);
    await page.waitForSelector('[data-testid="node-reveal"]', { timeout: 30_000 });
    await page.waitForTimeout(200);

    const slowLoad = await readProbe(page, 'slow-load');
    log('slow-load stats:', JSON.stringify(slowLoad.stats));

    /* -------- 场景二：正常第二跳（关掉慢加载） -------- */
    await page.evaluate(() => {
      window.__MEMORIA_UI_DELAY_MS__ = 0;
      window.__MEMORIA_FALLBACK__.reset();
      if (window.__MEMORIA_FC__) {
        window.__MEMORIA_FC__.autoPauseClicks = [];
      }
    });

    await page.getByRole('button', { name: '继续探索' }).click();

    // 首跳的揭晓面板要真的卸载掉，再清 `revealAt`——否则它会在同一次 DOM 变化里
    // 立刻被重新记成「第二跳已经揭晓」，把读数量成一个早于就绪的时刻。
    await page.waitForSelector('[data-testid="node-reveal"]', { state: 'detached', timeout: 15_000 });
    await page.evaluate(() => {
      if (window.__MEMORIA_FC__) window.__MEMORIA_FC__.revealAt = null;
    });

    // 等时钟真的走起来，再走 350ms 按暂停——这样「暂停前消耗」是有意义的正数。
    const started = await page.evaluate(waitForMark, 'clock-start');
    if (!started) throw new Error('第二跳：30s 内时钟没有启动');
    await page.waitForTimeout(350);
    await page.evaluate(clickPause);
    await page.waitForSelector('[data-testid="journey-pause"][aria-pressed="true"]', {
      timeout: 15_000,
    });

    await page.waitForTimeout(HOLD_MS);
    const secondHeld = await readProbe(page, 'second-held');
    const secondRevealHeld = await page.locator('[data-testid="node-reveal"]').count();

    await page.evaluate(clickPause);
    await page.waitForSelector('[data-testid="node-reveal"]', { timeout: 30_000 });
    await page.waitForTimeout(200);

    const second = await readProbe(page, 'second');
    log('second stats:', JSON.stringify(second.stats));

    const progressAfterSecond = await page.locator('[data-testid="journey-progress"]').textContent();
    const revealedNode = await page
      .locator('[data-testid="node-reveal"]')
      .getAttribute('data-node-id');

    const evidence = {
      capturedAt: new Date().toISOString(),
      commit: commitSha(),
      base: BASE,
      build: {
        note: '生产包（VITE_EXPOSE_STAGE=1 打开引擎与记账接口），vite preview 服务',
        slowUiDelayMs: SLOW_UI_DELAY_MS,
        holdMs: HOLD_MS,
      },
      timingSource: 'performance.now()（单调时钟）',
      scenarios: {
        slowLoad: {
          description:
            '禁用 WebGL；就绪信号延迟 1400ms（> 1200ms 预算）；按钮出现即按住；按住 1.5s；恢复后必须仍有整段预算',
          marks: slowLoad.marks,
          marksRelativeToStartClick: slowLoad.marksRelativeToStartClick,
          stats: slowLoad.stats,
          observations: {
            revealBeforeHold: revealCountBeforeHold,
            revealWhileHeld: revealCountHeld,
            progressWhileHeld: progressHeld,
            clockStartedBeforePause: slowLoadBeforeHold.marks['clock-start'] !== null,
            dueBeforeResume: slowLoadHeld.marks.due !== null,
            noBudgetBeforeReady: slowLoadBeforeHold.stats.consumedBeforePauseMs === null,
            budgetPreserved:
              slowLoad.stats.consumedBeforePauseMs === null &&
              slowLoad.stats.consumedAfterResumeMs !== null &&
              slowLoad.stats.consumedAfterResumeMs >= BUDGET_MS - 10,
          },
          autoPauseClicks: slowLoad.autoPauseClicks,
          rawMarkCount: slowLoad.rawMarkCount,
          errors: slowLoad.errors,
        },
        secondJump: {
          description: '关掉慢加载；时钟启动 350ms 后暂停；按住 1.5s；恢复后从余量继续',
          marks: second.marks,
          marksRelativeToStartClick: second.marksRelativeToStartClick,
          stats: second.stats,
          budgetConservation:
            second.stats.consumedBeforePauseMs === null ||
            second.stats.consumedAfterResumeMs === null
              ? null
              : Math.round(
                  second.stats.consumedBeforePauseMs +
                    second.stats.consumedAfterResumeMs -
                    second.stats.budgetMs,
                ),
          observations: {
            revealWhileHeld: secondRevealHeld,
            dueBeforeResume: secondHeld.marks.due !== null,
            revealedNode,
            progressAfterSecond,
          },
          rawMarkCount: second.rawMarkCount,
          errors: second.errors,
        },
      },
    };

    await writeFile(
      path.join(OUT, 'fallback-clock.json'),
      JSON.stringify(evidence, null, 2),
      'utf8',
    );
    log('写出', path.join(OUT, 'fallback-clock.json'));
  } finally {
    await context.close();
    await browser.close();
  }
}

main().catch((error) => {
  console.error('[e01] 失败:', error);
  process.exitCode = 1;
});
