import { describe, expect, it } from 'vitest';

import {
  CARD_CODE_EXAMPLE,
  describeCardCodeIssue,
  normalizeCardCode,
  parseCardCode,
} from './cardCode';

describe('normalizeCardCode', () => {
  it('去空格并转大写', () => {
    expect(normalizeCardCode('  star-0421 ')).toBe('STAR-0421');
  });
});

describe('parseCardCode', () => {
  it('接受标准四段码并切分', () => {
    const result = parseCardCode('STAR-0421');
    expect(result).toEqual({
      status: 'valid',
      code: 'STAR-0421',
      segments: ['STAR', '0421'],
    });
  });

  it('大小写与空格不敏感', () => {
    const result = parseCardCode('  koi-2026 ');
    expect(result.status).toBe('valid');
    if (result.status === 'valid') {
      expect(result.code).toBe('KOI-2026');
    }
  });

  it('接受单段四位码', () => {
    expect(parseCardCode('A7K2').status).toBe('valid');
  });

  it('拒绝空值', () => {
    expect(parseCardCode(undefined)).toMatchObject({ status: 'invalid', issue: 'empty' });
    expect(parseCardCode('   ')).toMatchObject({ status: 'invalid', issue: 'empty' });
  });

  it('拒绝长度不合规的码', () => {
    expect(parseCardCode('AB')).toMatchObject({ status: 'invalid', issue: 'format' });
    expect(parseCardCode('STAR0421')).toMatchObject({ status: 'invalid', issue: 'format' });
    expect(parseCardCode('STAR-0421123')).toMatchObject({ status: 'invalid', issue: 'format' });
  });

  it('拒绝非法字符与多余分段', () => {
    expect(parseCardCode('STAR-04_1')).toMatchObject({ status: 'invalid', issue: 'format' });
    expect(parseCardCode('AAAA-BBBB-CCCC-DDDD-EEEE')).toMatchObject({
      status: 'invalid',
      issue: 'format',
    });
  });

  it('示例码自身必须合法', () => {
    expect(parseCardCode(CARD_CODE_EXAMPLE).status).toBe('valid');
  });

  it('错误文案带有可复制的示例', () => {
    expect(describeCardCodeIssue('format')).toContain(CARD_CODE_EXAMPLE);
    expect(describeCardCodeIssue('empty')).toContain('礼物码');
  });
});
