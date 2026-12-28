import type { Request } from '@playwright/test';
import { test, expect } from './base.js';
import { mockEngine } from './mock.js';
import { command, tabTo } from './keyboard-helpers.js';

test('Users, Alerts and Extensions keep operation targets separate from focus', async ({ page }) => {
    const mutations: string[] = [];
    page.on('request', r => {
        const path = new URL(r.url()).pathname;
        if (/^\/api\/(users|alerts|extensions)\b/.test(path) && r.method() !== 'GET') mutations.push(path);
    });
    await mockEngine(page, {
        'GET /extensions/connectors': { map: { entry: [
            { string: 'File Reader', connectorMetaData: { name: 'File Reader', author: 'OIE', pluginVersion: '4.6.0' } }
        ] } },
        'GET /extensions/plugins': { map: { entry: [
            { string: 'Data Pruner', pluginMetaData: { name: 'Data Pruner', author: 'OIE', pluginVersion: '4.6.0' } }
        ] } },
        'GET /extensions/*/enabled': 'true'
    });
    await page.goto('/');
    await expect(page.getByText('Demo Started', { exact: true }).first()).toBeVisible({ timeout: 15000 });
    await command(page, '/Users');
    const users = page.getByRole('table', { name: 'Users' });
    await expect(users.getByRole('cell', { name: 'operator', exact: true })).toBeVisible();
    await command(page, 'Focus results');
    const first = users.locator('tbody > tr').first();
    await expect(first).toBeFocused();
    await page.keyboard.press('Space');
    await page.keyboard.press('End');
    const last = users.locator('tbody > tr').last();
    await expect(last).toBeFocused();
    await expect(first).toHaveAttribute('aria-selected', 'true');
    await page.keyboard.press('F2');
    await expect(last.getByRole('button', { name: 'Row actions' })).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(last).toBeFocused();
    await page.keyboard.down('Enter');
    const dialog = page.getByRole('dialog', { name: /Edit User/ });
    await expect(dialog).toBeVisible();
    await page.keyboard.down('Enter');
    await page.keyboard.up('Enter');
    await expect(dialog).toBeVisible();
    await page.keyboard.press('Control+k');
    await expect(page.locator('.cmdk')).toHaveCount(0);
    await page.keyboard.press('Escape');
    await expect(last).toBeFocused();
    await command(page, '/Alerts');
    const alerts = page.getByRole('table', { name: 'Alerts' });
    await expect(alerts).toBeVisible();
    await command(page, 'Focus results');
    await expect(alerts.locator('tbody tr').first()).toBeFocused();
    await page.keyboard.press('Space');
    await page.keyboard.press('Shift+ArrowDown');
    await expect(alerts.locator('tr[aria-selected=true]')).toHaveCount(2);
    await page.keyboard.press('Home');
    await expect(alerts.locator('tr[aria-selected=true]')).toHaveCount(2);
    await page.keyboard.press('Shift+F10');
    await expect(page.getByRole('menuitem', { name: 'Refresh' })).toBeFocused();
    await expect(page.getByRole('menuitem', { name: 'Edit Alert' })).toHaveCount(0);
    await page.keyboard.press('Escape');
    await command(page, '/Extensions');
    const conn = page.getByRole('table', { name: 'Connectors' }).locator('tbody tr');
    const plug = page.getByRole('table', { name: 'Plugins', exact: true }).locator('tbody tr');
    await expect(conn).toContainText('File Reader');
    await command(page, 'Focus results');
    await expect(conn).toBeFocused();
    await page.keyboard.press('Space');
    await expect(conn).toHaveAttribute('aria-selected', 'true');
    await tabTo(page, plug);
    await page.keyboard.press('Enter');
    await expect(plug).toHaveAttribute('aria-selected', 'true');
    await expect(conn).toHaveAttribute('aria-selected', 'false');
    await expect(page.getByRole('button', { name: 'Disable', exact: true })).toBeVisible();
    expect(mutations).toEqual([]);
});

