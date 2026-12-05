import { cx } from '@/shared/utils/cx';

import styles from './SpeedVeil.module.css';

/**
 * 穿梭速度幕。
 * 用四边压暗 + 极轻的横向拉伸暗示速度，不用后处理、不占 GPU。
 * 只在航行时出现，抵达后淡出。
 */
export function SpeedVeil({ active }: { active: boolean }) {
  return <div className={cx(styles.veil, active && styles.active)} aria-hidden="true" />;
}
