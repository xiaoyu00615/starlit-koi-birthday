import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { describe, expect, it } from 'vitest';

import {
  MAX_UPLOAD_BYTES,
  STAGE_MANIFEST_NAME,
  classifyArtifact,
  decideUpload,
} from '../../scripts/lib/artifact-policy.mjs';

/**
 * A3：Artifact 上传门禁的负对照。
 *
 * 事故形状：`if: failure()` 是**失败开放**的——安全扫描失败也会让 `failure()`
 * 成立，于是扫描器刚判定不安全的那批文件被原样上传。修法不是换个 `if`
 * 表达式，而是把上传变成 `decideUpload()` 的显式结论。
 *
 * 这一组全部可执行：决策矩阵走纯函数，端到端走真 CLI 进程（真读写文件、
 * 真退出码），不是「YAML 里有没有某个字符串」。
 */

const REPO_ROOT = process.cwd();
const CANARY_VALUE = 'canary-FAKE-not-a-real-key-0123456789';
const CANARY_KEY = 'MEMORIA_CANARY_TOKEN';

// 工作流当文本读：只用来守「别再退回失败开放」。
// 行为本身的验证在下面的 CLI 用例里（真进程、真文件、真退出码）。
const ciWorkflow = readFileSync(path.join(REPO_ROOT, '.github/workflows/ci.yml'), 'utf8');

const packageCli = path.join(REPO_ROOT, 'scripts/m01fc-package-evidence.mjs');
const checkCli = path.join(REPO_ROOT, 'scripts/m01fc-check-evidence.mjs');
const gateCli = path.join(REPO_ROOT, 'scripts/m01fc-artifact-gate.mjs');

function run(script: string, args: string[], env: Record<string, string> = {}) {
  return spawnSync(process.execPath, [script, ...args], {
    cwd: REPO_ROOT,
    encoding: 'utf8',
    env: { ...process.env, ...env },
  });
}

/** 一台「机器的环境」：数量必须超过 `ENV_BULK_THRESHOLD`，否则测不到整份环境这件事。 */
function machineEnv(extra: Record<string, string> = {}) {
  return {
    ...Object.fromEntries(
      Array.from({ length: 12 }, (_, index) => [`MACHINE_VAR_${index}`, `value-${index}`]),
    ),
    ...extra,
  };
}

describe('A 阶段：产物分类白名单', () => {
  it('文本与结构化报告可上传', () => {
    expect(classifyArtifact('test-results/.last-run.json', 120).uploadable).toBe(true);
    expect(classifyArtifact('playwright-report/index.json', 4096).category).toBe('sanitized-json');
    expect(classifyArtifact('test-results/run.txt', 200).category).toBe('text');
    expect(classifyArtifact('logs/trace.log', 200).uploadable).toBe(true);
  });

  it('图片 / 视频 / trace 压缩包一律不可上传，并给出理由', () => {
    for (const file of ['a/shot.png', 'a/clip.webm', 'a/trace.zip']) {
      const result = classifyArtifact(file, 1024);
      expect(result.uploadable, file).toBe(false);
      expect(result.reason.length, file).toBeGreaterThan(0);
    }
    expect(classifyArtifact('a/trace.zip', 1024).category).toBe('archive');
  });

  it('超大文件按体积先判，不靠扩展名放行', () => {
    const huge = classifyArtifact('playwright-report/huge.json', MAX_UPLOAD_BYTES + 1);
    expect(huge.category).toBe('oversize');
    expect(huge.uploadable).toBe(false);
  });

  it('不在白名单的扩展名默认拒绝', () => {
    expect(classifyArtifact('a/binary.bin', 10).uploadable).toBe(false);
    expect(classifyArtifact('a/noext', 10).category).toBe('unknown');
  });
});

describe('A 阶段：上传决策矩阵（四项信号）', () => {
  const allow = { browser: 'failure', sanitize: 'success', scan: 'success', staged: 3 };

  it('浏览器失败 + 清洗成功 + 扫描成功 + 有已审产物 → 允许', () => {
    const decision = decideUpload(allow);
    expect(decision.allow).toBe(true);
    expect(decision.reason).toContain('3');
  });

  it('扫描失败 → 禁止（这就是旧 `if: failure()` 的漏洞）', () => {
    expect(decideUpload({ ...allow, scan: 'failure' }).allow).toBe(false);
  });

  it('扫描被跳过 → 禁止（跳过不是通过）', () => {
    expect(decideUpload({ ...allow, scan: 'skipped' }).allow).toBe(false);
  });

  it('清洗失败 → 禁止', () => {
    expect(decideUpload({ ...allow, sanitize: 'failure' }).allow).toBe(false);
  });

  it('清洗被跳过 → 禁止', () => {
    expect(decideUpload({ ...allow, sanitize: 'skipped' }).allow).toBe(false);
  });

  it('没有已审产物 → 禁止（不产生空 artifact）', () => {
    expect(decideUpload({ ...allow, staged: 0 }).allow).toBe(false);
    expect(decideUpload({ ...allow, staged: Number.NaN }).allow).toBe(false);
  });

  it('测试通过 → 不上传失败报告', () => {
    const decision = decideUpload({ ...allow, browser: 'success' });
    expect(decision.allow).toBe(false);
    expect(decision.reason).toContain('通过');
  });

  it('取消 / 跳过不算失败，同样禁止', () => {
    expect(decideUpload({ ...allow, browser: 'cancelled' }).allow).toBe(false);
    expect(decideUpload({ ...allow, browser: 'skipped' }).allow).toBe(false);
  });

  it('信号缺失（空串）按最保守处理', () => {
    expect(decideUpload({}).allow).toBe(false);
    expect(decideUpload({ browser: 'failure' }).allow).toBe(false);
  });
});

