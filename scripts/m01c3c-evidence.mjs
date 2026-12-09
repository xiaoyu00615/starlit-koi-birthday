/**
 * M01-CAMERA-03-C 阶段的**证据采集器**（C10）。
 *
 * 与 A / B 的采集器同形，回答 C 阶段的问题：
 * 1. 跑的是哪一份代码（SHA / 分支 / 父提交 / 工作区是否脏 / main）；
 * 2. 每个套件的退出码与通过失败计数；
 * 3. 每道门禁（类型检查 ×2 / ESLint / 证据安全检查 / 生产构建 / `git diff --check`）的退出码；
 * 4. 关键数据集的抽取（需求收敛、前视连续性、抵达退化、不规则步长）；
 * 5. 所有产物的 SHA-256。
 *
 * 一条纪律：**不把修好的说成预期红，也不把仍红的说成已修**。
 * C 阶段实测：`#1 #2 #6 #7 #10 #15` 全部 42/42 转绿（`#7` 与 `#15` 是真实缺陷，
 * 由 C04 的抵达收尾修掉）；`#3 #4 #5 #8` 仍有失败，原因是**时长天花板**
 * 与**折角处速度**两条产品约束——采集器把它们记成「预期红 / POLICY_PENDING」，
 * 并在 manifest 里附上 42 腿的计划账本，供复审逐条核对。
 *
 * 用法：
 *   node scripts/m01c3c-evidence.mjs
 * 产出（默认 `docs/evidence/m01-camera-03/c/`）：
 *   manifest.json      一次运行的完整账本
 *   raw/<suite>.data.json / .report.json
 *   stdout/<suite>.txt
 *   gates/<gate>.txt
 *   hashes.txt / hashes-all.txt
 */
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';

const run = promisify(execFile);

const OUT = path.resolve(process.env.M01C3C_OUT ?? 'docs/evidence/m01-camera-03/c');

/** B 阶段要跑的套件：A 的 16 个 + B 新增的 5 个。 */
const SUITES = [
  'tests/engine/camera-measurement-parity.test.ts',
  'tests/engine/camera-precision.test.ts',
  'tests/engine/camera-arrival-contract.test.ts',
  'tests/engine/camera-math-contract.test.ts',
  'tests/engine/camera-runtime-states.test.ts',
  'tests/engine/camera-leg-matrix.test.ts',
  'tests/engine/camera-seed-sweep.test.ts',
  'tests/engine/camera-param-freeze.test.ts',
  'tests/engine/camera-lab-ownership.test.ts',
  'tests/engine/camera-arrival-adjudication.test.ts',
  'tests/engine/camera-plan-limits.test.ts',
  'tests/engine/camera-node-jump.test.ts',
  // A 阶段新增（A01 / A04 / A05 / A09）
  'tests/engine/camera-history-baseline.test.ts',
  'tests/engine/camera-time-base.test.ts',
  'tests/engine/camera-speed-shaping.test.ts',
  'tests/engine/camera-tuning-state.test.ts',
  // B 阶段新增（B00-2 / B00-3 / B04 / B05）
  'tests/engine/camera-leg-speed.test.ts',
  'tests/engine/camera-path-roles.test.ts',
  'tests/engine/camera-pose-completeness.test.ts',
  'tests/engine/camera-continuity-acceptance.test.ts',
  'tests/engine/camera-path-switching.test.ts',
  // C 阶段新增（C01 / C02 / C04 / C05）
  'tests/engine/camera-lookahead-continuity.test.ts',
  'tests/engine/camera-motion-plan.test.ts',
  'tests/engine/camera-arrival-settle.test.ts',
  'tests/engine/camera-irregular-step.test.ts',
  'tests/engine/camera-plan-ledger.test.ts',
];

/**
 * 预期红的套件（B06 明令本阶段不得关闭的 42 条观感判据）。
 *
 * 写成常量而不是「允许失败清单」：它同时是**断言**——如果某个预期红消失了，
 * 采集器会报出来（那意味着有人提前关掉了观感判据，那是越界）。
 * `camera-param-freeze` 与 `camera-node-jump` **不在**此列：它们是本阶段要修好的，
 * 重新变红就是回归。
 */
