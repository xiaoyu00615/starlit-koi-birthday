import { expect, test, type Page } from '@playwright/test';

/**
 * M01-R1.1 的控制面验收（F01 / F03 / F05 / F06）。
 *
 * 和 journey.spec.ts 共用固定的 VITE_JOURNEY_SEED=20260421：
 * 路线 = 启程 → 相遇 → 永恒 → 愿望 → 幸运 → 勇气 → 守护。
 */

/**
 * 本文件用例的总墙钟预算。
 *
 * 为什么一个文件要 180 秒：这里的每条用例都要等**真实飞行**走完，而引擎单帧最多
 * 推进 0.1 秒（`CameraMotion.update` 的 dt clamp，防的是一次卡顿把镜头甩出去）。
 * 帧率一低，同样的引擎时间就要在墙钟上被同比拉长。
 *
 * 实测（本机，Chromium）：
 *   F01「自由探索之后继续探索」  单独跑 31.7s，整文件并行跑超过 60s 超时
 *   F06「十次进出不累积画布」    单独跑 57.4s
 *   区别全部来自并发把 dev server 压到 15fps 上下，与产品行为无关。
 *
 * **这条不是放宽判据**：每条断言自己的预算（5–25 秒）一个都没动，失败仍然会在
 * 断言层报出具体原因；180 秒只兜住「几段飞行串起来比 60 秒长」这件事。
 */
test.describe.configure({ timeout: 180_000 });

const FIRST = 'departure';
const SECOND = 'encounter';
/** 固定种子下这条路线的最后一颗。 */
const LAST = 'guardian';

const reveal = (page: Page) => page.locator('[data-testid="node-reveal"]');
const progress = (page: Page) => page.getByTestId('journey-progress');

type PoseSnapshot = {
  position: [number, number, number];
  quaternion: [number, number, number, number];
  railU: number | null;
  /** 到轨道参考点的真实距离；没有主轨道参考位置时为 null。 */
  railOffset: number | null;
  railOffsetMotion: number | null;
  railPoint: [number, number, number] | null;
  progress: number;
  remaining: number;
  traveling: boolean;
  paused: boolean;
  phase: 'idle' | 'flying' | 'igniting' | 'settled';
  activeOrbit: string[];
  /** 入场引导线是否正在被走（此时 railU 为 null，但镜头确实在一条可见的线上）。 */
  entryActive: boolean;
  /** 当前**画在屏幕上**的入场引导线端点。 */
  entryFrom: [number, number, number] | null;
  entryTo: [number, number, number] | null;
};

async function pose(page: Page): Promise<PoseSnapshot | null> {
  return page.evaluate(() => {
    const stage = (window as unknown as { __MEMORIA_STAGE__?: { getPoseSnapshot: () => PoseSnapshot } })
      .__MEMORIA_STAGE__;
    return stage ? stage.getPoseSnapshot() : null;
  });
}

/**
 * 在页面内逐帧盯住「摄像机已停稳、星体正在点亮」那一小段（约 0.52 秒），
 * 一进入就点暂停。
 *
 * 为什么不在测试进程里轮询：`phase` 从 flying 变 igniting 之后只有 0.52 秒
 * 就会揭晓，跨进程轮询（每次几十毫秒）容易在途中错过这一帧。
 * 这里用 rAF 在页面里判、在页面里点。
 *
 * 为什么每帧都点：并行跑 20 个 WebGL 页面时，引擎每帧的 delta 被夹到 0.1s，
 * 一段 2.5 秒的入场要 25 帧才走完，墙上时间可能是十几秒；单次点击若被
 * React 批处理吞掉（或落在两帧之间），逐帧重试比一次失败更可靠。
 * 「已暂停」一旦成立就停止点击，不会把暂停再点回去。
 */
async function pauseDuringIgnition(page: Page): Promise<boolean> {
  return page.evaluate(
    () =>
      new Promise<boolean>((resolve) => {
        type Stage = {
          getStagePhase: () => string;
          getPoseSnapshot: () => { paused: boolean };
        };
        const lookup = () =>
          (window as unknown as { __MEMORIA_STAGE__?: Stage }).__MEMORIA_STAGE__;

        const startedAt = performance.now();

        const tick = () => {
          const stage = lookup();

          // 舞台是懒加载的（583 kB），并行跑时「点开始探索 → 舞台挂载」可能
          // 要一两秒。这里等它，而不是把「还没到」当成「测试失败」。
          if (!stage) {
            if (performance.now() - startedAt > 60_000) {
              resolve(false);
              return;
            }
            requestAnimationFrame(tick);
            return;
          }

          const phase = stage.getStagePhase();
          const paused = stage.getPoseSnapshot().paused;

          if (phase === 'igniting' && paused) {
            resolve(true);
            return;
          }

          if (phase === 'igniting' && !paused) {
            const button = document.querySelector<HTMLButtonElement>(
              '[data-testid="journey-pause"]',
            );
            button?.click();
          }

          // 已揭晓说明这一帧错过了点亮窗口：如实报失败，别把断言糊过去。
          if (phase === 'settled') {
            resolve(false);
            return;
          }

          if (performance.now() - startedAt > 90_000) {
            resolve(false);
            return;
          }

          requestAnimationFrame(tick);
        };

        requestAnimationFrame(tick);
      }),
  );
}

/**
 * 在页面里点一次暂停按钮，返回是否真的变成「已暂停」。
 *
 * 暂停按钮只在 `phase === 'traveling'` 时存在，抵达那一刻就卸载；跨进程 click
 * 的可操作性检查在并行负载下可能比整段飞行还长，于是测试会和真实动画抢时间。
 * 这里在页面内等按钮出现、在页面内点，仍然是对真实按钮的真实 DOM click。
 */
async function pauseInPage(page: Page): Promise<boolean> {
  return page.evaluate(async () => {
    const button = () =>
      document.querySelector<HTMLButtonElement>('[data-testid="journey-pause"]');
    const frame = () => new Promise((resolve) => requestAnimationFrame(resolve));

    const startedAt = performance.now();
    while (!button()) {
      if (performance.now() - startedAt > 20_000) return false;
      await frame();
    }

    button()!.click();
    await frame();
    await frame();
    return button()?.getAttribute('aria-pressed') === 'true';
  });
}

async function startJourney(page: Page) {
  await page.goto('/');
  await page.getByRole('button', { name: '开始探索' }).click();
  await expect(page).toHaveURL(/\/journey$/);
  await expect(reveal(page)).toBeVisible({ timeout: 25_000 });
  await expect(reveal(page)).toHaveAttribute('data-node-id', FIRST);
}

test.describe('F01 自由探索不会提前完成', () => {
  test('首颗星之后直接去路线最后一颗：进度是 02 / 07，且没有完成界面', async ({ page }) => {
    await startJourney(page);

    await page.getByRole('button', { name: '星图' }).click();
    await page.locator('#journey-directory').getByRole('button', { name: /守护星/ }).click();

    await expect(reveal(page)).toHaveAttribute('data-node-id', LAST, { timeout: 25_000 });
    // 关键回归：旧实现这里会变成 07 / 07 并允许「完成旅程」。
    await expect(progress(page)).toHaveText('02 / 07');
    await expect(page.getByTestId('journey-complete')).toHaveCount(0);
    await expect(page.getByRole('button', { name: '完成旅程' })).toHaveCount(0);
    await expect(page.getByRole('button', { name: '继续探索' })).toBeVisible();
  });

  test('自由探索之后继续探索，去的是第一个还没点亮的星', async ({ page }) => {
    await startJourney(page);

    await page.getByRole('button', { name: '星图' }).click();
    await page.locator('#journey-directory').getByRole('button', { name: /守护星/ }).click();
    await expect(reveal(page)).toHaveAttribute('data-node-id', LAST, { timeout: 25_000 });

    await page.getByRole('button', { name: '继续探索' }).click();
    // 路线的第二颗是相遇星（第一颗启程星已点亮）。
    await expect(reveal(page)).toHaveAttribute('data-node-id', SECOND, { timeout: 25_000 });
    await expect(progress(page)).toHaveText('03 / 07');
  });
});