describe('A 阶段：打包 CLI 端到端（真进程、真文件）', () => {
  it('清洗后上传目录里不含 canary，压缩包与图片不混入', () => {
    const root = mkdtempSync(path.join(tmpdir(), 'memoria-pkg-'));
    const reportDir = path.join(root, 'playwright-report');
    mkdirSync(reportDir, { recursive: true });

    // 真实事故形状：JSON 报告里带着整份 config.webServer.env。
    const report = {
      config: {
        testDir: 'tests/e2e',
        webServer: {
          command: 'npm run dev',
          url: 'http://127.0.0.1:4173',
          env: machineEnv({ [CANARY_KEY]: CANARY_VALUE }),
        },
      },
      suites: [],
      stats: { expected: 0, unexpected: 1, flaky: 0, skipped: 0 },
    };
    writeFileSync(path.join(reportDir, 'report.json'), JSON.stringify(report), 'utf8');
    writeFileSync(path.join(reportDir, 'trace.zip'), 'PK\u0003\u0004fake-trace', 'utf8');
    writeFileSync(path.join(reportDir, 'shot.png'), 'fakepng', 'utf8');
    writeFileSync(path.join(reportDir, 'clip.webm'), 'fakewebm', 'utf8');
    writeFileSync(path.join(reportDir, 'notes.txt'), '纯文本诊断，无凭据。\n', 'utf8');

    const out = path.join(root, 'staging');
    const result = run(packageCli, ['--out', out, '--source', reportDir]);

    expect(result.status, `${result.stdout}\n${result.stderr}`).toBe(0);

    const manifest = JSON.parse(readFileSync(path.join(out, STAGE_MANIFEST_NAME), 'utf8'));
    expect(manifest.counts.staged).toBe(2); // report.json + notes.txt
    expect(manifest.categories.archive).toBe(1);
    expect(manifest.categories.image).toBe(1);
    expect(manifest.categories.video).toBe(1);
    expect(manifest.policy.excludedCategories).toContain('archive');

    // 关键断言：暂存目录里没有任何未审二进制，且 canary 与整份环境都不见了。
    expect(existsSync(path.join(out, 'playwright-report/trace.zip'))).toBe(false);
    expect(existsSync(path.join(out, 'playwright-report/shot.png'))).toBe(false);

    const stagedReport = readFileSync(path.join(out, 'playwright-report/report.json'), 'utf8');
    expect(stagedReport).not.toContain(CANARY_VALUE);
    expect(stagedReport).not.toContain('MACHINE_VAR_0');

    // `webServer` 本身保留（它只是「有 dev server」这件事），但 `env` 必须被剥掉。
    const staged = JSON.parse(stagedReport) as {
      config?: { webServer?: { env?: unknown; url?: string } };
    };
    expect(staged.config?.webServer?.env).toBeUndefined();
    expect(staged.config?.webServer?.url).toBe('http://127.0.0.1:4173');
    // 失败信息要留住：清洗不能把「哪条用例挂了」也洗掉。
    expect(stagedReport).toContain('unexpected');
  });

  it('文本诊断里出现凭据字段 → 拒绝打包并以退出码 1 结束', () => {
    const root = mkdtempSync(path.join(tmpdir(), 'memoria-pkg-bad-'));
    const reportDir = path.join(root, 'playwright-report');
    mkdirSync(reportDir, { recursive: true });
    writeFileSync(
      path.join(reportDir, 'env-dump.txt'),
      `  ${CANARY_KEY}=${CANARY_VALUE}\n`,
      'utf8',
    );

    const out = path.join(root, 'staging');
    const result = run(packageCli, ['--out', out, '--source', reportDir]);

    expect(result.status).toBe(1);
    expect(result.stderr).toContain('env-dump.txt');
    // 命中文件不得进入暂存目录。
    expect(existsSync(path.join(out, 'playwright-report/env-dump.txt'))).toBe(false);

    const manifest = JSON.parse(readFileSync(path.join(out, STAGE_MANIFEST_NAME), 'utf8'));
    expect(manifest.counts.staged).toBe(0);
    expect(manifest.blocked.length).toBeGreaterThan(0);
  });

  it('源目录不存在时按「没有产物」处理，不伪造成功上传', () => {
    const root = mkdtempSync(path.join(tmpdir(), 'memoria-pkg-empty-'));
    const out = path.join(root, 'staging');
    const result = run(packageCli, ['--out', out, '--source', path.join(root, 'nope')]);

    expect(result.status).toBe(0);
    const manifest = JSON.parse(readFileSync(path.join(out, STAGE_MANIFEST_NAME), 'utf8'));
    expect(manifest.counts.staged).toBe(0);
    expect(manifest.missingSources.length).toBe(1);
  });
});

