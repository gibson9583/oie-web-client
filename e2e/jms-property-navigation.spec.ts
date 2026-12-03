import type { Page, Request } from '@playwright/test';
import { test, expect } from './base.js';
import { CASES, makeChannel } from './connector-fixtures.js';
import { mockEngine } from './mock.js';

const preventsClose = (page: Page) => page.evaluate(() =>
    !window.dispatchEvent(new Event('beforeunload', { cancelable: true })));

async function openSource(page: Page, route: string, editor: string) {
    await page.evaluate(async path => {
        const routerModule = '/core/router.js';
        const router = await import(routerModule);
        router.navigate(path);
    }, route);
    if (editor === 'guided') await page.locator('.wiz-steps').getByRole('button', { name: 'Source', exact: true }).click();
    else await page.getByRole('tab', { name: 'Source', exact: true }).click();
}

for (const editor of ['edit', 'guided']) {
    test(`JMS name drafts are protected until accepted or discarded in ${editor}`, async ({ page }) => {
        const id = 'jms-property-navigation';
        const route = `/channels/${id}/${editor}`;
        const listener = CASES.find(connector => connector.name === 'JMS Listener')!;
        const channel = makeChannel(id, { source: {
            transportName: listener.name,
            properties: {
                ...listener.properties(),
                connectionProperties: { '@class': 'linked-hash-map', entry: [
                    { string: ['brokerURL', 'primary'] }, { string: ['clientID', 'client'] }
                ] }
            }
        } });
        let writes = 0;
        await mockEngine(page, {
            [`GET /channels/${id}`]: { channel },
            [`PUT /channels/${id}`]: () => { writes++; return 'true'; },
            'GET /connectors/jms/templates': { 'linked-hash-map': {} }
        });
        await page.goto('/dashboard');
        const name = page.getByPlaceholder('Name', { exact: true }).first();
        await openSource(page, route, editor);
        await expect(name).toHaveValue('brokerURL');
        await name.click();
        await name.fill('CLIENTid');
        expect(await preventsClose(page)).toBe(false);
        await name.fill('renamed');
        await name.dispatchEvent('keydown', { key: 'Enter', isComposing: true, bubbles: true });
        expect(await preventsClose(page)).toBe(true);
        await name.press('Escape');
        await expect(name).toHaveValue('brokerURL');
        expect(await preventsClose(page)).toBe(false);

        await name.fill('renamed');
        await expect(name).toBeFocused();
        expect(await preventsClose(page)).toBe(true);
        // An unfinished cell alone does not mark the Swing channel dirty.
        await page.goBack();
        await expect(page).toHaveURL(/\/dashboard$/);
        await expect(name).toHaveCount(0);
        expect(writes).toBe(0);
        await openSource(page, route, editor);
        await expect(name).toHaveValue('brokerURL');

        const value = page.getByPlaceholder('Value', { exact: true }).last();
        await value.fill('changed-client');
        await name.fill('renamed');
        await page.goBack();
        const unsaved = page.getByRole('dialog', { name: editor === 'guided' ? 'Unsaved channel' : 'Unsaved Changes', exact: true });
        await unsaved.getByRole('button', { name: 'Cancel', exact: true }).click();
        await expect(page).toHaveURL(new RegExp(`${route}$`));
        await expect(name).toHaveValue('renamed');
        await name.press('Escape');
        await expect(name).toHaveValue('brokerURL');
        await expect(value).toHaveValue('changed-client');

        await page.goBack();
        await unsaved.getByRole('button', { name: editor === 'guided' ? 'Discard' : "Don't Save", exact: true }).click();
        await expect(page).toHaveURL(/\/dashboard$/);
        await expect(name).toHaveCount(0);
        expect(await preventsClose(page)).toBe(false);
        expect(writes).toBe(0);
        await openSource(page, route, editor);
        await expect(name).toHaveValue('brokerURL');

        await name.click();
        await name.fill('kept-on-reload');
        const nativePrompt = page.waitForEvent('dialog');
        await page.evaluate(() => { window.setTimeout(() => window.location.reload()); });
        const prompt = await nativePrompt;
        expect(prompt.type()).toBe('beforeunload');
        await prompt.dismiss();
        await expect(name).toHaveValue('kept-on-reload');

        // Tab to the Value cell accepts the name. A subsequent explicit Save
        // uses the committed name and leaves an unfinished name out of the PUT.
        await name.press('Tab');
        await expect(page.getByPlaceholder('Value', { exact: true }).first()).toBeFocused();
        await name.press('Escape');
        await expect(name).toHaveValue('kept-on-reload');
        await name.fill('unfinished-on-save');
        const write = page.waitForRequest(req => req.method() === 'PUT' && new URL(req.url()).pathname === `/api/channels/${id}`);
        await page.getByRole('button', { name: 'Save Changes', exact: true }).click();
        const stored = (await write).postDataJSON().channel.sourceConnector.properties.connectionProperties.entry;
        expect(stored[0].string).toEqual(['kept-on-reload', 'primary']);
    });
}

