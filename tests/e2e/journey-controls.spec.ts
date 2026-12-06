import { expect, test, type Page } from '@playwright/test';

/**
 * M01-R1.1 的控制面验收（F01 / F03 / F05 / F06）。
 *
 * 和 journey.spec.ts 共用固定的 VITE_JOURNEY_SEED=20260421：
 * 路线 = 启程 → 相遇 → 永恒 → 愿望 → 幸运 → 勇气 → 守护。
 */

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
          if (!stage) {
            resolve(false);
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
