/**
 * M01-CAMERA-03 RED 阶段的**证据采集器**。
 *
 * 它只做三件事，全部可复算：
 * 1. 把「跑的是哪一份代码」钉死：固定 SHA、分支、工作区是否脏、父提交、main；
 * 2. 逐个跑 RED 测试文件，**保留每次的退出码**，并把 stdout 里的
 *    `[M01C3-*]` 结构化数据原样抽出来存盘；
 * 3. 对每个产物算 SHA-256，写 `hashes.txt`，并汇总成 `manifest.json`。
 *
 * 用法：
 *   node scripts/m01c3-red-evidence.mjs
 * 产出（默认目录 `docs/evidence/m01-camera-03/red/`）：
 *   manifest.json      一次运行的完整账本（含退出码、命令、指纹、哈希）
 *   raw/<suite>.json   每个测试文件的 vitest JSON 报告 + 抽出的量测数据
 *   stdout/<suite>.txt 原始 stdout（失败信息就在里面，不做裁剪）
 *   hashes.txt         所有产物的 SHA-256
 *
 * 为什么退出码要逐个记：RED 阶段的期望就是「红」。整批跑一次只看得到最后
 * 一行的退出码，分不清「哪个断言红」与「哪个文件根本没跑起来」。
 */
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';

const run = promisify(execFile);

const OUT = path.resolve(process.env.M01C3_OUT ?? 'docs/evidence/m01-camera-03/red');
const SUITES = [
  'tests/engine/camera-measurement-parity.test.ts',
  'tests/engine/camera-precision.test.ts',
  'tests/engine/camera-arrival-contract.test.ts',
  'tests/engine/camera-math-contract.test.ts',
  'tests/engine/camera-runtime-states.test.ts',
  'tests/engine/camera-leg-matrix.test.ts',
  // R1 新增：四个覆盖维度（多种子 / 参数冻结 / Lab 所有权 / 抵达裁决）+ 计划结构。
  'tests/engine/camera-seed-sweep.test.ts',
  'tests/engine/camera-param-freeze.test.ts',
  'tests/engine/camera-lab-ownership.test.ts',
  'tests/engine/camera-arrival-adjudication.test.ts',
  'tests/engine/camera-plan-limits.test.ts',
  // 浏览器位姿采集发现的缺陷（多节点航段未切段 ⇒ 中途节点单帧位移 47 倍）。
  'tests/engine/camera-node-jump.test.ts',
];

