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
    calls.push({ path: url.pathname, search: url.search, method: request.method(), body });
    let result = { ok: true };
    if (url.pathname === '/api/state') result = state;
    else if (url.pathname === '/api/employee/profile-photo') result = { photoData: null };
    else if (url.pathname === '/api/targets') result = { employees: [{ name: 'Ahmed Simulator', target: { consumer: 1000, commercial: 2000, total: 3000 }, commitment: { consumer: 500, commercial: 1000, total: 1500 }, sales: { consumer: 250, commercial: 750, total: 1000 }, gap: { consumer: 750, commercial: 1250, total: 2000 }, daily: { consumer: 50, commercial: 100, total: 150 }, pendingInvoices: { consumer: 10, commercial: 20, total: 30 }, targetPercent: 33.3, commitmentPercent: 66.7 }], totalRow: { name: 'الإجمالي الكلي', target: { consumer: 1200, commercial: 800, total: 2000 }, commitment: { consumer: 900, commercial: 600, total: 1500 }, sales: { consumer: 500, commercial: 500, total: 1000 }, gap: { consumer: 700, commercial: 700, total: 1400 }, daily: { consumer: 60, commercial: 40, total: 100 }, pendingInvoices: { consumer: 12, commercial: 8, total: 20 }, targetPercent: 50, commitmentPercent: 66.7 }, periodDays: 30, commitmentIncrease: 0, currentDay: 1, remainingDays: 29 };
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


test('admin daily reset and force-logout controls send their intended actions', async ({ page }) => {
  const calls = [];
  await installApiSimulator(page, structuredClone(adminState), calls);
  page.on('dialog', dialog => dialog.accept());
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto('/', { waitUntil: 'domcontentloaded' });
  await page.locator('[data-go="admin"]').click();
  await expect(page.locator('#adminPanel')).toBeVisible();

  await page.locator('#startNewDay').click();
  await expect.poll(() => calls.some(call =>
    call.path === '/api/admin/reset-day' && call.method === 'POST'
  )).toBeTruthy();

  await page.locator('#forceLogoutAll').click();
  await expect.poll(() => calls.some(call =>
    call.path === '/api/admin/force-logout' &&
    call.method === 'POST' &&
    call.body?.all === true
  )).toBeTruthy();
});

test('admin live-order arrow submits the new roster order exactly once', async ({ page }) => {
  const calls = [];
  await installApiSimulator(page, structuredClone(adminState), calls);
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto('/', { waitUntil: 'domcontentloaded' });

  await page.locator('#employees [data-live-down="1"]').click();
  await expect.poll(() => calls.filter(call =>
    call.path === '/api/admin/reorder' && call.method === 'POST'
  ).length).toBe(1);
  const reorder = calls.find(call => call.path === '/api/admin/reorder');
  expect(reorder.body.ids).toEqual([2, 1]);
});

test('admin resolves a specific employee client as success or failure', async ({ page }) => {
  const calls = [];
  const state = structuredClone(adminState);
  state.employees[0].pending_client_shift_id = 77;
  await installApiSimulator(page, state, calls);
  page.on('dialog', dialog => dialog.accept());
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto('/', { waitUntil: 'domcontentloaded' });
  await page.locator('[data-go="admin"]').click();

  await page.locator('#employeeAdmin [data-client-win="77"]').click();
  await expect.poll(() => calls.some(call =>
    call.path === '/api/admin/resolve-client' &&
    call.method === 'POST' &&
    call.body?.shiftId === 77 &&
    call.body?.result === 'success'
  )).toBeTruthy();
});


test('admin turn resolution, skip, advance and notifications invoke matching APIs', async ({ page }) => {
  const calls = [];
  await installApiSimulator(page, structuredClone(adminState), calls);
  page.on('dialog', dialog => dialog.accept());
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto('/', { waitUntil: 'domcontentloaded' });
  await page.locator('[data-go="admin"]').click();

  await page.locator('#countCurrent').click();
  await expect.poll(() => calls.some(c => c.path === '/api/admin/resolve' && c.body?.result === 'counted')).toBeTruthy();

  await page.locator('#skipCurrent').click();
  await expect.poll(() => calls.some(c => c.path === '/api/admin/resolve' && c.body?.result === 'skipped')).toBeTruthy();

  await page.locator('#advanceCurrent').click();
  await expect.poll(() => calls.some(c => c.path === '/api/admin/advance' && c.method === 'POST')).toBeTruthy();

  await page.locator('#notifyCurrent').click();
  await expect.poll(() => calls.some(c => c.path === '/api/admin/notify-current' && c.method === 'POST')).toBeTruthy();
});

test('admin archive day, archive month and audit log buttons call their read APIs', async ({ page }) => {
  const calls = [];
  await installApiSimulator(page, structuredClone(adminState), calls);
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto('/', { waitUntil: 'domcontentloaded' });
  await page.locator('[data-go="admin"]').click();

  await page.locator('#archiveDay').click();
  await expect.poll(() => calls.some(c => c.path === '/api/admin/archive' && new URLSearchParams(c.search).get('period') === 'day')).toBeTruthy();

  await page.locator('#archiveMonth').click();
  await expect.poll(() => calls.filter(c => c.path === '/api/admin/archive' && c.method === 'GET').length).toBe(2);

  await page.locator('#auditLog').click();
  await expect.poll(() => calls.some(c => c.path === '/api/admin/audit' && c.method === 'GET')).toBeTruthy();
});

