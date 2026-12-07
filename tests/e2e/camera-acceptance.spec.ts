import { expect, test, type Page, type TestInfo } from '@playwright/test';

/**
 * 摄像机数值验收（阶段 E）。
 *
 * 只在 `CAMERA_ACCEPTANCE=1` 时运行：它把真实的 `getCameraSnapshot()` 逐帧记下来，
 * 作为附件交给 `scripts/m01camera-acceptance.mjs` 汇总。判据不在浏览器里算，
 * 而是统一在脚本里算——这样「怎么算」只有一份实现，报告与录像对得上。
 *
 * 与录像采集（`camera-footage.spec.ts`）用同一套起始条件：
 * 同一份种子、同一条路线、同一视口、同一初始位姿（刷新恢复到上一颗星再起飞）。
 */

declare const process: { env: Record<string, string | undefined> };

const ENABLED = Boolean(process.env.CAMERA_ACCEPTANCE);

test.skip(!ENABLED, '数值验收专用：CAMERA_ACCEPTANCE=1 时运行');

test.describe.configure({ mode: 'serial' });

test.use({
  viewport: { width: 1280, height: 720 },
  // 数值采集不录像：录像会把页面压到 ~20fps，采样步长变粗，角速度读数失真。
  // 画面另外由 `camera-footage.spec.ts` 采集，两件事分开做。
  video: 'off',
});

const ORDER = ['departure', 'encounter', 'eternity', 'wish', 'fortune', 'courage', 'guardian'] as const;
const SEED = 20260421;

const reveal = (page: Page) => page.getByTestId('node-reveal');
const canvas = (page: Page) => page.locator('canvas[data-stage="starfield"]');
const pauseButton = (page: Page) => page.getByTestId('journey-pause');
const directory = (page: Page) => page.locator('#journey-directory');

const STAGE_TIMEOUT = 25_000;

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

/** 逐帧采样：读取的就是渲染用的那份快照，不做二次推算。 */
async function startSampling(page: Page): Promise<void> {
  // 舞台是异步挂载的（three.js 在独立 chunk 里）：按钮已经可见时
  // `__MEMORIA_STAGE__` 仍可能还没赋值，这里等它真的出现。
  await page.waitForFunction(
    () => Boolean((window as unknown as { __MEMORIA_STAGE__?: unknown }).__MEMORIA_STAGE__),
    undefined,
    { timeout: STAGE_TIMEOUT },
  );

  await page.evaluate(() => {
    const scope = window as unknown as {
      __MEMORIA_STAGE__?: { getCameraSnapshot: () => unknown };
      __CAM_SAMPLES__?: unknown[];
      __CAM_STOP__?: boolean;
      __CAM_RAF__?: number;
    };
    const stage = scope.__MEMORIA_STAGE__;
    if (!stage) throw new Error('舞台没有暴露调试接口');

    scope.__CAM_SAMPLES__ = [];
    scope.__CAM_STOP__ = false;

    const tick = () => {
      if (scope.__CAM_STOP__) return;
      const snapshot = stage.getCameraSnapshot() as Record<string, unknown>;
      scope.__CAM_SAMPLES__!.push({ t: performance.now(), ...snapshot });
      scope.__CAM_RAF__ = requestAnimationFrame(tick);
    };

    tick();
  });
}

async function stopSampling(page: Page): Promise<unknown[]> {
  return page.evaluate(() => {
    const scope = window as unknown as {
      __CAM_SAMPLES__?: unknown[];
      __CAM_STOP__?: boolean;
      __CAM_RAF__?: number;
    };
    scope.__CAM_STOP__ = true;
    if (scope.__CAM_RAF__) cancelAnimationFrame(scope.__CAM_RAF__);
    return scope.__CAM_SAMPLES__ ?? [];
  });
}

async function attach(testInfo: TestInfo, shot: string, samples: unknown[]): Promise<void> {
  await testInfo.attach('camera-samples.json', {
    body: JSON.stringify({ shot, samples }),
    contentType: 'application/json',
  });
}

async function selectFromMap(page: Page, name: RegExp): Promise<void> {
  await page.getByRole('button', { name: '星图' }).click();
  await expect(directory(page)).toBeVisible();
  await directory(page).getByRole('button', { name }).click();
  await expect(directory(page)).toHaveCount(0);
}

const SHOTS = [
  '01-entry',
  '02-departure-encounter',
  '03-encounter-eternity',
  '04-eternity-wish',
  '05-wish-fortune',
  '06-fortune-courage',
  '07-courage-guardian',
  '08-reverse-guardian-wish',
  '09-pause-redirect',
  '10-pause-resume',
] as const;

test(`samples 01-entry`, async ({ page }, testInfo) => {
  test.setTimeout(90_000);
  await page.goto('/');
  await expect(page.getByRole('button', { name: '开始探索' })).toBeVisible({ timeout: STAGE_TIMEOUT });
  await startSampling(page);
  await page.getByRole('button', { name: '开始探索' }).click();
  await expect(page).toHaveURL(/\/journey$/);
  await expect(reveal(page)).toBeVisible({ timeout: 20_000 });
  await page.waitForTimeout(1200);
  await attach(testInfo, SHOTS[0], await stopSampling(page));
});

for (let index = 0; index < 6; index += 1) {
  const shot = SHOTS[index + 1]!;
  test(`samples ${shot}`, async ({ page }, testInfo) => {
    test.setTimeout(90_000);
    await openAt(page, index);
    await startSampling(page);
    await page.getByRole('button', { name: '继续探索' }).click();
    await expect(reveal(page)).toBeVisible({ timeout: 20_000 });
    await expect(reveal(page)).toHaveAttribute('data-node-id', ORDER[index + 1]!);
    await page.waitForTimeout(800);
    await attach(testInfo, shot, await stopSampling(page));
  });
}

test(`samples 08-reverse-guardian-wish`, async ({ page }, testInfo) => {
  test.setTimeout(90_000);
  await openAt(page, 6);
  await startSampling(page);
  await selectFromMap(page, /愿望星/);
  await expect(reveal(page)).toBeVisible({ timeout: 20_000 });
  await expect(reveal(page)).toHaveAttribute('data-node-id', 'wish');
  await page.waitForTimeout(800);
  await attach(testInfo, SHOTS[7], await stopSampling(page));
});

test(`samples 09-pause-redirect`, async ({ page }, testInfo) => {
  test.setTimeout(120_000);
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
  await page.waitForTimeout(800);
  await attach(testInfo, SHOTS[8], await stopSampling(page));
});

test(`samples 10-pause-resume`, async ({ page }, testInfo) => {
  test.setTimeout(120_000);
  await openAt(page, 5);
  await startSampling(page);
  await page.getByRole('button', { name: '继续探索' }).click();
  await expect(pauseButton(page)).toBeVisible({ timeout: 5_000 });
  await page.waitForTimeout(900);
  await pauseButton(page).click();
  await expect(pauseButton(page)).toHaveAttribute('aria-pressed', 'true');
  await page.waitForTimeout(1500);
  await pauseButton(page).click();
  await expect(reveal(page)).toBeVisible({ timeout: 30_000 });
  await expect(reveal(page)).toHaveAttribute('data-node-id', 'guardian');
  await page.waitForTimeout(800);
  await attach(testInfo, SHOTS[9], await stopSampling(page));
});
