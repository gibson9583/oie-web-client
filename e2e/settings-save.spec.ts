import { test, expect } from './base.js';
import { mockEngine } from './mock.js';

const panels = [
    { tab: 'Server', path: '/server/settings', failure: 'Save failed:' },
    { tab: 'Administrator', path: '/users/1/preferences/backgroundColor', failure: 'Could not save background color:' },
    { tab: 'Tags', path: '/server/channelTags', failure: 'Save failed:' },
    { tab: 'Configuration Map', path: '/server/configurationMap', failure: 'Save failed:' },
    { tab: 'Resources', path: '/server/resources', failure: 'Save failed:' },
];
const fixtures = {
    'GET /server/settings': { serverSettings: { serverName: 'Original server' } },
    'GET /server/channelTags': { set: { channelTag: [{ id: 'tag-1', name: 'Original tag', channelIds: { string: [] } }] } },
    'GET /server/configurationMap': { map: { entry: [{ string: 'key', 'com.mirth.connect.util.ConfigurationProperty': { value: 'value', comment: '' } }] } },
    'GET /server/resources': { list: { 'com.mirth.connect.plugins.directoryresource.DirectoryResourceProperties': [{
        id: 'Default Resource', name: 'Default Resource', type: 'Directory', pluginPointName: 'Directory Resource', directory: 'custom-lib',
    }] } },
};
const serverConfiguration = '<serverConfiguration version="4.6.0"><date>test backup</date></serverConfiguration>';

async function chooseConfig(page: any, button: string, content: string) {
    const chooser = page.waitForEvent('filechooser');
    await page.getByRole('button', { name: button, exact: true }).click();
    await (await chooser).setFiles({ name: 'settings.xml', mimeType: 'application/xml', buffer: Buffer.from(content) });
}

async function expire(page: any) {
    await page.route('**/api/server/version', (route: any) => route.fulfill({ status: 401, body: 'expired' }));
    await page.evaluate(async () => {
        const pkg = '@oie/web-api';
        await (await import(pkg)).default.get('/server/version').catch(() => {});
    });
    await expect(page.locator('.shell')).toHaveCount(0);
}
const settle = (page: any) => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
const dirty = (page: any) => page.evaluate(() => {
    const event = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(event);
    return event.defaultPrevented;
});

test('Server validates the auto logout interval before saving', async ({ page }) => {
    const writes: { administratorAutoLogoutIntervalField: number }[] = [];
    await mockEngine(page, {
        'GET /server/settings': { serverSettings: {
            administratorAutoLogoutIntervalEnabled: true, administratorAutoLogoutIntervalField: 10,
        } },
        'PUT /server/settings': (req: any) => { writes.push(req.postDataJSON().serverSettings); return ''; },
    });
    await page.goto('/settings');
    const interval = page.locator('.field', { hasText: 'Auto Logout Interval (minutes)' }).locator('input');
    const save = page.getByRole('button', { name: 'Save', exact: true });
    for (const value of ['', '0', '61', '1.5']) {
        await interval.fill(value);
        await save.click();
        const warning = page.getByRole('dialog', { name: 'Warning', exact: true });
        await expect(warning).toContainText('whole number from 1 to 60');
        await warning.getByRole('button', { name: 'Close', exact: true }).last().click();
        expect(await dirty(page)).toBe(true);
        expect(writes).toHaveLength(0);
    }
    for (const value of [1, 60]) {
        await interval.fill(String(value));
        await save.click();
        await expect.poll(() => dirty(page)).toBe(false);
        expect(writes.at(-1)?.administratorAutoLogoutIntervalField).toBe(value);
    }

    await interval.fill('');
    await page.locator('.field', { hasText: 'Enable Auto Logout' }).getByRole('radio', { name: 'No' }).check();
    await save.click();
    await expect.poll(() => dirty(page)).toBe(false);
    expect(writes.at(-1)).toMatchObject({ administratorAutoLogoutIntervalEnabled: false });
    expect(writes.at(-1)).not.toHaveProperty('administratorAutoLogoutIntervalField');
});

