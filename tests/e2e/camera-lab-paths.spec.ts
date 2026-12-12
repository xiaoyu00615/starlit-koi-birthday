import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { expect, test, type Page } from '@playwright/test';

/**
 * **真实场景里的 G2 / G4 / G5 运镜预览**（C-R2-INTEGRATION-FIX §5）。
 *
 * 这个用例不看俯视图、也不看预先导出的坐标：它打开真实页面 `/journey`，
 * 用**页面里那台真控制器**飞一段，取真实渲染出来的摄像机画面（主画布）。
 *
 * 本轮改了四件事：
 *
 * 1. 读数改成**独立量测**（`maxSpeed` 现在是「相邻交付位姿 ÷ 真实步长」，
 *    不再是控制器自报的 `currentSpeed`）；
 * 2. 直接把 IF03 要的五个位置写进清单：重播前 / 落位后 / `travelOrbit` 前 /
 *    候选 q=0 / 第一帧——落位与飞行从此在证据里是两条不同的记录；
 * 3. 多拍一张**纯净画面**：关掉全部调试叠加，只剩星空与运镜；
 * 4. 证据落到本轮独立目录（不覆盖上一轮的 `lab/`）。
 *
 * 默认**不落盘**，要出证据就显式给 `M01C3_EVIDENCE_WRITE=1`（命令见证据 README）。
 */

const WRITE = process.env.M01C3_EVIDENCE_WRITE === '1';
const SOURCE_SHA = process.env.M01C3_PROTOTYPE_SHA ?? 'not-recorded';
const GENERATED_AT = process.env.M01C3_PROTOTYPE_AT ?? 'not-recorded';
const OUT_DIR =
  process.env.M01C3_LAB_OUT ?? join('docs', 'evidence', 'm01-camera-03', 'c-r2', 'integration-fix', 'lab');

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
  maxAngularRate: number;
  frames: number;
  seconds: number;
  arrivalStatus: string;
  feasibility: string | null;
  vMax: number | null;
  speedRatio: number | null;
  delivered: { position: [number, number, number]; quaternion: [number, number, number, number] };
  firstFlight: { speed: number; step: number; position: [number, number, number] } | null;
  landing: { from: [number, number, number]; to: [number, number, number]; distance: number; frame: number } | null;
  flightTeleports: Array<{ distance: number; step: number; impliedSpeed: number; progress: number }>;
  identity: {
    planSignature: string;
    planFingerprint: number;
    mappingFingerprint: number;
    lookFieldId: string;
    revision: number;
    strategy: string;
    candidateArcLength: number | null;
    railArcLength: number | null;
  } | null;
  failedConstraints: string[];
};

type PlanView = { path: Array<[number, number]> | null; camera: { x: number; y: number } };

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
      window as unknown as { __MEMORIA_STAGE__?: { getLabMetrics: () => LabMetrics } }
    ).__MEMORIA_STAGE__;
    if (!stage) throw new Error('舞台未暴露 __MEMORIA_STAGE__');
    return stage.getLabMetrics();
  });
}

/**
 * 叠加开关（`data-lab-flag` 是复选框）。
 *
 * 用 DOM 原生 `click()` 而不是 Playwright 的 `check()`：面板 10Hz 刷新，
 * `check()` 的「等元素稳定」会一直等；而原生 click 会走完整激活行为，
 * React 的 `onChange` 照样收到。
 */
async function setFlag(page: Page, tone: string, value: boolean): Promise<void> {
  await page.locator(`[data-lab-flag="${tone}"]`).evaluate((element, wanted) => {
    const input = element as HTMLInputElement;
    if (input.checked !== wanted) input.click();
  }, value);
}

async function pathStartOf(page: Page): Promise<[number, number] | null> {
  return page.evaluate(() => {
    const stage = (
      window as unknown as { __MEMORIA_STAGE__?: { getPlanView: () => PlanView } }
    ).__MEMORIA_STAGE__;
    const view = stage?.getPlanView();
    return view?.path && view.path.length > 0 ? view.path[0] : null;
  });
}

