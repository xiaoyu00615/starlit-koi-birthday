import { expect, test, type Page } from '@playwright/test';

/**
 * 反向穿越的**真实浏览器**指标（M01-CAMERA-02）。
 *
 * 为什么不能只看录像：录像只能证明「看起来还行」，证明不了
 * 「巡航前视误差峰 ≤ 30°、均值 ≤ 15°、超 40° 持续 ≤ 0.2 秒」。
 * 这里在真浏览器里逐帧采样舞台快照，用与单元测试**同一口径**
 * （`CameraLegTrace` 的窗口定义）算同一组数，于是：
 *
 * - 引擎层（`src/engine/camera/CameraComparison.test.ts`）证明「方案本身有效」；
 * - 这里证明「**产品真的这么跑**」——参数走 UI、飞行走渲染循环、指标走快照。
 *
 * 08 = guardian → wish（反向穿越两处急弯）。它是当前最坏的一条路：
 * 折角 151.5° 被压进半径 0.34 的圆弧，按巡航速度走要求 2000°/s 以上的角速度，
 * 而上限是 95°/s。
 */

const STAGE_TIMEOUT = 30_000;
const JOURNEY_KEY = 'memoria.journey.v1';
const LAB_KEY = 'memoria.camera-lab.tuning.v1';

const canvas = (page: Page) => page.locator('canvas[data-stage="starfield"]');
const panel = (page: Page) => page.getByTestId('camera-lab-panel');

type Sample = {
  /** 相对第一帧的秒数。 */
  t: number;
  lookErrorDeg: number;
  progress: number;
  angularSpeedDeg: number | null;
  introEnd: number;
  outroStart: number;
  traveling: boolean;
  arrivalSnapDeg: number;
};

type TraceMetrics = {
  frames: number;
  duration: number;
  cruisePeak: number;
  cruiseMean: number;
  sustainedOver40: number;
  allPeak: number;
  /** 巡航窗口内的角速度峰（全场峰值会含「落位到起点」那一次瞬移）。 */
  cruiseMaxAngular: number;
  arrivalSnap: number;
};

/** 与 `CameraLegTrace.summarize` 同口径：巡航窗口 = (introEnd, outroStart)。 */
function metricsOf(samples: Sample[]): TraceMetrics {
  const cruise = samples.filter((s) => s.traveling && s.progress > s.introEnd && s.progress < s.outroStart);
  const usable = cruise.filter((s) => Number.isFinite(s.lookErrorDeg));

  let peak = 0;
  let sum = 0;
  let run = 0;
  let sustained = 0;
  let angular = 0;
  let previousTime = usable[0]?.t ?? 0;

  for (const sample of usable) {
    peak = Math.max(peak, sample.lookErrorDeg);
    sum += sample.lookErrorDeg;

    const dt = Math.max(0, sample.t - previousTime);
    previousTime = sample.t;

    angular = Math.max(angular, sample.angularSpeedDeg ?? 0);

    if (sample.lookErrorDeg > 40) {
      run += dt;
      sustained = Math.max(sustained, run);
    } else {
      run = 0;
    }
  }

  return {
    frames: samples.length,
    duration: samples.length > 1 ? samples[samples.length - 1]!.t : 0,
    cruisePeak: peak,
    cruiseMean: usable.length > 0 ? sum / usable.length : 0,
    sustainedOver40: sustained,
    allPeak: samples.reduce((max, item) => Math.max(max, item.lookErrorDeg), 0),
    cruiseMaxAngular: angular,
    arrivalSnap: samples.reduce((max, item) => Math.max(max, item.arrivalSnapDeg), 0),
  };
}

async function openLab(page: Page) {
  await page.goto('/');
  await expect(canvas(page)).toBeAttached({ timeout: STAGE_TIMEOUT });
  await expect(panel(page)).toBeVisible({ timeout: STAGE_TIMEOUT });

  if ((await panel(page).getAttribute('data-open')) !== '1') {
    await page.locator('[data-lab-action="collapse"]').click();
  }
  await expect(panel(page)).toHaveAttribute('data-open', '1');
}

