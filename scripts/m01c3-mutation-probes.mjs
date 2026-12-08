/**
 * M01-CAMERA-03 RED 阶段的**变异探针执行器**。
 *
 * 它回答的问题只有一个：**这批 RED 测试有没有判别力**？
 * 做法是逐枚注入一个已知缺陷（或把判据改成弱写法），跑一次，看有没有用例变红，
 * 然后**原样还原**并校验文件哈希。探针不是「改产品」，一次只改一处、跑一次、还原。
 *
 * 为什么必须做这一步：RED 阶段最大的风险不是「没红」，而是「红了但不该红 /
 * 该红的地方红不了」。后者只有注入缺陷才测得出来。
 *
 * 用法：
 *   node scripts/m01c3-mutation-probes.mjs
 * 产出（默认 `docs/evidence/m01-camera-03/red/probes/`）：
 *   summary.json      19 枚的总表（状态、咬住条数、判据分布差异）
 *   <ID>.json         单枚的完整结果（补丁、命令、退出码、失败用例名）
 *   <ID>.stdout.txt   单枚运行的原始 stdout
 *   table.md          人读的对照表（直接贴进报告）
 *
 * 三种「不执行」的状态必须分清，不许混进「未咬住」：
 * - `NOT_APPLICABLE`：被变异的符号在当前代码里根本不存在（附 grep 计数为证）；
 * - `ALREADY_PRESENT`：所谓「变异」就是当前代码的写法，无从注入（附源码行）；
 * - `POLICY_PENDING`：依赖尚未冻结的策略（P4 / MIN_CHORD_ARC 下界）。
 */
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';

const run = promisify(execFile);

const OUT = path.resolve(process.env.M01C3_PROBE_OUT ?? 'docs/evidence/m01-camera-03/red/probes');
const MATRIX = 'tests/engine/camera-leg-matrix.test.ts';
const MATH = 'tests/engine/camera-math-contract.test.ts';
const ARRIVAL = 'tests/engine/camera-arrival-contract.test.ts';
const PRECISION = 'tests/engine/camera-precision.test.ts';
const PARITY = 'tests/engine/camera-measurement-parity.test.ts';

