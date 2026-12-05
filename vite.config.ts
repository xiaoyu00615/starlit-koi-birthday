import { fileURLToPath, URL } from 'node:url';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// MEMORIA 构建配置。
//
// 包体策略（M01 实测，详见 docs/engine/PERFORMANCE.md）：
// - 初始包不含 three.js：星空引擎整个挂在 RootLayout 的 lazy 边界后面，
//   index 约 357 kB（gzip 115 kB），只有进入 `/` 或 `/journey` 才会去取场景包。
// - 场景包约 575 kB（gzip 145 kB），其中 three.js 本体占绝大部分。
//   它是懒加载的单一路由块，拆得更碎只会增加请求数，不会减少首屏字节。
// - 因此把体积告警阈值提到 620 kB：不是「忽略告警」，而是把阈值放在这个块的
//   真实大小之上，让后续真正的新增膨胀还能被看见。
// - base 保持 '/'，SPA 部署（Vercel）需要根路径。
export default defineConfig({
  plugins: [react()],
  resolve: {
    alias: {
      '@': fileURLToPath(new URL('./src', import.meta.url)),
    },
  },
  server: {
    port: 5173,
    strictPort: false,
  },
  preview: {
    port: 4173,
  },
  build: {
    outDir: 'dist',
    sourcemap: false,
    chunkSizeWarningLimit: 620,
  },
});
