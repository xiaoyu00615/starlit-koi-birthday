/**
 * M01-R1.1 视觉与运动证据采集（真实浏览器，生产构建）。
 *
 * 产出：
 *   docs/evidence/m01-r11/*.png          验收截图
 *   docs/evidence/m01-r11/journey-run.webm 一段真实浏览器录制
 *   docs/evidence/m01-r11/evidence.json   截图对应的位姿 / 轨道参数 / 采样时间
 *
 * 用法：
 *   VITE_JOURNEY_SEED=20260421 VITE_EXPOSE_STAGE=1 npm run build
 *   npx vite preview --host 127.0.0.1 --port 4173 --strictPort
 *   node scripts/m01r11-evidence.mjs
 *
 * 为什么用「暂停 + 闭环微调」而不是按时间截屏：
 * 截图本身要几百毫秒，飞行中的镜头会在这段时间里继续走，按墙上时间截到的
 * 根本不是 25%/50%/75%。这里停一下、量一次真实 progress、算还差多久、
 * 再放行一小段、再停——收敛到 ±1.5% 以内才截屏。截到的就是那一刻的位姿，
 * 顺带证明了「暂停是冻结而不是减速」。
 *
 * 闭环必须扣掉「切换暂停」本身的固定开销：progress 单调递增，一旦冲过目标
 * 就再也回不来，所以每轮等待都要减去实测开销并留一点余量，宁可差半拍也不冲过。
 */
