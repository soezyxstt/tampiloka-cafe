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
            ...window.__fixture, apiBaseUrl: location.origin, roleLabel: 'kitchen',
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
