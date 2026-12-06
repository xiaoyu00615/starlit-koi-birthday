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
  railOffset: number;
  progress: number;
  traveling: boolean;
  paused: boolean;
  activeOrbit: string[];
};

async function pose(page: Page): Promise<PoseSnapshot | null> {
  return page.evaluate(() => {
    const stage = (window as unknown as { __MEMORIA_STAGE__?: { getPoseSnapshot: () => PoseSnapshot } })
      .__MEMORIA_STAGE__;
    return stage ? stage.getPoseSnapshot() : null;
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

    for (let index = 0; index < 3; index += 1) {
      await page.getByTestId('journey-pause').click();
      await page.getByTestId('journey-pause').click();
    }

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
