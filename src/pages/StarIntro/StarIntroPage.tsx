import { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';

import { paths } from '@/app/router/paths';
import { Button } from '@/components/common/Button';
import { ambientAudio } from '@/features/journey/audio/AudioController';
import { useJourney } from '@/features/journey/state/useJourney';

import styles from './StarIntroPage.module.css';

/**
 * 星光首页。
 *
 * 它不再是一张静态海报：标题与按钮浮在真实的三维星域之上。
 * 点击「开始探索」会先淡出文字、解锁音乐，再把镜头交给 RootLayout 上
 * 那台一直在运行的摄像机——场景不会被重建，所以穿梭是连续的。
 */
export function StarIntroPage() {
  const { state, begin } = useJourney();
  const navigate = useNavigate();
  const [departing, setDeparting] = useState(false);
  const timerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (timerRef.current !== null) {
        window.clearTimeout(timerRef.current);
      }
    };
  }, []);

  const started = state.phase !== 'idle';

  const handleStart = () => {
    if (departing) {
      return;
    }

    setDeparting(true);
    // 必须在用户手势里解锁音频，否则浏览器会拒绝播放。
    void ambientAudio.unlock();
    begin();

    // 给文字留出退场时间，再切到星轨页；场景是同一个，镜头不会跳。
    timerRef.current = window.setTimeout(() => {
      navigate(paths.journey);
    }, 460);
  };

  return (
    <div className={styles.page} data-departing={departing ? 'true' : undefined}>
      <div className={styles.aura} aria-hidden="true" />

      <div className={styles.content}>
        <p className={styles.eyebrow}>MEMORIA · 星域记忆</p>

        <h1 className={styles.title}>
          <span className={styles.titleLine}>给记忆一个</span>
          <span className={styles.titleLine}>永恒的坐标。</span>
        </h1>

        <p className={styles.lede}>
          让散落在生活里的照片、声音和故事，在这里找到属于它们的位置。
        </p>

        <div className={styles.actions}>
          {started ? (
            <Button to={paths.journey}>继续旅程</Button>
          ) : (
            <Button onClick={handleStart} disabled={departing}>
              开始探索
            </Button>
          )}
          <Button to={paths.entry} variant="ghost">
            先去银河入口
          </Button>
        </div>

        <p className={styles.hint}>
          {started ? '星轨已经记住你走过的位置。' : '点击开始，星轨会带你穿过七颗星。'}
        </p>
      </div>
    </div>
  );
}