for (const editor of ['edit', 'guided']) {
    test(`JMS value drafts can be canceled or accepted in ${editor}`, async ({ page, browserName }) => {
        const id = 'jms-property-value-draft';
        const listener = CASES.find(connector => connector.name === 'JMS Listener')!;
        const channel = makeChannel(id, { source: {
            transportName: listener.name,
            properties: {
                ...listener.properties(),
                connectionProperties: { '@class': 'linked-hash-map', entry: [{ string: ['brokerURL', 'primary'] }] }
            }
        } });
        await mockEngine(page, {
            [`GET /channels/${id}`]: { channel },
            [`PUT /channels/${id}`]: 'true',
            'GET /connectors/jms/templates': { 'linked-hash-map': {} }
        });
        await page.goto('/dashboard');
        await openSource(page, `/channels/${id}/${editor}`, editor);
        const value = page.getByPlaceholder('Value', { exact: true });
        const save = page.getByRole('button', { name: 'Save Changes', exact: true });
        await value.fill('unfinished');
        await expect(save).toHaveCount(0);
        expect(await preventsClose(page)).toBe(true);
        await value.dispatchEvent('keydown', { key: 'Enter', keyCode: 229, bubbles: true });
        await expect(save).toHaveCount(0);
        await value.press('Escape');
        await expect(value).toHaveValue('primary');
        expect(await preventsClose(page)).toBe(false);

        await value.fill('accepted with Enter');
        await value.press('Enter');
        await expect(save).toBeVisible();
        // Safari on macOS uses Option+Tab to include buttons in focus navigation.
        // Leaving the last cell commits the empty value before the subsequent draft.
        await value.fill('');
        await value.press(browserName === 'webkit' && process.platform === 'darwin' ? 'Alt+Tab' : 'Tab');
        await expect(value).not.toBeFocused();
        await value.fill('second unfinished value');
        // A modified Tab that leaves focus in the cell must not make a later click commit it.
        await value.dispatchEvent('keydown', { key: 'Tab', altKey: true });
        await value.dispatchEvent('keyup', { key: 'Tab', altKey: true });
        const write = page.waitForRequest(req => req.method() === 'PUT' && new URL(req.url()).pathname === `/api/channels/${id}`);
        await save.click();
        const stored = (await write).postDataJSON().channel.sourceConnector.properties.connectionProperties.entry;
        expect(stored).toEqual([{ string: ['brokerURL', ''] }]);
        if (editor === 'edit') {
            await expect(page.getByText(`Saved ${channel.name}`, { exact: true })).toBeVisible();
            await expect(value).toHaveValue('second unfinished value');
            await value.press('Escape');
            await expect(value).toHaveValue('');
        }
    });
}

