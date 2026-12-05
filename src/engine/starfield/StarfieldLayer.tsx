import { useMemo, type CSSProperties } from 'react';

import { useMotionPreference } from '@/app/providers/useMotionPreference';

import { generateStars } from './generateStars';
import styles from './StarfieldLayer.module.css';

const STAR_COUNT = 140;
const STAR_SEED = 20251205;

/**
 * 全站底层星空。
 * 纯 DOM + CSS 动画（不引入 three.js，本轮不承担 3D 渲染职责）。
 * - 指针事件穿透，不阻塞交互。
 * - 减少动效时只保留静态星点。
 */
export function StarfieldLayer() {
  const { reducedMotion } = useMotionPreference();
  const stars = useMemo(() => generateStars(STAR_COUNT, STAR_SEED), []);

  return (
    <div className={styles.layer} aria-hidden="true" data-motion={reducedMotion ? 'static' : 'alive'}>
      <div className={styles.nebulaWarm} />
      <div className={styles.nebulaCool} />
      <div className={styles.stars}>
        {stars.map((star) => {
          const style = {
            left: `${star.x}%`,
            top: `${star.y}%`,
            width: `${star.size}px`,
            height: `${star.size}px`,
            animationDelay: `${star.twinkleDelay}s`,
            animationDuration: `${star.twinkleDuration}s`,
            '--star-opacity': star.opacity,
          } as CSSProperties;

          return <span key={star.id} className={styles.star} style={style} />;
        })}
      </div>
    </div>
  );
}
