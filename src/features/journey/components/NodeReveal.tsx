import { useLayoutEffect } from 'react';

import { Button } from '@/components/common/Button';
import { cx } from '@/shared/utils/cx';

import { recordFallbackMark } from '../state/fallback-timeline';
import type { StarNode } from '../types';

import styles from './NodeReveal.module.css';

export type PlanetRevealInfo = {
  name: string;
  epithet: string;
  intro: string;
  typeLabel: string;
};

type NodeRevealProps = {
  /** G22 行星档案：传入时标题/介绍展示行星而非固定节点文案。 */
  planet?: PlanetRevealInfo;
  node: StarNode;
  blessing: string;
  progressLabel: string;
  /** 七颗是否全部点亮：决定按钮是「继续探索」还是「完成旅程」。 */
  canComplete: boolean;
  onAdvance: () => void;
  onOpenMap: () => void;
  /**
   * G20 导航：上一个/下一个（普通沿线飞行）+ 看全景。
   * 传入即启用 G20 模式：不展示「完成旅程」早选项，
   * 介绍抵达后常显直到离开（星图打开也不遮）。
   */
  g20Nav?: {
    onPrev: (() => void) | null;
    onNext: (() => void) | null;
    onOverview: (() => void) | null;
    /** 最后一颗且终局将拉起：提示等待，不展示选项。 */
    finalePending: boolean;
  };
  /**
   * G21 简化流程导航：只能向前——只有「下一个」，
   * 无上一个/自由探索/看全景；介绍常显（同 G20）。
   * 最后一颗只提示镜头拉起，终局面板随后展示。
   */
  g21Nav?: {
    onNext: (() => void) | null;
    finalePending: boolean;
  };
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
  g20Nav,
  g21Nav,
  planet,
}: NodeRevealProps) {
  // G20/G21 介绍常显：星图打开不遮介绍（直到离开节点才消失）。
  const effectiveObscured = g20Nav || g21Nav ? false : obscured;
  const index = String(node.routeMetadata.step).padStart(2, '0');

  // 「揭晓渲染」是第 8 个时刻：DOM 提交完成、浏览器即将绘制。
  // 与 `due`（定时器到期）的差即 React 提交 + DOM 更新延迟，单独统计。
  useLayoutEffect(() => {
    recordFallbackMark('reveal-render');
  }, [node.id]);

  return (
    <section
      className={cx(styles.panel, effectiveObscured && styles.obscured)}
      aria-labelledby="node-reveal-title"
      data-testid="node-reveal"
      data-node-id={node.id}
      aria-hidden={effectiveObscured || undefined}
      inert={effectiveObscured || undefined}
      data-persistent={g20Nav || g21Nav ? 'true' : undefined}
    >
      <div className={styles.inner}>
        <p className={styles.meta}>
          <span className={styles.index}>{index}</span>
          <span className={styles.metaDivider} aria-hidden="true" />
          <span className={styles.progress}>{progressLabel}</span>
          <span className={styles.metaDivider} aria-hidden="true" />
          <span className={styles.caption}>{planet ? planet.typeLabel : node.routeMetadata.caption}</span>
        </p>

        {/* 页面级 h1 是「星轨穿梭」（视觉隐藏）；节点标题作为二级标题，避免一页两个 h1。 */}
        <h2 className={styles.title} id="node-reveal-title" data-planet-name={planet?.name}>
          {planet ? planet.name : node.title}
        </h2>

        <p className={styles.essence}>{planet ? planet.epithet : node.essence}</p>

        <blockquote className={styles.blessing}>
          <p className={styles.blessingText}>{blessing}</p>
        </blockquote>

        <p className={styles.description}>{planet ? planet.intro : node.description}</p>

        {g21Nav ? (
          <div className={styles.actions}>
            {g21Nav.onNext ? (
              <Button onClick={g21Nav.onNext} data-testid="node-next">
                下一个 →
              </Button>
            ) : null}
            {g21Nav.finalePending ? (
              <span className={styles.finaleHint} data-testid="finale-pending">
                镜头正在拉起看全图…
              </span>
            ) : null}
          </div>
        ) : g20Nav ? (
          <div className={styles.actions}>
            <button
              type="button"
              className={styles.mapLink}
              onClick={g20Nav.onPrev ?? undefined}
              disabled={!g20Nav.onPrev}
              data-testid="node-prev"
            >
              ← 上一个
            </button>
            <button
              type="button"
              className={styles.mapLink}
              onClick={g20Nav.onNext ?? undefined}
              disabled={!g20Nav.onNext}
              data-testid="node-next"
            >
              下一个 →
            </button>
            <button type="button" className={styles.mapLink} onClick={onOpenMap}>
              自由探索
            </button>
            {g20Nav.onOverview ? (
              <button
                type="button"
                className={styles.mapLink}
                onClick={g20Nav.onOverview}
                data-testid="node-overview"
              >
                看全景
              </button>
            ) : null}
            {g20Nav.finalePending ? (
              <span className={styles.finaleHint} data-testid="finale-pending">
                镜头正在拉起看全图…
              </span>
            ) : null}
          </div>
        ) : (
          <div className={styles.actions}>
            <Button onClick={onAdvance}>{canComplete ? '完成旅程' : '继续探索'}</Button>
            <button type="button" className={styles.mapLink} onClick={onOpenMap}>
              自由探索
            </button>
          </div>
        )}
      </div>
    </section>
  );
}