for (const editor of ['edit', 'guided']) {
    for (const [dirty, field] of [[false, 'Name'], [false, 'Value'], [true, 'Name'], [true, 'Value']] as const) {
        test(`Deploy leaves an unfinished JMS ${field.toLowerCase()} out of a ${dirty ? 'dirty' : 'clean'} ${editor} channel`, async ({ page }) => {
            const id = 'jms-property-deploy';
            const listener = CASES.find(connector => connector.name === 'JMS Listener')!;
            const channel = makeChannel(id, { source: {
                transportName: listener.name,
                properties: {
                    ...listener.properties(),
                    connectionProperties: { '@class': 'linked-hash-map', entry: [{ string: ['brokerURL', 'primary'] }] }
                }
            } });
            const operations: string[] = [];
            const savedProperties: string[][] = [];
            await mockEngine(page, {
                [`GET /channels/${id}`]: { channel },
                [`PUT /channels/${id}`]: (request: Request) => {
                    operations.push('save');
                    const { sourceConnector } = request.postDataJSON().channel;
                    savedProperties.push(sourceConnector.properties.connectionProperties.entry[0].string);
                    return 'true';
                },
                [`POST /channels/${id}/_deploy`]: () => { operations.push('deploy'); return true; },
                'GET /connectors/jms/templates': { 'linked-hash-map': {} }
            });
            await page.goto('/dashboard');
            await openSource(page, `/channels/${id}/${editor}`, editor);
            if (dirty) {
                const value = page.getByPlaceholder('Value', { exact: true }).first();
                await value.fill('changed');
                await value.press('Enter');
            }
            const cell = page.getByPlaceholder(field, { exact: true }).first();
            await cell.fill('unfinished');
            const deploy = page.getByRole('button', { name: editor === 'edit' ? 'Deploy Channel' : dirty ? 'Save & Deploy' : 'Deploy', exact: true });
            await deploy.click();
            const dialog = page.getByRole('dialog', { name: 'Deploy Channel', exact: true });
            const confirm = dirty ? 'Save and Deploy' : 'Deploy';
            await expect(dialog.getByRole('button', { name: confirm, exact: true })).toBeVisible();
            expect(operations).toEqual([]);
            await dialog.getByRole('button', { name: 'Cancel', exact: true }).click();
            await expect(cell).toHaveValue('unfinished');
            expect(operations).toEqual([]);
            await deploy.click();
            await dialog.getByRole('button', { name: confirm, exact: true }).click();
            await expect(page).toHaveURL(/\/dashboard$/);
            expect(operations).toEqual(dirty ? ['save', 'deploy'] : ['deploy']);
            expect(savedProperties).toEqual(dirty ? [['brokerURL', 'changed']] : []);
        });
    }
}

test('guided Deploy confirms from Review and closes the confirmation when the editor is abandoned', async ({ page }) => {
    const id = 'jms-property-deploy-review';
    const listener = CASES.find(connector => connector.name === 'JMS Listener')!;
    const channel = makeChannel(id, { source: {
        transportName: listener.name,
        properties: {
            ...listener.properties(),
            connectionProperties: { '@class': 'linked-hash-map', entry: [{ string: ['brokerURL', 'primary'] }] }
        }
    } });
    let deployments = 0;
    await mockEngine(page, {
        [`GET /channels/${id}`]: { channel },
        [`POST /channels/${id}/_deploy`]: () => { deployments++; return true; },
        'GET /connectors/jms/templates': { 'linked-hash-map': {} }
    });
    await page.goto('/dashboard');
    await openSource(page, `/channels/${id}/guided`, 'guided');
    const name = page.getByPlaceholder('Name', { exact: true });
    await name.fill('unfinished-name');
    const steps = page.locator('.wiz-steps');
    await steps.getByRole('button', { name: 'Review', exact: true }).click();
    await expect(name).toHaveCount(0);

    const deploy = page.getByRole('main').getByRole('button', { name: 'Deploy', exact: true });
    const dialog = page.getByRole('dialog', { name: 'Deploy Channel', exact: true });
    await deploy.click();
    await expect(dialog.getByRole('button', { name: 'Deploy', exact: true })).toBeVisible();
    expect(deployments).toBe(0);
    await dialog.getByRole('button', { name: 'Cancel', exact: true }).click();
    await steps.getByRole('button', { name: 'Source', exact: true }).click();
    await expect(name).toHaveValue('unfinished-name');
    await steps.getByRole('button', { name: 'Review', exact: true }).click();
    await deploy.click();
    await expect(dialog).toBeVisible();
    await page.goBack();
    await expect(page).toHaveURL(/\/dashboard$/);
    await expect(dialog).toHaveCount(0);
    expect(deployments).toBe(0);
});

