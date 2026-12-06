/**
 * Artifact 上传策略（纯函数，无 IO）。
 *
 * 为什么单独抽出来：CI 的 `if: failure()` 曾经是**失败开放**的——
 * 安全扫描失败也会让 `failure()` 成立，于是扫描器刚刚判定「不安全」的那批文件
 * 反而被上传。上传与否必须是一个**显式决策**，而不是借用「有没有出过错」。
 *
 * 这里只做两件事：
 * 1. `classifyArtifact()` 给每个文件归类，并说明「能不能作为已审产物上传」；
 * 2. `decideUpload()` 按四项信号给出允许/拒绝与理由。
 *
 * 所有判断都以「默认拒绝」为基线：无法归类的文件不上传，信号缺失不上传。
 */

import path from 'node:path';

/** 单个可上传文件的体积上限。超过它就不是给人读的报告，而是大块二进制。 */
export const MAX_UPLOAD_BYTES = 8 * 1024 * 1024;

/** 暂存目录里清单文件的名字（它本身也是已审产物）。 */
export const STAGE_MANIFEST_NAME = 'evidence-manifest.json';

/**
 * 可以进入上传目录的扩展名。
 *
 * 只收**文本**：结构化报告（JSON，且必须已过安全序列化）与明文诊断。
 * 图片 / 视频 / trace 压缩包一律不收——扫描器读不了它们的字节，
 * 说「扫描通过所以安全」是没有依据的。
 */
export const TEXT_EXTENSIONS = new Set(['.txt', '.log', '.md', '.csv']);
export const STRUCTURED_EXTENSIONS = new Set(['.json']);

export const IMAGE_EXTENSIONS = new Set(['.png', '.jpg', '.jpeg', '.webp', '.gif', '.bmp', '.avif']);
export const VIDEO_EXTENSIONS = new Set(['.webm', '.mp4', '.mov', '.m4v']);
export const ARCHIVE_EXTENSIONS = new Set(['.zip', '.gz', '.tar', '.tgz', '.7z', '.rar']);

/** 归类结果。`uploadable` 为 false 的一律不进暂存目录。 */
export const CATEGORIES = [
  'sanitized-json',
  'text',
  'image',
  'video',
  'archive',
  'oversize',
  'unknown',
];

/**
 * 给一个文件归类。
 *
 * 顺序有意为之：**体积 → 压缩包 → 视频 → 图片 → 文本**。
 * 一个 200MB 的 `.json` 先被判成 oversize，而不是因为扩展名白名单放行；
 * 一个改名成 `.json` 的 zip 也会在压缩包判据之前先看体积。
 */
export function classifyArtifact(relativePath, size) {
  const extension = path.extname(String(relativePath)).toLowerCase();
  const bytes = Number.isFinite(size) ? size : 0;

  if (bytes > MAX_UPLOAD_BYTES) {
    return {
      category: 'oversize',
      uploadable: false,
      reason: `超过 ${MAX_UPLOAD_BYTES} 字节上限，无法完整审阅`,
    };
  }

  if (ARCHIVE_EXTENSIONS.has(extension)) {
    return {
      category: 'archive',
      uploadable: false,
      reason: '压缩包内容无法被文本扫描器检查（trace 属于这一档）',
    };
  }

  if (VIDEO_EXTENSIONS.has(extension)) {
    return { category: 'video', uploadable: false, reason: '视频为二进制，未审核' };
  }

  if (IMAGE_EXTENSIONS.has(extension)) {
    return { category: 'image', uploadable: false, reason: '图片为二进制，未审核' };
  }

  if (STRUCTURED_EXTENSIONS.has(extension)) {
    return {
      category: 'sanitized-json',
      uploadable: true,
      reason: '结构化报告：已过安全序列化，可再次文本扫描',
    };
  }

  if (TEXT_EXTENSIONS.has(extension)) {
    return { category: 'text', uploadable: true, reason: '明文诊断：可完整文本扫描' };
  }

  return { category: 'unknown', uploadable: false, reason: '不在上传白名单内' };
}

/** 四项信号里，只有这些取值代表「这一步真的成功了」。 */
const SUCCESS = 'success';
const FAILURE = 'failure';

/**
 * 是否允许上传。
 *
 * 允许**只有一种**组合：
 * - 浏览器测试确实失败（否则没有上传失败报告的理由）；
 * - 清洗步骤成功（否则文件还没洗，不知道干不干净）；
 * - 产物安全扫描成功（否则扫描刚刚说有问题的东西不能出门）；
 * - 暂存目录里确实有已审产物（否则上传一个空 artifact，等于假装有证据）。
 *
 * 其余一律拒绝。特别是 `cancelled` / `skipped`：它们不是失败，
 * 没有「把失败现场留证」的理由，同样按拒绝处理。
 */
export function decideUpload({ browser, sanitize, scan, staged }) {
  const count = Number.isFinite(staged) ? staged : 0;

  if (browser !== FAILURE) {
    return {
      allow: false,
      reason:
        browser === SUCCESS
          ? '浏览器测试通过：不产生也不上传失败报告'
          : `浏览器测试结果为 ${browser || '(空)'}，不等于 failure：不上传`,
    };
  }

  if (sanitize !== SUCCESS) {
    return {
      allow: false,
      reason: `清洗步骤结果为 ${sanitize || '(空)'}：未完成安全序列化，禁止上传`,
    };
  }

  if (scan !== SUCCESS) {
    return {
      allow: false,
      reason: `产物安全扫描结果为 ${scan || '(空)'}：扫描未通过或被跳过，禁止上传`,
    };
  }

  if (count <= 0) {
    return { allow: false, reason: '暂存目录内没有已审产物：不产生空 artifact' };
  }

  return { allow: true, reason: `四项条件齐备，上传 ${count} 个已审文件` };
}

/** 归类统计：日志与清单都要能一眼看出「哪些被排除、为什么」。 */
export function summarizeClassification(entries) {
  const summary = Object.fromEntries(CATEGORIES.map((category) => [category, 0]));
  let uploadable = 0;

  for (const entry of entries) {
    if (!summary[entry.category] && summary[entry.category] !== 0) continue;
    summary[entry.category] += 1;
    if (entry.uploadable) uploadable += 1;
  }

  return { summary, uploadable, total: entries.length };
}
