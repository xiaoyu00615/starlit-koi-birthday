import { expect, test, type Page } from '@playwright/test';

/**
 * 浏览器侧 tsconfig 有意不引入 Node 全局（`types: ["vite/client"]`），
 * 免得 Node 类型污染 `src`。这个采集脚本只需要读两个环境变量，
 * 所以在这里就地声明，而不是把整包 Node 类型塞进浏览器 program。
 */
declare const process: { env: Record<string, string | undefined> };

/**
 * 摄像机证据采集（阶段 E）。
 *
 * 这个文件**不进常规端到端**：只有 `CAMERA_FOOTAGE=1` 时才运行，因为它录制视频、
 * 串行执行、并且要求一个已经构建好的站点（`FOOTAGE_BASE_URL`）。
 *
 * 采集口径（同一颗树、同一份种子、同一视口、同一初始位姿）：
 * - 种子固定 20260421（见 playwright 配置）；
 * - 视口 1280×720，视频同尺寸，串行运行避免并行负载把帧率打下来；
 * - 每颗镜头都是「恢复到上一颗星（刷新恢复路径）→ 点继续」，
 *   所以镜头起点就是该节点的标准停靠位，不含上一段的尾巴；
 * - 体验版：生产构建（不含 Camera Lab）；技术版：证据构建（VITE_EXPOSE_STAGE=1）
 *   并展开叠加层。
 */

const ENABLED = Boolean(process.env.CAMERA_FOOTAGE);
const OUT_DIR = process.env.FOOTAGE_DIR ?? 'artifacts/footage/manual';
const MODE = process.env.FOOTAGE_MODE === 'technical' ? 'technical' : 'experience';

test.skip(!ENABLED, '证据采集专用：CAMERA_FOOTAGE=1 时运行');

test.describe.configure({ mode: 'serial' });

test.use({
  viewport: { width: 1280, height: 720 },
  video: { mode: 'on', size: { width: 1280, height: 720 } },
});

/** 固定种子下的路线（与 journey.spec.ts 的断言一致）。 */
const ORDER = ['departure', 'encounter', 'eternity', 'wish', 'fortune', 'courage', 'guardian'] as const;
const SEED = 20260421;

const reveal = (page: Page) => page.getByTestId('node-reveal');
const canvas = (page: Page) => page.locator('canvas[data-stage="starfield"]');
const pauseButton = (page: Page) => page.getByTestId('journey-pause');
const directory = (page: Page) => page.locator('#journey-directory');

const STAGE_TIMEOUT = 25_000;

/** 构造「已经点亮前 index+1 颗星」的存档，走刷新恢复路径落位。 */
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

/** 技术版：展开工作台，确认叠加层与读数都在跑。 */
async function enableOverlay(page: Page): Promise<void> {
  if (MODE !== 'technical') return;

  const panel = page.getByTestId('camera-lab-panel');
  await expect(panel).toBeVisible({ timeout: STAGE_TIMEOUT });

  if ((await panel.getAttribute('data-open')) !== '1') {
    await page.locator('[data-lab-action="collapse"]').click();
  }
  await expect(panel).toHaveAttribute('data-open', '1');
  await expect(page.getByTestId('camera-lab-readout')).toBeVisible();
}

/** 飞行开始后等一会，确保进入巡航段（而不是段首的端点锚定期）。 */
async function settleIntoFlight(page: Page, ms = 1100): Promise<void> {
  await expect(pauseButton(page)).toBeVisible({ timeout: 5_000 });
  await page.waitForTimeout(ms);
}

async function selectFromMap(page: Page, name: RegExp): Promise<void> {
  await page.getByRole('button', { name: '星图' }).click();
  await expect(directory(page)).toBeVisible();
  await directory(page).getByRole('button', { name }).click();
  await expect(directory(page)).toHaveCount(0);
}

async function saveVideo(page: Page, name: string): Promise<void> {
  const video = page.video();
  await page.context().close();
  if (video) {
    // 直接用正斜杠拼路径：`saveAs` 接受任何平台可用的字符串路径，
    // 引 node:path 会把 Node 类型带进浏览器侧的 program。
    await video.saveAs(`${OUT_DIR}/${name}.webm`);
  }
}

type Shot = {
  id: string;
  /** 起始星（已点亮）。-1 表示从首页入场。 */
  at: number;
  title: string;
};

