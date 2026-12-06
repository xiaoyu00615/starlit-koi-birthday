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

/**
 * 递归列出文件。
 *
 * 返回值区分三种情况，**这个区分就是门禁的语义**：
 * - `null`：路径不存在 / 不可读 —— 调用方必须当成失败，不能当成「空」；
 * - `[]`：目录存在但没有文件 —— 同样是「没东西可审」；
 * - 非空数组：真正要扫的文件。
 *
 * 早期这里对不存在的路径 `catch { return [] }`，于是「目录根本不存在」与
 * 「目录是空的」长得一模一样：打印「扫描 0 个文本文件」然后退出码 0，
 * 也就是**扫描零个文件却宣称预期产物安全**。这是最危险的一种假绿灯。
 *
 * @returns {Promise<string[] | null>}
 */
async function walk(target) {
  // 允许直接传单个文件：命令行给一个文件时只认目录会「扫了 0 个」然后报通过。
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
    // 权限不足 / 中途被删：不可读 ≠ 安全。
    return null;
  }

  const files = [];
  for (const entry of entries) {
    const full = path.join(target, entry.name);
    if (entry.isDirectory()) {
      const nested = await walk(full);
      if (nested === null) return null;
      files.push(...nested);
    } else if (entry.isFile()) {
      files.push(full);
    }
  }
  return files;
}

const findings = [];
const missingRoots = [];
const unreadable = [];
let scanned = 0;
let skipped = 0;

for (const root of roots) {
  // Windows 下传进来的可能是反斜杠路径，统一成正斜杠再写进输出。
  const normalizedRoot = root.replace(/\\/g, '/');
  const files = await walk(normalizedRoot);

  if (files === null) {
    // 不存在或不可读：立即记为「无法审阅」，绝不当作「没有问题的空目录」。
    missingRoots.push(normalizedRoot);
    continue;
  }

  for (const file of files) {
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

    let text;
    try {
      text = await readFile(file, 'utf8');
    } catch {
      // 单个文件读失败：它是「没审到」，不是「审过且干净」。
      unreadable.push(file.replace(/\\/g, '/'));
      continue;
    }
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

// ── 先判「有没有真的审到东西」 ─────────────────────────────────────────
// 这一段必须放在命中判据**之前**：扫描零个文件时 `result` 必然为空，
// 若先看 `result.length === 0` 就会打印「通过」。空集不构成安全结论。
if (missingRoots.length > 0) {
  console.error('证据安全检查失败：以下根路径不存在或不可读，无法审阅。');
  for (const root of missingRoots) console.error(`  ${root}  (missing-or-unreadable)`);
  console.error('扫描没有覆盖到这些路径，因此不能宣称任何产物安全。');
  process.exit(1);
}

if (unreadable.length > 0) {
  console.error(`证据安全检查失败：${unreadable.length} 个文件读取失败（未审阅）。`);
  for (const file of unreadable.slice(0, 20)) console.error(`  ${file}  (unreadable)`);
  process.exit(1);
}

if (scanned === 0) {
  console.error(
    `证据安全检查失败：实际审阅了 0 个文本文件（跳过 ${skipped} 个二进制/超大文件）。`,
  );
  console.error('「什么都没看」不等于「什么都没问题」——拒绝用空集作为通过依据。');
  process.exit(1);
}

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
