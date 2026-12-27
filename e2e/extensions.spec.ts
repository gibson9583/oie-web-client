import { test, expect } from './base.js';
import { mockEngine } from './mock.js';
import { FIXTURES } from './extensions-view-fixtures.js';

test.beforeEach(async ({ page }) => {
    await mockEngine(page, FIXTURES);
});

const STUB_ZIP = { name: 'ext.zip', mimeType: 'application/zip', buffer: Buffer.from('PK stub') };

test('installing an extension forwards to the engine and prompts a restart', async ({ page }) => {
    // The web admin just forwards the upload to the engine (which installs it and
    // serves any web UI); the extension loads after the engine restarts.
    await mockEngine(page, { ...FIXTURES, 'POST /_webadmin/plugins/_install': { engineInstalled: true, restartEngine: true } });
    await page.goto('/extensions');

    const chooser = page.waitForEvent('filechooser');
    await page.getByRole('button', { name: 'Install Extension', exact: true }).click();
    await (await chooser).setFiles(STUB_ZIP);

    await expect(page.locator('.toast-msg', { hasText: 'installed — restart the engine to load it' })).toBeVisible();
});
