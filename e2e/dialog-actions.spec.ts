import { test, expect } from './base.js';
import type { Request } from '@playwright/test';
import { mockEngine } from './mock.js';
import { channelStatus } from './dialog-actions-fixtures.js';

test('channel context-menu deletion lists its captured selection', async ({ page }) => {
    await mockEngine(page);
    await page.goto('/channels');
    await page.getByText('Demo Started', { exact: true }).click();
    await page.getByText('Demo Stopped', { exact: true }).click({ modifiers: ['ControlOrMeta'] });
    await page.getByText('Demo Stopped', { exact: true }).click({ button: 'right' });
    await page.getByRole('menuitem', { name: 'Delete Channel', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'Delete channels', exact: true });
    await expect(dialog).toContainText('"Demo Started"');
    await expect(dialog).toContainText('"Demo Stopped"');
    await dialog.getByRole('button', { name: 'Cancel', exact: true }).click();
});

test('clear statistics scopes the connector task and context menu to a single connector', async ({ page }) => {
    const writes: Request[] = [];
    await mockEngine(page, {
        'GET /channels/statuses': { list: { dashboardStatus: [
            channelStatus('first', 'First channel', 7), channelStatus('second', 'Second channel', 3)
        ] } },
        'POST /channels/_clearStatistics': (request: Request) => { writes.push(request); return ''; }
    });
    await page.setViewportSize({ width: 1800, height: 900 }); // Keep the statistics range toggle inline.
    await page.goto('/dashboard');
    await page.getByRole('row').filter({ has: page.getByText('First channel', { exact: true }) }).locator('.twisty').click();
    const source = page.getByText('Source', { exact: true });
    const archive = page.getByText('Archive', { exact: true });
    const task = page.getByRole('button', { name: 'Clear Statistics', exact: true });
    const item = page.getByRole('menuitem', { name: 'Clear Statistics', exact: true });
    const clearErrors = async (connector: string) => {
        const dialog = page.getByRole('dialog', { name: 'Clear Statistics', exact: true });
        await expect(dialog).toContainText(connector);
        await expect(dialog).toContainText('First channel');
        await expect(dialog).not.toContainText('Second channel');
        await dialog.getByRole('checkbox', { name: 'Errored', exact: true }).check();
        await dialog.getByRole('button', { name: 'Clear', exact: true }).click();
        await expect(dialog).toHaveCount(0);
    };
    await source.click();
    await task.click();
    await clearErrors('Source');

    await page.getByText('Second channel', { exact: true }).click();
    await archive.click({ button: 'right' });
    await item.click();
    await clearErrors('Archive');
    await expect(page.getByRole('row', { selected: true })).toContainText('Archive');
    expect(writes.map(r => r.postData())).toEqual([
        '<map><entry><string>first</string><list><int>0</int></list></entry></map>',
        '<map><entry><string>first</string><list><int>12</int></list></entry></map>'
    ]);
    for (const write of writes) {
        expect(Object.fromEntries(new URL(write.url()).searchParams)).toEqual({
            received: 'false', filtered: 'false', sent: 'false', error: 'true'
        });
    }

    await source.click();
    await page.getByRole('radio', { name: 'Lifetime' }).click();
    await expect(task).toHaveCount(0);
    await archive.click({ button: 'right' });
    await expect(page.getByRole('menuitem', { name: 'Refresh', exact: true })).toBeVisible();
    await expect(item).toHaveCount(0);
    await page.keyboard.press('Escape');
    await page.getByRole('radio', { name: 'Current' }).click();
    await expect(task).toBeVisible();
    await page.evaluate(async () => {
        const { platform } = await import(String('@oie/web-shell'));
        platform.setAuthorizationController({ checkTask: (group: string, action: string) =>
            group !== 'dashboard' || action !== 'doClearStats' });
    });
    await page.getByText('First channel destination', { exact: true }).click();
    await expect(task).toHaveCount(0);
    await archive.click({ button: 'right' });
    await expect(page.getByRole('menuitem', { name: 'Refresh', exact: true })).toBeVisible();
    await expect(item).toHaveCount(0);
});

test('clear statistics keeps the choices and original targets for retry after an engine failure', async ({ page }) => {
    const writes: Request[] = [];
    const sourceOnly = {
        channelId: 'source-only', name: 'Source only', state: 'STARTED',
        childStatuses: { dashboardStatus: {
            channelId: 'source-only', metaDataId: 0, name: 'Source', statusType: 'SOURCE_CONNECTOR', state: 'STARTED'
        } }
    };
    await mockEngine(page, {
        'GET /channels/statuses': () => ({ list: {
            dashboardStatus: writes.length ? channelStatus('source-only', 'Redeployed with destination', 19) : sourceOnly
        } }),
        'POST /channels/_clearStatistics': (request: Request) => {
            writes.push(request);
            return writes.length === 1 ? { __status: 500, body: 'Unable to clear statistics' } : '';
        }
    });
    await page.goto('/dashboard');
    await page.getByText('Source only', { exact: true }).click({ button: 'right' });
    await page.getByRole('menuitem', { name: 'Clear Statistics', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'Clear Statistics', exact: true });
    const received = dialog.getByRole('checkbox', { name: 'Received', exact: true });
    const clear = dialog.getByRole('button', { name: 'Clear', exact: true });
    await received.check();
    await clear.click();
    const error = page.getByRole('dialog', { name: 'Error', exact: true });
    await expect(error).toContainText('Clear statistics failed');
    await error.getByRole('button', { name: 'Close', exact: true }).last().click();
    await expect(page.getByText('Redeployed with destination', { exact: true })).toBeVisible();
    await expect(received).toBeChecked();
    await clear.click();
    await expect(dialog).toHaveCount(0);
    expect(writes).toHaveLength(2);
    expect(writes[0].postData()).toBe('<map><entry><string>source-only</string><list><null/><int>0</int></list></entry></map>');
    expect(writes[1].url()).toBe(writes[0].url());
    expect(writes[1].postData()).toBe(writes[0].postData());
});

