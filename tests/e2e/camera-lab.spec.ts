import { expect, test, type Page } from '@playwright/test';

/**
 * Camera Lab 端到端验收（M01-CAMERA-01 / 阶段 D）。
 *
 * 这些用例盯的是三条**只有真浏览器才暴露**的边界：
 *   1. 拖滑块不许让镜头瞬移（参数只影响后续帧，不重算已算好的终点朝向）；
 *   2. 调试叠加关掉之后，叠加层必须真的不画（不是把 canvas 藏起来）；
 *   3. 需要重建轨道计划的几何参数必须老实说「刷新后生效」，并且刷新后确实生效。
 *
 * 另外两条是数据边界：导入非法 JSON 必须显示拒绝原因且不改动参数；
 * 工作台参数只能落在自己的 localStorage 键里，不许污染用户旅程存档。
 *
 * 面板只在开发模式 / 证据构建里挂载，这里跑的就是 Vite dev server，
 * 因此它一定在场——如果哪天门被拆了，这一整个文件会立刻红。
 */

const STAGE_TIMEOUT = 30_000;
const LAB_KEY = 'memoria.camera-lab.tuning.v1';
const JOURNEY_KEY = 'memoria.journey.v1';

const canvas = (page: Page) => page.locator('canvas[data-stage="starfield"]');
const panel = (page: Page) => page.getByTestId('camera-lab-panel');
const readout = (page: Page) => page.getByTestId('camera-lab-readout');
const report = (page: Page) => page.getByTestId('camera-lab-report');
const slider = (page: Page, key: string) => page.locator(`input[data-lab-key="${key}"]`);

/**
 * 打开首页，等到舞台与工作台都在场，并展开面板。
 *
 * 面板默认折叠：它挂在 body 的最高层，展开着进来会把揭晓卡片和导航罩住。
 * 所以这里显式点一次「展开」——顺便也就是「工作台不会挡路」的反向验证。
 */
async function openLab(page: Page) {
  await page.goto('/');
  await expect(canvas(page)).toBeAttached({ timeout: STAGE_TIMEOUT });
  await expect(panel(page)).toBeVisible({ timeout: STAGE_TIMEOUT });
  await expandLab(page);
}

/** 折叠状态下点开面板（已展开就什么都不做）。 */
async function expandLab(page: Page) {
  if ((await panel(page).getAttribute('data-open')) !== '1') {
    await page.locator('[data-lab-action="collapse"]').click();
  }
  await expect(panel(page)).toHaveAttribute('data-open', '1');
}

/**
 * range 输入用原生 setter + input 事件驱动，不走 `fill()`：
 * range 上没有「填值」语义，点击拖拽又受元素位置与 DPR 影响，不稳定。
 */
async function setSlider(page: Page, key: string, value: number) {
  await page.evaluate(
    ([sliderKey, next]) => {
      const el = document.querySelector<HTMLInputElement>(`input[data-lab-key="${sliderKey}"]`);
      if (!el) throw new Error(`找不到滑块 ${sliderKey}`);
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
      setter?.call(el, String(next));
      el.dispatchEvent(new Event('input', { bubbles: true }));
      el.dispatchEvent(new Event('change', { bubbles: true }));
    },
    [key, value] as const,
  );
}

/** 从舞台读一份位姿（位置 + 朝向 + 进度）。 */
async function pose(page: Page) {
  return page.evaluate(() => {
    const stage = (window as unknown as { __MEMORIA_STAGE__?: { getPoseSnapshot(): unknown } })
      .__MEMORIA_STAGE__;
    if (!stage) throw new Error('舞台未暴露');
    return stage.getPoseSnapshot() as {
      position: [number, number, number];
      quaternion: [number, number, number, number];
      progress: number | null;
    };
  });
}

/** 叠加层上有没有真的画东西：统计非透明像素数量。 */
async function paintedPixels(page: Page) {
  return page.evaluate(() => {
    const el = document.querySelector<HTMLCanvasElement>('[data-testid="camera-lab-overlay"]');
    if (!el) return -1;
    const ctx = el.getContext('2d');
    if (!ctx) return -1;
    const pixels = ctx.getImageData(0, 0, el.width, el.height).data;
    let painted = 0;
    for (let i = 3; i < pixels.length; i += 4) {
      if ((pixels[i] ?? 0) > 0) painted += 1;
    }
    return painted;
  });
}