test('G2 / G4 / G5 在同一段航段上的真实运镜预览（独立量测 + 纯净画面）', async ({ page }, testInfo) => {
  // 面板 10Hz 刷新读数，Playwright 的「stable」等待会一直等；点击一律 `dispatchEvent`。
  test.setTimeout(180_000);
  if (WRITE) mkdirSync(OUT_DIR, { recursive: true });

  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(`pageerror: ${error.message}`));
  page.on('console', (message) => {
    if (message.type() === 'error') errors.push(`console: ${message.text()}`);
  });

  await openLab(page);

  // 同一组起终点：guardian → wish（长段 + 发夹弯，最能看出路径差异）。
  await page.selectOption('[data-lab-field="from"]', 'guardian');
  await page.selectOption('[data-lab-field="to"]', 'wish');

  const shots: Array<Record<string, unknown>> = [];

  for (const id of ['G2', 'G4', 'G5'] as const) {
    await page.locator(`[data-lab-path="${id}"]`).dispatchEvent('click');
    await expect(page.locator(`[data-lab-path="${id}"]`)).toHaveAttribute('data-active', '1');
    await page.locator('[data-lab-action="play"]').dispatchEvent('click');

    // 中段：真实摄像机视角 + 左下角俯视轨迹同时入镜。
    await page.waitForTimeout(1800);
    const mid = await metricsOf(page);
    const pathStart = await pathStartOf(page);
    await page.evaluate(() => {
      window.getSelection()?.removeAllRanges();
      document
        .querySelector('[data-testid="camera-lab-metrics"]')
        ?.scrollIntoView({ block: 'start', inline: 'nearest' });
    });
    if (WRITE) {
      await page.screenshot({ path: join(OUT_DIR, `${id.toLowerCase()}-01-midflight.png`) });
    }

    // 等抵达（或如实记录 `exhausted`）：最多 20 s，逐帧问控制器自己的状态。
    const deadline = Date.now() + 20_000;
    let latest = mid;
    while (Date.now() < deadline) {
      latest = await metricsOf(page);
      if (latest.arrivalStatus === 'reached' || latest.arrivalStatus === 'exhausted') break;
      if (!latest.pathId) break;
      await page.waitForTimeout(250);
    }
    await page.evaluate(() => {
      window.getSelection()?.removeAllRanges();
      document
        .querySelector('[data-testid="camera-lab-metrics"]')
        ?.scrollIntoView({ block: 'start', inline: 'nearest' });
    });
    if (WRITE) {
      await page.screenshot({ path: join(OUT_DIR, `${id.toLowerCase()}-02-arrival.png`) });
    }

    // 纯净画面：关掉全部调试叠加，只剩星空与运镜（用户实际看到的那一屏）。
    for (const tone of ['overlay', 'path', 'travel', 'look', 'plan']) {
      await setFlag(page, tone, false);
    }
    await page.waitForTimeout(600);
    if (WRITE) {
      await page.screenshot({ path: join(OUT_DIR, `${id.toLowerCase()}-03-clean.png`) });
    }
    // 复原，免得下一轮从这里开始就看不见叠加。
    for (const tone of ['overlay', 'path', 'travel', 'look', 'plan']) {
      await setFlag(page, tone, true);
    }

    shots.push({
      path: id,
      // IF03 的五个位置：落位与飞行是两条记录，谁也不许冒充谁。
      if03: {
        beforeReplay: latest.landing ? latest.landing.from : null,
        afterLanding: latest.landing ? latest.landing.to : null,
        beforeTravelOrbit: latest.landing ? latest.landing.to : null,
        candidateQ0: pathStart ? [pathStart[0], pathStart[1]] : null,
        firstFrame: latest.firstFlight ? latest.firstFlight.position : null,
        landingDistance: latest.landing ? Number(latest.landing.distance.toFixed(3)) : 0,
      },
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
        // 独立量测（相邻交付位姿 ÷ 真实步长）。
        maxSpeed: Number(latest.maxSpeed.toFixed(2)),
        maxAngularDeg: Number(((latest.maxAngularRate * 180) / Math.PI).toFixed(1)),
        firstFlightSpeed: latest.firstFlight ? Number(latest.firstFlight.speed.toFixed(3)) : null,
        firstFlightStep: latest.firstFlight ? Number(latest.firstFlight.step.toFixed(4)) : null,
        speedRatio: latest.speedRatio === null ? null : Number(latest.speedRatio.toFixed(3)),
        vMax: latest.vMax,
        frames: latest.frames,
        flightTeleports: latest.flightTeleports,
      },
      identity: latest.identity
        ? {
            lookFieldId: latest.identity.lookFieldId,
            planFingerprint: latest.identity.planFingerprint,
            mappingFingerprint: latest.identity.mappingFingerprint,
            candidateArcLength: latest.identity.candidateArcLength,
            railArcLength: latest.identity.railArcLength,
          }
        : null,
      failedConstraints: latest.failedConstraints,
    });

    // 断言的是**契约**，不是「好看」。
    expect(mid.pathId).toBe(id);
    expect(mid.planSeconds).toBeGreaterThan(1);
    expect(Number.isFinite(mid.progress)).toBe(true);
    expect(['reached', 'settling', 'exhausted', 'none']).toContain(latest.arrivalStatus);
    // 首帧必须被**计入**预算，而且不许把落位当速度：它的速度要小于上限。
    expect(latest.firstFlight, `${id} 没有任何一帧交付`).not.toBeNull();
    expect(latest.firstFlight!.speed, `${id} 首帧速度超过上限`).toBeLessThan(40 * 1.05);
    // 飞行途中不得出现「一帧跨一段」的位移；落位只允许出现在 `landing` 里。
    expect(latest.flightTeleports, `${id} 飞行中出现瞬移`).toEqual([]);
  }

  const manifest = {
    stage: 'M01-CAMERA-03-C-R2-INTEGRATION-FIX',
    sourceSha: SOURCE_SHA,
    generatedAt: GENERATED_AT,
    segment: 'guardian→wish',
    viewport: testInfo.project.use.viewport ?? null,
    // 读数口径写死在证据里：后来的人不必猜「maxSpeed 是谁算的」。
    metricSource: 'delivered-pose delta / real step（独立量测；不等于 currentSpeed）',
    shots,
    errors,
  };
  if (WRITE) {
    writeFileSync(join(OUT_DIR, 'screenshots.json'), `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
  }

  expect(errors, `页面出现 JS 错误：${errors.join(' | ')}`).toEqual([]);
  expect(shots.length).toBe(3);
});
