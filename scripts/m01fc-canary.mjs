#!/usr/bin/env node
/**
 * S01-C canary：用**真实的 Playwright 进程**证明两件事。
 *
 *   红：修复前的 config 形状（`webServer.env: { ...process.env, … }`）
 *       生成出来的 JSON 报告里确实带着整份环境，canary 能被扫出来。
 *   绿：当前仓库的 `playwright.config.ts` 生成出来的报告里没有 canary。
 *
 * 为什么不用单测代替：单测只能证明「我们的扫描函数认得这种形状」，
 * 证明不了「Playwright 真的会把它写进报告」。这一步必须让真实 reporter 跑一次。
 *
 * 用法：node scripts/m01fc-canary.mjs
 * 产出：docs/evidence/m01-final-closure/canary.json（只记布尔、计数、规则名）
 *       docs/evidence/m01-final-closure/canary-report.sanitized.json（脱敏后的报告样例）
 *
 * 全程使用虚构的 canary 值，不读取、不写出任何真实凭据。
 */
import { execFileSync } from 'node:child_process';
import { mkdir, readFile, writeFile, rm } from 'node:fs/promises';
import path from 'node:path';
import { sanitizePlaywrightReport, scanText, scanValue } from './lib/report-safety.mjs';

const ROOT = process.cwd();
const TMP = path.join(ROOT, '.canary-tmp');
const EVIDENCE = path.join(ROOT, 'docs', 'evidence', 'm01-final-closure');
const CANARY_KEY = 'MEMORIA_CANARY_TOKEN';
const CANARY_VALUE = 'canary-FAKE-not-a-real-key-0123456789';

const PP = process.platform === 'win32' ? 'npx.cmd' : 'npx';

async function runPlaywrightList(configPath, outputPath) {
  const args = ['playwright', 'test', '--list', '--reporter=json'];
  if (configPath) args.push('-c', configPath);

  const stdout = execFileSync(PP, args, {
    cwd: ROOT,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
    shell: process.platform === 'win32',
    env: { ...process.env, [CANARY_KEY]: CANARY_VALUE },
  });

  // `--list` 只打印 JSON，不做任何文件写入；直接落盘自己拿到的文本。
  await writeFile(outputPath, stdout, 'utf8');
  return stdout;
}

const legacyConfigSource = `// 由 scripts/m01fc-canary.mjs 运行时生成，仅用于 canary 证明，不入库。
// 完整复刻 M01-R1.3 修复前的写法：webServer.env 展开整份 process.env。
import { defineConfig, devices } from '@playwright/test';

export default defineConfig({
  testDir: ${JSON.stringify(path.join(ROOT, 'tests', 'e2e').replace(/\\/g, '/'))},
  fullyParallel: true,
  reporter: [['list']],
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }],
  webServer: {
    command: 'npm run dev -- --host 127.0.0.1 --port 4173 --strictPort',
    url: 'http://127.0.0.1:4173',
    reuseExistingServer: true,
    timeout: 120_000,
    env: {
      ...(process.env as Record<string, string>),
      VITE_JOURNEY_SEED: '20260421',
    },
  },
});
`;

await mkdir(TMP, { recursive: true });
await mkdir(EVIDENCE, { recursive: true });

const legacyConfigPath = path.join(TMP, 'legacy.config.ts');
const legacyRawPath = path.join(TMP, 'legacy-raw.json');
const currentRawPath = path.join(TMP, 'current-raw.json');
const sanitizedPath = path.join(EVIDENCE, 'canary-report.sanitized.json');

await writeFile(legacyConfigPath, legacyConfigSource, 'utf8');

console.log('1/4 用修复前的 config 形状生成真实报告…');
await runPlaywrightList(legacyConfigPath, legacyRawPath);
const legacyRaw = await readFile(legacyRawPath, 'utf8');

console.log('2/4 用当前仓库的 config 生成真实报告…');
await runPlaywrightList(undefined, currentRawPath);
const currentRaw = await readFile(currentRawPath, 'utf8');

/** 只回规则名与位置，不回原文。 */
const summarize = (findings) => ({
  count: findings.length,
  rules: [...new Set(findings.map((item) => item.rule))].sort(),
  where: findings.slice(0, 6).map((item) => `${item.file}:${item.line}`),
});

