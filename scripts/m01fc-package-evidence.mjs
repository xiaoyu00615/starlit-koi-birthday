#!/usr/bin/env node
/**
 * 把测试产物「打包成可上传的已审证据」。
 *
 * 用法：
 *   node scripts/m01fc-package-evidence.mjs [--out <dir>] [--source <dir> …]
 *
 * 默认：`--out artifacts/evidence`，源目录 `playwright-report` 与 `test-results`。
 *
 * 做三件事，顺序不能换：
 * 1. **先洗**：Playwright 的 JSON 报告就地过 `sanitizePlaywrightReport`
 *    （剥掉整份 config、逐字符串脱敏）。
 * 2. **再判**：按 `artifact-policy` 分类。只有文本类产物**可上传**；
 *    图片 / 视频 / trace 压缩包 / 超大文件一律只记录、不进暂存目录。
 * 3. **最后复核**：可上传的每个文件在拷进暂存目录**之前**再扫一遍。
 *    这一步是纵深防御——清洗器漏掉的形态，扫描器还有机会拦住；
 *    真拦住了就以退出码 1 结束，让整条上传链路停住。
 *
 * 输出到 stdout 的只有分类计数与路径，**永远不打印命中原文**。
 */
import { copyFile, mkdir, readdir, readFile, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { sanitizePlaywrightReport, scanText, scanValue } from './lib/report-safety.mjs';
import {
  STAGE_MANIFEST_NAME,
  classifyArtifact,
  summarizeClassification,
} from './lib/artifact-policy.mjs';

const args = process.argv.slice(2);
const options = { out: 'artifacts/evidence', sources: [] };

for (let index = 0; index < args.length; index += 1) {
  const arg = args[index];
  if (arg === '--out') {
    options.out = args[index + 1] ?? options.out;
    index += 1;
  } else if (arg === '--source') {
    options.sources.push(args[index + 1] ?? '');
    index += 1;
  } else if (!arg.startsWith('-')) {
    options.sources.push(arg);
  }
}

if (options.sources.length === 0) {
  options.sources = ['playwright-report', 'test-results'];
}

const normalize = (value) => value.replace(/\\/g, '/');

/** 递归列出文件；目录不存在时返回 `null`（与「存在但为空」区分开）。 */
async function walk(target) {
  let info;
  try {
    info = await stat(target);
  } catch {
    return null;
  }
  if (info.isFile()) return [target];

  let entries;
  try {
    entries = await readdir(target, { withFileTypes: true });
  } catch {
    return null;
  }

  const files = [];
  for (const entry of entries) {
    const full = path.join(target, entry.name);
    if (entry.isDirectory()) {
      const nested = await walk(full);
      if (nested) files.push(...nested);
    } else if (entry.isFile()) {
      files.push(full);
    }
  }
  return files;
}

const missingSources = [];
const collected = [];

for (const source of options.sources) {
  const normalizedSource = normalize(source);
  const files = await walk(normalizedSource);
  if (files === null) {
    missingSources.push(normalizedSource);
    continue;
  }

  // 暂存目录里的位置 = 「源目录名 / 目录内相对路径」。
  //
  // 不能直接用绝对路径当相对路径：`--source C:/.../playwright-report` 时
  // `path.join(out, 'C:/...')` 会把整条绝对路径当成子目录拼进去（测试里
  // 就是这么炸出 ENOENT 的）。也不能只用 basename —— 两个源目录里同名文件会撞车。
  // 用「源目录名 + 内部相对路径」既稳定又不会把机器路径带进 artifact。
  const rootLabel = path.basename(normalizedSource);
  for (const file of files) {
    const withinSource = path.relative(normalizedSource, normalize(file));
    const label = withinSource && !withinSource.startsWith('..')
      ? `${rootLabel}/${normalize(withinSource)}`
      : `${rootLabel}/${path.basename(file)}`;
    collected.push({ absolute: file, relative: label });
  }
}

/** 就地清洗 JSON 报告；返回是否成功。 */
async function sanitizeInPlace(file) {
  let text;
  try {
    text = await readFile(file, 'utf8');
  } catch (error) {
    return { ok: false, reason: `读取失败：${error.code ?? 'unknown'}` };
  }

  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch {
    // 坏 JSON 不是安全问题，原样交给后面的分类与扫描。
    return { ok: true, sanitized: false };
  }

  const isPlaywrightReport =
    parsed !== null &&
    typeof parsed === 'object' &&
    ('suites' in parsed || 'config' in parsed);

  if (!isPlaywrightReport) return { ok: true, sanitized: false };

  const { report } = sanitizePlaywrightReport(parsed);
  try {
    await writeFile(file, `${JSON.stringify(report, null, 2)}\n`, 'utf8');
  } catch (error) {
    return { ok: false, reason: `写回失败：${error.code ?? 'unknown'}` };
  }
  return { ok: true, sanitized: true };
}

const entries = [];
const rejected = [];
const blocked = [];
const sanitizeFailures = [];
let sanitizedCount = 0;

for (const item of collected) {
  const extension = path.extname(item.relative).toLowerCase();
  const info = await stat(item.absolute);

  if (extension === '.json') {
    const result = await sanitizeInPlace(item.absolute);
    if (!result.ok) {
      sanitizeFailures.push({ path: item.relative, reason: result.reason });
      // 洗不了就别上传，按不可上传处理，但保留「为什么」。
      entries.push({
        path: item.relative,
        source: item.absolute,
        size: info.size,
        category: 'unknown',
        uploadable: false,
        reason: `清洗失败：${result.reason}`,
      });
      continue;
    }
    if (result.sanitized) sanitizedCount += 1;
  }

  const classification = classifyArtifact(item.relative, info.size);
  const entry = {
    path: item.relative,
    source: item.absolute,
    size: info.size,
    category: classification.category,
    uploadable: classification.uploadable,
    reason: classification.reason,
  };

  if (!classification.uploadable) {
    entries.push(entry);
    continue;
  }

  // 纵深防御：拷进暂存目录**之前**再扫一遍。
  let text;
  try {
    text = await readFile(item.absolute, 'utf8');
  } catch (error) {
    blocked.push({ path: item.relative, rule: `read-failed:${error.code ?? 'unknown'}` });
    continue;
  }

  const findings = scanText(text, item.relative);
  if (extension === '.json') {
    try {
      const structural = scanValue(JSON.parse(text), '$');
      for (const finding of structural) {
        findings.push({ ...finding, file: `${item.relative}#${finding.file}`, line: 0 });
      }
    } catch {
      // 坏 JSON 已在上面放过，这里不再重复计。
    }
  }

  if (findings.length > 0) {
    blocked.push({ path: item.relative, rule: findings[0].rule, count: findings.length });
    entry.uploadable = false;
    entry.reason = `拷贝前复扫命中 ${findings.length} 处（${findings[0].rule}）`;
    entries.push(entry);
    continue;
  }

  entries.push(entry);
}

// 只有通过复扫的文件才真正落到暂存目录。
const staged = [];
await mkdir(options.out, { recursive: true });

for (const entry of entries) {
  if (!entry.uploadable) continue;
  const destination = path.join(options.out, entry.path);
  await mkdir(path.dirname(destination), { recursive: true });
  // 用**源绝对路径**读，用**标签**写：标签只用于暂存目录布局与日志，
  // 绝不把机器上的绝对路径带进 artifact。
  await copyFile(entry.source, destination);
  staged.push({ path: entry.path, category: entry.category, size: entry.size });
}

const { summary, uploadable, total } = summarizeClassification(entries);

const manifest = {
  generatedAt: new Date().toISOString(),
  sources: options.sources.map(normalize),
  missingSources,
  /** 明确写死：暂存目录只放下面这些，别的一律没进。 */
  policy: {
    uploadableCategories: ['sanitized-json', 'text'],
    excludedCategories: ['image', 'video', 'archive', 'oversize', 'unknown'],
    note: '图片 / 视频 / trace 压缩包为未审核二进制，介质本身不可被文本扫描器检查，因此不上传、也不宣称其安全。',
  },
  counts: { total, uploadable, staged: staged.length, sanitizedReports: sanitizedCount },
  categories: summary,
  staged,
  rejected: entries
    .filter((entry) => !entry.uploadable)
    .map((entry) => ({ path: entry.path, category: entry.category, reason: entry.reason })),
  blocked,
  sanitizeFailures,
};

await writeFile(
  path.join(options.out, STAGE_MANIFEST_NAME),
  `${JSON.stringify(manifest, null, 2)}\n`,
  'utf8',
);

console.log(`源目录：${options.sources.map(normalize).join(', ')}`);
if (missingSources.length > 0) {
  console.log(`源目录不存在（按「没有产物」处理，不代表安全）：${missingSources.join(', ')}`);
}
console.log(`就地清洗的报告：${sanitizedCount} 个`);
console.log(
  `分类：${Object.entries(summary)
    .map(([category, count]) => `${category}=${count}`)
    .join(' ')}`,
);
console.log(`已审可上传：${staged.length} 个（清单 ${STAGE_MANIFEST_NAME}）`);

if (rejected.length > 0) {
  console.log(`已排除（未审核二进制 / 超限 / 未知）：${rejected.length} 个`);
  for (const item of rejected.slice(0, 10)) {
    console.log(`  - ${item.path}  [${item.category}] ${item.reason}`);
  }
  if (rejected.length > 10) console.log(`  … 另 ${rejected.length - 10} 个`);
}

if (blocked.length > 0) {
  console.error(`拷贝前复扫命中 ${blocked.length} 个文件（只列路径与规则名）：`);
  for (const item of blocked.slice(0, 10)) {
    console.error(`  - ${item.path}  ${item.rule}`);
  }
  process.exit(1);
}

if (sanitizeFailures.length > 0) {
  console.error(`清洗失败 ${sanitizeFailures.length} 个文件：`);
  for (const item of sanitizeFailures.slice(0, 10)) {
    console.error(`  - ${item.path}  ${item.reason}`);
  }
  process.exit(1);
}

process.exit(0);
