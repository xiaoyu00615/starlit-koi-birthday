import type { ReactNode } from 'react';
import { Link } from 'react-router-dom';

import { cx } from '@/shared/utils/cx';

import styles from './Button.module.css';

export type ButtonVariant = 'primary' | 'ghost' | 'quiet';
export type ButtonSize = 'md' | 'sm';

export type ButtonProps = {
  children: ReactNode;
  /** 传入时渲染为路由链接，否则渲染为按钮。 */
  to?: string;
  variant?: ButtonVariant;
  size?: ButtonSize;
  className?: string;
  onClick?: () => void;
  disabled?: boolean;
  'aria-label'?: string;
  'data-testid'?: string;
  /** 表单提交按钮传 'submit'；缺省 'button' 不触发表单提交。 */
  type?: 'button' | 'submit';
};

/**
 * 全站唯一按钮。
 * 链接型与操作型共用一个视觉体系，避免出现两套按钮样式。
 */
export function Button({
  children,
  to,
  variant = 'primary',
  size = 'md',
  className,
  onClick,
  disabled,
  'aria-label': ariaLabel,
  'data-testid': dataTestId,
  type = 'button',
}: ButtonProps) {
  const classes = cx(styles.button, styles[variant], styles[size], className);

  if (to) {
    return (
      <Link to={to} className={classes} onClick={onClick} aria-label={ariaLabel} data-testid={dataTestId}>
        {children}
      </Link>
    );
  }

  return (
    <button
      type={type}
      className={classes}
      onClick={onClick}
      disabled={disabled}
      aria-label={ariaLabel}
      data-testid={dataTestId}
    >
      {children}
    </button>
  );
}