const legacyReport = JSON.parse(legacyRaw);
const legacyEnvCount = Object.keys(legacyReport?.config?.webServer?.env ?? {}).length;
const legacyTextFindings = scanText(legacyRaw, 'legacy-raw.json');
const legacyStructuralFindings = scanValue(legacyReport, '$').map((item) => ({
  ...item,
  file: `legacy-raw.json#${item.file}`,
}));
const currentTextFindings = scanText(currentRaw, 'current-raw.json');
const currentStructuralFindings = scanValue(JSON.parse(currentRaw), '$').map((item) => ({
  ...item,
  file: `current-raw.json#${item.file}`,
}));

const { report: sanitizedReport, removedPaths, redactions } = sanitizePlaywrightReport(legacyReport);
const sanitizedText = JSON.stringify(sanitizedReport, null, 2);
const sanitizedFindings = [
  ...scanText(sanitizedText, 'sanitized.json'),
  ...scanValue(sanitizedReport, '$').map((item) => ({ ...item, file: `sanitized.json#${item.file}` })),
];

await writeFile(sanitizedPath, `${sanitizedText}\n`, 'utf8');

const canaryIn = (text) => text.includes(CANARY_VALUE);

const evidence = {
  generatedAt: new Date().toISOString(),
  canary: {
    // 只记变量名与「是不是假值」，不记值本身。
    variable: CANARY_KEY,
    valueShape: 'canary-FAKE-…（虚构，非真实凭据）',
  },
  legacy: {
    description: '修复前形状：webServer.env 展开 process.env',
    leakedEnvVariables: legacyEnvCount,
    canaryPresentInRawReport: canaryIn(legacyRaw),
    textScan: summarize(legacyTextFindings),
    structuralScan: summarize(legacyStructuralFindings),
  },
  current: {
    description: '当前 playwright.config.ts：webServer.env 只写 VITE_JOURNEY_SEED',
    leakedEnvVariables: Object.keys(JSON.parse(currentRaw)?.config?.webServer?.env ?? {}).length,
    canaryPresentInRawReport: canaryIn(currentRaw),
    textScan: summarize(currentTextFindings),
    structuralScan: summarize(currentStructuralFindings),
  },
  sanitized: {
    canaryPresent: canaryIn(sanitizedText),
    removedFields: removedPaths.length,
    redactions,
    residualFindings: summarize(sanitizedFindings),
    keptTestTitles: (sanitizedReport.suites ?? []).length,
  },
  verdict: {
    redReproduced: canaryIn(legacyRaw) && legacyTextFindings.length > 0,
    greenOnCurrentConfig: !canaryIn(currentRaw) && currentTextFindings.length === 0,
    sanitizerRemovesCanary: !canaryIn(sanitizedText) && sanitizedFindings.length === 0,
  },
};

await writeFile(path.join(EVIDENCE, 'canary.json'), `${JSON.stringify(evidence, null, 2)}\n`, 'utf8');

// 清理临时目录：里面有整份 process.env 的报告，绝不能留在工作区。
await rm(TMP, { recursive: true, force: true });

console.log('3/4 判定');
console.log(`  红（修复前形状）：泄漏 ${legacyEnvCount} 个环境变量，canary 出现在报告里 = ${canaryIn(legacyRaw)}`);
console.log(`     文本命中 ${legacyTextFindings.length} 处，规则 ${evidence.legacy.textScan.rules.join(', ')}`);
console.log(`  绿（当前 config）：泄漏 ${evidence.current.leakedEnvVariables} 个，canary 出现 = ${canaryIn(currentRaw)}，命中 ${currentTextFindings.length} 处`);
console.log(`  脱敏后：canary = ${canaryIn(sanitizedText)}，剥离字段 ${removedPaths.length} 个，残留命中 ${sanitizedFindings.length} 处`);

console.log('4/4 写证据');
console.log(`  ${path.relative(ROOT, path.join(EVIDENCE, 'canary.json'))}`);
console.log(`  ${path.relative(ROOT, sanitizedPath)}`);

const ok =
  evidence.verdict.redReproduced &&
  evidence.verdict.greenOnCurrentConfig &&
  evidence.verdict.sanitizerRemovesCanary;

if (!ok) {
  console.error('canary 判定失败：三项必须同时成立（红能复现 / 绿为干净 / 脱敏有效）');
  process.exit(1);
}

console.log('canary 通过：旧路径泄漏可复现，新路径与脱敏输出均不含 canary。');
