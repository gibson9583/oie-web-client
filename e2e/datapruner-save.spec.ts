import { test, expect } from './base.js';
import { mockEngine } from './mock.js';
import { tabTo } from './keyboard-helpers.js';

const properties = {
    enabled: 'true', pruningBlockSize: '1000', pruneEvents: 'false', maxEventAge: '30',
    archiveEnabled: 'true', archiverBlockSize: '1000', includeAttachments: '<boolean>false</boolean>',
    pollingProperties: '<pollConnectorProperties><pollingType>INTERVAL</pollingType><pollingFrequency>3600000</pollingFrequency><unknownSchedule>preserved</unknownSchedule></pollConnectorProperties>',
    archiverOptions: '<messageWriterOptions><rootFolder>/original</rootFolder><filePattern>message.xml</filePattern><unknownArchiver>preserved</unknownArchiver></messageWriterOptions>',
    unknownProperty: 'preserved verbatim',
};
const field = (page: any, label: string) => page.locator('.field', {
    has: page.getByText(label, { exact: true }),
}).locator('input').first();
const dirty = (page: any) => page.evaluate(() => !window.dispatchEvent(new Event('beforeunload', { cancelable: true })));
const settle = (page: any) => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));

async function setup(page: any, failFirst = false) {
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    const writes: Record<string, string>[] = [];
    let reads = 0;
    await mockEngine(page, {
        'GET /extensions/Data%20Pruner/properties': () => {
            reads++;
            return { properties: { property: Object.entries(properties).map(([name, value]) => ({ '@name': name, $: value })) } };
        },
        'GET /extensions/datapruner/status': {},
        'GET /server/settings': { serverSettings: { serverName: 'Original server' } },
    });
    await page.route('**/api/extensions/Data%20Pruner/properties', async (route: any) => {
        if (route.request().method() !== 'PUT') return route.fallback();
        const body = route.request().postDataJSON();
        writes.push(Object.fromEntries((body.properties || body).property.map((p: any) => [p['@name'], p.$])));
        const first = writes.length === 1;
        if (first) await gate;
        await route.fulfill({ status: first && failFirst ? 503 : 200,
            body: first && failFirst ? 'Synthetic Data Pruner failure' : '' });
    });
    await page.goto('/');
    await expect.poll(() => page.evaluate(async () => {
        const pkg = '@oie/web-shell';
        return (await import(pkg)).platform.settingsPanels().filter((panel: any) => panel.label === 'Data Pruner').length;
    })).toBe(1);
    await page.getByRole('button', { name: 'Settings', exact: true }).click();
    await page.getByRole('tab', { name: 'Data Pruner', exact: true }).click();
    await expect(field(page, 'Block Size')).toHaveValue('1000');
    return { writes, release, reads: () => reads };
}

const token = '${message.messageId}';
for (const [selection, expectedRoot, expectedPattern] of [
    ['none', '/original' + token, 'message.xml'],
    ['Root Path', token, 'message.xml'],
    ['File Pattern', '/original', token + '.xml'],
] as const) {
    test(`Data Pruner saves a keyboard-inserted archive variable (selection: ${selection})`, async ({ page }) => {
        const { writes, release } = await setup(page);
        release();
        const root = page.getByRole('textbox', { name: 'Root Path' });
        const pattern = page.getByRole('textbox', { name: 'File Pattern' });
        await expect(root).toHaveValue('/original');
        await expect(pattern).toHaveValue('message.xml');
        await tabTo(page, root);
        if (selection === 'Root Path') await page.keyboard.press('ControlOrMeta+a');
        await tabTo(page, pattern);
        if (selection === 'File Pattern') {
            await page.keyboard.press('ControlOrMeta+a');
            await page.keyboard.press('ArrowLeft');
            for (const _ of 'message') await page.keyboard.press('Shift+ArrowRight');
        }
        const variables = page.getByRole('group', { name: 'Archive variables' });
        await tabTo(page, variables.getByRole('button', { name: 'Message ID' }));
        await page.keyboard.press('Enter');
        await expect(selection === 'File Pattern' ? pattern : root).toBeFocused();
        await expect(root).toHaveValue(expectedRoot);
        await expect(pattern).toHaveValue(expectedPattern);
        await page.getByRole('button', { name: 'Save', exact: true }).click();
        await expect(page.locator('.toast-msg', { hasText: 'Data Pruner settings saved' })).toBeVisible();
        expect(writes).toHaveLength(1);
        expect(writes[0].archiverOptions).toContain(`<rootFolder>${expectedRoot}</rootFolder>`);
        expect(writes[0].archiverOptions).toContain(`<filePattern>${expectedPattern}</filePattern>`);
    });
}

for (const fail of [false, true]) {
    test(`Data Pruner retains newer edits after ${fail ? 'failed' : 'successful'} save and saves them on retry`, async ({ page }) => {
        const pending = await setup(page, fail);
        try {
            await field(page, 'Block Size').fill('2000');
            await page.getByRole('button', { name: 'Save', exact: true }).click();
            await expect.poll(() => pending.writes.length).toBe(1);
            await field(page, 'Block Size').fill('3000');
            await field(page, 'Interval').fill('2');
            await field(page, 'Root Path').fill('/newer');
            await settle(page);
            for (const name of ['Save', 'Refresh']) {
                const button = page.getByRole('button', { name, exact: true });
                await expect(button).toBeDisabled();
                // Dispatch bypasses native disabled-button clicks; the operation latch still refuses it.
                await button.dispatchEvent('click');
            }
            expect(pending.writes).toHaveLength(1);
            expect(pending.reads()).toBe(1);
            pending.release();
            if (fail) {
                const error = page.getByRole('dialog', { name: 'Error', exact: true });
                await expect(error).toContainText('Save failed:');
                await error.getByRole('button', { name: 'Close', exact: true }).last().click();
            } else await expect(page.locator('.toast-msg', { hasText: 'Data Pruner settings saved' })).toBeVisible();
            await expect(page.getByRole('button', { name: 'Save', exact: true })).toBeEnabled();
            expect(pending.writes[0].pruningBlockSize).toBe('2000');
            await expect(field(page, 'Block Size')).toHaveValue('3000');
            await settle(page);
            expect(await dirty(page)).toBe(true);
            let warned = false;
            const dismiss = async (dialog: any) => { warned = true; await dialog.dismiss(); };
            page.on('dialog', dismiss);
            await page.reload({ waitUntil: 'domcontentloaded', timeout: 5000 }).catch(error => { if (!warned) throw error; });
            page.off('dialog', dismiss);
            expect(warned).toBe(true);
            await expect(field(page, 'Root Path')).toHaveValue('/newer');

            await page.getByRole('button', { name: 'Save', exact: true }).click();
            await expect.poll(() => pending.writes.length).toBe(2);
            await expect(page.getByRole('button', { name: 'Save', exact: true })).toBeEnabled();
            await expect.poll(() => dirty(page)).toBe(false);
            expect(pending.writes[1]).toMatchObject({ pruningBlockSize: '3000', unknownProperty: properties.unknownProperty });
            expect(pending.writes[1].pollingProperties).toContain('<pollingFrequency>7200000</pollingFrequency>');
            expect(pending.writes[1].pollingProperties).toContain('<unknownSchedule>preserved</unknownSchedule>');
            expect(pending.writes[1].archiverOptions).toContain('<rootFolder>/newer</rootFolder>');
            expect(pending.writes[1].archiverOptions).toContain('<unknownArchiver>preserved</unknownArchiver>');
        } finally { pending.release(); }
    });
}
