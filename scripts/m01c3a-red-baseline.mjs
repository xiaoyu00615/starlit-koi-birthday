/**
 * 从 **RED 阶段的历史证据**里抽出「历史基线」夹具（CAMERA-03-A / A01）。
 *
 * 为什么不手抄：A01 的整个目的就是「历史缺陷断言不许变成未来正确实现的障碍」。
 * 手抄一张 42 行的表，抄错一格就会让判据自己变成新的缺陷；而且手抄的表
 * 无法回答「它是哪一次运行、跑的是哪个 SHA」。
 *
 * 输入（只读，不改动任何历史证据）：
 *   docs/evidence/m01-camera-03/red/manifest.json                运行账本（SHA/分支/套件计数）
 *   docs/evidence/m01-camera-03/red/raw/camera-leg-matrix.data.json   42 腿 × 15 判据
 *   docs/evidence/m01-camera-03/red/raw/camera-arrival-adjudication.data.json
 *   docs/evidence/m01-camera-03/red/raw/camera-node-jump.data.json
 *   docs/evidence/m01-camera-03/red/raw/camera-seed-sweep.data.json
 *
 * 输出：`tests/fixtures/m01-camera-03-red-baseline.json`
 *
 * 用法：node scripts/m01c3a-red-baseline.mjs [--check]
 *   --check  只校验夹具与证据是否仍然一致（不一致则非零退出），不写文件
 */
import { createHash } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';

const ROOT = process.cwd();
const EVIDENCE = path.join(ROOT, 'docs/evidence/m01-camera-03/red');
const OUT = path.join(ROOT, 'tests/fixtures/m01-camera-03-red-baseline.json');

/** 逐腿要保留的量。选它们的理由见 A01 报告：这些是历史结论的锚点。 */
const LEG_FIELDS = [
  'preSnapResidualDeg',
  'lastFrameAngleDeg',
  'introResidualDeg',
  'maxAngularSpeedDeg',
  'cameraPeakSpeed',
  'railPeakSpeed',
  'minRadius',
  'duration',
];

async function readJson(file) {
  return JSON.parse(await readFile(file, 'utf8'));
}

/** 一条腿在矩阵里的「判据分布」：id → outcome。 */
function outcomesOf(checks) {
  const map = {};
  for (const check of checks ?? []) {
    map[check.id] = check.outcome;
  }
  return map;
}

/** 从矩阵那条腿的 checks 里取某个判据的数值（有的判据 value 是 null）。 */
function checkValue(checks, id) {
  const found = (checks ?? []).find((check) => check.id === id);
  return found && typeof found.value === 'number' ? found.value : null;
}

