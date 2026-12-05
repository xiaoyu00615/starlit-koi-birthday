import { PageFrame } from '@/components/common/PageFrame';
import { PageIntro } from '@/components/common/PageIntro';
import { StageBadge } from '@/components/common/StageBadge';
import { Panel } from '@/components/common/Panel';
import { Button } from '@/components/common/Button';
import { EmptyState } from '@/components/feedback/EmptyState';
import { paths } from '@/app/router/paths';

import styles from './DashboardPage.module.css';

const STARS = [
  {
    key: 'memories',
    title: '记忆星群',
    description: '每一段被收存的时刻，会成为星群里的一颗星。',
    hint: 'M06 开放',
  },
  {
    key: 'gifts',
    title: '礼物星带',
    description: '你送出的与收到的礼物，会沿星带排成一条可回望的轨迹。',
    hint: 'M08 开放',
  },
  {
    key: 'permissions',
    title: '权限星环',
    description: '决定哪些星对谁可见，以及谁能走进你的星域。',
    hint: 'M05 开放',
  },
];

/**
 * 个人星域大厅（M06）。
 * 本轮只交付大厅的三块结构位，全部以空态呈现，不伪造用户数据。
 */
export function DashboardPage() {
  return (
    <PageFrame align="top" className={styles.page}>
      <PageIntro
        eyebrow="Dashboard · 个人星域"
        title="你的星域，正在成形"
        lede="大厅由三块星区组成：记忆、礼物与权限。它们会在后续阶段依次点亮。"
        badge={<StageBadge stage="M06" label="大厅待建设" />}
      />

      <div className={styles.grid}>
        {STARS.map((star) => (
          <Panel key={star.key}>
            <EmptyState
              title={star.title}
              description={star.description}
              hint={star.hint}
            />
          </Panel>
        ))}
      </div>

      <Panel tone="quiet" className={styles.notice}>
        <p className={styles.noticeText}>
          当前没有真实账号体系，这一页仅展示大厅结构。登录与权限完成之前，任何访问都不会写入数据。
        </p>
        <Button to={paths.entry} variant="quiet" size="sm">
          返回银河入口 →
        </Button>
      </Panel>
    </PageFrame>
  );
}
