import { PageFrame } from '@/components/common/PageFrame';
import { PageIntro } from '@/components/common/PageIntro';
import { StageBadge } from '@/components/common/StageBadge';
import { Panel } from '@/components/common/Panel';
import { Button } from '@/components/common/Button';
import {
  CARD_CODE_EXAMPLE,
  describeCardCodeIssue,
} from '@/features/gift/cardCode';
import { paths } from '@/app/router/paths';

import { useGiftCard } from './useGiftCard';
import styles from './GiftPage.module.css';

/**
 * NFC 礼物页（M08 接入真实领取）。
 * 本轮完成三件事：卡码解析、合法 / 非法两种呈现、清楚的阶段说明。
 */
export function GiftPage() {
  const card = useGiftCard();

  return (
    <PageFrame align="center" width="prose" className={styles.page}>
      <PageIntro
        eyebrow="Gift · 星空礼物"
        title="一封来自星空的礼物"
        lede="有人把一段时刻封进了这张卡片。贴一贴，它就会在这里展开。"
        badge={<StageBadge stage="M08" label="领取逻辑待接入" />}
      />

      {card.status === 'valid' ? (
        <Panel tone="raised" className={styles.card}>
          <span className={styles.cardLabel}>Card Code · 礼物码</span>
          <p className={styles.code}>{card.code}</p>
          <ul className={styles.segments} aria-label="礼物码分段">
            {card.segments.map((segment) => (
              <li key={segment} className={styles.segment}>
                {segment}
              </li>
            ))}
          </ul>
          <p className={styles.hint}>
            礼物内容将在 M08 解锁。届时这里会按卡码读取祝福内容、赠送者与有效期，并留下一次领取记录。
          </p>
          <div className={styles.actions}>
            <Button to={paths.home} variant="ghost">
              回到星光首页
            </Button>
            <Button to={paths.explore} variant="quiet" size="sm">
              先去探索 →
            </Button>
          </div>
        </Panel>
      ) : (
        <Panel className={styles.card} role="alert">
          <span className={styles.cardLabelError}>Card Unreadable · 无法识别</span>
          <p className={styles.errorText}>{describeCardCodeIssue(card.issue)}</p>
          <p className={styles.hint}>
            礼物码示例：<code className={styles.example}>{CARD_CODE_EXAMPLE}</code>
          </p>
          <div className={styles.actions}>
            <Button to={paths.home}>回到星光首页</Button>
            <Button to={paths.explore} variant="ghost">
              去逛逛公开星域
            </Button>
          </div>
        </Panel>
      )}
    </PageFrame>
  );
}
