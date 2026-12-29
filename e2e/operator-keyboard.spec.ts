import type { Page, Request } from '@playwright/test';
import { test, expect } from './base.js';
import { mockEngine } from './mock.js';
import { SAMPLE_USER } from './fixtures.js';
import { makeChannel } from './connector-fixtures.js';
import { command, tabTo } from './keyboard-helpers.js';

async function operator(page: Page, readOnly: boolean) {
    let signedIn = false;
    const changes: Request[] = [], reads: string[] = [];
    const channel = { ...makeChannel('c-started'), name: 'Demo Started' };
    const message = { channelId: channel.id, messageId: '71', processed: true,
        connectorMessages: { entry: [
            { int: 0, connectorMessage: { metaDataId: 0, connectorName: 'Source', status: 'RECEIVED',
                raw: { content: 'Incoming record', dataType: 'RAW' } } },
            { int: 1, connectorMessage: { metaDataId: 1, connectorName: 'Destination 1', status: 'ERROR',
                raw: { content: 'Failed delivery record', dataType: 'RAW' } } }
        ] } };
    if (readOnly) {
        await page.route('**/webadmin/plugins.json', async route => {
            const manifests = await (await route.fetch()).json();
            manifests.push({ id: 'keyboard-role', authorization: true, entry: '/plugins/keyboard-role/entry.js' });
            await route.fulfill({ json: manifests });
        });
        await page.route('**/plugins/keyboard-role/entry.js*', route => route.fulfill({
            contentType: 'text/javascript',
            body: `export function register(p) {
                p.setAuthorizationController({ checkTask: (group, task) =>
                    !['doEditChannel','doSaveChannel','doDeployChannel','doDeleteChannel','doRemoveAllMessages'].includes(task) });
            }`
        }));
    }
    page.on('request', request => {
        const path = new URL(request.url()).pathname;
        if (path.startsWith('/api/channels') && request.method() !== 'GET') changes.push(request);
        if (/\/messages\/\d+$/.test(path)) reads.push(path);
    });
    await mockEngine(page, {
        'GET /users/current': () => signedIn ? { user: SAMPLE_USER } : { __status: 401 },
        'POST /users/_login': () => { signedIn = true; return { status: 'SUCCESS' }; },
        'POST /users/_logout': () => { signedIn = false; return ''; },
        'GET /channels/c-started': { channel },
        'GET /channels/idsAndNames': { map: { entry: [{ string: ['c-started', channel.name] }] } },
        'GET /channels/c-started/connectorNames': { map: { entry: [{ int: 0, string: 'Source' }, { int: 1, string: 'Destination 1' }] } },
        'GET /channels/c-started/messages': { list: { message: [message] } },
        'GET /channels/c-started/messages/count': { long: 1 },
        'GET /channels/c-started/messages/71': { message },
        'GET /channels/c-started/messages/71/attachments': { list: [] },
    });
    await page.goto('/');
    const username = page.getByRole('textbox', { name: 'Username' });
    await expect(username).toBeFocused({ timeout: 15000 });
    await page.keyboard.type('admin');
    await page.keyboard.press('Tab');
    await expect(page.getByLabel('Password', { exact: true })).toBeFocused();
    await page.keyboard.type('admin');
    await page.keyboard.press('Enter');
    await expect(page.getByText(channel.name, { exact: true }).first()).toBeVisible({ timeout: 15000 });
    await command(page, '/Channels');
    const target = page.locator('tr[data-row-key="ch:c-started"]');
    await expect(target).toHaveAttribute('draggable', 'true');
    await command(page, 'Focus results');
    await expect(page.locator('tr[data-row-key="grp:__default__"]')).toBeFocused();
    await page.keyboard.press('ArrowRight');
    await expect(target).toBeFocused();
    await page.keyboard.press('Space');
    await expect(target).toHaveAttribute('aria-selected', 'true');
    return { changes, reads, target, username, signedIn: () => signedIn };
}

