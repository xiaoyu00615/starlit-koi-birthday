#!/usr/bin/env node
/**
 * Artifact 上传门禁：把「上不上传」变成一个显式决策。
 *
 * 用法：
 *   node scripts/m01fc-artifact-gate.mjs \
 *     --browser failure --sanitize success --scan success \
 *     --manifest artifacts/evidence/evidence-manifest.json
 *
 * 旧写法是 `if: failure()`：安全扫描失败同样让 `failure()` 成立，
 * 于是扫描器刚判定不安全的那批文件被原样上传——失败开放。
 *
 * 现在的判据在 `lib/artifact-policy.mjs` 的 `decideUpload()` 里，
 * 只有「浏览器失败 + 清洗成功 + 扫描成功 + 确有已审产物」四件事同时成立才放行。
 *
 * 在 GitHub Actions 里写 `$GITHUB_OUTPUT`（`allow` / `reason`），
 * 本地运行时打印到 stdout，方便负对照逐条跑。
 */
import { readFile } from 'node:fs/promises';
import { appendFile } from 'node:fs/promises';
import { decideUpload } from './lib/artifact-policy.mjs';

const args = process.argv.slice(2);
const options = { browser: '', sanitize: '', scan: '', manifest: '' };

for (let index = 0; index < args.length; index += 1) {
  const key = args[index];
  const value = args[index + 1] ?? '';
  if (key === '--browser') {
    options.browser = value;
    index += 1;
  } else if (key === '--sanitize') {
    options.sanitize = value;
    index += 1;
  } else if (key === '--scan') {
    options.scan = value;
    index += 1;
  } else if (key === '--manifest') {
    options.manifest = value;
    index += 1;
  }
}

/**
 * 暂存文件数**只从清单读**，不由 shell 现数。
 * 现数会把清单自己也算进去，而且一旦目录里混进别的文件就悄悄变多。
 */
async function stagedCount(manifestPath) {
  if (!manifestPath) return 0;
  try {
    const parsed = JSON.parse(await readFile(manifestPath, 'utf8'));
    const staged = parsed?.counts?.staged;
    return Number.isFinite(staged) ? staged : 0;
  } catch {
    return 0;
  }
}

const staged = await stagedCount(options.manifest);
const decision = decideUpload({
  browser: options.browser,
  sanitize: options.sanitize,
  scan: options.scan,
  staged,
});

const summary =
  `browser=${options.browser || '(空)'} ` +
  `sanitize=${options.sanitize || '(空)'} ` +
  `scan=${options.scan || '(空)'} ` +
  `staged=${staged}`;

console.log(`上传门禁：${summary}`);
console.log(`结论：${decision.allow ? '允许上传' : '禁止上传'} —— ${decision.reason}`);

const outputFile = process.env.GITHUB_OUTPUT;
if (outputFile) {
  await appendFile(outputFile, `allow=${decision.allow}\n`, 'utf8');
  await appendFile(outputFile, `reason=${decision.reason.replace(/\n/g, ' ')}\n`, 'utf8');
  await appendFile(outputFile, `staged=${staged}\n`, 'utf8');
}

// 门禁本身永远以 0 退出：它只负责给出结论。
// 若这里非 0 退出，`failure()` 又会变成「上传的理由」，等于把刚修掉的问题换个地方复现。
process.exit(0);
