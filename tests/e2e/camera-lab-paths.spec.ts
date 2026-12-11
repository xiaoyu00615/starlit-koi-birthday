import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { expect, test, type Page } from '@playwright/test';

/**
 * **真实场景里的 G2 / G4 / G5 运镜预览**（C-R2-REVIEW-FIX §4）。
 *
 * 这个用例不看俯视图，也不看预先导出的坐标：它打开真实页面、用**页面里那台
 * 真控制器**飞一段，取的是真实渲染出来的摄像机画面（主画布）与右下角俯视轨迹。
 *
 * 证据写到 `docs/evidence/m01-camera-03/c-r2/lab/`（可用 `M01C3_LAB_OUT` 覆盖），
 * 并附一份 `screenshots.json` 清单，`sourceSha` / `generatedAt` 与生成器**同源常量**，
 * 免得截图与数据各说各的版本。
 */

const SOURCE_SHA = process.env.M01C3_PROTOTYPE_SHA ?? '57f61e506570ee33be1f6c20e6e02f1dc1c53029';
const GENERATED_AT = process.env.M01C3_PROTOTYPE_AT ?? '2026-12-11T00:00:00.000Z';
const OUT_DIR = process.env.M01C3_LAB_OUT ?? join('docs', 'evidence', 'm01-camera-03', 'c-r2', 'lab');

const STAGE_TIMEOUT = 30_000;

const canvas = (page: Page) => page.locator('canvas[data-stage="starfield"]');
const panel = (page: Page) => page.getByTestId('camera-lab-panel');

type LabMetrics = {
  pathId: string;
  planSeconds: number;
  remainingSeconds: number;
  progress: number;
  speed: number;
  maxSpeed: number;
  maxSpeedSteady: number;
  firstFrameSpeed: number;
  maxAngularRate: number;
  arrivalStatus: string;
  feasibility: string | null;
};

async function openLab(page: Page): Promise<void> {
  await page.goto('/journey');
  await expect(canvas(page)).toBeAttached({ timeout: STAGE_TIMEOUT });
  await expect(panel(page)).toBeVisible({ timeout: STAGE_TIMEOUT });
  if ((await panel(page).getAttribute('data-open')) !== '1') {
    await page.locator('[data-lab-action="collapse"]').dispatchEvent('click');
  }
  await expect(panel(page)).toHaveAttribute('data-open', '1');
  await expect(page.getByTestId('camera-lab-path')).toBeVisible();
}

async function metricsOf(page: Page): Promise<LabMetrics> {
  return page.evaluate(() => {
    const stage = (
      window as unknown as {
        __MEMORIA_STAGE__?: {
          getLabMetrics: () => LabMetrics;
        };
      }
    ).__MEMORIA_STAGE__;
    if (!stage) throw new Error('舞台未暴露 __MEMORIA_STAGE__');
    return stage.getLabMetrics();
  });
}

