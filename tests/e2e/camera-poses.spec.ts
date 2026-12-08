import { expect, test, type Page, type TestInfo } from '@playwright/test';

/**
 * M01-CAMERA-03 RED-R1 §III-D：**真实浏览器位姿**采集。
 *
 * 与 `camera-acceptance.spec.ts` 的分工：
 * - 那个采集的是「朝向指标」（跟随误差、角速度），交给数值验收脚本判；
 * - 这个采集的是**位姿本身**：位置、四元数、时间步、航段 ID、空间进度、
 *   有效配置版本，用来回答「帧与帧之间到底连不连续」。
 *
 * 判据不在浏览器里算：样本经 `testInfo.attach` 交给
 * `scripts/m01c3-browser-poses.mjs` 统一算（与 `m01camera-acceptance.mjs`
 * 同一套做法：怎么算只有一份实现）。
 *
 * 只在 `CAMERA_POSES=1` 时运行：它需要真实浏览器与真实 rAF 节奏，
 * 放进 CI 会把「预期 RED 的失败」和「浏览器装没装」混成同一条红。
 */

declare const process: { env: Record<string, string | undefined> };

const ENABLED = Boolean(process.env.CAMERA_POSES);

test.skip(!ENABLED, '浏览器位姿采集专用：CAMERA_POSES=1 时运行');

test.describe.configure({ mode: 'serial' });

test.use({
  viewport: { width: 1280, height: 720 },
  // 录像会把页面压到 ~20fps，采样步长变粗，连续性读数失真。
  video: 'off',
});

const ORDER = ['departure', 'encounter', 'eternity', 'wish', 'fortune', 'courage', 'guardian'] as const;
const SEED = 20260421;
const STAGE_TIMEOUT = 25_000;

const reveal = (page: Page) => page.getByTestId('node-reveal');
const canvas = (page: Page) => page.locator('canvas[data-stage="starfield"]');
const pauseButton = (page: Page) => page.getByTestId('journey-pause');
const directory = (page: Page) => page.locator('#journey-directory');

function stateAt(index: number) {
  const visited = ORDER.slice(0, index + 1);
  return {
    seed: SEED,
    order: [...ORDER],
    phase: 'arrived',
    paused: false,
    focusId: visited[visited.length - 1] ?? null,
    visited: [...visited],
    blessings: {},
    usedTemplateIds: [],
  };
}

async function openAt(page: Page, index: number): Promise<void> {
  await page.addInitScript((state) => {
    window.sessionStorage.setItem('memoria.journey.v1', JSON.stringify(state));
    window.sessionStorage.setItem('memoria.journey.seed', String(state.seed));
  }, stateAt(index));

  await page.goto('/journey');
  await expect(canvas(page)).toBeAttached({ timeout: STAGE_TIMEOUT });
  await expect(reveal(page)).toBeVisible({ timeout: STAGE_TIMEOUT });
  await expect(reveal(page)).toHaveAttribute('data-node-id', ORDER[index]!);
}

/**
 * 逐帧采样。样本只保留位姿证据需要的字段：
 * 位置、四元数、两个时间步、航段身份、空间进度、配置版本、求解分支。
 *
 * 为什么不整份快照落盘：一段 8 秒的飞行约 480 帧，整份快照里
 * `lookTarget / pathForward / blendWindows` 每帧都占几十个字节却没人看，
 * 证据文件会从 ~200KB 涨到 ~1MB，反而不好复核。
 */