test('Administrator can save local preferences while the background color is loading', async ({ page }) => {
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    let colorWrites = 0;
    await mockEngine(page, {
        'GET /users/1/preferences/backgroundColor': async () => {
            await gate;
            return '<awt-color><red>255</red><green>136</green><blue>0</blue><alpha>255</alpha></awt-color>';
        },
        'PUT /users/1/preferences/backgroundColor': () => { colorWrites++; return ''; },
    });
    try {
        await page.goto('/settings?tab=administrator');
        const colorMode = page.locator('select', { has: page.locator('option[value="custom"]') });
        const font = page.locator('select', { has: page.locator('option[value="plexmono"]') });
        await expect(colorMode).toBeDisabled();
        await font.selectOption('plexmono');
        await page.getByRole('button', { name: 'Save', exact: true }).click();
        await expect(page.locator('html')).toHaveAttribute('data-font-mono', 'plexmono');
        await expect.poll(() => dirty(page)).toBe(false);
        expect(colorWrites).toBe(0);

        await font.selectOption('b612mono');
        release();
        await expect(colorMode).toHaveValue('custom');
        await expect(page.locator('input[type=color]')).toHaveValue('#ff8800');
        await expect(font).toHaveValue('b612mono');
        expect(await dirty(page)).toBe(true);
        expect(colorWrites).toBe(0);
    } finally { release(); }
});

test('Administrator failed background color retains the draft and blocks Save Changes until retry succeeds', async ({ page }) => {
    const writes: string[] = [];
    await mockEngine(page, fixtures);
    await page.route('**/api/users/1/preferences/backgroundColor', async route => {
        if (route.request().method() !== 'PUT') return route.fallback();
        writes.push(route.request().postData() || '');
        await route.fulfill({ status: writes.length === 1 ? 503 : 200, body: writes.length === 1 ? 'Synthetic color failure' : '' });
    });
    await page.goto('/settings?tab=administrator');
    await page.locator('select', { hasText: 'Server Default' }).selectOption('custom');
    const color = page.locator('input[type=color]');
    await color.fill('#ff8800');
    await page.getByRole('button', { name: 'Dashboard', exact: true }).click();
    await page.getByRole('dialog', { name: 'Unsaved Changes', exact: true })
        .getByRole('button', { name: 'Save Changes', exact: true }).click();
    const error = page.getByRole('dialog', { name: 'Error', exact: true });
    await expect(error).toContainText('Could not save background color:');
    await error.getByRole('button', { name: 'Close', exact: true }).last().click();
    await expect(page).toHaveURL(/\/settings\?tab=administrator$/);
    await expect(color).toHaveValue('#ff8800');
    await expect(page.locator('.toast-msg', { hasText: 'Preferences saved' })).toHaveCount(0);
    expect(await dirty(page)).toBe(true);
    expect(writes).toHaveLength(1);
    await page.getByRole('button', { name: 'Save', exact: true }).click();
    await expect.poll(() => writes.length).toBe(2);
    await expect.poll(() => dirty(page)).toBe(false);
    expect(writes[1]).toBe(writes[0]);
    expect(writes[1]).toContain('<red>255</red>');
    expect(writes[1]).toContain('<green>136</green>');
    expect(writes[1]).toContain('<blue>0</blue>');
    await expect(page.locator('.toast-msg', { hasText: 'Preferences saved' })).toBeVisible();
});

for (const panel of panels) {
    for (const expired of [false, true]) {
        test(`${panel.tab} save ${expired ? 'discards completion after expiry' : 'still reports a current-session failure'}`, async ({ page }) => {
            await mockEngine(page, fixtures);
            let release!: () => void, writes = 0;
            const gate = new Promise<void>(resolve => { release = resolve; });
            await page.route(`**/api${panel.path}`, async route => {
                if (route.request().method() !== 'PUT') return route.fallback();
                writes++;
                await gate;
                await route.fulfill({ status: expired ? 200 : 503, body: expired ? '' : 'Synthetic settings failure' });
            });
            try {
                await page.goto(`/settings?tab=${encodeURIComponent(panel.tab)}`);
                await expect(page.getByRole('tab', { name: panel.tab, exact: true })).toHaveAttribute('data-state', 'active');
                await expect(page.locator('.tab-body .loading-block')).toHaveCount(0);
                if (panel.tab === 'Administrator') {
                    await expect(page.locator('select', { hasText: 'Server Default' })).toBeEnabled();
                }
                await page.getByRole('button', { name: 'Save', exact: true }).click();
                await expect.poll(() => writes).toBe(1);
                if (expired) await expire(page);
                const completed = page.waitForResponse(response => response.request().method() === 'PUT'
                    && new URL(response.url()).pathname === `/api${panel.path}`);
                release();
                await completed;
                await settle(page);
                if (expired) {
                    await expect(page.getByRole('dialog')).toHaveCount(0);
                    await expect(page.locator('.toast-msg', { hasText: /saved|failed/i })).toHaveCount(0);
                    await expect(page.getByRole('button', { name: 'Sign in', exact: true })).toBeVisible();
                    await expect(page).toHaveURL(/\/$/);
                } else {
                    const error = page.getByRole('dialog', { name: 'Error', exact: true });
                    await expect(error).toContainText(panel.failure);
                    await error.getByRole('button', { name: 'Close', exact: true }).last().click();
                    await expect(page.locator('.content-row')).not.toHaveAttribute('inert');
                    await expect(page.getByRole('button', { name: 'Save', exact: true })).toBeEnabled();
                }
                expect(writes).toBe(1);
            } finally { release(); }
        });
    }
}

