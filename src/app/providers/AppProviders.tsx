import type { ReactNode } from 'react';

import { JourneyProvider } from '@/features/journey/state/JourneyProvider';

import { MotionPreferenceProvider } from './MotionPreferenceProvider';

/**
 * 应用级 Provider 组合点。
 *
 * 顺序有意义：动效偏好在外层（引擎与页面都要读），
 * 旅程状态在内层（它自己不关心动效，但页面与舞台都要读）。
 */
export function AppProviders({ children }: { children: ReactNode }) {
  return (
    <MotionPreferenceProvider>
      <JourneyProvider>{children}</JourneyProvider>
    </MotionPreferenceProvider>
  );
}