/** range 输入用原生 setter 驱动（与 camera-lab.spec 同一手法）。 */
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

/** 装一个 rAF 采样器：每帧记一条舞台快照，直到航段结束。 */
async function startSampling(page: Page) {
  await page.evaluate(() => {
    const stage = (
      window as unknown as {
        __MEMORIA_STAGE__?: { getCameraSnapshot(): Record<string, unknown> };
      }
    ).__MEMORIA_STAGE__;
    if (!stage) throw new Error('舞台未暴露');

    const samples: unknown[] = [];
    (window as unknown as { __SAMPLES__: unknown[] }).__SAMPLES__ = samples;
    const started = performance.now();

    const tick = () => {
      const snapshot = stage.getCameraSnapshot() as {
        lookErrorDeg: number;
        progress: number;
        angularSpeedDeg: number | null;
        traveling: boolean;
        arrivalSnapDeg: number;
        blendWindows: { introEnd: number; outroStart: number };
      };

      samples.push({
        t: (performance.now() - started) / 1000,
        lookErrorDeg: snapshot.lookErrorDeg,
        progress: snapshot.progress,
        angularSpeedDeg: snapshot.angularSpeedDeg,
        introEnd: snapshot.blendWindows.introEnd,
        outroStart: snapshot.blendWindows.outroStart,
        traveling: snapshot.traveling,
        arrivalSnapDeg: snapshot.arrivalSnapDeg,
      });

      if (samples.length < 20_000) requestAnimationFrame(tick);
    };

    requestAnimationFrame(tick);
  });
}

async function stopSampling(page: Page): Promise<Sample[]> {
  return page.evaluate(() => {
    const samples = (window as unknown as { __SAMPLES__?: Sample[] }).__SAMPLES__ ?? [];
    (window as unknown as { __SAMPLES__?: Sample[] }).__SAMPLES__ = [];
    return samples;
  });
}

/** 选起点 / 终点，播放，采完整段，返回指标。 */
async function flyAndMeasure(page: Page, from: string, to: string): Promise<TraceMetrics> {
  await page.selectOption('[data-lab-field="from"]', from);
  await page.selectOption('[data-lab-field="to"]', to);
  await expect(page.getByTestId('camera-lab-direction')).not.toHaveText('—');

  await startSampling(page);
  await page.locator('[data-lab-action="play"]').click();

  // 起飞：先等 traveling 变 true（避免采样窗口早于起飞）。
  await expect
    .poll(() =>
      page.evaluate(() => {
        const stage = (
          window as unknown as { __MEMORIA_STAGE__?: { getCameraSnapshot(): { traveling: boolean } } }
        ).__MEMORIA_STAGE__;
        return stage ? stage.getCameraSnapshot().traveling : false;
      }),
      { timeout: 10_000 },
    )
    .toBe(true);

  // 落地：traveling 变 false。
  await expect
    .poll(
      () =>
        page.evaluate(() => {
          const stage = (
            window as unknown as { __MEMORIA_STAGE__?: { getCameraSnapshot(): { traveling: boolean } } }
          ).__MEMORIA_STAGE__;
          return stage ? stage.getCameraSnapshot().traveling : true;
        }),
      { timeout: 30_000 },
    )
    .toBe(false);

  const samples = await stopSampling(page);
  expect(samples.length).toBeGreaterThan(60);

  return metricsOf(samples);
}

