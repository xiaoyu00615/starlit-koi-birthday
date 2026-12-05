import { Suspense, lazy, useMemo } from 'react';
import { Outlet, useLocation, useMatches } from 'react-router-dom';

import { TopBar } from '@/components/navigation/TopBar';
import { StarfieldLayer } from '@/engine/starfield';
import { useDocumentTitle } from '@/shared/hooks/useDocumentTitle';

import { useMotionPreference } from '../providers/useMotionPreference';
import { paths } from '../router/paths';
import { isRouteMeta, type RouteMeta } from '../router/route-meta';
import styles from './RootLayout.module.css';

/**
 * 三维舞台按需加载：three.js 只在沉浸页出现，
 * 登录 / 注册 / 礼物等页面不会把它拖进首屏包。
 */
const JourneyStage = lazy(async () => {
  const module = await import('@/app/stage/JourneyStage');
  return { default: module.JourneyStage };
});

/** 需要三维舞台的路由：首页与星轨页共用同一个场景实例。 */
const IMMERSIVE_PATHS = new Set<string>([paths.home, paths.journey]);

/**
 * 全站骨架：星空底层 → 三维舞台 → 顶栏 → 页面内容 → 页脚。
 * 页面只提供内容，视口结构与安全区在这里统一处理。
 *
 * 动效偏好在装配层读取一次，再以属性形式传给引擎；
 * engine/ 不允许反向依赖 app/。
 */
export function RootLayout() {
  const matches = useMatches();
  const location = useLocation();
  const { reducedMotion } = useMotionPreference();

  const immersive = IMMERSIVE_PATHS.has(location.pathname);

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
    <div className={styles.shell} data-immersive={immersive ? 'true' : undefined}>
      <a className="memoria-skip-link" href="#main">
        跳到主内容
      </a>

      <StarfieldLayer reducedMotion={reducedMotion} />

      {immersive ? (
        <Suspense fallback={null}>
          <JourneyStage reducedMotion={reducedMotion} />
        </Suspense>
      ) : null}

      <TopBar />

      <main
        id="main"
        className={styles.main}
        data-immersive={immersive ? 'true' : undefined}
        tabIndex={-1}
      >
        <Outlet />
      </main>

      {immersive ? null : (
        <footer className={styles.footer}>
          <span className={styles.footerBrand}>MEMORIA</span>
          <span className={styles.footerDot} aria-hidden="true" />
          <span className={styles.footerMeta}>
            {meta ? `${meta.stage} · ${meta.navLabel}` : '工程骨架'}
          </span>
          <span className={styles.footerDot} aria-hidden="true" />
          <span className={styles.footerMeta}>所有能力按阶段开放</span>
        </footer>
      )}
    </div>
  );
}
