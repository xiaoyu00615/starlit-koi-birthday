import styles from './EmptyState.module.css';

type EmptyStateProps = {
  title: string;
  description: string;
  /** 右下角的阶段提示，例如「M06 开放」。 */
  hint?: string;
};

/** 空态：用于尚未开启的能力，明确标注阶段而不是伪造数据。 */
export function EmptyState({ title, description, hint }: EmptyStateProps) {
  return (
    <div className={styles.empty}>
      <span className={styles.orbit} aria-hidden="true">
        <span className={styles.core} />
      </span>
      <h3 className={styles.title}>{title}</h3>
      <p className={styles.description}>{description}</p>
      {hint ? <span className={styles.hint}>{hint}</span> : null}
    </div>
  );
}
