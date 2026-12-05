import { useContext } from 'react';

import { MotionPreferenceContext, type MotionPreference } from './motion-preference';

export const MOTION_PROVIDER_MISSING_MESSAGE =
  'useMotionPreference 必须位于 <MotionPreferenceProvider> 内：动效偏好由装配层读取后以属性下传，引擎层不得直接调用该 hook。';

/**
 * 读取系统「减少动效」偏好。
 * 只允许装配层（app/）调用；缺 Provider 时立刻抛错，而不是静默返回 false。
 */
export function useMotionPreference(): MotionPreference {
  const value = useContext(MotionPreferenceContext);

  if (value === undefined) {
    throw new Error(MOTION_PROVIDER_MISSING_MESSAGE);
  }

  return value;
}
