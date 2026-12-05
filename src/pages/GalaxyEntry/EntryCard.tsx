import { Link } from 'react-router-dom';

import { Panel } from '@/components/common/Panel';
import { cx } from '@/shared/utils/cx';

import styles from './EntryCard.module.css';

type EntryCardProps = {
  to: string;
  label: string;
  title: string;
  description: string;
  meta: string;
  /** 当前阶段真正可用的入口加亮显示。 */
  available?: boolean;
};

export function EntryCard({
  to,
  label,
  title,
  description,
  meta,
  available = false,
}: EntryCardProps) {
  return (
    <Link to={to} className={styles.link}>
      <Panel tone={available ? 'raised' : 'default'} className={styles.panel}>
        <span className={cx(styles.label, available && styles.labelAvailable)}>{label}</span>
        <h2 className={styles.title}>{title}</h2>
        <p className={styles.description}>{description}</p>
        <span className={styles.meta}>
          {meta}
          <span className={styles.arrow} aria-hidden="true">
            →
          </span>
        </span>
      </Panel>
    </Link>
  );
}
