import { fileURLToPath, URL } from 'node:url';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// MEMORIA 构建配置。
// 说明：
// - base 保持 '/'，SPA 部署（Vercel）需要根路径。
// - 3D / 动画引擎（three、gsap）在后续阶段按需接入，本轮不做 code splitting 预设。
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
  },
});
