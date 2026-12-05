import { PageFrame } from '@/components/common/PageFrame';
import { PageIntro } from '@/components/common/PageIntro';
import { StageBadge } from '@/components/common/StageBadge';
import { Button } from '@/components/common/Button';
import { paths } from '@/app/router/paths';

import styles from './StarIntroPage.module.css';

/**
 * 星光首页（M01 起承载完整的星轨开场）。
 * 本轮是全视口骨架：不滚动、不做三维动画，只确立版式与语气。
 */
export function StarIntroPage() {
  return (
    <PageFrame align="center" className={styles.page}>
      <div className={styles.aura} aria-hidden="true" />
      <div className={styles.ring} aria-hidden="true" />

      <PageIntro
        size="hero"
        align="center"
        eyebrow="Memoria · 星域记忆"
        title={
          <>
            把星光
            <br className={styles.titleBreak} />
            留给值得的人
          </>
        }
        lede="以星域为形，收存那些值得被记住的时刻。每一次相逢，都会在这里留下一颗只属于你的星。"
        badge={<StageBadge stage="M00" label="工程骨架" />}
      >
        <Button to={paths.entry}>进入银河入口</Button>
        <Button to={paths.journey} variant="ghost">
          先看看星轨
        </Button>
      </PageIntro>

      <p className={styles.footnote}>
        星轨引擎与开场动画将在 M01 接入，本页当前只呈现版式与氛围。
      </p>
    </PageFrame>
  );
}
