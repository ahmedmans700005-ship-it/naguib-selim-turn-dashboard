import { test, expect } from '@playwright/test';

const adminState = {
  session: { role: 'admin' },
  employeeProfile: null,
  employees: [
    { id: 1, name: 'Ahmed Simulator', active: true, frozen: false, turns: 3 },
    { id: 2, name: 'Tarek Simulator', active: true, frozen: false, turns: 1 }
  ],
  presence: [
    { id: 1, name: 'Ahmed Simulator', request_status: 'approved', turns: 3 },
    { id: 2, name: 'Tarek Simulator', request_status: 'approved', turns: 1 }
  ],
  current: { employee_id: 1, name: 'Ahmed Simulator', started_at: '2026-11-20T09:00:00Z' },
  pending: [{ id: 91, name: 'Abdullah Simulator' }],
  approvalPending: [],
  notifications: [],
  onlineCount: 2,
  targetOnline: false
};

const employeeState = {
  ...adminState,
  session: { role: 'employee', employeeId: 1 },
  employeeProfile: { id: 1, name: 'Ahmed Simulator', turns: 3, active: true, frozen: false },
  pending: [{ id: 91, name: 'Abdullah Simulator' }]
};

async function installApiSimulator(page, state, calls) {
  await page.route('**/api/**', async route => {
    const request = route.request();
    const url = new URL(request.url());
    let body = null;
    try { body = request.postDataJSON(); } catch {}
    calls.push({ path: url.pathname, method: request.method(), body });
    let result = { ok: true };
    if (url.pathname === '/api/state') result = state;
    else if (url.pathname === '/api/employee/profile-photo') result = { photoData: null };
    else if (url.pathname === '/api/targets') result = { employees: [], periodDays: 30, commitmentIncrease: 0, currentDay: 1, remainingDays: 29 };
    else if (url.pathname === '/api/invoices') result = { requests: [], invoices: [], summary: { count: 0, total: 0 }, byEmployee: [] };
    else if (url.pathname === '/api/push/config') result = { enabled: false, publicKey: null };
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(result) });
  });
}

test('admin simulator exposes admin-only controls and sends freeze action to isolated API', async ({ page }) => {
  const calls = [];
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await installApiSimulator(page, adminState, calls);
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto('/', { waitUntil: 'domcontentloaded' });
  await expect(page.locator('.pro-shell')).toBeVisible();
  await page.locator('[data-go="admin"]').click();
  await expect(page.locator('#adminPanel')).toBeVisible();
  await expect(page.locator('#employeeAdmin')).toContainText('Ahmed Simulator');
  await expect(page.locator('#pending')).toContainText('Abdullah Simulator');
  await page.locator('#employeeAdmin [data-freeze="2"]').click();
  await expect.poll(() => calls.some(call =>
    call.path === '/api/admin/employee' &&
    call.method === 'POST' &&
    call.body?.action === 'freeze' &&
    call.body?.id === 2 &&
    call.body?.frozen === true
  )).toBeTruthy();
  expect(errors).toEqual([]);
});

test('employee simulator hides admin panels and marks admin navigation unavailable', async ({ page }) => {
  const calls = [];
  await installApiSimulator(page, employeeState, calls);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/', { waitUntil: 'domcontentloaded' });
  await expect(page.locator('#employeeProfile')).toContainText('Ahmed Simulator');
  await expect(page.locator('#employeeProfile')).toContainText('3 ترن');
  await expect(page.locator('#admin')).toBeHidden();
  await expect(page.locator('[data-go="admin"]')).toBeHidden();
  await expect(page.locator('#employeesCard')).toBeHidden();
  await expect(page.locator('#archiveResults')).toBeEmpty();
  expect(calls.some(call => call.path === '/api/admin/archive' || call.path === '/api/admin/audit')).toBeFalsy();
});

test('dashboard has no horizontal page overflow at common phone, tablet and desktop widths', async ({ page }) => {
  const calls = [];
  await installApiSimulator(page, employeeState, calls);
  for (const viewport of [{ width: 360, height: 800 }, { width: 390, height: 844 }, { width: 768, height: 1024 }, { width: 1280, height: 800 }]) {
    await page.setViewportSize(viewport);
    await page.goto('/', { waitUntil: 'domcontentloaded' });
    const metrics = await page.evaluate(() => ({
      viewport: document.documentElement.clientWidth,
      page: document.documentElement.scrollWidth,
      body: document.body.scrollWidth
    }));
    expect(metrics.page, JSON.stringify({ viewport, metrics })).toBeLessThanOrEqual(metrics.viewport + 1);
    expect(metrics.body, JSON.stringify({ viewport, metrics })).toBeLessThanOrEqual(metrics.viewport + 1);
  }
});

test('removing an invoice item recalculates subtotal and discounted total', async ({ page }) => {
  const calls = [];
  await installApiSimulator(page, employeeState, calls);
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto('/', { waitUntil: 'domcontentloaded' });
  await page.locator('[data-go="invoices"]').click();
  const form = page.locator('#invoiceRequestForm');
  await expect(form).toBeVisible();

  await form.locator('[name="itemPrice"]').first().fill('100');
  await form.locator('[name="itemDiscount"]').first().fill('0');
  await expect(form.locator('[data-invoice-subtotal]')).toHaveValue('100.00');
  await form.locator('[data-invoice-add]').click();
  await form.locator('[data-invoice-item-row]').nth(1).locator('[name="itemPrice"]').fill('50');
  await expect(form.locator('[data-invoice-subtotal]')).toHaveValue('150.00');
  await form.locator('[data-invoice-item-row]').nth(1).locator('[data-invoice-remove]').click();

  await expect(form.locator('[data-invoice-subtotal]')).toHaveValue('100.00');
  await expect(form.locator('[data-invoice-total]')).toHaveValue('١٠٠ جنيه');
});