for (const panel of panels.filter(panel => panel.tab === 'Tags' || panel.tab === 'Resources')) {
    test(`${panel.tab} post-save refresh stops silently after expiry`, async ({ page }) => {
        await mockEngine(page, fixtures);
        let release!: () => void, saved = false, refreshing = false;
        const gate = new Promise<void>(resolve => { release = resolve; });
        await page.route(`**/api${panel.path}`, async route => {
            if (route.request().method() === 'PUT') {
                saved = true;
                return route.fulfill({ status: 200, body: '' });
            }
            if (!saved) return route.fallback();
            refreshing = true;
            await gate;
            await route.fulfill({ status: 503, body: 'Late refresh failure' });
        });
        try {
            await page.goto(`/settings?tab=${panel.tab}`);
            await expect(page.getByRole('tab', { name: panel.tab, exact: true })).toHaveAttribute('data-state', 'active');
            await expect(page.locator('.tab-body .loading-block')).toHaveCount(0);
            await page.getByRole('button', { name: 'Save', exact: true }).click();
            await expect.poll(() => refreshing).toBe(true);
            await expire(page);
            const completed = page.waitForResponse(response => response.request().method() === 'GET'
                && new URL(response.url()).pathname === `/api${panel.path}`);
            release();
            await completed;
            await settle(page);
            await expect(page.getByRole('dialog')).toHaveCount(0);
            await expect(page.getByRole('button', { name: 'Sign in', exact: true })).toBeVisible();
            await expect(page).toHaveURL(/\/$/);
        } finally { release(); }
    });
}

for (const expired of [false, true]) {
    for (const outcome of ['load', 'error']) {
        test(`Configuration Map file ${outcome} ${expired ? 'is discarded after expiry' : 'completes in the current editor'}`, async ({ page }) => {
            await page.addInitScript(outcome => {
                const read = FileReader.prototype.readAsText;
                FileReader.prototype.readAsText = function (...args) {
                    (window as any).completeMapRead = () => new Promise<void>(resolve => {
                        if (outcome === 'error') { this.dispatchEvent(new ProgressEvent('error')); resolve(); }
                        else {
                            this.addEventListener('loadend', () => resolve(), { once: true });
                            read.apply(this, args);
                        }
                    });
                };
            }, outcome);
            await mockEngine(page, fixtures);
            await page.goto('/settings?tab=Configuration%20Map');
            const chooser = page.waitForEvent('filechooser');
            await page.getByRole('button', { name: 'Import Map', exact: true }).click();
            await (await chooser).setFiles({ name: 'settings.properties', mimeType: 'text/plain', buffer: Buffer.from('key=imported value\n') });
            await expect.poll(() => page.evaluate(() => typeof (window as any).completeMapRead)).toBe('function');
            if (expired) await expire(page);
            await page.evaluate(() => (window as any).completeMapRead());
            await settle(page);
            if (expired) {
                await expect(page.getByRole('dialog')).toHaveCount(0);
                await expect(page.getByRole('button', { name: 'Sign in', exact: true })).toBeVisible();
                expect(await dirty(page)).toBe(false);
            } else if (outcome === 'error') {
                await expect(page.getByRole('dialog', { name: 'Error', exact: true })).toContainText('Import failed:');
                expect(await dirty(page)).toBe(false);
            } else {
                await page.getByRole('dialog', { name: 'Import Configuration Map', exact: true })
                    .getByRole('button', { name: 'Import', exact: true }).click();
                await expect(page.locator('input[value="imported value"]')).toBeVisible();
                expect(await dirty(page)).toBe(true);
            }
        });
    }
}

