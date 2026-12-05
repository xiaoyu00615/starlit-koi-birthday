import { Link, NavLink } from 'react-router-dom';

import { paths } from '@/app/router/paths';
import { cx } from '@/shared/utils/cx';

import { BrandMark } from './BrandMark';
import styles from './TopBar.module.css';

type NavItem = {
  to: string;
  label: string;
  /** 首页项在窄屏收起，品牌标识本身即可回到首页。 */
  home?: boolean;
};

const NAV_ITEMS: NavItem[] = [
  { to: paths.home, label: '星光首页', home: true },
  { to: paths.journey, label: '星轨' },
  { to: paths.entry, label: '银河入口' },
  { to: paths.explore, label: '探索' },
];

/** 全站顶栏：品牌 + 一级导航。二级导航后续由各页自行承担。 */
export function TopBar() {
  return (
    <header className={styles.bar}>
      <div className={styles.inner}>
        <Link to={paths.home} className={styles.brand} aria-label="MEMORIA 星光首页">
          <span className={styles.mark}>
            <BrandMark />
          </span>
          <span className={styles.wordmark}>MEMORIA</span>
        </Link>

        <nav className={styles.nav} aria-label="主导航">
          <ul className={styles.navList}>
            {NAV_ITEMS.map((item) => (
              <li key={item.to}>
                <NavLink
                  to={item.to}
                  end={item.to === paths.home}
                  className={({ isActive }) =>
                    cx(styles.navLink, isActive && styles.navLinkActive, item.home && styles.navLinkHome)
                  }
                >
                  {item.label}
                </NavLink>
              </li>
            ))}
          </ul>
        </nav>
      </div>
    </header>
  );
}
