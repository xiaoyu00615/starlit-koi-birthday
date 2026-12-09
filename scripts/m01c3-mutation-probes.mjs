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
 * ## 状态口径（R1 修订，七类）
 *
 * | 状态 | 含义 |
 * | --- | --- |
 * | `KILLED` | 注入后至少一条用例变红 / 判据分布变化 ⇒ 测试**有判别力** |
 * | `SURVIVED` | 注入后全绿 ⇒ 这块代码没有用例钉住，是**缺口**（需补用例） |
 * | `NO_OP` | 所谓「变异」与当前写法等价，无从注入（附源码行/ grep 为证） |
 * | `NOT_APPLICABLE` | 被变异的符号在当前代码里不存在（附 grep 计数为证） |
 * | `POLICY_PENDING` | 依赖尚未冻结的策略（P4 / MIN_CHORD_ARC 下界） |
 * | `DEFERRED_TO_GREEN` | 所属任务尚未实施（如 S01-B 凭据隔离），本轮没有可被咬住的用例 |
 * | `CONFIG_EXPERIMENT` | **只改测试配置、不改生产代码**的归因实验。**不计入生产变异成功** |
 *
 * 另外 `PATCH_MISS` 是执行错误（补丁没打上），不是状态结论：它说明这次没有真的变异过。
 *
 * `CONFIG_EXPERIMENT` 必须与 `KILLED` 分开统计——否则「把 speedShaping 打开」
 * 这种测试侧改动会被算成「生产代码的变异被抓住了」，那是虚假的判别力。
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
const SEED_SWEEP = 'tests/engine/camera-seed-sweep.test.ts';
const PARAM_FREEZE = 'tests/engine/camera-param-freeze.test.ts';
const LAB_OWNERSHIP = 'tests/engine/camera-lab-ownership.test.ts';
const ADJUDICATION = 'tests/engine/camera-arrival-adjudication.test.ts';
const PLAN_LIMITS = 'tests/engine/camera-plan-limits.test.ts';
const NODE_JUMP = 'tests/engine/camera-node-jump.test.ts';
// A 阶段新增：时间基准 / 速度映射 / 配置契约 / 历史基线
const TIMEBASE = 'tests/engine/camera-time-base.test.ts';
const SHAPING = 'tests/engine/camera-speed-shaping.test.ts';
const TUNING_STATE = 'tests/engine/camera-tuning-state.test.ts';
const HISTORY = 'tests/engine/camera-history-baseline.test.ts';
// B 阶段新增：连续性验收 / 路径切换 / 完整位姿基线
const CONTINUITY = 'tests/engine/camera-continuity-acceptance.test.ts';
const SWITCHING = 'tests/engine/camera-path-switching.test.ts';
const POSE_COMPLETE = 'tests/engine/camera-pose-completeness.test.ts';
// C 阶段新增：前视连续性 / 规划账本 / 抵达收尾 / 不规则步长
const LOOKAHEAD = 'tests/engine/camera-lookahead-continuity.test.ts';
const MOTION_PLAN = 'tests/engine/camera-motion-plan.test.ts';
const ARRIVAL_SETTLE = 'tests/engine/camera-arrival-settle.test.ts';
const IRREGULAR = 'tests/engine/camera-irregular-step.test.ts';
const PATH_ROLES = 'tests/engine/camera-path-roles.test.ts';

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
    // B02 之后这里传的是**冻结快照**（`plannedTuning`），不是 `this.tuning`。
    from: '    this.speedProfile = buildSpeedProfile(this.sampler, leg, this.speedShaping, this.plannedTuning);',
    to: '    this.speedProfile = null;\n    void buildSpeedProfile;',
    // R1 时只有矩阵与 math：默认 `speedShaping = 0`，映射根本不构造，探针空跑（SURVIVED）。
    // A05 补了 `camera-speed-shaping`（显式 gain > 0）之后，这里才有观测点。
    suites: [SHAPING, MATRIX, MATH],
    expect: 'T-01/T-02/T-04（映射被构造 / 被使用 / 账本报 shaped）至少一处变红',
  },
  {
    id: 'M-01b',
    title: '【补充】只把 speedShaping 打开（不改 src），看矩阵能否看见曲率自适应',
    status: 'CONFIG_EXPERIMENT',
    file: 'tests/engine/red-harness.ts',
    from: '  return traceLeg(plan(), leg, { fps: 60, geometryPoints: 2, ...options });',
    to: '  return traceLeg(plan(), leg, { fps: 60, geometryPoints: 2, speedShaping: 1, ...options });',
    suites: [MATRIX],
    expect: '判据分布若完全不变 ⇒ 时间—位置映射在本矩阵里不可观测（解释 M-01 空操作）',
  },
  {
    id: 'M-01c',
    title: '【归因】shaping 打开 + 丢掉 speedProfile（两处补丁，仅用于定性）',
    status: 'CONFIG_EXPERIMENT',
    file: 'src/engine/camera/CameraMotion.ts',
    // B02 之后这里传的是**冻结快照**（`plannedTuning`），不是 `this.tuning`。
    from: '    this.speedProfile = buildSpeedProfile(this.sampler, leg, this.speedShaping, this.plannedTuning);',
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
    // A07 把天花板收成一个导出函数 `durationCeiling`（量测与用例都从它取），
    // 所以探针目标从调用点搬到函数体：同一处缺陷、新的唯一落点。
    file: 'src/engine/camera/CameraMotion.ts',
    from: '  return Math.min(base * TURN_DURATION_FACTOR, MAX_TURN_DURATION);',
    to: '  return Math.max(base * TURN_DURATION_FACTOR, Math.min(base, MAX_TURN_DURATION));',
    suites: [PLAN_LIMITS, MATRIX, ARRIVAL],
    expect: 'L-01 / L-07（天花板解析式与计划时长）必须变红',
  },
  {
    id: 'M-05',
    title: 'arrivalSnap 强制写 0（伪造该指标）',
    file: 'src/engine/camera/CameraLegTrace.ts',
    from: '    arrivalSnapDeg: (motion.arrivalSnapAngle * 180) / Math.PI,',
    to: '    arrivalSnapDeg: 0,',
    // 该字段已按决策 ③ 退出判据，所以矩阵不会变红。R1 另在 A-01 里钉了一条
    // 「它必须真的被量到」（42 条全部 > 0）——伪造「恒零」正是这条能抓住的东西。
    suites: [ADJUDICATION, MATRIX],
    expect: 'A-01 的「arrivalSnapDeg 不许恒零」必须变红；矩阵不变红是预期（该字段不是判据）',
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
    // R1 把 `isAtNodeArrival` 从 `StarfieldStage` 纯提取到 `leg-resolution.ts`，
    // 供无 WebGL 的用例直接调；探针目标随之搬家（旧位置会 PATCH_MISS）。
    file: 'src/engine/orbit/leg-resolution.ts',
    from: '  return [false, true].some((backward) => {',
    to: '  return [false].some((backward) => {',
    suites: [LAB_OWNERSHIP, MATRIX],
    expect: 'C-01（正反两侧都认抵达）必须变红；若不变红，说明反向抵达守卫仍无用例',
  },
  {
    id: 'M-09',
    title: 'requiredRateAt 用**几何基础时长**替代实际计划时长（A04 修掉的两个错位之一）',
    // R1 的补丁是针对旧签名（`t` 是全局秒数）写的；A04 把 `requiredRateAt` 改成
    // 吃「本段 raw + 本段实际时长」，旧补丁的 `from` 已不存在（会 PATCH_MISS）。
    // 现在注入的是同一类错误的另一半：用 base 代替 actual。
    file: 'src/engine/camera/CameraLegTrace.ts',
    from: '        activeRun.plannedDuration,\n        raw,',
    to: '        activeRun.leg.duration,\n        raw,',
    suites: [TIMEBASE, MATRIX],
    expect: 'T-01/T-02 的「契约重算逐帧对齐」必须变红（实测时长与参考时长不是同一个数）',
  },
  {
    id: 'M-09b',
    title: '航段局部时间不重置（等价于用多段全局累计时间）',
    file: 'src/engine/camera/CameraLegTrace.ts',
    from: '    startEngineTime: startTime,',
    to: '    startEngineTime: 0,',
    suites: [TIMEBASE],
    expect: 'T-03 的「每段 localT 都从 0 起」必须变红（第 2 段起会背上前几段的账）',
  },
  {
    id: 'M-10',
    title: 'peakSpeedOf 不加 deviation',
    status: 'NO_OP',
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
    status: 'DEFERRED_TO_GREEN',
    reason: 'S01-B 属独立安全任务，本轮未实施 `minimalEnv` 与 S-05 用例；旧 canary 按任务 F 禁止运行，因此没有可被咬住的用例。',
    evidence: { command: 'ls tests/security/', hits: 0 },
  },
  {
    id: 'M-14',
    title: 'splitLegAtNodes 忽略 via（中途停靠点不切段）',
    file: 'src/engine/orbit/OrbitPlan.ts',
    from: '    if (stance.u > low + 1e-6 && stance.u < high - 1e-6) {',
    to: '    if (false && stance.u > low + 1e-6 && stance.u < high - 1e-6) {',
    // 首轮只有矩阵一个套件，而矩阵本身**从不切段**（每个航段都是相邻两星），
    // 所以探针必然空跑。R1 补了两组直接断言切段结构的用例：
    // - L-02：跨 5 个节点的航段必须切成 6 段；
    // - J-02：切段后单帧位移必须回到相邻航段的量级。
    suites: [PLAN_LIMITS, NODE_JUMP, MATRIX],
    expect: 'L-02（切段结构）与 J-02（切段后的连续性）必须变红',
  },
  {
    id: 'M-15',
    title: '出发残余直接比 0（不减稳态）',
    status: 'NO_OP',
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
    // R1 把 15 条判据从矩阵测试里提取到 `leg-checks.ts`（种子普查与矩阵共用），
    // 探针目标随之搬家；改旧位置只会 PATCH_MISS。
    file: 'tests/engine/leg-checks.ts',
    from: "    outcome:\n      Number.isFinite(summary.introResidualDeg) && summary.introResidualDeg <= 30 ? 'pass' : 'fail',",
    to: "    outcome:\n      Number.isFinite(summary.introResidualDeg) && summary.introResidualDeg - cruiseMedian <= 30\n        ? 'pass'\n        : 'fail',",
    suites: [MATRIX],
    expect: '#8 由红转绿的条目 ⇒ 证明「减中位数会抵消真实失败」',
  },
  {
    id: 'M-20',
    title: '8 秒时长上限抬高到 100（上限形同虚设）',
    file: 'src/engine/camera/CameraMotion.ts',
    from: 'const MAX_TURN_DURATION = 8;',
    to: 'const MAX_TURN_DURATION = 100;',
    suites: [PLAN_LIMITS, MATRIX],
    expect:
      'L-01（撞 8 秒上限的 23 条必须恰好停在 8.000）必须变红：这是 8 秒上限第一次有直接判据',
  },
  {
    id: 'M-24',
    title: '【B02 回归】飞行中改参数重新污染当前计划（update 读 desired 而不是快照）',
    file: 'src/engine/camera/CameraMotion.ts',
    from: '      this.plannedTuning,\n      this.lookAhead,',
    to: '      this.tuning,\n      this.lookAhead,',
    suites: [PARAM_FREEZE],
    expect: 'B-04（前视按段冻结）必须变红：改参数后本段位姿序列与对照不再逐位相同',
  },
  {
    id: 'M-25',
    title: '【B03 回归】内部节点不再锚定（恢复 G0：偏移恒贴瞬时切向）',
    file: 'src/engine/orbit/OrbitSampler.ts',
    from: 'export const COMPANION_NODE_ANCHOR_WINDOW = 18;',
    to: 'export const COMPANION_NODE_ANCHOR_WINDOW = 1e-9;',
    suites: [NODE_JUMP, CONTINUITY, POSE_COMPLETE],
    expect: 'J-01 的 8× 判据必须变红（47×），A-04 与位姿基线同样变红',
  },
  {
    id: 'M-22',
    title: 'positionProgress 忽略 profile（时间映射存在但从不参与求值）',
    file: 'src/engine/camera/CameraSpeedProfile.ts',
    from: '  return profile ? warpProgress(profile, eased) : eased;',
    to: '  return eased;',
    suites: [SHAPING, MATH],
    expect:
      'T-02（eased 不等于纯缓动）与 T-03（观感变好）必须变红：这才是「映射真的在跑」的直接判据',
  },
  {
    id: 'M-23',
    title: '【负对照】账本谎报「本段启用了时间映射」',
    file: 'src/engine/camera/CameraLegTrace.ts',
    from: '    shaped: run.profile !== null,',
    to: '    shaped: true,',
    suites: [SHAPING],
    expect: 'T-02 的 `flat.legRuns[0].shaped === false` 必须变红（默认那段并没有映射）',
  },
  {
    id: 'M-21',
    title: '【负对照】伪造权威姿态量测字段：本帧没跑 ⑥ 也报「跑了」',
    file: 'src/engine/camera/CameraLegTrace.ts',
    from: '      solverSnapExecuted: flags.solverSnapExecuted,',
    to: '      solverSnapExecuted: true,',
    suites: [ADJUDICATION],
    expect:
      'A-01 的四标志断言（`solverSnap=0`）必须变红：用来证明新增字段不是「恒真摆设」',
  },

  // —— CAMERA-03-C / C11：八个必测缺陷注入 ——
  {
    id: 'C-01',
    title: '【C02 必测】遗漏 deviation（P = R + O，接轨补偿从不施加）',
    file: 'src/engine/camera/CameraPathEvaluation.ts',
    from: '      out.position.add(out.deviation);',
    to: '      void out.deviation;',
    suites: ['tests/engine/camera-path-roles.test.ts', LOOKAHEAD, MOTION_PLAN],
    expect: 'V-02（规划路径 ≠ 参考路径）必须变红：判据要能证明 D 真的进了 P',
  },
  {
    id: 'C-02',
    title: '【C02 必测】用全局 V_max 代替空间逐点速度上限',
    file: 'src/engine/camera/CameraMotionPlanner.ts',
    from: '    return { peak, at, budget, pathLength };',
    to: '    const globalCap = peak > 1e-12 ? tuning.orientation.maxTurnRate / (peak * safety) : vMax;\n    return { peak, at, budget: leg.arcLength / Math.min(vMax, globalCap), pathLength };',
    suites: [MOTION_PLAN],
    expect: '「逐点积分 < 用峰值需求当唯一速度」必须变红：整段都按峰值需求限速',
  },
  {
    id: 'C-03',
    title: '【C02 必测】删除最终可行性确认（永远报 FEASIBLE）',
    file: 'src/engine/camera/CameraMotionPlanner.ts',
    from: '  if (requiredOver > 1e-6) {',
    to: '  if (false && requiredOver > 1e-6) {',
    suites: [MOTION_PLAN],
    expect: '「被天花板截断的航段必须报 INFEASIBLE」必须变红：沉默降级被抓住',
  },
  {
    id: 'C-04',
    title: '【C00-2 必测】用错误的配置版本（窗口按「当前请求」而不是「本段冻结快照」算）',
    file: 'src/engine/camera/CameraMotion.ts',
    from: '    this.plannedTuning = this.tuning;',
    to: '    this.plannedTuning = CAMERA_TUNING;',
    suites: [PARAM_FREEZE],
    expect: 'B-04 必须变红：计划退回了默认常量，本段几何/时长不再按装载的那份配置',
  },
  {
    id: 'C-05',
    title: '【C04 必测】恢复末端前视退化（段尾不混向构图点）',
    file: 'src/engine/camera/CameraMotion.ts',
    from: '      this.lookAhead,\n      this.lookAheadSettle,',
    to: '      this.lookAhead,\n      null,',
    suites: [ARRIVAL_SETTLE, LOOKAHEAD],
    expect: '「没有任何一帧的视线落点与镜头重合」必须变红（末帧退化重现）',
  },
  {
    id: 'C-06',
    title: '【C04 必测】恢复预算外强制补转（抵达融合在 raw=1 才结束）',
    file: 'src/engine/camera/CameraOrientation.ts',
    from: '    const outroEnd = Math.min(1, Math.max(input.outroStart + 1e-6, input.outroEnd ?? 1));',
    to: '    const outroEnd = 1;',
    suites: [ARRIVAL_SETTLE],
    expect: '「末帧残差 ≤ 1e-6 rad」必须变红（残差重新变成补转量）',
  },
  {
    id: 'C-07',
    title: '【C04 必测】浏览器位姿分析器过滤抵达帧',
    file: 'scripts/m01c3-browser-poses.mjs',
    from: "  const moving = samples.filter((sample) => sample.traveling && sample.motionDelta > 0);",
    to: "  const moving = samples.filter((sample) => sample.traveling && sample.motionDelta > 0 && sample.index < samples.length - 1);",
    suites: [],
    expect: '当前没有自动化用例覆盖浏览器脚本 ⇒ 预期 SURVIVED（如实记为缺口，不伪造）',
  },
  {
    id: 'C-08',
    title: '【C05 必测】破坏不规则步长（把引擎步长写成常数 1/60）',
    file: 'src/engine/camera/CameraMotion.ts',
    from: '    const dt = Number.isFinite(delta) ? clamp(delta, 0, MAX_MOTION_STEP) : 0;',
    to: '    const dt = 1 / 60;\n    void delta;',
    suites: [IRREGULAR],
    expect: '「第 N 帧步长被改写」必须变红：乱步长验收不只是看末端位姿',
  },
];