async function startSampling(page: Page): Promise<void> {
  await page.waitForFunction(
    () => Boolean((window as unknown as { __MEMORIA_STAGE__?: unknown }).__MEMORIA_STAGE__),
    undefined,
    { timeout: STAGE_TIMEOUT },
  );

  await page.evaluate(() => {
    type Snap = Record<string, number | boolean | null | unknown>;
    const scope = window as unknown as {
      __MEMORIA_STAGE__?: {
        getCameraSnapshot: () => Snap;
        getEffectiveTuning?: () => unknown;
        getDesiredTuning?: () => unknown;
        getTuningState?: () => unknown;
        getOrbitSnapshot?: () => Snap;
      };
      __POSE_SAMPLES__?: unknown[];
      __POSE_STOP__?: boolean;
      __POSE_RAF__?: number;
      __POSE_CONFIG__?: unknown;
    };
    const stage = scope.__MEMORIA_STAGE__;
    if (!stage) throw new Error('舞台没有暴露调试接口');

    scope.__POSE_SAMPLES__ = [];
    scope.__POSE_STOP__ = false;
    // 有效配置只取一次：逐帧重复存同样的 18 个数字没有信息量，
    // 逐帧的 `tuningRevision` 已经能标出「什么时候换了配置」。
    scope.__POSE_CONFIG__ = {
      orbit: stage.getOrbitSnapshot ? stage.getOrbitSnapshot() : null,
      // A09 之后这里读的是**本段生效**的那份（起飞时抓的快照），
      // 而不是「舞台当前收到的」。`getTuningState()` 把 desired / effective /
      // pending 三档一次说清，证据里三档都留。
      state: stage.getTuningState ? stage.getTuningState() : null,
      effective: stage.getEffectiveTuning ? stage.getEffectiveTuning() : null,
      desired: stage.getDesiredTuning ? stage.getDesiredTuning() : null,
    };

    const round = (value: number, digits = 9): number => Number(value.toFixed(digits));

    const tick = () => {
      if (scope.__POSE_STOP__) return;
      const snap = stage.getCameraSnapshot();
      const leg = snap.leg as { fromId: string; toId: string; kind: string } | null;
      const flags = snap.solverFlags as Record<string, boolean>;
      scope.__POSE_SAMPLES__!.push({
        // 引擎帧序号：用来判「采样有没有重复帧 / 漏帧」。它由舞台自增，
        // 与采样的 rAF 队列无关（两条队列不同序，光看采样序号分不清）。
        frameIndex: snap.frameIndex,
        t: round(performance.now(), 3),
        phase: snap.phase,
        traveling: snap.traveling,
        paused: snap.paused,
        position: snap.position,
        quaternion: snap.quaternion,
        leg: leg ? [leg.fromId, leg.toId, leg.kind] : null,
        progress: round(snap.progress as number),
        railU: snap.railU === null ? null : round(snap.railU as number),
        speed: round(snap.speed as number, 6),
        angularSpeedDeg: snap.angularSpeedDeg === null ? null : round(snap.angularSpeedDeg as number, 6),
        lookErrorDeg: round(snap.lookErrorDeg as number, 6),
        arrivalSnapDeg: round(snap.arrivalSnapDeg as number, 9),
        frameDelta: round(snap.frameDelta as number, 6),
        motionDelta: round(snap.motionDelta as number, 6),
        tuningRevision: snap.tuningRevision,
        flags: {
          degenerate: flags.degenerateLookTarget,
          limiter: flags.limiterExecuted,
          solverSnap: flags.solverSnapExecuted,
          motionSnap: flags.motionSnapExecuted,
        },
      } as unknown);
      scope.__POSE_RAF__ = requestAnimationFrame(tick);
    };

    tick();
  });
}

async function stopSampling(page: Page): Promise<{
  samples: unknown[];
  config: unknown;
}> {
  return page.evaluate(() => {
    const scope = window as unknown as {
      __POSE_SAMPLES__?: unknown[];
      __POSE_STOP__?: boolean;
      __POSE_RAF__?: number;
      __POSE_CONFIG__?: unknown;
    };
    scope.__POSE_STOP__ = true;
    if (scope.__POSE_RAF__) cancelAnimationFrame(scope.__POSE_RAF__);
    return {
      samples: scope.__POSE_SAMPLES__ ?? [],
      config: scope.__POSE_CONFIG__ ?? null,
    };
  });
}

async function dump(testInfo: TestInfo, shot: string, payload: unknown): Promise<void> {
  await testInfo.attach(`pose:${shot}`, {
    body: JSON.stringify(payload),
    contentType: 'application/json',
  });
}

