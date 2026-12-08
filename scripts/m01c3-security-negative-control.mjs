/**
 * M01-CAMERA-03 RED 阶段的 **S01-B 安全负对照**。
 *
 * 它证明的不是「安全策略写得对」，而是**安全门禁有没有判别力**：
 * 故意把「不安全」的四项信号喂进去，门禁必须**实际拒绝上传**；
 * 再用一组齐备的信号做正对照，证明它不是恒拒绝。
 *
 * 严格边界（任务 F）：
 * - **不运行** `scripts/m01fc-canary.mjs`（旧 canary 按任务书禁止运行）。本脚本
 *   连 `import` 都不碰它，并在运行前后对它的产物做存在性 / 哈希快照，作为
 *   「确实没跑」的证据。
 * - **不改**任何门禁脚本的退出码契约：只**读**退出码。`artifact-gate` 恒以 0 退出
 *   是它的契约（非 0 会让 `failure()` 重新变成「上传的理由」），负对照必须守住这一点。
 * - **只用合成凭据**：`canary-FAKE-…` 是脚本内构造的字面量，不读取、不写出任何
 *   真实环境变量值。所有输出只含布尔、计数、规则名与**变量名**。
 * - 暂存目录一律建在系统临时目录，`finally` 里删除并**断言已不存在**。
 * - 凭据轮换状态保持 `USER_ACTION_UNCONFIRMED`：只有用户能确认，脚本不得声称。
 *
 * 用法：node scripts/m01c3-security-negative-control.mjs
 * 产出：docs/evidence/m01-camera-03/red/security/s01b-negative-control.{json,txt}
 */
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';

import { sanitizePlaywrightReport, scanText, scanValue } from './lib/report-safety.mjs';

const run = promisify(execFile);
const OUT = path.resolve('docs/evidence/m01-camera-03/red/security');
const GATE = 'scripts/m01fc-artifact-gate.mjs';

/** 合成凭据：形态像密钥，但它是**虚构**的，不来自任何环境。 */
const SYNTHETIC = 'canary-FAKE-not-a-real-key-0123456789';
const SYNTHETIC_KEY = 'MEMORIA_SYNTHETIC_TOKEN';

const results = [];
const notes = [];

function record(name, pass, detail) {
  results.push({ name, pass, detail });
  console.log(`[s01b] ${pass ? 'PASS' : 'FAIL'} ${name} —— ${detail}`);
}

async function sha256Of(file) {
  try {
    return createHash('sha256').update(await readFile(file)).digest('hex');
  } catch {
    return null;
  }
}

/** 调一次上传门禁，把「结论」「GITHUB_OUTPUT」「退出码」三件都收回来。 */
async function callGate({ browser, sanitize, scan, manifest }, workspace) {
  const outputFile = path.join(workspace, `gh-output-${results.length}.txt`);
  await writeFile(outputFile, '', 'utf8');
  const args = [GATE, '--browser', browser, '--sanitize', sanitize, '--scan', scan];
  if (manifest) args.push('--manifest', manifest);

  let stdout = '';
  let exitCode = 0;
  try {
    const result = await run(process.execPath, args, {
      cwd: process.cwd(),
      maxBuffer: 8 * 1024 * 1024,
      env: { ...process.env, GITHUB_OUTPUT: outputFile },
    });
    stdout = result.stdout;
    exitCode = 0;
  } catch (error) {
    stdout = error.stdout ?? '';
    exitCode = typeof error.code === 'number' ? error.code : 1;
  }

  const gh = await readFile(outputFile, 'utf8');
  const allow = /(^|\n)allow=(true|false)\n/u.exec(gh)?.[2] ?? null;
  return { stdout: stdout.trim(), exitCode, allow, reason: /结论：[^—]*——\s*(.*)$/mu.exec(stdout)?.[1] ?? null };
}