test('classic alert Save waits for the form, including fallback after an options failure', async ({ page }) => {
    const alertModel = {
        '@version': '4.6.0', id: 'locked', name: 'Original', enabled: true,
        trigger: { '@class': 'defaultTrigger', regex: '', errorEventTypes: { errorEventType: ['ANY'] },
            alertChannels: { newChannelSource: false, newChannelDestination: false } },
        actionGroups: { alertActionGroup: [{ actions: null, subject: '', template: '' }] }, properties: null,
    };
    let reads = 0;
    let release!: () => void;
    const pending = new Promise<void>(resolve => { release = resolve; });
    const writes: Request[] = [];
    await mockEngine(page, {
        'GET /alerts/locked': () => ++reads === 1 ? { __status: 500 } : { alertModel },
        'GET /alerts/options': async () => { await pending; return { __status: 500 }; },
        'PUT /alerts/locked': (request: Request) => { writes.push(request); return ''; },
    });
    const save = page.getByRole('button', { name: 'Save Alert', exact: true });
    try {
        await page.goto('/alerts/locked/edit');
        await expect(page.getByText(/Could not load alert/)).toBeVisible();
        await expect(save).toBeDisabled();
        const options = page.waitForRequest('**/api/alerts/options');
        await page.reload();
        await options;
        await expect(page.getByText('Loading alert…')).toBeVisible();
        await expect(save).toBeDisabled();
        await page.keyboard.press('Control+s');
        await page.keyboard.press('Control+k');
        await expect(page.locator('.cmdk-field input')).toBeFocused();
        await page.keyboard.type('Save changes');
        await expect(page.locator('.cmdk-label').filter({ hasText: /^Save changes$/ })).toHaveCount(0);
        await page.keyboard.press('Escape');
        expect(reads).toBe(2);
        expect(writes).toEqual([]);
    } finally { release(); }

    await expect(save).toBeEnabled();
    await page.getByRole('textbox', { name: 'Alert Name' }).fill('Submitted');
    await page.keyboard.press('Control+s');
    await expect(page).toHaveURL(/\/alerts$/);
    expect(reads).toBe(3); // One conflict check for the accepted save.
    expect(writes).toHaveLength(1);
    expect(writes[0].postDataJSON().alertModel).toMatchObject({ id: 'locked', name: 'Submitted', enabled: true });
});

test('configuration map uses row actions and saves the active tab once', async ({ page }) => {
    const saves: Request[] = [];
    await mockEngine(page, {
        'GET /server/configurationMap': { map: { entry: [
            { string: 'demo.key', 'com.mirth.connect.util.ConfigurationProperty': { value: 'original', comment: '' } }
        ] } },
        'PUT /server/configurationMap': (request: Request) => { saves.push(request); return ''; }
    });
    await page.goto('/');
    await expect(page.getByText('Demo Started', { exact: true }).first()).toBeVisible({ timeout: 15000 });
    await command(page, '/Settings');
    const server = page.getByRole('tab', { name: 'Server', exact: true });
    await tabTo(page, server);
    for (const tab of ['Administrator', 'Tags', 'Configuration Map']) {
        await page.keyboard.press('ArrowRight');
        await expect(page.getByRole('tab', { name: tab, exact: true })).toHaveAttribute('aria-selected', 'true');
    }
    const row = page.locator('main table.dt tbody tr').first();
    await expect(row.getByLabel('Key', { exact: true })).toHaveValue('demo.key');
    await tabTo(page, row);
    await page.keyboard.press('Shift+F10');
    await expect(page.getByRole('menuitem', { name: 'Edit Value' })).toBeFocused();
    await expect(page.getByRole('menuitem', { name: 'Insert Row Above' })).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(row).toBeFocused();
    await page.keyboard.press('F2');
    await expect(row.getByLabel('Key', { exact: true })).toBeFocused();
    await tabTo(page, row.getByLabel('Comment', { exact: true }));
    await page.keyboard.type('keyboard edit');
    await page.keyboard.press('Control+s');
    await expect.poll(() => saves.length).toBe(1);
    expect(saves[0].postData()).toContain('keyboard edit');
    expect(saves[0].postData()).toContain('demo.key');
    await expect(page.locator('.content-row')).not.toHaveAttribute('inert');
});

