import { test, expect } from '@playwright/test';

test('production dashboard opens with Arabic RTL layout', async ({ page }) => {
  const response = await page.goto('/', { waitUntil: 'domcontentloaded' });
  expect(response, 'Dashboard should return an HTTP response').not.toBeNull();
  expect(response.status()).toBeLessThan(400);
  await expect(page).toHaveTitle(/نجيب سليم/);
  await expect(page.locator('html')).toHaveAttribute('dir', 'rtl');
});

test('dashboard renders on a mobile viewport', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const response = await page.goto('/', { waitUntil: 'domcontentloaded' });
  expect(response).not.toBeNull();
  expect(response.status()).toBeLessThan(400);
  await expect(page.locator('body')).toBeVisible();
});
