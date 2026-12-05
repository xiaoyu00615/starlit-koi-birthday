import { useMemo } from 'react';
import { useParams } from 'react-router-dom';

import { parseCardCode, type CardCodeResult } from '@/features/gift/cardCode';

/**
 * 从路由参数读取并解析 NFC 卡码。
 * 解析规则本身在 features/gift/cardCode.ts，页面只负责取参数。
 */
export function useGiftCard(): CardCodeResult {
  const { cardCode } = useParams<{ cardCode: string }>();

  return useMemo(() => parseCardCode(cardCode), [cardCode]);
}
