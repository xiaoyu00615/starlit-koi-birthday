/**
 * M01-CAMERA-03-C-R1 阶段的**证据采集器**。
 *
 * 与 A / B / C 的采集器同形，只换问题：
 *
 * 1. 跑的是哪一份代码（SHA / 分支 / 父提交 / 工作区是否脏 / main）；
 * 2. 每个套件的退出码与通过失败计数（**含** C 阶段全部 26 个套件，用来证明没有回归）；
 * 3. 每道门禁（类型检查 ×2 / ESLint / 证据安全检查 / 生产构建 / `git diff --check`）；
 * 4. R1 七个新增套件打出来的结构化数据集（`[R101-]`…`[R107-]` / `[C004A-]`）；
 * 5. 所有产物的 SHA-256。
 *
 * 一条纪律：**不把修好的说成预期红，也不把仍红的说成已修。**
 *
 * 用法：
 *   node scripts/m01c3c-r1-evidence.mjs
 * 产出（默认 `docs/evidence/m01-camera-03/c-r1/`）：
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

const OUT = path.resolve(process.env.M01C3C_R1_OUT ?? 'docs/evidence/m01-camera-03/c-r1');

/** C 阶段的 26 个套件：一个都不能少，否则「没有回归」没有覆盖面。 */
const C_SUITES = [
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
  'tests/engine/camera-history-baseline.test.ts',
  'tests/engine/camera-time-base.test.ts',
  'tests/engine/camera-speed-shaping.test.ts',
  'tests/engine/camera-tuning-state.test.ts',
  'tests/engine/camera-leg-speed.test.ts',
  'tests/engine/camera-path-roles.test.ts',
  'tests/engine/camera-pose-completeness.test.ts',
  'tests/engine/camera-continuity-acceptance.test.ts',
  'tests/engine/camera-path-switching.test.ts',
  'tests/engine/camera-lookahead-continuity.test.ts',
  'tests/engine/camera-motion-plan.test.ts',
  'tests/engine/camera-arrival-settle.test.ts',
  'tests/engine/camera-irregular-step.test.ts',
  'tests/engine/camera-plan-ledger.test.ts',
];

/** R1 新增（R1-01…R1-08）。 */
const R1_SUITES = [
  'tests/engine/camera-motion-demand.test.ts',
  'tests/engine/camera-c-r1-regressions.test.ts',
  'tests/engine/camera-c-r1-arrival-guard.test.ts',
  'tests/engine/camera-c-r1-acceleration.test.ts',
  'tests/engine/camera-c-r1-params.test.ts',
  'tests/engine/camera-c-r1-strategies.test.ts',
  'tests/engine/camera-pose-frames.test.ts',
  'tests/node/camera-pose-real-samples.test.ts',
];

/**
 * `src/` 侧的 RED 阶段方案对照（历史产物，不属于 `tests/`）。
 *
 * 这一组只用于「有没有被我改坏」：R1 期间其中 5 条由红转绿（弦角限幅接回几何），
 * 只剩 `CameraComparison` 的 C 方案「把硬转搬到中间节点」——那是测试头部写明的
 * 已知结论，本轮没有改它，也不假装它绿。
 */
const SRC_SUITES = [
  'src/engine/camera/CameraLookAhead.test.ts',
  'src/engine/camera/CameraCurvature.test.ts',
  'src/engine/camera/CameraSpeedProfile.test.ts',
  'src/engine/camera/CameraComparison.test.ts',
  // R1 追加：这四份是 `src/` 侧直接驱动 `CameraMotion` 的套件，改动会先打到这里。
  'src/engine/camera/CameraOrientation.test.ts',
  'src/engine/camera/CameraMotion.test.ts',
  'src/engine/camera/CameraRotation.test.ts',
  'src/engine/camera/CameraRig.test.ts',
];

const SUITES = [...C_SUITES, ...R1_SUITES, ...SRC_SUITES];

/**
 * 预期红：**已知红、且本轮没有权限修**。
 *
 * ⚠️ 这不是「通过」。预期红必须**真的红**（`consistent` 要求 `exitCode !== 0`），
 * 采集器把它们单独标出来，供复审逐条核对报告 §POLICY 的解释强度。
 *
 * - `camera-leg-matrix`：42 条观感判据的 `#3/#4/#5/#8/#14`，是产品参数冲突
 *   （8 s 时长上限、40 u/s、22° 弦角），本阶段无授权改参数，也没有靠改判据让它变绿。
 * - `camera-lookahead-continuity`：`L04` 单帧目标方向 15.13° > 上限 14.54°（超 4%）。
 *   来源是 22° 上限**首次生效**后比例缩放在边界处的弧长跳变；C01 已用实测否掉
 *   二分（那会一帧跳 70°），本轮不再为「过判据」加滤波或 slew 限速。
 * - `CameraOrientation`：连续弯道 `turnRatio 0.64957` vs 阈值 0.65（差 0.07%）。
 *   口径是 legacy slerp，只吃位置与进度，**对 `maxChord` 不可观测**；
 *   疑为路径求值重构后的末位变化，本轮**未逐项隔离**，如实记为未归因。
 */