/**
 * 首页 → 走到第一颗星 → 起飞去第二颗，然后**等飞行真的开始**再冻结镜头。
 *
 * 顺序不能省：`pauseTravel()` 早于起飞会被 `travelTo` 的重置冲掉，
 * 于是「暂停」变成空操作，镜头继续走——这条断言就变成了假失败。
 */
async function startFlying(page: Page) {
  await page.getByRole('button', { name: '开始探索' }).click();
  await expect(page).toHaveURL(/\/journey$/);
  await expect(page.getByTestId('node-reveal')).toBeVisible({ timeout: 25_000 });

  await page.getByRole('button', { name: '继续探索' }).click();

  await expect
    .poll(() => readFlag(page, 'traveling'), { timeout: 15_000 })
    .toBe(true);

  await page.evaluate(() => {
    (
      window as unknown as { __MEMORIA_STAGE__?: { pauseTravel(): void } }
    ).__MEMORIA_STAGE__?.pauseTravel();
  });

  await expect.poll(() => readFlag(page, 'paused'), { timeout: 10_000 }).toBe(true);

  // 暂停标志先落地，画面上那一帧还是暂停前的位姿；等一帧再取基准。
  // 探针实测：暂停后位姿完全不动（railU、位置、四元数逐位相同），所以这 250ms
  // 只是「等最后那一帧」，不是「等它慢慢收敛」。
  await page.waitForTimeout(250);
}

/** 读舞台快照里的一个布尔位。 */
async function readFlag(page: Page, key: 'traveling' | 'paused') {
  return page.evaluate((field) => {
    const stage = (
      window as unknown as {
        __MEMORIA_STAGE__?: { getCameraSnapshot(): Record<string, unknown> };
      }
    ).__MEMORIA_STAGE__;
    return stage ? stage.getCameraSnapshot()[field] === true : false;
  }, key);
}