describe('A 阶段：扫描器「零文件」语义', () => {
  it('根路径不存在 → 退出码 1，而不是「扫描 0 个然后通过」', () => {
    const root = mkdtempSync(path.join(tmpdir(), 'memoria-scan-missing-'));
    const result = run(checkCli, [path.join(root, 'does-not-exist')]);

    expect(result.status).toBe(1);
    expect(result.stderr).toContain('missing-or-unreadable');
    expect(result.stdout).not.toContain('证据安全检查通过');
  });

  it('目录为空 → 退出码 1', () => {
    const root = mkdtempSync(path.join(tmpdir(), 'memoria-scan-empty-'));
    const result = run(checkCli, [root]);

    expect(result.status).toBe(1);
    expect(result.stderr).toContain('0 个文本文件');
  });

  it('只有二进制 → 退出码 1（没审到文本不能算通过）', () => {
    const root = mkdtempSync(path.join(tmpdir(), 'memoria-scan-binary-'));
    writeFileSync(path.join(root, 'shot.png'), 'fakepng', 'utf8');
    const result = run(checkCli, [root]);

    expect(result.status).toBe(1);
    expect(result.stderr).toContain('0 个文本文件');
  });

  it('干净的文本目录 → 退出码 0', () => {
    const root = mkdtempSync(path.join(tmpdir(), 'memoria-scan-ok-'));
    writeFileSync(path.join(root, 'ok.txt'), '没有凭据，也没有密钥形态。\n', 'utf8');
    const result = run(checkCli, [root]);

    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toContain('证据安全检查通过');
  });
});

describe('A 阶段：门禁 CLI 写入 GitHub 输出', () => {
  it('允许时写 allow=true，拒绝时写 allow=false', () => {
    const root = mkdtempSync(path.join(tmpdir(), 'memoria-gate-'));
    const manifestPath = path.join(root, STAGE_MANIFEST_NAME);
    writeFileSync(manifestPath, JSON.stringify({ counts: { staged: 2 } }), 'utf8');

    const allowedOut = path.join(root, 'out-allow.txt');
    const allowed = run(
      gateCli,
      [
        '--browser',
        'failure',
        '--sanitize',
        'success',
        '--scan',
        'success',
        '--manifest',
        manifestPath,
      ],
      { GITHUB_OUTPUT: allowedOut },
    );
    // 门禁本身必须 0 退出：它一旦非 0，`failure()` 又成了上传的理由。
    expect(allowed.status, allowed.stderr).toBe(0);
    expect(readFileSync(allowedOut, 'utf8')).toContain('allow=true');

    const deniedOut = path.join(root, 'out-deny.txt');
    run(
      gateCli,
      [
        '--browser',
        'failure',
        '--sanitize',
        'success',
        '--scan',
        'failure',
        '--manifest',
        manifestPath,
      ],
      { GITHUB_OUTPUT: deniedOut },
    );
    expect(readFileSync(deniedOut, 'utf8')).toContain('allow=false');
  });

  it('清单缺失 → staged=0 → 拒绝', () => {
    const root = mkdtempSync(path.join(tmpdir(), 'memoria-gate-nomanifest-'));
    const out = path.join(root, 'out.txt');
    run(
      gateCli,
      ['--browser', 'failure', '--sanitize', 'success', '--scan', 'success', '--manifest', path.join(root, 'nope.json')],
      { GITHUB_OUTPUT: out },
    );
    expect(readFileSync(out, 'utf8')).toContain('allow=false');
    expect(readFileSync(out, 'utf8')).toContain('staged=0');
  });
});

describe('A 阶段：工作流结构守门', () => {
  it('上传步骤不再使用 `if: failure()`，且受门禁输出约束', () => {
    const uploadBlock = ciWorkflow.slice(ciWorkflow.indexOf('上传失败报告'));
    expect(uploadBlock).not.toContain('if: failure()');
    expect(uploadBlock).toContain("steps.gate.outputs.allow == 'true'");
    expect(uploadBlock).toContain('if-no-files-found: error');
  });

  it('不存在 continue-on-error 掩盖安全失败', () => {
    expect(ciWorkflow).not.toContain('continue-on-error');
  });

  it('上传目录是暂存目录，不是原始报告目录', () => {
    const uploadBlock = ciWorkflow.slice(ciWorkflow.indexOf('上传失败报告'));
    expect(uploadBlock).toContain('path: artifacts/evidence/');
    expect(uploadBlock).not.toContain('path: playwright-report/');
  });
});
