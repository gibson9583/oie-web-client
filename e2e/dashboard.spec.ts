import { test, expect } from './base.js';
import { mockEngine } from './mock.js';

test.beforeEach(async ({ page }) => {
    await mockEngine(page);   // authenticated happy-path defaults
});

test('Send Message rejects multiple channels from the group selection sidebar', async ({ page }) => {
    let reads = 0, sends = 0;
    page.on('request', request => {
        const path = new URL(request.url()).pathname;
        if (/\/channels\/[^/]+\/(status|connectorNames)$/.test(path)) reads++;
        if (request.method() === 'POST' && path.endsWith('/messagesWithObj')) sends++;
    });
    await page.goto('/dashboard');
    await page.locator('tr', { hasText: '[Default Group]' }).click({ button: 'right' });
    await page.keyboard.press('Escape');
    await page.getByRole('button', { name: 'Send Message', exact: true }).click();
    await expect(page.getByRole('dialog', { name: 'Warning', exact: true }))
        .toContainText('This operation can only be performed on a single channel.');
    await expect(page.getByRole('dialog', { name: 'Message', exact: true })).toHaveCount(0);
    expect(reads).toBe(0);
    expect(sends).toBe(0);
});
