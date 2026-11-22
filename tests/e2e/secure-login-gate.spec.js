import { test, expect } from '@playwright/test';

test.beforeEach(async ({ page }) => {
  await page.route('**/api/state', route => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({
      session: null,
      employees: [{ id: 2, name: 'أحمد', active: true, frozen: false }]
    })
  }));
});

test('login gate hides Tarek PIN for other employees and reveals it only for Tarek', async ({ page }) => {
  await page.goto('/');
  const employee = page.locator('#employee');
  const tarekControls = page.locator('#tarekLoginControls');

  await expect(employee).toBeVisible();
  await expect(employee.locator('option[value="2"]')).toHaveText('أحمد');
  await expect(employee.locator('option[value="tarek"]')).toHaveText('طارق');
  await expect(tarekControls).toBeHidden();
  await expect(page.locator('#tarekPin')).toBeHidden();
  await expect(page.locator('#request')).toBeVisible();

  await employee.selectOption('2');
  await expect(tarekControls).toBeHidden();
  await expect(page.locator('#tarekPin')).toBeHidden();
  await expect(page.locator('#request')).toBeVisible();

  await employee.selectOption('tarek');
  await expect(tarekControls).toBeVisible();
  await expect(page.locator('#tarekPin')).toBeVisible();
  await expect(page.locator('#tarekLogin')).toBeVisible();
  await expect(page.locator('#request')).toBeHidden();
});

test('Tarek PIN form submits the entered code to the dedicated target login endpoint', async ({ page }) => {
  let submitted;
  await page.route('**/api/target/login', async route => {
    submitted = route.request().postDataJSON();
    await route.fulfill({
      status: 401,
      contentType: 'application/json',
      body: JSON.stringify({ error: 'بيانات الدخول غير صحيحة' })
    });
  });

  await page.goto('/');
  await page.locator('#employee').selectOption('tarek');
  await page.locator('#tarekPin').fill('123456');

  const loginRequest = page.waitForRequest(request =>
    request.url().includes('/api/target/login') && request.method() === 'POST'
  );
  await page.locator('#tarekLogin').click();
  await loginRequest;

  expect(submitted).toEqual({ pin: '123456' });
  await expect(page.locator('#tarekLoginError')).toBeVisible();
  await expect(page.locator('#tarekLoginError')).toContainText('تعذر دخول طارق');
});

test('admin password stays hidden until the admin login control is opened', async ({ page }) => {
  await page.goto('/');
  await expect(page.locator('#loginGateAdminBox')).toBeHidden();
  await page.locator('#loginGateAdminToggle').click();
  await expect(page.locator('#loginGateAdminBox')).toBeVisible();
  await expect(page.locator('#loginGateAdminPassword')).toBeVisible();
});