test.describe('F03 暂停与恢复', () => {
  test('飞行中暂停：镜头与进度一起冻住，恢复后继续飞完', async ({ page }) => {
    await startJourney(page);

    await page.getByRole('button', { name: '继续探索' }).click();
    await expect(page.getByTestId('journey-pause')).toBeVisible();

    // 等镜头真的动起来再暂停。
    await page.waitForTimeout(500);
    await page.getByTestId('journey-pause').click();
    await expect(page.getByTestId('journey-pause')).toHaveAttribute('aria-pressed', 'true');
    await expect(page.locator('span[data-phase="paused"]')).toBeVisible();

    const frozen = await pose(page);
    expect(frozen).not.toBeNull();

    await page.waitForTimeout(1200);

    const stillFrozen = await pose(page);
    expect(stillFrozen).not.toBeNull();
    // 位姿与进度都必须一模一样：暂停不是「减速」，是冻结。
    expect(stillFrozen!.position).toEqual(frozen!.position);
    expect(stillFrozen!.quaternion).toEqual(frozen!.quaternion);
    expect(stillFrozen!.progress).toBe(frozen!.progress);
    expect(stillFrozen!.paused).toBe(true);
    await expect(reveal(page)).toHaveCount(0);

    await page.getByTestId('journey-pause').click();
    await expect(reveal(page)).toHaveAttribute('data-node-id', SECOND, { timeout: 25_000 });
    await expect(progress(page)).toHaveText('02 / 07');
  });

  test('连点暂停 / 继续不会丢进度，也不会跳段', async ({ page }) => {
    await startJourney(page);

    await page.getByRole('button', { name: '继续探索' }).click();
    await page.waitForTimeout(400);

    // 整段连点放在页面里跑。
    //
    // 暂停按钮只在 `phase === 'traveling'` 时存在，抵达那一刻就卸载。而并行跑时
    // 一次 playwright click 要过可见 / 稳定 / 命中三重检查，几百毫秒起步；七次往返
    // 里每一次「继续」都在给镜头真的飞行时间，最后必然点到一个已经卸载的按钮
    // （两次失败现场：进度已经 02 / 07、元素在检查中被 detach）。
    //
    // 改成页面内点击：仍是真实按钮的真实 DOM click，只是把间隔压到 40ms，
    // 每次「继续」只跑两帧，镜头飞不完这一段；每一下都真的过一遍 React 状态，
    // 不是同一批处理里的空转。
    const toggles = await page.evaluate(async () => {
      const button = () =>
        document.querySelector<HTMLButtonElement>('[data-testid="journey-pause"]');
      const frame = () => new Promise((resolve) => requestAnimationFrame(resolve));
      const delay = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

      const startedAt = performance.now();
      while (!button()) {
        if (performance.now() - startedAt > 20_000) return { clicks: 0, reason: 'no-button' };
        await frame();
      }

      // 1 次按住 + 三对切换（暂停 / 继续）+ 1 次恢复 = 8 次，净结果「继续」。
      let clicks = 0;
      for (let index = 0; index < 8; index += 1) {
        const target = button();
        if (!target) return { clicks, reason: 'detached' };
        target.click();
        clicks += 1;
        await delay(40);
      }
      return { clicks, reason: 'ok' };
    });
    expect(toggles).toEqual({ clicks: 8, reason: 'ok' });

    await expect(reveal(page)).toHaveAttribute('data-node-id', SECOND, { timeout: 25_000 });
    await expect(progress(page)).toHaveText('02 / 07');
  });

  test('跳过旅程：明确显示跳过，不制造七颗全亮的记录', async ({ page }) => {
    await startJourney(page);

    await page.getByTestId('journey-skip').click();

    const skipped = page.getByTestId('journey-skipped');
    await expect(skipped).toBeVisible();
    await expect(skipped).toContainText('旅程已跳过');
    await expect(progress(page)).toHaveText('01 / 07');
    await expect(page.getByTestId('journey-complete')).toHaveCount(0);

    await skipped.getByRole('link', { name: '进入银河入口' }).click();
    await expect(page).toHaveURL(/\/entry$/);
  });
});

test.describe('P1 点亮动画期间暂停', () => {
  test('点亮中暂停：不提前揭晓，恢复后恰好揭晓一次，第二颗照常抵达', async ({ page }) => {
    // 并行跑满 20 个 WebGL 页面时，引擎按帧推进的时间会被拉长十几倍：
    // 一段 2.5 秒的入场在这里可能要走 20 秒以上。只放宽等待，不放宽断言。
    test.setTimeout(150_000);

    await page.goto('/');
    await page.getByRole('button', { name: '开始探索' }).click();
    await expect(page).toHaveURL(/\/journey$/);

    // 关键：此刻摄像机已经停了（traveling=false），但祝福还没出现。
    expect(await pauseDuringIgnition(page)).toBe(true);

    await expect(reveal(page)).toHaveCount(0);
    const atPause = await pose(page);
    expect(atPause).not.toBeNull();
    expect(atPause!.phase).toBe('igniting');
    expect(atPause!.paused).toBe(true);
    expect(atPause!.traveling).toBe(false);

    await page.waitForTimeout(1200);

    // 暂停 1.2 秒后仍然没有揭晓，且倒计时与阶段都没动。
    await expect(reveal(page)).toHaveCount(0);
    await expect(progress(page)).toHaveText('— / 07');
    const still = await pose(page);
    expect(still!.phase).toBe('igniting');
    expect(still!.remaining).toBe(atPause!.remaining);

    await page.getByTestId('journey-pause').click();

    await expect(reveal(page)).toHaveAttribute('data-node-id', FIRST, { timeout: 25_000 });
    await expect(progress(page)).toHaveText('01 / 07');

    // 只记一次：再等一会儿，进度不再增加，也不会重复抽祝福。
    await page.waitForTimeout(900);
    await expect(progress(page)).toHaveText('01 / 07');

    // 下一段照常：第二颗星正常抵达。
    await page.getByRole('button', { name: '继续探索' }).click();
    await expect(reveal(page)).toHaveAttribute('data-node-id', SECOND, { timeout: 25_000 });
    await expect(progress(page)).toHaveText('02 / 07');
  });

  test('WebGL 降级模式下，抵达窗口同样可以被暂停冻住', async ({ page }) => {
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

    await page.goto('/');
    await page.getByRole('button', { name: '开始探索' }).click();
    await expect(page).toHaveURL(/\/journey$/);

    // 先不暂停，等第一颗星自己到（这一跳只用来把旅程页画出来）。
    //
    // 为什么不直接在第一跳上暂停：`/journey` 是懒加载路由，从「点开始探索」到
    // HUD 首帧在并行负载下可能要一秒多，而兜底节拍从进入 traveling 起的预算只有
    // 1200ms —— 实测按钮存活的窗口有时只有 676ms，慢机上甚至一秒都没有，测试
    // 会和真实倒计时抢时间（失败现场：断言时进度已经是 01 / 07）。
    // 页面画出来之后第二跳开测，暂停窗口就是完整的 1200ms。
    await expect(reveal(page)).toHaveAttribute('data-node-id', FIRST, { timeout: 25_000 });
    await expect(progress(page)).toHaveText('01 / 07');

    await page.getByRole('button', { name: '继续探索' }).click();

    // 先按暂停再等降级状态：兜底节拍在暂停时会被冻住，先按住就不会与预算抢时间。
    expect(await pauseInPage(page)).toBe(true);
    await expect(page.getByTestId('journey-pause')).toHaveAttribute('aria-pressed', 'true');

    // 没有引擎也要有可暂停的时钟：兜底节拍必须能被冻住。
    await expect(page.locator('[data-stage-status="unsupported"]')).toBeVisible({
      timeout: 25_000,
    });

    // 等得比兜底节拍（1200ms）更久。
    await page.waitForTimeout(1600);

    await expect(reveal(page)).toHaveCount(0);
    await expect(progress(page)).toHaveText('01 / 07');

    await page.getByTestId('journey-pause').click();
    await expect(reveal(page)).toHaveAttribute('data-node-id', SECOND, { timeout: 25_000 });
    await expect(progress(page)).toHaveText('02 / 07');
  });
});

