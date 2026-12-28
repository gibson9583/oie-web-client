import { test, expect } from './base.js';
import { mockEngine } from './mock.js';
import { command } from './keyboard-helpers.js';
import type { Request } from '@playwright/test';

import { fixtures, serverConfiguration } from './settings-save-fixtures.js';

async function chooseConfig(page: any, button: string, content: string) {
    const chooser = page.waitForEvent('filechooser');
    await page.getByRole('button', { name: button, exact: true }).click();
    await (await chooser).setFiles({ name: 'settings.xml', mimeType: 'application/xml', buffer: Buffer.from(content) });
}

const settle = (page: any) => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
const dirty = (page: any) => page.evaluate(() => {
    const event = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(event);
    return event.defaultPrevented;
});

for (const path of ['/server/channelTags', '/channels/idsAndNames', '/server/resources'] as const) {
    const tags = path !== '/server/resources';
    const tab = tags ? 'Tags' : 'Resources';
    test(`${tab} blocks replacement until GET ${path} succeeds on retry`, async ({ page }) => {
        const reads = { ...fixtures, 'GET /channels/idsAndNames': { map: {} } };
        const writes: Request[] = [];
        let attempts = 0;
        let release!: () => void;
        const pending = new Promise<void>(resolve => { release = resolve; });
        await mockEngine(page, {
            ...reads,
            ['GET ' + path]: async () => {
                if (++attempts === 1) await pending;
                else if (attempts === 2) return { __status: 503 };
                return reads[`GET ${path}` as const];
            },
            [tags ? 'PUT /server/channelTags' : 'PUT /server/resources']: (request: Request) => {
                writes.push(request);
                return '';
            },
        });
        const add = page.getByRole('button', { name: tags ? 'Add Tag' : 'Add Resource', exact: true });
        const refresh = page.getByRole('button', { name: 'Refresh', exact: true });
        const blocked = async () => {
            await expect(add).toBeDisabled();
            await expect(page.getByRole('button', { name: 'Save', exact: true })).toBeDisabled();
            await page.keyboard.press('Control+s');
            expect(await dirty(page)).toBe(false);
            expect(writes).toHaveLength(0);
        };
        try {
            await page.goto('/settings?tab=' + tab);
            await expect.poll(() => attempts).toBe(1);
            await blocked();
            await refresh.click();
            const error = page.getByRole('dialog', { name: 'Error' });
            await error.getByRole('button', { name: 'Close', exact: true }).last().click();
            // The first read succeeds late. It must not unlock the failed editor.
            const stale = page.waitForResponse(response => new URL(response.url()).pathname === '/api' + path);
            release();
            await (await stale).finished();
            await settle(page);
            await expect(page.getByText('Failed to load', { exact: true })).toBeVisible();
            await blocked();
        } finally { release(); }

        await refresh.click();
        await add.click();
        if (tags) {
            const prompt = page.getByRole('dialog', { name: 'New Tag' });
            await prompt.getByRole('textbox').fill('Added');
            await prompt.getByRole('button', { name: 'OK', exact: true }).click();
            await expect(prompt).toHaveCount(0);
        } else {
            await page.getByRole('textbox', { name: 'Name', exact: true }).fill('Added');
            await page.getByRole('textbox', { name: 'Directory', exact: true }).fill('extra-lib');
        }
        await expect.poll(() => dirty(page)).toBe(true);
        if (path === '/server/channelTags') await command(page, 'Save changes');
        else await page.keyboard.press('Control+s');
        await expect.poll(() => writes.length).toBe(1);
        await expect.poll(() => dirty(page)).toBe(false);
        const body = writes[0].postDataJSON();
        const entries = tags ? body.set.channelTag : body.list['com.mirth.connect.plugins.directoryresource.DirectoryResourceProperties'];
        expect(entries).toMatchObject([
            tags ? { id: 'tag-1', name: 'Original tag' } : { id: 'Default Resource', directory: 'custom-lib' },
            { name: 'Added' },
        ]);
    });
}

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

for (const exportCase of [
    { tab: 'Configuration%20Map', button: 'Export Map', content: 'key=value\n' },
    { tab: 'Server', button: 'Backup Config', content: '<serverConfiguration/>' },
]) {
    test(`${exportCase.button} picker writes the current configuration`, async ({ page }) => {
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
        await page.evaluate(() => (window as any).completeMapPicker());
        await settle(page);
        expect(await page.evaluate(() => (window as any).mapExportEvents)).toEqual([['write', exportCase.content], ['close']]);
        await expect(page.getByRole('dialog')).toHaveCount(0);
    });
}

test('Server restore file read opens the existing restore confirmation', async ({ page }) => {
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
    await page.evaluate(() => (window as any).completeRestoreRead());
    await settle(page);
    await expect(page.getByRole('dialog', { name: 'Restore Server Configuration', exact: true })).toBeVisible();
});

test('Restore Config reports a current-session failure', async ({ page }) => {
    let writes = 0;
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    await mockEngine(page, fixtures);
    await page.route('**/api/server/configuration*', async route => {
        if (route.request().method() !== 'PUT') return route.fallback();
        writes++;
        await gate;
        await route.fulfill({ status: 503, body: 'Synthetic action failure' });
    });
    try {
        await page.goto('/settings?tab=Server');
        await expect(page.locator('.tab-body .loading-block')).toHaveCount(0);
        await chooseConfig(page, 'Restore Config', serverConfiguration);
        await page.getByRole('dialog', { name: 'Restore Server Configuration', exact: true })
            .getByRole('button', { name: 'Restore', exact: true }).click();
        await expect.poll(() => writes).toBe(1);
        const completed = page.waitForResponse(response => response.request().method() === 'PUT'
            && new URL(response.url()).pathname === '/api/server/configuration');
        release();
        await completed;
        await settle(page);
        await expect(page.getByRole('dialog', { name: 'Error', exact: true })).toContainText('Synthetic action failure');
        expect(writes).toBe(1);
    } finally { release(); }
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