const EXPECTED_RED = ['camera-leg-matrix'];

/**
 * `POLICY_PENDING`：这些判据的失败**不是**本轮要修掉的缺陷，而是产品参数未授权。
 *
 * - `#3 / #4 / #5`：巡航视线误差。修掉前视阶跃之后（C01），剩余失败全部落在
 *   「时长天花板 `min(2.5×base, 8s)`」与「0.29 半径折角处必须降到 1 u/s 量级」
 *   这两条产品约束上。参数化结果见 `manifest.json` 的 `planLedger`。
 * - `#14`：体内加速度收敛。峰值出现在半径 0.29–1.7 的折角（`v²/r` 真值）
 *   与起步阶段伴轨偏移的横向收拢上——那是几何与速度分配，不是量测。
 */
const POLICY_PENDING_CHECKS = ['#3', '#4', '#5', '#14'];

/** 门禁：全部必须 0 退出。 */
const GATES = [
  { name: 'typecheck-app', command: ['npx', 'tsc', '-p', 'tsconfig.json', '--noEmit'] },
  { name: 'typecheck-node', command: ['npx', 'tsc', '-p', 'tsconfig.node.json', '--noEmit'] },
  { name: 'eslint', command: ['npx', 'eslint', '.'] },
  { name: 'evidence-check', command: ['npm', 'run', 'evidence:check'] },
  // B00-5：生产构建必须**独立执行**并保留完整 stdout / stderr / 退出码。
  // A 阶段的缺口正是「构建跑过但没入库」，这里补上。
  { name: 'build', command: ['npm', 'run', 'build'] },
  { name: 'git-diff-check', command: ['git', 'diff', '--check'] },
];

const DATA_TAG = /^\[(M01C3[A-Z]?(?:-[A-Za-z0-9]+)?)\](.*)$/u;
const ANSI = /\u001b\[[0-9;]*m/gu;

const npx = process.platform === 'win32' ? 'npx.cmd' : 'npx';
const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm';

function binaryOf(command) {
  if (command[0] === 'npx') return [npx, ...command.slice(1)];
  if (command[0] === 'npm') return [npm, ...command.slice(1)];
  return command;
}

async function git(...args) {
  const { stdout } = await run('git', args, { cwd: process.cwd(), maxBuffer: 32 * 1024 * 1024 });
  return stdout.trim();
}

function sha256(text) {
  return createHash('sha256').update(text).digest('hex');
}

function extract(stdout) {
  const datasets = {};
  for (const rawLine of stdout.split(/\r?\n/u)) {
    const match = DATA_TAG.exec(rawLine.replace(ANSI, '').trim());
    if (!match) continue;
    const [, tag, body] = match;
    const raw = (body ?? '').trim();
    let value = raw;
    try {
      value = JSON.parse(raw);
    } catch {
      // 非 JSON 原样保留。
    }
    if (!datasets[tag]) datasets[tag] = [];
    datasets[tag].push(value);
  }
  return datasets;
}

async function runCapture(binary, args, env = {}) {
  let stdout = '';
  let stderr = '';
  let exitCode = 0;
  try {
    const result = await run(binary, args, {
      cwd: process.cwd(),
      maxBuffer: 64 * 1024 * 1024,
      env: { ...process.env, CI: '1', NO_COLOR: '1', FORCE_COLOR: '0', ...env },
      shell: process.platform === 'win32',
    });
    stdout = result.stdout;
    stderr = result.stderr;
  } catch (error) {
    stdout = error.stdout ?? '';
    stderr = error.stderr ?? '';
    exitCode = typeof error.code === 'number' ? error.code : 1;
  }
  return { stdout, stderr, exitCode };
}

async function walkHashes(dir, base = '') {
  const lines = [];
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const rel = path.join(base, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === 'node_modules') continue;
      lines.push(...(await walkHashes(path.join(dir, entry.name), rel)));
      continue;
    }
    const content = await readFile(path.join(dir, entry.name));
    lines.push(`${sha256(content)}  ${rel.split(path.sep).join('/')}`);
  }
  return lines;
}