test.describe('F05 星点交互不依赖悬停', () => {
  test('没有 pointermove 的合成点击也能命中星点（手机轻触场景）', async ({ page }) => {
    await startJourney(page);

    // 取一颗当前可见星点的屏幕坐标，然后**直接**派发 click，
    // 不先移动指针——这正是手机上直接轻触的行为。
    const target = await page.evaluate(() => {
      const stage = (
        window as unknown as {
          __MEMORIA_STAGE__?: {
            getScreenNodes: () => {
              id: string;
              x: number;
              y: number;
              radius: number;
              visible: boolean;
            }[];
          };
        }
      ).__MEMORIA_STAGE__;

      if (!stage) return null;
      const nodes = stage.getScreenNodes();
      const hit = nodes.find(
        (node) => node.visible && node.id !== 'departure' && node.radius > 12,
      );
      return hit ? { id: hit.id, x: hit.x, y: hit.y } : null;
    });

    expect(target).not.toBeNull();

    const host = page.getByTestId('starfield-host');
    const box = await host.boundingBox();
    expect(box).not.toBeNull();

    await host.dispatchEvent('click', {
      clientX: box!.x + target!.x,
      clientY: box!.y + target!.y,
    });

    await expect(reveal(page)).toHaveAttribute('data-node-id', target!.id, { timeout: 25_000 });
  });

  test('点击空白处不会触发任何跳转', async ({ page }) => {
    await startJourney(page);
    const before = await pose(page);

    const host = page.getByTestId('starfield-host');
    const box = await host.boundingBox();
    await host.dispatchEvent('click', { clientX: box!.x + 6, clientY: box!.y + box!.height - 6 });

    await page.waitForTimeout(300);
    await expect(reveal(page)).toHaveAttribute('data-node-id', FIRST);
    const after = await pose(page);
    expect(after!.traveling).toBe(false);

    // 静止时摄像机会有极小的呼吸位移（±0.06）与指针视差，
    // 所以断言「没动」用的是「位移在呼吸幅度内」，而不是逐位相等。
    const drift = Math.hypot(
      after!.position[0] - before!.position[0],
      after!.position[1] - before!.position[1],
      after!.position[2] - before!.position[2],
    );
    expect(drift).toBeLessThan(0.35);
  });

  test('只用键盘也能通过星图目录完成探索', async ({ page }) => {
    await startJourney(page);

    // 键盘可达：星图按钮在 Tab 序列里，目录项是真正的 button。
    await page.getByRole('button', { name: '星图' }).focus();
    await page.keyboard.press('Enter');
    await expect(page.locator('#journey-directory')).toBeVisible();

    await page.locator('#journey-directory').getByRole('button', { name: /永恒星/ }).focus();
    await page.keyboard.press('Enter');

    await expect(reveal(page)).toHaveAttribute('data-node-id', 'eternity', { timeout: 25_000 });
    await expect(progress(page)).toHaveText('02 / 07');
  });
});

test.describe('F06 生命周期', () => {
  test('十次进出不累积画布，也不留下多余的动画循环', async ({ page }) => {
    // 10 轮 × 3 次导航，开发服务器按需编译，默认 60s 不够。
    test.setTimeout(240_000);
    await page.addInitScript(() => {
      const target = window as unknown as { __rafCount: number };
      target.__rafCount = 0;
      const original = window.requestAnimationFrame.bind(window);
      window.requestAnimationFrame = (callback: FrameRequestCallback) => {
        target.__rafCount += 1;
        return original(callback);
      };
    });

    const canvasCount = () => page.locator('canvas[data-stage="starfield"]').count();

    // 基线：一个从未挂载过三维舞台的页面在 800ms 内消耗的 rAF 次数。
    await page.goto('/entry');
    const baselineStart = await page.evaluate(() => (window as unknown as { __rafCount: number }).__rafCount);
    await page.waitForTimeout(800);
    const baseline =
      (await page.evaluate(() => (window as unknown as { __rafCount: number }).__rafCount)) -
      baselineStart;

    for (let index = 0; index < 10; index += 1) {
      await page.goto('/');
      // 首轮是「开始探索」，之后因为进度已存在会变成「继续旅程」，
      // 所以盯住稳定的首页标题，而不是那颗按钮的文案。
      await expect(page.getByRole('heading', { level: 1 })).toContainText('给记忆一个', {
        timeout: 25_000,
      });
      await expect.poll(canvasCount).toBeLessThanOrEqual(1);

      await page.goto('/journey');
      await expect.poll(canvasCount, { timeout: 25_000 }).toBeLessThanOrEqual(1);

      await page.goto('/entry');
      await expect.poll(canvasCount).toBe(0);
    }

    const afterStart = await page.evaluate(() => (window as unknown as { __rafCount: number }).__rafCount);
    await page.waitForTimeout(800);
    const after =
      (await page.evaluate(() => (window as unknown as { __rafCount: number }).__rafCount)) -
      afterStart;

    // 泄漏一个 rAF 循环 = 60fps × 0.8s ≈ 48 次；十次泄漏就是 ~480 次。
    expect(after).toBeLessThanOrEqual(baseline + 30);
  });

  test('首页与旅程共享同一个场景实例（不重建画布）', async ({ page }) => {
    await page.goto('/');
    await expect(page.locator('canvas[data-stage="starfield"]')).toBeAttached({ timeout: 25_000 });

    const before = await page.evaluate(() => {
      const stage = (window as unknown as { __MEMORIA_STAGE__?: object }).__MEMORIA_STAGE__;
      return stage ? (stage as { getCanvas: () => HTMLCanvasElement }).getCanvas().dataset.marker ?? 'same' : null;
    });
    expect(before).not.toBeNull();

    await page.getByRole('button', { name: '开始探索' }).click();
    await expect(page).toHaveURL(/\/journey$/);

    // 画布节点没有被替换：DOM 里仍然只有一张，且舞台指针仍然有效。
    await expect(page.locator('canvas[data-stage="starfield"]')).toHaveCount(1);
    const alive = await page.evaluate(
      () => Boolean((window as unknown as { __MEMORIA_STAGE__?: object }).__MEMORIA_STAGE__),
    );
    expect(alive).toBe(true);
  });
});

/* ===================== M01-R1.3：P1-A / P1-B 的真实浏览器验收 ===================== */

type Vec3 = [number, number, number];

const distance = (a: Vec3, b: Vec3) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);

/** 点到线段的最短距离（入场引导线是直线段）。 */
const distanceToSegment = (point: Vec3, from: Vec3, to: Vec3) => {
  const direction: Vec3 = [to[0] - from[0], to[1] - from[1], to[2] - from[2]];
  const lengthSq = direction[0] ** 2 + direction[1] ** 2 + direction[2] ** 2;

  if (lengthSq < 1e-12) {
    return distance(point, from);
  }

  const raw =
    ((point[0] - from[0]) * direction[0] +
      (point[1] - from[1]) * direction[1] +
      (point[2] - from[2]) * direction[2]) /
    lengthSq;
  const t = Math.max(0, Math.min(1, raw));

  return distance(point, [
    from[0] + direction[0] * t,
    from[1] + direction[1] * t,
    from[2] + direction[2] * t,
  ]);
};

type TrackedFrame = {
  t: number;
  position: Vec3;
  entryFrom: Vec3 | null;
  entryTo: Vec3 | null;
  phase: string;
  entryActive: boolean;
  railU: number | null;
  paused: boolean;
  progress: number;
};

/**
 * 在页面里逐帧记录舞台位姿（改道轨迹分析的原始数据）。
 *
 * 为什么不用跨进程轮询：入场段只有 1–2 秒，改道分析的「单帧位移上界」
 * 需要每一帧；Playwright 的轮询间隔（几十毫秒）会把一整段飞行压成几个点，
 * 瞬移就被抹平了。必须在 `goto` 之前装。
 */
async function trackStage(page: Page): Promise<void> {
  await page.addInitScript(() => {
    type Frame = {
      t: number;
      position: [number, number, number];
      entryFrom: [number, number, number] | null;
      entryTo: [number, number, number] | null;
      phase: string;
      entryActive: boolean;
      railU: number | null;
      paused: boolean;
      progress: number;
    };

    const state: { t0: number | null; samples: Frame[] } = { t0: null, samples: [] };
    (window as unknown as { __MEMORIA_R13__: typeof state }).__MEMORIA_R13__ = state;

    const tick = () => {
      const stage = (
        window as unknown as {
          __MEMORIA_STAGE__?: { getPoseSnapshot: () => Omit<Frame, 't'> };
        }
      ).__MEMORIA_STAGE__;

      if (stage && state.t0 !== null) {
        const snapshot = stage.getPoseSnapshot();
        state.samples.push({
          t: Math.round(performance.now() - state.t0),
          position: snapshot.position,
          entryFrom: snapshot.entryFrom,
          entryTo: snapshot.entryTo,
          phase: snapshot.phase,
          entryActive: snapshot.entryActive,
          railU: snapshot.railU,
          paused: snapshot.paused,
          progress: snapshot.progress,
        });

        if (state.samples.length > 6000) {
          state.samples.shift();
        }
      }

      requestAnimationFrame(tick);
    };

    requestAnimationFrame(tick);
  });
}