const ANSI = /\u001b\[[0-9;]*m/gu;
const DATA_TAG = /^\[(M01C3(?:-[A-Za-z0-9]+)?)\](.*)$/u;

function sha256(buffer) {
  return createHash('sha256').update(buffer).digest('hex');
}

function stripAnsi(text) {
  return text.replace(ANSI, '');
}

/** 从 stdout 抽 `[M01C3-TALLY]`（判据分布）与 `[M01C3]`（逐腿明细）。 */
function extract(stdout) {
  const datasets = {};
  for (const rawLine of stdout.split(/\r?\n/u)) {
    const match = DATA_TAG.exec(stripAnsi(rawLine).trim());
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

async function runSuite(suite, reportFile) {
  const npx = process.platform === 'win32' ? 'npx.cmd' : 'npx';
  const command = [
    npx,
    'vitest',
    'run',
    suite,
    '--reporter=default',
    '--reporter=json',
    `--outputFile.json=${path.relative(process.cwd(), reportFile).split(path.sep).join('/')}`,
  ];
  let stdout = '';
  let stderr = '';
  let exitCode = 0;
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
  let report = null;
  try {
    report = JSON.parse(await readFile(reportFile, 'utf8'));
  } catch {
    report = null;
  }
  const failures = [];
  for (const test of report?.testResults ?? []) {
    for (const assertion of test.assertionResults ?? []) {
      if (assertion.status === 'failed') failures.push(assertion.fullName ?? assertion.title);
    }
  }
  return { command: command.join(' '), exitCode, stdout, stderr, report, failures };
}

/**
 * 打补丁：先按原文精确匹配；不中再按**文件实际换行**重试。
 *
 * 仓库里检出的文件是 CRLF（`core.autocrlf`），而探针里的多行 `from` 写的是 `\n`，
 * 不换算就必然 0 命中——这不是「探针没咬住」，是补丁根本没打上去。
 */
function applyEdit(source, from, to) {
  let occurrences = source.split(from).length - 1;
  if (occurrences === 1) return { text: source.replace(from, to), occurrences };

  const crlf = source.includes('\r\n');
  const fromEol = crlf ? from.replace(/\n/gu, '\r\n') : from;
  const toEol = crlf ? to.replace(/\n/gu, '\r\n') : to;
  occurrences = source.split(fromEol).length - 1;
  return { text: occurrences === 1 ? source.replace(fromEol, toEol) : null, occurrences };
}

/** 判据分布差异：`#7:fail 42→41` 这种。探针「咬住」= 至少一个键变了。 */
function diffTally(before, after) {
  const keys = new Set([...Object.keys(before ?? {}), ...Object.keys(after ?? {})]);
  const changes = [];
  for (const key of [...keys].sort()) {
    const from = before?.[key] ?? 0;
    const to = after?.[key] ?? 0;
    if (from !== to) changes.push({ checkId: key, from, to });
  }
  return changes;
}

function tallyOf(datasets) {
  const rows = datasets['M01C3-TALLY'];
  return Array.isArray(rows) && rows.length > 0 ? rows[rows.length - 1] : null;
}

/**
 * 19 枚探针。`edits` 里的 `from` 必须**唯一出现一次**，否则执行器判 `PATCH_MISS`
 * 并拒绝运行——宁可报错，也不许「改了别处还声称跑过」。
 */
const PROBES = [
  {
    id: 'M-01',
    title: '丢掉 speedProfile（时间—位置映射退化为等速）',
    file: 'src/engine/camera/CameraMotion.ts',
    from: '    this.speedProfile = buildSpeedProfile(this.sampler, leg, this.speedShaping, this.tuning);',
    to: '    this.speedProfile = null;\n    void buildSpeedProfile;',
    suites: [MATRIX, MATH],
    expect: '曲率自适应相关的 #3/#4/#5 与 math #C4 至少一处变红',
  },
  {
    id: 'M-01b',
    title: '【补充】只把 speedShaping 打开（不改 src），看矩阵能否看见曲率自适应',
    file: 'tests/engine/red-harness.ts',
    from: '  return traceLeg(plan(), leg, { fps: 60, geometryPoints: 2, ...options });',
    to: '  return traceLeg(plan(), leg, { fps: 60, geometryPoints: 2, speedShaping: 1, ...options });',
    suites: [MATRIX],
    expect: '判据分布若完全不变 ⇒ 时间—位置映射在本矩阵里不可观测（解释 M-01 空操作）',
  },
  {
    id: 'M-01c',
    title: '【归因】shaping 打开 + 丢掉 speedProfile（两处补丁，仅用于定性）',
    file: 'src/engine/camera/CameraMotion.ts',
    from: '    this.speedProfile = buildSpeedProfile(this.sampler, leg, this.speedShaping, this.tuning);',
    to: '    this.speedProfile = null;\n    void buildSpeedProfile;',
    extraEdits: [
      {
        file: 'tests/engine/red-harness.ts',
        from: '  return traceLeg(plan(), leg, { fps: 60, geometryPoints: 2, ...options });',
        to: '  return traceLeg(plan(), leg, { fps: 60, geometryPoints: 2, speedShaping: 1, ...options });',
      },
    ],
    suites: [MATRIX],
    expect: '若此时 #3/#4/#5 变化 ⇒ 判据对时间映射敏感，M-01 的空操作纯属配置问题',
  },
  {
    id: 'M-02',
    title: 'N_h 退回水平垂线',
    status: 'NOT_APPLICABLE',
    reason: '当前实现里没有 `N_h` / `normalHint` 这个符号；加速度标架在 RED 阶段尚未引入。',
    evidence: { command: 'grep -rn "N_h" src/', hits: 0 },
  },
  {
    id: 'M-03',
    title: '包络 σ ≡ 1（端点/中段收拢全部失效）',
    file: 'src/engine/orbit/OrbitSampler.ts',
    from: '  return 1 - smoothstep(0, edge, distance);',
    to: '  return 0;',
    suites: [MATRIX, MATH],
    expect: '端点/中段偏移相关的 #10 与 math #C7 至少一处变红',
  },
  {
    id: 'M-04',
    title: 'ceiling 退回死代码写法',
    file: 'src/engine/camera/CameraMotion.ts',
    from: '    const ceiling = Math.min(base * TURN_DURATION_FACTOR, MAX_TURN_DURATION);',
    to: '    const ceiling = Math.max(base * TURN_DURATION_FACTOR, Math.min(base, MAX_TURN_DURATION));',
    suites: [MATRIX, ARRIVAL],
    expect: '时长上限相关的断言变红（若没有用例，即为未钉住）',
  },
  {
    id: 'M-05',
    title: 'arrivalSnap 强制写 0（伪造该指标）',
    file: 'src/engine/camera/CameraLegTrace.ts',
    from: '    arrivalSnapDeg: (motion.arrivalSnapAngle * 180) / Math.PI,',
    to: '    arrivalSnapDeg: 0,',
    suites: [MATRIX],
    expect: '若 #7 不变红，即证明该字段已不再承担判据（决策 ③ 生效）',
  },
  {
    id: 'M-06',
    title: '入场段套伴轨偏移',
    status: 'NOT_APPLICABLE',
    reason: '入场（entry）分支在 `StarfieldStage` 里走 `setEntryActive`，本轮 6 个套件都不驱动舞台，注入了也没有观测点。',
    evidence: { command: 'grep -rn "setEntryActive" src/', hits: 2 },
  },
  {
    id: 'M-07',
    title: 'endOffset 用烘焙几何（终点偏移不对齐段尾轨道点）',
    file: 'src/engine/orbit/OrbitSampler.ts',
    from: '        this.endOffset.subVectors(frame.position, this.scratch);',
    to: '        this.endOffset.subVectors(frame.position, this.rail);',
    suites: [MATRIX, ARRIVAL],
    expect: '#2 终点 / #7 抵达残差至少一处变红',
  },
  {
    id: 'M-08',
    title: 'isAtNodeArrival 只试正向',
    file: 'src/engine/starfield/StarfieldStage.ts',
    from: '    return [false, true].some((backward) => {',
    to: '    return [false].some((backward) => {',
    suites: [MATRIX],
    expect: '若不变红，说明反向抵达守卫没有用例（任务 D 未覆盖项）',
  },
  {
    id: 'M-09',
    title: 'requiredRateAt 用全局 t（时间基准错位）',
    file: 'src/engine/camera/CameraLegTrace.ts',
    from: '  const before = idealLookDirection(sampler, leg, tuning, duration, t, profile);\n  const after = idealLookDirection(sampler, leg, tuning, duration, t + demandStep, profile);',
    to: '  const before = idealLookDirection(sampler, leg, tuning, duration, t / Math.max(1e-6, duration), profile);\n  const after = idealLookDirection(sampler, leg, tuning, duration, (t + demandStep) / Math.max(1e-6, duration), profile);',
    suites: [MATRIX],
    expect: '若不变红，说明该字段只是 record（#11），不承担判据',
  },
  {
    id: 'M-10',
    title: 'peakSpeedOf 不加 deviation',
    status: 'ALREADY_PRESENT',
    reason: '`peakSpeedOf` 目前就是纯轨道采样、不含偏离补偿——所谓「变异」正是现状。分歧已作为可测量事实记录（`railPeakSpeed` vs `cameraPeakSpeed`，判据 #11/#12）。',
    evidence: { command: 'grep -n "deviation" src/engine/camera/CameraSpeedProfile.ts', hits: 0 },
  },
  {
    id: 'M-11',
    title: '采样用 performance.now()（破坏可复现性）',
    file: 'tests/engine/pose-signature.ts',
    from: '  return fnv1a(text);',
    to: '  return fnv1a(text + performance.now());',
    suites: [PARITY],
    expect: '位姿指纹一致性（44 例）必须变红',
  },
  {
    id: 'M-12',
    title: '证据不写 gitSha',
    status: 'NOT_APPLICABLE',
    reason: '本轮没有任何用例断言 `manifest.json` 的字段集合；改采集器不会让套件变红。这是已知缺口，已列入报告「未运行 / 缺失用例」。',
    evidence: { command: 'grep -rn "manifest.json" tests/', hits: 0 },
  },
  {
    id: 'M-13',
    title: 'canary 用 ...process.env（凭据隔离失效）',
    status: 'NOT_APPLICABLE',
    reason: 'S01-B 属独立安全任务，本轮未实施 `minimalEnv` 与 S-05 用例；旧 canary 按任务 F 禁止运行，因此没有可被咬住的用例。',
    evidence: { command: 'ls tests/security/', hits: 0 },
  },
  {
    id: 'M-14',
    title: 'splitLegAtNodes 忽略 via（中途停靠点不切段）',
    file: 'src/engine/orbit/OrbitPlan.ts',
    from: '    if (stance.u > low + 1e-6 && stance.u < high - 1e-6) {',
    to: '    if (false && stance.u > low + 1e-6 && stance.u < high - 1e-6) {',
    suites: [MATRIX],
    expect: '若不变红，说明 via 变体没有用例（任务 D 未覆盖项）',
  },
  {
    id: 'M-15',
    title: '出发残余直接比 0（不减稳态）',
    status: 'ALREADY_PRESENT',
    reason: '判据 #8 用的 `introResidualDeg` 已经是**绝对**视线误差（R2 已把「减中位数」口径撤销），不存在可注入的稳态减法。',
    evidence: { command: 'grep -n "introResidualDeg" src/engine/camera/CameraLegTrace.ts', hits: 2 },
  },
  {
    id: 'M-16',
    title: 'MIN_CHORD_ARC 调回 0.6 当下界',
    status: 'POLICY_PENDING',
    reason: '当前常量恰为 0.6；「是否改为弧长下界」属 P4 未授权决策，注入即等于替用户拍板。',
    evidence: { command: 'grep -n "MIN_CHORD_ARC = " src/engine/camera/CameraLookAhead.ts', hits: 1 },
  },
  {
    id: 'M-17',
    title: 'snapCorrectionDeg 只读 aligned（早退帧量不到残差）',
    file: 'src/engine/camera/CameraLegTrace.ts',
    from: '  const snapCorrectionDeg = last\n    ? quaternionAngleDeg(last.limitedQuaternion, last.outputQuaternion)\n    : 0;',
    to: '  const snapCorrectionDeg = last\n    ? quaternionAngleDeg(last.limitedQuaternion, last.alignedQuaternion)\n    : 0;',
    suites: [ARRIVAL, MATRIX],
    expect: '末帧恒等式（`lastFrameAngle = ⑤步长 + ⑥对齐量`）必须变红——这正是本轮修掉的量测缺陷',
  },
  {
    id: 'M-18',
    title: '角速度阈值写回 95（去掉 /π 的精确式）',
    file: 'tests/engine/red-harness.ts',
    from: 'export const OMEGA_DEG = (CAMERA_TUNING.orientation.maxTurnRate * 180) / Math.PI;',
    to: 'export const OMEGA_DEG = 95;',
    suites: [MATRIX],
    expect: '#6 出现假红（95 < 95.1109），证明 95 只是四舍五入',
  },
  {
    id: 'M-19',
    title: 'introExcessDeg 顶替 introResidualDeg 当判据',
    file: MATRIX,
    from: "    outcome:\n      Number.isFinite(summary.introResidualDeg) && summary.introResidualDeg <= 30 ? 'pass' : 'fail',",
    to: "    outcome:\n      Number.isFinite(summary.introResidualDeg) &&\n      summary.introResidualDeg -\n        median(frames.filter((frame) => frame.cruise).map((frame) => frame.lookErrorDeg)) <=\n        30\n        ? 'pass'\n        : 'fail',",
    suites: [MATRIX],
    expect: '#8 由红转绿的条目 ⇒ 证明「减中位数会抵消真实失败」',
  },
];

async function main() {
  await mkdir(OUT, { recursive: true });
  const baselineReport = path.join(OUT, '_baseline.report.json');

  // 基线：探针前在同一棵树上跑一遍，作为「红了几条」的参照。
  const baseline = {};
  const baseReportFile = path.join(OUT, '_baseline.report.json');
  for (const suite of [MATRIX, MATH, ARRIVAL, PRECISION, PARITY]) {
    const name = path.basename(suite, '.test.ts');
    const per = path.join(OUT, `_baseline.${name}.report.json`);
    const result = await runSuite(suite, per);
    baseline[name] = {
      exitCode: result.exitCode,
      passed: result.report?.numPassedTests ?? null,
      failed: result.report?.numFailedTests ?? null,
      failures: result.failures,
      tally: tallyOf(extract(result.stdout)),
    };
    void baseReportFile;
  }
  await writeFile(
    path.join(OUT, '_baseline.json'),
    `${JSON.stringify({ matrix: baseline['camera-leg-matrix'] }, null, 2)}\n`,
    'utf8',
  );

  const rows = [];
  for (const probe of PROBES) {
    if (probe.status) {
      rows.push({
        id: probe.id,
        title: probe.title,
        status: probe.status,
        reason: probe.reason,
        evidence: probe.evidence ?? null,
        bit: null,
      });
      console.log(`[probe] ${probe.id} ${probe.status}`);
      continue;
    }

    // 备份 → 打补丁 → 跑 → 还原 → 校验哈希。
    // `extraEdits` 只有 M-01c（归因用）会用；正常探针恒为一处。
    const edits = [{ file: probe.file, from: probe.from, to: probe.to }, ...(probe.extraEdits ?? [])];
    const backups = [];
    let patchMiss = null;

    for (const edit of edits) {
      const absolute = path.resolve(edit.file);
      const original = await readFile(absolute);
      const source = original.toString('utf8');
      const applied = applyEdit(source, edit.from, edit.to);
      if (!applied.text) {
        patchMiss = { file: edit.file, occurrences: applied.occurrences };
        break;
      }
      backups.push({ file: edit.file, absolute, original, hash: sha256(original) });
      await writeFile(absolute, applied.text, 'utf8');
    }

    if (patchMiss) {
      // 已经把前面的补丁打上去的要撤回，否则会污染后续探针。
      for (const backup of backups) await writeFile(backup.absolute, backup.original);
      await writeFile(
        path.join(OUT, `${probe.id}.json`),
        `${JSON.stringify({ id: probe.id, status: 'PATCH_MISS', ...patchMiss }, null, 2)}\n`,
        'utf8',
      );
      rows.push({
        id: probe.id,
        title: probe.title,
        status: 'PATCH_MISS',
        reason: `${patchMiss.file} 的 from 出现 ${patchMiss.occurrences} 次（应为 1）`,
        bit: null,
      });
      console.log(`[probe] ${probe.id} PATCH_MISS (${patchMiss.occurrences})`);
      continue;
    }

    const suiteResults = [];
    try {
      for (const suite of probe.suites) {
        const name = path.basename(suite, '.test.ts');
        const reportFile = path.join(OUT, `${probe.id}.${name}.report.json`);
        const result = await runSuite(suite, reportFile);
        const base = baseline[name];
        suiteResults.push({
          suite,
          command: result.command,
          exitCode: result.exitCode,
          passed: result.report?.numPassedTests ?? null,
          failed: result.report?.numFailedTests ?? null,
          baselinePassed: base.passed,
          baselineFailed: base.failed,
          newFailures: result.failures.filter((name) => !base.failures.includes(name)),
          fixedTests: base.failures.filter((name) => !result.failures.includes(name)),
          tally: tallyOf(extract(result.stdout)),
          tallyDiff: diffTally(base.tally, tallyOf(extract(result.stdout))),
          stdoutFile: `${probe.id}.${name}.stdout.txt`,
        });
        await writeFile(
          path.join(OUT, `${probe.id}.${name}.stdout.txt`),
          `${result.stdout}\n---STDERR---\n${result.stderr}\n`,
          'utf8',
        );
        await writeFile(path.join(OUT, `${probe.id}.${name}.data.json`), `${JSON.stringify(extract(result.stdout), null, 2)}\n`, 'utf8');
      }
    } finally {
      for (const backup of backups) await writeFile(backup.absolute, backup.original);
    }

    const restoreChecks = [];
    for (const backup of backups) {
      restoreChecks.push({
        file: backup.file,
        ok: sha256(await readFile(backup.absolute)) === backup.hash,
        sha256: backup.hash,
      });
    }
    const restoredOk = restoreChecks.every((entry) => entry.ok);

    const tallyChanges = suiteResults.flatMap((r) => r.tallyDiff.map((d) => ({ ...d, suite: path.basename(r.suite, '.test.ts') })));
    const newFailureCount = suiteResults.reduce((sum, r) => sum + r.newFailures.length, 0);
    const bit = newFailureCount > 0 || tallyChanges.length > 0;

    const record = {
      id: probe.id,
      title: probe.title,
      status: bit ? 'BIT' : 'NO_BITE',
      noBiteReason: bit ? null : probe.expect,
      patches: edits.map((edit) => ({ file: edit.file, from: edit.from, to: edit.to })),
      restored: { ok: restoredOk, files: restoreChecks },
      suiteResults,
      tallyChanges,
      bit,
    };
    await writeFile(path.join(OUT, `${probe.id}.json`), `${JSON.stringify(record, null, 2)}\n`, 'utf8');

    rows.push({
      id: probe.id,
      title: probe.title,
      status: bit ? 'BIT' : 'NO_BITE',
      reason: probe.expect,
      bit,
      newFailures: newFailureCount,
      tallyChanges,
      restored: restoredOk,
    });

    console.log(
      `[probe] ${probe.id} ${bit ? 'BIT' : 'NO_BITE'} 新增失败=${newFailureCount} 判据变化=${tallyChanges.length} 还原=${restoredOk}`,
    );
  }

  const summary = {
    stage: 'M01-CAMERA-03-RED',
    generatedAt: new Date().toISOString(),
    baseline,
    probes: rows,
  };
  await writeFile(path.join(OUT, 'summary.json'), `${JSON.stringify(summary, null, 2)}\n`, 'utf8');
  await writeFile(path.join(OUT, 'probes.raw.json'), `${JSON.stringify(summary, null, 2)}\n`, 'utf8');
  void baselineReport;

  const lines = [
    '| ID | 改动 | 状态 | 新增失败 | 判据变化 | 还原 |',
    '| --- | --- | --- | --- | --- | --- |',
  ];
  for (const row of rows) {
    const changes = row.tallyChanges?.length
      ? row.tallyChanges.map((c) => `${c.checkId} ${c.from}→${c.to}`).join('；')
      : '—';
    lines.push(
      `| ${row.id} | ${row.title} | ${row.status} | ${row.newFailures ?? '—'} | ${changes} | ${
        row.restored === undefined ? '—' : row.restored ? 'ok' : '**失败**'
      } |`,
    );
  }
  await writeFile(path.join(OUT, 'table.md'), `${lines.join('\n')}\n`, 'utf8');

  const bitCount = rows.filter((row) => row.bit === true).length;
  console.log(`[probe] 合计 ${rows.length} 枚，咬住 ${bitCount} 枚，未咬住 ${rows.filter((r) => r.status === 'NO_BITE').length} 枚，不执行 ${rows.filter((r) => r.reason && !r.bit && r.status !== 'NO_BITE' && r.status !== 'PATCH_MISS').length} 枚`);
}

await main();
