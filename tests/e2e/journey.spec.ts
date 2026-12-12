import { expect, test, type Page } from '@playwright/test';

/**
 * 星轨旅程端到端验收（M01）。
 *
 * 所有用例共用 playwright.config.ts 里固定的 VITE_JOURNEY_SEED=20260421，
 * 因此路线是确定的：启程 → 相遇 → 永恒 → 愿望 → 幸运 → 勇气 → 守护。
 * 断言盯住具体节点 id，而不是「某颗星」——否则种子一变测试就失去判别力。
 */

const FIRST = 'departure';
const SECOND = 'encounter';

const reveal = (page: Page) => page.locator('[data-testid="node-reveal"]');
const progress = (page: Page) => page.getByTestId('journey-progress');

/**
 * 三维舞台（含 three.js）是懒加载块，Vite 开发服务器要现场转译。
 * 冷启动实测 4–5s，默认 5s 期望超时会误判；放宽等待，断言强度不变。
 */
const STAGE_TIMEOUT = 25_000;

const canvas = (page: Page) => page.locator('canvas[data-stage="starfield"]');

/**
 * 等一颗星揭晓的预算。
 *
 * 为什么不是 20s：航段时长是**引擎时间**，而引擎单帧最多推进 0.1s
 * （`CameraMotion.update` 里的 `clamp(delta, 0, 0.1)`，防的是一次卡顿把镜头
 * 甩出去）。帧时长超过 100ms 时，动画在墙钟上就被同比拉长。
 *
 * 实测「启程 → 永恒」这一段：引擎 7.92s。
 *   单实例      enginePerWall ≈ 1.0    → 9.2s 揭晓
 *   三实例并行  enginePerWall ≈ 0.54   → 18.0s 揭晓
 *   六实例并行  enginePerWall 0.14–0.45 → 超 20s
 *
 * 本地 `fullyParallel: true` 且 workers 默认取 CPU/2，浏览器进程互相抢 CPU，
 * 于是这条用例在**全量跑**时超时、单独跑时正常。判据（`data-node-id` 是不是
 * 目标星）一个字都没改，放宽的只是「愿意等多久」。
 * 取舍与量化见 `docs/evidence/m01-camera-01/e2e-load-vs-race.txt`。
 */
const REVEAL_TIMEOUT = 45_000;

async function waitForReveal(page: Page, nodeId?: string) {
  await expect(reveal(page)).toBeVisible({ timeout: REVEAL_TIMEOUT });
  if (nodeId) {
    await expect(reveal(page)).toHaveAttribute('data-node-id', nodeId);
  }
}

/** 从首页点击「开始探索」，走到第一颗星揭晓。 */
async function startJourney(page: Page) {
  await page.goto('/');
  await page.getByRole('button', { name: '开始探索' }).click();
  await expect(page).toHaveURL(/\/journey$/);
  await waitForReveal(page, FIRST);
}

/** 点「继续探索」并等到下一颗星揭晓。 */
async function advance(page: Page, expected: string) {
  await page.getByRole('button', { name: '继续探索' }).click();
  await waitForReveal(page, expected);
}

test.describe('首页：星域入口', () => {
  test('主标题、副标题与主按钮齐备，星光画布已挂载', async ({ page }) => {
    await page.goto('/');

    await expect(page.getByRole('heading', { level: 1 })).toContainText('给记忆一个');
    await expect(page.getByText('让散落在生活里的照片、声音和故事，在这里找到属于它们的位置。')).toBeVisible();

    const button = page.getByRole('button', { name: '开始探索' });
    await expect(button).toBeVisible();
    await expect(button).toBeEnabled();

    await expect(canvas(page)).toBeAttached({ timeout: STAGE_TIMEOUT });
  });

  test('桌面视口没有纵向滚动，星光就是整个画面', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/');
    await page.evaluate(() => document.fonts.ready.then(() => undefined));

    const metrics = await page.evaluate(() => ({
      scrollHeight: document.documentElement.scrollHeight,
      innerHeight: window.innerHeight,
    }));

    expect(metrics.scrollHeight).toBeLessThanOrEqual(metrics.innerHeight);
  });

  test('页面加载到可交互期间没有控制台错误', async ({ page }) => {
    const errors: string[] = [];
    page.on('console', (message) => {
      if (message.type() === 'error') errors.push(message.text());
    });
    page.on('pageerror', (error) => errors.push(error.message));

    await page.goto('/');
    await expect(page.getByRole('button', { name: '开始探索' })).toBeVisible();
    await page.waitForTimeout(800);

    expect(errors).toEqual([]);
  });
});

