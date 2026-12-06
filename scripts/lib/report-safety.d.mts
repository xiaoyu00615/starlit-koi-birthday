/**
 * `report-safety.mjs` 的类型声明。
 *
 * 脚本是给 node 直接跑的 `.mjs`（不需要编译），单元测试是 TypeScript；
 * 这里只声明测试与 CLI 实际用到的形状，避免为了「能 import」去给整个仓库开 `allowJs`。
 */

export interface SecretRule {
  name: string;
  pattern: RegExp;
}

export interface RedactionHit {
  rule: string;
  count: number;
}

export interface ScanFinding {
  file: string;
  line: number;
  rule: string;
}

export interface SanitizeResult {
  report: Record<string, unknown>;
  removedPaths: string[];
  redactions: RedactionHit[];
}

export const ENV_LIKE_KEYS: string[];
export const ENV_BULK_THRESHOLD: number;
export const CREDENTIAL_KEYS: string[];
export const CREDENTIAL_KEY_SUFFIXES: string[];

export function isCredentialKey(name: string): boolean;
export const SECRET_PATTERNS: SecretRule[];

export function redactText(text: string): { text: string; hits: RedactionHit[] };

export function sanitizePlaywrightReport(raw: unknown): SanitizeResult;

export function scanText(text: string, label?: string): ScanFinding[];

export function scanValue(value: unknown, trail?: string): ScanFinding[];
