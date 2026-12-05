import { useMemo, type CSSProperties } from 'react';

import { generateStars } from './generateStars';
import styles from './StarfieldLayer.module.css';

const STAR_COUNT = 140;
const STAR_SEED = 20251205;

type StarfieldLayerProps = {
  /**
   * 系统是否要求减少动效。
   * 由装配层（app/layouts/RootLayout）读取偏好后显式传入，
   * 引擎层不反向依赖 app/，保持「依赖只能向下」。
   */
  reducedMotion: boolean;
};

/**
 * 全站底层星空。
 * 纯 DOM + CSS 动画（不引入 three.js，本轮不承担 3D 渲染职责）。
 * - 指针事件穿透，不阻塞交互。
 * - 减少动效时只保留静态星点。
 * - 无 React 上下文依赖：只接收属性，可在任意环境独立渲染与测试。
 */
export function StarfieldLayer({ reducedMotion }: StarfieldLayerProps) {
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