test('Configuration Map import confirmation cannot change the draft after expiry', async ({ page }) => {
    await mockEngine(page, fixtures);
    await page.goto('/settings?tab=Configuration%20Map');
    const chooser = page.waitForEvent('filechooser');
    await page.getByRole('button', { name: 'Import Map', exact: true }).click();
    await (await chooser).setFiles({ name: 'settings.properties', mimeType: 'text/plain', buffer: Buffer.from('key=imported value\n') });
    await expect(page.getByRole('dialog', { name: 'Import Configuration Map', exact: true })).toBeVisible();
    await expire(page);
    await settle(page);
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await expect(page.locator('.toast-msg', { hasText: 'Imported' })).toHaveCount(0);
    expect(await dirty(page)).toBe(false);
});

for (const exportCase of [
    { tab: 'Configuration%20Map', button: 'Export Map', content: 'key=value\n' },
    { tab: 'Server', button: 'Backup Config', content: '<serverConfiguration/>' },
]) {
for (const expired of [false, true]) {
    test(`${exportCase.button} picker ${expired ? 'is discarded after expiry' : 'writes the current configuration'}`, async ({ page }) => {
        await page.addInitScript(() => {
            (window as any).mapExportEvents = [];
            (window as any).showSaveFilePicker = () => new Promise(resolve => {
                (window as any).completeMapPicker = () => resolve({ createWritable: async () => ({
                    write: async (content: Blob) => (window as any).mapExportEvents.push(['write', await content.text()]),
                    close: async () => (window as any).mapExportEvents.push(['close']),
                    abort: async () => (window as any).mapExportEvents.push(['abort']),
                }) });
            });
        });
        await mockEngine(page, { ...fixtures, 'GET /server/configuration': '<serverConfiguration/>' });
        await page.goto(`/settings?tab=${exportCase.tab}`);
        await expect(page.locator('.tab-body .loading-block')).toHaveCount(0);
        await page.getByRole('button', { name: exportCase.button, exact: true }).click();
        await expect.poll(() => page.evaluate(() => typeof (window as any).completeMapPicker)).toBe('function');
        if (expired) await expire(page);
        await page.evaluate(() => (window as any).completeMapPicker());
        await settle(page);
        expect(await page.evaluate(() => (window as any).mapExportEvents)).toEqual(expired ? [] : [['write', exportCase.content], ['close']]);
        await expect(page.getByRole('dialog')).toHaveCount(0);
    });
}
}

test('server restore rejects reserved metadata before confirmation', async ({ page }) => {
    await mockEngine(page, fixtures);
    await page.goto('/settings');
    const channels = '<channels><channel><properties><metaDataColumns><metaDataColumn><name>MetaData_Id</name>'
        + '</metaDataColumn></metaDataColumns></properties></channel></channels>';
    await chooseConfig(page, 'Restore Config', serverConfiguration.replace('</serverConfiguration>', channels + '</serverConfiguration>'));
    await expect(page.getByRole('dialog', { name: 'Error' })).toContainText('METADATA_ID is a reserved keyword');
    await expect(page.getByRole('dialog', { name: 'Restore Server Configuration' })).toHaveCount(0);
});

for (const expired of [false, true]) {
    test(`Server restore file read ${expired ? 'is discarded after expiry' : 'opens the existing restore confirmation'}`, async ({ page }) => {
        await page.addInitScript(() => {
            const read = FileReader.prototype.readAsText;
            FileReader.prototype.readAsText = function (...args) {
                (window as any).completeRestoreRead = () => new Promise<void>(resolve => {
                    this.addEventListener('loadend', () => resolve(), { once: true });
                    read.apply(this, args);
                });
            };
        });
        await mockEngine(page, fixtures);
        await page.goto('/settings');
        await chooseConfig(page, 'Restore Config', serverConfiguration);
        await expect.poll(() => page.evaluate(() => typeof (window as any).completeRestoreRead)).toBe('function');
        if (expired) await expire(page);
        await page.evaluate(() => (window as any).completeRestoreRead());
        await settle(page);
        if (expired) {
            await expect(page.getByRole('dialog')).toHaveCount(0);
            await expect(page.getByRole('button', { name: 'Sign in', exact: true })).toBeVisible();
        } else {
            await expect(page.getByRole('dialog', { name: 'Restore Server Configuration', exact: true })).toBeVisible();
        }
    });
}

