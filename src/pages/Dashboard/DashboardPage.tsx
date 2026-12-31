import { useState } from 'react';
import { useNavigate } from 'react-router-dom';

import { PageFrame } from '@/components/common/PageFrame';
import { PageIntro } from '@/components/common/PageIntro';
import { StageBadge } from '@/components/common/StageBadge';
import { Panel } from '@/components/common/Panel';
import { Button } from '@/components/common/Button';
import { EmptyState } from '@/components/feedback/EmptyState';
import { authService } from '@/features/auth/auth-service';
import { paths } from '@/app/router/paths';

import styles from './DashboardPage.module.css';

/**
 * 后续内容 / 游戏入口骨架（G21 登录后落点）。
 * 每块都是下一阶段的结构位：先有设计感的占位与说明，
 * 内容与玩法随后端与产品设计逐块点亮，不伪造数据。
 */
const ENTRIES = [
  {
    key: 'game',
    title: '星域内容游戏',
    description: '登录后的主玩法入口：沿星图继续探索、收集与解锁新的星区故事。',
    hint: '下一阶段 · 玩法待定',
  },
  {
    key: 'memories',
    title: '记忆星群',
    description: '每一段被收存的时刻，会成为星群里的一颗星，照片、声音与故事都在这里。',
    hint: '后续开放',
  },
  {
    key: 'gifts',
    title: '礼物星带',
    description: '你送出的与收到的礼物，会沿星带排成一条可回望的轨迹。',
    hint: '后续开放',
  },
  {
    key: 'permissions',
    title: '权限星环',
    description: '决定哪些星对谁可见，以及谁能走进你的星域。',
    hint: '随后端接入',
  },
  {
    key: 'journey',
    title: '重走七星旅程',
    description: '从空星空再次出发，沿星轨一直向前，最后在完整星图前停下。',
    hint: '现在就可以走',
  },
  {
    key: 'settings',
    title: '星域设置',
    description: '星域名字、气质与登录方式，都将在后端接入后在这里管理。',
    hint: '随后端接入',
  },
] as const;

/**
 * 个人星域大厅（G21：登录后入口骨架）。
 * 有会话（本地模拟）显示用户与入口卡；无会话引导登录，
 * 不展示假数据。退出清除本地模拟会话。
 */
export function DashboardPage() {
  const navigate = useNavigate();
  const [session, setSession] = useState(() => authService.getSession());

  const handleSignOut = async () => {
    await authService.signOut();
    setSession(null);
    navigate(paths.login);
  };

  if (!session) {
    return (
      <PageFrame align="center" className={styles.page}>
        <PageIntro
          eyebrow="Dashboard · 个人星域"
          title="先登录，再进入你的星域"
          lede="这里是登录后的内容与游戏入口。当前为本地模拟登录，任意合法邮箱 + 8 位以上密码即可进入看看骨架。"
          badge={<StageBadge stage="G21" label="本地模拟登录" />}
        >
          <Button to={paths.login} data-testid="dashboard-to-login">
            进入登录
          </Button>
          <Button to={paths.journey} variant="ghost">
            先走七星旅程
          </Button>
        </PageIntro>
      </PageFrame>
    );
  }

  return (
    <PageFrame align="top" className={styles.page}>
      <PageIntro
        eyebrow="Dashboard · 个人星域"
        title={`${session.user.displayName}，你的星域亮着`}
        lede="七星旅程已经走完。接下来的内容与游戏会从这里展开——先看入口骨架，逐块点亮。"
        badge={<StageBadge stage="G21" label="入口骨架 · 本地模拟会话" />}
      >
        <span className={styles.sessionMeta} data-testid="dashboard-session">
          {session.user.email}（本地模拟会话，未接后端）
        </span>
        <Button to={paths.journey} variant="ghost" size="sm">
          回到星轨
        </Button>
        <Button variant="quiet" size="sm" onClick={handleSignOut} data-testid="dashboard-sign-out">
          退出登录
        </Button>
      </PageIntro>

      <div className={styles.grid}>
        {ENTRIES.map((entry) => (
          <Panel key={entry.key}>
            <EmptyState
              title={entry.title}
              description={entry.description}
              hint={entry.hint}
            />
            {entry.key === 'journey' ? (
              <Button to={paths.journey} variant="quiet" size="sm">
                开始旅程 →
              </Button>
            ) : null}
          </Panel>
        ))}
      </div>

      <Panel tone="quiet" className={styles.notice}>
        <p className={styles.noticeText}>
          当前会话是本地模拟（只存邮箱与过期时间，不存密码）。
          真实账号、数据与游戏进度将在后端接入后启用，入口结构已预留。
        </p>
      </Panel>
    </PageFrame>
  );
}
