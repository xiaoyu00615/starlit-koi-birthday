/**
 * NFC 礼物卡码解析。
 * 规则（M08 领取逻辑会复用同一套）：
 *   - 忽略首尾空格，统一大写；
 *   - 3–6 位一段，最多 4 段，段间用 "-" 连接；
 *   - 允许字符仅 A-Z 与 0-9。
 */
export const CARD_CODE_PATTERN = /^[A-Z0-9]{3,6}(-[A-Z0-9]{3,6}){0,3}$/;
export const CARD_CODE_EXAMPLE = 'STAR-0421';

export type CardCodeIssue = 'empty' | 'format';

export type CardCodeResult =
  | { status: 'valid'; code: string; segments: string[] }
  | { status: 'invalid'; issue: CardCodeIssue; input: string };

export function normalizeCardCode(raw: string): string {
  return raw.trim().toUpperCase();
}

export function parseCardCode(raw: string | null | undefined): CardCodeResult {
  const input = raw ?? '';
  const code = normalizeCardCode(input);

  if (code.length === 0) {
    return { status: 'invalid', issue: 'empty', input };
  }

  if (!CARD_CODE_PATTERN.test(code)) {
    return { status: 'invalid', issue: 'format', input };
  }

  return { status: 'valid', code, segments: code.split('-') };
}

export function describeCardCodeIssue(issue: CardCodeIssue): string {
  return issue === 'empty'
    ? '这张卡片没有携带礼物码，请重新贴近感应区。'
    : `礼物码格式不正确，应为 3–6 位一组、以短横线连接，例如 ${CARD_CODE_EXAMPLE}。`;
}
