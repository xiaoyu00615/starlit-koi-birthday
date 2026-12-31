import { PageFrame } from '@/components/common/PageFrame';
import { PageIntro } from '@/components/common/PageIntro';
import { StageBadge } from '@/components/common/StageBadge';
import { Button } from '@/components/common/Button';
import { AuthForm } from '@/features/auth/AuthForm';
import { paths } from '@/app/router/paths';

import styles from './RegisterPage.module.css';

/**
 * 注册页（G21）。
 * 与登录共用表单与模拟服务；真实注册（邮箱验证/首次
 * 引导）随后端接入一并落地，当前明示本地模拟。
 */
export function RegisterPage() {
  return (
    <PageFrame align="center" className={styles.page}>
      <div className={styles.layout}>
        <PageIntro
          eyebrow="Create · 注册"
          title="认领一颗属于你的星"
          lede="星域从一颗星开始。创建之后，你的记忆星群、礼物星带与内容游戏进度，都会收存在这里。"
          badge={<StageBadge stage="G21" label="本地模拟注册" />}
        >
          <Button to={paths.journey} variant="ghost">
            回到星轨
          </Button>
        </PageIntro>

        <AuthForm mode="sign-up" />
      </div>
    </PageFrame>
  );
}