const SHOTS: Shot[] = [
  { id: '01-entry', at: -1, title: '入场：首页全景机位 → 启程星' },
  { id: '02-departure-encounter', at: 0, title: '启程 → 相遇' },
  { id: '03-encounter-eternity', at: 1, title: '相遇 → 永恒' },
  { id: '04-eternity-wish', at: 2, title: '永恒 → 愿望' },
  { id: '05-wish-fortune', at: 3, title: '愿望 → 幸运' },
  { id: '06-fortune-courage', at: 4, title: '幸运 → 勇气' },
  { id: '07-courage-guardian', at: 5, title: '勇气 → 守护' },
  { id: '08-reverse-guardian-wish', at: 6, title: '反向：守护 → 愿望' },
  { id: '09-pause-redirect', at: 5, title: '中途：暂停 → 改道 → 抵达' },
  { id: '10-pause-resume', at: 5, title: '暂停与恢复' },
];

for (const shot of SHOTS) {
  test(`shot ${shot.id} — ${shot.title}`, async ({ page }) => {
    test.setTimeout(90_000);

    if (shot.at < 0) {
      // 入场：从首页点「开始探索」，走真实的入场引导线。
      await page.goto('/');
      await expect(page.getByRole('button', { name: '开始探索' })).toBeVisible({
        timeout: STAGE_TIMEOUT,
      });
      await enableOverlay(page);
      await page.getByRole('button', { name: '开始探索' }).click();
      await expect(page).toHaveURL(/\/journey$/);
      await expect(reveal(page)).toBeVisible({ timeout: 20_000 });
      await expect(reveal(page)).toHaveAttribute('data-node-id', 'departure');
      // 抵达后停留：看构图收拢与点亮。
      await page.waitForTimeout(1600);
      await saveVideo(page, shot.id);
      return;
    }

    await openAt(page, shot.at);
    await enableOverlay(page);

    if (shot.id === '08-reverse-guardian-wish') {
      await selectFromMap(page, /愿望星/);
      await expect(reveal(page)).toBeVisible({ timeout: 20_000 });
      await expect(reveal(page)).toHaveAttribute('data-node-id', 'wish');
      await page.waitForTimeout(1600);
      await saveVideo(page, shot.id);
      return;
    }

    if (shot.id === '09-pause-redirect') {
      await page.getByRole('button', { name: '继续探索' }).click();
      await settleIntoFlight(page);

      await pauseButton(page).click();
      await expect(pauseButton(page)).toHaveAttribute('aria-pressed', 'true');
      await page.waitForTimeout(1200); // 冻住 1.2 秒，看得见「真的停了」

      await selectFromMap(page, /永恒星/);
      // 选星之后可能仍处于暂停：等到真的动起来（暂停按钮消失或状态切换）。
      const resumed = pauseButton(page);
      if (await resumed.isVisible()) {
        const pressed = await resumed.getAttribute('aria-pressed');
        if (pressed === 'true') await resumed.click();
      }

      await expect(reveal(page)).toBeVisible({ timeout: 30_000 });
      await expect(reveal(page)).toHaveAttribute('data-node-id', 'eternity');
      await page.waitForTimeout(1600);
      await saveVideo(page, shot.id);
      return;
    }

    if (shot.id === '10-pause-resume') {
      await page.getByRole('button', { name: '继续探索' }).click();
      await settleIntoFlight(page);
      await pauseButton(page).click();
      await expect(pauseButton(page)).toHaveAttribute('aria-pressed', 'true');
      await page.waitForTimeout(1500);
      await pauseButton(page).click();
      await expect(reveal(page)).toBeVisible({ timeout: 30_000 });
      await expect(reveal(page)).toHaveAttribute('data-node-id', 'guardian');
      await page.waitForTimeout(1600);
      await saveVideo(page, shot.id);
      return;
    }

    // 普通航段：继续 → 抵达 → 停留看构图。
    const next = ORDER[shot.at + 1]!;
    await page.getByRole('button', { name: '继续探索' }).click();
    await expect(reveal(page)).toBeVisible({ timeout: 20_000 });
    await expect(reveal(page)).toHaveAttribute('data-node-id', next);
    await page.waitForTimeout(1600);
    await saveVideo(page, shot.id);
  });
}
