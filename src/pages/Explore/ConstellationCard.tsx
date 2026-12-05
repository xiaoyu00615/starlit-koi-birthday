import { Panel } from '@/components/common/Panel';

import styles from './ConstellationCard.module.css';

export type ConstellationVariant = 'a' | 'b' | 'c';

const NODES: Record<ConstellationVariant, Array<[number, number]>> = {
  a: [
    [10, 42],
    [30, 20],
    [52, 34],
    [70, 14],
    [88, 30],
  ],
  b: [
    [12, 20],
    [34, 44],
    [56, 26],
    [76, 48],
    [90, 22],
  ],
  c: [
    [14, 52],
    [30, 28],
    [50, 46],
    [66, 18],
    [86, 36],
  ],
};

type ConstellationCardProps = {
  variant: ConstellationVariant;
  title: string;
  description: string;
  meta: string;
};

/** 示例星域卡片：图形是装饰，标题与说明明确标注为示例，不代表真实数据。 */
export function ConstellationCard({ variant, title, description, meta }: ConstellationCardProps) {
  const nodes = NODES[variant];
  const path = nodes.map(([x, y]) => `${x},${y}`).join(' ');

  return (
    <Panel className={styles.card}>
      <span className={styles.tag}>Sample · 示例</span>
      <svg className={styles.figure} viewBox="0 0 100 64" role="presentation" focusable="false">
        <polyline className={styles.link} points={path} />
        {nodes.map(([x, y]) => (
          <circle key={`${x}-${y}`} className={styles.node} cx={x} cy={y} r="1.6" />
        ))}
      </svg>
      <h2 className={styles.title}>{title}</h2>
      <p className={styles.description}>{description}</p>
      <span className={styles.meta}>{meta}</span>
    </Panel>
  );
}
