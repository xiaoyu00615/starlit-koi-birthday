#!/usr/bin/env node
/**
 * 摄像机证据采集的编排脚本（阶段 E）。
 *
 * 一个镜头要能「新旧可比」，必须锁死四件事：同一份种子、同一条路线、
 * 同一视口、同一个初始位姿。前三条由 `playwright.footage.config.ts` 与
 * 固定的 `VITE_JOURNEY_SEED` 保证；第四条由采集脚本「先恢复到上一颗星
 * 再起飞」保证。这个脚本负责剩下的一件事：**把每一份构建分别挂到一个端口**，
 * 让两次采集跑在同一套浏览器参数上。
 *
 * 用法：
 *   node scripts/m01camera-footage.mjs --dist artifacts/footage/dist-new \
 *     --port 4181 --out docs/evidence/m01-camera-01/videos/new-experience --mode experience
 */
import { spawn } from 'node:child_process';
import http from 'node:http';
import path from 'node:path';
import process from 'node:process';

function parseArgs(argv) {
  const args = { port: 4181, mode: 'experience' };
  for (let index = 0; index < argv.length; index += 1) {
    const key = argv[index];
    if (!key.startsWith('--')) continue;
    const value = argv[index + 1];
    args[key.slice(2)] = value;
    index += 1;
  }
  return args;
}

const args = parseArgs(process.argv.slice(2));
const dist = args.dist;
const port = Number(args.port);
const outDir = args.out;
const mode = args.mode === 'technical' ? 'technical' : 'experience';
const baseUrl = `http://127.0.0.1:${port}`;

if (!dist || !outDir) {
  console.error('缺少 --dist 或 --out');
  process.exit(2);
}

function waitForServer(url, timeoutMs = 30_000) {
  const started = Date.now();
  return new Promise((resolve, reject) => {
    const tick = () => {
      const request = http.get(url, (response) => {
        response.resume();
        resolve();
      });
      request.on('error', () => {
        if (Date.now() - started > timeoutMs) {
          reject(new Error(`预览服务没有在 ${timeoutMs}ms 内就绪：${url}`));
          return;
        }
        setTimeout(tick, 250);
      });
    };
    tick();
  });
}

const npx = process.platform === 'win32' ? 'npx.cmd' : 'npx';

const server = spawn(
  npx,
  ['vite', 'preview', '--outDir', dist, '--port', String(port), '--strictPort', '--host', '127.0.0.1', '--bypass-lock'],
  { stdio: 'inherit', shell: process.platform === 'win32' },
);

let exitCode = 1;

try {
  await waitForServer(baseUrl);

  const runner = spawn(
    npx,
    ['playwright', 'test', '--config', 'playwright.footage.config.ts'],
    {
      stdio: 'inherit',
      shell: process.platform === 'win32',
      env: {
        ...process.env,
        CAMERA_FOOTAGE: '1',
        FOOTAGE_BASE_URL: baseUrl,
        FOOTAGE_DIR: path.normalize(outDir),
        FOOTAGE_MODE: mode,
      },
    },
  );

  exitCode = await new Promise((resolve) => runner.on('exit', (code) => resolve(code ?? 1)));
} finally {
  if (process.platform === 'win32') {
    spawn('taskkill', ['/pid', String(server.pid), '/f', '/t'], { stdio: 'ignore' });
  } else {
    server.kill('SIGTERM');
  }
}

process.exit(exitCode);