for (const editor of ['edit', 'guided']) {
    test(`explicit Save uses committed cells from the hidden JMS panels in ${editor}`, async ({ page }) => {
        const id = 'jms-property-save-hidden';
        const listener = CASES.find(connector => connector.name === 'JMS Listener')!;
        const sender = CASES.find(connector => connector.name === 'JMS Sender')!;
        const properties = (connector: typeof listener) => ({
            ...connector.properties(),
            connectionProperties: { '@class': 'linked-hash-map', entry: [{ string: ['brokerURL', 'primary'] }] }
        });
        const channel = makeChannel(id, {
            source: { transportName: listener.name, properties: properties(listener) },
            destination: { transportName: sender.name, properties: properties(sender) }
        });
        await mockEngine(page, {
            [`GET /channels/${id}`]: { channel },
            [`PUT /channels/${id}`]: 'true',
            'GET /connectors/jms/templates': { 'linked-hash-map': {} }
        });
        await page.goto('/dashboard');
        await openSource(page, `/channels/${id}/${editor}`, editor);
        const name = page.getByPlaceholder('Name', { exact: true });
        const tab = (label: string) => editor === 'edit'
            ? page.getByRole('tab', { name: label, exact: true })
            : page.locator('.wiz-steps').getByRole('button', { name: label, exact: true });

        const value = page.getByPlaceholder('Value', { exact: true });
        await value.fill('committed');
        await name.fill('sourceBroker');
        await tab('Destinations').click();
        if (editor === 'edit') await page.getByRole('cell', { name: sender.name, exact: true }).first().click();
        await value.fill('destination draft');
        await tab(editor === 'edit' ? 'Summary' : 'Review').click();
        await expect(name).toHaveCount(0);

        const write = page.waitForRequest(req => req.method() === 'PUT' && new URL(req.url()).pathname === `/api/channels/${id}`);
        const save = editor === 'edit' ? page : page.getByRole('main');
        await save.getByRole('button', { name: 'Save Changes', exact: true }).click();
        const saved = (await write).postDataJSON().channel;
        expect(saved.sourceConnector.properties.connectionProperties.entry[0].string).toEqual(['brokerURL', 'committed']);
        const dest = saved.destinationConnectors.connector;
        const entry = (Array.isArray(dest) ? dest[0] : dest).properties.connectionProperties.entry;
        expect(Array.isArray(entry) ? entry : [entry]).toEqual([{ string: ['brokerURL', 'primary'] }]);
        if (editor === 'guided') {
            await expect(page).toHaveURL(/\/channels$/);
        } else {
            await expect(page.getByText(`Saved ${channel.name}`, { exact: true })).toBeVisible();
            await tab('Source').click();
            await expect(name).toHaveValue('sourceBroker');
            await name.press('Escape');
            await expect(name).toHaveValue('brokerURL');
            await tab('Destinations').click();
            await page.getByRole('cell', { name: sender.name, exact: true }).first().click();
            await expect(value).toHaveValue('destination draft');
            await value.press('Escape');
            await expect(value).toHaveValue('primary');
            expect(await preventsClose(page)).toBe(false);
        }
    });
}

test('Save Channel from a standalone filter uses the committed JMS name', async ({ page }) => {
    const id = 'jms-property-save-from-filter';
    const listener = CASES.find(connector => connector.name === 'JMS Listener')!;
    const channel = makeChannel(id, { source: {
        transportName: listener.name,
        properties: {
            ...listener.properties(),
            connectionProperties: { '@class': 'linked-hash-map', entry: [{ string: ['brokerURL', 'primary'] }] }
        }
    } });
    await mockEngine(page, {
        [`GET /channels/${id}`]: { channel },
        [`PUT /channels/${id}`]: 'true',
        'GET /connectors/jms/templates': { 'linked-hash-map': {} }
    });
    await page.goto('/dashboard');
    await openSource(page, `/channels/${id}/edit`, 'edit');
    await page.getByPlaceholder('Value', { exact: true }).fill('committed');
    await page.getByPlaceholder('Name', { exact: true }).fill('sourceBroker');
    await page.getByRole('button', { name: 'Edit Filter', exact: true }).click();

    const write = page.waitForRequest(req => req.method() === 'PUT' && new URL(req.url()).pathname === `/api/channels/${id}`);
    await page.getByRole('button', { name: 'Save Channel', exact: true }).click();
    const saved = (await write).postDataJSON().channel;
    expect(saved.sourceConnector.properties.connectionProperties.entry[0].string).toEqual(['brokerURL', 'committed']);
});

