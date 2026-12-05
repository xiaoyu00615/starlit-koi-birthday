import type { ReactNode } from 'react';

import { MotionPreferenceProvider } from './MotionPreferenceProvider';

/**
 * 应用级 Provider 组合点。
 * 后续阶段（主题、认证会话、数据缓存）在这里追加，页面不直接依赖 Provider。
 */
export function AppProviders({ children }: { children: ReactNode }) {
  return <MotionPreferenceProvider>{children}</MotionPreferenceProvider>;
}