test.describe('开启仪式与第一颗星', () => {
  test('点击开始探索后进入旅程，镜头抵达启程星才出现文字', async ({ page }) => {
    await page.goto('/');
    await page.getByRole('button', { name: '开始探索' }).click();

    await expect(page).toHaveURL(/\/journey$/);
    // 飞行途中只有 HUD，没有揭晓面板——文字不会抢在抵达之前出现。
    await expect(reveal(page)).toHaveCount(0);
    // 还没抵达，进度标签显示未出发态。
    await expect(progress(page)).toHaveText('— / 07');

    await waitForReveal(page, FIRST);
    await expect(reveal(page).getByRole('heading', { level: 2 })).toHaveText('启程星');
    await expect(reveal(page).getByText('开始 · 希望 · 新的旅程')).toBeVisible();
  });

  test('第一颗星给出的祝福是注册表里的真实文案，不是占位文本', async ({ page }) => {
    await startJourney(page);

    const text = (await reveal(page).locator('blockquote').innerText()).trim();

    expect(text.length).toBeGreaterThan(10);
    expect(text).not.toMatch(/lorem|待定|TODO|占位/i);
    expect(text).toMatch(/[。，]/);
  });

  test('直接访问 /journey 会自动从启程星开始（刷新也能继续）', async ({ page }) => {
    await page.goto('/journey');

    await waitForReveal(page, FIRST);
    await expect(progress(page)).toHaveText('01 / 07');
  });

  test('刷新 /journey 后进度与揭晓面板都保留', async ({ page }) => {
    await startJourney(page);
    await advance(page, SECOND);
    await expect(progress(page)).toHaveText('02 / 07');

    await page.reload();

    await waitForReveal(page, SECOND);
    await expect(progress(page)).toHaveText('02 / 07');
  });
});

test.describe('继续探索：从当前位置前往下一颗', () => {
  test('点继续探索会前往第二颗星，进度前进且换一条祝福', async ({ page }) => {
    await startJourney(page);
    const firstBlessing = (await reveal(page).locator('blockquote').innerText()).trim();

    await page.getByRole('button', { name: '继续探索' }).click();
    // 航行中揭晓面板退出，只剩 HUD。
    await expect(reveal(page)).toHaveCount(0);

    await waitForReveal(page, SECOND);
    await expect(progress(page)).toHaveText('02 / 07');

    const secondBlessing = (await reveal(page).locator('blockquote').innerText()).trim();
    expect(secondBlessing).not.toBe(firstBlessing);
  });

  test('第二次继续不会回到起点：镜头在新的节点停住', async ({ page }) => {
    await startJourney(page);
    await advance(page, SECOND);
    await advance(page, 'eternity');

    await expect(reveal(page)).toHaveAttribute('data-node-id', 'eternity');
    await expect(progress(page)).toHaveText('03 / 07');
  });
});