test('a large deletion selection keeps every full name readable and the actions visible', async ({ page }, testInfo) => {
    const channels = Array.from({ length: 200 }, (_, index) => ({
        '@version': '4.6.0', id: `channel-${index}`, name: `Channel${String(index).padStart(3, '0')}${'x'.repeat(30)}`, revision: 1
    }));
    await mockEngine(page, { 'GET /channels': { list: { channel: channels } } });
    await page.goto('/channels');
    await page.getByText(channels[0].name, { exact: true }).click();
    await page.getByText(channels[199].name, { exact: true }).click({ modifiers: ['Shift'] });
    await page.getByRole('button', { name: 'Delete Channel', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'Delete channels', exact: true });
    for (const channel of channels) await expect(dialog).toContainText(channel.name);
    for (const width of [1280, 420]) {
        await page.setViewportSize({ width, height: 800 });
        await expect(dialog.getByRole('button', { name: 'Cancel', exact: true })).toBeInViewport();
        await expect(dialog.getByRole('button', { name: 'Delete', exact: true })).toBeInViewport();
        const bounds = await dialog.boundingBox();
        expect(bounds!.x).toBeGreaterThanOrEqual(0);
        expect(bounds!.x + bounds!.width).toBeLessThanOrEqual(width);
        expect(await dialog.locator('.modal-body').evaluate(body => body.scrollWidth <= body.clientWidth)).toBe(true);
        expect(await dialog.locator('.modal-body').evaluate(body => body.scrollHeight > body.clientHeight)).toBe(true);
        expect(await dialog.locator('.modal-body').evaluate(body => { body.scrollTop = body.scrollHeight; return body.scrollTop > 0; })).toBe(true);
        expect(await dialog.evaluate(element => {
            const rect = element.getBoundingClientRect();
            return element.contains(document.elementFromPoint(rect.left + 24, rect.top + 80));
        })).toBe(true);
        if (testInfo.project.name === 'ui') await page.screenshot({ path: testInfo.outputPath(`delete-channels-${width}.png`) });
    }
    await dialog.getByRole('button', { name: 'Cancel', exact: true }).click();
});

for (const fallback of [false, true]) {
    test(`F06: ${fallback ? 'DOM fallback' : 'Radix'} dialog serializes async actions and defers dismissal`, async ({ page }) => {
        await mockEngine(page);
        await page.goto('/users');
        await expect(page.getByRole('button', { name: 'New User', exact: true })).toBeVisible();
        await page.evaluate(async fallback => {
            const ui = await import(String('/core/ui.js'));
            if (fallback) ui.setDialogRenderer(null);
            const state: any = (window as any).__dialogTest = { calls: 0, release: null };
            ui.modal({ title: 'Pending operation', body: ui.h('input', { value: 'Submitted' }), buttons: [
                { label: 'Cancel' }, { label: 'Execute', primary: true, onClick: async () => {
                    state.calls++;
                    await new Promise(resolve => { state.release = resolve; });
                    return false;
                } },
            ] });
        }, fallback);
        const dialog = page.getByRole('dialog', { name: 'Pending operation', exact: true });
        const execute = dialog.getByRole('button', { name: 'Execute', exact: true });
        await execute.evaluate(button => { (button as HTMLButtonElement).click(); (button as HTMLButtonElement).click(); });
        await expect(dialog.getByRole('status')).toContainText('Working');
        await execute.press('Enter');
        await page.keyboard.press('Escape');
        await dialog.getByRole('button', { name: 'Cancel', exact: true }).evaluate(button => (button as HTMLButtonElement).click());
        await dialog.getByRole('button', { name: 'Close', exact: true }).evaluate(button => (button as HTMLButtonElement).click());
        await expect(dialog).toBeVisible();
        expect(await page.evaluate(() => (window as any).__dialogTest.calls)).toBe(1);
        expect(await dialog.locator('input').evaluate(input => !!input.closest('[inert]'))).toBe(true);
        await page.evaluate(() => (window as any).__dialogTest.release());
        await expect(dialog).not.toHaveAttribute('aria-busy');
        await expect(dialog.locator('input')).toHaveValue('Submitted');
        await page.keyboard.press('Escape');
        await expect(dialog).toHaveCount(0);
    });
}