test('dashboard dock keyboard resizing and server log inspection', async ({ page }) => {
    await mockEngine(page, {
        'GET /extensions/serverlog': { serverLogItem: [2, 1].map(id => ({
            id: String(id), level: 'INFO', message: 'Log item ' + id, date: { time: 1700000000000 + id }
        })) }
    });
    await page.goto('/');
    const log = page.locator('table.server-log');
    await expect(log).toBeVisible({ timeout: 15000 });
    await command(page, 'Focus filters');
    await expect(page.locator('[data-region="filter"] :focus')).toHaveCount(1);
    const split = page.getByRole('separator', { name: 'Dashboard details' });
    await tabTo(page, split);
    const height = Number(await split.getAttribute('aria-valuenow'));
    await page.keyboard.press('ArrowUp');
    await expect(split).toHaveAttribute('aria-valuenow', String(height + 16));
    const timestamp = log.getByRole('columnheader', { name: 'Timestamp' });
    await tabTo(page, timestamp);
    await page.keyboard.press('Enter');
    await expect(timestamp).toHaveAttribute('aria-sort', 'ascending');
    const rows = log.locator('tbody tr');
    await tabTo(page, log.locator('tbody tr[tabindex="0"]'));
    await page.keyboard.press('Home');
    await expect(rows.first()).toBeFocused();
    await page.keyboard.press('End');
    await expect(rows.last()).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(page.getByRole('dialog', { name: 'Server Log Entry' })).toContainText('Log item 2');
    await page.keyboard.press('Escape');
    await expect(rows.last()).toBeFocused();
});

test('a registered Settings panel keeps its own keys and permits Tab out in both directions', async ({ page }) => {
    await mockEngine(page, { 'GET /webplugins': [] });
    await page.route('**/webadmin/plugins.json', route => route.fulfill({ json: [
        { id: 'keyboard-panel', entry: '/plugins/keyboard-panel/entry.js' }
    ] }));
    await page.route('**/plugins/keyboard-panel/entry.js*', route => route.fulfill({
        contentType: 'application/javascript', body: `export function register(p) {
            p.registerSettingsPanel({ label: 'Keyboard Panel', component() {
                const [value, setValue] = p.React.useState('');
                return p.React.createElement('input', { 'aria-label': 'Panel value', value,
                    onChange: e => setValue(e.target.value),
                    onKeyDown: e => {
                        if (e.ctrlKey && e.key === 'k') {
                            e.preventDefault();
                            setValue('handled by panel');
                            p.ui.toast('Panel command received', 'info', 60000);
                        }
                    }
                });
            } });
        }`
    }));
    await page.goto('/');
    await expect(page.getByText('Demo Started', { exact: true }).first()).toBeVisible();
    await command(page, 'Settings: Keyboard Panel');
    const tab = page.getByRole('tab', { name: 'Keyboard Panel' });
    const input = page.getByRole('textbox', { name: 'Panel value' });
    await expect(tab).toHaveAttribute('aria-selected', 'true');
    await tabTo(page, input);
    await page.keyboard.press('Control+k');
    await expect(input).toBeFocused();
    await expect(input).toHaveValue('handled by panel');
    await expect(page.locator('.cmdk')).toHaveCount(0);
    await tabTo(page, tab, true);
    await tabTo(page, input);
    // The plugin is last in main. Verify forward exit to the host's
    // notification without depending on how the browser wraps at the end.
    const notification = page.locator('.toast').filter({ hasText: 'Panel command received' });
    await tabTo(page, notification);
    await page.keyboard.press('Escape');
    await expect(notification).toHaveCount(0);
});

