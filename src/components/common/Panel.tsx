import type { ReactNode } from 'react';

import { cx } from '@/shared/utils/cx';

import styles from './Panel.module.css';

export type PanelTone = 'default' | 'raised' | 'quiet';

type PanelProps = {
  children: ReactNode;
  tone?: PanelTone;
  className?: string;
  /** 需要被读屏软件宣告时传入（例如错误提示）。 */
  role?: 'alert' | 'status';
};

/**
 * 面板块：低透明度描边 + 克制的暖金内高光。
 * 全站卡片类容器都复用它，避免每个页面自造一套。
 */
export function Panel({ children, tone = 'default', className, role }: PanelProps) {
  return (
    <div className={cx(styles.panel, styles[tone], className)} role={role}>
      {children}
    </div>
  );
}
