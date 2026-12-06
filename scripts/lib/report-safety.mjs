/**
 * 证据安全序列化：把测试报告变成「可以进仓库、可以上传 CI artifact」的形状。
 *
 * 背景（M01-FINAL-CLOSURE / S01）：Playwright 的 JSON reporter 会把**解析后的整份
 * config** 写进报告，其中 `config.webServer.env` 是原样保留的。此前
 * `playwright.config.ts` 里有一行 `...(process.env as Record<string, string>)`，
 * 于是整机环境变量（含真实 API Key）跟着报告落盘，被 GitHub Push Protection 拦下。
 *
 * 这里的原则是**白名单 + 逐字符串脱敏**，不是黑名单删字段：
 *   1. 只保留验收真正需要的字段（测试名、状态、耗时、断言失败原因、时间线）。
 *   2. `env` / 授权头 / Cookie / Token / 密码这类字段名一律不进输出。
 *   3. 保留下来的字符串仍要过一遍密钥形态扫描，命中就替换成 `[REDACTED:<规则>]`。
 *   4. 默认不保留进程环境，也不保留未处理的 config 对象。
 *
 * 这个模块同时被三处使用：
 *   - `scripts/m01fc-sanitize-report.mjs`（CLI：把报告洗成安全版本）
 *   - `scripts/m01fc-check-evidence.mjs`（CLI：入库前门禁）
 *   - `tests/security/report-safety.test.ts`（canary 红测试）
 */

/** 一旦出现就说明「整份环境被复制进来了」的字段名。 */
export const ENV_LIKE_KEYS = ['env', 'environment', 'envvars', 'env_vars'];

/**
 * 「整份环境」的条目阈值。
 *
 * 显式白名单通常只有 1–3 个变量（本例只有 `VITE_JOURNEY_SEED`）；
 * 把 `process.env` 摊开会立刻跑到几十上百个。取 8 是为了容忍「多传几个测试开关」，
 * 同时不给整份复制留活口。
 */
export const ENV_BULK_THRESHOLD = 8;

/** 凭据类字段名：值绝不入库。 */
export const CREDENTIAL_KEYS = [
  'authorization',
  'proxyauthorization',
  'cookie',
  'setcookie',
  'xapikey',
  'apikey',
  'accesstoken',
  'refreshtoken',
  'idtoken',
  'password',
  'passwd',
  'secret',
  'clientsecret',
  'privatekey',
];

/**
 * 凭据类**变量名后缀**。
 *
 * 真实泄露里出现的不是抽象的 `token`，而是 `DASHSCOPE_API_KEY`、`AGNES_API_KEY`、
 * `GITHUB_TOKEN` 这种「带业务前缀、带凭据后缀」的名字。只匹配完整字段名会漏掉
 * 这一整类，所以按后缀判。
 */
export const CREDENTIAL_KEY_SUFFIXES = ['apikey', 'key', 'token', 'secret', 'password', 'passwd', 'credential'];

/** `DASHSCOPE_API_KEY` → true；`VITE_JOURNEY_SEED` → false。 */
export function isCredentialKey(name) {
  const normalized = String(name).toLowerCase().replace(/[-_\s]/g, '');
  if (CREDENTIAL_KEYS.includes(normalized)) return true;
  return CREDENTIAL_KEY_SUFFIXES.some((suffix) => normalized.endsWith(suffix));
}

/**
 * 密钥形态。命中即脱敏。
 *
 * 注意：这些正则**只用于判定「像不像密钥」**，报告里永远只写规则名与位置，
 * 不写命中的原文——否则脱敏工具本身就成了新的泄露渠道。
 */
export const SECRET_PATTERNS = [
  { name: 'sk-key', pattern: /\bsk-[A-Za-z0-9_-]{20,}/g },
  { name: 'ark-key', pattern: /\bark-[0-9a-f]{8}-[0-9a-f-]{8,}/g },
  { name: 'github-pat', pattern: /\bgh[pousr]_[A-Za-z0-9]{20,}/g },
  { name: 'aws-akid', pattern: /\bAKIA[0-9A-Z]{16}\b/g },
  { name: 'jwt', pattern: /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/g },
  { name: 'bearer', pattern: /\bBearer\s+[A-Za-z0-9._~+/=-]{16,}/gi },
  { name: 'basic-auth', pattern: /\bBasic\s+[A-Za-z0-9+/=]{16,}/g },
  { name: 'url-credential', pattern: /:\/\/[^\s/:@]+:[^\s/@]+@/g },
];

/** 报告里允许保留的 config 字段（白名单，其余一律丢弃）。 */
const CONFIG_ALLOW = [
  'testDir',
  'timeout',
  'fullyParallel',
  'forbidOnly',
  'retries',
  'workers',
  'projects',
  'webServer',
];