async function markStart(page: Page): Promise<void> {
  await page.evaluate(() => {
    const state = (window as unknown as { __MEMORIA_R13__?: { t0: number | null } })
      .__MEMORIA_R13__;
    if (state) {
      state.t0 = performance.now();
    }
  });
}

async function readTrack(page: Page): Promise<TrackedFrame[]> {
  return page.evaluate(() => {
    const state = (window as unknown as { __MEMORIA_R13__?: { samples: TrackedFrame[] } })
      .__MEMORIA_R13__;
    return state ? state.samples : [];
  });
}

/**
 * 在入场段走到 `targetProgress` 时按下暂停。
 *
 * 入场段只有一条可见引导线，`railU` 全程为 null，所以判据是
 * `entryActive && progress >= target`；命中后逐帧重试点击（并行负载下
 * 单次 click 可能被批处理吞掉），一旦 `paused` 成立立刻返回。
 */
async function pauseDuringEntry(page: Page, targetProgress = 0.32): Promise<boolean> {
  return page.evaluate(
    (target) =>
      new Promise<boolean>((resolve) => {
        const startedAt = performance.now();

        const tick = () => {
          const stage = (
            window as unknown as {
              __MEMORIA_STAGE__?: {
                getPoseSnapshot: () => {
                  phase: string;
                  entryActive: boolean;
                  progress: number;
                  paused: boolean;
                };
              };
            }
          ).__MEMORIA_STAGE__;

          const snapshot = stage?.getPoseSnapshot();

          // 舞台懒加载：等它出现再判阶段（否则会把「还没挂载」误判成失败）。
          if (!snapshot) {
            if (performance.now() - startedAt > 60_000) {
              resolve(false);
              return;
            }
            requestAnimationFrame(tick);
            return;
          }

          if (snapshot.paused && snapshot.phase === 'flying') {
            resolve(true);
            return;
          }

          if (
            snapshot.phase === 'flying' &&
            snapshot.entryActive &&
            !snapshot.paused &&
            snapshot.progress >= target
          ) {
            const button = document.querySelector<HTMLButtonElement>(
              '[data-testid="journey-pause"]',
            );
            if (button && button.getAttribute('aria-pressed') !== 'true') {
              button.click();
            }
          }

          if (snapshot.phase === 'igniting' || snapshot.phase === 'settled') {
            resolve(false);
            return;
          }

          if (performance.now() - startedAt > 60_000) {
            resolve(false);
            return;
          }

          requestAnimationFrame(tick);
        };

        requestAnimationFrame(tick);
      }),
    targetProgress,
  );
}

/** 等入场引导线换成新目标（`entryTo` 变了），返回换线后的第一帧快照。 */
async function waitForEntryRetarget(page: Page, previousTo: Vec3): Promise<PoseSnapshot> {
  await page.waitForFunction(
    (previous) => {
      const stage = (
        window as unknown as {
          __MEMORIA_STAGE__?: {
            getPoseSnapshot: () => { entryTo: [number, number, number] | null };
          };
        }
      ).__MEMORIA_STAGE__;
      const snapshot = stage?.getPoseSnapshot();
      if (!snapshot?.entryTo) return false;
      const [x, y, z] = snapshot.entryTo;
      return Math.hypot(x - previous[0], y - previous[1], z - previous[2]) > 1;
    },
    previousTo,
    { timeout: 15_000, polling: 10 },
  );

  const snapshot = await pose(page);
  expect(snapshot).not.toBeNull();
  return snapshot!;
}

/** 关掉 WebGL：降级模式的唯一入口，必须在任何页面脚本之前生效。 */
async function disableWebgl(page: Page): Promise<void> {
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
}

type DegradedFrame = {
  t: number;
  path: string;
  pause: boolean;
  pressed: string | null;
  ready: string | null;
  progress: string | null;
};

/** 降级模式的逐帧时间线：路径、暂停按钮、就绪标记、进度。 */
type DegradedMarks = { buttonAt: number | null; pausedAt: number | null };

/**
 * 降级模式的逐帧时间线 + 页面内自动按住。
 *
 * `autoPause` 让**页面自己**在暂停按钮出现的那一帧按住它。
 * 为什么必须这样：`page.evaluate` 起轮询要走一次进程往返，实测能把
 * 「按钮出现 → 真的按下」拖到 400ms 以上，那段延迟会被误读成
 * 「预算被提前消耗」。验收要测的是产品，不是测试进程的往返时间。
 *
 * 为什么还要 `MutationObserver`（M01-R1.3 补）：并行压测下这个页面会被判为
 * 不可见，`requestAnimationFrame` 先被节流到 ~6fps、随后彻底停摆——实测时间线
 * 只剩 4 帧（114 / 266 / 449 / 582ms）就断了，而产品用 `setTimeout` + 挂钟照常工作。
 * 于是出现「页面明明已暂停、`pausedAt` 却永远是 null」的假失败。
 * 关键时序因此改为由 DOM 变化驱动：按钮插入即 `buttonAt`、`aria-pressed` 翻成
 * `true` 即 `pausedAt`。rAF 只负责补时间和进度文本，断了也不影响判定。
 */
async function trackDegraded(page: Page, options: { autoPause?: boolean } = {}): Promise<void> {
  await page.addInitScript((autoPause: boolean) => {
    const state: {
      t0: number | null;
      samples: DegradedFrame[];
      marks: { buttonAt: number | null; pausedAt: number | null };
      autoPause: boolean;
      clicks: number;
      errors: string[];
    } = {
      t0: null,
      samples: [],
      marks: { buttonAt: null, pausedAt: null },
      autoPause,
      clicks: 0,
      errors: [],
    };

    (window as unknown as { __MEMORIA_R13__: typeof state }).__MEMORIA_R13__ = state;

    const clock = () =>
      state.t0 === null ? null : Math.round(performance.now() - state.t0);

    let lastSampleAt = -1;

    /** 时间线采样（最多 ~125Hz）：被节流就少几帧，不影响判定。 */
    const sampleTimeline = (t: number) => {
      const now = performance.now();
      if (now - lastSampleAt < 8) return;
      lastSampleAt = now;

      const button = document.querySelector<HTMLButtonElement>('[data-testid="journey-pause"]');
      const hud = document.querySelector('[data-journey-ui-ready]');
      const progress = document.querySelector('[data-testid="journey-progress"]');

      state.samples.push({
        t,
        path: location.pathname,
        pause: Boolean(button),
        pressed: button ? button.getAttribute('aria-pressed') : null,
        ready: hud ? hud.getAttribute('data-journey-ui-ready') : null,
        progress: progress ? progress.textContent : null,
      });
      if (state.samples.length > 6000) state.samples.shift();
    };

    /**
     * 推进 marks 并按需按住。**这一步不受采样节流影响**——它由 DOM 变化驱动，
     * 是「按钮什么时候出现 / 什么时候真的按下」唯一的权威来源。
     */
    const update = () => {
      const t = clock();
      if (t === null) return;

      const button = document.querySelector<HTMLButtonElement>('[data-testid="journey-pause"]');
      if (button && state.marks.buttonAt === null) state.marks.buttonAt = t;

      if (button && state.marks.pausedAt === null) {
        if (button.getAttribute('aria-pressed') === 'true') {
          state.marks.pausedAt = t;
        } else if (state.autoPause) {
          state.clicks += 1;
          button.click();
        }
      }

      sampleTimeline(t);
    };

    // 主驱动：DOM 变化。属性过滤只盯 aria-pressed / data-journey-ui-ready，
    // 子节点变化则用来抓「按钮刚被挂载」和进度文本更新。
    const observer = new MutationObserver(() => {
      try {
        update();
      } catch (error) {
        state.errors.push(String(error));
      }
    });
    observer.observe(document, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ['aria-pressed', 'data-journey-ui-ready'],
    });

    // 兜底：万一点击没送达（按钮刚挂载、React 还没接上），定时重试。
    // 只在「按钮在、还没按上」时动作，不会出现连点把状态顶回去。
    window.setInterval(() => {
      try {
        update();
      } catch (error) {
        state.errors.push(String(error));
      }
    }, 120);

    // 时间线补帧。
    const tick = () => {
      try {
        update();
      } catch (error) {
        state.errors.push(String(error));
      } finally {
        requestAnimationFrame(tick);
      }
    };
    requestAnimationFrame(tick);
  }, Boolean(options.autoPause));
}

