import { PageFrame } from '@/components/common/PageFrame';
import { PageIntro } from '@/components/common/PageIntro';
import { StageBadge } from '@/components/common/StageBadge';
import { Button } from '@/components/common/Button';
import { AuthPreviewPanel } from '@/features/auth/AuthPreviewPanel';
import { paths } from '@/app/router/paths';

import styles from './LoginPage.module.css';

/**
 * 登录页骨架（M04 接入真实认证）。
 * 本轮刻意不放置可提交表单：没有认证，就没有假认证。
 */
export function LoginPage() {
  return (
    <PageFrame align="center" className={styles.page}>
      <div className={styles.layout}>
        <PageIntro
          eyebrow="Sign in · 登录"
          title="回到你的星域"
          lede="已经有星域的人，从这里继续。你的记忆星群、礼物星带与权限设置都还在原来的位置。"
          badge={<StageBadge stage="M04" label="认证待接入" />}
        >
          <Button to={paths.entry} variant="ghost">
            返回银河入口
          </Button>
          <Button to={paths.explore}>先以游客身份探索</Button>
        </PageIntro>

        <AuthPreviewPanel
          heading="登录方式将支持"
          capabilities={[
            { title: '邮箱 + 密码', detail: '基础登录方式，支持记住这台设备。' },
            { title: '微信扫码', detail: '手机端直接唤起，桌面端扫码确认。' },
            { title: '一次性登录链接', detail: '忘记密码时，用邮件里的一次性链接进入。' },
          ]}
          note="当前为工程骨架，页面不接收、不存储任何凭据。真实认证在 M04 与 Supabase 一并接入。"
        />
      </div>
    </PageFrame>
  );
}
