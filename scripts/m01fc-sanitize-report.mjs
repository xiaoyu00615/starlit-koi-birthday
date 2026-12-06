#!/usr/bin/env node
/**
 * 把 Playwright JSON 报告洗成「可以入库 / 可以上传 artifact」的版本。
 *
 * 用法：
 *   node scripts/m01fc-sanitize-report.mjs <raw.json> <safe.json>
 *
 * 输出到 stdout 的只有**统计**：剥掉了哪些字段路径、脱敏命中了哪些规则各几次。
 * 永远不打印命中的原文——否则这个工具自己就成了泄露渠道。
 */
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import path from 'node:path';
import { sanitizePlaywrightReport } from './lib/report-safety.mjs';

const [inputPath, outputPath] = process.argv.slice(2);

if (!inputPath || !outputPath) {
  console.error('用法：node scripts/m01fc-sanitize-report.mjs <raw.json> <safe.json>');
  process.exit(2);
}

const raw = JSON.parse(await readFile(inputPath, 'utf8'));

// 不是 Playwright 报告（例如 test-results/.last-run.json）就原样留着：
// 它没有 env/config 可剥，硬洗反而把 artifact 弄坏。安全性由随后的
// `evidence:check` 扫描兜住——真有问题它会失败，而不是被静默改写。
if (raw === null || typeof raw !== 'object' || (!('suites' in raw) && !('config' in raw))) {
  console.log(`跳过：${inputPath} 不是 Playwright 报告（无 suites / config 字段）`);
  process.exit(0);
}

const { report, removedPaths, redactions } = sanitizePlaywrightReport(raw);

await mkdir(path.dirname(path.resolve(outputPath)), { recursive: true });
await writeFile(outputPath, `${JSON.stringify(report, null, 2)}\n`, 'utf8');

const stats = report.stats ?? {};
console.log(`输入：${inputPath}`);
console.log(`输出：${outputPath}`);
console.log(
  `统计：expected=${stats.expected ?? '?'} unexpected=${stats.unexpected ?? '?'} ` +
    `flaky=${stats.flaky ?? '?'} skipped=${stats.skipped ?? '?'}`,
);
console.log(`剥离字段：${removedPaths.length} 处`);
for (const removed of removedPaths.slice(0, 12)) console.log(`  - ${removed}`);
if (removedPaths.length > 12) console.log(`  … 另 ${removedPaths.length - 12} 处`);
console.log(
  `脱敏：${redactions.length === 0 ? '无命中' : redactions.map((r) => `${r.rule}×${r.count}`).join(', ')}`,
);