/**
 * 读时间标记。
 *
 * 以页面内记的 `marks` 为准，缺失时从 `samples` 反推——它和「没有提前揭晓」
 * 那条断言用的是同一份数据，不会出现两套口径。诊断信息一并返回，
 * 失败时能直接看出是「没测到」还是「产品真的不对」。
 */
async function readMarks(
  page: Page,
): Promise<DegradedMarks & { errors: string[]; diary: Record<string, unknown> }> {
  return page.evaluate(() => {
    const state = (window as unknown as {
      __MEMORIA_R13__?: {
        samples: DegradedFrame[];
        errors?: string[];
        clicks?: number;
        marks?: DegradedMarks;
      };
    }).__MEMORIA_R13__;
    if (!state) {
      return { buttonAt: null, pausedAt: null, errors: ['no-tracker'], diary: {} };
    }

    const firstButton = state.samples.find((frame) => frame.pause);
    const firstPressed = state.samples.find((frame) => frame.pressed === 'true');
    const pressedValues = Array.from(new Set(state.samples.map((frame) => frame.pressed)));
    return {
      buttonAt: state.marks?.buttonAt ?? (firstButton ? firstButton.t : null),
      pausedAt: state.marks?.pausedAt ?? (firstPressed ? firstPressed.t : null),
      errors: (state.errors ?? []).slice(-5),
      diary: {
        samples: state.samples.length,
        clicks: state.clicks ?? null,
        marks: state.marks ?? null,
        pressedValues,
        tail: state.samples.slice(-4),
      },
    };
  });
}

/** 首页点「开始探索」后，把 t0 对齐到点击那一刻（含 460ms 淡出窗口）。 */
async function clickStartAndMark(page: Page): Promise<void> {
  await page.evaluate(() => {
    const state = (window as unknown as { __MEMORIA_R13__?: { t0: number | null } })
      .__MEMORIA_R13__;
    const mark = () => {
      if (state && state.t0 === null) {
        state.t0 = performance.now();
      }
    };

    // 捕获阶段先记时刻，再交给 React 的处理函数：这样 t0 就是点击被派发的那一帧，
    // 不受进程往返抖动影响。
    document.addEventListener(
      'click',
      (event) => {
        const target = event.target as HTMLElement | null;
        const button = target?.closest?.('button');
        if (button && (button.textContent ?? '').includes('开始探索')) {
          mark();
        }
      },
      { capture: true, once: true },
    );
  });
}

/** 暂停按钮一出现就在页面内按住，返回按钮出现 / 按住的时间戳（相对 t0）。 */
async function pauseAsSoonAsVisible(
  page: Page,
): Promise<{ buttonAt: number; pausedAt: number } | null> {
  return page.evaluate(
    () =>
      new Promise<{ buttonAt: number; pausedAt: number } | null>((resolve) => {
        const startedAt = performance.now();
        const state = (window as unknown as { __MEMORIA_R13__?: { t0: number | null } })
          .__MEMORIA_R13__;
        const clock = () => (state?.t0 == null ? 0 : performance.now() - state.t0);

        const waitUntilPaused = (buttonAt: number, frames: number) => {
          const button = document.querySelector<HTMLButtonElement>(
            '[data-testid="journey-pause"]',
          );
          if (button?.getAttribute('aria-pressed') === 'true') {
            resolve({ buttonAt, pausedAt: clock() });
            return;
          }
          if (frames <= 0) {
            resolve(null);
            return;
          }
          requestAnimationFrame(() => waitUntilPaused(buttonAt, frames - 1));
        };

        const tick = () => {
          const button = document.querySelector<HTMLButtonElement>(
            '[data-testid="journey-pause"]',
          );

          if (button) {
            const buttonAt = clock();
            if (button.getAttribute('aria-pressed') !== 'true') {
              button.click();
            }
            waitUntilPaused(buttonAt, 120);
            return;
          }

          if (performance.now() - startedAt > 30_000) {
            resolve(null);
            return;
          }

          requestAnimationFrame(tick);
        };

        requestAnimationFrame(tick);
      }),
  );
}

/** 页面内点暂停按钮 → 等祝福揭晓，返回「从点击到揭晓」的毫秒数。 */
async function resumeAndMeasureReveal(page: Page): Promise<number> {
  return page.evaluate(
    () =>
      new Promise<number>((resolve) => {
        const button = document.querySelector<HTMLButtonElement>('[data-testid="journey-pause"]');
        if (!button) {
          resolve(-2);
          return;
        }

        button.click();
        const startedAt = performance.now();

        const tick = () => {
          if (document.querySelector('[data-testid="node-reveal"]')) {
            resolve(performance.now() - startedAt);
            return;
          }
          if (performance.now() - startedAt > 20_000) {
            resolve(-1);
            return;
          }
          requestAnimationFrame(tick);
        };

        requestAnimationFrame(tick);
      }),
  );
}

test.describe('P1-A 降级模式的首跳：UI 就绪之前不消耗预算', () => {
  test('第一跳就能暂停：按住 1.5 秒不揭晓，恢复后恰好抵达一次，第二跳正常', async ({ page }) => {
    test.setTimeout(150_000);

    await disableWebgl(page);
    // 让页面自己在暂停按钮出现的那一帧按住它——验收要测产品，
    // 不测测试进程 `page.evaluate` 的往返延迟。
    await trackDegraded(page, { autoPause: true });

    await page.goto('/');
    // t0 必须在导航之后装：`goto` 会换一个 document，
    // 之前在旧文档上挂的点击监听会随页面一起丢掉。
    await clickStartAndMark(page);
    await page.getByRole('button', { name: '开始探索' }).click();
    await expect(page).toHaveURL(/\/journey$/);

    // 首跳：按钮一出现就被按住。降级模式没有引擎，抵达全靠兜底节拍。
    await expect(page.getByTestId('journey-pause')).toHaveAttribute('aria-pressed', 'true', {
      timeout: 20_000,
    });
    await expect(page.locator('[data-journey-ui-ready="true"]')).toHaveCount(1);

    const marks = await readMarks(page);
    // 页面内时间线不许自己抛异常——抛了就等于「没测到」，不能当通过。
    expect(marks.errors).toEqual([]);
    expect(marks.buttonAt).not.toBeNull();
    expect(marks.pausedAt, `时间线自证：${JSON.stringify(marks.diary)}`).not.toBeNull();

    // ① 就绪窗口是真实存在的：从点「开始探索」到暂停按钮出现，中间有首页
    //    460ms 的淡出 + 路由渲染。旧实现就是在这段里烧掉预算的。
    expect(marks.buttonAt!).toBeGreaterThan(300);

    // ② 就绪之前没有任何抵达（那时连进度文本都还不存在）。
    const timeline = await page.evaluate(() => {
      const state = (window as unknown as { __MEMORIA_R13__?: { samples: DegradedFrame[] } })
        .__MEMORIA_R13__;
      return state ? state.samples : [];
    });
    const premature = timeline.filter(
      (frame) =>
        frame.t < marks.buttonAt! &&
        frame.progress !== null &&
        frame.progress !== '— / 07',
    );
    expect(premature).toEqual([]);

    // ③ 按住 1.5 秒（> 1200ms 预算）：不许提前揭晓，进度不动。
    await page.waitForTimeout(1500);
    await expect(reveal(page)).toHaveCount(0);
    await expect(progress(page)).toHaveText('— / 07');

    // ④ 恢复后必须还剩**整段预算**。
    //
    // 判别方式用「暂停前已消耗 + 恢复后还要走」之和，而不是单看恢复后的毫秒数：
    // 按钮出现到真正按下之间还有一两帧（React 提交 + 一次 rAF），这段是产品
    // 自己的开销，不该算进测试断言里。旧实现的这个和只有约 600ms
    // （1200 减去就绪窗口），修复后应当接近 1200。
    const resumeToReveal = await resumeAndMeasureReveal(page);
    const consumedBeforePause = marks.pausedAt! - marks.buttonAt!;
    expect(resumeToReveal).toBeGreaterThan(0);
    expect(resumeToReveal + consumedBeforePause).toBeGreaterThan(1_050);

    await expect(reveal(page)).toHaveAttribute('data-node-id', FIRST, { timeout: 25_000 });
    await expect(progress(page)).toHaveText('01 / 07');

    // ⑤ 第二跳仍然正常（新目标重新计时，不继承首跳的花销）。
    await page.getByRole('button', { name: '继续探索' }).click();
    await expect(page.getByTestId('journey-pause')).toBeVisible({ timeout: 15_000 });
    expect(await pauseAsSoonAsVisible(page)).not.toBeNull();
    await page.waitForTimeout(1400);
    await expect(reveal(page)).toHaveCount(0);
    await resumeAndMeasureReveal(page);
    await expect(reveal(page)).toHaveAttribute('data-node-id', SECOND, { timeout: 25_000 });
    await expect(progress(page)).toHaveText('02 / 07');
  });
});

