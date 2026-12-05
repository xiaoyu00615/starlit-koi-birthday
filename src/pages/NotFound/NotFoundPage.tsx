import { PageFrame } from '@/components/common/PageFrame';
import { PageIntro } from '@/components/common/PageIntro';
import { Button } from '@/components/common/Button';
import { paths } from '@/app/router/paths';

import styles from './NotFoundPage.module.css';

/** 404：未命中的路由。仍保留品牌语气与两条可用出口。 */
export function NotFoundPage() {
  return (
    <PageFrame align="center" className={styles.page}>
      <p className={styles.code} aria-hidden="true">
        404
      </p>
      <PageIntro
        align="center"
        eyebrow="Lost Signal · 信号丢失"
        title="这颗星尚未被点亮"
        lede="你要找的页面不存在，或者还没有被创建。回头看看到光的那一条路吧。"
      >
        <Button to={paths.home}>回到星光首页</Button>
        <Button to={paths.entry} variant="ghost">
          从银河入口重来
        </Button>
      </PageIntro>
    </PageFrame>
  );
}
