import { test, expect } from './base.js';
import { mockEngine } from './mock.js';

import { statusXml } from './deployment-status.js';

test('F07: failed discovery blocks sending and Retry recovers the explicit destinations', async ({ page }) => {
    await page.route('**/vendor/monaco/**', route => route.abort());
    await mockEngine(page);
    await page.goto('/messages/c-started');
    await expect(page.getByRole('button', { name: 'Send Message', exact: true })).toBeVisible();
    let reads = 0;
    let sends = 0;
    await page.route('**/api/channels/c-started/status', async route => {
        expect(route.request().headers().accept).toContain('application/xml');
        if (++reads === 1) await route.fulfill({ status: 503, body: 'discovery unavailable' });
        else await route.fulfill({ contentType: 'application/xml', body: statusXml() });
    });
    await page.route('**/api/channels/c-started/messages*', async route => {
        if (route.request().method() !== 'POST') return route.fallback();
        sends++;
        expect(route.request().postDataJSON()['com.mirth.connect.donkey.model.message.RawMessage'].destinationMetaDataIds.int).toEqual([3]);
        await route.fulfill({ status: 200, body: '' });
    });
    await page.getByRole('button', { name: 'Send Message', exact: true }).click();
    const failed = page.getByRole('dialog', { name: 'Unable to Load Destinations' });
    await expect(failed).toContainText('No message has been sent');
    await expect(page.getByRole('button', { name: 'Process Message', exact: true })).toHaveCount(0);
    expect(sends).toBe(0);
    await failed.getByRole('button', { name: 'Retry', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'Message', exact: true });
    await dialog.locator('textarea.ce-area').fill('MSH|synthetic regression payload');
    await dialog.getByRole('row', { name: 'Excluded' }).getByRole('checkbox').uncheck();
    await dialog.getByRole('button', { name: 'Process Message', exact: true }).click();
    await expect.poll(() => sends).toBe(1);
});

test('F07: malformed XML deployed discovery blocks sending and can be retried', async ({ page }) => {
    await page.route('**/vendor/monaco/**', route => route.abort());
    let sends = 0, statusReads = 0;
    await mockEngine(page, {
        'GET /channels/c-started/status': () => ++statusReads === 1 ? '<dashboardStatus>' : statusXml(),
        'POST /channels/c-started/messagesWithObj': () => { sends++; return { long: 1 }; },
    });
    await page.goto('/dashboard');
    await page.getByText('Demo Started', { exact: true }).first().click();
    await page.getByRole('button', { name: 'Send Message', exact: true }).click();
    const error = page.getByRole('dialog', { name: 'Unable to Load Destinations', exact: true });
    await expect(error).toBeVisible();
    await expect(page.getByRole('button', { name: 'Process Message', exact: true })).toHaveCount(0);
    expect(sends).toBe(0);
    expect(statusReads).toBe(1);
    await error.getByRole('button', { name: 'Retry', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'Message', exact: true });
    await expect(dialog.getByRole('row', { name: 'Selected', exact: true })).toBeVisible();
    await expect(dialog.getByRole('row', { name: 'Excluded', exact: true })).toBeVisible();
    expect(statusReads).toBe(2);
    expect(sends).toBe(0);
});

test("late destination discovery cookie-change cannot reopen a previous session's dialog", async ({ page }) => {
    await mockEngine(page, { 'GET /users/current': (request: any) =>
        request.headers()['x-oie-context']?.includes('replacement-session') ? { __status: 401 } : { user: { id: 1, username: 'admin' } } });
    let started = false;
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    await page.route('**/api/channels/c-started/status', async route => {
        started = true;
        await gate;
        await route.fulfill({ contentType: 'application/xml', body: statusXml() });
    });
    await page.goto('/messages/c-started');
    await page.getByRole('button', { name: 'Send Message', exact: true }).click();
    await expect.poll(() => started).toBe(true);
    await page.evaluate(() => { document.cookie = 'oie-login=replacement-session; path=/'; });
    const response = page.waitForResponse('**/api/channels/c-started/status');
    release();
    await response;
    await expect(page.getByRole('button', { name: 'Sign in', exact: true })).toBeVisible();
    // Let the rejected response's catch continuation run before checking absence.
    await page.waitForTimeout(150);
    await expect(page.getByRole('dialog')).toHaveCount(0);
});

test('dashboard lazy Send module cannot start discovery after its initiating session expires', async ({ page }) => {
    let discoveries = 0, loading = false;
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    await mockEngine(page, {
        'GET /session-expiry-probe': { __status: 401 }, 'GET /users/current': (request: any) => request.headers()['x-oie-context']?.includes('replacement-session') ? { __status: 401 } : { user: { id: 1, username: 'admin' } },
        'GET /channels/c-started/status': () => { discoveries++; return statusXml(); },
    });
    await page.route('**/assets/messages-*.js', async route => {
        const response = await route.fetch();
        loading = true;
        await gate;
        await route.fulfill({ response });
    });
    await page.goto('/dashboard');
    await page.getByText('Demo Started', { exact: true }).click();
    await page.getByRole('button', { name: 'Send Message', exact: true }).click();
    await expect.poll(() => loading).toBe(true);
    await page.evaluate(async () => {
        const api = await import(String('/core/api.js'));
        await api.get('/session-expiry-probe').catch(() => {});
    });
    await expect(page.getByRole('button', { name: 'Sign in', exact: true })).toBeVisible();
    const response = page.waitForResponse('**/assets/messages-*.js');
    release();
    await response;
    await page.waitForTimeout(150);
    await expect(page.getByRole('dialog')).toHaveCount(0);
    expect(discoveries).toBe(0);
});