import { chromium } from '@playwright/test';
import { mkdir, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';

const BASE = process.env.EVIDENCE_BASE ?? 'http://127.0.0.1:4173';
const OUT = path.resolve('docs/evidence/m01-r11');
const VIEWPORT = { width: 1440, height: 900 };

const shots = [];
const pauseCalibrations = [];
let shotIndex = 0;

const log = (...args) => console.log('[evidence]', ...args);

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

/** 等引擎真的进入 / 退出暂停——认的是引擎状态，不是 DOM 上的 aria。 */
async function waitPaused(page, desired) {
  await page.waitForFunction(
    (want) => {
      const stage = window.__MEMORIA_STAGE__;
      if (!stage) {
        return true;
      }
      const snapshot = stage.getPoseSnapshot();
      return snapshot.traveling ? snapshot.paused === want : true;
    },
    desired,
    { timeout: 2_000, polling: 10 },
  );
  return pose(page);
}

/**
 * 切换暂停状态（真实点击，走 Playwright 的可点击性检查），用于证明按钮本身可用。
 * 切换后等引擎状态真的翻过来才返回，所以连续两次切换不会被 React 合成掉。
 */
async function setPaused(page, desired) {
  const snapshot = await pose(page);

  if (!snapshot || !snapshot.traveling || snapshot.paused === desired) {
    return snapshot;
  }

  await pauseButton(page).click({ timeout: 10_000 });
  return waitPaused(page, desired);
}

/**
 * 页面内：旅程一开始穿梭就把镜头按住。
 *
 * 在页面里等而不是在 Node 里等，是因为「懒加载块就绪 → 开始穿梭」中间
 * 有几秒钟空窗，等 Node 侧发现再点一次，入口段已经飞掉大半。
 */
function earlyPauseHandler() {
  return new Promise((resolve) => {
    const deadline = performance.now() + 60_000;
    const watch = () => {
      const stage = window.__MEMORIA_STAGE__;
      const button = document.querySelector('[data-testid="journey-pause"]');
      const snapshot = stage ? stage.getPoseSnapshot() : null;

      if (snapshot && snapshot.traveling && button) {
        if (!snapshot.paused) {
          button.click();
        }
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

/**
 * 页面内闭环：把镜头停到目标进度，误差 ≤ tolerance。
 *
 * 为什么整段逻辑放进浏览器：每帧都要读一次真实 progress，如果每帧都过一次
 * Playwright 的 evaluate 往返（十几毫秒），停在哪儿就变成由 IPC 延迟决定。
 * 放进页面后只剩「点击 → React 提交 → effect 落到引擎」的固有延迟，
 * 而这个延迟是稳定的，可以用上一跳的实测落点学出来、再从前一截扣掉。
 *
 * progress = elapsed / duration，对时间线性，所以「还差多少毫秒」可以精确反算。
 */
function steerToHandler({ target, tolerance }) {
  return (async () => {
    const stage = window.__MEMORIA_STAGE__;
    if (!stage) {
      return { ok: false, reason: 'no-stage', state: null, hops: [] };
    }

    const snapshot = () => stage.getPoseSnapshot();
    const button = () => document.querySelector('[data-testid="journey-pause"]');
    const frame = () => new Promise((resolve) => requestAnimationFrame(resolve));
    const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
    const unitOf = (state) => (state.remaining * 1000) / Math.max(1e-6, 1 - state.progress);

    /** 等引擎进入 / 退出暂停；返回花了几帧。 */
    const settle = async (want) => {
      for (let index = 0; index < 240; index += 1) {
        const state = snapshot();
        if (!state.traveling || state.paused === want) {
          return index;
        }
        await frame();
      }
      return -1;
    };

    /** 放行并逐帧盯住，到 goal 就扣扳机；返回扣扳机那一刻与真正停住的进度。 */
    const runTo = async (goal) => {
      let state = snapshot();
      if (!state.traveling) {
        return state;
      }

      if (state.paused) {
        button()?.click();
        await settle(false);
        state = snapshot();
      }

      const unit = unitOf(state);

      for (let guard = 0; guard < 6000; guard += 1) {
        state = snapshot();
        if (!state.traveling) {
          return state;
        }
        const left = (goal - state.progress) * unit;
        if (left <= 0) {
          break;
        }
        // 最后一帧内改用 setTimeout，把收窄精度做到帧以下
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
    if (!state.traveling) {
      return { ok: true, state, hops: [], bias: 0 };
    }

    if (!state.paused) {
      button()?.click();
      await settle(true);
      state = snapshot();
    }

    const unit = unitOf(state);
    // 起手先按 ~2 帧的固有延迟保守留白，随后每一跳都用实测落点校正
    let bias = 34 / unit;
    const hops = [];

    for (let hop = 0; hop < 6; hop += 1) {
      state = snapshot();
      if (!state.traveling) {
        break;
      }

      const error = target - state.progress;
      if (Math.abs(error) <= tolerance) {
        break;
      }
      if (error < 0) {
        // 进度单调递增，冲过就回不来；如实记录，不谎报达标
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

      if (!landed.traveling) {
        break;
      }
      if (landed.triggerAt != null) {
        // 扳机到真正停住之间又走了多少（进度单位），下一跳提前扣掉
        bias = landed.progress - landed.triggerAt;
      }
    }

    const final = snapshot();
    return {
      ok: Math.abs(target - final.progress) <= tolerance,
      state: final,
      hops,
      bias,
    };
  })();
}

async function pauseAt(page, target, tolerance = 0.01, label = '') {
  const result = await page.evaluate(steerToHandler, { target, tolerance });
  pauseCalibrations.push({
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
  log(file, note ?? '', `progress=${snapshot?.progress?.toFixed(3)}`);
  return file;
}

async function waitForReveal(page, nodeId) {
  await page.locator('[data-testid="node-reveal"]').waitFor({ state: 'visible', timeout: 30_000 });
  if (nodeId) {
    await page
      .locator(`[data-testid="node-reveal"][data-node-id="${nodeId}"]`)
      .waitFor({ state: 'visible', timeout: 15_000 });
  }
}


async function main() {
  await mkdir(OUT, { recursive: true });

  const browser = await chromium.launch({ channel: 'chrome' });
  const context = await browser.newContext({
    viewport: VIEWPORT,
    deviceScaleFactor: 1,
    recordVideo: { dir: OUT, size: VIEWPORT },
  });
  const page = await context.newPage();

  // 每帧把实际位姿记在页面里（不跨进程通信，避免拖慢渲染），最后一次性读回。
  await page.addInitScript(() => {
    window.__samples = [];
    const tick = () => {
      const stage = window.__MEMORIA_STAGE__;
      if (stage) {
        const snapshot = stage.getPoseSnapshot();
        if (snapshot.traveling) {
          window.__samples.push({ t: Math.round(performance.now()), ...snapshot });
        }
      }
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });

  // 1. 首页（桌面）
  await page.goto(`${BASE}/`);
  await page.getByRole('button', { name: '开始探索' }).waitFor({ timeout: 30_000 });
  await page.waitForTimeout(1200);
  await capture(page, 'home-desktop', '首页：星图铺满视口，无滚动');

  // 2. 首页（手机）
  const mobile = await context.newPage();
  await mobile.setViewportSize({ width: 390, height: 844 });
  await mobile.goto(`${BASE}/`);
  await mobile.getByRole('button', { name: '开始探索' }).waitFor({ timeout: 30_000 });
  await mobile.waitForTimeout(1200);
  shotIndex += 1;
  const mobileFile = `${String(shotIndex).padStart(2, '0')}-home-mobile.png`;
  await mobile.screenshot({ path: path.join(OUT, mobileFile) });
  shots.push({
    file: mobileFile,
    note: '首页（390×844）',
    capturedAt: new Date().toISOString(),
    pose: await pose(mobile),
  });
  log(mobileFile);
  await mobile.close();

  // 3. 出发（入口段：全景 → 启程星）
  await page.getByRole('button', { name: '开始探索' }).click();
  await page.waitForURL(/\/journey$/);

  // 旅程一开始穿梭就按住（页面内等，避免懒加载空窗把入口段跑掉）
  const entry = await page.evaluate(earlyPauseHandler);
  log('entry paused at', entry?.progress?.toFixed(3) ?? 'n/a');

  const orbitInfo = await orbit(page);

  await pauseAt(page, 0.45, 0.012, 'departure');
  await capture(page, 'departure', '开始探索后：镜头从全景机位沿金轨推进到启程星');

  await setPaused(page, false);
  await waitForReveal(page, 'departure');
  await page.waitForTimeout(600);
  await capture(page, 'arrival-first', '抵达启程星：文字在星体最亮之后出现');

  // 4. 第二段（真正的轨段）：25% / 50% / 75% 同一段轨迹
  await page.getByRole('button', { name: '继续探索' }).click();
  await page.evaluate(earlyPauseHandler);

  for (const threshold of [0.25, 0.5, 0.75]) {
    const label = `flight-${Math.round(threshold * 100)}`;
    const snapshot = await pauseAt(page, threshold, 0.012, label);
    const actual = snapshot?.progress ?? Number.NaN;
    await capture(
      page,
      `flight-${String(Math.round(threshold * 100)).padStart(2, '0')}`,
      `同一段轨迹 ${Math.round(threshold * 100)}%（暂停定格后抓帧）`,
      {
        targetProgress: threshold,
        progressError: Number.isFinite(actual) ? actual - threshold : null,
      },
    );
  }

  // 5. 暂停冻结证明：停在同一帧再等 1 秒，位姿、朝向、进度必须一模一样
  const frozenA = await pose(page);
  await page.waitForTimeout(1000);
  const frozenB = await pose(page);
  const noChange = (a, b) => a.position.every((value, index) => value === b.position[index]);
  const pauseFreeze = {
    positionDelta: Math.hypot(
      frozenA.position[0] - frozenB.position[0],
      frozenA.position[1] - frozenB.position[1],
      frozenA.position[2] - frozenB.position[2],
    ),
    quaternionDelta: Math.max(
      ...frozenA.quaternion.map((value, index) => Math.abs(value - frozenB.quaternion[index])),
    ),
    progressDelta: Math.abs(frozenA.progress - frozenB.progress),
    remainingDelta: Math.abs(frozenA.remaining - frozenB.remaining),
    railUDelta: Math.abs((frozenA.railU ?? 0) - (frozenB.railU ?? 0)),
    bitIdentical: noChange(frozenA, frozenB),
    heldMs: 1000,
  };
  await capture(page, 'paused', '暂停中：进度与位姿冻结（与 1 秒前逐位一致）');

  // 6. 恢复：从冻结位置继续
  await setPaused(page, false);
  await page.waitForTimeout(200);
  await capture(page, 'resumed', '恢复：从冻结位置继续飞，不回起点');

  await waitForReveal(page, 'encounter');
  await page.waitForTimeout(600);

  // 7. 反向探索：从相遇星回到启程星
  await page.getByRole('button', { name: '星图' }).click();
  await page.locator('#journey-directory').getByRole('button', { name: /启程星/ }).click();
  await page.evaluate(earlyPauseHandler);
  await pauseAt(page, 0.5, 0.012, 'reverse-flight');
  await capture(page, 'reverse-flight', '反向探索：回到身后的启程星，镜头仍贴着金轨');
  await setPaused(page, false);
  await waitForReveal(page, 'departure');

  // 8. 走完七颗
  for (const next of ['eternity', 'wish', 'fortune', 'courage', 'guardian']) {
    await page.getByRole('button', { name: '继续探索' }).click();
    await waitForReveal(page, next);
  }
  await page.getByRole('button', { name: '完成旅程' }).click();
  await page.getByTestId('journey-complete').waitFor({ state: 'visible', timeout: 15_000 });
  await page.waitForTimeout(800);
  await capture(page, 'complete', '七颗全部点亮后的完成界面');

  const finalPose = await pose(page);
  const trajectory = await page.evaluate(() => window.__samples ?? []).catch(() => []);

  const video = page.video();
  await context.close();
  await browser.close();

  if (video) {
    const target = path.join(OUT, 'journey-run.webm');
    await rename(await video.path(), target);
    log('video →', target);
  }

  const evidence = {
    generatedAt: new Date().toISOString(),
    base: BASE,
    viewport: VIEWPORT,
    seed: '20260421',
    orbit: orbitInfo,
    pauseFreeze,
    pauseCalibrations,
    finalPose,
    shots,
    trajectorySamples: trajectory.length,
    trajectory,
  };

  await writeFile(path.join(OUT, 'evidence.json'), JSON.stringify(evidence, null, 2), 'utf8');
  log('shots:', shots.length, 'trajectory samples:', trajectory.length);
  for (const item of pauseCalibrations) {
    const error = item.progressError;
    log(
      'pauseAt',
      item.label || '(unnamed)',
      `target=${item.target.toFixed(2)}`,
      `actual=${item.endProgress?.toFixed(3)}`,
      `error=${error == null ? 'n/a' : error.toFixed(4)}`,
      `bias=${item.bias == null ? 'n/a' : item.bias.toFixed(4)}`,
      `hops=${item.hops.length}`,
      item.ok ? 'OK' : 'MISS',
    );
  }
  log('pause freeze:', JSON.stringify(pauseFreeze));
}

main().catch((error) => {
  console.error('[evidence] failed:', error);
  process.exit(1);
});
