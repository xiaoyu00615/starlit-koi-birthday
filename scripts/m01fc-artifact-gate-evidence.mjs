#!/usr/bin/env node
/**
 * A3：Artifact 上传门禁的负对照矩阵（真实 CLI 进程）。
 *
 * 用法：node scripts/m01fc-artifact-gate-evidence.mjs
 * 产出：docs/evidence/m01-camera-01/artifact-gate-matrix.json
 *
 * 每条用例都真的 spawn 一次 `m01fc-artifact-gate.mjs`（必要时先跑
 * `m01fc-package-evidence.mjs` 造出暂存目录），读它的 `$GITHUB_OUTPUT`。
 * 这不是「检查 YAML 里有没有某个字符串」，而是本地可执行链路的行为记录。
 *
 * **远程 upload-artifact 的真实行为不由这个脚本证明**：它只证明「决策」。
 * 远程那一段由 scratch 分支上的真实 CI 运行另外取证，两者在报告里分开写。
 */
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, '..');
const OUT_DIR = path.join(REPO_ROOT, 'docs/evidence/m01-camera-01');

const CANARY_VALUE = 'canary-FAKE-not-a-real-key-0123456789';
const CANARY_KEY = 'MEMORIA_CANARY_TOKEN';

const gateCli = path.join(HERE, 'm01fc-artifact-gate.mjs');
const packageCli = path.join(HERE, 'm01fc-package-evidence.mjs');

function runGate(root, { browser, sanitize, scan, manifest }) {
  const outputFile = path.join(root, `gate-${Math.random().toString(36).slice(2)}.txt`);
  const result = spawnSync(
    process.execPath,
    [
      gateCli,
      '--browser',
      browser,
      '--sanitize',
      sanitize,
      '--scan',
      scan,
      '--manifest',
      manifest,
    ],
    { cwd: REPO_ROOT, encoding: 'utf8', env: { ...process.env, GITHUB_OUTPUT: outputFile } },
  );

  const output = existsSync(outputFile) ? readFileSync(outputFile, 'utf8') : '';
  const read = (key) => {
    const match = output.match(new RegExp(`^${key}=(.*)$`, 'm'));
    return match ? match[1].trim() : null;
  };

  return {
    exitCode: result.status,
    allow: read('allow'),
    reason: read('reason'),
    staged: read('staged'),
  };
}

/** 造一个干净的暂存目录（等价于「清洗与扫描都通过了」）。 */
function stagedFixture(root) {
  const sources = path.join(root, 'playwright-report');
  mkdirSync(sources, { recursive: true });
  writeFileSync(
    path.join(sources, 'report.json'),
    JSON.stringify({
      config: {
        testDir: 'tests/e2e',
        webServer: {
          url: 'http://127.0.0.1:4173',
          env: {
            ...Object.fromEntries(
              Array.from({ length: 12 }, (_, index) => [`MACHINE_VAR_${index}`, `v${index}`]),
            ),
            [CANARY_KEY]: CANARY_VALUE,
          },
        },
      },
      suites: [],
      stats: { expected: 0, unexpected: 1, flaky: 0, skipped: 0 },
    }),
    'utf8',
  );
  writeFileSync(path.join(sources, 'run.txt'), '一条诊断，没有凭据。\n', 'utf8');
  writeFileSync(path.join(sources, 'trace.zip'), 'PK\u0003\u0004fake', 'utf8');
  writeFileSync(path.join(sources, 'shot.png'), 'fakepng', 'utf8');

  const staging = path.join(root, 'artifacts/evidence');
  const packaged = spawnSync(
    process.execPath,
    [packageCli, '--out', staging, '--source', sources],
    { cwd: REPO_ROOT, encoding: 'utf8' },
  );

  const manifestPath = path.join(staging, 'evidence-manifest.json');
  return {
    staging,
    manifestPath,
    packageExit: packaged.status,
    packageStdout: packaged.stdout,
    manifest: existsSync(manifestPath)
      ? JSON.parse(readFileSync(manifestPath, 'utf8'))
      : null,
  };
}

/** 造一个「文本里带凭据」的源目录，让打包步骤失败。 */
function blockedFixture(root) {
  const sources = path.join(root, 'playwright-report');
  mkdirSync(sources, { recursive: true });
  writeFileSync(
    path.join(sources, 'env-dump.txt'),
    `  ${CANARY_KEY}=${CANARY_VALUE}\n`,
    'utf8',
  );
  const staging = path.join(root, 'artifacts/evidence');
  const packaged = spawnSync(
    process.execPath,
    [packageCli, '--out', staging, '--source', sources],
    { cwd: REPO_ROOT, encoding: 'utf8' },
  );
  const manifestPath = path.join(staging, 'evidence-manifest.json');
  return {
    staging,
    manifestPath,
    packageExit: packaged.status,
    packageStderr: packaged.stderr,
    manifest: existsSync(manifestPath)
      ? JSON.parse(readFileSync(manifestPath, 'utf8'))
      : null,
  };
}

const cases = [];

// 1. 允许：测试失败 + 清洗成功 + 扫描成功 + 有已审产物。
{
  const root = mkdtempSync(path.join(tmpdir(), 'memoria-mx-allow-'));
  const fixture = stagedFixture(root);
  const decision = runGate(root, {
    browser: 'failure',
    sanitize: 'success',
    scan: 'success',
    manifest: fixture.manifestPath,
  });
  cases.push({
    id: 'allow-all-ready',
    expectation: '允许上传',
    signals: { browser: 'failure', sanitize: 'success', scan: 'success' },
    packageExit: fixture.packageExit,
    stagedCount: fixture.manifest?.counts?.staged ?? 0,
    stagedCategories: fixture.manifest?.categories ?? null,
    excludedBinaries: fixture.manifest?.rejected?.map((item) => item.category) ?? [],
    decision,
    passed: decision.allow === 'true',
  });
}

