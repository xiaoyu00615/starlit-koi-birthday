import { Button } from '@/components/common/Button';
import { paths } from '@/app/router/paths';

import { useJourney } from '../state/useJourney';

import styles from './CompletionPanel.module.css';

/**
 * 旅程完成。
 * 不弹庆祝彩带，也不刷成绩——只把七颗星留在地图上，给一个继续往下走的入口。
 */
export function CompletionPanel() {
  const { arrivedCount, orderedNodes, restart, labCandidate } = useJourney();

  return (
    <section className={styles.panel} aria-labelledby="journey-complete-title" data-testid="journey-complete">
      <div className={styles.inner}>
        <p className={styles.eyebrow}>七颗星都已点亮</p>

        <h2 className={styles.title} id="journey-complete-title">
          旅程到这里，但星图还在。
        </h2>

        <p className={styles.body}>
          你已经走过 {arrivedCount} 颗星。它们不会熄灭——下次回到这里，它们仍按你走过的顺序亮着。
          真正的星域还在前面：那里可以收存照片、声音和故事。
        </p>

        <ul className={styles.stars} aria-label="本次点亮的星">
          {orderedNodes.map((node) => (
            <li key={node.id} className={styles.star}>
              <span className={styles.starDot} aria-hidden="true" />
              <span className={styles.starTitle}>{node.title}</span>
            </li>
          ))}
        </ul>

        {labCandidate === 'G20' ? (
          <p className={styles.body} data-testid="g20-direct-hint">
            点击任意一颗星，镜头会直接转过去飞到它身边；到节点后用「上一个 / 下一个」则沿星轨普通飞行，介绍会一直留着。
          </p>
        ) : null}

        <div className={styles.actions}>
          <Button to={paths.entry}>进入银河入口</Button>
          <button type="button" className={styles.again} onClick={restart}>
            换一条路线再走一次
          </button>
        </div>
      </div>
    </section>
  );
}