test('G2 / G4 / G5 在同一段航段上的真实运镜预览（含俯视轨迹）', async ({ page }, testInfo) => {
  // 工作台以 10Hz 刷新读数，面板元素在并发负载下可能一直「不稳定」，
  // Playwright 默认的稳定等待会等满 60 s。这里放宽总时长，点击一律走
  // `dispatchEvent`（按钮本来就是 DOM 事件驱动，不需要命中测试）。
  test.setTimeout(120_000);
  mkdirSync(OUT_DIR, { recursive: true });

  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(`pageerror: ${error.message}`));
  page.on('console', (message) => {
    if (message.type() === 'error') errors.push(`console: ${message.text()}`);
  });

  await openLab(page);

  // 同一组起终点：guardian → wish（L40，长段 + 发夹弯，最能看出路径差异）。
  await page.selectOption('[data-lab-field="from"]', 'guardian');
  await page.selectOption('[data-lab-field="to"]', 'wish');

  const shots: Array<Record<string, unknown>> = [];

  for (const id of ['G2', 'G4', 'G5'] as const) {
    await page.locator(`[data-lab-path="${id}"]`).dispatchEvent('click');
    await expect(page.locator(`[data-lab-path="${id}"]`)).toHaveAttribute('data-active', '1');
    await page.locator('[data-lab-action="play"]').dispatchEvent('click');

    // 中段：真实摄像机视角 + 右下角俯视轨迹同时入镜。
    await page.waitForTimeout(1800);
    const mid = await metricsOf(page);
    // 清掉点击带来的文本选区：否则截图里会有一条被选中的高亮。
    // 点「播放」时 Playwright 会把按钮滚进视口，面板因此滚到中段；
    // 截图前把读数块滚回顶部，让「当前路径 / 计划 / 剩余 / 峰值 / 可行性」都在画面里。
    await page.evaluate(() => {
      window.getSelection()?.removeAllRanges();
      document.querySelector('[data-testid="camera-lab-metrics"]')?.scrollIntoView({ block: 'start', inline: 'nearest' });
    });
    await page.screenshot({ path: join(OUT_DIR, `${id.toLowerCase()}-01-midflight.png`) });

    // 等抵达（或如实记录 `exhausted`）：最多 20 s，逐帧问控制器自己的状态。
    const deadline = Date.now() + 20_000;
    let latest = mid;
    while (Date.now() < deadline) {
      latest = await metricsOf(page);
      if (latest.arrivalStatus === 'reached' || latest.arrivalStatus === 'exhausted') break;
      if (!latest.pathId) break;
      await page.waitForTimeout(250);
    }
    // 点「播放」时 Playwright 会把按钮滚进视口，面板因此滚到中段；
    // 截图前把读数块滚回顶部，让「当前路径 / 计划 / 剩余 / 峰值 / 可行性」都在画面里。
    await page.evaluate(() => {
      window.getSelection()?.removeAllRanges();
      document.querySelector('[data-testid="camera-lab-metrics"]')?.scrollIntoView({ block: 'start', inline: 'nearest' });
    });
    await page.screenshot({ path: join(OUT_DIR, `${id.toLowerCase()}-02-arrival.png`) });

    shots.push({
      path: id,
      midflight: {
        progress: Number(mid.progress.toFixed(3)),
        speed: Number(mid.speed.toFixed(2)),
        arrivalStatus: mid.arrivalStatus,
        feasibility: mid.feasibility,
      },
      arrival: {
        progress: Number(latest.progress.toFixed(3)),
        arrivalStatus: latest.arrivalStatus,
        feasibility: latest.feasibility,
        planSeconds: Number(latest.planSeconds.toFixed(2)),
        maxSpeed: Number(latest.maxSpeed.toFixed(2)),
        maxSpeedSteady: Number(latest.maxSpeedSteady.toFixed(2)),
        firstFrameSpeed: Number(latest.firstFrameSpeed.toFixed(2)),
        maxAngularDeg: Number(((latest.maxAngularRate * 180) / Math.PI).toFixed(1)),
      },
    });

    // 断言的是**契约**，不是「好看」：路径真的换了、控制器真的在跑、状态可读。
    expect(mid.pathId).toBe(id);
    expect(mid.planSeconds).toBeGreaterThan(1);
    expect(Number.isFinite(mid.progress)).toBe(true);
    expect(['reached', 'settling', 'exhausted', 'none']).toContain(latest.arrivalStatus);
  }

  const manifest = {
    stage: 'M01-CAMERA-03-C-R2-REVIEW-FIX',
    sourceSha: SOURCE_SHA,
    generatedAt: GENERATED_AT,
    segment: 'guardian→wish',
    viewport: testInfo.project.use.viewport ?? null,
    shots,
    errors,
  };
  writeFileSync(join(OUT_DIR, 'screenshots.json'), `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');

  expect(errors, `页面出现 JS 错误：${errors.join(' | ')}`).toEqual([]);
  expect(shots.length).toBe(3);
});
