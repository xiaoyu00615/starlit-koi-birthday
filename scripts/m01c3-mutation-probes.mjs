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

const OUT = path.resolve(process.env.M01C3_PROBE_OUT ?? 'docs/evidence/m01-camera-03/red/probes');const MATRIX = 'tests/engine/camera-leg-matrix.test.ts';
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
// C-R1 新增：需求积分 / 策略身份 / 回归隔离 / 抵达守卫
const DEMAND = 'tests/engine/camera-motion-demand.test.ts';
const STRATEGIES = 'tests/engine/camera-c-r1-strategies.test.ts';
const R1_REGRESSIONS = 'tests/engine/camera-c-r1-regressions.test.ts';
const R1_ARRIVAL = 'tests/engine/camera-c-r1-arrival-guard.test.ts';
const R1_ACCEL = 'tests/engine/camera-c-r1-acceleration.test.ts';
// R1-08：浏览器边界帧分类（合成用例 + RED 阶段真实样本）
const POSE_FRAMES = 'tests/engine/camera-pose-frames.test.ts';
const REAL_POSES = 'tests/node/camera-pose-real-samples.test.ts';
// C-R2 新增：四项工程缺陷 E01–E04 的行为断言（F39–F42 的判据面）
const R2_DEFECTS = 'tests/engine/camera-c-r2-defects.test.ts';
// C-R2-REVIEW-FIX：E04 的八条缝隙 + G4/G5 真实控制器链路
const E04_GUARDS = 'tests/engine/camera-c-r2-e04-guards.test.ts';
// C-R2-INTEGRATION-FIX：真实接线的判据面（IF01–IF03）
const INTEGRATION = 'tests/engine/camera-c-r2-integration-fix.test.ts';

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
    title: '丢掉时间—位置映射（执行层退化为等速缓动）',
    file: 'src/engine/camera/CameraMotion.ts',
    // —— C-R1 之后探针搬家 ——
    //
    // 旧 `from` 是 `this.speedProfile = buildSpeedProfile(...)`。R1-02 把时间—位置
    // 映射收口到规划器之后，控制器**不再自己建剖面**，那行代码已经不存在，探针
    // 于是判 `PATCH_MISS`（R1-09 要求修掉的就是这件事）。PATCH_MISS 是执行错误
    // 而不是「变异被杀死」，把它留在台账里等于用一个假结论掩盖探针失效。
    //
    // 新位置量的是**同一件事**：映射有没有真的被用来推进进度。`eased` 是执行层
    // 唯一读映射的地方，把它退化成 `clamp(raw)` 就是「映射被丢掉」。
    from: '    const eased = this.timeMapping ? this.timeMapping.progressAt(raw) : clamp(raw, 0, 1);',
    to: '    const eased = clamp(raw, 0, 1);\n    void this.timeMapping;',
    // 判据面也换了：`camera-speed-shaping`（T-02「映射被运行时使用」）与新加的
    // `camera-c-r1-strategies`（`R107-EXEC` 比对中途 `eased`）各咬一口。
    suites: [SHAPING, STRATEGIES, MATRIX],
    expect: 'T-02（映射被运行时使用）/ R107-EXEC（V3·V4 中途 eased 偏离）至少一处变红',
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
    // R1-02 再把它下沉到 `CameraMotionPlan.ts`（规划器是唯一权威），
    // 所以探针目标从调用点搬到「函数体所在的新文件」：同一处缺陷、新的唯一落点。
    file: 'src/engine/camera/CameraMotionPlan.ts',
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
    //
    // R1 追加 `R1_ARRIVAL`：**42 条默认腿的残差本来就 ≈ 0**，硬写 0 在那里
    // 与真值不可区分（C 阶段就是这么 SURVIVED 的）。能区分的是**故意不可行**的
    // 短时长负对照：残差 67.15°，`arrivalSnapDeg` 硬写 0 就与
    // `preSnapResidualDeg` 对不上（`R104-INFEASIBLE` 里两条断言同时红）。
    suites: [ADJUDICATION, MATRIX, R1_ARRIVAL],
    expect: 'A-01 的「arrivalSnapDeg 必须真的被量到」或 R1-04 负对照里 `arrivalSnapDeg > 1` 必须变红',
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
    // —— 退役为等价变异（R1-09 的「旧字段退役」分支） ——
    //
    // C 阶段判 `SURVIVED`，当时归因是「判据没力」。R1 实测下来**不是判据的事**：
    // 这个变异在现在的代码上**行为等价**。逐条证据（42 腿 / 17810 帧）：
    //   `aligned !== output` 只出现在**第 0 帧**（42 腿各一次，最大 170.96°），
    //   末帧一次都没有；`degenerateLast = 0`（「目标与镜头重合」的早退帧不再出现）。
    // 而 `snapCorrectionDeg` 只读 `last`——末帧上两个读法必然同值，恒等式自然全绿。
    // 也就是说：C04 + R1-04 之后，这条量测缺陷的**触发条件**已经被结构性删除。
    // 历史结果（C: SURVIVED）保留；A-01 的末帧恒等式继续留在判据里，
    // 一旦末帧的 `aligned` 与 `output` 重新分叉，这条恒等式就会立刻变红。
    id: 'M-17',
    title: 'snapCorrectionDeg 只读 aligned（早退帧量不到残差）',
    status: 'EQUIVALENT_MUTANT',
    reason:
      '末帧上 `aligned` 与 `output` 恒等（差异只出现在第 0 帧），变异不改变任何可观测值；'
      + '触发条件（早退帧）已被 C04 + R1-04 结构性删除。判据本身仍有保护能力（A-01 末帧恒等式）。',
    evidence: {
      legs: 42,
      frames: 17810,
      differByIndex: [[0, 42]],
      lastFrameDiffers: 0,
      degenerateLastFrames: 0,
      command: 'npx vitest run tests/engine/camera-arrival-adjudication.test.ts —— 变异前后同为 3 passed / 0 failed',
    },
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
    // R1-02 把 `MAX_TURN_DURATION` 从 `CameraMotion` 下沉到 `CameraMotionPlan`
    // （唯一的时长权威），常量定义跟着搬家；打旧文件只会 PATCH_MISS。
    file: 'src/engine/camera/CameraMotionPlan.ts',
    from: 'export const MAX_TURN_DURATION = 8;',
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
    // R1 追加 `R1_ARRIVAL`：A-01 的「末帧必须被某一条路径对齐过」是**单向**的
    // （要么 ⑥ 要么抵达对齐），把 ⑥ 恒写 true 只会让它更绿。能区分的是
    // R1-04 的不可行负对照：「预算外两条路径都必须报 false」。
    suites: [ADJUDICATION, R1_ARRIVAL],
    expect:
      '`R104-INFEASIBLE` 的 `last.solverSnapExecuted === false` 必须变红——用来证明新增字段不是「恒真摆设」',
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
    title: '【C02 必测】用「一个最坏区间」代替空间的逐点积分',
    // R1-01 把需求从「32 点最陡 × 步数」外推改成逐区间积分，旧载体
    // （`CameraMotionPlanner.analyzePathDemand`）已随 R1-02 删除。
    // 缺陷本身没消失，只是落点搬到唯一权威的积分实现上：
    // 把「逐区间累加」退回「整段只取最坏一个区间」，等于用全局峰值替整段定时长。
    file: 'src/engine/camera/CameraMotionDemand.ts',
    // —— C-R2 重定位（E01）——
    // 旧 `from` 是 `requiredSeconds += Math.max(quaternionAngle / maxTurnRate, ds / vMax);`。
    // E01 把「同一循环产出积分与逐区间秒数」之后，这个累加被拆成
    // `seconds[slot]`（逐区间秒数）+ `requiredSeconds += seconds[slot]`（积分）。
    // 缺陷本身没变，只是载体从「一行内联式」变成「一行累加」。
    from: '      requiredSeconds += seconds[slot]!;',
    to: '      requiredSeconds = Math.max(requiredSeconds, seconds[slot]!);',
    suites: [MOTION_PLAN, DEMAND],
    expect: '「积分时长 ≥ 整段按 V_max 走的下界」必须变红：整段被压成一个最坏区间',
  },
  {
    id: 'C-03',
    title: '【C02 必测】删除最终可行性确认（永远报 ESTIMATED）',
    file: 'src/engine/camera/CameraMotionPlan.ts',
    // —— C-R2 重定位（E04）——
    // E04 把「几何层结论」与「控制器确认」拆成两层：控制器那一层的 `INFEASIBLE`
    // 分支不再读 `capped`（它复算的是实测约束，天花板是几何层的事）。
    // C-03 要咬的是**计划自报**的 `INFEASIBLE`，所以落点保持在带 `capped ||` 的那一支。
    from: '  } else if (capped || constraints.some((item) => item.applicable !== false && !item.satisfied)) {',
    to: '  } else if (false) {',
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
    // —— C-R2 实测：本枚从 `KILLED` 变成 `SURVIVED`，原因是**变异被结构性补偿** ——
    //
    // 手动复现过（打补丁 → `npx vitest run tests/engine/camera-arrival-settle.test.ts`
    // → 4/4 全绿 → 还原）：`outroEnd = 1` 之后，`raw = 1` 那一帧的融合参数本来就到 1，
    // ⑤ 的输出**已经是**终点构图，残差恒为 0；末帧整步转角也落在限速步长内。
    // 也就是说这个变异在 E03 之后**不再制造任何违例**，不是判据看不见它。
    // 「预算外补转」这一类缺陷现在的判别力由 `F41` 提供（`R104-INFEASIBLE` 咬住）。
    // 台账如实保留 `SURVIVED`，不改判据去就它。
    from: '    const outroEnd = Math.min(1, Math.max(input.outroStart + 1e-6, input.outroEnd ?? 1));',
    to: '    const outroEnd = 1;',
    suites: [ARRIVAL_SETTLE],
    expect: '「末帧残差 ≤ 1e-6 rad」必须变红（残差重新变成补转量）；C-R2 判 `SURVIVED`，原因见上方注释',
  },
  {
    id: 'C-07',
    title: '【C04 必测 / R1-08 重定位】浏览器位姿分析器过滤抵达帧',
    // C 阶段这条打在 `scripts/m01c3-browser-poses.mjs` 的 `continuity()` 里，
    // 而那个函数没有任何自动化用例覆盖 ⇒ 只能如实记 `SURVIVED`。
    // R1-08（C00-4a）把分类与过滤拆成 `scripts/m01c3-pose-frames.mjs`，
    // 并补了两组用例（合成 + 六份真实样本），探针随之搬到**可测的**那一行。
    file: 'scripts/m01c3-pose-frames.mjs',
    from: "  if (pair.role === 'rest') return false;\n  return true;",
    to: "  if (pair.role === 'rest') return false;\n  return pair.nextTraveling === true;",
    suites: ['tests/engine/camera-pose-frames.test.ts', 'tests/node/camera-pose-real-samples.test.ts'],
    expect:
      '`C004A-ARRIVAL`（抵达帧被过滤）与 `C004A-GAP`（真实样本里补回的帧对归零）必须变红',
    evidence: {
      cStageStatus: 'SURVIVED',
      cStageReason: '当时没有自动化用例覆盖浏览器脚本，如实记为缺口',
    },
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
  // ———— R1-09：七枚独立负对照 ————
  //
  // 每一枚都把**一种具体的错误行为**写进源码，并指明**哪条判据必须咬住它**。
  // 判 `SURVIVED` 就是「该判据没有判别力」，要如实入账，不许改判据去就它。
  {
    id: 'R1-NC1',
    title: '负对照①：用轨道弧长代替镜头弧长做需求积分（量纲混用复发）',
    file: 'src/engine/camera/CameraMotionDemand.ts',
    from: '    const ds = Math.max(0, after.sCamera - before.sCamera);',
    to: '    const ds = Math.max(0, after.sRail - before.sRail);',
    suites: [DEMAND, STRATEGIES],
    expect: '需求积分夹具（直线 / 圆弧 / 非均匀伴轨）与原值不再一致，或 V3/V4 签名变化',
  },
  {
    id: 'R1-NC2',
    title: '负对照②：把积分时长强行压回基础时长（未重新验证就压缩）',
    file: 'src/engine/camera/CameraMotionPlan.ts',
    // —— C-R2 重定位（§2-B）——
    // 旧 `from` 是 `planned = Math.max(Math.min(base, ceiling), Math.min(required, ceiling));`。
    // `maxDurationSeconds`（真正独立的绝对上限）落地后，`base` 自己已经被夹进
    // `ceiling`，写成 `Math.max(base, Math.min(required, ceiling))`。
    // 负对照要注入的仍是同一件事：把积分时长**强行压回基础时长**。
    from: '      planned = Math.max(base, Math.min(required, ceiling));',
    to: '      planned = base;',
    suites: [STRATEGIES, R1_REGRESSIONS],
    expect: '`R107-DEMAND` 的 `planned > base` 不再成立（V3/V4 的积分时长被强行压回基础时长）',
  },
  {
    id: 'R1-NC3',
    title: '负对照③：规划器未接入执行器（映射算了但不用）',
    file: 'src/engine/camera/CameraMotion.ts',
    from: '    const eased = this.timeMapping ? this.timeMapping.progressAt(raw) : clamp(raw, 0, 1);',
    to: '    const eased = clamp(raw, 0, 1);\n    void this.timeMapping;',
    suites: [STRATEGIES],
    expect: '`R107-EXEC` 里 V3/V4 的中途 `eased` 退化成 `raw`',
  },
  {
    id: 'R1-NC4',
    title: '负对照④：忽略未收敛的采样（收敛标志恒真）',
    file: 'src/engine/camera/CameraMotionDemand.ts',
    // 打在**产生**收敛结论的那一行，而不是消费它的那一行：消费点
    // （`planLegMotion` 里的 `!demand.converged`）在 42 条生产腿上暂时没有
    // 可触发的样例（V4 下全部收敛，实测 `UNRESOLVED_NUMERICS = 0`），
    // 直接打消费点会判 `SURVIVED`——那是判据缺口，不是实现干净。
    // 打在产出点则立刻违反「收敛事实必须如实报」这条判据。
    from: '    converged: maxRelativeChange <= DEMAND_CONVERGENCE,',
    to: '    converged: true,',
    suites: [DEMAND],
    expect: '`camera-motion-demand` 里「自适应收敛如实报」「退化区间」两处对 `converged` 的断言变红',
  },
  {
    id: 'R1-NC5',
    title: '负对照⑤：删除最终可行性判定（计划一律自报 VERIFIED_FEASIBLE）',
    file: 'src/engine/camera/CameraMotionPlan.ts',
    // 打在 `planLegMotion` 的**返回**上，而不是 `confirmMotionPlan`：
    // 计划自报的可行性是「最终可行性确认」的第一道闸；负对照要证明的是
    // 「时长装不下时必须自报不可行」，所以必须改计划自己的结论。
    // （第一版打的是 `confirmMotionPlan`，`R104-INFEASIBLE` 读的是计划的
    // `feasibility`，于是判了 `SURVIVED`——打错函数，不是判据没力。）
    // —— C-R2 重定位（E02）——
    // E02 给返回对象加了 `reference: relativeReference`，所以三行 `from` 必须跟着改；
    // 只改 `feasibility,` 一行会命中控制器层那一处（`return { feasibility, ... }`，
    // 形态不同，实际是 0 命中 → `PATCH_MISS`）。
    from: '    feasibility,\n    reference: relativeReference,\n    notes: Object.freeze(notes),',
    to: "    feasibility: 'VERIFIED_FEASIBLE',\n    reference: relativeReference,\n    notes: Object.freeze(notes),",
    suites: [R1_ARRIVAL, R1_REGRESSIONS],
    expect: '`R104-INFEASIBLE` 的 `feasibility !== VERIFIED_FEASIBLE` 变红',
  },
  {
    id: 'R1-NC6',
    title: '负对照⑥：无条件末帧复制（恢复 R1 之前那次一帧硬转）',
    file: 'src/engine/camera/CameraMotion.ts',
    from: '      if (snap.allowed) {\n        this.quaternion.copy(this.endQuaternion);',
    to: '      if (true) {\n        this.quaternion.copy(this.endQuaternion);',
    suites: [R1_ARRIVAL],
    expect: '`R104-INFEASIBLE` 的 `snapFrames === 0` / `lastReached === false` 变红',
  },
  {
    id: 'R1-NC7',
    title: '负对照⑦：相同标签对应相同候选算法（V0 退回 V2）',
    file: 'src/engine/camera/CameraMotionPlan.ts',
    // V0 的身份已收成**一个**开关（`legacyV0`）：固定窗口、跳过两轮自洽、
    // 无收尾窗口三处都读它。所以「V0 退回 V2」现在是一处变异就能证明的事——
    // 收之前要同时改三处，第一版探针只改两处就判了 `SURVIVED`（探针没打全）。
    from: "  const legacyV0 = strategy === 'V0';",
    to: '  const legacyV0 = false;',
    suites: [STRATEGIES],
    expect: '`R107-SIG` 的五条签名不再两两不同（V0 与 V2 撞车）',
  },

  // —— C-R2：F39–F42（四项工程缺陷各自的有效负对照）——
  //
  // ## 编号说明（必须先读）
  //
  // 任务书写的是「补充针对 F39—F42 的有效负对照」，但 `F39`–`F42` 在本仓库
  // **没有任何编号定义**：
  //
  //     git grep -n "F39\|F40\|F41\|F42" -- docs scripts src tests   → 0 命中（除本文件）
  //
  // 历史证据里的探针是 `M-xx` / `C-xx` / `R1-NCx` 三套，没有 `F` 前缀。所以这里
  // 按任务的**内容**（「有效负对照」）落位到本轮真正要证明的四个结论上，一位一枚：
  // E01 映射口径、E02 相对速度站位、E03 末帧预算、E04 可行性分层。
  // 每一枚都要求「注入后必须有用例变红」，判 `SURVIVED` 就是该判据没力，
  // 如实入账，**不许**改判据去就它。
  {
    id: 'F39',
    title: '负对照（E01）：把每步都算作同一份时间（映射口径退回「等 q 分配」）',
    file: 'src/engine/camera/CameraMotionPlan.ts',
    // 需求积分仍是对的（`intervals.seconds` 照旧算出来），只把**消费侧**换掉：
    // 这就是 E01 的原型「需求积分对、实际映射错」——两套口径并存。
    // 判据面：解析夹具 `P(q)=L·q²` 的半程时间必须落在弧长中点（0.7071），
    // 等 q 分配只能给 0.5；且 `meanDensity` 不再是秒。
    from: '    acc += intervals.seconds[index]!;\n    times[index + 1] = acc;',
    to: '    acc += 1 / count;\n    times[index + 1] = acc;',
    suites: [R2_DEFECTS],
    expect: '`E01` 的「半程时间落在弧长中点」与「映射与需求积分同源」两处变红',
  },
  {
    id: 'F40',
    title: '负对照（E02）：相对速度判据退回 `v·(dθ/ds)/ω`（与角速度判据同结论）',
    file: 'src/engine/camera/CameraMotionPlan.ts',
    // 只换 `POINTWISE_RELATIVE_CAP` 的**取值**，不碰角速度判据：注入后两条判据
    // 逐字相等（角速度 ÷ maxTurnRate），于是「角速度合格而相对速度超限」不再可能。
    from:
      '      worst: measurement.peakRelative,\n      at: measurement.peakRelativeAt,\n      satisfied: measurement.peakRelative <= 1 + CONFIRM_TOLERANCE,',
    to:
      '      worst: measurement.peakAngularRate / limits.maxTurnRate,\n      at: measurement.peakRelativeAt,\n      satisfied: measurement.peakAngularRate <= limits.maxTurnRate * (1 + CONFIRM_TOLERANCE),',
    suites: [R2_DEFECTS],
    expect: '`E02` 的「两判据给出不同结论」变红（相对速度跟随角速度一起合格）',
  },
  {
    id: 'F41',
    title: '负对照（E03）：抵达守卫改回量 ⑤ 之后的姿态（一帧预算花两次）',
    file: 'src/engine/camera/CameraMotion.ts',
    // 只把守卫的**起点**从帧前姿态换成求解器输出：残差被 ⑤ 预先吃掉一部分，
    // 守卫必然更容易放行 ⇒ 单帧交付转角可达 `2 × ω·Δt`。
    from: '      const snap = canSnapToEnd(\n        this.frameStartQuaternion,',
    to: '      const snap = canSnapToEnd(\n        this.quaternion,',
    suites: [R2_DEFECTS, R1_ARRIVAL],
    expect: '`E03` 的「逐帧转角从不越过一帧预算」或「⑤ 与 ⑥ 不得各花一份」变红',
  },
  {
    id: 'F42',
    title: '负对照（E04）：几何层直接自称 `VERIFIED_FEASIBLE`（回到 R1 的口径）',
    file: 'src/engine/camera/CameraMotionPlan.ts',
    // 还原 R1 的错误：前视方向差分通过就宣布「已验证可行」。
    from: "    feasibility = 'ESTIMATED';",
    to: "    feasibility = 'VERIFIED_FEASIBLE';",
    suites: [R2_DEFECTS],
    expect: '`E04` 的「几何确认最多给 ESTIMATED」变红',
  },

  // —— C-R2-INTEGRATION-FIX §2/§3：把三处 `this.active` 逐一退回 `this.sampler` ——
  //
  // 这三枚是「接线」的负对照：只要任何一处退回旧写法，真实接线的套件就必须变红。
  // 它们是**生产变异**（改的是产品代码，不是测试），与 E4-* 同一口径。
  {
    id: 'IF-A',
    title: '负对照（IF01）：逐帧求值退回原始采样器（`update` 里的 `evaluatePathInto`）',
    file: 'src/engine/camera/CameraMotion.ts',
    from: '    const path = evaluatePathInto(\n      this.path,\n      this.active,',
    to: '    const path = evaluatePathInto(\n      this.path,\n      this.sampler,',
    suites: [INTEGRATION],
    expect: '「逐帧交付位置就是候选曲线的点」变红（位置回到金轨）',
  },
  {
    id: 'IF-B',
    title: '负对照（IF01）：计划退回原始采样器（`planLegMotion` 的入参）',
    file: 'src/engine/camera/CameraMotion.ts',
    from: '    const motionPlan = planLegMotion({\n      // IF01：本段**有效**路径源（候选覆盖优先）。这里若还写 `this.sampler`，\n      // 计划（时长 / 映射 / 指纹 / 需求积分）就是按金轨算的，而控制器\n      // 执行的是候选——「计划说 A、执行 B」，正是复审要关的那条缝。\n      sampler: this.active,',
    to: '    const motionPlan = planLegMotion({\n      sampler: this.sampler,',
    suites: [INTEGRATION],
    expect: '「舞台接法与夹具接法的计划逐字段一致」变红（时长 / 指纹 / 需求积分回到金轨）',
  },
  {
    id: 'IF-C',
    title: '负对照（IF01）：路径计划账本退回原始采样器（`createPathPlan` 的入参）',
    file: 'src/engine/camera/CameraMotion.ts',
    from: '      plan: this.active.orbitPlan,\n      sampler: this.active,',
    to: '      plan: this.active.orbitPlan,\n      sampler: this.sampler,',
    suites: [INTEGRATION],
    expect: '路径计划的指纹与节点几何回到金轨（计划身份对不上）',
  },
  {
    id: 'IF-D',
    title: '负对照（IF04）：路径身份恒为 `rail`（G4/G5 与 G2 撞成同一份计划）',
    file: 'src/engine/camera/MotionPathSource.ts',
    from: '    return `candidate:${this.candidate.curveFingerprint.toString(16)}`;',
    to: "    return 'rail';",
    suites: [INTEGRATION],
    expect: '「路径身份进指纹」这条变红：候选与金轨的计划指纹相同',
  },

  // —— C-R2-REVIEW-FIX §2：E04 八条缝隙的独立负对照 ——
  //
  // 每一条都注入**真实生产代码**、只改一处、跑一次、原样还原并校验哈希。
  // 判据是「目标套件里出现了**新的**失败」，不是「套件里有失败」——
  // 既有 44 条红会被基线扣掉，不会被算成这枚探针的功劳。
  {
    id: 'E4-A',
    title: '负对照（§2-1）：不再把实测 maxSpeed 与计划 vMax 比（预算永不超）',
    file: 'src/engine/camera/CameraMotionExecution.ts',
    from: '  const speedOverBudget = !(maxSpeed <= vMax * (1 + BUDGET_TOLERANCE));',
    to: '  const speedOverBudget = false;',
    suites: [E04_GUARDS],
    expect: '「压到 2 s ⇒ 实测速度必然超预算」变红（把超预算说成没超）',
  },
  {
    id: 'E4-B',
    title: '负对照（§2-2）：控制器层的相对速度复核恒判 `NOT_APPLICABLE`',
    file: 'src/engine/camera/CameraMotionExecution.ts',
    from: "    relative.verdict = samples === 0 ? 'NOT_APPLICABLE' : peak <= 1 + BUDGET_TOLERANCE ? 'PASS' : 'FAIL';",
    to: "    relative.verdict = 'NOT_APPLICABLE';",
    suites: [E04_GUARDS],
    expect: '「参考×0.5 ⇒ 实测相对速度 ≈2 ⇒ FAIL」变红（把超限说成不适用）',
  },
  {
    id: 'E4-C',
    title: '负对照（§2-4）：计划层面永不因 `capped` 自报不可行',
    file: 'src/engine/camera/CameraMotionPlan.ts',
    from: '  } else if (capped || constraints.some((item) => item.applicable !== false && !item.satisfied)) {',
    to: '  } else if (false) {',
    suites: [E04_GUARDS],
    expect: '「压到 2 s ⇒ 计划自己必须自报 INFEASIBLE」变红（时长装不下却报可行）',
  },
  {
    id: 'E4-D',
    title: '负对照（§2-5）：汇总取「控制器层」而丢掉几何层的坏结论',
    file: 'src/engine/camera/CameraMotionExecution.ts',
    from: '  const overall = combineFeasibility([geometry.feasibility, controller.feasibility]);',
    to: '  const overall = controller.feasibility;',
    suites: [E04_GUARDS],
    expect: '「几何 INFEASIBLE 不得被控制器 VERIFIED_FEASIBLE 覆盖」变红',
  },
  {
    id: 'E4-E',
    title: '负对照（§2-6）：末姿态残差取 NaN（有限性检查被绕过）',
    file: 'src/engine/camera/CameraMotionExecution.ts',
    from: '  const finalQuaternionErrorRad = quaternionAngleStable(finalQuaternion, plan.end.quaternion);',
    to: '  const finalQuaternionErrorRad = Number.NaN;',
    suites: [E04_GUARDS],
    expect: '「关键输出有限且不判 UNRESOLVED_NUMERICS」变红（NaN 被当成 0 报绿）',
  },
  {
    id: 'E4-F',
    title: '负对照（§2-7）：计划签名不再覆盖时长（篡改计划也能「复现」）',
    file: 'src/engine/camera/CameraMotionPlan.ts',
    from: '    plan.duration.planned.toFixed(6),',
    to: "    'duration-untracked',",
    suites: [E04_GUARDS],
    expect: '「计划签名覆盖时长：只差时长也必须是不同签名」变红',
  },


];

