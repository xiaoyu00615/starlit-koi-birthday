/** 全站路径常量。页面与组件不得手写字符串路径。 */
export const paths = {
  home: '/',
  journey: '/journey',
  entry: '/entry',
  login: '/login',
  register: '/register',
  app: '/app',
  explore: '/explore',
  /** 礼物页需要卡码，跳转请用 giftPath()。 */
  giftRoot: '/gift',
} as const;

export function giftPath(cardCode: string): string {
  return `${paths.giftRoot}/${encodeURIComponent(cardCode)}`;
}
