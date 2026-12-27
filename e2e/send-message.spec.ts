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

test('F06: an unknown send outcome requires an explicit duplicate-risk decision before retry', async ({ page }) => {
    await page.route('**/vendor/monaco/**', route => route.abort());
    await mockEngine(page);
    let sends = 0;
    await page.route('**/api/channels/c-started/messages*', async route => {
        if (route.request().method() !== 'POST') return route.fallback();
        if (++sends === 1) await route.abort('failed');
        else await route.fulfill({ status: 200, body: '' });
    });
    await page.goto('/messages/c-started');
    await page.getByRole('button', { name: 'Send Message', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'Message', exact: true });
    await dialog.locator('textarea.ce-area').fill('MSH|synthetic uncertain outcome');
    await dialog.getByRole('button', { name: 'Process Message', exact: true }).click();
    const error = page.getByRole('dialog', { name: 'Error', exact: true });
    await expect(error).toContainText('Verify the engine result');
    await error.getByRole('button', { name: 'Close', exact: true }).last().click();
    await dialog.getByRole('button', { name: 'Process Message', exact: true }).click();
    const retry = page.getByRole('dialog', { name: 'Retry Message', exact: true });
    await expect(retry).toContainText('duplicate');
    await retry.getByRole('button', { name: 'Cancel', exact: true }).click();
    expect(sends).toBe(1);
    await dialog.getByRole('button', { name: 'Process Message', exact: true }).click();
    await retry.getByRole('button', { name: 'Resend Message', exact: true }).click();
    await expect(dialog).toHaveCount(0);
    expect(sends).toBe(2);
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

test('F07: dashboard sends subset using deployed destinations despite saved additions, removals and renames', async ({ page }) => {
    await page.route('**/vendor/monaco/**', route => route.abort());
    let sends = 0, statusReads = 0;
    await mockEngine(page, {
        'GET /channels/c-started/connectorNames': { map: { entry: [
            { int: 0, string: 'Source' }, { int: 3, string: 'Renamed since deployment' }, { int: 9, string: 'Not deployed yet' }
        ] } },
        'GET /channels/c-started/status': () => { statusReads++; return statusXml([
            { id: 3, name: 'Deployed name' }, { id: 7, name: 'Removed from saved channel' }
        ]); },
        'POST /channels/c-started/messagesWithObj': (request: any) => {
            sends++;
            const raw = request.postDataJSON()['com.mirth.connect.donkey.model.message.RawMessage'];
            expect(raw.destinationMetaDataIds.int).toEqual([7]);
            return { long: 1 };
        },
    });
    await page.goto('/dashboard');
    await page.getByText('Demo Started', { exact: true }).first().click();
    await page.getByRole('button', { name: 'Send Message', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'Message', exact: true });
    await expect(dialog.getByRole('row', { name: 'Deployed name', exact: true })).toBeVisible();
    await expect(dialog.getByRole('row', { name: 'Removed from saved channel', exact: true })).toBeVisible();
    await expect(dialog.getByText('Renamed since deployment', { exact: true })).toHaveCount(0);
    await expect(dialog.getByText('Not deployed yet', { exact: true })).toHaveCount(0);
    await dialog.locator('textarea.ce-area').fill('Deployment parity');
    await dialog.getByRole('row', { name: 'Deployed name', exact: true }).getByRole('checkbox').uncheck();
    await dialog.getByRole('button', { name: 'Process Message', exact: true }).click();
    await expect(dialog).toHaveCount(0);
    expect(sends).toBe(1);
    expect(statusReads).toBe(1);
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
