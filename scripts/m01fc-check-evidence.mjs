#!/usr/bin/env node
/**
 * 证据入库前安全门禁。
 *
 * 用法：
 *   node scripts/m01fc-check-evidence.mjs [目录…]
 *   默认扫描 `docs/evidence` 与 `docs/reports`。
 *
 * 判据（命中任意一条即失败，退出码 1）：
 *   - 出现 `env` / `environment` 这类整份环境复制块；
 *   - 出现 `Authorization` / `Set-Cookie` / `x-api-key` 这类请求头字段；
 *   - 出现 `sk-` / `ghp_` / `AKIA` / JWT / Bearer / URL 内嵌凭证等密钥形态；
 *   - 结构化扫描发现 `env` 或凭据字段（JSON 里字段名不在行首也能抓到）。
 *
 * 输出只含**文件路径 + 行号 + 规则名**，不含命中原文。
 * 二进制（图片、视频、压缩包）直接跳过，不去猜像素里有没有密钥。
 */
import { readdir, readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { scanText, scanValue } from './lib/report-safety.mjs';

const DEFAULT_TARGETS = ['docs/evidence', 'docs/reports'];
const SKIP_EXTENSIONS = new Set([
  '.png',
  '.jpg',
  '.jpeg',
  '.webp',
  '.gif',
  '.webm',
  '.mp4',
  '.zip',
  '.pdf',
  '.woff',
  '.woff2',
]);
const MAX_BYTES = 8 * 1024 * 1024;

const targets = process.argv.slice(2).filter((arg) => !arg.startsWith('-'));
const roots = targets.length > 0 ? targets : DEFAULT_TARGETS;

/** @returns {Promise<string[]>} */
async function walk(target) {
  // 允许直接传单个文件：`walk` 只认目录的话，命令行给一个文件会「扫了 0 个」然后报告通过，
  // 这正是最危险的假绿灯。
  try {
    const info = await stat(target);
    if (info.isFile()) return [target];
  } catch {
    return [];
  }

  let entries;
  try {
    entries = await readdir(target, { withFileTypes: true });
  } catch {
    return [];
  }
  const files = [];
  for (const entry of entries) {
    const full = path.join(target, entry.name);
    if (entry.isDirectory()) {
      files.push(...(await walk(full)));
    } else if (entry.isFile()) {
      files.push(full);
    }
  }
  return files;
}

const findings = [];
let scanned = 0;
let skipped = 0;

for (const root of roots) {
  // Windows 下传进来的可能是反斜杠路径，统一成正斜杠再写进输出。
  const normalizedRoot = root.replace(/\\/g, '/');
  for (const file of await walk(normalizedRoot)) {
    const extension = path.extname(file).toLowerCase();
    if (SKIP_EXTENSIONS.has(extension)) {
      skipped += 1;
      continue;
    }
    const info = await stat(file);
    if (info.size > MAX_BYTES) {
      skipped += 1;
      continue;
    }

    const text = await readFile(file, 'utf8');
    scanned += 1;

    const lineFindings = scanText(text, file.replace(/\\/g, '/'));
    findings.push(...lineFindings);

    // JSON 再走一遍结构化扫描：字段名不在行首时，纯文本扫描会漏。
    if (extension === '.json') {
      try {
        const parsed = JSON.parse(text);
        const structural = scanValue(parsed, '$').map((finding) => ({
          ...finding,
          file: `${file.replace(/\\/g, '/')}#${finding.file}`,
          line: 0,
        }));
        findings.push(...structural);
      } catch {
        // JSON 坏了不算安全问题，交给其它检查。
      }
    }
  }
}

// 同一个位置被文本扫描和结构扫描同时命中时去重。
const unique = new Map();
for (const finding of findings) {
  unique.set(`${finding.file}:${finding.line}:${finding.rule}`, finding);
}
const result = [...unique.values()];

console.log(`扫描 ${scanned} 个文本文件，跳过 ${skipped} 个二进制/超大文件（${roots.join(', ')}）`);

if (result.length === 0) {
  console.log('证据安全检查通过：未发现整份环境复制块、凭据字段或密钥形态。');
  process.exit(0);
}

console.error(`证据安全检查失败：${result.length} 处命中（只列位置，不显示原文）`);
for (const finding of result.slice(0, 40)) {
  console.error(`  ${finding.file}:${finding.line || '-'}  ${finding.rule}`);
}
if (result.length > 40) console.error(`  … 另 ${result.length - 40} 处`);
console.error('处理方式：用 `npm run report:sanitize -- <raw> <safe>` 生成脱敏版本后再入库。');
process.exit(1);
