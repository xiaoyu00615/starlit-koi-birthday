import { createContext } from 'react';

export type MotionPreference = {
  /** 系统是否要求减少动效（prefers-reduced-motion: reduce）。 */
  reducedMotion: boolean;
};

/**
 * 刻意不给默认值。
 * 若默认成 `{ reducedMotion: false }`，任何漏挂 Provider 的组件都会静默拿到
 * 「不减少动效」，测试里也照常渲染 —— 「没抛错」就完全无法证明组件没有读取 Context。
 * 现在缺 Provider 时 useMotionPreference() 会直接抛错，组件测试因此具备判别力。
 */
export const MotionPreferenceContext = createContext<MotionPreference | undefined>(undefined);