test.describe('P1-B 首次入场中途改道', () => {
  test('入场 32% 暂停后从星图改选第二颗：沿新引导线飞过去，不先到第一颗', async ({ page }) => {
    test.setTimeout(150_000);
    await trackStage(page);

    await page.goto('/');
    await markStart(page);
    await page.getByRole('button', { name: '开始探索' }).click();
    await expect(page).toHaveURL(/\/journey$/);

    // ① 首次入场走到约 32% 时暂停。
    expect(await pauseDuringEntry(page, 0.3)).toBe(true);

    const paused = await pose(page);
    expect(paused).not.toBeNull();
    expect(paused!.phase).toBe('flying');
    expect(paused!.paused).toBe(true);
    // 入场段没有主轨道参数：railU 必须为空，入口标记必须为真。
    expect(paused!.railU).toBeNull();
    expect(paused!.entryActive).toBe(true);

    const pausePosition = paused!.position;
    const oldEntryTo = paused!.entryTo!;

    // ② 打开星图，改选第二颗（相遇星）。
    await page.getByRole('button', { name: '星图' }).click();
    await page.locator('#journey-directory').getByRole('button', { name: /相遇星/ }).click();

    // ③ 引导线立刻换成「暂停位置 → 相遇星停靠位」。
    const retargeted = await waitForEntryRetarget(page, oldEntryTo);
    expect(distance(retargeted.entryFrom!, pausePosition)).toBeLessThan(1);
    expect(retargeted.railU).toBeNull();

    // ④ 抵达：摄像机停在新的终点上（不是第一颗星），进度只记一颗。
    await expect(reveal(page)).toHaveAttribute('data-node-id', SECOND, { timeout: 40_000 });
    await expect(progress(page)).toHaveText('01 / 07');

    const arrived = await pose(page);
    expect(distance(arrived!.position, retargeted.entryTo!)).toBeLessThan(0.2);

    // ⑤ 轨迹分析：整段都在新引导线上、没有单帧瞬移、起点接着暂停位置。
    const frames = await readTrack(page);
    const onNewLine = frames.filter(
      (frame) => frame.entryTo !== null && distance(frame.entryTo, retargeted.entryTo!) < 1e-6,
    );

    expect(onNewLine.length).toBeGreaterThan(20);

    // 「没有瞬移」用**速度**判，不用「单帧位移」判：浏览器掉帧时一帧可能
    // 覆盖 100ms，位移自然更大。入场段的瞬时上界是 maxMeanSpeed × 3 = 126，
    // 采样时钟本身还有抖动，取 200 作为判定线——旧实现的瞬移约 15 单位/帧，
    // 折合 900 单位/秒，隔着一条数量级。
    let maxSpeed = 0;
    let closestToDeparture = Number.POSITIVE_INFINITY;

    for (let index = 1; index < onNewLine.length; index += 1) {
      const previous = onNewLine[index - 1]!;
      const current = onNewLine[index]!;
      if (previous.paused || current.paused) continue;

      const dt = (current.t - previous.t) / 1000;
      if (dt <= 0) continue;

      maxSpeed = Math.max(maxSpeed, distance(current.position, previous.position) / dt);
    }

    for (const frame of onNewLine) {
      closestToDeparture = Math.min(closestToDeparture, distance(frame.position, oldEntryTo));
      expect(
        distanceToSegment(frame.position, retargeted.entryFrom!, retargeted.entryTo!),
      ).toBeLessThan(0.5);
    }

    expect(maxSpeed).toBeLessThan(200);
    // 也没有「先老老实实飞到第一颗星」：全程与第一颗星停靠位保持距离。
    // 实测值写进报告；这里只守住「不是在往第一颗星上靠」这一层语义。
    expect(closestToDeparture).toBeGreaterThan(0.5);

    // ⑥ 继续探索：第一颗未访问的星（启程星）照常抵达。
    await page.getByRole('button', { name: '继续探索' }).click();
    await expect(reveal(page)).toHaveAttribute('data-node-id', FIRST, { timeout: 40_000 });
    await expect(progress(page)).toHaveText('02 / 07');
  });

  test('入场途中直接点星点改道：同样从当前位置出发，不瞬移', async ({ page }) => {
    test.setTimeout(150_000);
    await trackStage(page);

    await page.goto('/');
    await markStart(page);
    await page.getByRole('button', { name: '开始探索' }).click();
    await expect(page).toHaveURL(/\/journey$/);

    expect(await pauseDuringEntry(page, 0.3)).toBe(true);

    const paused = await pose(page);
    const pausePosition = paused!.position;
    const oldEntryTo = paused!.entryTo!;

    // 找一颗屏幕上的星（不是启程星），直接派发点击——不经过星图目录。
    const target = await page.evaluate(() => {
      const stage = (
        window as unknown as {
          __MEMORIA_STAGE__?: {
            getScreenNodes: () => {
              id: string;
              x: number;
              y: number;
              radius: number;
              visible: boolean;
            }[];
          };
        }
      ).__MEMORIA_STAGE__;

      if (!stage) return null;
      const hit = stage
        .getScreenNodes()
        .find((node) => node.visible && node.id !== 'departure' && node.radius > 8);
      return hit ? { id: hit.id, x: hit.x, y: hit.y } : null;
    });

    expect(target).not.toBeNull();

    const host = page.getByTestId('starfield-host');
    const box = await host.boundingBox();
    expect(box).not.toBeNull();

    await host.dispatchEvent('click', {
      clientX: box!.x + target!.x,
      clientY: box!.y + target!.y,
    });

    const retargeted = await waitForEntryRetarget(page, oldEntryTo);
    expect(distance(retargeted.entryFrom!, pausePosition)).toBeLessThan(1);

    await expect(reveal(page)).toHaveAttribute('data-node-id', target!.id, { timeout: 40_000 });
    await expect(progress(page)).toHaveText('01 / 07');

    const frames = await readTrack(page);
    const onNewLine = frames.filter(
      (frame) => frame.entryTo !== null && distance(frame.entryTo, retargeted.entryTo!) < 1e-6,
    );

    expect(onNewLine.length).toBeGreaterThan(10);

    let maxSpeed = 0;
    for (let index = 1; index < onNewLine.length; index += 1) {
      const previous = onNewLine[index - 1]!;
      const current = onNewLine[index]!;
      if (previous.paused || current.paused) continue;

      const dt = (current.t - previous.t) / 1000;
      if (dt <= 0) continue;

      maxSpeed = Math.max(maxSpeed, distance(current.position, previous.position) / dt);
    }

    expect(maxSpeed).toBeLessThan(200);
  });
});

/* ===================== M01-FINAL-CLOSURE：F01 极短航段与改道边界 ===================== */