test.describe('自由探索：星图与重复访问', () => {
  test('星图目录列出全部七颗星，并标记已点亮状态', async ({ page }) => {
    await startJourney(page);

    await page.getByRole('button', { name: '星图' }).click();
    const directory = page.locator('#journey-directory');
    await expect(directory).toBeVisible();

    await expect(directory.getByRole('listitem')).toHaveCount(7);
    await expect(directory.getByText('启程星')).toBeVisible();
    await expect(directory.getByText('守护星')).toBeVisible();

    // 目录显示的是叙事序号（01→07），列表顺序必须与之吻合；
    // 若按随机访问顺序排列，序号会变成 01/06/02/04… 读起来像乱序。
    const titles = await directory.locator('li').allInnerTexts();
    expect(titles.map((text) => text.replace(/\s|\d|已点亮|未抵达/g, ''))).toEqual([
      '启程星',
      '相遇星',
      '幸运星',
      '勇气星',
      '守护星',
      '愿望星',
      '永恒星',
    ]);
  });

  test('从星图点另一颗星会改道前往并抵达', async ({ page }) => {
    await startJourney(page);

    await page.getByRole('button', { name: '星图' }).click();
    await page.locator('#journey-directory').getByRole('button', { name: /永恒星/ }).click();

    await waitForReveal(page, 'eternity');
    await expect(reveal(page).getByRole('heading', { level: 2 })).toHaveText('永恒星');
  });

  test('重复访问已点亮的星：进度不回退，祝福文案不变', async ({ page }) => {
    await startJourney(page);
    const firstBlessing = (await reveal(page).locator('blockquote').innerText()).trim();
    await advance(page, SECOND);
    await expect(progress(page)).toHaveText('02 / 07');

    await page.getByRole('button', { name: '星图' }).click();
    await page.locator('#journey-directory').getByRole('button', { name: /启程星/ }).click();

    await waitForReveal(page, FIRST);
    expect((await reveal(page).locator('blockquote').innerText()).trim()).toBe(firstBlessing);
    // 回到第一颗星不等于进度倒退。
    await expect(progress(page)).toHaveText('02 / 07');
  });

  test('自由探索按钮直接打开星图，且回到星图不丢进度', async ({ page }) => {
    await startJourney(page);
    await advance(page, SECOND);

    await page.getByRole('button', { name: '自由探索' }).click();
    await expect(page.locator('#journey-directory')).toBeVisible();

    await page.getByRole('button', { name: '星图' }).click();
    await expect(page.locator('#journey-directory')).toHaveCount(0);
    await expect(progress(page)).toHaveText('02 / 07');
    await expect(reveal(page)).toHaveAttribute('data-node-id', SECOND);
  });
});

test.describe('走完七颗星', () => {
  test('七颗全部点亮后出现完成界面，并可进入银河入口', async ({ page }) => {
    // 七段行程串行执行，每段 1.5–3.4s，默认 30s 不够。
    //
    // 实测：单跑 49–52 s；同一 worker 里连跑整份 spec 时 78 s；全量并行
    // （4–6 个 headless WebGL 同时渲染，帧率掉到 ~9 fps）会顶到 90 s。
    // 只放宽超时，不动任何断言——飞行时长本身由控制器决定，不受这里影响。
    test.setTimeout(180_000);

    await startJourney(page);

    for (const expected of ['encounter', 'eternity', 'wish', 'fortune', 'courage']) {
      await advance(page, expected);
    }

    // 第七颗：按钮文案变成「完成旅程」。
    await page.getByRole('button', { name: '继续探索' }).click();
    await waitForReveal(page, 'guardian');
    await expect(progress(page)).toHaveText('07 / 07');

    await page.getByRole('button', { name: '完成旅程' }).click();

    const completion = page.getByTestId('journey-complete');
    await expect(completion).toBeVisible();
    await expect(completion.getByRole('heading', { level: 2 })).toContainText('旅程到这里');
    await expect(completion.getByRole('listitem')).toHaveCount(7);

    await page.getByRole('link', { name: '进入银河入口' }).click();
    await expect(page).toHaveURL(/\/entry$/);
    await expect(page.getByRole('heading', { level: 1 })).toContainText('从这里，进入你的星域');
  });
});