const ONLY = (process.env.M01C3_PROBE_ONLY ?? '').split(',').map((item) => item.trim()).filter(Boolean);

async function main() {
  await mkdir(OUT, { recursive: true });
  const baselineReport = path.join(OUT, '_baseline.report.json');

  // 基线：探针前在同一棵树上跑一遍，作为「红了几条」的参照。
  const baseline = {};
  const baseReportFile = path.join(OUT, '_baseline.report.json');
  // 基线必须覆盖**所有**被探针用到的套件，否则 `newFailures` 会把
  // 「本来就红的用例」算成「被探针咬出来的」，判别力被夸大。
  const ALL_SUITES = [
    MATRIX, MATH, ARRIVAL, PRECISION, PARITY, SEED_SWEEP, PARAM_FREEZE,
    LAB_OWNERSHIP, ADJUDICATION, PLAN_LIMITS, NODE_JUMP,
    TIMEBASE, SHAPING, TUNING_STATE, HISTORY,
    CONTINUITY, SWITCHING, POSE_COMPLETE,
    LOOKAHEAD, MOTION_PLAN, ARRIVAL_SETTLE, IRREGULAR, PATH_ROLES,
  ];
  // `M01C3_PROBE_ONLY=C-02,C-04` 时只跑被选中的探针，基线也只跑它们用到的套件。
  const chosen = ONLY.length > 0 ? PROBES.filter((probe) => ONLY.includes(probe.id)) : PROBES;
  const neededSuites = ONLY.length > 0
    ? [...new Set(chosen.flatMap((probe) => probe.suites ?? []))]
    : ALL_SUITES;
  for (const suite of neededSuites) {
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
  for (const probe of chosen) {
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
        const base = baseline[name] ?? { passed: null, failed: null, failures: [], tally: {} };
        suiteResults.push({
          suite,
          command: result.command,
          exitCode: result.exitCode,
          passed: result.report?.numPassedTests ?? null,
          failed: result.report?.numFailedTests ?? null,
          baselinePassed: base.passed,
          baselineFailed: base.failed,
          newFailures: result.failures.filter((failureName) => !base.failures.includes(failureName)),
          fixedTests: base.failures.filter((failureName) => !result.failures.includes(failureName)),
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
      status: bit ? 'KILLED' : 'SURVIVED',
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
      status: bit ? 'KILLED' : 'SURVIVED',
      reason: probe.expect,
      bit,
      newFailures: newFailureCount,
      tallyChanges,
      restored: restoredOk,
    });

    console.log(
      `[probe] ${probe.id} ${bit ? 'KILLED' : 'SURVIVED'} 新增失败=${newFailureCount} 判据变化=${tallyChanges.length} 还原=${restoredOk}`,
    );
  }

  const summary = {
    stage: 'M01-CAMERA-03-RED',
    generatedAt: new Date().toISOString(),
    baseline,
    probes: rows,
    /** 七类状态计数（由下面的汇总回填）。 */
    statusCounts: {},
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

  const byStatus = {};
  for (const row of rows) {
    byStatus[row.status] = (byStatus[row.status] ?? 0) + 1;
  }
  // 生产变异只有 `KILLED` / `SURVIVED` 两类。`CONFIG_EXPERIMENT` 是测试侧改动，
  // 单独统计，**不许**并进「咬住」——那是虚假的判别力。
  const killed = rows.filter((row) => row.status === 'KILLED').length;
  const survived = rows.filter((row) => row.status === 'SURVIVED').length;
  console.log(
    `[probe] 合计 ${rows.length} 枚：${Object.entries(byStatus)
      .map(([status, count]) => `${status}=${count}`)
      .join(' ')}`,
  );
  console.log(
    `[probe] 生产变异 ${killed + survived} 枚（咬住 ${killed} / 未咬住 ${survived}）；配置实验 ${byStatus.CONFIG_EXPERIMENT ?? 0} 枚不计入`,
  );
  summary.statusCounts = byStatus;
  // 计数是在写盘之后算的，所以这里再落一次：`summary.json` 必须自带状态分布，
  // 否则报告只能靠 stdout 复述，脱离控制台就丢了。
  await writeFile(path.join(OUT, 'summary.json'), `${JSON.stringify(summary, null, 2)}\n`, 'utf8');
  await writeFile(path.join(OUT, 'probes.raw.json'), `${JSON.stringify(summary, null, 2)}\n`, 'utf8');
}

await main();