test('F6 leaves a Settings plugin dialog and its opener alone until dismissal', async ({ page }) => {
    await mockEngine(page);
    await page.route('**/webadmin/plugins.json', route => route.fulfill({ json: [
        { id: 'roles', entry: '/plugins/roles/entry.js' }
    ] }));
    await page.route('**/plugins/roles/entry.js*', route => route.fulfill({
        contentType: 'application/javascript', body: `export function register(p) {
            const h = p.React.createElement;
            p.registerSettingsPanel({ label: 'Roles', component() {
                const [open, setOpen] = p.React.useState(false);
                const opener = p.React.useRef(null);
                return h('div', null,
                    h('button', { ref: opener, onClick: () => setOpen(true) }, 'Add role'),
                    h('div', { hidden: !open, style: { position: 'fixed', inset: 0, zIndex: 95 } },
                        h('div', { role: 'dialog', 'aria-label': 'Add role', onKeyDown: e => {
                            if (e.key === 'Escape') { setOpen(false); opener.current.focus(); }
                        } }, h('input', { 'aria-label': 'Role name' }))));
            } });
        }`
    }));
    await page.goto('/settings?tab=Roles');
    const opener = page.getByRole('button', { name: 'Add role' });
    await expect(opener).toBeVisible();
    await command(page, 'Focus details');
    await tabTo(page, opener);
    await page.keyboard.press('Enter');
    const dialog = page.getByRole('dialog', { name: 'Add role' });
    await expect(dialog).toBeVisible();
    // Observe the shell's decision before suppressing browser chrome navigation.
    const handled = await page.evaluateHandle(() => {
        const results: boolean[] = [];
        window.addEventListener('keydown', event => {
            if (event.key !== 'F6') return;
            results.push(event.defaultPrevented);
            event.preventDefault();
        });
        return results;
    });
    await page.keyboard.press('F6');
    await expect(opener).toBeFocused();
    const name = dialog.getByRole('textbox', { name: 'Role name' });
    await tabTo(page, name);
    await page.keyboard.type('New draft');
    for (const key of ['Shift+F6', 'F6']) {
        await page.keyboard.press(key);
        await expect(name).toBeFocused();
    }
    await page.keyboard.press('Enter');
    await expect(name).toHaveValue('New draft');
    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
    await expect(opener).toBeFocused();
    await page.keyboard.press('F6');
    await expect(page.locator('.rail :focus')).toHaveCount(1);
    await page.keyboard.press('Shift+F6');
    await expect(opener).toBeFocused();
    expect(await handled.jsonValue()).toEqual([false, false, false, true, true]);
});

test('customize moves groups and items by menu and keeps the task toggle reachable', async ({ page }) => {
    await mockEngine(page);
    await page.goto('/');
    await expect(page.getByText('Demo Started', { exact: true }).first()).toBeVisible();
    await command(page, 'Focus tasks');
    const hide = page.getByRole('button', { name: 'Hide the task pane' });
    await tabTo(page, hide);
    await page.keyboard.press('Enter');
    await expect(page.getByRole('button', { name: 'Show Tasks' })).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(hide).toBeFocused();
    await command(page, 'Customize navigation');
    const sections = page.locator('[data-nav-group]');
    const first = sections.first();
    await expect(first).toHaveAttribute('data-nav-group', 'Monitor');
    await command(page, 'Focus navigation');
    const group = page.getByRole('button', { name: 'Actions for group Monitor' });
    await tabTo(page, group);
    await page.keyboard.press('Enter');
    const moveDown = page.getByRole('menuitem', { name: 'Move down' });
    await expect(moveDown).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(sections.nth(1)).toHaveAttribute('data-nav-group', 'Monitor');
    const dashboard = page.locator('[data-nav-item=dashboard]');
    await tabTo(page, dashboard);
    await page.keyboard.press('Shift+F10');
    await expect(page.getByRole('menuitem', { name: 'Move up' })).toBeFocused();
    await page.keyboard.press('ArrowDown');
    await expect(moveDown).toBeFocused();
    await page.keyboard.press('Enter');
    const monitor = page.locator('.rail-pane').filter({ has: group });
    await expect(monitor.locator('[data-nav-item]').nth(1)).toHaveAttribute('data-nav-item', 'dashboard');
    await expect(dashboard).toBeFocused();
    await page.keyboard.press('Alt+ArrowUp');
    await expect(monitor.locator('[data-nav-item]').first()).toHaveAttribute('data-nav-item', 'dashboard');
    await expect(dashboard).toBeFocused();
});
