import { Outlet, useMatches } from 'react-router-dom';
import { useMemo } from 'react';

import { TopBar } from '@/components/navigation/TopBar';
import { StarfieldLayer } from '@/engine/starfield';
import { useDocumentTitle } from '@/shared/hooks/useDocumentTitle';

import { useMotionPreference } from '../providers/useMotionPreference';
import { isRouteMeta, type RouteMeta } from '../router/route-meta';
import styles from './RootLayout.module.css';

/**
 * 全站骨架：星空底层 → 顶栏 → 页面内容 → 页脚。
 * 页面只提供内容，视口结构与安全区在这里统一处理。
 *
 * 动效偏好在装配层读取一次，再以属性形式传给引擎；
 * engine/ 不允许反向依赖 app/。
 */
export function RootLayout() {
  const matches = useMatches();
  const { reducedMotion } = useMotionPreference();

  const meta = useMemo<RouteMeta | undefined>(() => {
    for (let index = matches.length - 1; index >= 0; index -= 1) {
      const handle = matches[index]?.handle;
      if (isRouteMeta(handle)) {
        return handle;
      }
    }
    return undefined;
  }, [matches]);

  useDocumentTitle(meta?.title);

  return (
    <div className={styles.shell}>
      <a className="memoria-skip-link" href="#main">
        跳到主内容
      </a>

      <StarfieldLayer reducedMotion={reducedMotion} />
      <TopBar />

      <main id="main" className={styles.main} tabIndex={-1}>
        <Outlet />
      </main>

      <footer className={styles.footer}>
        <span className={styles.footerBrand}>MEMORIA</span>
        <span className={styles.footerDot} aria-hidden="true" />
        <span className={styles.footerMeta}>
          {meta ? `${meta.stage} · ${meta.navLabel}` : '工程骨架'}
        </span>
        <span className={styles.footerDot} aria-hidden="true" />
        <span className={styles.footerMeta}>所有能力按阶段开放</span>
      </footer>
    </div>
  );
}