test('admin cancel-assignment control invokes its endpoint', async ({ page }) => {
  const calls = [];
  const state = structuredClone(adminState);
  state.current.assignment_status = 'pending';
  await installApiSimulator(page, state, calls);
  page.on('dialog', dialog => dialog.accept());
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto('/', { waitUntil: 'domcontentloaded' });
  await page.locator('[data-go="admin"]').click();
  await expect(page.locator('#cancelAssignment')).toBeVisible();
  await page.locator('#cancelAssignment').click();
  await expect.poll(() => calls.some(c => c.path === '/api/admin/cancel-assignment' && c.method === 'POST')).toBeTruthy();
});


test('employee receives assigned turn and sends approval and admin notification requests', async ({ page }) => {
  const calls = [];
  const state = structuredClone(employeeState);
  state.current = { employee_id: 1, assignment_status: 'pending', started_at: '2026-11-20T09:00:00Z' };
  await installApiSimulator(page, state, calls);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/', { waitUntil: 'domcontentloaded' });

  await expect(page.locator('#employeeTurnActions')).toBeVisible();
  await page.locator('#acceptAssignedTurn').click();
  await expect.poll(() => calls.some(c => c.path === '/api/employee/accept-turn' && c.method === 'POST')).toBeTruthy();

  await page.locator('#requestInterviewApproval').click();
  await expect.poll(() => calls.some(c => c.path === '/api/employee/request-approval' && c.method === 'POST')).toBeTruthy();

  await page.locator('#notifyAdmin').click();
  await expect.poll(() => calls.some(c => c.path === '/api/employee/notify-admin' && c.method === 'POST' && c.body?.message)).toBeTruthy();
});

test('employee receive-client button submits the receive-turn action', async ({ page }) => {
  const calls = [];
  const state = structuredClone(employeeState);
  state.current = { employee_id: 1, started_at: '2026-11-20T09:00:00Z', assignment_status: null };
  state.myClient = null;
  await installApiSimulator(page, state, calls);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/', { waitUntil: 'domcontentloaded' });

  await expect(page.locator('#receiveClient')).toBeVisible();
  await page.locator('#receiveTurn').click();
  await expect.poll(() => calls.some(c => c.path === '/api/employee/receive-turn' && c.method === 'POST')).toBeTruthy();
});

test('admin notification inbox marks notifications as read', async ({ page }) => {
  const calls = [];
  const state = structuredClone(adminState);
  state.notifications = [{ id: 12, message: 'Test notice', created_at: '2026-11-20T09:00:00Z' }];
  await installApiSimulator(page, state, calls);
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto('/', { waitUntil: 'domcontentloaded' });
  await page.locator('#markNotifications').click();
  await expect.poll(() => calls.some(c => c.path === '/api/notifications/read' && c.method === 'POST')).toBeTruthy();
});


test('employee target panel renders the employee-only target values instead of null', async ({ page }) => {
  const calls = [];
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await installApiSimulator(page, structuredClone(employeeState), calls);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/', { waitUntil: 'domcontentloaded' });

  expect(await page.locator('#employeeTargetsContent').count()).toBe(1);
  await page.locator('#employeeTargetsToggle').click();
  await expect(page.locator('#employeeTargetPanel')).toBeVisible();
  await expect(page.locator('#employeeTargetsContent')).toContainText('3,000 ج.م');
  await expect(page.locator('#employeeTargetsContent')).toContainText('1,500 ج.م');
  await expect(page.locator('#employeeTargetsContent')).toContainText('33.3%');
  await expect.poll(() => calls.some(call => call.path === '/api/targets' && call.method === 'GET')).toBeTruthy();
  expect(await page.locator('#employeeTargetsContent').innerText()).not.toContain('null');
  expect(errors).toEqual([]);
});

test('employee target panel shows a readable empty-state message when the API has no employee row', async ({ page }) => {
  const calls = [];
  await page.route('**/api/targets', async route => route.fulfill({
    status: 200, contentType: 'application/json',
    body: JSON.stringify({ employees: [], periodDays: 30, commitmentIncrease: 0, currentDay: 1, remainingDays: 29 })
  }));
  await installApiSimulator(page, structuredClone(employeeState), calls);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/', { waitUntil: 'domcontentloaded' });
  await page.locator('#employeeTargetsToggle').click();
  await expect(page.locator('#employeeTargetsContent')).toContainText('لا توجد بيانات');
  expect(await page.locator('#employeeTargetsContent').innerText()).not.toContain('null');
});




test('employee target panel displays the branch grand total on phone and desktop', async ({ page }) => {
  const calls = [];
  await installApiSimulator(page, structuredClone(employeeState), calls);
  for (const viewport of [{ width: 390, height: 844 }, { width: 1366, height: 900 }]) {
    await page.setViewportSize(viewport);
    await page.goto('/', { waitUntil: 'domcontentloaded' });
    await page.locator('#employeeTargetsToggle').click();
    await expect(page.locator('#employeeTargetsContent')).toContainText('الإجمالي الكلي');
    await expect(page.locator('#employeeTargetsContent')).toContainText('2,000 ج.م');
    await expect(page.locator('#employeeTargetsContent .target-branch-total')).toBeVisible();
  }
});

test('employee sidebar target shortcut forces a fresh load and displays target values', async ({ page }) => {
  const calls = [];
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await installApiSimulator(page, structuredClone(employeeState), calls);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/', { waitUntil: 'domcontentloaded' });

  await page.locator('.employee-target-nav').click();
  await expect(page.locator('#employeeTargetPanel')).toBeVisible();
  await expect(page.locator('#employeeTargetsContent')).toContainText('3,000 ج.م');
  await expect(page.locator('#employeeTargetsContent')).toContainText('1,500 ج.م');
  await expect.poll(() => calls.some(call => call.path === '/api/targets' && call.search.includes('refresh=1'))).toBeTruthy();
  expect(errors).toEqual([]);
});
