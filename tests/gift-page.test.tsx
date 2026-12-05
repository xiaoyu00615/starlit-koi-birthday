import { describe, expect, it } from 'vitest';
import { render, screen } from '@testing-library/react';
import { createMemoryRouter, RouterProvider } from 'react-router-dom';

import { AppProviders } from '@/app/providers/AppProviders';
import { routes } from '@/app/router/routes';

function renderGift(path: string) {
  const router = createMemoryRouter(routes, { initialEntries: [path] });
  render(
    <AppProviders>
      <RouterProvider router={router} />
    </AppProviders>,
  );
}

describe('NFC 礼物页', () => {
  it('合法卡码按大写与分段呈现', async () => {
    renderGift('/gift/koi-2026');

    expect(await screen.findByText('KOI-2026')).toBeInTheDocument();
    expect(screen.getByLabelText('礼物码分段')).toHaveTextContent('KOI');

    // 当前阶段不应出现任何真实领取入口。
    expect(screen.getByText(/M08 解锁/)).toBeInTheDocument();
  });

  it('非法卡码显示可读的错误提示', async () => {
    renderGift('/gift/not-a-code');

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('礼物码格式不正确');
    expect(alert).toHaveTextContent('STAR-0421');
  });

  it('空白卡码提示未携带礼物码', async () => {
    renderGift('/gift/%20');

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('没有携带礼物码');
  });
});