test.describe('导航与前进后退', () => {
  test('首页 ↔ 旅程往返，返回首页后星域仍在', async ({ page }) => {
    await startJourney(page);

    await page.goBack();
    await expect(page).toHaveURL(/\/$/);
    await expect(page.getByRole('heading', { level: 1 })).toContainText('给记忆一个');
    await expect(canvas(page)).toBeAttached({ timeout: STAGE_TIMEOUT });

    await page.goForward();
    await expect(page).toHaveURL(/\/journey$/);
    await expect(progress(page)).toHaveText(/07$/);
  });
});

test.describe('手机端', () => {
  test('390×844 触摸完成一段旅程，且没有横向溢出', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto('/');

    const metrics = await page.evaluate(() => ({
      scrollWidth: document.documentElement.scrollWidth,
      innerWidth: window.innerWidth,
    }));
    expect(metrics.scrollWidth).toBeLessThanOrEqual(metrics.innerWidth);

    await page.getByRole('button', { name: '开始探索' }).click();
    await expect(page).toHaveURL(/\/journey$/);

    await waitForReveal(page, FIRST);
    await page.getByRole('button', { name: '继续探索' }).click();
    await waitForReveal(page, SECOND);

    // 触摸端同样不能横向溢出。
    const after = await page.evaluate(() => ({
      scrollWidth: document.documentElement.scrollWidth,
      innerWidth: window.innerWidth,
    }));
    expect(after.scrollWidth).toBeLessThanOrEqual(after.innerWidth);
  });

  test('320×700 小屏揭晓面板完整可读，按钮可点', async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 700 });
    await page.goto('/journey');

    await waitForReveal(page, FIRST);
    const button = page.getByRole('button', { name: '继续探索' });
    await expect(button).toBeVisible();
    await expect(button).toBeInViewport();
  });
});

test.describe('降级路径', () => {
  test('没有环境音乐素材时不出现音乐控件，也不报错', async ({ page }) => {
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(error.message));

    await startJourney(page);

    await expect(page.getByRole('button', { name: /音乐/ })).toHaveCount(0);
    expect(errors).toEqual([]);
  });

  test('WebGL 不可用时给出降级提示，而不是白屏，且旅程仍能推进', async ({ page }) => {
    await page.addInitScript(() => {
      const original = HTMLCanvasElement.prototype.getContext;
      HTMLCanvasElement.prototype.getContext = function patched(
        this: HTMLCanvasElement,
        contextId: string,
        ...rest: unknown[]
      ) {
        if (contextId === 'webgl2' || contextId === 'webgl' || contextId === 'experimental-webgl') {
          return null;
        }
        return (original as (...args: unknown[]) => unknown).call(this, contextId, ...rest);
      } as typeof HTMLCanvasElement.prototype.getContext;
    });

    await page.goto('/journey');

    // 这个状态要等 `JourneyStage`（含 three.js）懒加载块执行完才写得出来。
    // Vite 开发服务器按需编译，并行跑 20 个 worker 时首次转译这个块实测要 4–5s，
    // 默认 5s 期望超时会误判。只放宽等待时间，断言的强度不变。
    const fallback = page.locator('[data-stage-status="unsupported"]');
    await expect(fallback).toBeVisible({ timeout: STAGE_TIMEOUT });
    await expect(fallback).toContainText('简化星空');

    // 关键：没有引擎回调，旅程也必须能走到抵达。
    await waitForReveal(page, FIRST);
    await expect(progress(page)).toHaveText('01 / 07');
  });

  test('系统开启减少动效时仍能完成旅程', async ({ browser }) => {
    const context = await browser.newContext({ reducedMotion: 'reduce' });
    const page = await context.newPage();

    await page.goto('/');
    await page.getByRole('button', { name: '开始探索' }).click();

    await waitForReveal(page, FIRST);
    await advance(page, SECOND);
    await expect(progress(page)).toHaveText('02 / 07');

    await context.close();
  });
});
