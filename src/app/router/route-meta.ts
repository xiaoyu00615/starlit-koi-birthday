/** 路由表上的页面元信息，用于 document.title 与页脚状态。 */
export type RouteMeta = {
  /** 页面标题，不含品牌后缀。 */
  title: string;
  /** 导航上的中文短名。 */
  navLabel: string;
  /** 该页面归属的阶段，例如 M00 / M01 / M04。 */
  stage: string;
};

export function isRouteMeta(value: unknown): value is RouteMeta {
  if (typeof value !== 'object' || value === null) {
    return false;
  }

  const candidate = value as Record<string, unknown>;

  return (
    typeof candidate.title === 'string' &&
    typeof candidate.navLabel === 'string' &&
    typeof candidate.stage === 'string'
  );
}
