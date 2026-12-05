import type { ReactNode } from 'react';

import { cx } from '@/shared/utils/cx';

import styles from './PageFrame.module.css';

type PageFrameProps = {
  children: ReactNode;
  /** 内容在视口中的垂直位置。 */
  align?: 'center' | 'top';
  /** 内容宽度：常规页面 / 长文阅读宽度。 */
  width?: 'content' | 'prose';
  className?: string;
};

/**
 * 页面外框：负责视口高度、安全区、横向留白与最大宽度。
 * 页面组件只关心自己的内容，不重复写这套布局。
 */
export function PageFrame({
  children,
  align = 'center',
  width = 'content',
  className,
}: PageFrameProps) {
  return (
    <div className={cx(styles.frame, styles[`align_${align}`], styles[`width_${width}`], className)}>
      {children}
    </div>
  );
}
