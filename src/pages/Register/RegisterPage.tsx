import { PageFrame } from '@/components/common/PageFrame';
import { PageIntro } from '@/components/common/PageIntro';
import { StageBadge } from '@/components/common/StageBadge';
import { Button } from '@/components/common/Button';
import { AuthPreviewPanel } from '@/features/auth/AuthPreviewPanel';
import { paths } from '@/app/router/paths';

import styles from './RegisterPage.module.css';

/**
 * 注册页骨架（M04 接入真实认证）。
 * 同样不提供可提交表单，注册流程与首次引导在 M04 / M05 一并设计。
 */
export function RegisterPage() {
  return (
    <PageFrame align="center" className={styles.page}>
      <div className={styles.layout}>
        <PageIntro
          eyebrow="Create · 注册"
          title="认领一颗属于你的星"
          lede="星域从一颗星开始。注册之后，你会经过一次简短的首次引导，决定它的名字与第一段记忆。"
          badge={<StageBadge stage="M04" label="认证待接入" />}
        >
          <Button to={paths.entry} variant="ghost">
            返回银河入口
          </Button>
          <Button to={paths.explore}>先看看公开星域</Button>
        </PageIntro>

        <AuthPreviewPanel
          heading="注册流程将包含"
          capabilities={[
            { title: '邮箱注册', detail: '邮箱验证后创建星域，可随时更换登录方式。' },
            { title: '微信授权', detail: '一次授权完成注册，不额外索取手机号。' },
            { title: '首次引导', detail: '为星域命名、选择气质，再点亮第一颗星。' },
          ]}
          note="当前为工程骨架，页面不接收、不存储任何凭据。真实注册在 M04 与 Supabase 一并接入，首次引导在 M05。"
        />
      </div>
    </PageFrame>
  );
}
