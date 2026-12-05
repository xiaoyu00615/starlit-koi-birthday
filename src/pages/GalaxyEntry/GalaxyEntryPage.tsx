import { PageFrame } from '@/components/common/PageFrame';
import { PageIntro } from '@/components/common/PageIntro';
import { StageBadge } from '@/components/common/StageBadge';
import { paths } from '@/app/router/paths';

import { EntryCard } from './EntryCard';
import styles from './GalaxyEntryPage.module.css';

/**
 * 银河入口：三种身份的岔路。
 * M00 只有「游客探索」真实可用，登录与注册明确标注 M04。
 */
export function GalaxyEntryPage() {
  return (
    <PageFrame align="top" className={styles.page}>
      <PageIntro
        eyebrow="Galaxy Entry · 银河入口"
        title="从这里，进入你的星域"
        lede="星域按身份分流：回来的人、第一次来的人、只是想看看的人，各有一条安静的路。"
        badge={<StageBadge stage="M00" label="路由骨架" />}
      />

      <ul className={styles.grid}>
        <li>
          <EntryCard
            to={paths.login}
            label="Return"
            title="登录"
            description="回到你已经布置好的星域，继续收存那些还没有归档的时刻。"
            meta="M04 开放"
          />
        </li>
        <li>
          <EntryCard
            to={paths.register}
            label="Begin"
            title="注册"
            description="认领一颗属于你的星，从第一次点亮开始，慢慢长成完整的星域。"
            meta="M04 开放"
          />
        </li>
        <li>
          <EntryCard
            to={paths.explore}
            label="Wander"
            title="游客探索"
            description="不需要账号，先看看别人留下的星，再决定要不要在这里停靠。"
            meta="现在可用"
            available
          />
        </li>
      </ul>
    </PageFrame>
  );
}
