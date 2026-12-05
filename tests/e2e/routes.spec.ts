import { expect, test } from '@playwright/test';

const PAGES = [
  { path: '/', heading: '给记忆一个' },
  { path: '/journey', heading: '星轨穿梭' },
  { path: '/entry', heading: '从这里，进入你的星域' },
  { path: '/login', heading: '回到你的星域' },
  { path: '/register', heading: '认领一颗属于你的星' },
  { path: '/app', heading: '你的星域，正在成形' },
  { path: '/explore', heading: '先看看别人的星' },
  { path: '/gift/STAR-0421', heading: '一封来自星空的礼物' },
];

test.describe('路由骨架', () => {
  for (const entry of PAGES) {
    test(`直接访问 ${entry.path}`, async ({ page }) => {
      const response = await page.goto(entry.path);
      expect(response?.status()).toBe(200);

      await expect(page.getByRole('heading', { level: 1 })).toContainText(entry.heading);
      await expect(page.getByRole('navigation', { name: '主导航' })).toBeVisible();
    });
  }

  test('未知路径显示 404 而不是白屏', async ({ page }) => {
    await page.goto('/star/not/here');

    await expect(page.getByRole('heading', { level: 1 })).toContainText('这颗星尚未被点亮');
    await expect(page.getByText('404', { exact: true })).toBeVisible();
  });

  test('深层路由刷新后不丢失', async ({ page }) => {
    await page.goto('/gift/STAR-0421');
    await page.reload();

    await expect(page.getByText('STAR-0421', { exact: true })).toBeVisible();
    await expect(page.getByRole('heading', { level: 1 })).toContainText('一封来自星空的礼物');
  });

  test('浏览器前进 / 返回可用', async ({ page }) => {
    await page.goto('/');
    await page.getByRole('navigation', { name: '主导航' }).getByRole('link', { name: '银河入口' }).click();
    await expect(page).toHaveURL(/\/entry$/);

    await page.goBack();
    await expect(page).toHaveURL(/\/$/);
    await expect(page.getByRole('heading', { level: 1 })).toContainText('给记忆一个');

    await page.goForward();
    await expect(page).toHaveURL(/\/entry$/);
    await expect(page.getByRole('heading', { level: 1 })).toContainText('从这里');
  });
});
