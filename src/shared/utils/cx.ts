/** 组合 className，过滤 falsy 值。避免引入 classnames 依赖。 */
export function cx(...values: Array<string | false | null | undefined>): string {
  return values.filter(Boolean).join(' ');
}
