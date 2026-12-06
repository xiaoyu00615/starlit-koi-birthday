/**
 * M01-R1.2 视觉与运动证据采集（真实浏览器，生产构建）。
 *
 * 产出目录 `docs/evidence/m01-r12/`：
 *   *.png                 入场段 / 点亮暂停 / 恢复揭晓 / 飞行与抵达的贴轨距离
 *   journey-run.webm       主流程录制（入场 → 飞行 → 点亮暂停 → 恢复）
 *   ignition-pause.webm    专拍「点亮动画期间暂停 → 恢复揭晓」的一段
 *   evidence.json          每张截图对应的位姿、轨道参数、时刻与逐帧采样
 *
 * 用法：
 *   VITE_JOURNEY_SEED=20260421 VITE_EXPOSE_STAGE=1 npm run build
 *   npx vite preview --host 127.0.0.1 --port 4173 --strictPort
 *   node scripts/m01r12-evidence.mjs
 *   node scripts/m01r12-metrics.mjs      # 从 evidence.json 算峰值速度与距离统计
 *
 * 为什么整段闭环逻辑放在页面里：每帧都要读真实 progress，跨进程往返十几毫秒，
 * 停在哪儿就变成由 IPC 延迟决定。放进页面后只剩「点击 → React 提交 → effect
 * 落地」的固有延迟，而这个延迟可以用上一跳的实测落点学出来、再扣掉。
 */
