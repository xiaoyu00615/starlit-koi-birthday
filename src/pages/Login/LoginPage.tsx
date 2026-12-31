import { PageFrame } from '@/components/common/PageFrame';
import { PageIntro } from '@/components/common/PageIntro';
import { StageBadge } from '@/components/common/StageBadge';
import { Button } from '@/components/common/Button';
import { AuthForm } from '@/features/auth/AuthForm';
import { paths } from '@/app/router/paths';

import styles from './LoginPage.module.css';

/**
 * 登录页（G21 进入登录）。
 * 前端完整流程已打通（校验/状态反馈/会话/跳转），
 * 当前为本地模拟、未接后端，表单内明示；后端方案
 * （推荐 Supabase）与待决策项见 G21 报告。
 */
export function LoginPage() {
  return (
    <PageFrame align="center" className={styles.page}>
      <div className={styles.layout}>
        <PageIntro
          eyebrow="Sign in · 登录"
          title="回到你的星域"
          lede="七颗星已经走完，星图还亮着。登录之后，记忆、礼物与接下来的内容游戏，都会从这里继续。"
          badge={<StageBadge stage="G21" label="本地模拟登录" />}
        >
          <Button to={paths.journey} variant="ghost">
            回到星轨
          </Button>
        </PageIntro>

        <AuthForm mode="sign-in" />
      </div>
    </PageFrame>
  );
}
