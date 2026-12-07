import { defineConfig, devices } from '@playwright/test';

/**
 * 摄像机证据采集专用配置。
 *
 * 与 `playwright.config.ts` 的区别只有三点，都是为了「可比对」：
 * - **不自带 web server**：采集要分别指向「新构建」「旧构建」「证据构建」，
 *   由 `scripts/m01camera-footage.mjs` 起静态预览服务并通过 `FOOTAGE_BASE_URL` 传入；
 * - **单 worker 串行**：并行采集会让帧率掉下来，录出来的东西不可比；
 * - **固定 1280×720**：视口与视频同尺寸，旧新两份逐像素同框。
 */
const BASE_URL = process.env.FOOTAGE_BASE_URL ?? 'http://127.0.0.1:4173';

export default defineConfig({
  testDir: './tests/e2e',
  // 录像与数值采集共用这套浏览器参数（同视口、串行、不重试）。
  testMatch: ['camera-footage.spec.ts', 'camera-acceptance.spec.ts'],
  fullyParallel: false,
  workers: 1,
  timeout: 120_000,
  // list 给人看，json 给 `scripts/m01camera-acceptance.mjs` 读：
  // 只有 JSON 报告会把 `attach(..., { body })` 的内容真正落盘（base64）。
  reporter: [
    ['list'],
    ['json', { outputFile: 'test-results/playwright-results.json' }],
  ],
  use: {
    baseURL: BASE_URL,
    trace: 'off',
    screenshot: 'off',
    video: { mode: 'on', size: { width: 1280, height: 720 } },
  },
  projects: [
    {
      name: 'chromium',
      use: { ...devices['Desktop Chrome'], viewport: { width: 1280, height: 720 } },
    },
  ],
});
