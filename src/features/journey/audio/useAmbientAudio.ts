import { useCallback, useEffect, useState } from 'react';

import { ambientAudio, type AmbientAudioSnapshot } from './AudioController';

export type UseAmbientAudio = AmbientAudioSnapshot & {
  toggleMute: () => void;
  unlock: () => Promise<void>;
};

/**
 * 订阅全局音乐控制器。
 * 播放器是模块级单例，这里只做「状态镜像 + 生命周期钩子」，
 * 不会因为组件挂载 / 卸载而反复创建 audio 元素。
 */
export function useAmbientAudio(): UseAmbientAudio {
  const [snapshot, setSnapshot] = useState<AmbientAudioSnapshot>(() => ambientAudio.snapshot());

  useEffect(() => {
    const unsubscribe = ambientAudio.subscribe(setSnapshot);

    const handleVisibility = () => ambientAudio.handleVisibility(document.hidden);
    document.addEventListener('visibilitychange', handleVisibility);

    return () => {
      unsubscribe();
      document.removeEventListener('visibilitychange', handleVisibility);
    };
  }, []);

  const toggleMute = useCallback(() => {
    ambientAudio.toggleMute();
  }, []);

  const unlock = useCallback(async () => {
    await ambientAudio.unlock();
  }, []);

  return { ...snapshot, toggleMute, unlock };
}