async function main() {
  await mkdir(OUT, { recursive: true });
  const workspace = await mkdtemp(path.join(os.tmpdir(), 'm01c3-s01b-'));

  // 「确实没跑旧 canary」的快照：跑前 / 跑后必须一致。
  const canaryArtifacts = {
    canaryJson: await sha256Of('docs/evidence/m01-final-closure/canary.json'),
    canaryTmpExists: existsSync('.canary-tmp'),
    canaryScriptSha: await sha256Of('scripts/m01fc-canary.mjs'),
  };

  try {
    // ── 1. 负对照：每种「不安全」都必须被**实际拒绝**，且退出码契约不变。
    const emptyManifest = path.join(workspace, 'empty-manifest.json');
    const stagedManifest = path.join(workspace, 'staged-manifest.json');
    await writeFile(emptyManifest, JSON.stringify({ counts: { staged: 0 } }), 'utf8');
    await writeFile(stagedManifest, JSON.stringify({ counts: { staged: 3 } }), 'utf8');

    const negatives = [
      { label: '浏览器通过（没有上传失败现场的理由）', browser: 'success', sanitize: 'success', scan: 'success', manifest: stagedManifest },
      { label: '清洗未完成', browser: 'failure', sanitize: 'failure', scan: 'success', manifest: stagedManifest },
      { label: '清洗被跳过', browser: 'failure', sanitize: 'skipped', scan: 'success', manifest: stagedManifest },
      { label: '安全扫描失败（失败开放的原始形态）', browser: 'failure', sanitize: 'success', scan: 'failure', manifest: stagedManifest },
      { label: '安全扫描被跳过', browser: 'failure', sanitize: 'success', scan: 'skipped', manifest: stagedManifest },
      { label: '四项齐备但暂存目录为空', browser: 'failure', sanitize: 'success', scan: 'success', manifest: emptyManifest },
      { label: '四项齐备但清单缺失', browser: 'failure', sanitize: 'success', scan: 'success', manifest: '' },
      { label: '信号缺失（全部空）', browser: '', sanitize: '', scan: '', manifest: '' },
    ];

    for (const item of negatives) {
      const outcome = await callGate(item, workspace);
      const pass = outcome.allow === 'false' && outcome.exitCode === 0;
      record(`拒绝上传：${item.label}`, pass, `allow=${outcome.allow} exit=${outcome.exitCode}`);

      // 拒绝的理由不许是空的：空理由等于「拒绝了但说不清为什么」。
      record(`拒绝理由非空：${item.label}`, Boolean(outcome.reason && outcome.reason.length > 0), outcome.reason ?? '(空)');
    }

    // ── 2. 正对照：证明门禁不是恒拒绝（否则上面的「全拒绝」毫无意义）。
    const positive = await callGate(
      { browser: 'failure', sanitize: 'success', scan: 'success', manifest: stagedManifest },
      workspace,
    );
    record('正对照：四项齐备 + staged=3 放行', positive.allow === 'true' && positive.exitCode === 0, `allow=${positive.allow} exit=${positive.exitCode}`);

    // ── 3. 扫描器不瞎：合成凭据必须被检出（负对照的另一半）。
    const bulkEnv = Object.fromEntries(
      Array.from({ length: 12 }, (_, index) => [`SYNTHETIC_VAR_${index}`, `value-${index}`]),
    );
    const dirtyReport = {
      config: { env: { ...bulkEnv, [SYNTHETIC_KEY]: SYNTHETIC } },
      suites: [
        {
          title: 'synthetic',
          specs: [
            {
              title: 'synthetic failure',
              tests: [
                {
                  results: [
                    {
                      status: 'failed',
                      error: { message: `请求失败：Authorization: Bearer ${SYNTHETIC}` },
                      steps: [{ title: 'log', error: { message: `${SYNTHETIC_KEY}=${SYNTHETIC}` } }],
                    },
                  ],
                },
              ],
            },
          ],
        },
      ],
    };

    const dirtyHits = scanValue(dirtyReport);
    record('扫描器能检出合成凭据（结构扫描）', dirtyHits.length > 0, `命中 ${dirtyHits.length} 处：${[...new Set(dirtyHits.map((hit) => hit.rule ?? hit.name ?? 'rule'))].join(',')}`);

    const dirtyTextHits = scanText(JSON.stringify(dirtyReport, null, 2), 'synthetic.json');
    record('扫描器能检出合成凭据（文本扫描）', dirtyTextHits.length > 0, `命中 ${dirtyTextHits.length} 处：${[...new Set(dirtyTextHits.map((hit) => hit.rule))].join(',')}`);

    // ── 4. 清洗的**真实契约**：结构白名单，不是内容脱敏器。
    //
    // 这里最初写成「清洗后不含凭据字面量」，实测是**错的**——`sanitizePlaywrightReport`
    // 用 `pick(...ALLOW)` 只削结构（config.env 整块消失），从不改写字符串内容；
    // `redactText` 只被 `collectRedactionTally` 用来**统计**，不写回。
    // 于是「凭据出现在断言文案里」这一情形必然穿过去，必须由下游 scan + gate 兜住。
    // 断言据此改为验证真实契约，并额外验证 fail-closed 闭环。
    const { report: cleanReport, removedPaths, redactions } = sanitizePlaywrightReport(dirtyReport);
    const serialized = JSON.stringify(cleanReport, null, 2);

    // 注意：`scanText` 的「批量环境」判据逐行匹配 `  KEY: "value"`，
    // 必须先 pretty-print，否则单行 JSON 一律不中（实测过）。
    const rawBulkHits = scanText(JSON.stringify(dirtyReport, null, 2), 'raw.json').filter((hit) => hit.rule === 'env-block:bulk');
    const cleanBulkHits = scanText(serialized, 'clean.json').filter((hit) => hit.rule === 'env-block:bulk');
    record(
      '清洗剥掉整块 config.env（env-block:bulk 归零）',
      rawBulkHits.length > 0 && cleanBulkHits.length === 0,
      `清洗前 ${rawBulkHits.length} → 清洗后 ${cleanBulkHits.length}；removedPaths=${removedPaths.length}`,
    );

    const cleanHits = scanText(serialized, 'clean.json');
    const contentHits = cleanHits.filter((hit) => hit.rule !== 'env-block:bulk');
    record(
      '清洗器不做内容脱敏（凭据留在文案里，属既有设计）',
      serialized.includes(SYNTHETIC) && contentHits.length > 0,
      `复扫仍命中 ${contentHits.length} 处：${[...new Set(contentHits.map((hit) => hit.rule))].join(',')}；redactions 统计=${redactions.length}`,
    );

    // 闭环：真实复扫结果驱动门禁 ⇒ 扫描失败必须拒绝上传（fail-closed）。
    const failClosed = await callGate(
      {
        browser: 'failure',
        sanitize: 'success',
        scan: cleanHits.length > 0 ? 'failure' : 'success',
        manifest: stagedManifest,
      },
      workspace,
    );
    record(
      'fail-closed 闭环：复扫命中 ⇒ 门禁拒绝上传',
      failClosed.allow === 'false' && failClosed.exitCode === 0,
      `allow=${failClosed.allow} exit=${failClosed.exitCode}；${failClosed.reason ?? ''}`,
    );

    // 对照：内容确实干净时，复扫零命中且门禁放行（否则上一项可能只是「恒拒绝」）。
    //
    // 不能靠「把合成串换成 [REDACTED]」来造干净夹具：`Authorization:` /
    // `*_TOKEN=` 这些**字段名本身就是判据**，值换了照样命中（实测踩过）。
    // 干净夹具必须连字段名一起去掉。
    const cleanFixture = {
      config: { env: { VITE_MODE: 'test' } },
      suites: [
        {
          title: 'synthetic',
          specs: [
            {
              title: 'clean failure',
              tests: [{ results: [{ status: 'failed', error: { message: '等待超时 30000ms' } }] }],
            },
          ],
        },
      ],
    };
    const scrubbed = sanitizePlaywrightReport(cleanFixture).report;
    const scrubbedHits = scanText(JSON.stringify(scrubbed, null, 2), 'scrubbed.json');
    const cleanGate = await callGate(
      {
        browser: 'failure',
        sanitize: 'success',
        scan: scrubbedHits.length > 0 ? 'failure' : 'success',
        manifest: stagedManifest,
      },
      workspace,
    );
    record(
      '对照：内容干净 ⇒ 复扫零命中且门禁放行',
      scrubbedHits.length === 0 && cleanGate.allow === 'true',
      `命中 ${scrubbedHits.length}；allow=${cleanGate.allow}`,
    );

    const staging = path.join(workspace, 'stage');
    await mkdir(staging, { recursive: true });
    const stagedFile = path.join(staging, 'report.sanitized.json');
    await writeFile(stagedFile, `${serialized}\n`, 'utf8');
    const stagedSize = (await stat(stagedFile)).size;
    record('暂存产物已落盘', stagedSize > 0, `${stagedFile} (${stagedSize} 字节)`);

    await rm(staging, { recursive: true, force: true });
    record('暂存目录清理后不存在', !existsSync(staging), staging);

    // ── 5. 仓库级缺口：`.canary-tmp` 未被忽略（S-04 未实施）。
    let ignored = null;
    try {
      const { stdout } = await run('git', ['check-ignore', '.canary-tmp'], { cwd: process.cwd() });
      ignored = stdout.trim();
    } catch {
      // `git check-ignore` 无输出时以 1 退出——这正是「没被忽略」。
      ignored = '';
    }
    record('`.canary-tmp` 已被 .gitignore 覆盖', Boolean(ignored), ignored || '(空：未被忽略，S-04 未实施)');
    notes.push('`.canary-tmp` 未被忽略 ⇒ 旧 canary 若清理失败，残留会被 `git add -A` 带进提交（S01 的复现路径）。这是 S01-B 的待办，不是本轮可关闭项。');
  } finally {
    await rm(workspace, { recursive: true, force: true });
  }

  // 「确实没跑旧 canary」：产物与脚本哈希在跑前 / 跑后必须完全一致。
  const after = {
    canaryJson: await sha256Of('docs/evidence/m01-final-closure/canary.json'),
    canaryTmpExists: existsSync('.canary-tmp'),
    canaryScriptSha: await sha256Of('scripts/m01fc-canary.mjs'),
  };
  const untouched =
    after.canaryJson === canaryArtifacts.canaryJson &&
    after.canaryTmpExists === canaryArtifacts.canaryTmpExists &&
    after.canaryScriptSha === canaryArtifacts.canaryScriptSha;
  record('未运行旧 canary（产物与脚本哈希不变）', untouched, JSON.stringify(after));

  const passed = results.filter((item) => item.pass).length;
  const payload = {
    task: 'S01-B 安全负对照（M01-CAMERA-03 RED 阶段）',
    generatedAt: new Date().toISOString(),
    head: (await run('git', ['rev-parse', 'HEAD'], { cwd: process.cwd() })).stdout.trim(),
    syntheticTokenShape: { varName: SYNTHETIC_KEY, shape: 'canary-FAKE-…（虚构，长度 ' + SYNTHETIC.length + '）' },
    rotationStatus: 'USER_ACTION_UNCONFIRMED',
    oldCanaryExecuted: false,
    exitCodeContract: 'artifact-gate 恒以 0 退出；负对照只读退出码，未改动契约',
    canaryArtifacts,
    totals: { checks: results.length, passed, failed: results.length - passed },
    results,
    notes,
  };

  await writeFile(path.join(OUT, 's01b-negative-control.json'), `${JSON.stringify(payload, null, 2)}\n`, 'utf8');
  const lines = [
    '# S01-B 安全负对照',
    '',
    `- 检查项：${payload.totals.checks}，通过 ${payload.totals.passed}，失败 ${payload.totals.failed}`,
    `- 旧 canary 是否运行：**否**（产物与脚本哈希跑前/跑后一致）`,
    `- 凭据轮换：${payload.rotationStatus}`,
    '',
    '| 检查项 | 结果 | 证据 |',
    '| --- | --- | --- |',
    ...results.map((item) => `| ${item.name} | ${item.pass ? '通过' : '**失败**'} | ${String(item.detail).replace(/\|/gu, '\\|')} |`),
    '',
    ...notes.map((note) => `> ${note}`),
  ];
  await writeFile(path.join(OUT, 's01b-negative-control.md'), `${lines.join('\n')}\n`, 'utf8');

  console.log(`[s01b] 合计 ${payload.totals.checks} 项，通过 ${payload.totals.passed}，失败 ${payload.totals.failed}`);
  if (payload.totals.failed > 0) process.exitCode = 1;
}

await main();
