import styles from './OrbitPreview.module.css';

/**
 * 星轨示意图（M01 将由真实引擎替换）。
 * 纯 SVG + 设计变量，不含动画逻辑；这里只负责表达「轨道交叠」的空间感。
 */
export function OrbitPreview() {
  return (
    <svg
      className={styles.svg}
      viewBox="0 0 640 360"
      role="img"
      aria-label="三条交叠的星轨与一颗沿轨道运行的星"
    >
      <g fill="none">
        <ellipse
          className={styles.orbitOuter}
          cx="320"
          cy="180"
          rx="282"
          ry="98"
          transform="rotate(-12 320 180)"
        />
        <ellipse
          className={styles.orbitMid}
          cx="320"
          cy="180"
          rx="212"
          ry="70"
          transform="rotate(14 320 180)"
        />
        <ellipse className={styles.orbitInner} cx="320" cy="180" rx="142" ry="46" />
      </g>

      <circle className={styles.coreGlow} cx="320" cy="180" r="26" />
      <circle className={styles.core} cx="320" cy="180" r="3.4" />

      <g className={styles.runner}>
        <circle className={styles.runnerGlow} cx="543" cy="196" r="14" />
        <circle className={styles.runnerCore} cx="543" cy="196" r="3" />
      </g>
    </svg>
  );
}