async function selectFromMap(page: Page, name: RegExp): Promise<void> {
  await page.getByRole('button', { name: '星图' }).click();
  await expect(directory(page)).toBeVisible();
  await directory(page).getByRole('button', { name }).click();
  await expect(directory(page)).toHaveCount(0);
}

/** 从当前停靠点出发去下一颗星（顺路），采样到抵达。 */
async function flyToNext(page: Page, from: number, to: number): Promise<void> {
  await page.getByRole('button', { name: '继续探索' }).click();
  await expect(reveal(page)).toBeVisible({ timeout: 20_000 });
  await expect(reveal(page)).toHaveAttribute('data-node-id', ORDER[to]!);
  expect(from).toBeLessThan(to);
}

test('P-01 反向穿越 08：guardian → wish 的完整位姿序列', async ({ page }, testInfo) => {
  test.setTimeout(120_000);
  await openAt(page, 6);
  await startSampling(page);
  await selectFromMap(page, /愿望星/);
  await expect(reveal(page)).toBeVisible({ timeout: 25_000 });
  await expect(reveal(page)).toHaveAttribute('data-node-id', 'wish');
  await page.waitForTimeout(500);
  const { samples, config } = await stopSampling(page);
  await dump(testInfo, 'P-01-reverse-08', { shot: 'P-01-reverse-08', from: 'guardian', to: 'wish', samples, config });
});

test('P-02 暂停后改道 09：courage → guardian 途中暂停 → 永恒星', async ({ page }, testInfo) => {
  test.setTimeout(150_000);
  await openAt(page, 5);
  await startSampling(page);
  await page.getByRole('button', { name: '继续探索' }).click();
  await expect(pauseButton(page)).toBeVisible({ timeout: 5_000 });
  await page.waitForTimeout(900);

  await pauseButton(page).click();
  await expect(pauseButton(page)).toHaveAttribute('aria-pressed', 'true');
  await page.waitForTimeout(1200);

  await selectFromMap(page, /永恒星/);
  const resume = pauseButton(page);
  if (await resume.isVisible()) {
    if ((await resume.getAttribute('aria-pressed')) === 'true') await resume.click();
  }

  await expect(reveal(page)).toBeVisible({ timeout: 30_000 });
  await expect(reveal(page)).toHaveAttribute('data-node-id', 'eternity');
  await page.waitForTimeout(500);
  const { samples, config } = await stopSampling(page);
  await dump(testInfo, 'P-02-pause-redirect-09', {
    shot: 'P-02-pause-redirect-09',
    from: 'courage',
    firstTarget: 'guardian',
    to: 'eternity',
    samples,
    config,
  });
});

test('P-03 采样生命周期：停止后不再累积，重开后计数归零', async ({ page }, testInfo) => {
  test.setTimeout(120_000);
  await openAt(page, 4);
  await startSampling(page);
  await page.getByRole('button', { name: '继续探索' }).click();
  await page.waitForTimeout(700);

  // 停止 → 等待 → 再读：数组长度必须**不再增长**（rAF 已取消，不是靠标志位挡）。
  const afterStop = await page.evaluate(async () => {
    type Scope = {
      __POSE_SAMPLES__?: unknown[];
      __POSE_STOP__?: boolean;
      __POSE_RAF__?: number;
    };
    const scope = window as unknown as Scope;
    scope.__POSE_STOP__ = true;
    if (scope.__POSE_RAF__) cancelAnimationFrame(scope.__POSE_RAF__);
    const atStop = scope.__POSE_SAMPLES__?.length ?? 0;
    await new Promise((resolve) => setTimeout(resolve, 600));
    const later = scope.__POSE_SAMPLES__?.length ?? 0;
    return { atStop, later };
  });

  expect(afterStop.later, '取消 rAF 之后样本仍在增长：采样没有真正停止').toBe(afterStop.atStop);

  // 再开一次采样：新数组从 0 开始，不能把上一轮的帧接在后面。
  await startSampling(page);
  const restarted = await page.evaluate(
    () => (window as unknown as { __POSE_SAMPLES__?: unknown[] }).__POSE_SAMPLES__?.length ?? -1,
  );
  expect(restarted).toBeLessThanOrEqual(2);

  await expect(reveal(page)).toBeVisible({ timeout: 25_000 });
  const { samples, config } = await stopSampling(page);
  await dump(testInfo, 'P-03-lifecycle', { shot: 'P-03-lifecycle', afterStop, restarted, samples, config });
});