/** suite / test 节点允许保留的字段。 */
const SUITE_ALLOW = ['title', 'file', 'line', 'column', 'specs', 'suites'];
const SPEC_ALLOW = ['title', 'file', 'line', 'column', 'ok', 'tags', 'tests'];
const TEST_ALLOW = ['title', 'projectName', 'expectedStatus', 'status', 'results', 'annotations'];
const RESULT_ALLOW = ['status', 'duration', 'retry', 'startTime', 'workerIndex', 'error', 'steps'];
const ERROR_ALLOW = ['message', 'stack', 'location', 'value'];
const STEP_ALLOW = ['title', 'duration', 'error'];
const STATS_ALLOW = ['startTime', 'duration', 'expected', 'skipped', 'unexpected', 'flaky'];

/**
 * 把一处命中的密钥替换成占位符，同时返回命中了几处。
 * @param {string} text
 * @returns {{ text: string, hits: Array<{ rule: string, count: number }> }}
 */
export function redactText(text) {
  if (typeof text !== 'string' || text.length === 0) return { text, hits: [] };
  let output = text;
  const hits = [];
  for (const { name, pattern } of SECRET_PATTERNS) {
    pattern.lastIndex = 0;
    const matched = output.match(pattern);
    if (!matched) continue;
    hits.push({ rule: name, count: matched.length });
    pattern.lastIndex = 0;
    output = output.replace(pattern, `[REDACTED:${name}]`);
  }
  return { text: output, hits };
}

/** 按白名单挑字段，并递归脱敏字符串。 */
function pick(source, allowList, trail, removed) {
  if (source === null || typeof source !== 'object') return undefined;
  const output = {};
  for (const key of Object.keys(source)) {
    if (!allowList.includes(key)) {
      removed.push(`${trail}.${key}`);
      continue;
    }
    const value = source[key];
    if (typeof value === 'string') {
      output[key] = redactText(value).text;
    } else if (Array.isArray(value)) {
      output[key] = value.map((item, index) =>
        item !== null && typeof item === 'object'
          ? pick(item, childAllowList(key), `${trail}.${key}[${index}]`, removed)
          : typeof item === 'string'
            ? redactText(item).text
            : item,
      );
    } else if (value !== null && typeof value === 'object') {
      output[key] = pick(value, childAllowList(key), `${trail}.${key}`, removed);
    } else {
      output[key] = value;
    }
  }
  return output;
}

function childAllowList(key) {
  switch (key) {
    case 'suites':
      return SUITE_ALLOW;
    case 'specs':
      return SPEC_ALLOW;
    case 'tests':
      return TEST_ALLOW;
    case 'results':
      return RESULT_ALLOW;
    case 'error':
      return ERROR_ALLOW;
    case 'steps':
      return STEP_ALLOW;
    case 'projects':
      return ['name', 'testDir', 'timeout'];
    case 'webServer':
      // command 里可能带凭证化的 URL，只留入口地址。
      return ['url'];
    default:
      return SUITE_ALLOW;
  }
}

/**
 * 洗一份 Playwright JSON 报告。
 *
 * @param {unknown} raw
 * @returns {{ report: object, removedPaths: string[], redactions: Array<{rule: string, count: number}> }}
 */
export function sanitizePlaywrightReport(raw) {
  const removedPaths = [];
  const redactions = [];
  const source = raw !== null && typeof raw === 'object' ? raw : {};

  const report = {};

  if (source.stats !== null && typeof source.stats === 'object') {
    report.stats = {};
    for (const key of STATS_ALLOW) {
      if (key in source.stats) report.stats[key] = source.stats[key];
    }
    for (const key of Object.keys(source.stats)) {
      if (!STATS_ALLOW.includes(key)) removedPaths.push(`$.stats.${key}`);
    }
  }

  report.config = pick(source.config ?? {}, CONFIG_ALLOW, '$.config', removedPaths);
  report.suites = Array.isArray(source.suites)
    ? source.suites.map((suite, index) =>
        pick(suite, SUITE_ALLOW, `$.suites[${index}]`, removedPaths),
      )
    : [];
  report.errors = Array.isArray(source.errors)
    ? source.errors.map((error, index) =>
        pick(error, ERROR_ALLOW, `$.errors[${index}]`, removedPaths),
      )
    : [];

  // 配置里的 webServer.env 若存在，会在上面被白名单丢掉；这里把「丢掉了 env」
  // 单独记一笔，便于报告里写清「剥离了什么」。
  const config = source.config;
  if (config && typeof config === 'object' && config.webServer && typeof config.webServer === 'object') {
    if (ENV_LIKE_KEYS.some((key) => key in config.webServer)) {
      removedPaths.push('$.config.webServer.env');
    }
  }

  // 统计一遍脱敏命中，供 CLI 打印。
  const tally = new Map();
  collectRedactionTally(report, tally);
  for (const [rule, count] of tally) redactions.push({ rule, count });

  return { report, removedPaths, redactions };
}

