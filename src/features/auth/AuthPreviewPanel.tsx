import { Panel } from '@/components/common/Panel';

import styles from './AuthPreviewPanel.module.css';

export type AuthCapability = {
  title: string;
  detail: string;
};

type AuthPreviewPanelProps = {
  heading: string;
  capabilities: AuthCapability[];
  note: string;
};

/**
 * 认证能力预告面板。
 * M00 不提供任何真实认证：这里只陈列 M04 要交付的能力，不渲染可提交表单，
 * 避免出现「看起来能登录、实际不生效」的假认证。
 */
export function AuthPreviewPanel({ heading, capabilities, note }: AuthPreviewPanelProps) {
  return (
    <Panel tone="raised" className={styles.panel}>
      <span className={styles.tag}>Not yet · 待接入</span>
      <h2 className={styles.heading}>{heading}</h2>
      <ul className={styles.list}>
        {capabilities.map((capability) => (
          <li key={capability.title} className={styles.item}>
            <span className={styles.marker} aria-hidden="true" />
            <div className={styles.itemBody}>
              <span className={styles.itemTitle}>{capability.title}</span>
              <span className={styles.itemDetail}>{capability.detail}</span>
            </div>
          </li>
        ))}
      </ul>
      <p className={styles.note}>{note}</p>
    </Panel>
  );
}
