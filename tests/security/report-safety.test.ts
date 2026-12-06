import { describe, expect, it } from 'vitest';

// `?raw` 把配置文件当**文本**读进来，既不编译也不执行：`playwright.config.ts`
// 归 tsconfig.node.json 管（`types: ["node"]`），把它当模块 import 会把 Node 全局
// 塞进浏览器侧的 program，反而污染 `src` 的类型环境。
import configText from '../../playwright.config.ts?raw';

import {
  ENV_BULK_THRESHOLD,
  redactText,
  sanitizePlaywrightReport,
  scanText,
  scanValue,
} from '../../scripts/lib/report-safety.mjs';

/**
 * S01-C：证据安全 canary 红测试。
 *
 * 为什么要有这一组：M01-R1.3 的提交曾被 GitHub Push Protection 拦下——Playwright
 * 的 JSON reporter 把**整份 config** 写进报告，而 `playwright.config.ts` 当时在
 * `webServer.env` 里展开了 `process.env`，于是整机环境变量（含真实 API Key）
 * 跟着报告落盘。
 *
 * 这一组的断言全部围绕一个虚构的 canary：**旧输出路径必须被抓到，新输出路径必须干净**。
 * 测试里不出现任何真实密钥，只有 `canary-…` 前缀的假值。
 */

const CANARY_VALUE = 'canary-FAKE-not-a-real-key-0123456789';
const CANARY_KEY = 'MEMORIA_CANARY_TOKEN';

/**
 * 修复前的 config 形状：`env: { ...process.env, VITE_JOURNEY_SEED }`。
 *
 * 用 14 个变量模拟真实机器的 process.env 规模——真实事故里泄漏了 297 个。
 * 数量必须超过 `ENV_BULK_THRESHOLD`，否则测的就不是「整份环境」这件事。
 */
function legacyConfig(extraEnv: Record<string, string> = {}) {
  const machineEnv = Object.fromEntries(
    Array.from({ length: 12 }, (_, index) => [`MACHINE_VAR_${index}`, `value-${index}`]),
  );

  return {
    configFile: '/repo/playwright.config.ts',
    rootDir: '/repo',
    timeout: 60_000,
    webServer: {
      command: 'npm run dev',
      url: 'http://127.0.0.1:4173',
      reuseExistingServer: true,
      timeout: 120_000,
      env: {
        ...machineEnv,
        ...extraEnv,
        [CANARY_KEY]: CANARY_VALUE,
        VITE_JOURNEY_SEED: '20260421',
      },
    },
  };
}

/** 修复后的 config 形状：只写显式白名单。 */
function currentConfig() {
  return {
    configFile: '/repo/playwright.config.ts',
    rootDir: '/repo',
    timeout: 60_000,
    webServer: {
      command: 'npm run dev',
      url: 'http://127.0.0.1:4173',
      reuseExistingServer: true,
      timeout: 120_000,
      env: { VITE_JOURNEY_SEED: '20260421' },
    },
  };
}

/**
 * 取数组第 n 项并断言存在。
 * `noUncheckedIndexedAccess` 下 `[0]` 的类型是 `T | undefined`，直接点属性过不了类型检查；
 * 这里用显式断言代替满篇 `!`，缺项时失败信息也更好读。
 */
function node(value: unknown, index: number): Record<string, unknown> {
  const list = value as Array<Record<string, unknown>> | undefined;
  const item = list?.[index];
  if (!item) throw new Error(`期望第 ${index} 项存在，实际缺失`);
  return item;
}

function reportShell(config: unknown, overrides: Record<string, unknown> = {}) {  return {
    config,
    suites: [],
    errors: [],
    stats: { startTime: '2026-12-06T00:00:00.000Z', duration: 1234, expected: 1, skipped: 0, unexpected: 0, flaky: 0 },
    ...overrides,
  };
}

