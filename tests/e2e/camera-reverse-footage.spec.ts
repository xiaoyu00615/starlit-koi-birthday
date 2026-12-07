import { expect, test, type Page } from '@playwright/test';

/**
 * 反向穿越的**新旧对照录像**（M01-CAMERA-02）。
 *
 * 与 `camera-reverse.spec.ts` 的分工：那边量数，这边只留可看的证据。
 * 两条用例跑同一段路（08：guardian → wish 反向）、同一颗树、同一份种子，
 * 唯一差别是「急弯降速增益」——0（现状）与 4.5（方案 A）。
 *
 * 只有 `CAMERA_FOOTAGE=1` 才跑：它录视频、串行、且要求无头渲染能稳定出帧。
 * 无头软件渲染大约只有 5 fps，录出来的片子会掉帧——这是采集环境的限制，
 * 不是镜头的限制（逐帧指标见 `docs/evidence/m01-camera-02/data/browser-08.json`）。
 */

declare const process: { env: Record<string, string | undefined> };

const ENABLED = Boolean(process.env.CAMERA_FOOTAGE);
const OUT_DIR = process.env.FOOTAGE_DIR ?? 'docs/evidence/m01-camera-02/videos';

test.skip(!ENABLED, '证据采集专用：CAMERA_FOOTAGE=1 时运行');

test.describe.configure({ mode: 'serial' });

test.use({
  viewport: { width: 1280, height: 720 },
  video: { mode: 'on', size: { width: 1280, height: 720 } },
});

const ORDER = ['departure', 'encounter', 'eternity', 'wish', 'fortune', 'courage', 'guardian'] as const;
const SEED = 20260421;
const STAGE_TIMEOUT = 25_000;

const canvas = (page: Page) => page.locator('canvas[data-stage="starfield"]');
const panel = (page: Page) => page.getByTestId('camera-lab-panel');
const reveal = (page: Page) => page.getByTestId('node-reveal');
const directory = (page: Page) => page.locator('#journey-directory');

/** 停在 guardian（已点亮前六颗），走「刷新恢复」路径落位。 */
async function openAtGuardian(page: Page): Promise<void> {
  const visited = ORDER.slice(0, 6);
  await page.addInitScript(
    (state) => {
      window.sessionStorage.setItem('memoria.journey.v1', JSON.stringify(state));
      window.sessionStorage.setItem('memoria.journey.seed', String(state.seed));
    },
    {
      seed: SEED,
      order: [...ORDER],
      phase: 'arrived',
      paused: false,
      focusId: 'guardian',
      visited: [...visited],
      blessings: {},
      usedTemplateIds: [],
    },
  );

  await page.goto('/journey');
  await expect(canvas(page)).toBeAttached({ timeout: STAGE_TIMEOUT });
  await expect(reveal(page)).toBeVisible({ timeout: STAGE_TIMEOUT });
  await expect(reveal(page)).toHaveAttribute('data-node-id', 'guardian');
}

/** 展开工作台并把急弯降速增益设成指定值。 */
async function setShaping(page: Page, gain: number): Promise<void> {
  await expect(panel(page)).toBeVisible({ timeout: STAGE_TIMEOUT });
  if ((await panel(page).getAttribute('data-open')) !== '1') {
    await page.locator('[data-lab-action="collapse"]').click();
  }
  await expect(panel(page)).toHaveAttribute('data-open', '1');

  await page.evaluate((value) => {
    const el = document.querySelector<HTMLInputElement>('input[data-lab-key="speedShaping"]');
    if (!el) throw new Error('找不到急弯降速滑块');
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
    setter?.call(el, String(value));
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
  }, gain);

  // 录像是给观感用的：参数设完就把工作台收起来，别让它罩住画面。
  await page.locator('[data-lab-action="collapse"]').click();
  await expect(panel(page)).toHaveAttribute('data-open', '0');
}

async function saveVideo(page: Page, name: string): Promise<void> {
  const video = page.video();
  await page.context().close();
  if (video) {
    await video.saveAs(`${OUT_DIR}/${name}.webm`);
  }
}

for (const shot of [
  { id: '08-reverse-baseline', gain: 0, title: '现状：等速缓动（急弯降速关闭）' },
  { id: '08-reverse-curve-speed', gain: 4.5, title: '方案 A：曲率自适应速度（增益 4.5）' },
] as const) {
  test(`反向 08 对照录像 — ${shot.title}`, async ({ page }) => {
    await openAtGuardian(page);
    await setShaping(page, shot.gain);

    // 从星图里选愿望星：guardian 的 u 大于 wish，所以这一段是**反向**。
    await page.getByRole('button', { name: '星图' }).click();
    await expect(directory(page)).toBeVisible();
    await directory(page).getByRole('button', { name: /愿望星/ }).click();
    await expect(directory(page)).toHaveCount(0);

    // 起飞 → 抵达（反向段被时长上限拉到 8 秒，留足余量）。
    await expect(reveal(page)).toBeVisible({ timeout: 25_000 });
    await expect(reveal(page)).toHaveAttribute('data-node-id', 'wish');
    await page.waitForTimeout(1600);

    await saveVideo(page, shot.id);
  });
}
