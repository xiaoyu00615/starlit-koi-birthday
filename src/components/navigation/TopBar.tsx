import { useContext } from 'react';
import { Link, NavLink } from 'react-router-dom';

import { paths } from '@/app/router/paths';
import { JourneyContext } from '@/features/journey/state/journey-context';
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

/**
 * G21 简化流程导航：不自由探索——隐藏银河入口/探索，
 * 只留星轨与登录（终局「进入登录」是正式入口，顶栏同步）。
 */
const G21_NAV_ITEMS: NavItem[] = [
  { to: paths.journey, label: '星轨' },
  { to: paths.login, label: '登录' },
];

/** 全站顶栏：品牌 + 一级导航。二级导航后续由各页自行承担。 */
export function TopBar() {
  // 可选读取：无 Provider 的孤立渲染（测试/故事）不抛错。
  const journey = useContext(JourneyContext);
  const navItems = journey?.labCandidate === 'G21' || journey?.labCandidate === 'G22' ? G21_NAV_ITEMS : NAV_ITEMS;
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
            {navItems.map((item) => (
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
