import { expect, test } from '@playwright/test';

const VIEWPORTS = [
  { name: 'desktop-1440', width: 1440, height: 900 },
  { name: 'laptop-1280', width: 1280, height: 800 },
  { name: 'phone-390', width: 390, height: 844 },
  { name: 'phone-320', width: 320, height: 700 },
];

const ROUTES = ['/', '/journey', '/entry', '/login', '/register', '/app', '/explore', '/gift/STAR-0421', '/missing-page'];

test.describe('响应式检查', () => {
  for (const viewport of VIEWPORTS) {
    for (const route of ROUTES) {
      test(`${viewport.name} ${route} 无横向溢出`, async ({ page }) => {
        await page.setViewportSize({ width: viewport.width, height: viewport.height });
        await page.goto(route);

        await expect(page.getByRole('heading', { level: 1 })).toBeVisible();

        const metrics = await page.evaluate(() => ({
          scrollWidth: document.documentElement.scrollWidth,
          clientWidth: document.documentElement.clientWidth,
        }));

        // 允许 1px 的取整误差。
        expect(metrics.scrollWidth).toBeLessThanOrEqual(metrics.clientWidth + 1);
      });
    }
  }
});
