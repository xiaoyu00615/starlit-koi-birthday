import { useLayoutEffect } from 'react';

import { Button } from '@/components/common/Button';
import { cx } from '@/shared/utils/cx';

import { recordFallbackMark } from '../state/fallback-timeline';
import type { StarNode } from '../types';

import styles from './NodeReveal.module.css';

type NodeRevealProps = {
  node: StarNode;
  blessing: string;
  progressLabel: string;
  /** 七颗是否全部点亮：决定按钮是「继续探索」还是「完成旅程」。 */
  canComplete: boolean;
  onAdvance: () => void;
  onOpenMap: () => void;
  /** 星图打开时让出左侧栏位：目录与揭晓同占一列，同时出现会盖住节点标题。 */
  obscured?: boolean;
};

/**
 * 抵达后的揭晓面板。
 *
 * 文字从右侧 / 底部渐入，与星体点亮同步（引擎在点亮动画过半时才通知，
 * 所以这里不需要自己算延迟）。
 */
export function NodeReveal({
  node,
  blessing,
  progressLabel,
  canComplete,
  onAdvance,
  onOpenMap,
  obscured = false,
}: NodeRevealProps) {
  const index = String(node.routeMetadata.step).padStart(2, '0');

  // 「揭晓渲染」是第 8 个时刻：DOM 提交完成、浏览器即将绘制。
  // 与 `due`（定时器到期）的差即 React 提交 + DOM 更新延迟，单独统计。
  useLayoutEffect(() => {
    recordFallbackMark('reveal-render');
  }, [node.id]);

  return (
    <section
      className={cx(styles.panel, obscured && styles.obscured)}
      aria-labelledby="node-reveal-title"
      data-testid="node-reveal"
      data-node-id={node.id}
      aria-hidden={obscured || undefined}
      inert={obscured || undefined}
    >
      <div className={styles.inner}>
        <p className={styles.meta}>
          <span className={styles.index}>{index}</span>
          <span className={styles.metaDivider} aria-hidden="true" />
          <span className={styles.progress}>{progressLabel}</span>
          <span className={styles.metaDivider} aria-hidden="true" />
          <span className={styles.caption}>{node.routeMetadata.caption}</span>
        </p>

        {/* 页面级 h1 是「星轨穿梭」（视觉隐藏）；节点标题作为二级标题，避免一页两个 h1。 */}
        <h2 className={styles.title} id="node-reveal-title">
          {node.title}
        </h2>

        <p className={styles.essence}>{node.essence}</p>

        <blockquote className={styles.blessing}>
          <p className={styles.blessingText}>{blessing}</p>
        </blockquote>

        <p className={styles.description}>{node.description}</p>

        <div className={styles.actions}>
          <Button onClick={onAdvance}>{canComplete ? '完成旅程' : '继续探索'}</Button>
          <button type="button" className={styles.mapLink} onClick={onOpenMap}>
            自由探索
          </button>
        </div>
      </div>
    </section>
  );
}