test.describe('Camera Lab：开发模式工作台', () => {
  test('面板挂载、参数齐全，读数与叠加层都在跑', async ({ page }) => {
    await openLab(page);

    // 六个分组、18 条可调参数（镜头 1 / 速度时长 4 / 前视 5 / 朝向 2 / 伴轨 4 / 抵达 2）。
    await expect(panel(page).locator('input[data-lab-key]')).toHaveCount(18);

    // 读数：阶段、进度、速度、前视误差、角速度都要有值（不是占位符）。
    await expect(readout(page)).toContainText('阶段', { timeout: 10_000 });
    await expect(readout(page)).toContainText('前视误差');
    await expect(readout(page)).toContainText('FPS');

    // 叠加层默认开着：等它画出非透明像素（10Hz 采样 + 首帧投影）。
    await expect.poll(() => paintedPixels(page), { timeout: 10_000 }).toBeGreaterThan(0);
  });

  test('拖滑块不改当前位姿：参数只影响后续帧，不瞬移', async ({ page }) => {
    await openLab(page);
    await startFlying(page);

    const before = await pose(page);

    // 三项分属不同层：速度（运动）、角速度上限（朝向）、前视距离（构图）。
    // 任何一项若触发「终点朝向重算」，镜头都会当场跳一下。
    await setSlider(page, 'cruiseSpeed', 40);
    await setSlider(page, 'orientation.maxTurnRate', 3.2);
    await setSlider(page, 'lookAhead.base', 14);

    // 给足时间让 rAF 跑过若干帧：位置与朝向必须一个比特都没动。
    await page.waitForTimeout(500);
    const after = await pose(page);

    expect(after.position).toEqual(before.position);
    expect(after.quaternion).toEqual(before.quaternion);

    // 而且不是「把舞台冻死」换来的：继续之后进度真的往前走。
    await page.evaluate(() => {
      const stage = (
        window as unknown as { __MEMORIA_STAGE__?: { resumeTravel(): void; getCameraSnapshot(): { progress: number } } }
      ).__MEMORIA_STAGE__;
      stage?.resumeTravel();
    });
    await expect
      .poll(async () => (await pose(page)).progress ?? 0, { timeout: 10_000 })
      .toBeGreaterThan(0.2);
  });

  test('关掉调试叠加后叠加层真的清空', async ({ page }) => {
    await openLab(page);
    await expect.poll(() => paintedPixels(page), { timeout: 10_000 }).toBeGreaterThan(0);

    await page.locator('input[data-lab-flag="overlay"]').uncheck();

    // 关掉不是「隐藏」，是这一帧起不再计算也不再绘制。
    await expect.poll(() => paintedPixels(page), { timeout: 10_000 }).toBe(0);

    await page.locator('input[data-lab-flag="overlay"]').check();
    await expect.poll(() => paintedPixels(page), { timeout: 10_000 }).toBeGreaterThan(0);
  });

  test('单个开关只摘掉自己那条分支', async ({ page }) => {
    await openLab(page);
    await expect.poll(() => paintedPixels(page), { timeout: 10_000 }).toBeGreaterThan(0);

    const all = await paintedPixels(page);

    await page.locator('input[data-lab-flag="look"]').uncheck();
    await expect.poll(() => paintedPixels(page), { timeout: 10_000 }).toBeLessThan(all);

    const withoutLook = await paintedPixels(page);
    expect(withoutLook).toBeGreaterThan(0);

    // 再摘掉路径标向：只剩镜头与前进方向两条，像素数还要再降。
    await page.locator('input[data-lab-flag="path"]').uncheck();
    await expect.poll(() => paintedPixels(page), { timeout: 10_000 }).toBeLessThan(withoutLook);
  });

  test('导入非法 JSON：显示拒绝原因，参数一项都不改', async ({ page }) => {
    await openLab(page);

    const fovBefore = await slider(page, 'fov').inputValue();

    await page.getByTestId('camera-lab-json').fill('{"fov": 9999, "nope": 1}');
    await page.locator('[data-lab-action="import"]').click();

    await expect(report(page)).toBeVisible();
    await expect(report(page)).toHaveAttribute('data-ok', '0');
    // 原因要指到具体字段，而不是一句「导入失败」。
    await expect(report(page)).toContainText('fov');
    await expect(report(page)).toContainText('nope');

    expect(await slider(page, 'fov').inputValue()).toBe(fovBefore);
  });

  test('几何参数提示刷新后生效，刷新后确实生效', async ({ page }) => {
    await openLab(page);

    const bound = await slider(page, 'arrivalDistance').evaluate((el) => {
      const input = el as HTMLInputElement;
      return { min: Number(input.min), max: Number(input.max) };
    });
    const requested = bound.min + (bound.max - bound.min) * 0.25;

    await setSlider(page, 'arrivalDistance', requested);

    // 滑块按 step 取整，浏览器接受的值才是「真的生效的那个值」。
    const accepted = await slider(page, 'arrivalDistance').inputValue();
    expect(Number(accepted)).toBeCloseTo(requested, 1);

    // 不许假装已经生效：面板要明确说要重建轨道计划。
    await expect(page.getByTestId('camera-lab-pending')).toBeVisible();
    await expect(page.getByTestId('camera-lab-pending')).toContainText('刷新页面后生效');

    await page.reload();
    await expect(panel(page)).toBeVisible({ timeout: STAGE_TIMEOUT });
    await expandLab(page);

    expect(await slider(page, 'arrivalDistance').inputValue()).toBe(accepted);

    // 收拾干净，别把这条改动留给后面的用例。
    await page.locator('[data-lab-action="reset"]').click();
    await expect(page.getByTestId('camera-lab-pending')).toHaveCount(0);
  });

  test('工作台参数只落在自己的键里，不动用户旅程存档', async ({ page }) => {
    await openLab(page);
    await startFlying(page);

    const journeyBefore = await page.evaluate((key) => sessionStorage.getItem(key), JOURNEY_KEY);

    await setSlider(page, 'cruiseSpeed', 38);
    await setSlider(page, 'companion.midLateral', 4);
    await page.waitForTimeout(200);

    const stored = await page.evaluate(
      ([labKey, journeyKey]) => ({
        lab: localStorage.getItem(labKey),
        journey: sessionStorage.getItem(journeyKey),
      }),
      [LAB_KEY, JOURNEY_KEY] as const,
    );

    expect(stored.lab).not.toBeNull();
    expect(stored.lab).toContain('cruiseSpeed');
    expect(stored.journey).toBe(journeyBefore);

    await page.evaluate((key) => localStorage.removeItem(key), LAB_KEY);
  });
});