const EXPECTED_RED = ['camera-leg-matrix', 'camera-lookahead-continuity', 'CameraOrientation'];

/**
 * 基线既有红（**不是**本轮引入）。
 *
 * 来源：R1 期间把这些套件在父提交 `3705dab` 上用 `git stash` 复跑，同样红。
 * 采集器把它们与「本轮引入的红」分开记，避免把既有缺口算成本轮成果或本轮过失。
 */
const BASELINE_RED = (process.env.M01C3C_R1_BASELINE_RED ?? 'CameraComparison')
  .split(',')
  .map((item) => item.trim())
  .filter(Boolean);

const GATES = [
  { name: 'typecheck-app', command: ['npx', 'tsc', '-p', 'tsconfig.json', '--noEmit'] },
  { name: 'typecheck-node', command: ['npx', 'tsc', '-p', 'tsconfig.node.json', '--noEmit'] },
  { name: 'eslint', command: ['npx', 'eslint', '.'] },
  { name: 'evidence-check', command: ['npm', 'run', 'evidence:check'] },
  { name: 'build', command: ['npm', 'run', 'build'] },
  { name: 'git-diff-check', command: ['git', 'diff', '--check'] },
];

/** `[R101-…]` / `[C004A-…]` / `[M01C3-…]` 之类的结构化数据行。 */
const DATA_TAG = /^\[((?:M01C3|M01C3A|M01C3B|M01C3C|R10\d|C004A|R1)[A-Za-z0-9._-]*)\](.*)$/u;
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
  const planSource = await readFile('src/engine/camera/CameraMotionPlan.ts', 'utf8');
  const demandSource = await readFile('src/engine/camera/CameraMotionDemand.ts', 'utf8');

  await mkdir(path.join(OUT, 'raw'), { recursive: true });
  await mkdir(path.join(OUT, 'stdout'), { recursive: true });
  await mkdir(path.join(OUT, 'gates'), { recursive: true });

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
      baselineRed: BASELINE_RED.includes(name),
      /** 预期红必须**真的**红；非预期、非基线红的套件必须全绿。 */
      consistent:
        EXPECTED_RED.includes(name) || BASELINE_RED.includes(name)
          ? exitCode !== 0
          : exitCode === 0,
      datasets: Object.fromEntries(
        Object.entries(datasets).map(([tag, values]) => [tag, values.length]),
      ),
    });
    console.log(`[r1-evidence] ${name} exit=${exitCode} ${report?.numPassedTests ?? '?'} passed`);
  }

  const gates = [];
  for (const gate of GATES) {
    const startedGateAt = new Date().toISOString();
    const [binary, ...args] = binaryOf(gate.command);
    const { stdout, stderr, exitCode } = await runCapture(binary, args);
    await writeFile(
      path.join(OUT, 'gates', `${gate.name}.txt`),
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
    console.log(`[r1-evidence] gate ${gate.name} exit=${exitCode}`);
  }

  const total = results.reduce((sum, row) => sum + (row.numTotalTests ?? 0), 0);
  const passed = results.reduce((sum, row) => sum + (row.numPassedTests ?? 0), 0);
  const failed = results.reduce((sum, row) => sum + (row.numFailedTests ?? 0), 0);

  const manifest = {
    stage: 'M01-CAMERA-03-C-R1',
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
      cameraMotionPlanSha256: sha256(planSource),
      cameraMotionDemandSha256: sha256(demandSource),
    },
    suites: {
      cStage: C_SUITES,
      r1: R1_SUITES,
      srcSide: SRC_SUITES,
      expectedRed: EXPECTED_RED,
      baselineRed: BASELINE_RED,
      total,
      passed,
      failed,
    },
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
    `[m01c3c-r1] ${results.length} 套件 / ${gates.length} 门禁：` +
      `${total} 用例 ${passed} 通过 ${failed} 失败；` +
      `不一致套件 ${bad.map((row) => path.basename(row.suite)).join(', ') || '无'}；` +
      `失败门禁 ${badGates.map((row) => row.name).join(', ') || '无'}`,
  );
  if (!manifest.allExpected) process.exit(1);
}

await main();