for (const editor of ['edit', 'guided']) {
    for (const connector of ['JMS Listener', 'JMS Sender']) {
        test(`Remove stays disabled during a JMS cell edit in ${editor} (${connector})`, async ({ page }) => {
            const id = 'jms-property-remove';
            const source = connector === 'JMS Listener';
            const panel = source ? 'Source' : 'Destinations';
            const meta = CASES.find(item => item.name === connector)!;
            const channel = makeChannel(id, { [source ? 'source' : 'destination']: {
                transportName: connector,
                properties: {
                    ...meta.properties(),
                    connectionProperties: { '@class': 'linked-hash-map', entry: { string: ['Property 1', 'old'] } }
                }
            } });
            await mockEngine(page, {
                [`GET /channels/${id}`]: { channel },
                [`PUT /channels/${id}`]: 'true',
                'GET /connectors/jms/templates': { 'linked-hash-map': {} }
            });
            await page.goto('/dashboard');
            await page.evaluate(async path => {
                const routerModule = '/core/router.js';
                const router = await import(routerModule);
                router.navigate(path);
            }, `/channels/${id}/${editor}`);

            const tab = (label: string) => page.getByRole('tab', { name: label, exact: true });
            const openClassic = async () => {
                await tab(panel).click();
                if (!source) await page.getByRole('cell', { name: connector, exact: true }).first().click();
            };
            if (editor === 'edit') await openClassic();
            else await page.locator('.wiz-steps').getByRole('button', { name: panel, exact: true }).click();
            const table = page.locator('label.cform-label').filter({ hasText: /^Connection Properties:/ }).locator('xpath=following-sibling::div[1]');
            const name = table.getByPlaceholder('Name', { exact: true });
            const cell = (source ? name : table.getByPlaceholder('Value', { exact: true })).first();
            const remove = table.getByRole('button', { name: 'Remove', exact: true });
            await expect(name).toHaveValue('Property 1');
            await cell.focus();
            await expect(remove).toBeDisabled();
            expect(await preventsClose(page)).toBe(false);
            await cell.fill('unfinished draft');
            await expect(remove).toBeDisabled();
            await table.getByRole('button', { name: 'Add', exact: true }).click();
            await expect(name.last()).toHaveValue('Property 2');
            await expect(remove.first()).toBeDisabled();
            await expect(remove.last()).toBeDisabled();
            await tab(editor === 'edit' ? 'Summary' : 'Filter').click();
            await expect(name).toHaveCount(0);
            if (editor === 'edit') await openClassic();
            else await tab('Settings').click();
            await expect(cell).toHaveValue('unfinished draft');
            await expect(remove.first()).toBeDisabled();

            await cell.press('Escape');
            await expect(cell).toHaveValue(source ? 'Property 1' : 'old');
            await remove.last().click();
            await remove.first().click();
            await expect(name).toHaveCount(0);
            await table.getByRole('button', { name: 'Add', exact: true }).click();
            await expect(name).toHaveValue('Property 1');
            await page.getByRole('button', { name: 'Back to Channels', exact: true }).click();
            const dialog = page.getByRole('dialog', { name: editor === 'edit' ? 'Unsaved Changes' : 'Unsaved channel', exact: true });
            const write = page.waitForRequest(req => req.method() === 'PUT' && new URL(req.url()).pathname === `/api/channels/${id}`);
            await dialog.getByRole('button', { name: editor === 'edit' ? 'Save Changes' : 'Save', exact: true }).click();
            const saved = (await write).postDataJSON().channel;
            const dest = saved.destinationConnectors.connector;
            const properties = (source ? saved.sourceConnector : Array.isArray(dest) ? dest[0] : dest).properties;
            expect(properties.connectionProperties.entry).toEqual([{ string: ['Property 1', ''] }]);
        });
    }
}

for (const tab of ['Source', 'Destinations']) {
    test(`a JMS name draft stays open across channel editor tabs on ${tab}`, async ({ page }) => {
        const id = `jms-property-tabs-${tab.toLowerCase()}`;
        const map = () => ({ '@class': 'linked-hash-map', entry: [
            { string: ['brokerURL', 'primary'] }, { string: ['clientID', 'client'] }
        ] });
        const listener = CASES.find(connector => connector.name === 'JMS Listener')!;
        const sender = CASES.find(connector => connector.name === 'JMS Sender')!;
        const channel = makeChannel(id, {
            source: { transportName: listener.name, properties: { ...listener.properties(), connectionProperties: map() } },
            destination: { transportName: sender.name, properties: { ...sender.properties(), connectionProperties: map() } }
        });
        await mockEngine(page, {
            [`GET /channels/${id}`]: { channel },
            'GET /connectors/jms/templates': { 'linked-hash-map': {} }
        });
        await page.goto('/dashboard');
        await page.evaluate(async path => {
            const routerModule = '/core/router.js';
            const router = await import(routerModule);
            router.navigate(path);
        }, `/channels/${id}/edit`);
        const name = page.getByPlaceholder('Name', { exact: true }).first();
        const open = async () => {
            await page.getByRole('tab', { name: tab, exact: true }).click();
            if (tab === 'Destinations') await page.getByRole('cell', { name: sender.name, exact: true }).first().click();
            await expect(name).toBeVisible();
        };
        await open();
        await expect(name).toHaveValue('brokerURL');

        await name.fill('renamed');
        await page.getByRole('tab', { name: 'Summary', exact: true }).click();
        await expect(name).toHaveCount(0);
        expect(await preventsClose(page)).toBe(true);
        await open();
        await expect(name).toHaveValue('renamed');
        expect(await preventsClose(page)).toBe(true);
        await name.press('Escape');
        await expect(name).toHaveValue('brokerURL');
        expect(await preventsClose(page)).toBe(false);

        await name.fill('accepted');
        await page.getByRole('tab', { name: 'Summary', exact: true }).click();
        await open();
        await expect(name).toHaveValue('accepted');
        await name.press('Enter');
        await expect(name).toHaveValue('accepted');
        expect(await preventsClose(page)).toBe(true);
    });
}

