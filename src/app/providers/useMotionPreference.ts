import { useContext } from 'react';

import { MotionPreferenceContext, type MotionPreference } from './motion-preference';

export function useMotionPreference(): MotionPreference {
  return useContext(MotionPreferenceContext);
}