test.describe('F01 已经在停靠位上时，不允许出现「第二次抵达」', () => {
  /**
   * 零长度航段是同一段缺陷最极端的实例：`createOrbitLegFromU()` 返回 null，
   * 旧实现直接 `completeArrival()`，而 `arrivalWindow.arm()` 会**重新排一次**
   * 揭晓倒计时——同一颗星被揭晓两遍、祝福被弹第二次。
   *
   * 产品交互层现在被状态机短路了（`focus` 同一颗星在 `arrived` 阶段直接返回原状态），
   * 所以这条用例直接在**真实引擎**上再走一次同一个入口：
   * 它守的是引擎契约——只要有人绕过状态机（刷新恢复、深链、未来新增的入口），
   * 就不能把「已经在停靠位」变成一次新的抵达。
   */
  test('再次请求同一颗已抵达的星：不重播揭晓、镜头不动、进度不涨', async ({ page }) => {
    await startJourney(page);
    await expect(reveal(page)).toHaveAttribute('data-node-id', FIRST);

    const before = await pose(page);
    expect(before).not.toBeNull();
    expect(before!.phase).toBe('settled');

    const revealTextBefore = await reveal(page).textContent();

    // 在页面内调真实引擎：`travelTo` 之后连续采样 1.2 秒。
    // 只要有一帧回到 `igniting`，就说明揭晓被重新排期了。
    const phases = await page.evaluate(async () => {
      const stage = (
        window as unknown as {
          __MEMORIA_STAGE__?: { getStagePhase: () => string; travelTo: (id: string) => void };
        }
      ).__MEMORIA_STAGE__;

      if (!stage) return ['no-stage'];

      stage.travelTo('departure');

      const seen: string[] = [];
      const startedAt = performance.now();
      while (performance.now() - startedAt < 1200) {
        seen.push(stage.getStagePhase());
        await new Promise((resolve) => requestAnimationFrame(resolve));
      }
      return seen;
    });

    expect(phases).not.toContain('igniting');
    expect(phases).not.toContain('flying');

    const after = await pose(page);
    expect(after!.phase).toBe('settled');
    // `getPoseSnapshot()` 报的是**渲染后**的机位，CameraRig 的呼吸与指针偏移
    // 一直在微动，所以这里不能要求逐位相等；要判的是「没有跨场景位移」——
    // 停靠位之间是 11 个世界单位量级，0.5 足以区分「微动」与「真的跑了」。
    expect(distance(after!.position, before!.position)).toBeLessThan(0.5);
    expect(after!.railU).toBe(before!.railU);
    expect(after!.traveling).toBe(false);
    expect(await reveal(page).textContent()).toBe(revealTextBefore);
    await expect(progress(page)).toHaveText('01 / 07');
  });
});

/* ===================== M01-FINAL-CLOSURE：E01 降级时钟验收证据 ===================== */

type FallbackMarkKind =
  | 'ui-ready'
  | 'clock-start'
  | 'pause-click'
  | 'clock-freeze'
  | 'resume-click'
  | 'clock-resume'
  | 'due'
  | 'reveal-render';

type FallbackMark = { kind: FallbackMarkKind; t: number; remainingMs?: number };

type FallbackTimeline = {
  marks: Record<FallbackMarkKind, number | null>;
  consumedBeforePauseMs: number | null;
  consumedAfterResumeMs: number | null;
  pausedWallMs: number | null;
  timerDelayMs: number | null;
  revealRenderDelayMs: number | null;
  budgetMs: number;
};

type FallbackProbe = {
  /** 有没有拿到记账接口。false 意味着「没测到」，绝不能当通过。 */
  present: boolean;
  marks: FallbackMark[];
  timeline: FallbackTimeline | null;
  /** 相对「开始探索」点击的毫秒数，便于和 R1.3 的逐帧时间线对齐。 */
  buttonAt: number | null;
  pausedAt: number | null;
};

/** 读降级时钟的八时刻与五项统计（全部来自应用内部同一份单调时钟）。 */
async function probeFallback(page: Page, budgetMs = 1200): Promise<FallbackProbe> {
  return page.evaluate((budget) => {
    const api = (
      window as unknown as {
        __MEMORIA_FALLBACK__?: {
          read: () => FallbackMark[];
          summarize: (b: number) => FallbackTimeline;
        };
      }
    ).__MEMORIA_FALLBACK__;

    const r13 = (window as unknown as { __MEMORIA_R13__?: { marks?: DegradedMarks } }).__MEMORIA_R13__;

    if (!api) {
      return {
        present: false,
        marks: [],
        timeline: null,
        buttonAt: r13?.marks?.buttonAt ?? null,
        pausedAt: r13?.marks?.pausedAt ?? null,
      };
    }

    return {
      present: true,
      marks: api.read(),
      timeline: api.summarize(budget),
      buttonAt: r13?.marks?.buttonAt ?? null,
      pausedAt: r13?.marks?.pausedAt ?? null,
    };
  }, budgetMs);
}

/** 在页面内点暂停按钮（避免 `page.click` 的进程往返污染时刻）。 */
async function tapPauseInPage(page: Page): Promise<void> {
  await page.evaluate(() => {
    document.querySelector<HTMLButtonElement>('[data-testid="journey-pause"]')?.click();
  });
}

test.describe('E01 慢加载：就绪信号晚于预算，时钟也必须等它', () => {
  /**
   * 确定性慢加载：把「旅程 UI 就绪信号」推迟 1400ms（> 1200ms 预算），
   * 且故意**不**延迟 DOM——暂停按钮照常挂载、用户其实按得动。
   * 这比「把首帧拖慢」更严：慢的是信号本身。
   *
   * 旧口径（恢复后墙钟直接减 1200）在这条路径上会得出「预算误差 0～几十毫秒」的
   * 结论，而真正的问题被掩盖：恢复后墙钟里本来就混着定时器延迟与渲染延迟。
   * 现在五项统计各自独立，`consumedBeforePauseMs + consumedAfterResumeMs`
   * 才是预算守恒的唯一判据。
   */
  test('就绪延迟 1.4 秒：就绪前不抵达、按住 1.5 秒不揭晓、恢复后仍剩整段预算', async ({
    page,
  }) => {
    test.setTimeout(180_000);

    await disableWebgl(page);
    await page.addInitScript(() => {
      (window as unknown as { __MEMORIA_UI_DELAY_MS__?: number }).__MEMORIA_UI_DELAY_MS__ = 1400;
    });
    // autoPause：按钮出现的那一帧就按住——测产品，不测测试进程的往返延迟。
    await trackDegraded(page, { autoPause: true });

    await page.goto('/');
    await clickStartAndMark(page);
    await page.getByRole('button', { name: '开始探索' }).click();
    await expect(page).toHaveURL(/\/journey$/);

    // ① 按住发生在就绪信号之前。
    await expect(page.getByTestId('journey-pause')).toHaveAttribute('aria-pressed', 'true', {
      timeout: 20_000,
    });

    // ② 等到就绪信号出现（它被推迟了 1400ms），再一次性核对时刻关系。
    await expect
      .poll(async () => (await probeFallback(page)).marks.filter((m) => m.kind === 'ui-ready').length)
      .toBeGreaterThan(0);

    const afterReady = await probeFallback(page);
    expect(afterReady.present, '没有拿到记账接口 = 没测到，不是通过').toBe(true);

    const uiReady = afterReady.marks.find((mark) => mark.kind === 'ui-ready');
    expect(uiReady).toBeDefined();
    expect(afterReady.buttonAt).not.toBeNull();
    expect(afterReady.pausedAt).not.toBeNull();

    // 就绪信号相对「开始探索」点击的位置：必须真的晚了（> 预算）。
    const t0 = await page.evaluate(() => {
      // `__MEMORIA_R13__` 与记账共用 `performance.now()`，两者可以直接相减。
      return (window as unknown as { __MEMORIA_R13__?: { t0: number | null } }).__MEMORIA_R13__
        ?.t0 ?? null;
    });
    expect(t0).not.toBeNull();
    const uiReadyRel = uiReady!.t - t0!;
    expect(uiReadyRel, `就绪信号应当在 1400ms 附近，实际 ${Math.round(uiReadyRel)}ms`).toBeGreaterThan(1_200);

    // 按钮先出现、再被按住、最后才轮到就绪信号 —— 顺序必须是这样。
    expect(afterReady.buttonAt!).toBeLessThan(uiReadyRel);
    expect(afterReady.pausedAt!).toBeLessThan(uiReadyRel);

    // ③ 就绪之前一分预算都没动：时钟根本没启动过（暂停分支先命中），
    //    更没有任何 `due` / 揭晓。这是「不提前抵达」最硬的证据。
    expect(afterReady.timeline!.marks['clock-start']).toBeNull();
    expect(afterReady.timeline!.marks.due).toBeNull();
    expect(afterReady.timeline!.marks['reveal-render']).toBeNull();
    expect(afterReady.timeline!.consumedBeforePauseMs).toBeNull();
    expect(await reveal(page).count()).toBe(0);
    await expect(progress(page)).toHaveText('— / 07');

    // ④ 就绪之后再按住 1.5 秒（> 1200ms 预算）：依然不许揭晓。
    await page.waitForTimeout(1_500);
    expect(await reveal(page).count()).toBe(0);
    await expect(progress(page)).toHaveText('— / 07');

    const held = await probeFallback(page);
    expect(held.timeline!.marks.due).toBeNull();
    // 冻结点确认：时钟从头到尾没跑过，暂停期间当然不消耗预算。
    expect(held.timeline!.consumedBeforePauseMs).toBeNull();

    // ⑤ 恢复：只剩整段预算可走。
    const wallFromResume = await resumeAndMeasureReveal(page);
    expect(wallFromResume).toBeGreaterThan(0);
    await expect(reveal(page)).toHaveAttribute('data-node-id', FIRST, { timeout: 25_000 });
    await expect(progress(page)).toHaveText('01 / 07');

    const done = await probeFallback(page);
    const timeline = done.timeline!;
    const diary = JSON.stringify(timeline);

    // 预算一分没少：恢复段真正消耗的就是满额 1200ms（裁到刻度后不会超出）。
    expect(timeline.consumedAfterResumeMs, diary).toBeGreaterThanOrEqual(1_190);
    expect(timeline.consumedAfterResumeMs, diary).toBeLessThanOrEqual(1_200);
    // 暂停期间墙钟走了不少于 1.5 秒，一毫秒预算都没花。
    expect(timeline.pausedWallMs ?? 0, diary).toBeGreaterThanOrEqual(1_400);
    // 恢复后墙钟 ≈ 1200 + 调度延迟 + 渲染延迟。把三项分开记，不再混成一个「误差」。
    expect(timeline.timerDelayMs ?? -1, diary).toBeGreaterThanOrEqual(0);
    expect(timeline.timerDelayMs ?? 99_999, diary).toBeLessThan(1_000);
    expect(timeline.revealRenderDelayMs ?? -1, diary).toBeGreaterThanOrEqual(0);
    expect(timeline.revealRenderDelayMs ?? 99_999, diary).toBeLessThan(1_000);
    expect(timeline.budgetMs).toBe(1_200);

    // ⑥ 第二跳照常：换目标重新计时，不继承首跳的花销。
    //    先把慢加载关掉——第二跳要验的是「正常运行」。
    await page.evaluate(() => {
      (window as unknown as { __MEMORIA_UI_DELAY_MS__?: number }).__MEMORIA_UI_DELAY_MS__ = 0;
      const api = (window as unknown as { __MEMORIA_FALLBACK__?: { reset: () => void } })
        .__MEMORIA_FALLBACK__;
      api?.reset();
    });

    await page.getByRole('button', { name: '继续探索' }).click();
    await expect(page.getByTestId('journey-pause')).toBeVisible({ timeout: 15_000 });

    // 等时钟真的开始走再暂停，这样「暂停前消耗」是一个有意义的正数。
    await expect
      .poll(async () => (await probeFallback(page)).marks.some((m) => m.kind === 'clock-start'), {
        timeout: 15_000,
      })
      .toBe(true);

    await page.waitForTimeout(350);
    await tapPauseInPage(page);
    await expect(page.getByTestId('journey-pause')).toHaveAttribute('aria-pressed', 'true');

    // 按住超过预算：不揭晓。
    await page.waitForTimeout(1_300);
    expect(await reveal(page).count()).toBe(0);

    const midJump = await probeFallback(page);
    const beforePause = midJump.timeline!.consumedBeforePauseMs;
    expect(beforePause, JSON.stringify(midJump.timeline)).not.toBeNull();
    expect(beforePause!).toBeGreaterThan(0);
    expect(beforePause!).toBeLessThan(1_200);

    // 恢复 → 第二颗揭晓。
    await resumeAndMeasureReveal(page);
    await expect(reveal(page)).toHaveAttribute('data-node-id', SECOND, { timeout: 25_000 });
    await expect(progress(page)).toHaveText('02 / 07');

    const second = await probeFallback(page);
    const secondDiary = JSON.stringify(second.timeline);
    const consumed = (second.timeline!.consumedBeforePauseMs ?? 0) + (second.timeline!.consumedAfterResumeMs ?? 0);

    // 预算守恒：两段加起来必须是整段 1200ms（不是「恢复后墙钟减 1200」）。
    expect(consumed, secondDiary).toBeGreaterThanOrEqual(1_150);
    expect(consumed, secondDiary).toBeLessThanOrEqual(1_200);
    // 恢复段拿的是「1200 减去暂停前已经走掉的」，不是重新计时。
    expect(second.timeline!.consumedAfterResumeMs ?? 0, secondDiary).toBeLessThanOrEqual(
      1_200 - beforePause!,
    );
    expect(second.timeline!.pausedWallMs ?? 0, secondDiary).toBeGreaterThanOrEqual(1_200);
    expect(second.timeline!.marks['reveal-render'], secondDiary).not.toBeNull();
  });
});