for (const readOnly of [false, true]) {
    test(`login → failed connector → same channel → ${readOnly ? 'restricted tasks' : 'cancel, retry and save'} → logout`, async ({ page }) => {
        const { target, changes, reads, username, signedIn } = await operator(page, readOnly);
        await command(page, 'Focus tasks');
        await tabTo(page, page.getByRole('button', { name: 'View Messages', exact: true }));
        await page.keyboard.press('Enter');
        const source = page.locator('tr[data-row-key="71:0"]');
        await expect(source).toBeVisible();
        await command(page, 'Focus results');
        await expect(source).toBeFocused();
        await page.keyboard.press('Enter');
        await expect(page.getByRole('region', { name: 'Message details' })).toContainText('Incoming record');
        await page.keyboard.press('ArrowRight');
        const destination = page.locator('tr[data-row-key="71:1"]');
        await expect(destination).toBeFocused();
        await expect(destination).toHaveAttribute('aria-selected', 'true');
        await expect(destination).toContainText(/error/i);
        await expect(page.getByRole('region', { name: 'Message details' })).toContainText('Failed delivery record');
        expect(reads.length).toBeGreaterThan(0);
        expect([...new Set(reads)]).toEqual(['/api/channels/c-started/messages/71']);
        await command(page, '/Channels');
        await expect(target).toBeFocused();
        await expect(target).toHaveAttribute('aria-selected', 'true');
        const edit = page.getByRole('button', { name: 'Edit Channel', exact: true });
        if (readOnly) {
            await expect(edit).toHaveCount(0);
            await page.keyboard.press('Enter');
            await expect(target).toBeFocused();
            await page.keyboard.press('Shift+F10');
            await expect(page.getByRole('menu')).toBeVisible();
            await expect(page.getByRole('menuitem', { name: /Edit Channel|Delete Channel/ })).toHaveCount(0);
            await page.keyboard.press('Escape');
            await expect(target).toBeFocused();
        } else {
            await expect(edit).toBeVisible();
            await page.keyboard.press('Enter');
            const name = page.getByRole('textbox', { name: 'Name', exact: true }).first();
            await expect(name).toHaveValue('Demo Started');
            await tabTo(page, name);
            await page.keyboard.press('ControlOrMeta+a');
            await page.keyboard.type('Updated receiver');
            await command(page, '/Channels');
            const prompt = page.getByRole('dialog', { name: 'Unsaved Changes' });
            await expect(prompt).toContainText('Updated receiver');
            await page.keyboard.press('Escape');
            await expect(prompt).toHaveCount(0);
            await expect(name).toHaveValue('Updated receiver');
            expect(changes).toHaveLength(0);
            await page.keyboard.press('Control+s');
            await expect.poll(() => changes.length).toBe(1);
            expect(changes[0].method()).toBe('PUT');
            expect(new URL(changes[0].url()).pathname).toBe('/api/channels/c-started');
            expect(changes[0].postData()).toContain('Updated receiver');
            await expect(page.locator('.content-row')).not.toHaveAttribute('inert');
            await command(page, '/Channels');
            await expect(target).toBeVisible();
        }
        await command(page, 'Focus navigation');
        await tabTo(page, page.locator('button.user-chip'));
        await page.keyboard.press('Enter');
        await expect(page.getByRole('menu')).toBeVisible();
        await page.keyboard.press('End');
        await expect(page.getByRole('menuitem', { name: 'Sign out' })).toBeFocused();
        await page.keyboard.press('Enter');
        await expect(username).toBeFocused();
        expect(signedIn()).toBe(false);
        expect(changes).toHaveLength(readOnly ? 0 : 1);
    });
}

test('held activation, pending save, failure and deliberate retry never deploy', async ({ page }) => {
    let finish!: () => void;
    const pending = new Promise<void>(resolve => { finish = resolve; });
    const { changes } = await operator(page, false);
    await page.route('**/api/channels/c-started*', async route => {
        if (route.request().method() !== 'PUT') return route.fallback();
        if (changes.length > 1) return route.fulfill({ json: true });
        await pending;
        await route.fulfill({ status: 503, json: { error: 'Save unavailable' } });
    });
    await page.keyboard.press('Enter');
    const field = page.getByRole('textbox', { name: 'Name', exact: true }).first();
    await tabTo(page, field);
    await page.keyboard.press('ControlOrMeta+a');
    await page.keyboard.type('Retry save');
    try {
        await page.keyboard.down('Control');
        await page.keyboard.down('s');
        await page.keyboard.down('s');
        await page.keyboard.up('s');
        await page.keyboard.up('Control');
        await expect(page.locator('.content-row')).toHaveAttribute('inert');
        await expect.poll(() => changes.length).toBe(1);
        await page.keyboard.press('Control+s');
        expect(changes).toHaveLength(1);
    } finally { finish(); }
    const error = page.getByRole('dialog', { name: 'Error' });
    await expect(error).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(error).toHaveCount(0);
    await tabTo(page, field);
    await page.keyboard.press('Control+s');
    await expect.poll(() => changes.length).toBe(2);
    await expect(page.locator('.content-row')).not.toHaveAttribute('inert');
    for (const write of changes) {
        expect(new URL(write.url()).pathname).toBe('/api/channels/c-started');
        expect(write.postData()).toContain('Retry save');
    }
});