import { chromium } from '@playwright/test';
import { mkdir, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';

const BASE = process.env.EVIDENCE_BASE ?? 'http://127.0.0.1:4173';
const OUT = path.resolve('docs/evidence/m01-r12');
const VIEWPORT = { width: 1440, height: 900 };

const shots = [];
const calibrations = [];
let shotIndex = 0;

const log = (...args) => console.log('[r12]', ...args);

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

const pauseButton = (page) => page.getByTestId('journey-pause');

/**
 * 等引擎真的进入 / 退出暂停。
 *
 * 注意不能拿 `traveling` 当条件：点亮阶段的 `traveling` 已经是 false，
 * 暂停靠的是舞台时钟（`ArrivalWindow`），只看 `paused` 才对。
 */
async function waitPaused(page, desired) {
  await page.waitForFunction(
    (want) => {
      const stage = window.__MEMORIA_STAGE__;
      if (!stage) return true;
      return stage.getPoseSnapshot().paused === want;
    },
    desired,
    { timeout: 8_000, polling: 10 },
  );
  return pose(page);
}

/**
 * 切换暂停状态。
 *
 * 同样不能只认 `traveling`：点亮中 `traveling === false` 但暂停仍然有效，
 * 上一版在这里提前 return，结果「点亮中暂停」之后再也恢复不了（对着
 * 一个冻住的倒计时等 60 秒）。是否可切换只看有没有那个按钮。
 */
async function setPaused(page, desired) {
  const snapshot = await pose(page);
  if (!snapshot || snapshot.paused === desired) return snapshot;

  const button = pauseButton(page);
  if ((await button.count()) === 0) return snapshot;

  await button.click({ timeout: 10_000 });
  return waitPaused(page, desired);
}

/** 页面内：旅程一开始穿梭就把镜头按住（懒加载空窗期在页面里等更可靠）。 */
function earlyPauseHandler() {
  return new Promise((resolve) => {
    const deadline = performance.now() + 90_000;
    const watch = () => {
      const stage = window.__MEMORIA_STAGE__;
      const button = document.querySelector('[data-testid="journey-pause"]');
      const snapshot = stage ? stage.getPoseSnapshot() : null;

      if (snapshot && snapshot.traveling && button) {
        if (!snapshot.paused) button.click();
        const confirm = () => {
          const settled = stage.getPoseSnapshot();
          if (settled.paused || !settled.traveling) {
            resolve({ clicked: true, progress: settled.progress });
            return;
          }
          requestAnimationFrame(confirm);
        };
        requestAnimationFrame(confirm);
        return;
      }

      if (performance.now() > deadline) {
        resolve({ clicked: false, progress: null });
        return;
      }
      requestAnimationFrame(watch);
    };
    requestAnimationFrame(watch);
  });
}

/** 页面内：等到「摄像机停稳、星体正在点亮」这一帧就按住暂停。 */
function pauseOnIgnitionHandler() {
  return new Promise((resolve) => {
    const deadline = performance.now() + 120_000;
    const watch = () => {
      const stage = window.__MEMORIA_STAGE__;
      if (!stage) {
        resolve({ ok: false, reason: 'no-stage' });
        return;
      }

      const phase = stage.getStagePhase();
      const snapshot = stage.getPoseSnapshot();

      if (phase === 'igniting' && snapshot.paused) {
        resolve({ ok: true, phase, state: snapshot });
        return;
      }

      if (phase === 'igniting') {
        document.querySelector('[data-testid="journey-pause"]')?.click();
      }

      if (phase === 'settled') {
        resolve({ ok: false, reason: 'missed', state: snapshot });
        return;
      }

      if (performance.now() > deadline) {
        resolve({ ok: false, reason: 'timeout', state: snapshot });
        return;
      }
      requestAnimationFrame(watch);
    };
    requestAnimationFrame(watch);
  });
}

/**
 * 页面内闭环：把镜头停到目标进度，误差 ≤ tolerance。
 *
 * progress = elapsed / duration，对时间线性，所以「还差多少毫秒」可以精确反算；
 * 每轮用上一跳的实测落点校正「扣扳机到真正停住」的固有延迟。
 */
function steerToHandler({ target, tolerance }) {
  return (async () => {
    const stage = window.__MEMORIA_STAGE__;
    if (!stage) return { ok: false, reason: 'no-stage', state: null, hops: [] };

    const snapshot = () => stage.getPoseSnapshot();
    const button = () => document.querySelector('[data-testid="journey-pause"]');
    const frame = () => new Promise((resolve) => requestAnimationFrame(resolve));
    const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
    const unitOf = (state) => (state.remaining * 1000) / Math.max(1e-6, 1 - state.progress);

    const settle = async (want) => {
      for (let index = 0; index < 480; index += 1) {
        const state = snapshot();
        if (!state.traveling || state.paused === want) return index;
        await frame();
      }
      return -1;
    };

    const runTo = async (goal) => {
      let state = snapshot();
      if (!state.traveling) return state;

      if (state.paused) {
        button()?.click();
        await settle(false);
        state = snapshot();
      }

      const unit = unitOf(state);

      for (let guard = 0; guard < 12000; guard += 1) {
        state = snapshot();
        if (!state.traveling) return state;
        const left = (goal - state.progress) * unit;
        if (left <= 0) break;
        if (left <= 16) {
          await sleep(left);
          break;
        }
        await frame();
      }

      const triggerAt = snapshot().progress;
      button()?.click();
      const latencyFrames = await settle(true);
      return Object.assign(snapshot(), { triggerAt, latencyFrames });
    };

    let state = snapshot();
    if (!state.traveling) return { ok: true, state, hops: [], bias: 0 };

    if (!state.paused) {
      button()?.click();
      await settle(true);
      state = snapshot();
    }

    const unit = unitOf(state);
    let bias = 34 / unit;
    const hops = [];

    for (let hop = 0; hop < 8; hop += 1) {
      state = snapshot();
      if (!state.traveling) break;

      const error = target - state.progress;
      if (Math.abs(error) <= tolerance) break;
      if (error < 0) {
        hops.push({ error, note: 'overshoot' });
        break;
      }

      const goal = Math.max(state.progress, target - bias);
      const landed = await runTo(goal);
      hops.push({
        goal,
        triggerAt: landed.triggerAt ?? null,
        landed: landed.progress,
        error: target - landed.progress,
        latencyFrames: landed.latencyFrames ?? null,
      });

      if (!landed.traveling) break;
      if (landed.triggerAt != null) bias = landed.progress - landed.triggerAt;
    }

    const final = snapshot();
    return { ok: Math.abs(target - final.progress) <= tolerance, state: final, hops, bias };
  })();
}

async function pauseAt(page, target, tolerance, label) {
  const result = await page.evaluate(steerToHandler, { target, tolerance });
  calibrations.push({
    label,
    target,
    tolerance,
    ok: result.ok,
    endProgress: result.state?.progress ?? null,
    progressError: result.state ? result.state.progress - target : null,
    bias: result.bias ?? null,
    hops: result.hops ?? [],
  });
  return result.state;
}

async function capture(page, name, note, meta) {
  shotIndex += 1;
  const file = `${String(shotIndex).padStart(2, '0')}-${name}.png`;
  const snapshot = await pose(page);
  await page.screenshot({ path: path.join(OUT, file) });
  shots.push({ file, note, capturedAt: new Date().toISOString(), ...meta, pose: snapshot });
  log(
    file,
    `phase=${snapshot?.phase} progress=${snapshot?.progress?.toFixed(3)}`,
    `railOffset=${snapshot?.railOffset == null ? 'null' : snapshot.railOffset.toFixed(2)}`,
    `entry=${snapshot?.entryActive}`,
  );
  return file;
}

const revealCount = (page) =>
  page.evaluate(() => document.querySelectorAll('[data-testid="node-reveal"]').length);

/**
 * 等揭晓面板出现。
 *
 * `expected` 是这一颗星应有的 id（路线由 `VITE_JOURNEY_SEED` 固定：启程 → 相逢）。
 * 断言失败时把面板上真实的 id 打出来——少了种子时页面会走另一条路线，
 * 只报「30 秒超时」会把人误导到引擎那边去。
 */
async function waitForReveal(page, expected) {
  const panel = page.locator('[data-testid="node-reveal"]');
  await panel.waitFor({ state: 'visible', timeout: 60_000 });
  if (!expected) return;
  try {
    await page
      .locator(`[data-testid="node-reveal"][data-node-id="${expected}"]`)
      .waitFor({ state: 'visible', timeout: 30_000 });
  } catch (error) {
    const actual = await panel.getAttribute('data-node-id').catch(() => null);
    throw new Error(
      `揭晓的不是预期节点：期望 ${expected}，实际 ${actual ?? '(读不到)'}。` +
        '请确认构建时带了 VITE_JOURNEY_SEED=20260421 —— 没有种子时路线顺序会变。',
      { cause: error },
    );
  }
}

/** 点到入场引导线的距离：引导线是直线，投影即可。 */
function distanceToEntryLine(entry, position) {
  const [fx, fy, fz] = entry.from;
  const [tx, ty, tz] = entry.to;
  const length = Math.hypot(tx - fx, ty - fy, tz - fz) || 1;
  const dx = (tx - fx) / length;
  const dy = (ty - fy) / length;
  const dz = (tz - fz) / length;
  const px = position[0] - fx;
  const py = position[1] - fy;
  const pz = position[2] - fz;
  const projected = Math.max(0, Math.min(length, px * dx + py * dy + pz * dz));
  const cx = fx + dx * projected;
  const cy = fy + dy * projected;
  const cz = fz + dz * projected;
  return {
    distance: Math.hypot(position[0] - cx, position[1] - cy, position[2] - cz),
    along: projected / length,
  };
}

async function main() {
  await mkdir(OUT, { recursive: true });

  const browser = await chromium.launch({ channel: 'chrome' });

  /* ------------------------- 主流程（带录制） ------------------------- */
  const context = await browser.newContext({
    viewport: VIEWPORT,
    deviceScaleFactor: 1,
    recordVideo: { dir: OUT, size: VIEWPORT },
  });
  const page = await context.newPage();

  await page.addInitScript(() => {
    window.__samples = [];
    const tick = () => {
      const stage = window.__MEMORIA_STAGE__;
      if (stage) {
        const snapshot = stage.getPoseSnapshot();
        if (snapshot.traveling || snapshot.phase === 'igniting') {
          window.__samples.push({ t: Math.round(performance.now()), ...snapshot });
        }
      }
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });

  await page.goto(`${BASE}/`);
  await page.getByRole('button', { name: '开始探索' }).waitFor({ timeout: 60_000 });
  await page.waitForTimeout(800);

  // 1. 入场段：全景机位 → 启程星，沿**被画出来**的引导线。
  // 监听器必须在点击之前装好：入场段只有 1 秒多，等 Node 侧发现「已经在飞」
  // 再点，镜头已经走掉四成（实测 0.447）。
  const entryWatcher = page.evaluate(earlyPauseHandler);
  await page.getByRole('button', { name: '开始探索' }).click();
  await page.waitForURL(/\/journey$/);
  const entryPaused = await entryWatcher;
  log('entry paused at', entryPaused?.progress?.toFixed(3) ?? 'n/a');

  const orbitInfo = await orbit(page);
  const entryShots = [];
  // 目标进度按「入场段实际能到的范围」取：入场段只有 1 秒多，
  // 每跳一次要花两帧（约 0.03 进度），0.15 在首跳之前就已经过去了。
  for (const threshold of [0.35, 0.55, 0.85]) {
    const state = await pauseAt(page, threshold, 0.02, `entry-${Math.round(threshold * 100)}`);
    const file = await capture(
      page,
      `entry-${String(Math.round(threshold * 100)).padStart(2, '0')}`,
      `入场段（实际 ${((state?.progress ?? 0) * 100).toFixed(1)}%）：镜头在可见引导线上`,
      {
        targetProgress: threshold,
        actualProgress: state?.progress ?? null,
        entryDistance: state ? distanceToEntryLine(orbitInfo.entry, state.position) : null,
      },
    );
    entryShots.push(file);
  }

  // 2. 恢复 → 抵达启程星（第一颗）
  await setPaused(page, false);
  await waitForReveal(page, 'departure');
  await page.waitForTimeout(500);
  const arrivalPose = await capture(page, 'arrival-first', '抵达启程星：揭晓之后，镜头停在停靠位');

  // 3. 第二段：飞行中 50% 的贴轨距离
  const flightWatcher = page.evaluate(earlyPauseHandler);
  await page.getByRole('button', { name: '继续探索' }).click();
  await flightWatcher;
  await pauseAt(page, 0.5, 0.012, 'flight-50');
  const flightPose = await capture(page, 'flight-50', '飞行中 50%：railOffset 是镜头到金轨的实际距离');

  // 4. 恢复 → 点亮期间暂停（本条任务的核心时序）
  const ignitionWatcher = page.evaluate(pauseOnIgnitionHandler);
  await setPaused(page, false);
  const ignition = await ignitionWatcher;
  log('ignition pause:', JSON.stringify({ ok: ignition.ok, reason: ignition.reason ?? null }));

  await capture(page, 'ignition-paused', '点亮动画中暂停：星体停在当前亮度，揭晓未出现');

  const revealAtPause = await revealCount(page);
  const frozenA = await pose(page);
  await page.waitForTimeout(1500);
  const frozenB = await pose(page);
  const stillNoReveal = await revealCount(page);
  await capture(page, 'ignition-hold', '点亮中暂停 1.5 秒后：进度、剩余倒计时、亮度都不动');

  const ignitionFreeze = {
    revealAtPause,
    stillNoReveal,
    heldMs: 1500,
    phaseA: frozenA?.phase ?? null,
    phaseB: frozenB?.phase ?? null,
    remainingA: frozenA?.remaining ?? null,
    remainingB: frozenB?.remaining ?? null,
    remainingDelta: Math.abs((frozenA?.remaining ?? 0) - (frozenB?.remaining ?? 0)),
    progressDelta: Math.abs((frozenA?.progress ?? 0) - (frozenB?.progress ?? 0)),
    positionDelta: frozenA && frozenB
      ? Math.hypot(
          frozenA.position[0] - frozenB.position[0],
          frozenA.position[1] - frozenB.position[1],
          frozenA.position[2] - frozenB.position[2],
        )
      : null,
  };

  // 5. 恢复 → 祝福出现（且只出现一次）
  await setPaused(page, false);
  await waitForReveal(page, 'encounter');
  await page.waitForTimeout(600);
  const resumedPose = await capture(page, 'reveal-after-resume', '恢复后：祝福正常揭晓，进度只加一次');

  // 先把逐帧采样读出来，再刷新——刷新会重新执行 initScript，把 __samples 清空。
  const trajectory = await page.evaluate(() => window.__samples ?? []).catch(() => []);

  // 6. 刷新恢复（snapTo）：railOffset 仍是真实距离
  await page.reload();
  await page.locator('canvas[data-stage="starfield"]').waitFor({ state: 'attached', timeout: 60_000 });
  await page.waitForTimeout(1500);
  const snapPose = await capture(page, 'snap-restore', '刷新恢复（snapTo）：位姿落回停靠位，距离仍是量出来的');

  const videoA = page.video();
  await context.close();
  if (videoA) {
    const target = path.join(OUT, 'journey-run.webm');
    await rename(await videoA.path(), target);
    log('video →', target);
  }

  /* -------------------- 专拍：点亮期间暂停 → 恢复揭晓 -------------------- */
  const clipContext = await browser.newContext({
    viewport: VIEWPORT,
    deviceScaleFactor: 1,
    recordVideo: { dir: OUT, size: VIEWPORT },
  });
  const clip = await clipContext.newPage();
  await clip.goto(`${BASE}/`);
  await clip.getByRole('button', { name: '开始探索' }).click();
  await clip.waitForURL(/\/journey$/);

  const clipWatcher = clip.evaluate(pauseOnIgnitionHandler);
  const clipIgnition = await clipWatcher;
  log('clip ignition pause:', JSON.stringify({ ok: clipIgnition.ok }));
  await clip.waitForTimeout(2000);
  await clip.getByTestId('journey-pause').click();
  await waitForReveal(clip, 'departure');
  await clip.waitForTimeout(1200);
  await clip.getByRole('button', { name: '继续探索' }).click();
  await waitForReveal(clip, 'encounter');
  await clip.waitForTimeout(800);

  const clipVideo = clip.video();
  await clipContext.close();
  if (clipVideo) {
    const target = path.join(OUT, 'ignition-pause.webm');
    await rename(await clipVideo.path(), target);
    log('video →', target);
  }

  await browser.close();

  const evidence = {
    generatedAt: new Date().toISOString(),
    base: BASE,
    viewport: VIEWPORT,
    seed: '20260421',
    orbit: orbitInfo,
    ignitionPause: { ok: ignition.ok, reason: ignition.reason ?? null, state: ignition.state ?? null },
    ignitionFreeze,
    resumedPose,
    arrivalPose,
    flightPose,
    snapPose,
    calibrations,
    entryShots,
    shots,
    trajectorySamples: trajectory.length,
    trajectory,
  };

  await writeFile(path.join(OUT, 'evidence.json'), JSON.stringify(evidence, null, 2), 'utf8');
  log('shots:', shots.length, 'trajectory samples:', trajectory.length);
  for (const item of calibrations) {
    log(
      'pauseAt',
      item.label,
      `target=${item.target.toFixed(2)}`,
      `actual=${item.endProgress?.toFixed(3)}`,
      `error=${item.progressError == null ? 'n/a' : item.progressError.toFixed(4)}`,
      item.ok ? 'OK' : 'MISS',
    );
  }
  log('ignition freeze:', JSON.stringify(ignitionFreeze));
}

main().catch((error) => {
  console.error('[r12] failed:', error);
  process.exit(1);
});