function collectRedactionTally(node, tally) {
  if (typeof node === 'string') {
    const { hits } = redactText(node);
    for (const hit of hits) tally.set(hit.rule, (tally.get(hit.rule) ?? 0) + hit.count);
    return;
  }
  if (Array.isArray(node)) {
    node.forEach((item) => collectRedactionTally(item, tally));
    return;
  }
  if (node !== null && typeof node === 'object') {
    for (const value of Object.values(node)) collectRedactionTally(value, tally);
  }
}

/**
 * 扫描一段文本，返回「哪里有问题」，**不含命中的原文**。
 *
 * 判据要分清两件事：
 *   - `env: { VITE_JOURNEY_SEED: '…' }` 是**显式白名单**，正常且必要；
 *   - `env: { 297 个变量 }` 才是把整份进程环境复制进来。
 * 所以「整份环境」不靠看到 `env` 就判，而靠**条目数量**判（`ENV_BULK_THRESHOLD`）。
 *
 * @param {string} text
 * @param {string} [label] 供报告使用的文件名/位置
 * @returns {Array<{ file: string, line: number, rule: string }>}
 */
export function scanText(text, label = '<text>') {
  const findings = [];
  if (typeof text !== 'string' || text.length === 0) return findings;

  const lines = text.split(/\r?\n/);
  /** 缩进后的「大写环境变量键」行，用来识别被展开的整份环境。 */
  const envKeyLines = [];

  lines.forEach((line, index) => {
    for (const { name, pattern } of SECRET_PATTERNS) {
      pattern.lastIndex = 0;
      if (pattern.test(line)) findings.push({ file: label, line: index + 1, rule: name });
      pattern.lastIndex = 0;
    }
    // `environment` / `envVars` 这类名字只可能表示「整份环境」，见到就报。
    if (/["']?(environment|envvars|env_vars)["']?\s*:\s*\{/i.test(line)) {
      findings.push({ file: label, line: index + 1, rule: 'env-block' });
    }
    if (/["']?(authorization|proxyauthorization|set-cookie|x-api-key)["']?\s*:/i.test(line)) {
      findings.push({ file: label, line: index + 1, rule: 'auth-header' });
    }
    if (/^\s{2,}["']?[A-Z][A-Z0-9_]{2,}["']?\s*:\s*["']/.test(line)) {
      envKeyLines.push(index + 1);
    }
    // 日志里的 `DASHSCOPE_API_KEY=…` / `"GITHUB_TOKEN": "…"`：名字本身就是判据，
    // 不要求值长得像密钥（真实日志经常只印值，形态千奇百怪）。
    for (const match of line.matchAll(/\b([A-Z][A-Z0-9_]{2,60})["']?\s*[=:]\s*["']?[^\s"',}]{6,}/g)) {
      const name = match[1];
      if (name && isCredentialKey(name)) {
        findings.push({ file: label, line: index + 1, rule: 'credential-env-pair' });
        break;
      }
    }
  });

  if (envKeyLines.length >= ENV_BULK_THRESHOLD) {
    findings.push({ file: label, line: envKeyLines[0], rule: 'env-block:bulk' });
  }

  return findings;
}

/** 结构化扫描：遍历对象，找「整份环境」与凭据字段。只回路径，不回值。 */
export function scanValue(value, trail = '$') {
  const findings = [];
  if (value === null || typeof value !== 'object') return findings;

  if (Array.isArray(value)) {
    value.forEach((item, index) => findings.push(...scanValue(item, `${trail}[${index}]`)));
    return findings;
  }

  for (const [key, child] of Object.entries(value)) {
    const normalized = key.toLowerCase().replace(/[-_]/g, '');

    if (ENV_LIKE_KEYS.includes(normalized) && child !== null && typeof child === 'object') {
      const entries = Object.entries(child);
      if (entries.length >= ENV_BULK_THRESHOLD) {
        findings.push({ file: `${trail}.${key}`, line: 0, rule: 'env-block:bulk' });
      }
      for (const [envKey, envValue] of entries) {
        if (isCredentialKey(envKey)) {
          findings.push({ file: `${trail}.${key}.${envKey}`, line: 0, rule: 'credential-field' });
        }
        if (typeof envValue === 'string' && scanText(envValue).length > 0) {
          findings.push({ file: `${trail}.${key}.${envKey}`, line: 0, rule: 'credential-value' });
        }
      }
      continue;
    }

    if (isCredentialKey(key) && typeof child === 'string' && child.length > 0) {
      findings.push({ file: `${trail}.${key}`, line: 0, rule: 'credential-field' });
      continue;
    }

    if (typeof child === 'string') {
      findings.push(...scanText(child, `${trail}.${key}`));
    } else {
      findings.push(...scanValue(child, `${trail}.${key}`));
    }
  }

  return findings;
}