test('help preference, skip, region cycle and native text editing', async ({ page }) => {
    await mockEngine(page);
    await page.goto('/');
    await expect(page.locator('main')).toBeFocused({ timeout: 15000 });
    await page.keyboard.press('?');
    const dialog = page.getByRole('dialog', { name: 'Keyboard Shortcuts' });
    await expect(dialog).toBeVisible();
    await expect(dialog.getByRole('checkbox')).toBeFocused();
    await page.keyboard.press('Space');
    await expect(dialog.getByText('Disabled', { exact: true })).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(dialog).toHaveCount(0);
    await page.keyboard.press('?');
    await expect(dialog).toHaveCount(0);
    await command(page, 'Focus navigation');
    const skip = page.getByRole('link', { name: 'Skip to main content' });
    await tabTo(page, skip, true);
    await page.keyboard.press('Enter');
    await expect(page.locator('main')).toBeFocused();
    await page.keyboard.press('F6');
    await expect(page.locator('.rail :focus')).toHaveCount(1);
    await page.keyboard.press('F6');
    await expect(page.locator('.view-tasks :focus')).toHaveCount(1);
    await page.keyboard.press('Shift+F6');
    await expect(page.locator('.rail :focus')).toHaveCount(1);
    await command(page, 'Keyboard Shortcuts');
    await expect(dialog.getByRole('checkbox')).not.toBeChecked();
    await page.keyboard.press('Space');
    await expect(dialog.getByText('Disabled', { exact: true })).toBeHidden();
    await page.keyboard.press('Escape');
    await command(page, '/Channels');
    const filter = page.locator('#channels-filter');
    await tabTo(page, filter);
    await page.keyboard.type('a?b');
    await page.keyboard.press('Shift+ArrowLeft');
    await page.keyboard.type('c');
    await expect(filter).toHaveValue('a?c');
    await expect(dialog).toHaveCount(0);
});

test('open Keyboard Shortcuts in the compact drawer, scroll the table and return to the opener', async ({ page }) => {
    await page.setViewportSize({ width: 375, height: 667 });
    await mockEngine(page);
    await page.goto('/');
    await expect(page.getByText('Demo Started', { exact: true }).first()).toBeVisible();
    await command(page, 'Focus navigation');
    const toggle = page.locator('.rail-toggle');
    await expect(toggle).toBeFocused();
    await page.keyboard.press('Enter');
    const help = page.getByRole('button', { name: 'Keyboard Shortcuts' });
    await tabTo(page, help);
    await page.keyboard.press('Enter');
    const dialog = page.getByRole('dialog', { name: 'Keyboard Shortcuts' });
    await expect(dialog.getByRole('checkbox', { name: 'Use ? to open keyboard shortcuts' })).toBeFocused();
    const table = dialog.getByRole('table');
    await expect(table.getByRole('columnheader')).toHaveText(['Action', 'Keyboard Shortcut']);
    await expect(table.locator('th[scope="rowgroup"]')).toHaveText(['General', 'Navigation', 'Tables and Lists', 'Code Editors']);
    await expect(table.getByRole('cell', { name: 'Shift plus Up arrow or Shift plus Down arrow' })).toBeVisible();
    const scroll = dialog.getByRole('region', { name: 'Shortcut list' });
    expect(await scroll.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
    await page.setViewportSize({ width: 667, height: 320 });
    await expect(table.getByRole('row', { name: /Command palette/ })).toBeInViewport({ ratio: 0.99 });
    await tabTo(page, scroll, true);
    await page.keyboard.press('PageDown');
    await expect.poll(() => scroll.evaluate(el => el.scrollTop)).toBeGreaterThan(0);
    await page.keyboard.press('Escape');
    await expect(help).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(toggle).toBeFocused();
});

test('focus stays visible and distinct from selection in compact light and dark views', async ({ page, browserName }) => {
    await page.setViewportSize({ width: 720, height: 600 });
    await mockEngine(page);
    await page.goto('/');
    await expect(page.getByText('Demo Started', { exact: true }).first()).toBeVisible();
    await command(page, '/Channels');
    await expect(page.locator('tr[data-row-key="ch:c-started"]')).toHaveAttribute('draggable', 'true');
    const rows = page.locator('[data-region=results] tbody tr');
    await expect(rows.nth(1)).toBeVisible();
    for (const theme of ['light', 'dark']) {
        await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
        await command(page, 'Focus results');
        await expect(rows.and(page.locator('[tabindex="0"]'))).toBeFocused();
        await page.keyboard.press('Home');
        await expect(rows.first()).toBeFocused();
        if (theme === 'light') await page.keyboard.press('Space');
        await expect(rows.first()).toHaveAttribute('aria-selected', 'true');
        await page.keyboard.press('End');
        await expect(rows.last()).toBeFocused();
        await expect(rows.last()).toBeInViewport({ ratio: 0.4 });
        await expect(rows.last()).toHaveAttribute('aria-selected', 'false');
        await expect(rows.first()).toHaveAttribute('aria-selected', 'true');
        await expect(rows.last()).toHaveCSS('outline-style', 'solid');
        if (theme === 'light') await command(page, 'Toggle light/dark mode');
    }
    if (browserName === 'chromium') {
        await page.emulateMedia({ forcedColors: 'active' });
        await expect(rows.last()).toHaveCSS('outline-width', '3px');
        await expect(rows.last()).toBeFocused();
    }
});