const actions = [
    { tab: 'Server', button: 'Restore Config', confirm: 'Restore Server Configuration', accept: 'Restore', path: '/server/configuration', method: 'PUT' },
    { tab: 'Server', button: 'Send Test Email', confirm: 'Send Test Email', accept: 'Send', path: '/server/_testEmail', method: 'POST' },
    { tab: 'Server', button: 'Clear All Statistics', confirm: 'Clear All Statistics', accept: 'Clear', path: '/channels/_clearAllStatistics', method: 'POST' },
    { tab: 'Resources', button: 'Reload Resource', confirm: 'Select an Option', accept: 'Yes', select: 'Default Resource', path: '/server/resources/Default%20Resource/_reload', method: 'POST' },
    { tab: 'Database Tasks', button: 'Run Task', select: 'Compact tables', confirm: 'Run Database Task', accept: 'Run', path: '/databaseTasks/task-1/_run', method: 'POST' },
    { tab: 'Database Tasks', button: 'Cancel Task', select: 'Compact tables', path: '/databaseTasks/task-1/_cancel', method: 'POST' },
];
for (const action of actions) {
    for (const expired of [false, true]) {
        test(`${action.button} ${expired ? 'discards completion after expiry' : 'reports a current-session failure'}`, async ({ page }) => {
            let taskReads = 0;
            await mockEngine(page, { ...fixtures, 'GET /databaseTasks': () => {
                taskReads++;
                return { map: { entry: [{ string: 'task-1', databaseTask: {
                    id: 'task-1', name: 'Compact tables', description: '', status: action.button === 'Cancel Task' ? 'RUNNING' : 'IDLE',
                } }] } };
            } });
            let release!: () => void, writes = 0;
            const gate = new Promise<void>(resolve => { release = resolve; });
            await page.route(`**/api${action.path}*`, async route => {
                if (route.request().method() !== action.method) return route.fallback();
                writes++;
                await gate;
                await route.fulfill({ status: expired ? 200 : 503, body: expired ? '' : 'Synthetic action failure' });
            });
            try {
                await page.goto(`/settings?tab=${encodeURIComponent(action.tab)}`);
                await expect(page.locator('.tab-body .loading-block')).toHaveCount(0);
                if (action.select) await page.getByRole('cell', { name: action.select, exact: true }).click();
                if (action.button === 'Restore Config') await chooseConfig(page, action.button, serverConfiguration);
                else await page.getByRole('button', { name: action.button, exact: true }).click();
                if (action.confirm) await page.getByRole('dialog', { name: action.confirm, exact: true })
                    .getByRole('button', { name: action.accept, exact: true }).click();
                await expect.poll(() => writes).toBe(1);
                if (expired) await expire(page);
                const completed = page.waitForResponse(response => response.request().method() === action.method
                    && new URL(response.url()).pathname === `/api${action.path}`);
                release();
                await completed;
                await settle(page);
                if (expired) {
                    await expect(page.getByRole('dialog')).toHaveCount(0);
                    await expect(page.getByRole('button', { name: 'Sign in', exact: true })).toBeVisible();
                    await expect(page.locator('.toast-msg')).toHaveCount(0);
                    if (action.tab === 'Database Tasks') expect(taskReads).toBe(1);
                } else {
                    await expect(page.getByRole('dialog', { name: 'Error', exact: true })).toContainText('Synthetic action failure');
                }
                expect(writes).toBe(1);
            } finally { release(); }
        });
    }
}

test('Run Task shows the engine confirmation as plain text and names the task', async ({ page }) => {
    await mockEngine(page, { ...fixtures, 'GET /databaseTasks': { map: { entry: [{ string: 'addIndex', databaseTask: {
        id: 'addIndex', name: 'Add Metadata Index', description: '', status: 'IDLE',
        confirmationMessage: '<html>This index will only be created on channels that are stopped. Make<br/>sure there is enough disk space on the server running the database.<br/>Are you sure you wish to continue?</html>'
    } }] } } });
    await page.goto('/settings?tab=Database%20Tasks');
    await page.getByRole('cell', { name: 'Add Metadata Index', exact: true }).click();
    await page.getByRole('button', { name: 'Run Task', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'Run Database Task', exact: true });
    await expect(dialog.locator('.modal-body')).toHaveText('Database task "Add Metadata Index": This index will only be created on channels that are stopped. Make sure there is enough disk space on the server running the database. Are you sure you wish to continue?');
    await dialog.getByRole('button', { name: 'Cancel', exact: true }).click();
});