describe('canary：旧输出路径泄露，新输出路径干净', () => {
  it('旧路径（展开 process.env）里 canary 能被扫出来', () => {
    const raw = reportShell(legacyConfig());

    const findings = scanText(JSON.stringify(raw, null, 2), 'legacy-report.json');

    expect(findings.length).toBeGreaterThan(0);
    // 结构扫描还要认出「这是一整份环境」与「有凭据字段」，光靠值形态不够。
    const structural = scanValue(raw, '$');
    expect(structural.some((item) => item.rule === 'env-block:bulk')).toBe(true);
  });

  it('新路径（显式白名单）里 canary 不会被扫出来', () => {
    const raw = reportShell(currentConfig());

    expect(scanText(JSON.stringify(raw, null, 2), 'current-report.json')).toEqual([]);
    expect(scanValue(raw, '$')).toEqual([]);
  });

  it('仓库里真实的 playwright.config.ts 不再展开 process.env', () => {
    // 真正「用真实 config 生成报告、确认没有 canary」的端到端证明在
    // `scripts/m01fc-canary.mjs` 里跑（Playwright `--list --reporter=json`）。
    const config = configText;

    // 只看**可执行代码**：这个文件里恰好有注释在解释「为什么不能展开 process.env」，
    // 直接对全文断言会把解释当违规。
    const code = config
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .split('\n')
      .filter((line) => !/^\s*(\/\/|\*)/.test(line))
      .join('\n');

    // 只禁「展开整份环境」，不禁单变量读取（`forbidOnly: Boolean(process.env.CI)`
    // 这类用法是无害的，而且本来就在配置里）。
    expect(code).not.toContain('...process.env');
    expect(code).not.toContain('...(process.env');

    const envBlock = /env:\s*\{([\s\S]*?)\}/.exec(config);
    expect(envBlock?.[1]).toBeDefined();
    const keys = [...(envBlock?.[1] ?? '').matchAll(/([A-Za-z_][A-Za-z0-9_]*)\s*:/g)].map(
      (match) => match[1],
    );
    expect(keys).toEqual(['VITE_JOURNEY_SEED']);
  });
});

describe('清洗后的报告仍然可验收', () => {
  it('正常报告：测试名、状态、耗时、统计全部保留', () => {
    const raw = reportShell(currentConfig(), {
      suites: [
        {
          title: 'journey.spec.ts',
          file: 'tests/e2e/journey.spec.ts',
          line: 1,
          column: 1,
          specs: [
            {
              title: '第一跳就能暂停',
              ok: true,
              tests: [
                {
                  title: '第一跳就能暂停',
                  projectName: 'chromium',
                  expectedStatus: 'passed',
                  status: 'expected',
                  results: [{ status: 'passed', duration: 1201, retry: 0 }],
                },
              ],
            },
          ],
        },
      ],
    });

    const { report } = sanitizePlaywrightReport(raw);
    const suite = node(report.suites, 0);
    const spec = node(suite.specs, 0);
    const test = node(spec.tests, 0);
    const result = node(test.results, 0);

    expect(suite.title).toBe('journey.spec.ts');
    expect(spec.title).toBe('第一跳就能暂停');
    expect(spec.ok).toBe(true);
    expect(test.projectName).toBe('chromium');
    expect(result.duration).toBe(1201);
    expect((report.stats as Record<string, unknown>).expected).toBe(1);
  });

  it('失败报告：断言文案与错误位置保留，但 config 里的环境被剥掉', () => {
    const raw = reportShell(legacyConfig(), {
      suites: [
        {
          title: 'journey.spec.ts',
          specs: [
            {
              title: '首跳暂停',
              ok: false,
              tests: [
                {
                  title: '首跳暂停',
                  projectName: 'chromium',
                  status: 'unexpected',
                  results: [
                    {
                      status: 'failed',
                      duration: 900,
                      error: {
                        message: 'expect(resumeToReveal).toBeGreaterThan(1050) // 741.2',
                        stack: 'at tests/e2e/journey-controls.spec.ts:1234:5',
                        location: { file: 'tests/e2e/journey-controls.spec.ts', line: 1234, column: 5 },
                        snippet: 'this field is not whitelisted',
                      },
                    },
                  ],
                },
              ],
            },
          ],
        },
      ],
    });

    const { report, removedPaths } = sanitizePlaywrightReport(raw);
    const text = JSON.stringify(report);

    expect(text).toContain('toBeGreaterThan(1050)');
    expect(text).toContain('journey-controls.spec.ts:1234');
    expect(text).not.toContain(CANARY_VALUE);
    expect(report).not.toHaveProperty('config.webServer.env');
    expect(removedPaths).toContain('$.config.webServer.env');
  });

  it('嵌套 JSON：深层 results → steps → error 也要过白名单', () => {
    const raw = reportShell(currentConfig(), {
      suites: [
        {
          title: 'outer',
          suites: [
            {
              title: 'inner',
              specs: [
                {
                  title: 'deep',
                  tests: [
                    {
                      title: 'deep',
                      results: [
                        {
                          status: 'failed',
                          duration: 10,
                          steps: [{ title: '等待暂停按钮', duration: 5, error: { message: 'timeout 30000ms' } }],
                          attachments: [{ name: 'trace', path: '/repo/test-results/trace.zip' }],
                        },
                      ],
                    },
                  ],
                },
              ],
            },
          ],
        },
      ],
    });

    const { report } = sanitizePlaywrightReport(raw);
    const text = JSON.stringify(report);

    expect(text).toContain('等待暂停按钮');
    expect(text).toContain('timeout 30000ms');
    // attachments 可能带 trace 路径与其它元数据，白名单外的字段一律不保留。
    expect(text).not.toContain('trace.zip');
  });

  it('CI 可上传证据：清洗结果不含任何未白名单字段，且体积可控', () => {
    const raw = reportShell(legacyConfig({ PATH: '/usr/bin:/bin', HOME: '/home/runner' }), {
      suites: [{ title: 's', specs: [] }],
    });

    const { report, removedPaths } = sanitizePlaywrightReport(raw);
    const serialized = JSON.stringify(report);

    expect(serialized).not.toContain(CANARY_VALUE);
    expect(serialized).not.toContain('/usr/bin');
    expect(serialized.length).toBeLessThan(JSON.stringify(raw).length);
    expect(removedPaths).toContain('$.config.rootDir');
  });

  it('清洗是幂等的：洗过再洗不会有新变化', () => {
    const raw = reportShell(legacyConfig(), {
      suites: [{ title: 's', specs: [{ title: 'a', ok: true, tests: [] }] }],
    });

    const once = sanitizePlaywrightReport(raw).report;
    const twice = sanitizePlaywrightReport(once).report;

    expect(twice).toEqual(once);
  });
});

