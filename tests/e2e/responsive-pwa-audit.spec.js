import { test, expect } from '@playwright/test';

const productionUrl = 'https://naguib-selim-turn-dashboard.ahmed-mans-700005.workers.dev';

function stateFor(role) {
  const employees = [
    { id: 1, name: 'Ahmed Visual Test', active: true, frozen: false, turns: 2 },
    { id: 2, name: 'Tarek Visual Test', active: true, frozen: false, turns: 1 },
    { id: 3, name: 'Abdullah Visual Test', active: true, frozen: false, turns: 0 }
  ];
  return {
    session: role === 'employee' ? { role, employeeId: 1 } : { role },
    employeeProfile: role === 'employee' ? { id: 1, name: 'Ahmed Visual Test', active: true, frozen: false, turns: 2 } : null,
    employees,
    presence: [],
    current: null,
    pending: [],
    approvalPending: [],
    notifications: [],
    onlineCount: 0,
    myClient: null,
    myRequest: null,
    myApproval: null,
    myLastClientDecision: null,
    targetOnline: false
  };
}

async function mockDashboardApi(page, role) {
  const state = stateFor(role);
  await page.route('**/api/**', async route => {
    const path = new URL(route.request().url()).pathname;
    if (path === '/api/state') {
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(state) });
      return;
    }
    if (path === '/api/employee/profile-photo') {
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ photoData: null }) });
      return;
    }
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ok: true, publicKey: '', subscription: null }) });
  });
}

async function openRole(page, role) {
  await mockDashboardApi(page, role);
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  const response = await page.goto('/', { waitUntil: 'networkidle' });
  expect(response?.status()).toBeLessThan(400);
  await expect(page.locator('.pro-shell')).toBeVisible();
  await expect(page.locator('.pro-sidebar')).toBeVisible();
  await expect(page.locator('[data-go="top"]')).toBeVisible();
  await expect(page.locator('[data-go="currentCard"]')).toBeVisible();
  if (role === 'admin') {
    await expect(page.locator('[data-go="employeesCard"]')).toBeVisible();
    await expect(page.locator('[data-go="admin"]')).toBeVisible();
  } else {
    await expect(page.locator('[data-go="employeesCard"]')).toBeHidden();
    await expect(page.locator('[data-go="admin"]')).toBeHidden();
    // New employee navigation is tested on the PR preview, not on the still-deployed old production build.
    if (!new URL(page.url()).hostname.endsWith('workers.dev')) {
      await expect(page.locator('[data-go="employeeTargets"]')).toBeVisible();
      await expect(page.locator('[data-go="invoices"]')).toBeVisible();
      await expect(page.locator('[data-go="lounge"]')).toBeVisible();
      await page.locator('[data-go="employeeTargets"]').click();
      await expect(page.locator('#employeeTargetPanel')).toBeVisible();
      await expect(page.locator('.pro-workspace')).toBeHidden();
      await page.locator('[data-go="invoices"]').click();
      await expect(page.locator('#invoicePanel')).toBeVisible();
      await expect(page.locator('.pro-workspace')).toBeHidden();
      await page.locator('[data-go="lounge"]').click();
      await expect(page.locator('#loungePanel')).toBeVisible();
      await expect(page.locator('.pro-workspace')).toBeHidden();
      await page.locator('[data-go="top"]').click();
      await expect(page.locator('.pro-workspace')).toBeVisible();
    }
  }
  expect(errors, 'No uncaught JS errors during role render').toEqual([]);
}

