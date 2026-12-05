import { createContext } from 'react';

export type MotionPreference = {
  /** 系统是否要求减少动效（prefers-reduced-motion: reduce）。 */
  reducedMotion: boolean;
};

export const MotionPreferenceContext = createContext<MotionPreference>({
  reducedMotion: false,
});