const DATA_TAG = /^\[(M01C3(?:-[A-Za-z0-9]+)?)\](.*)$/u;
// vitest 的 default reporter 会给 `console.log` 加 ANSI 颜色码，码点直接嵌在行首，
// 不剥掉的话 `^\[M01C3` 永远匹配不上（实测：行首是 `\x1b[22m\x1b[39m`）。
const ANSI = /\u001b\[[0-9;]*m/gu;

async function git(...args) {
  const { stdout } = await run('git', args, { cwd: process.cwd(), maxBuffer: 32 * 1024 * 1024 });
  return stdout.trim();
}

function sha256(text) {
  return createHash('sha256').update(text).digest('hex');
}

function extract(stdout) {
  const datasets = {};
  const lines = stdout.split(/\r?\n/u);

  for (const rawLine of lines) {
    const line = rawLine.replace(ANSI, '');
    const match = DATA_TAG.exec(line.trim());
    if (!match) continue;
    const [, tag, body] = match;
    const raw = (body ?? '').trim();
    let value = raw;
    try {
      value = JSON.parse(raw);
    } catch {
      // 非 JSON 的输出（例如逐行表格）原样保留。
    }
    if (!datasets[tag]) datasets[tag] = [];
    datasets[tag].push(value);
  }

  return datasets;
}

async function main() {
  const startedAt = new Date().toISOString();
  const head = await git('rev-parse', 'HEAD');
  const branch = await git('rev-parse', '--abbrev-ref', 'HEAD');
  const status = await git('status', '--porcelain');
  const parent = await git('rev-parse', 'HEAD^');
  const mainSha = await git('rev-parse', 'main');
  const configSource = await readFile('src/engine/camera/CameraConfig.ts', 'utf8');
  const lockSource = await readFile('package-lock.json', 'utf8');

  await mkdir(path.join(OUT, 'raw'), { recursive: true });
  await mkdir(path.join(OUT, 'stdout'), { recursive: true });

  const results = [];

  for (const suite of SUITES) {
    const name = path.basename(suite, '.test.ts');
    const reportFile = path.join(OUT, 'raw', `${name}.report.json`);
    const npx = process.platform === 'win32' ? 'npx.cmd' : 'npx';
    const command = [
      npx,
      'vitest',
      'run',
      suite,
      // 双 reporter：`default` 把 `console.log` 打到 stdout（要被抽成数据），
      // `json` 写文件（要拿准确的通过 / 失败计数）。只留 json 的话 stdout 是空的，
      // 抽取器会得到一堆空数据集——RED 阶段实测过这个坑。
      '--reporter=default',
      '--reporter=json',
      `--outputFile.json=${path.relative(process.cwd(), reportFile).split(path.sep).join('/')}`,
    ];

    let stdout = '';
    let stderr = '';
    let exitCode = 0;
    const suiteStartedAt = new Date().toISOString();

    try {
      const result = await run(command[0], command.slice(1), {
        cwd: process.cwd(),
        maxBuffer: 64 * 1024 * 1024,
        env: { ...process.env, CI: '1', NO_COLOR: '1', FORCE_COLOR: '0' },
        shell: process.platform === 'win32',
      });
      stdout = result.stdout;
      stderr = result.stderr;
    } catch (error) {
      stdout = error.stdout ?? '';
      stderr = error.stderr ?? '';
      exitCode = typeof error.code === 'number' ? error.code : 1;
    }

    const datasets = extract(stdout);
    const summaryFile = path.join(OUT, 'raw', `${name}.data.json`);
    await writeFile(summaryFile, `${JSON.stringify(datasets, null, 2)}\n`, 'utf8');
    await writeFile(path.join(OUT, 'stdout', `${name}.txt`), `${stdout}\n---STDERR---\n${stderr}\n`, 'utf8');

    let report = null;
    try {
      report = JSON.parse(await readFile(reportFile, 'utf8'));
    } catch {
      report = null;
    }

    results.push({
      suite,
      command: command.join(' '),
      startedAt: suiteStartedAt,
      finishedAt: new Date().toISOString(),
      exitCode,
      // 三种计数必须分开：passed / failed / 以及「一条断言都没跑到」。
      numTotalTests: report?.numTotalTests ?? null,
      numPassedTests: report?.numPassedTests ?? null,
      numFailedTests: report?.numFailedTests ?? null,
      numPendingTests: report?.numPendingTests ?? null,
      datasets: Object.fromEntries(
        Object.entries(datasets).map(([tag, values]) => [tag, values.length]),
      ),
    });
  }

  const manifest = {
    stage: 'M01-CAMERA-03-RED',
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
    fingerprints: {
      cameraConfigSha256: sha256(configSource),
      packageLockSha256: sha256(lockSource),
    },
    results,
  };

  await writeFile(path.join(OUT, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');

  const files = ['manifest.json'];
  for (const result of results) {
    const name = path.basename(result.suite, '.test.ts');
    files.push(`raw/${name}.data.json`, `raw/${name}.report.json`, `stdout/${name}.txt`);
  }

  const hashLines = [];
  for (const file of files) {
    try {
      const content = await readFile(path.join(OUT, file), 'utf8');
      hashLines.push(`${sha256(content)}  ${file}`);
    } catch {
      hashLines.push(`${'-'.repeat(64)}  ${file}  (missing)`);
    }
  }
  await writeFile(path.join(OUT, 'hashes.txt'), `${hashLines.join('\n')}\n`, 'utf8');

  const failed = results.filter((result) => result.exitCode !== 0);
  console.log(
    `[m01c3] ${results.length} suites, ${failed.length} 非零退出：` +
      (failed.map((result) => `${path.basename(result.suite)}=${result.exitCode}`).join(', ') || '无'),
  );
}

await main();