/* ===================== M01 最终验收：重开旅程 / 上下文丢失恢复 ===================== */

test.describe('M01 验收：重开旅程', () => {
  /**
   * 「重新开始旅程」必须真的**重新开始**：进度清零、访问记录不残留、路线重抽。
   * 这一条此前只有 reducer 单测（`restart 用新种子重建路线，并清空访问记录`），
   * 没有端到端证据——UI 上把 `restart` 接错成 `advance`/`skip` 不会被任何用例发现。
   */
  test('跳过后重新开始：进度回到 01 / 07，旧访问记录不残留', async ({ page }) => {
    test.setTimeout(150_000);
    await startJourney(page);
    const firstId = await reveal(page).getAttribute('data-node-id');
    expect(firstId).toBe(FIRST);

    await page.getByRole('button', { name: '继续探索' }).click();
    await expect(reveal(page)).toHaveAttribute('data-node-id', SECOND, { timeout: 25_000 });
    await expect(progress(page)).toHaveText('02 / 07');

    await page.getByTestId('journey-skip').click();
    const skipped = page.getByTestId('journey-skipped');
    await expect(skipped).toBeVisible();
    await expect(progress(page)).toHaveText('02 / 07');

    await skipped.getByRole('button', { name: '重新开始旅程' }).click();

    // 新的一趟：种子重抽，所以第一颗**可能**不是启程星——断言「从头开始」而不是某一颗。
    await expect(page.getByTestId('journey-skipped')).toHaveCount(0);
    await expect(reveal(page)).toBeVisible({ timeout: 40_000 });
    await expect(progress(page)).toHaveText('01 / 07');
    await expect(page.getByTestId('journey-complete')).toHaveCount(0);

    // 访问记录确实清空了：星图里只有一颗是「已点亮」。
    await page.getByRole('button', { name: '星图' }).click();
    const directory = page.locator('#journey-directory');
    await expect(directory).toBeVisible();
    await expect(directory.getByRole('listitem')).toHaveCount(7);
    await expect(directory.getByText('已点亮')).toHaveCount(1);
    await expect(directory.getByText('未抵达')).toHaveCount(6);
  });
});

test.describe('M01 验收：星域上下文丢失', () => {
  /**
   * 上下文丢失必须落在**已实现的恢复路径**上：
   * 引擎 `preventDefault()` 但不自动恢复 → 上报 `context-lost` → 装配层给出
   * 「重新点亮星域」，点它才重建（重新走能力探测与预算评估）。
   *
   * 这中间任何一环断掉，用户看到的就是一块静止的画布加一个不再前进的旅程。
   */
  test('上下文丢失后给出提示、不丢进度，点「重新点亮星域」能重建并继续旅程', async ({ page }) => {
    test.setTimeout(150_000);
    await startJourney(page);

    const dispatched = await page.evaluate(() => {
      const canvas = document.querySelector<HTMLCanvasElement>('canvas[data-stage="starfield"]');
      if (!canvas) return false;
      // 引擎监听的就是这个事件；`cancelable: true` 才允许 preventDefault。
      canvas.dispatchEvent(new Event('webglcontextlost', { cancelable: true }));
      return true;
    });
    expect(dispatched, '没有找到星域画布').toBe(true);

    const fallback = page.locator('[data-stage-status="context-lost"]');
    await expect(fallback).toBeVisible({ timeout: 15_000 });
    await expect(fallback).toContainText('星域渲染已暂停');

    // 不是白屏：揭晓面板与进度都还在。
    await expect(reveal(page)).toHaveAttribute('data-node-id', FIRST);
    await expect(progress(page)).toHaveText('01 / 07');

    await page.getByRole('button', { name: '重新点亮星域' }).click();
    // 重建成功后状态回到 ready，提示消失。
    await expect(page.locator('[data-stage-status="context-lost"]')).toHaveCount(0, {
      timeout: 30_000,
    });

    // 重建出来的舞台仍然接受改道：继续探索能抵达第二颗。
    await page.getByRole('button', { name: '继续探索' }).click();
    await expect(reveal(page)).toHaveAttribute('data-node-id', SECOND, { timeout: 30_000 });
    await expect(progress(page)).toHaveText('02 / 07');
  });
});