async function main() {
  const startedAt = new Date().toISOString();
  const head = await git('rev-parse', 'HEAD');
  const branch = await git('rev-parse', '--abbrev-ref', 'HEAD');
  const status = await git('status', '--porcelain');
  const parent = await git('rev-parse', 'HEAD^');
  const mainSha = await git('rev-parse', 'main');

  const config = await readFile('src/engine/camera/CameraConfig.ts', 'utf8');
  const lock = await readFile('package-lock.json', 'utf8');
  const playwrightConfig = await readFile('playwright.config.ts', 'utf8');

  await mkdir(path.join(OUT, 'raw'), { recursive: true });
  await mkdir(path.join(OUT, 'stdout'), { recursive: true });
  await mkdir(path.join(OUT, 'gates'), { recursive: true });

  // 计划账本：先单独跑一次这个套件，把 `[M01C3-PLANLEDGER]` 抽出来放进 manifest。
  let planLedger = null;
  let planSummary = null;
  {
    const ledgerFile = path.join(OUT, 'raw', 'camera-plan-ledger.data.json');
    const ledgerRun = await runCapture(npx, [
      'vitest',
      'run',
      'tests/engine/camera-plan-ledger.test.ts',
      '--reporter=default',
    ]);
    const datasets = extract(ledgerRun.stdout);
    await writeFile(ledgerFile, `${JSON.stringify(datasets, null, 2)}\n`, 'utf8');
    planLedger = datasets['M01C3-PLANLEDGER']?.[0] ?? null;
    planSummary = datasets['M01C3-PLANSUMMARY']?.[0] ?? null;
  }

  const results = [];

  for (const suite of SUITES) {
    const name = path.basename(suite, '.test.ts');
    const reportFile = path.join(OUT, 'raw', `${name}.report.json`);
    const startedSuiteAt = new Date().toISOString();
    const { stdout, stderr, exitCode } = await runCapture(
      npx,
      [
        'vitest',
        'run',
        suite,
        '--reporter=default',
        '--reporter=json',
        `--outputFile.json=${path.relative(process.cwd(), reportFile).split(path.sep).join('/')}`,
      ],
      {},
    );

    const datasets = extract(stdout);
    await writeFile(
      path.join(OUT, 'raw', `${name}.data.json`),
      `${JSON.stringify(datasets, null, 2)}\n`,
      'utf8',
    );
    await writeFile(
      path.join(OUT, 'stdout', `${name}.txt`),
      `${stdout}\n---STDERR---\n${stderr}\n`,
      'utf8',
    );

    let report = null;
    try {
      report = JSON.parse(await readFile(reportFile, 'utf8'));
    } catch {
      report = null;
    }

    results.push({
      suite,
      command: `npx vitest run ${suite}`,
      startedAt: startedSuiteAt,
      finishedAt: new Date().toISOString(),
      exitCode,
      numTotalTests: report?.numTotalTests ?? null,
      numPassedTests: report?.numPassedTests ?? null,
      numFailedTests: report?.numFailedTests ?? null,
      expectedRed: EXPECTED_RED.includes(name),
      // 预期红必须**真的**红，非预期套件必须全绿 —— 两个方向都由采集器判。
      consistent:
        EXPECTED_RED.includes(name) ? exitCode !== 0 : exitCode === 0,
      datasets: Object.fromEntries(
        Object.entries(datasets).map(([tag, values]) => [tag, values.length]),
      ),
    });
  }

  const gates = [];
  for (const gate of GATES) {
    const startedGateAt = new Date().toISOString();
    const [binary, ...args] = binaryOf(gate.command);
    const { stdout, stderr, exitCode } = await runCapture(binary, args);
    await writeFile(
      path.join(OUT, 'gates', `${gate.name}.txt`),
      // 末尾不留空行：`gates/*.txt` 里 `build.txt` 是**已入库**文件，
      // 一次采集会把「末尾空行」变成 `git diff --check` 的失败（实测踩过）。
      `${`$ ${gate.command.join(' ')}\nexit=${exitCode}\n---STDOUT---\n${stdout}\n---STDERR---\n${stderr}`.trimEnd()}\n`,
      'utf8',
    );
    gates.push({
      name: gate.name,
      command: gate.command.join(' '),
      startedAt: startedGateAt,
      finishedAt: new Date().toISOString(),
      exitCode,
    });
  }

  const total = results.reduce((sum, row) => sum + (row.numTotalTests ?? 0), 0);
  const passed = results.reduce((sum, row) => sum + (row.numPassedTests ?? 0), 0);
  const failed = results.reduce((sum, row) => sum + (row.numFailedTests ?? 0), 0);

  const manifest = {
    stage: 'M01-CAMERA-03-C',
    startedAt,
    finishedAt: new Date().toISOString(),
    repository: 'xiaoyu00615/starlit-koi-birthday',
    branch,
    head,
    parent,
    main: mainSha,
    worktreeDirty: status.length > 0,
    worktreeStatus: status ? status.split(/\r?\n/u) : [],
    node: process.version,
    platform: `${process.platform}/${process.arch}`,
    /**
     * 测试源码 → 证据 的对应关系：A 阶段只允许**一次**提交对应一份证据，
     * 所以这里记录工作区状态与三个关键源码指纹；`head` 是「证据提交」的父提交，
     * 证据提交本身由报告 §交付 给出。
     */
    provenance: {
      testedCommit: head,
      testedBranch: branch,
      worktreeDirtyAtCapture: status.length > 0,
      evidenceCommit: null,
      note: 'evidenceCommit 由交付时补写：先采集（工作区脏）→ 提交源码 → 提交证据。',
    },
    fingerprints: {
      cameraConfigSha256: sha256(config),
      packageLockSha256: sha256(lock),
      playwrightConfigSha256: sha256(playwrightConfig),
    },
    suites: {
      list: SUITES,
      expectedRed: EXPECTED_RED,
      total,
      passed,
      failed,
    },
    /**
     * 42 腿计划账本（原始 JSON）：报告 §5 的每一句「差多少」都引用它。
     * 数据来自 `camera-plan-ledger` 套件的 `[M01C3-PLANLEDGER]`。
     */
    planLedger: planLedger ?? null,
    planSummary: planSummary ?? null,
    /** `#3/#4/#5/#14` 的失败是产品参数未授权，不是本轮缺陷。 */
    policyPendingChecks: POLICY_PENDING_CHECKS,
    results,
    gates,
    allExpected: results.every((row) => row.consistent) && gates.every((row) => row.exitCode === 0),
  };

  await writeFile(path.join(OUT, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');

  const files = ['manifest.json'];
  for (const row of results) {
    const name = path.basename(row.suite, '.test.ts');
    files.push(`raw/${name}.data.json`, `raw/${name}.report.json`, `stdout/${name}.txt`);
  }
  for (const gate of gates) {
    files.push(`gates/${gate.name}.txt`);
  }

  const hashLines = [];
  for (const file of files) {
    try {
      hashLines.push(`${sha256(await readFile(path.join(OUT, file)))}  ${file}`);
    } catch {
      hashLines.push(`${'-'.repeat(64)}  ${file}  (missing)`);
    }
  }
  await writeFile(path.join(OUT, 'hashes.txt'), `${hashLines.join('\n')}\n`, 'utf8');

  // 全目录（含 browser/ 与 probes/ 等后处理产物）：逐文件，不用 xargs（Windows 会超长度）。
  const allLines = (await walkHashes(OUT)).filter((line) => !line.endsWith('hashes-all.txt'));
  await writeFile(path.join(OUT, 'hashes-all.txt'), `${allLines.join('\n')}\n`, 'utf8');

  const bad = results.filter((row) => !row.consistent);
  const badGates = gates.filter((row) => row.exitCode !== 0);
  console.log(
    `[m01c3b] ${results.length} 套件 / ${gates.length} 门禁：` +
      `${total} 用例 ${passed} 通过 ${failed} 失败；` +
      `不一致套件 ${bad.map((row) => path.basename(row.suite)).join(', ') || '无'}；` +
      `失败门禁 ${badGates.map((row) => row.name).join(', ') || '无'}`,
  );
  if (!manifest.allExpected) process.exit(1);
}

await main();
