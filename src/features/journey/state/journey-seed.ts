import { createSeed, normalizeSeed } from '@/shared/utils/random';

import { readStoredSeed, writeStoredSeed } from './journey-storage';

/**
 * 决定本次会话的种子。
 * 优先级：构建期固定种子 > 会话里已有的种子 > 新生成。
 * 固定种子只用于截图与端到端测试，正常运行时不存在该项。
 */
export function resolveInitialSeed(envSeed?: string): number {
  const fromEnv = normalizeSeed(envSeed ?? '');
  if (fromEnv !== null) {
    return fromEnv;
  }

  const stored = readStoredSeed();
  if (stored !== null) {
    return stored;
  }

  const seed = createSeed();
  writeStoredSeed(seed);
  return seed;
}
