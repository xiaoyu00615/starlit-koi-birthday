import { PageFrame } from '@/components/common/PageFrame';
import { PageIntro } from '@/components/common/PageIntro';
import { StageBadge } from '@/components/common/StageBadge';
import { Button } from '@/components/common/Button';
import { paths } from '@/app/router/paths';

import { ConstellationCard } from './ConstellationCard';
import styles from './ExplorePage.module.css';

/**
 * 游客探索（M07）。
 * 本轮不接任何公开数据源，用明确标注的示例卡片占位，避免伪造真实内容。
 */
export function ExplorePage() {
  return (
    <PageFrame align="top" className={styles.page}>
      <PageIntro
        eyebrow="Explore · 游客探索"
        title="先看看别人的星"
        lede="这里会陈列被公开的星域。不需要账号，也不需要留下任何信息。"
        badge={<StageBadge stage="M07" label="探索待开放" />}
      />

      <div className={styles.grid}>
        <ConstellationCard
          variant="a"
          title="海边的七个傍晚"
          description="把七天日落收进同一条星轨，适合送给喜欢慢下来的人。"
          meta="示例 · M07"
        />
        <ConstellationCard
          variant="b"
          title="给未来的自己"
          description="写给一年后再打开的一封信，礼物卡会替收信人保管时间。"
          meta="示例 · M07"
        />
        <ConstellationCard
          variant="c"
          title="一间只在夜里开门的店"
          description="由陌生人的留言组成的星域，每次进入都会重新排列。"
          meta="示例 · M07"
        />
      </div>

      <div className={styles.footerRow}>
        <p className={styles.note}>
          以上均为示例，不来自真实用户。探索能力将在 M07 与公开权限规则一起上线。
        </p>
        <Button to={paths.entry} variant="quiet" size="sm">
          去银河入口 →
        </Button>
      </div>
    </PageFrame>
  );
}
