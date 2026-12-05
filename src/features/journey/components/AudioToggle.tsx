import { useAmbientAudio } from '../audio/useAmbientAudio';

import styles from './AudioToggle.module.css';

/**
 * 音乐开关。
 *
 * 没有配置素材时整块不渲染：不做一个点了没反应的按钮，
 * 也不假装「有音乐」。素材放置方式见 docs/ARCHITECTURE.md「环境音乐」。
 */
export function AudioToggle() {
  const { configured, status, muted, toggleMute } = useAmbientAudio();

  if (!configured) {
    return null;
  }

  const failed = status === 'failed';
  const playing = status === 'playing' || status === 'muted';

  return (
    <button
      type="button"
      className={styles.toggle}
      onClick={toggleMute}
      aria-pressed={!muted}
      aria-label={muted ? '恢复环境音乐' : '静音环境音乐'}
      data-audio-status={status}
      disabled={failed}
    >
      <span className={styles.icon} aria-hidden="true">
        {muted || failed ? '♪' : '♩'}
      </span>
      <span className={styles.label}>
        {failed ? '音乐不可用' : playing ? (muted ? '已静音' : '音乐开') : '环境音乐'}
      </span>
      {!muted && playing ? <span className={styles.pulse} aria-hidden="true" /> : null}
    </button>
  );
}