test('Reload Resource requires saved changes and confirmation from both menus', async ({ page }) => {
    let saves = 0;
    const reloads: string[] = [];
    await mockEngine(page, {
        'GET /server/resources': () => ({ list: { 'com.mirth.connect.plugins.directoryresource.DirectoryResourceProperties': [{
            id: 'libs', name: 'Shared libraries', type: 'Directory', pluginPointName: 'Directory Resource',
            directory: saves === 2 ? '/opt/libs/v2' : '/opt/libs/v1',
        }] } }),
        'GET /extensions/directoryresource/resources/libs/libraries': () => ({ list: { string: [reloads.length ? 'new.jar' : 'old.jar'] } }),
        'PUT /server/resources': () => ++saves === 1 ? { __status: 503 } : '',
    });
    await page.route('**/api/server/resources/*/_reload', route => {
        reloads.push(new URL(route.request().url()).pathname);
        return route.fulfill({ status: 200, body: '' });
    });
    await page.goto('/settings?tab=Resources');
    const row = page.getByRole('cell', { name: 'Shared libraries', exact: true });
    const task = page.getByRole('button', { name: 'Reload Resource', exact: true });
    const contextReload = async () => {
        await row.click({ button: 'right' });
        await page.getByRole('menuitem', { name: 'Reload Resource' }).click();
    };
    const expectBlocked = async () => {
        const warning = page.getByRole('dialog', { name: 'Warning' });
        await expect(warning).toContainText('You must save before reloading any resources.');
        await warning.getByRole('button', { name: 'Close', exact: true }).last().click();
        expect(reloads).toEqual([]);
    };
    await row.click();
    await page.locator('input[value="/opt/libs/v1"]').fill('/opt/libs/v2');
    await page.getByRole('tab', { name: 'Server', exact: true }).click();
    await page.getByRole('dialog', { name: 'Unsaved Changes' }).getByRole('button', { name: 'Cancel' }).click();
    await task.click();
    await expectBlocked();
    const save = page.getByRole('button', { name: 'Save', exact: true });
    await save.click();
    const error = page.getByRole('dialog', { name: 'Error' });
    await expect(error).toContainText('Save failed:');
    await error.getByRole('button', { name: 'Close', exact: true }).last().click();
    await contextReload();
    await expectBlocked();
    await save.click();
    await expect(task).toHaveCount(0);
    await row.click();
    await task.click();
    const confirm = page.getByRole('dialog', { name: 'Select an Option' });
    await expect(confirm).toContainText('1000 files');
    await expect(confirm).toContainText('channels / connectors');
    await confirm.getByRole('button', { name: 'No' }).click();
    await contextReload();
    await expect(confirm).toBeVisible();
    expect(reloads).toEqual([]);
    await confirm.getByRole('button', { name: 'Yes', exact: true }).click();
    await expect(page.getByText('new.jar', { exact: true })).toBeVisible();
    expect(reloads).toEqual(['/api/server/resources/libs/_reload']);
});

test('Resources Refresh preserves edits on No or close and restores the saved row on Yes', async ({ page }) => {
    let reads = 0;
    await mockEngine(page, {
        'GET /server/resources': () => { reads++; return fixtures['GET /server/resources']; },
    });
    await page.goto('/settings?tab=Resources');
    await page.getByRole('cell', { name: 'Default Resource', exact: true }).click();
    const recursion = page.getByRole('checkbox', { name: 'Include All Subdirectories' });
    const refresh = page.getByRole('button', { name: 'Refresh', exact: true });
    const reload = page.getByRole('button', { name: 'Reload Resource', exact: true });
    const warning = page.getByRole('dialog', { name: 'Warning' });
    await recursion.uncheck();
    await refresh.click();
    await expect(warning).toContainText('Any unsaved changes will be lost. Would you like to continue?');
    await warning.getByRole('button', { name: 'No', exact: true }).click();
    await refresh.click();
    await expect(warning).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(recursion).not.toBeChecked();
    await reload.click();
    await expect(warning).toContainText('You must save before reloading any resources.');
    await warning.getByRole('button', { name: 'Close', exact: true }).last().click();
    expect(reads).toBe(1);
    await refresh.click();
    await warning.getByRole('button', { name: 'Yes' }).click();
    await expect(recursion).toBeChecked();
    expect(reads).toBe(2);
    await reload.click();
    await page.getByRole('dialog', { name: 'Select an Option' }).getByRole('button', { name: 'No' }).click();
});

