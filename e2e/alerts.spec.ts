import { test, expect } from './base.js';
import { mockEngine } from './mock.js';

test.beforeEach(async ({ page }) => {
    await mockEngine(page);
});

// The alert editor supports adding actions via the Add button AND a right-click
// menu (Swing parity).
test('alert editor adds an action via right-click', async ({ page }) => {
    await page.goto('/');
    await page.getByRole('button', { name: 'Alerts', exact: true }).click();
    await page.getByRole('button', { name: 'New Alert' }).click();
    await page.getByText('Classic editor').click();
    await expect(page).toHaveURL(/\/alerts\/.*\/edit/);

    await expect(page.getByText('No actions defined')).toBeVisible();
    await page.getByText('No actions defined').click({ button: 'right' });
    await page.getByRole('menu').getByText('Add Action').click();
    await expect(page.getByText('No actions defined')).toHaveCount(0);
});

test('importing an alert with a duplicate name can overwrite the existing id', async ({ page }) => {
    await page.goto('/alerts');
    await expect(page.getByText('Error Alert', { exact: true })).toBeVisible();

    const chooser = page.waitForEvent('filechooser');
    await page.getByRole('button', { name: 'Import Alert', exact: true }).first().click();
    await (await chooser).setFiles({
        name: 'duplicate-alert.xml',
        mimeType: 'application/xml',
        buffer: Buffer.from('<alertModel version="4.6.0"><id>foreign-id</id><name>Error Alert</name><enabled>true</enabled></alertModel>')
    });

    const dialog = page.getByRole('dialog', { name: 'Import Alert' });
    await expect(dialog.getByRole('button', { name: 'Create New', exact: true })).toBeVisible();
    const requestPromise = page.waitForRequest(request =>
        request.method() === 'POST' && new URL(request.url()).pathname === '/api/alerts');
    await dialog.getByRole('button', { name: 'Overwrite', exact: true }).click();
    const body = (await requestPromise).postData() || '';
    expect(body).toContain('<id>al-1</id>');
    expect(body).not.toContain('foreign-id');
});
