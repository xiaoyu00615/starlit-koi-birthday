import { describe, expect, it } from 'vitest';
import { render } from '@testing-library/react';

import { StarfieldLayer } from './StarfieldLayer';

/**
 * 引擎层组件的边界契约：只接收属性，不读取 app/ 的上下文。
 *
 * 这里刻意不套 AppProviders。再加上 `MotionPreferenceContext` 默认值为 undefined、
 * `useMotionPreference()` 缺 Provider 直接抛错，「不套 Provider 仍渲染成功」才真正
 * 证明组件没有读取 app/ 的 Context —— 若哪天引擎又想读偏好，这组用例会立刻变红。
 * 对照实验见 tests/motion-preference.test.tsx。
 */
describe('StarfieldLayer', () => {
  it('reducedMotion 为 true 时降级为静态星层', () => {
    const { container } = render(<StarfieldLayer reducedMotion />);

    const layer = container.querySelector('[data-motion]');
    expect(layer).not.toBeNull();
    expect(layer).toHaveAttribute('data-motion', 'static');
  });

  it('reducedMotion 为 false 时保留动画星层', () => {
    const { container } = render(<StarfieldLayer reducedMotion={false} />);

    expect(container.querySelector('[data-motion]')).toHaveAttribute('data-motion', 'alive');
  });

  it('始终渲染固定数量的星点，且对辅助技术隐藏', () => {
    const { container } = render(<StarfieldLayer reducedMotion={false} />);

    expect(container.querySelector('[data-motion]')).toHaveAttribute('aria-hidden', 'true');
    // 星点分布在层内最末一级容器里；只统计带定位样式的叶子节点。
    const stars = container.querySelectorAll('span[style]');
    expect(stars).toHaveLength(140);
  });

  it('减少动效只切换状态，不改变星点数量', () => {
    const alive = render(<StarfieldLayer reducedMotion={false} />);
    const aliveCount = alive.container.querySelectorAll('span[style]').length;
    alive.unmount();

    const reduced = render(<StarfieldLayer reducedMotion />);
    expect(reduced.container.querySelectorAll('span[style]')).toHaveLength(aliveCount);
  });
});
