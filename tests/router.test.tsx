import { describe, expect, it } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, RouterProvider } from 'react-router-dom';

import { AppProviders } from '@/app/providers/AppProviders';
import { routes } from '@/app/router/routes';

function renderAt(path: string) {
  const router = createMemoryRouter(routes, { initialEntries: [path] });
  render(
    <AppProviders>
      <RouterProvider router={router} />
    </AppProviders>,
  );
  return router;
}

const ROUTE_CASES = [
  { path: '/', heading: '给记忆一个', stage: 'M00' },
  { path: '/journey', heading: '星轨穿梭', stage: 'M01' },
  { path: '/entry', heading: '从这里，进入你的星域', stage: 'M00' },
  { path: '/login', heading: '回到你的星域', stage: 'M04' },
  { path: '/register', heading: '认领一颗属于你的星', stage: 'M04' },
  { path: '/app', heading: '先登录，再进入你的星域', stage: 'M06' },
  { path: '/explore', heading: '先看看别人的星', stage: 'M07' },
  { path: '/gift/STAR-0421', heading: '一封来自星空的礼物', stage: 'M08' },
];

describe('路由骨架', () => {
  it.each(ROUTE_CASES)('$path 渲染对应页面', async ({ path, heading }) => {
    renderAt(path);

    const title = await screen.findByRole('heading', { level: 1 });
    expect(title).toHaveTextContent(heading);
  });

  it('每条路由只有一个 h1，且顶栏导航始终可用', async () => {
    renderAt('/journey');

    const headings = await screen.findAllByRole('heading', { level: 1 });
    expect(headings).toHaveLength(1);
    expect(screen.getByRole('navigation', { name: '主导航' })).toBeVisible();
  });

  it('未知路径落到 404 页面', async () => {
    renderAt('/this/star/does-not-exist');

    expect(await screen.findByRole('heading', { level: 1 })).toHaveTextContent(
      '这颗星尚未被点亮',
    );
    expect(screen.getByText('404')).toBeInTheDocument();
  });

  it('深层礼物路由会解析 cardCode 参数', async () => {
    renderAt('/gift/koi-2026');

    expect(await screen.findByText('KOI-2026')).toBeInTheDocument();
    expect(screen.getByText(/礼物码/)).toBeInTheDocument();
  });

  it('document.title 跟随当前路由', async () => {
    renderAt('/explore');

    await waitFor(() => {
      expect(document.title).toBe('游客探索 · MEMORIA');
    });
  });

  it('导航可前进，浏览器返回可回到上一页', async () => {
    const user = userEvent.setup();
    const router = renderAt('/');

    const nav = screen.getByRole('navigation', { name: '主导航' });
    await user.click(within(nav).getByRole('link', { name: '银河入口' }));

    await waitFor(() => {
      expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent(
        '从这里，进入你的星域',
      );
    });
    expect(router.state.location.pathname).toBe('/entry');

    await router.navigate(-1);

    await waitFor(() => {
      expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('给记忆一个');
    });
    expect(router.state.location.pathname).toBe('/');
  });

  it('从入口卡片可以进入登录页', async () => {
    const user = userEvent.setup();
    renderAt('/entry');

    await user.click(await screen.findByRole('link', { name: /登录/ }));

    await waitFor(() => {
      expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('回到你的星域');
    });
  });
});
