import { Button } from '@/components/common/Button';
import { paths } from '@/app/router/paths';

import { useJourney } from '../state/useJourney';

import styles from './JourneySkipped.module.css';

/**
 * 跳过旅程之后的界面。
 *
 * 关键点：**不假装走完了**。这里既没有「七颗星都已点亮」，
 * 也不会把进度补成 07 / 07——只如实说明走了几颗、可以回去接着走。
 */
export function JourneySkipped() {
  const { arrivedCount, progressLabel, restart } = useJourney();

  return (
    <section
      className={styles.panel}
      aria-labelledby="journey-skipped-title"
      data-testid="journey-skipped"
    >
      <div className={styles.inner}>
        <p className={styles.eyebrow}>{progressLabel} · 旅程已跳过</p>

        <h2 className={styles.title} id="journey-skipped-title">
          这趟先到这里。
        </h2>

        <p className={styles.body}>
          {arrivedCount > 0
            ? `你点亮了 ${arrivedCount} 颗星，它们都还亮着。星图随时可以回来重走，未点亮的那几颗也还在原位。`
            : '还没有点亮任何一颗星。星图随时可以回来重走。'}
        </p>

        <div className={styles.actions}>
          <Button to={paths.entry}>进入银河入口</Button>
          <button type="button" className={styles.again} onClick={restart}>
            重新开始旅程
          </button>
        </div>
      </div>
    </section>
  );
}