// 2. 拒绝：扫描失败 —— 旧 `if: failure()` 正是在这里把不安全产物放出去。
{
  const root = mkdtempSync(path.join(tmpdir(), 'memoria-mx-scanfail-'));
  const fixture = stagedFixture(root);
  const decision = runGate(root, {
    browser: 'failure',
    sanitize: 'success',
    scan: 'failure',
    manifest: fixture.manifestPath,
  });
  cases.push({
    id: 'deny-scan-failed',
    expectation: '禁止上传',
    signals: { browser: 'failure', sanitize: 'success', scan: 'failure' },
    stagedCount: fixture.manifest?.counts?.staged ?? 0,
    decision,
    passed: decision.allow === 'false',
  });
}

// 3. 拒绝：清洗失败（文本里真的带凭据）。
{
  const root = mkdtempSync(path.join(tmpdir(), 'memoria-mx-sanitizefail-'));
  const fixture = blockedFixture(root);
  const decision = runGate(root, {
    browser: 'failure',
    sanitize: fixture.packageExit === 0 ? 'success' : 'failure',
    scan: 'success',
    manifest: fixture.manifestPath,
  });
  cases.push({
    id: 'deny-sanitize-failed',
    expectation: '禁止上传',
    signals: {
      browser: 'failure',
      sanitize: fixture.packageExit === 0 ? 'success' : 'failure',
      scan: 'success',
    },
    packageExit: fixture.packageExit,
    blockedFiles: fixture.manifest?.blocked ?? null,
    decision,
    passed: decision.allow === 'false' && fixture.packageExit !== 0,
  });
}

// 4. 拒绝：没有已审产物。
{
  const root = mkdtempSync(path.join(tmpdir(), 'memoria-mx-empty-'));
  const decision = runGate(root, {
    browser: 'failure',
    sanitize: 'success',
    scan: 'success',
    manifest: path.join(root, 'missing.json'),
  });
  cases.push({
    id: 'deny-no-staged',
    expectation: '禁止上传',
    signals: { browser: 'failure', sanitize: 'success', scan: 'success' },
    stagedCount: 0,
    decision,
    passed: decision.allow === 'false',
  });
}

// 5. 拒绝：测试通过（不得误上传失败报告）。
{
  const root = mkdtempSync(path.join(tmpdir(), 'memoria-mx-green-'));
  const fixture = stagedFixture(root);
  const decision = runGate(root, {
    browser: 'success',
    sanitize: 'success',
    scan: 'success',
    manifest: fixture.manifestPath,
  });
  cases.push({
    id: 'deny-tests-passed',
    expectation: '禁止上传',
    signals: { browser: 'success', sanitize: 'success', scan: 'success' },
    decision,
    passed: decision.allow === 'false',
  });
}

// 6. 拒绝：扫描被跳过（跳过不是通过）。
{
  const root = mkdtempSync(path.join(tmpdir(), 'memoria-mx-skip-'));
  const fixture = stagedFixture(root);
  const decision = runGate(root, {
    browser: 'failure',
    sanitize: 'success',
    scan: 'skipped',
    manifest: fixture.manifestPath,
  });
  cases.push({
    id: 'deny-scan-skipped',
    expectation: '禁止上传',
    signals: { browser: 'failure', sanitize: 'success', scan: 'skipped' },
    decision,
    passed: decision.allow === 'false',
  });
}

// 7. 拒绝：运行被取消。
{
  const root = mkdtempSync(path.join(tmpdir(), 'memoria-mx-cancel-'));
  const fixture = stagedFixture(root);
  const decision = runGate(root, {
    browser: 'cancelled',
    sanitize: 'success',
    scan: 'success',
    manifest: fixture.manifestPath,
  });
  cases.push({
    id: 'deny-cancelled',
    expectation: '禁止上传',
    signals: { browser: 'cancelled', sanitize: 'success', scan: 'success' },
    decision,
    passed: decision.allow === 'false',
  });
}

const evidence = {
  generatedAt: new Date().toISOString(),
  commit: process.env.GITHUB_SHA ?? null,
  scope:
    '本文件记录上传**决策**在本地真实 CLI 进程上的行为；远程 upload-artifact 的实际行为由 scratch 分支的真实 CI 运行单独取证。',
  // 字段名刻意不叫 `key`：`key` 是凭据键名后缀，会被 `evidence:check` 的
  // `credential-field` 规则拦下——这份证据自己也得过同一道门禁。
  canary: { variable: CANARY_KEY, valueShape: 'canary-FAKE-not-a-real-key-…（虚构值，不是真实密钥）' },
  cases,
  allPassed: cases.every((item) => item.passed),
};

mkdirSync(OUT_DIR, { recursive: true });
writeFileSync(
  path.join(OUT_DIR, 'artifact-gate-matrix.json'),
  `${JSON.stringify(evidence, null, 2)}\n`,
  'utf8',
);

for (const item of cases) {
  console.log(
    `${item.passed ? 'PASS' : 'FAIL'}  ${item.id.padEnd(24)} 期望=${item.expectation} 实际=${item.decision.allow}  ${item.decision.reason}`,
  );
}

if (!evidence.allPassed) process.exit(1);
console.log(`\n证据：docs/evidence/m01-camera-01/artifact-gate-matrix.json（${cases.length} 条）`);