test.describe('M01-CAMERA-02：反向穿越的真实浏览器指标', () => {
  test('08 反向：现状（等速）在巡航段明显跟丢，热弯处前视误差过百', async ({ page }) => {
    await openLab(page);
    await setSlider(page, 'speedShaping', 0);

    const metrics = await flyAndMeasure(page, 'guardian', 'wish');
    console.log('[08 现状]', metrics);
    test.info().annotations.push({
      type: 'metrics',
      description: JSON.stringify({ kind: 'browser-leg', leg: '08', variant: 'baseline', ...metrics }),
    });

    // 判据：峰 ≤ 30°。现状远不及——这正是本次要修的东西。
    expect(metrics.cruisePeak).toBeGreaterThan(30);
    // 而且不是一瞬：超 40° 的持续偏差远超 0.2 秒。
    expect(metrics.sustainedOver40).toBeGreaterThan(0.2);
  });

  test('08 反向：打开曲率自适应速度后，三项判据在浏览器里全部达标', async ({ page }) => {
    await openLab(page);
    await setSlider(page, 'speedShaping', 4.5);

    const metrics = await flyAndMeasure(page, 'guardian', 'wish');
    console.log('[08 方案 A]', metrics);
    test.info().annotations.push({
      type: 'metrics',
      description: JSON.stringify({ kind: 'browser-leg', leg: '08', variant: 'curveSpeed', ...metrics }),
    });

    expect(metrics.cruisePeak).toBeLessThanOrEqual(30);
    expect(metrics.cruiseMean).toBeLessThanOrEqual(15);
    expect(metrics.sustainedOver40).toBeLessThanOrEqual(0.2);
    // 末帧不许硬转：一帧 60fps 的限速步长约 1.6°，对齐幅度必须远小于它。
    expect(metrics.arrivalSnap).toBeLessThan(1.6);
    // 巡航段任何一帧的角速度都不许越界（95°/s + 采样噪声）。
    // 只判巡航窗口：起飞前那一次「落到起点」是设计允许的瞬移，
    // 它落在两帧之间，会被读成一个巨大的角速度，那不是飞行中的越界。
    expect(metrics.cruiseMaxAngular).toBeLessThan(95 + 5);
  });
});

test.describe('M01-CAMERA-02：确定性重置', () => {
  test('清除旅程存档只清旅程：路线、种子、镜头参数都不动', async ({ page }) => {
    await openLab(page);

    // 先造一点状态：固定种子 + 改一个镜头参数。
    await page.fill('[data-lab-field="seed"]', '20260421');
    await page.locator('[data-lab-action="seed-apply"]').click();
    await setSlider(page, 'lookAhead.base', 8);

    const order = await page.getByTestId('camera-lab-order').textContent();
    const storedTuning = await page.evaluate((key) => localStorage.getItem(key), LAB_KEY);
    expect(order).toBeTruthy();

    await page.locator('[data-lab-action="journey-reset"]').click();

    // 旅程存档没了。
    await expect
      .poll(() => page.evaluate((key) => localStorage.getItem(key), JOURNEY_KEY))
      .toBeNull();

    // 路线与镜头参数原样保留（这是「四类操作互不误伤」里最容易搞错的一条）。
    await expect(page.getByTestId('camera-lab-order')).toHaveText(order!);
    expect(await page.evaluate((key) => localStorage.getItem(key), LAB_KEY)).toBe(storedTuning);

    // 清完还能从头开始。
    await expect(page.getByRole('button', { name: '开始探索' })).toBeVisible();
  });

  test('固定种子重启给出同一条路线，随机路线给出另一条', async ({ page }) => {
    await openLab(page);

    const readOrder = () => page.getByTestId('camera-lab-order').textContent();

    await page.fill('[data-lab-field="seed"]', '20260421');
    await page.locator('[data-lab-action="seed-apply"]').click();
    const fixed = await readOrder();

    await page.locator('[data-lab-action="seed-apply"]').click();
    expect(await readOrder()).toBe(fixed);

    // 随机种子：七颗星是同一组，顺序应当不同（同一种子下顺序唯一）。
    for (let attempt = 0; attempt < 6; attempt += 1) {
      await page.locator('[data-lab-action="seed-random"]').click();
      const shuffled = await readOrder();
      expect(shuffled).not.toBeNull();
      // 集合不变：仍然是七颗星。
      expect(new Set(shuffled!.split(' → ')).size).toBe(7);
      if (shuffled !== fixed) return;
    }

    // 六次都撞上同一条路线：概率极低，但真发生了说明随机源坏了。
    throw new Error('随机路线连续六次与固定种子路线相同，随机源可疑');
  });
});