test('Resources Refresh clears Save on confirmed discard even if the read fails, then allows retry', async ({ page }) => {
    let reads = 0;
    await mockEngine(page, {
        'GET /server/resources': () => ++reads === 2 ? { __status: 503 } : fixtures['GET /server/resources'],
    });
    await page.goto('/settings?tab=Resources');
    await page.getByRole('cell', { name: 'Default Resource', exact: true }).click();
    const recursion = page.getByRole('checkbox', { name: 'Include All Subdirectories' });
    const refresh = page.getByRole('button', { name: 'Refresh', exact: true });
    await recursion.uncheck();
    await refresh.click();
    await page.getByRole('dialog', { name: 'Warning' }).getByRole('button', { name: 'Yes' }).click();
    const error = page.getByRole('dialog', { name: 'Error' });
    await expect(error).toContainText('Error loading resources:');
    await error.getByRole('button', { name: 'Close', exact: true }).last().click();
    await expect(recursion).not.toBeChecked();
    await refresh.click();
    await expect(recursion).toBeChecked();
    expect(reads).toBe(3);
});

test('Reload Resource updates loaded libraries even when the resource list read fails', async ({ page }) => {
    let reads = 0;
    let reloaded = false;
    await mockEngine(page, {
        'GET /server/resources': () => ++reads === 2 ? { __status: 503 } : fixtures['GET /server/resources'],
        'GET /extensions/directoryresource/resources/Default%20Resource/libraries': () => ({ list: { string: [reloaded ? 'new.jar' : 'old.jar'] } }),
        'POST /server/resources/Default%20Resource/_reload': () => { reloaded = true; return ''; },
    });
    await page.goto('/settings?tab=Resources');
    const row = page.getByRole('row', { name: /Default Resource/ });
    await row.getByRole('cell', { name: 'Default Resource', exact: true }).click();
    await expect(page.getByText('old.jar', { exact: true })).toBeVisible();
    await page.getByRole('button', { name: 'Reload Resource', exact: true }).click();
    await page.getByRole('dialog', { name: 'Select an Option' }).getByRole('button', { name: 'Yes' }).click();
    const error = page.getByRole('dialog', { name: 'Error' });
    await expect(error).toContainText('Error loading resources:');
    await error.getByRole('button', { name: 'Close', exact: true }).last().click();
    await expect(page.getByText('new.jar', { exact: true })).toBeVisible();
    await expect(row).toHaveClass(/selected/);
    expect(await dirty(page)).toBe(false);
    expect(reads).toBe(2);
});

test('Reload Resource asks before refreshing over edits made while the POST was pending', async ({ page }) => {
    let reads = 0;
    let reloaded = false;
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    await mockEngine(page, {
        'GET /server/resources': () => { reads++; return fixtures['GET /server/resources']; },
        'GET /extensions/directoryresource/resources/Default%20Resource/libraries': () => ({ list: { string: [reloaded ? 'new.jar' : 'old.jar'] } }),
        'POST /server/resources/Default%20Resource/_reload': async () => { await gate; reloaded = true; return ''; },
    });
    await page.goto('/settings?tab=Resources');
    await page.getByRole('cell', { name: 'Default Resource', exact: true }).click();
    await expect(page.getByText('old.jar', { exact: true })).toBeVisible();
    const reload = page.getByRole('button', { name: 'Reload Resource', exact: true });
    const recursion = page.getByRole('checkbox', { name: 'Include All Subdirectories' });
    try {
        await reload.click();
        const sent = page.waitForRequest('**/api/server/resources/*/_reload');
        await page.getByRole('dialog', { name: 'Select an Option' }).getByRole('button', { name: 'Yes' }).click();
        await sent;
        await recursion.uncheck();
        await page.locator('textarea').fill('Unsaved description');
    } finally { release(); }
    const warning = page.getByRole('dialog', { name: 'Warning' });
    await expect(warning).toContainText('Any unsaved changes will be lost');
    await warning.getByRole('button', { name: 'No', exact: true }).click();
    await expect(page.getByText('new.jar', { exact: true })).toBeVisible();
    await expect(recursion).not.toBeChecked();
    await expect(page.locator('textarea')).toHaveValue('Unsaved description');
    await reload.click();
    await expect(warning).toContainText('You must save before reloading any resources.');
    expect(reads).toBe(1);
});

