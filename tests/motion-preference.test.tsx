import { describe, expect, it } from 'vitest';
import { render, screen } from '@testing-library/react';

import { AppProviders } from '@/app/providers/AppProviders';
import {
  MOTION_PROVIDER_MISSING_MESSAGE,
  useMotionPreference,
} from '@/app/providers/useMotionPreference';

/**
 * Context 的判别力测试。
 *
 * 背景：如果 Context 默认值是 `{ reducedMotion: false }`，任何漏挂 Provider 的组件都会
 * 静默拿到 false，测试也只能证明「没崩」，无法证明组件没读 Context。
 * 现在默认值改为 undefined，缺 Provider 时 hook 直接抛错 —— 于是
 * 「组件不套 Provider 仍能渲染」才成为「组件没有反向依赖 app/ 上下文」的证据。
 */

function MotionProbe() {
  const { reducedMotion } = useMotionPreference();

  return <span data-testid="motion-probe">{String(reducedMotion)}</span>;
}

describe('useMotionPreference', () => {
  it('在 AppProviders 内正常读取偏好（jsdom 替身 matches=false）', () => {
    render(
      <AppProviders>
        <MotionProbe />
      </AppProviders>,
    );

    expect(screen.getByTestId('motion-probe')).toHaveTextContent('false');
  });

  it('缺少 Provider 时抛错，而不是静默返回默认值', () => {
    // React 19 会把渲染期错误抛给调用方（不写 console.error），因此直接断言抛出。
    expect(() => render(<MotionProbe />)).toThrow(MOTION_PROVIDER_MISSING_MESSAGE);
  });

  it('错误信息指明调用方应走装配层下传', () => {
    expect(MOTION_PROVIDER_MISSING_MESSAGE).toContain('MotionPreferenceProvider');
    expect(MOTION_PROVIDER_MISSING_MESSAGE).toContain('引擎层不得直接调用');
  });
});