async function build() {
  const manifest = await readJson(path.join(EVIDENCE, 'manifest.json'));
  const matrix = await readJson(path.join(EVIDENCE, 'raw/camera-leg-matrix.data.json'));
  const adjudication = await readJson(
    path.join(EVIDENCE, 'raw/camera-arrival-adjudication.data.json'),
  );
  const jump = await readJson(path.join(EVIDENCE, 'raw/camera-node-jump.data.json'));
  const seeds = await readJson(path.join(EVIDENCE, 'raw/camera-seed-sweep.data.json'));

  const rows = matrix['M01C3'] ?? [];
  if (rows.length !== 42) {
    throw new Error(`矩阵证据应有 42 条腿，实际 ${rows.length}`);
  }

  const legs = rows.map((row) => {
    const values = {};
    for (const field of LEG_FIELDS) {
      values[field] = typeof row[field] === 'number' ? row[field] : null;
    }
    // 巡航误差峰只在 checks 里，不在顶层字段上。
    values.maxLookErrorCruiseDeg = checkValue(row.checks, '#3');
    return {
      id: row.id,
      pair: row.pair,
      backward: Boolean(row.backward),
      checks: outcomesOf(row.checks),
      values,
    };
  });

  const arrival = (adjudication['M01C3-ARRIVAL'] ?? []).find((entry) => entry.case === 'A-01');
  const buckets = (adjudication['M01C3-ARRIVAL'] ?? []).find((entry) => entry.case === 'A-02');
  const threshold = (adjudication['M01C3-ARRIVAL'] ?? []).find((entry) => entry.case === 'A-05');

  const jumps = (jump['M01C3-JUMP'] ?? []).map((entry) => ({
    case: entry.case,
    pair: entry.pair,
    segments: entry.segments ?? null,
    unsplit: entry.unsplit ?? null,
    split: entry.split ?? null,
    stats: entry.stats ?? null,
    limit: entry.limit ?? null,
  }));

  const seedRows = (seeds['M01C3-SEED'] ?? []).map((entry) => ({
    kind: entry.kind,
    seed: entry.seed,
    pair: entry.pair,
    red: entry.red ?? [],
  }));

  const suiteFailures = (manifest.results ?? [])
    .filter((result) => result.exitCode !== 0)
    .map((result) => ({
      suite: path.basename(result.suite, '.test.ts'),
      exitCode: result.exitCode,
      numFailedTests: result.numFailedTests,
      numTotalTests: result.numTotalTests,
    }));

  const totals = (manifest.results ?? []).reduce(
    (acc, result) => {
      acc.total += result.numTotalTests ?? 0;
      acc.passed += result.numPassedTests ?? 0;
      acc.failed += result.numFailedTests ?? 0;
      return acc;
    },
    { total: 0, passed: 0, failed: 0 },
  );

  return {
    stage: 'M01-CAMERA-03-RED',
    note:
      '历史基线：这是 RED 阶段**观测到**的值，不是要求未来实现继续失败。' +
      '任何变化都必须在 DECLARED_CHANGES 里声明原因与授权阶段。',
    capturedSha: manifest.head,
    capturedBranch: manifest.branch,
    capturedAt: manifest.finishedAt,
    sources: {
      manifest: 'docs/evidence/m01-camera-03/red/manifest.json',
      matrix: 'docs/evidence/m01-camera-03/red/raw/camera-leg-matrix.data.json',
      adjudication:
        'docs/evidence/m01-camera-03/red/raw/camera-arrival-adjudication.data.json',
      jump: 'docs/evidence/m01-camera-03/red/raw/camera-node-jump.data.json',
      seeds: 'docs/evidence/m01-camera-03/red/raw/camera-seed-sweep.data.json',
    },
    aggregates: {
      suites: (manifest.results ?? []).length,
      ...totals,
      suiteFailures,
      tally: matrix['M01C3-TALLY'] ?? null,
      adjudication: {
        legs: arrival?.legs ?? null,
        degenerateFinalFrames: arrival?.degenerateFinalFrames ?? null,
        solverSnapFinalFrames: arrival?.solverSnapFinalFrames ?? null,
        motionSnapFinalFrames: arrival?.motionSnapFinalFrames ?? null,
        buckets: buckets?.counts ?? null,
        minResidualDeg: threshold?.minResidualDeg ?? null,
        epsRad: threshold?.epsRad ?? null,
      },
    },
    legs,
    jumps,
    seedReds: seedRows,
  };
}

async function main() {
  const payload = await build();
  const text = `${JSON.stringify(payload, null, 2)}\n`;
  const sha = createHash('sha256').update(text).digest('hex');

  const checkOnly = process.argv.includes('--check');
  let existing = null;

  try {
    existing = await readFile(OUT, 'utf8');
  } catch {
    existing = null;
  }

  if (checkOnly) {
    if (existing !== text) {
      console.error('[m01c3a] 基线夹具与证据不一致：请重新生成并写明原因');
      process.exit(1);
    }
    console.log(`[m01c3a] 基线夹具与证据一致（sha256 ${sha.slice(0, 12)}…）`);
    return;
  }

  await writeFile(OUT, text, 'utf8');
  console.log(
    `[m01c3a] 已写出 ${path.relative(ROOT, OUT)}：${payload.legs.length} 腿 / ` +
      `${payload.jumps.length} 跳变条目 / ${payload.aggregates.total} 个用例`,
  );
}

await main();
