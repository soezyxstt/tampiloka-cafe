import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { chromium } from 'playwright';

export async function makeKitchenBrowserBundle() {
  const entry = '\0gula-padi-browser-entry';
  const workspace = resolve(import.meta.dirname, '../../workspace-ui/dist/index.js');
  const vite = await import(pathToFileURL(resolve(import.meta.dirname, '../../../apps/demo/node_modules/vite/dist/node/index.js')));
  const output = await vite.build({
    configFile: false, root: resolve(import.meta.dirname, '..'), logLevel: 'warn',
    plugins: [{
      name: 'gula-padi-workspace-entry',
      resolveId(id) { if (id === 'kitchen-browser-test') return entry; },
      load(id) {
        if (id !== entry) return;
        return `
          import React from 'react';
          import { createRoot } from 'react-dom/client';
          import { CafeWorkspace } from ${JSON.stringify(workspace)};
          createRoot(document.getElementById('root')).render(React.createElement(CafeWorkspace, {
            roleLabel: 'kitchen', ...window.__fixture, apiBaseUrl: location.origin,
            getAccessToken: () => window.__fixture.token,
          }));
        `;
      },
    }],
    build: { write: false, rollupOptions: { input: 'kitchen-browser-test' } },
  });
  return output.output.find(asset => asset.type === 'chunk' && asset.isEntry).code;
}

export async function completeKitchenOrderInBrowser(baseUrl, fixture, unitId, mode) {
  const browser = await chromium.launch({ executablePath: process.env.CAFE_E2E_BROWSER, headless: true,
    args: ['--no-sandbox', '--renderer-process-limit=1'] });
  try {
    const page = await browser.newPage({ viewport: { width: 900, height: 650 } });
    await page.addInitScript(data => { window.__fixture = data; }, fixture);
    await page.goto(`${baseUrl}/test/kitchen`);
    const card = page.locator(`[data-order-unit="${unitId}"]`);
    await card.getByRole('button', { name: 'Siapkan' }).click();
    await card.getByRole('button', { name: 'Siap Saji' }).click();
    const dineIn = mode === 'DINE_IN';
    const action = card.getByRole('button', { name: dineIn ? 'Diantar' : 'Diambil' });
    await action.waitFor();
    assert.equal(await card.getByRole('button', { name: dineIn ? 'Diambil' : 'Diantar' }).count(), 0);
    if (process.env.CAFE_E2E_SCREENSHOTS) await page.screenshot({
      path: resolve(process.env.CAFE_E2E_SCREENSHOTS, `kitchen-${mode.toLowerCase()}.png`),
    });
    await action.click();
    await card.getByText(`Status: ${dineIn ? 'DELIVERED' : 'PICKED_UP'}`).waitFor();
  } finally {
    await browser.close();
  }
}

export async function recoverCashierOrderInBrowser(baseUrl, fixture, itemName, expireQuote) {
  const browser = await chromium.launch({ executablePath: process.env.CAFE_E2E_BROWSER, headless: true,
    args: ['--no-sandbox', '--renderer-process-limit=1'] });
  try {
    const page = await browser.newPage({ viewport: { width: 900, height: 700 } });
    page.setDefaultTimeout(10_000);
    await page.addInitScript(data => { window.__fixture = data; }, { ...fixture, roleLabel: 'cashier' });
    const submissions = [];
    let quotes = 0;
    let acceptances = 0;
    await page.route('**/api/v1/snapshot', async route => {
      if (route.request().method() !== 'POST') return route.continue();
      const { command, payload } = route.request().postDataJSON();
      const response = await route.fetch();
      if (command === 'CREATE_QUOTE' && response.ok() && ++quotes === 1) {
        expireQuote((await response.json()).data.result.quoteId);
      }
      if (command === 'SUBMIT_ORDER_REQUEST') {
        submissions.push({ quote: payload.quoteId, key: payload.idempotencyKey, status: response.status() });
        if (submissions.length === 2 && response.ok()) {
          // The database committed the request before the response was lost.
          expireQuote(payload.quoteId);
          return route.abort('connectionreset');
        }
      }
      if (command === 'ACCEPT_ORDER_REQUEST' && response.ok() && ++acceptances === 1) {
        // The order was committed too. Resume must return that order.
        return route.abort('connectionreset');
      }
      await route.fulfill({ response });
    });

    await page.goto(`${baseUrl}/test/kitchen`);
    const name = page.getByRole('textbox', { name: 'Nama pelanggan' });
    await name.fill(' A ');
    await page.getByRole('button').filter({ hasText: itemName }).first().click();
    const quantity = page.getByRole('button', { name: `Tambah ${itemName}`, exact: true });
    const create = page.getByRole('button', { name: 'Buat pesanan' });
    await create.click();
    await page.getByRole('alert').filter({ hasText: 'Nama pelanggan harus terdiri dari 2–60 karakter atau dikosongkan.' }).waitFor();
    assert.equal(quotes, 0);
    assert.equal(submissions.length, 0);
    assert.equal(await quantity.isEnabled(), true);
    await name.fill('Kasir pemulihan E2E');
    await create.click();
    await page.getByText('Harga pesanan kedaluwarsa. Buat pesanan lagi untuk memakai harga terbaru.').waitFor();
    assert.equal(await name.inputValue(), 'Kasir pemulihan E2E');
    assert.equal(await quantity.isEnabled(), true);
    await create.click();

    const resume = page.getByRole('button', { name: 'Lanjutkan pesanan' });
    const connectionError = page.getByRole('alert').filter({ hasText: 'Failed to fetch' });
    await connectionError.waitFor();
    assert.equal(await name.isDisabled(), true);
    await resume.click();
    await connectionError.waitFor();
    await resume.click();
    await page.getByText('Pesanan diterima.', { exact: true }).waitFor();
    assert.equal(await quantity.count(), 0);
    assert.equal(quotes, 2);
    assert.equal(acceptances, 2);
    assert.deepEqual(submissions.map(attempt => attempt.status), [409, 200, 200, 200]);
    assert.notEqual(submissions[0].quote, submissions[1].quote);
    assert.notEqual(submissions[0].key, submissions[1].key);
    assert.deepEqual(submissions.slice(2), [submissions[1], submissions[1]]);
    if (process.env.CAFE_E2E_SCREENSHOTS) await page.screenshot({
      path: resolve(process.env.CAFE_E2E_SCREENSHOTS, 'cashier-quote-recovery.png'),
    });
  } finally {
    await browser.close();
  }
}