for (const editor of ['edit', 'guided']) {
    test(`selecting another destination discards the active JMS cell edit in ${editor} and after switching editors`, async ({ page }) => {
        const id = 'jms-property-destination-change';
        const sender = CASES.find(connector => connector.name === 'JMS Sender')!;
        const channel = makeChannel(id, { destination: {
            transportName: sender.name,
            properties: {
                ...sender.properties(),
                connectionProperties: { '@class': 'linked-hash-map', entry: [{ string: ['brokerURL', 'primary'] }] }
            }
        } });
        const second = structuredClone(channel.destinationConnectors.connector[0]);
        second.metaDataId = 2;
        second.name = 'Destination 2';
        second.properties.connectionProperties.entry = [{ string: ['brokerURL', 'secondary'] }];
        channel.destinationConnectors.connector.push(second);
        channel.nextMetaDataId = 3;
        await mockEngine(page, {
            [`GET /channels/${id}`]: { channel },
            [`PUT /channels/${id}`]: 'true',
            'GET /connectors/jms/templates': { 'linked-hash-map': {} }
        });
        await page.goto(`/channels/${id}/${editor}`);
        const destinations = (surface: string) => surface === 'edit'
            ? page.getByRole('tab', { name: 'Destinations', exact: true })
            : page.locator('.wiz-steps').getByRole('button', { name: 'Destinations', exact: true });
        const destination = (surface: string, number: number) => surface === 'edit'
            ? page.getByRole('cell', { name: sender.name, exact: true }).nth(number - 1)
            : page.getByTitle(`${number}: Destination ${number} — ${sender.name}`, { exact: true });
        await destinations(editor).click();
        const value = page.getByPlaceholder('Value', { exact: true });
        await expect(value).toHaveValue('primary');
        await value.fill('unfinished');
        await destination(editor, 2).click();
        await expect(value).toHaveValue('secondary');
        await destination(editor, 1).click();
        await expect(value).toHaveValue('primary');
        await expect(page.getByRole('button', { name: 'Save Changes', exact: true })).toHaveCount(0);

        await destination(editor, 2).click();
        await page.locator('input[data-fkey="destinationName"]').fill('edited.queue');
        await value.fill('unfinished in the other editor');
        const other = editor === 'edit' ? 'guided' : 'edit';
        await page.getByRole('button', { name: other === 'guided' ? 'Open in Wizard' : 'Classic editor', exact: true }).click();
        await destinations(other).click();
        await expect(value).toHaveValue('unfinished in the other editor');
        await destination(other, 1).click();
        await expect(value).toHaveValue('primary');
        await destination(other, 2).click();
        await expect(value).toHaveValue('secondary');

        await value.fill('unfinished before Back');
        await page.goBack();
        await destinations(editor).click();
        await expect(value).toHaveValue('unfinished before Back');
        await destination(editor, 1).click();
        await destination(editor, 2).click();
        await expect(value).toHaveValue('secondary');

        const write = page.waitForRequest(req => req.method() === 'PUT' && new URL(req.url()).pathname === `/api/channels/${id}`);
        await page.getByRole('button', { name: 'Save Changes', exact: true }).click();
        const saved = (await write).postDataJSON().channel.destinationConnectors.connector[1].properties;
        expect(saved.destinationName).toBe('edited.queue');
        const rows = saved.connectionProperties.entry;
        expect(Array.isArray(rows) ? rows : [rows]).toEqual([{ string: ['brokerURL', 'secondary'] }]);
    });
}
