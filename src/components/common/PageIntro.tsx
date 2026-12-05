import type { ReactNode } from 'react';

import { cx } from '@/shared/utils/cx';

import styles from './PageIntro.module.css';

type PageIntroProps = {
  title: ReactNode;
  eyebrow?: string;
  lede?: ReactNode;
  /** hero 用于星光首页，其余页面用 default。 */
  size?: 'default' | 'hero';
  align?: 'start' | 'center';
  badge?: ReactNode;
  children?: ReactNode;
};

/** 页面标题区：eyebrow → h1 → 说明 → 阶段标记 / 操作。 */
export function PageIntro({
  title,
  eyebrow,
  lede,
  size = 'default',
  align = 'start',
  badge,
  children,
}: PageIntroProps) {
  return (
    <header className={cx(styles.intro, styles[size], styles[align])}>
      {eyebrow ? <p className={styles.eyebrow}>{eyebrow}</p> : null}
      <h1 className={styles.title}>{title}</h1>
      {lede ? <p className={styles.lede}>{lede}</p> : null}
      {badge ? <div className={styles.badgeRow}>{badge}</div> : null}
      {children ? <div className={styles.actions}>{children}</div> : null}
    </header>
  );
}