for (const choice of ['Remove', 'Cancel']) {
    test(`Reload Resource waits for a pending removal decision: ${choice}`, async ({ page }) => {
        const resourceClass = 'com.mirth.connect.plugins.directoryresource.DirectoryResourceProperties';
        let resources = [
            ...fixtures['GET /server/resources'].list[resourceClass],
            { id: 'extra', name: 'Extra', type: 'Directory', pluginPointName: 'Directory Resource', directory: 'extra' },
        ];
        const writes: string[][] = [];
        let reads = 0;
        let release!: () => void;
        const gate = new Promise<void>(resolve => { release = resolve; });
        await mockEngine(page, {
            'GET /server/resources': () => { reads++; return { list: { [resourceClass]: resources } }; },
            'POST /server/resources/Default%20Resource/_reload': async () => { await gate; return ''; },
            'PUT /server/resources': (req: any) => {
                resources = req.postDataJSON().list[resourceClass];
                writes.push(resources.map(resource => resource.id));
                return '';
            },
        });
        await page.goto('/settings?tab=Resources');
        const extra = page.getByRole('cell', { name: 'Extra', exact: true });
        const dialog = page.getByRole('dialog', { name: 'Remove Resource' });
        try {
            await page.getByRole('cell', { name: 'Default Resource', exact: true }).click();
            await page.getByRole('button', { name: 'Reload Resource', exact: true }).click();
            const sent = page.waitForRequest('**/api/server/resources/*/_reload');
            await page.getByRole('dialog', { name: 'Select an Option' }).getByRole('button', { name: 'Yes' }).click();
            await sent;
            await extra.click();
            await page.getByRole('button', { name: 'Remove Resource', exact: true }).click();
            await expect(dialog).toContainText('Remove resource "Extra"?');
            const completed = page.waitForResponse('**/api/server/resources/*/_reload');
            release();
            await (await completed).finished();
            await settle(page);
            expect(reads).toBe(1);
        } finally { release(); }

        await dialog.getByRole('button', { name: choice, exact: true }).click();
        if (choice === 'Remove') {
            const warning = page.getByRole('dialog', { name: 'Warning' });
            await expect(warning).toContainText('Any unsaved changes will be lost');
            await warning.getByRole('button', { name: 'No', exact: true }).click();
            await expect(extra).toHaveCount(0);
            expect(await dirty(page)).toBe(true);
            expect(reads).toBe(1);
            await page.getByRole('button', { name: 'Save', exact: true }).click();
            await expect.poll(() => writes).toEqual([['Default Resource']]);
        }
        await expect.poll(() => reads).toBe(2);
        await expect(page.locator('.content-row')).not.toHaveAttribute('inert');
        await expect(extra).toHaveCount(choice === 'Remove' ? 0 : 1);
        expect(await dirty(page)).toBe(false);
    });
}

for (const [index, column] of ['Global Scripts', 'Load Parent-First'].entries()) {
    test(`Resources keeps the reload target after discarding a ${column} edit`, async ({ page }) => {
        await mockEngine(page, {
            'GET /server/resources': { list: { 'com.mirth.connect.plugins.directoryresource.DirectoryResourceProperties': [
                { id: 'Default Resource', name: 'Default Resource', type: 'Directory', directory: 'custom-lib' },
                { id: 'extra', name: 'Extra', type: 'Directory', directory: 'extra' },
            ] } },
            'POST /server/resources/Default%20Resource/_reload': () => '',
        });
        await page.goto('/settings?tab=Resources');
        await page.getByRole('columnheader', { name: column }).click();
        const row = page.getByRole('row', { name: /Default Resource/ });
        await row.getByRole('cell', { name: 'Default Resource', exact: true }).click();
        const checkbox = row.getByRole('checkbox').nth(index);
        await checkbox.check();
        await page.getByRole('button', { name: 'Refresh', exact: true }).click();
        await page.getByRole('dialog', { name: 'Warning' }).getByRole('button', { name: 'Yes' }).click();
        await expect(checkbox).not.toBeChecked();
        await expect(row).toHaveClass(/selected/);
        await expect(page.locator('th[aria-sort]')).toHaveCount(0);

        await page.getByRole('button', { name: 'Reload Resource', exact: true }).click();
        const sent = page.waitForRequest('**/api/server/resources/*/_reload');
        await page.getByRole('dialog', { name: 'Select an Option' }).getByRole('button', { name: 'Yes' }).click();
        expect(new URL((await sent).url()).pathname).toBe('/api/server/resources/Default%20Resource/_reload');
    });
}