test('P-04 改道比较条件：同一停靠位、同一进度，直飞 vs 改道', async ({ page }, testInfo) => {
  test.setTimeout(180_000);

  // 条件 A：courage → guardian 直飞到站（不干预）。
  await openAt(page, 5);
  await startSampling(page);
  await page.getByRole('button', { name: '继续探索' }).click();
  await expect(pauseButton(page)).toBeVisible({ timeout: 5_000 });
  await page.waitForTimeout(900);
  const pauseAt = await page.evaluate(() => {
    const stage = (window as unknown as {
      __MEMORIA_STAGE__?: { getCameraSnapshot: () => { progress: number } };
    }).__MEMORIA_STAGE__;
    return stage ? stage.getCameraSnapshot().progress : -1;
  });
  await expect(reveal(page)).toBeVisible({ timeout: 30_000 });
  await expect(reveal(page)).toHaveAttribute('data-node-id', 'guardian');
  await page.waitForTimeout(400);
  const straight = await stopSampling(page);
  await dump(testInfo, 'P-04a-straight', {
    shot: 'P-04a-straight',
    from: 'courage',
    to: 'guardian',
    pauseAtProgress: pauseAt,
    samples: straight.samples,
    config: straight.config,
  });

  // 条件 B：同一起点、飞到**同一进度**后改道去永恒星。
  await openAt(page, 5);
  await startSampling(page);
  await page.getByRole('button', { name: '继续探索' }).click();
  await expect(pauseButton(page)).toBeVisible({ timeout: 5_000 });
  // 等到与条件 A 相同的进度（不是相同的毫秒数）：两条条件的起点必须同源。
  await page.waitForFunction(
    (target) => {
      const stage = (window as unknown as {
        __MEMORIA_STAGE__?: { getCameraSnapshot: () => { progress: number } };
      }).__MEMORIA_STAGE__;
      return Boolean(stage) && stage!.getCameraSnapshot().progress >= target;
    },
    Math.max(0.05, pauseAt),
    { timeout: 20_000 },
  );
  await pauseButton(page).click();
  await expect(pauseButton(page)).toHaveAttribute('aria-pressed', 'true');
  await page.waitForTimeout(300);
  await selectFromMap(page, /永恒星/);
  const resume = pauseButton(page);
  if (await resume.isVisible()) {
    if ((await resume.getAttribute('aria-pressed')) === 'true') await resume.click();
  }
  await expect(reveal(page)).toBeVisible({ timeout: 30_000 });
  await expect(reveal(page)).toHaveAttribute('data-node-id', 'eternity');
  await page.waitForTimeout(400);
  const redirect = await stopSampling(page);
  await dump(testInfo, 'P-04b-redirect', {
    shot: 'P-04b-redirect',
    from: 'courage',
    firstTarget: 'guardian',
    to: 'eternity',
    pauseAtProgress: pauseAt,
    samples: redirect.samples,
    config: redirect.config,
  });
});

test('P-05 顺路直飞基线：fortune → courage（对照组，直飞不受改道影响）', async ({ page }, testInfo) => {
  test.setTimeout(120_000);
  await openAt(page, 4);
  await startSampling(page);
  await flyToNext(page, 4, 5);
  await page.waitForTimeout(400);
  const { samples, config } = await stopSampling(page);
  await dump(testInfo, 'P-05-adjacent', { shot: 'P-05-adjacent', from: 'fortune', to: 'courage', samples, config });
});