test.describe('full dashboard responsive visual audit', () => {
  for (const role of ['admin', 'employee']) {
    test(role + ' dashboard fits desktop, tablet and phone widths and keeps navigation after refresh', async ({ page }, testInfo) => {
      await openRole(page, role);
      const sizes = [
        { width: 1600, height: 1000, label: 'wide desktop' },
        { width: 1366, height: 900, label: 'desktop' },
        { width: 1024, height: 768, label: 'tablet landscape' },
        { width: 430, height: 932, label: 'large phone' },
        { width: 390, height: 844, label: 'phone' },
        { width: 360, height: 800, label: 'small phone' }
      ];
      for (const size of sizes) {
        await page.setViewportSize({ width: size.width, height: size.height });
        await page.waitForTimeout(120);
        const layout = await page.evaluate(() => {
          const sidebar = document.querySelector('.pro-sidebar');
          const main = document.querySelector('.pro-main');
          const rect = el => {
            if (!el) return null;
            const r = el.getBoundingClientRect();
            return { x: Math.round(r.x), y: Math.round(r.y), right: Math.round(r.right), bottom: Math.round(r.bottom), width: Math.round(r.width), height: Math.round(r.height) };
          };
          return {
            viewport: { width: innerWidth, height: innerHeight },
            documentWidth: document.documentElement.scrollWidth,
            bodyWidth: document.body.scrollWidth,
            sidebar: rect(sidebar),
            sidebarPosition: sidebar ? getComputedStyle(sidebar).position : null,
            main: rect(main),
            employeeCard: rect(document.querySelector('#employeeCard')),
            currentCard: rect(document.querySelector('#currentCard')),
            adminCard: rect(document.querySelector('#admin')),
            visibleNav: [...document.querySelectorAll('.pro-sidebar .pro-nav')].filter(el => el.getClientRects().length && getComputedStyle(el).display !== 'none').map(el => el.innerText.trim())
          };
        });
        expect(layout.documentWidth, size.label + ' must not scroll horizontally').toBeLessThanOrEqual(size.width + 1);
        expect(layout.bodyWidth, size.label + ' body must fit viewport').toBeLessThanOrEqual(size.width + 1);
        expect(layout.sidebar.width, size.label + ' sidebar must have width').toBeGreaterThan(0);
        expect(layout.main.width, size.label + ' main content must have width').toBeGreaterThan(0);
        if (size.width <= 900) {
          expect(layout.sidebarPosition, size.label + ' sidebar should be fixed to the screen').toBe('fixed');
          expect(layout.sidebar.bottom, size.label + ' sidebar should remain at bottom').toBeGreaterThanOrEqual(size.height - 100);
        }
        if (size.width >= 1121) {
          expect(layout.employeeCard.right <= layout.currentCard.x || layout.currentCard.right <= layout.employeeCard.x ||
            layout.employeeCard.bottom <= layout.currentCard.y || layout.currentCard.bottom <= layout.employeeCard.y,
            'Main employee and current-turn cards must not overlap on desktop').toBeTruthy();
        }
        console.log('DASHBOARD_LAYOUT ' + role + ' ' + size.label + ' ' + JSON.stringify(layout));
        if (size.width === 1366 || size.width === 390) {
          await page.screenshot({ path: testInfo.outputPath(role + '-' + (size.width === 1366 ? 'desktop' : 'mobile') + '.png'), fullPage: true });
        }
      }

      await page.reload({ waitUntil: 'networkidle' });
      await expect(page.locator('.pro-sidebar')).toBeVisible();
      await expect(page.locator('[data-go="top"]')).toBeVisible();
      await expect(page.locator('[data-go="currentCard"]')).toBeVisible();
      if (role === 'employee' && !new URL(page.url()).hostname.endsWith('workers.dev')) {
        await expect(page.locator('[data-go="employeeTargets"]')).toBeVisible();
        await expect(page.locator('[data-go="invoices"]')).toBeVisible();
        await expect(page.locator('[data-go="lounge"]')).toBeVisible();
      }
    });
  }
});

test('PWA manifest, service worker and standalone phone presentation are valid', async ({ page }, testInfo) => {
  await mockDashboardApi(page, 'employee');
  await page.setViewportSize({ width: 390, height: 844 });
  await page.addInitScript(() => {
    const nativeMatchMedia = window.matchMedia.bind(window);
    window.matchMedia = query => query.includes('display-mode: standalone')
      ? { matches: true, media: query, onchange: null, addListener() {}, removeListener() {}, addEventListener() {}, removeEventListener() {}, dispatchEvent() { return false; } }
      : nativeMatchMedia(query);
  });
  await page.goto('/', { waitUntil: 'networkidle' });
  const manifestResponse = await page.request.get(new URL('/manifest.webmanifest', page.url()).toString());
  expect(manifestResponse.ok()).toBeTruthy();
  const manifest = await manifestResponse.json();
  expect(manifest.display).toBe('standalone');
  expect(manifest.start_url).toBe('/');
  expect(manifest.icons?.length).toBeGreaterThan(0);
  const iconResponse = await page.request.get(new URL(manifest.icons[0].src, page.url()).toString());
  expect(iconResponse.ok()).toBeTruthy();
  await expect.poll(() => page.evaluate(() => matchMedia('(display-mode: standalone)').matches)).toBeTruthy();
  await expect(page.locator('.pro-sidebar')).toBeVisible();
  await expect(page.locator('[data-go="top"]')).toBeVisible();
  const registration = await page.evaluate(async () => {
    if (!('serviceWorker' in navigator)) return null;
    const regs = await navigator.serviceWorker.getRegistrations();
    return regs.map(reg => ({ scope: reg.scope, active: !!reg.active, scriptURL: reg.active?.scriptURL || reg.installing?.scriptURL || reg.waiting?.scriptURL }));
  });
  expect(registration, 'Service worker should register for the installed PWA').not.toBeNull();
  expect(registration.some(reg => reg.active || reg.scriptURL?.endsWith('/sw.js'))).toBeTruthy();
  const width = await page.evaluate(() => ({ viewport: innerWidth, document: document.documentElement.scrollWidth }));
  expect(width.document).toBeLessThanOrEqual(width.viewport + 1);
  console.log('PWA_STANDALONE_AUDIT ' + JSON.stringify({ manifest, registration, width }));
  await page.screenshot({ path: testInfo.outputPath('pwa-standalone-mobile.png'), fullPage: true });
});
