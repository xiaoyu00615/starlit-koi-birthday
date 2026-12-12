import { fileURLToPath, URL } from 'node:url';
import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';

// 单元 / 组件测试：jsdom 环境，测试入口在 tests/setup.ts。
export default defineConfig({
  plugins: [react()],
  resolve: {
    alias: {
      '@': fileURLToPath(new URL('./src', import.meta.url)),
    },
  },
  test: {
    environment: 'jsdom',
    setupFiles: ['./tests/setup.ts'],
    include: ['src/**/*.test.{ts,tsx}', 'tests/**/*.test.{ts,tsx}'],
    exclude: ['tests/e2e/**'],
    css: true,
    restoreMocks: true,
    // 默认 5 s 对这套「42 条航段 × 真实控制器」的套件太紧：单跑 1.7–8.7 s，
    // 全量并行时会被挤爆成 TestTimeoutError。**只放超时，不动任何判据**——
    // 上一轮全量跑里这三处已经贴着 5 s（4941 / 4692 / 5203 ms）。
    testTimeout: 60_000,
  },
});
