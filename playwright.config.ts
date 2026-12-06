import { defineConfig, devices } from '@playwright/test';

const PORT = 4173;
const BASE_URL = `http://127.0.0.1:${PORT}`;

// 浏览器端到端测试：默认使用 Chromium，直接跑 Vite dev server。
// 首次运行前需要 `npx playwright install chromium`。
export default defineConfig({
  testDir: './tests/e2e',
  fullyParallel: true,
  forbidOnly: Boolean(process.env.CI),
  retries: process.env.CI ? 1 : 0,
  workers: process.env.CI ? 1 : undefined,
  // 旅程用例要等真实镜头飞行（每段 1.5–3.4s），并行跑时默认 30s 会误判超时。
  timeout: 60_000,
  reporter: [['list']],
  use: {
    baseURL: BASE_URL,
    trace: 'on-first-retry',
    screenshot: 'only-on-failure',
  },
  projects: [
    {
      name: 'chromium',
      use: { ...devices['Desktop Chrome'] },
    },
  ],
  webServer: {
    command: `npm run dev -- --host 127.0.0.1 --port ${PORT} --strictPort`,
    url: BASE_URL,
    reuseExistingServer: !process.env.CI,
    timeout: 120_000,
    // 固定种子：路线与祝福文案在端到端测试里必须可复现，断言才能盯住具体节点。
    //
    // 这里**只写**必须覆盖的变量，不要展开 `process.env`。
    // 原因有两条，缺一不可：
    //   1. 冗余：Playwright 启动 web server 时自己做
    //      `{...DEFAULT_ENVIRONMENT_VARIABLES, ...process.env, ...webServer.env}`，
    //      子进程本来就继承整份环境，配置里的展开不会「多给」任何东西。
    //   2. 危险：`webServer.env` 是**写进报告**的配置字段。JSON reporter 会把解析后的
    //      config 整份序列化，一旦这里展开 process.env，整机密钥就会跟着报告落盘，
    //      再被 CI artifact 上传（M01 曾因此被 GitHub Push Protection 拦下）。
    env: {
      VITE_JOURNEY_SEED: '20260421',
    },
  },
});
