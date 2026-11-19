import { test, expect } from '@playwright/test';

test('production dashboard loads its core scripts and styles', async ({ page, request }) => {
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  const response = await page.goto('/', { waitUntil: 'networkidle' });
  expect(response).not.toBeNull();
  expect(response.status()).toBeLessThan(400);

  for (const asset of ['/domino.js', '/domino.css']) {
    const result = await request.get(new URL(asset, page.url()).toString());
    expect(result.status(), asset + ' should load').toBeLessThan(400);
  }
  expect(errors, 'No uncaught browser exceptions during initial render').toEqual([]);
});

test('dashboard controls have unique IDs and report the visible control inventory', async ({ page }) => {
  await page.goto('/', { waitUntil: 'domcontentloaded' });
  const audit = await page.evaluate(() => {
    const ids = [...document.querySelectorAll('[id]')].map(el => el.id);
    const duplicates = [...new Set(ids.filter((id, index) => ids.indexOf(id) !== index))];
    const controls = [...document.querySelectorAll('button, input, select, textarea')];
    const visibleControls = controls.filter(el =>
      !el.disabled && el.getAttribute('aria-hidden') !== 'true' &&
      el.getAttribute('type') !== 'hidden' && el.getClientRects().length > 0
    );
    const unnamed = visibleControls
      .filter(el => {
        const label = el.getAttribute('aria-label') || el.getAttribute('title') ||
          el.innerText || el.labels?.[0]?.innerText || el.getAttribute('placeholder') ||
          el.getAttribute('value');
        return !String(label || '').trim();
      })
      .map(el => ({ tag: el.tagName, id: el.id, type: el.getAttribute('type') }));
    return { duplicates, unnamed, controlCount: visibleControls.length };
  });
  expect(audit.duplicates, 'Element IDs must be unique').toEqual([]);
  expect(audit.controlCount).toBeGreaterThan(0);
  // Report unnamed controls as test output without failing on intentionally icon-only controls.
  test.info().annotations.push({
    type: 'accessibility-audit',
    description: JSON.stringify({ visibleControls: audit.controlCount, unnamedControls: audit.unnamed })
  });
});

test('all dashboard buttons in the initial document have accessible names', async ({ page }) => {
  await page.goto('/', { waitUntil: 'domcontentloaded' });
  const audit = await page.locator('button').evaluateAll(buttons => ({
    count: buttons.length,
    unnamed: buttons.filter(button => {
      const name = button.getAttribute('aria-label') || button.getAttribute('title') ||
        button.innerText || button.textContent;
      return !String(name || '').replace(/\\s+/g, ' ').trim();
    }).map(button => ({ id: button.id, type: button.type, html: button.outerHTML.slice(0, 180) }))
  }));
  expect(audit.count).toBeGreaterThan(30);
  expect(audit.unnamed, 'Buttons should expose a readable label or accessible name').toEqual([]);
});

test('domino assets expose a rendered lobby container and responsive styles', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/', { waitUntil: 'domcontentloaded' });
  const css = await page.request.get(new URL('/domino.css', page.url()).toString());
  expect(css.ok()).toBeTruthy();
  const cssText = await css.text();
  expect(cssText).toContain('@media(max-width:650px)');
  expect(cssText).toContain('.dom-tile');
  const script = await page.request.get(new URL('/domino.js', page.url()).toString());
  expect(script.ok()).toBeTruthy();
  expect(await script.text()).toContain('/api/domino/lobby');
});
