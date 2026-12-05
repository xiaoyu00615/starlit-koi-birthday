import { PageFrame } from '@/components/common/PageFrame';
import { PageIntro } from '@/components/common/PageIntro';
import { StageBadge } from '@/components/common/StageBadge';
import { Button } from '@/components/common/Button';
import { paths } from '@/app/router/paths';

import { OrbitPreview } from './OrbitPreview';
import styles from './StarJourneyPage.module.css';

const JOURNEY_NOTES = [
  { term: '惯性漂移', detail: '星层随指针与滚动缓慢滞后，制造深度。' },
  { term: '视差星图', detail: '远景星尘、近景光斑分层渲染，避免平面感。' },
  { term: '场景转场', detail: '从首页到银河入口的一次连续运镜。' },
];

/**
 * 星轨穿梭（M01）。
 * 本轮只交付页面骨架与示意图，不接入 Three.js / GSAP。
 */
export function StarJourneyPage() {
  return (
    <PageFrame align="center" className={styles.page}>
      <div className={styles.layout}>
        <PageIntro
          eyebrow="Star Trail · 星轨穿梭"
          title="沿着光走，别急着抵达"
          lede="星轨是 MEMORIA 的过渡语汇：它把一次访问变成一段旅程，让进入星域之前先有一段可以呼吸的路。"
          badge={<StageBadge stage="M01" label="待接入引擎" />}
        >
          <Button to={paths.entry}>继续前往银河入口</Button>
          <Button to={paths.home} variant="ghost">
            回到首页
          </Button>
        </PageIntro>

        <div className={styles.visual}>
          <OrbitPreview />
        </div>
      </div>

      <dl className={styles.notes}>
        {JOURNEY_NOTES.map((note) => (
          <div key={note.term} className={styles.note}>
            <dt className={styles.term}>{note.term}</dt>
            <dd className={styles.detail}>{note.detail}</dd>
          </div>
        ))}
      </dl>
    </PageFrame>
  );
}
