import { cx } from '@/shared/utils/cx';

import styles from './StageBadge.module.css';

type StageBadgeProps = {
  /** 阶段编号，例如 M00。 */
  stage: string;
  /** 中文说明，例如「工程骨架」。 */
  label?: string;
  className?: string;
};

/** 阶段标记：让每个页面都诚实说明自己处在哪个里程碑。 */
export function StageBadge({ stage, label, className }: StageBadgeProps) {
  return (
    <span className={cx(styles.badge, className)}>
      <span className={styles.dot} aria-hidden="true" />
      <span className={styles.stage}>{stage}</span>
      {label ? <span className={styles.label}>{label}</span> : null}
    </span>
  );
}