describe('错误日志与文本证据', () => {
  it('日志里的 canary 会被检出，且判定不含原文', () => {
    // 真实 webServer 日志的形态：`  KEY=value`，值本身未必长得像密钥。
    const log = [
      'Starting webServer process npm run dev...',
      `  ${CANARY_KEY}=${CANARY_VALUE}`,
      'WebServer available at http://127.0.0.1:4173',
    ].join('\n');

    const findings = scanText(log, 'webServer.log');

    expect(findings.length).toBeGreaterThan(0);
    // 命中记录只允许有位置与规则名——不能把值回显出来。
    expect(JSON.stringify(findings)).not.toContain(CANARY_VALUE);
  });

  it('授权头与 Cookie 字段一律判失败', () => {
    const text = ['Authorization: Bearer abcdefghijklmnopqrstuvwxyz012345', 'Cookie: sid=deadbeef'].join('\n');

    const rules = scanText(text, 'headers.log').map((item) => item.rule);

    expect(rules).toContain('auth-header');
    expect(rules).toContain('bearer');
  });

  it('显式白名单（少量变量）不误报，整份环境才报', () => {
    const small = `{\n  "env": {\n    "VITE_JOURNEY_SEED": "20260421"\n  }\n}`;
    expect(scanText(small, 'small.json')).toEqual([]);

    const bulk = {
      env: Object.fromEntries(
        Array.from({ length: ENV_BULK_THRESHOLD + 2 }, (_, index) => [`VAR_${index}`, 'x']),
      ),
    };
    expect(scanValue(bulk, '$').map((item) => item.rule)).toContain('env-block:bulk');
  });

  it('凭据字段名判失败（即便值看起来普通）', () => {
    expect(scanValue({ authorization: 'x' }, '$').map((item) => item.rule)).toContain('credential-field');
    expect(scanValue({ clientSecret: 'x' }, '$').map((item) => item.rule)).toContain('credential-field');
  });
});

describe('redactText', () => {
  it('只替换密钥形态，不动普通文案', () => {
    const normal = '抵达 encounter，进度 01 / 07，耗时 1220ms';
    expect(redactText(normal)).toEqual({ text: normal, hits: [] });

    const { text, hits } = redactText('key=sk-abcdefghijklmnopqrstuvwxyz012345');
    expect(text).toBe('key=[REDACTED:sk-key]');
    expect(hits).toEqual([{ rule: 'sk-key', count: 1 }]);
  });

  it('URL 内嵌的账号密码会被脱敏', () => {
    const { text } = redactText('https://user:supersecret@example.com/repo.git');
    expect(text).toContain('[REDACTED:url-credential]');
    expect(text).not.toContain('supersecret');
  });
});
