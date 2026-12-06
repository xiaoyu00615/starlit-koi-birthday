/**
 * `artifact-policy.mjs` 的类型声明。
 *
 * 与 `report-safety.d.mts` 同一套路：脚本是给 node 直接跑的 `.mjs`，
 * 单元测试是 TypeScript，这里只声明测试实际用到的形状。
 */

export type ArtifactCategory =
  | 'sanitized-json'
  | 'text'
  | 'image'
  | 'video'
  | 'archive'
  | 'oversize'
  | 'unknown';

export interface Classification {
  category: ArtifactCategory;
  uploadable: boolean;
  reason: string;
}

export interface UploadDecision {
  allow: boolean;
  reason: string;
}

export interface ClassificationEntry extends Classification {
  path: string;
  size: number;
}

export const MAX_UPLOAD_BYTES: number;
export const STAGE_MANIFEST_NAME: string;
export const CATEGORIES: ArtifactCategory[];
export const TEXT_EXTENSIONS: Set<string>;
export const STRUCTURED_EXTENSIONS: Set<string>;
export const IMAGE_EXTENSIONS: Set<string>;
export const VIDEO_EXTENSIONS: Set<string>;
export const ARCHIVE_EXTENSIONS: Set<string>;

export function classifyArtifact(relativePath: string, size: number): Classification;

export function decideUpload(input: {
  browser?: string;
  sanitize?: string;
  scan?: string;
  staged?: number;
}): UploadDecision;

export function summarizeClassification(entries: readonly ClassificationEntry[]): {
  summary: Record<string, number>;
  uploadable: number;
  total: number;
};