const ONLY = (process.env.M01C3_PROBE_ONLY ?? '').split(',').map((item) => item.trim()).filter(Boolean);

async function main() {
  await mkdir(OUT, { recursive: true });
  const baselineReport = path.join(OUT, '_baseline.report.json');

  // 防呆：**已入库的证据目录**不许被默认路径覆盖。
  //
  // 这条守卫是本轮踩出来的：`OUT` 缺省指向 RED 阶段的证据目录，漏设
  // `M01C3_PROBE_OUT` 就直接把 RED 的 `_baseline.*` / `M-xx.*` 重写了
  // ——`git checkout` 能救回来，但「靠记得还原」不叫纪律。
  // 现在：只要 `OUT` 里有被 git 跟踪的文件，就必须显式说「我就是要覆盖它」。
  if (process.env.M01C3_PROBE_ALLOW_OVERWRITE !== '1') {
    const tracked = await run('git', ['ls-files', '--', path.relative(process.cwd(), OUT)], {
      cwd: process.cwd(),
    }).catch(() => ({ stdout: '' }));
    if (String(tracked.stdout).trim().length > 0) {
      throw new Error(
        `${OUT} 里有已入库的证据文件。换一个 M01C3_PROBE_OUT，或显式设 M01C3_PROBE_ALLOW_OVERWRITE=1。`,
      );
    }
  }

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
    // R1：需求积分 / 策略身份 / 回归隔离 / 抵达守卫 / 位姿帧分类（含真实样本）
    DEMAND, STRATEGIES, R1_REGRESSIONS, R1_ARRIVAL, R1_ACCEL,
    POSE_FRAMES, REAL_POSES,
    // C-R2：F39–F42 的判据面（E01–E04 的行为断言）
    R2_DEFECTS,
    // C-R2-INTEGRATION-FIX：真实接线（IF01–IF03）
    INTEGRATION,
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
      // **逆序**还原：同一个文件被连打两处时，`backups` 里存的是「每处补丁之前」
      // 的快照，正序写回会让最后的写入覆盖掉最早的原件，源文件留着前面的补丁。
      // 实测 `R1-NC5`（同一文件三处补丁）就是这样把 `if (false)` 留在了源码里。
      for (const backup of [...backups].reverse()) await writeFile(backup.absolute, backup.original);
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
      // 同上：逆序还原，多补丁同文件时才真的回到原件。
      for (const backup of [...backups].reverse()) await writeFile(backup.absolute, backup.original);
    }

    // 还原校验只看**每个文件的第一个快照**：那才是原件。
    // 同一个文件被连打两处时，第二个快照的「原件」其实是打过第一处的中间态，
    // 用它的哈希去比只会恒假（探针台账里表现为「还原失败」，而源码其实干净）。
    const restoreChecks = [];
    const firstByFile = new Map();
    for (const backup of backups) {
      if (!firstByFile.has(backup.absolute)) firstByFile.set(backup.absolute, backup);
    }
    for (const [absolute, backup] of firstByFile) {
      restoreChecks.push({
        file: backup.file,
        ok: sha256(await readFile(absolute)) === backup.hash,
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

  // `M01C3_PROBE_ONLY` 分批跑时，台账必须**累加**而不是被后一批覆盖：
  // 探针结果天然分批（慢的与快的不在同一批），而台账要能一次读全。
  const mergedRows = await (async () => {
    try {
      const previous = JSON.parse(await readFile(path.join(OUT, 'summary.json'), 'utf8'));
      const byId = new Map();
      for (const row of previous.probes ?? []) byId.set(row.id, row);
      for (const row of rows) byId.set(row.id, row);
      // 按本轮 PROBES 的定义顺序输出，未在本轮出现的排在其后（保持历史）。
      const order = new Map(PROBES.map((probe, index) => [probe.id, index]));
      return [...byId.values()].sort(
        (a, b) => (order.get(a.id) ?? 999) - (order.get(b.id) ?? 999),
      );
    } catch {
      return rows;
    }
  })();

  const summary = {
    stage: 'M01-CAMERA-03-RED',
    generatedAt: new Date().toISOString(),
    baseline,
    /** 本轮实际执行的探针（分批跑时只含这一批）。 */
    probesThisRun: rows.map((row) => row.id),
    probes: mergedRows,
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
  for (const row of mergedRows) {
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
  // 计数必须按**合并后**的台账算：分批执行（`M01C3_PROBE_ONLY`）时 `rows` 只有这一批，
  // 用它算会把 `summary.json` 写成「本批 4 枚全 KILLED」——台账看着漂亮，实际是残的。
  // 这是本轮真实踩到的：47 枚跑完后 `M01C3_PROBE_ONLY=C-02,...` 补跑一次，
  // `statusCounts` 就只剩那 4 枚。
  for (const row of mergedRows) {
    byStatus[row.status] = (byStatus[row.status] ?? 0) + 1;
  }
  // 生产变异只有 `KILLED` / `SURVIVED` 两类。`CONFIG_EXPERIMENT` 是测试侧改动，
  // 单独统计，**不许**并进「咬住」——那是虚假的判别力。
  const killed = mergedRows.filter((row) => row.status === 'KILLED').length;
  const survived = mergedRows.filter((row) => row.status === 'SURVIVED').length;
  console.log(
    `[probe] 本批 ${rows.length} 枚：${Object.entries(
      rows.reduce((acc, row) => ({ ...acc, [row.status]: (acc[row.status] ?? 0) + 1 }), {}),
    )
      .map(([status, count]) => `${status}=${count}`)
      .join(' ')}`,
  );
  console.log(
    `[probe] 台账合计 ${mergedRows.length} 枚：${Object.entries(byStatus)
      .map(([status, count]) => `${status}=${count}`)
      .join(' ')}`,
  );
  console.log(
    `[probe] 生产变异 ${killed + survived} 枚（咬住 ${killed} / 未咬住 ${survived}）；配置实验 ${byStatus.CONFIG_EXPERIMENT ?? 0} 枚不计入`,
  );
  summary.statusCounts = byStatus;
  summary.productionMutants = { total: killed + survived, killed, survived };
  // 计数是在写盘之后算的，所以这里再落一次：`summary.json` 必须自带状态分布，
  // 否则报告只能靠 stdout 复述，脱离控制台就丢了。
  await writeFile(path.join(OUT, 'summary.json'), `${JSON.stringify(summary, null, 2)}\n`, 'utf8');
  await writeFile(path.join(OUT, 'probes.raw.json'), `${JSON.stringify(summary, null, 2)}\n`, 'utf8');
}

await main();
