import { useContext } from 'react';

import { JOURNEY_PROVIDER_MISSING_MESSAGE, JourneyContext, type JourneyContextValue } from './journey-context';

/** 读取旅程状态；缺 Provider 时立即抛错。 */
export function useJourney(): JourneyContextValue {
  const value = useContext(JourneyContext);

  if (value === undefined) {
    throw new Error(JOURNEY_PROVIDER_MISSING_MESSAGE);
  }

  return value;
}
