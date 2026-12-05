import { expect, test } from '@playwright/test';

/**
 * 首页视口验收（M00-R1.1）。
 * 星光首页是全视口页面：在四种基准尺寸下都不允许出现垂直滚动。
 * 只约束 `/` —— 其余内容页允许正常滚动。
 */
const VIEWPORTS = [
  { name: 'desktop-1440x900', width: 1440, height: 900 },
  { name: 'laptop-1280x800', width: 1280, height: 800 },
  { name: 'phone-390x844', width: 390, height: 844 },
  { name: 'phone-320x700', width: 320, height: 700 },
];

test.describe('首页视口验收', () => {
  for (const viewport of VIEWPORTS) {
    test(`${viewport.name} 首页不产生垂直滚动`, async ({ page }) => {
      await page.setViewportSize({ width: viewport.width, height: viewport.height });
      await page.goto('/');

      await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
      // 字体与布局稳定后再测量，避免拿到首屏中间态。
      await page.evaluate(() => document.fonts.ready.then(() => undefined));

      const metrics = await page.evaluate(() => ({
        scrollHeight: document.documentElement.scrollHeight,
        clientHeight: document.documentElement.clientHeight,
        innerHeight: window.innerHeight,
      }));

      expect(metrics.scrollHeight).toBeLessThanOrEqual(metrics.innerHeight);

      // 真滚动一次，确认没有可滚动余量（scrollHeight 判定之外的直接证据）。
      await page.evaluate(() => window.scrollTo(0, 400));
      await page.waitForTimeout(50);
      expect(await page.evaluate(() => window.scrollY)).toBe(0);
    });
  }
});
