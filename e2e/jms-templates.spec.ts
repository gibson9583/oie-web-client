import type { Page, Request } from '@playwright/test';
import { test, expect } from './base.js';
import { mockEngine, fixtureXml } from './mock.js';
import { CASES, makeChannel } from './connector-fixtures.js';

const path = '/connectors/jms/templates';
const bean = 'com.mirth.connect.connectors.jms.JmsConnectorProperties';
const predefined = ['— Select a template —', 'ActiveMQ', 'JBoss Messaging / MQ'];
const field = (page: Page) => page.locator('[data-fkey="connectionFactoryClass"]').first();
const nameOf = (request: Request) => decodeURIComponent(new URL(request.url()).pathname.split('/').pop()!);
function settings(factory: string) {
    return fixtureXml(bean, { connectionFactoryClass: factory, connectionProperties: {
        '@class': 'linked-hash-map', entry: { string: ['brokerURL', 'a\rb'] }
    } });
}

async function openPanel(page: Page, connector: string, templates: Map<string, string>, beforeList?: () => Promise<unknown>) {
    const writes: Request[] = [];
    const config = (name: string) => ({ transportName: name, properties: CASES.find(c => c.name === name)!.properties() });
    const channel = makeChannel('jms', { source: config('JMS Listener'), destination: config('JMS Sender') });
    await mockEngine(page, {
        'GET /channels/jms': { channel },
        [`GET ${path}`]: async (request: Request) => {
            expect(request.headers().accept).toContain('application/xml');
            const override = await beforeList?.();
            return override ?? '<linked-hash-map>' + [...templates].map(([name, xml]) =>
                '<entry>' + fixtureXml('string', name) + xml + '</entry>').join('') + '</linked-hash-map>';
        },
        [`PUT ${path}/*`]: (request: Request) => {
            writes.push(request);
            expect(request.headers().accept).toBe('application/xml');
            expect(request.headers()['content-type']).toBe('application/xml');
            templates.set(nameOf(request), request.postData()!);
            return '<set/>';
        },
        [`DELETE ${path}/*`]: (request: Request) => {
            expect(request.headers().accept).toBe('application/xml');
            templates.delete(nameOf(request));
            return '<set/>';
        }
    });
    await page.goto('/channels/jms/edit');
    await page.getByRole('tab', { name: connector === 'JMS Listener' ? 'Source' : 'Destinations', exact: true }).click();
    const picker = page.getByRole('combobox', { name: 'Connection Template' });
    if (!beforeList) await expect(picker).toBeEnabled();
    return { picker, button: (name: string) => picker.locator('..').getByRole('button', { name, exact: true }), dialog: page.getByRole('dialog'), writes };
}

for (const connector of ['JMS Listener', 'JMS Sender']) {
    test(`${connector} lists exact template names and loads, saves and deletes the selected template`, async ({ page }) => {
        const templates = new Map(['7', '1', '1.0', 'entry', '__proto__'].map(name => [name, settings('factory.' + name)]));
        const { picker, button, dialog } = await openPanel(page, connector, templates);
        await expect(picker.locator('option')).toHaveText([...predefined, ...templates.keys()]);
        await picker.selectOption('1.0');
        await button('Load').click();
        await dialog.getByRole('button', { name: 'Load' }).click();
        await expect(field(page)).toHaveValue('factory.1.0');
        await button('Save').click();
        await dialog.getByRole('textbox').fill('copy');
        await dialog.getByRole('textbox').press('Enter');
        await expect(picker).toHaveValue('copy');
        expect(templates.get('copy')).toContain('<string>a&#13;b</string>');
        await picker.selectOption('1');
        await button('Delete').click();
        await dialog.getByRole('button', { name: 'Cancel' }).click();
        expect(templates.has('1')).toBe(true);
        await button('Delete').click();
        await dialog.getByRole('button', { name: 'Delete', exact: true }).click();
        await expect(picker).toHaveValue('1.0');
        expect([...templates.keys()]).toEqual(['7', '1.0', 'entry', '__proto__', 'copy']);
    });

    test(`${connector} warns and asks again for reserved names before saving the submitted settings`, async ({ page }) => {
        const templates = new Map([['Broker', settings('original.factory')]]);
        const { picker, button, dialog, writes } = await openPanel(page, connector, templates);
        await picker.selectOption('Broker');
        await button('Load').click();
        await dialog.getByRole('button', { name: 'Load', exact: true }).click();
        await field(page).fill('submitted.factory');
        await button('Save').click();
        for (const [name, dismiss] of [['ActiveMQ', 'OK'], ['JBoss Messaging / MQ', 'Escape'], ['ActiveMQ', 'Close']]) {
            await dialog.getByRole('textbox').fill(name);
            await dialog.getByRole('textbox').press('Enter');
            const warning = page.getByRole('dialog', { name: 'Warning', exact: true });
            await expect(warning).toBeVisible();
            await expect(warning).toContainText(`"${name}" is a reserved template and cannot be overwritten. Please enter a different template name.`);
            await expect(page.getByRole('dialog', { name: 'Error', exact: true })).toHaveCount(0);
            expect(writes).toHaveLength(0);
            expect([...templates]).toEqual([['Broker', settings('original.factory')]]);
            if (dismiss === 'Escape') await page.keyboard.press('Escape');
            else await warning.getByRole('button', { name: dismiss, exact: true }).click();
            await expect(dialog).toHaveAccessibleName('Save Connection Template');
            await expect(dialog.getByRole('textbox')).toHaveValue('');
            await expect(dialog.getByRole('textbox')).toBeFocused();
        }
        await dialog.getByRole('textbox').fill('Copy');
        await dialog.getByRole('textbox').press('Enter');
        await expect(picker).toHaveValue('Copy');
        expect(writes.map(nameOf)).toEqual(['Copy']);
        expect(templates.get('Copy')).toContain('<connectionFactoryClass>submitted.factory</connectionFactoryClass>');
        expect(templates.get('Copy')).toContain('<string>a&#13;b</string>');
        expect(templates.get('Broker')).toBe(settings('original.factory'));
        await expect(field(page)).toHaveValue('submitted.factory');
    });

    test(`${connector} cancels or leaves a reserved-name retry empty without writing`, async ({ page }) => {
        const templates = new Map([['Broker', settings('original.factory')]]);
        const { picker, button, dialog, writes } = await openPanel(page, connector, templates);
        await picker.selectOption('ActiveMQ');
        for (const exit of ['Cancel', 'Empty']) {
            await button('Save').click();
            await expect(dialog.getByRole('textbox')).toHaveValue('');
            await dialog.getByRole('textbox').fill('ActiveMQ');
            await dialog.getByRole('textbox').press('Enter');
            await page.getByRole('dialog', { name: 'Warning', exact: true }).getByRole('button', { name: 'OK', exact: true }).click();
            await expect(dialog.getByRole('textbox')).toHaveValue('');
            if (exit === 'Cancel') await dialog.getByRole('button', { name: 'Cancel', exact: true }).click();
            else await dialog.getByRole('textbox').press('Enter');
            await expect(dialog).toHaveCount(0);
            await expect(button('Save')).toBeEnabled();
            expect(writes).toHaveLength(0);
            expect([...templates]).toEqual([['Broker', settings('original.factory')]]);
        }
    });

    test(`${connector} leaving a reserved-name warning or retry dismisses the flow without writing`, async ({ page }) => {
        const templates = new Map([['Broker', settings('original.factory')]]);
        const { button, dialog, writes } = await openPanel(page, connector, templates);
        await page.getByRole('button', { name: 'Back to Channels', exact: true }).click();
        await expect(page).toHaveURL(/\/channels$/);
        for (const stage of ['Warning', 'Retry']) {
            await page.evaluate(async () => {
                const module = '/core/router.js';
                (await import(module)).navigate('/channels/jms/edit');
            });
            await page.getByRole('tab', { name: connector === 'JMS Listener' ? 'Source' : 'Destinations', exact: true }).click();
            await button('Save').click();
            await dialog.getByRole('textbox').fill('ActiveMQ');
            await dialog.getByRole('textbox').press('Enter');
            const warning = page.getByRole('dialog', { name: 'Warning', exact: true });
            await expect(warning).toBeVisible();
            if (stage === 'Retry') {
                await warning.getByRole('button', { name: 'OK', exact: true }).click();
                await expect(dialog.getByRole('textbox')).toHaveValue('');
            }
            await page.goBack();
            await expect(page).toHaveURL(/\/channels$/);
            await expect(dialog).toHaveCount(0);
            expect(writes).toHaveLength(0);
        }
        expect([...templates]).toEqual([['Broker', settings('original.factory')]]);
    });

    test(`${connector} returns keyboard focus to Save after canceling an overwrite`, async ({ page }, testInfo) => {
        const templates = new Map([['Broker', settings('original.factory')]]);
        const { button, dialog, writes } = await openPanel(page, connector, templates);
        const save = button('Save');
        const tab = testInfo.project.name === 'webkit' ? 'Alt+Tab' : 'Tab';
        // Reach Save as a keyboard user; opening the dialogs must not rely on a pointer or focus().
        for (let i = 0; i < 100 && !await save.evaluate(el => document.activeElement === el); i++) await page.keyboard.press(tab);
        await expect(save).toBeFocused();
        for (const dismiss of ['Cancel', 'Escape']) {
            await page.keyboard.press('Enter');
            await expect(dialog.getByRole('textbox')).toBeFocused();
            await page.keyboard.type('Broker');
            await page.keyboard.press('Enter');
            await expect(dialog).toContainText('Overwrite the existing template "Broker"');
            if (dismiss === 'Cancel') await dialog.getByRole('button', { name: 'Cancel', exact: true }).click();
            else await page.keyboard.press('Escape');
            await expect(dialog).toHaveCount(0);
            await expect(save).toBeFocused();
            expect(writes).toHaveLength(0);
        }
        expect([...templates]).toEqual([['Broker', settings('original.factory')]]);
    });

    test(`${connector} keeps focus on a later field edit while a template save finishes`, async ({ page }) => {
        const templates = new Map<string, string>();
        let reads = 0, release!: () => void, started!: () => void;
        const pending = new Promise<void>(resolve => { release = resolve; });
        const requested = new Promise<void>(resolve => { started = resolve; });
        const { picker, button, dialog, writes } = await openPanel(page, connector, templates, async () => {
            if (++reads === 2) { started(); await pending; }
        });
        await expect(picker).toBeEnabled();
        await field(page).fill('submitted.factory');
        await button('Save').click();
        await dialog.getByRole('textbox').fill('Copy');
        await dialog.getByRole('textbox').press('Enter');
        await requested;
        try {
            await field(page).fill('later.factory');
            await expect(field(page)).toBeFocused();
        } finally { release(); }
        await expect(picker).toHaveValue('Copy');
        // Observe focus after rendering settles, including deferred dialog focus restoration.
        await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
        await expect(field(page)).toBeFocused();
        await expect(field(page)).toHaveValue('later.factory');
        expect(writes.map(nameOf)).toEqual(['Copy']);
        expect(templates.get('Copy')).toContain('<connectionFactoryClass>submitted.factory</connectionFactoryClass>');
    });
}

test('Save snapshots submitted settings across a retry and confirms a newly discovered overwrite', async ({ page }) => {
    const templates = new Map([['Broker', settings('previous')]]);
    let reads = 0, release!: () => void, started!: () => void;
    const pending = new Promise<void>(resolve => { release = resolve; });
    const requested = new Promise<void>(resolve => { started = resolve; });
    const { button, picker, dialog } = await openPanel(page, 'JMS Listener', templates, async () => {
        if (++reads === 1) return { __status: 503, body: { message: 'List unavailable' } };
        if (reads === 2) { started(); await pending; }
    });
    await expect(dialog).toContainText('List unavailable');
    await dialog.getByRole('button', { name: 'Close', exact: true }).last().click();
    await field(page).fill('submitted.factory');
    await button('Save').click();
    await dialog.getByRole('textbox').fill('Broker');
    await dialog.getByRole('textbox').press('Enter');
    await requested;
    try { await field(page).fill('later.factory'); } finally { release(); }
    await expect(dialog).toContainText('Overwrite the existing template "Broker"');
    expect(templates.get('Broker')).toContain('previous');
    await dialog.getByRole('button', { name: 'Overwrite' }).click();
    await expect(picker).toHaveValue('Broker');
    expect(templates.get('Broker')).toContain('submitted.factory');
    expect(templates.get('Broker')).not.toContain('later.factory');
});

test('Load follows a restored template reference and leaves current settings intact for a missing target', async ({ page }) => {
    const templates = new Map([['Original', settings('shared.factory')], ['Alias', fixtureXml(bean, { '@reference': `../../entry/${bean}` })],
        ['Broken', fixtureXml(bean, { '@reference': `../../entry[8]/${bean}` })]]);
    const { picker, button, dialog } = await openPanel(page, 'JMS Listener', templates);
    for (const name of ['Alias', 'Broken']) {
        await picker.selectOption(name);
        await button('Load').click();
        await dialog.getByRole('button', { name: 'Load' }).click();
        if (name === 'Broken') {
            await expect(dialog).toContainText('could not be found');
            await dialog.getByRole('button', { name: 'Close', exact: true }).last().click();
        }
        await expect(field(page)).toHaveValue('shared.factory');
    }
});

test('Back dismisses each open template dialog without submitting a write', async ({ page }) => {
    const templates = new Map([['Broker', settings('original')]]);
    const { picker, button, dialog } = await openPanel(page, 'JMS Listener', templates);
    await page.getByRole('button', { name: 'Back to Channels', exact: true }).click();
    await expect(page).toHaveURL(/\/channels$/);
    for (const stage of ['Load', 'Name', 'Overwrite', 'Delete']) {
        await page.evaluate(async () => {
            const module = '/core/router.js';
            (await import(module)).navigate('/channels/jms/edit');
        });
        await page.getByRole('tab', { name: 'Source', exact: true }).click();
        await picker.selectOption('Broker');
        await button(stage === 'Name' || stage === 'Overwrite' ? 'Save' : stage).click();
        if (stage === 'Overwrite') {
            await dialog.getByRole('textbox').press('Enter');
            await expect(dialog.getByRole('button', { name: 'Overwrite' })).toBeVisible();
        }
        await expect(dialog).toBeVisible();
        await page.goBack();
        await expect(page).toHaveURL(/\/channels$/);
        await expect(dialog).toHaveCount(0);
    }
    expect([...templates]).toEqual([['Broker', settings('original')]]);
});

test('a reopened panel reads the saved template after its pending PUT completes', async ({ page }) => {
    const templates = new Map<string, string>();
    const { picker, button, dialog } = await openPanel(page, 'JMS Listener', templates);
    let received!: () => void, release!: () => void;
    const request = new Promise<void>(resolve => { received = resolve; });
    const pause = new Promise<void>(resolve => { release = resolve; });
    await page.route('**/api/connectors/jms/templates/Copy', async route => {
        received();
        await pause;
        templates.set('Copy', route.request().postData()!);
        await route.fulfill({ contentType: 'application/xml', body: '<set/>' });
    });
    await button('Save').click();
    await dialog.getByRole('textbox').fill('Copy');
    await dialog.getByRole('textbox').press('Enter');
    await request;
    try {
        await page.getByRole('tab', { name: 'Summary', exact: true }).click();
        await page.getByRole('tab', { name: 'Source', exact: true }).click();
        await expect(picker).toBeDisabled();
    } finally { release(); }
    await expect(picker.locator('option')).toHaveText([...predefined, 'Copy']);
});

test('a sender sharing its entire property bean saves the owner’s connection template', async ({ page }) => {
    const sender = CASES.find(c => c.name === 'JMS Sender')!;
    const channel = makeChannel('shared', { destination: { transportName: sender.name, properties: sender.properties() } });
    const [independent] = channel.destinationConnectors.connector;
    independent.name = 'Independent sender';
    independent.properties.connectionFactoryClass = 'independent.factory';
    const owner = { ...structuredClone(independent), metaDataId: 2, name: 'Settings owner' };
    owner.properties.connectionFactoryClass = 'owner.factory';
    owner.properties.connectionProperties = {
        '@class': 'linked-hash-map', entry: { string: ['brokerURL', 'tcp://owner.example.test:61616'] }
    };
    channel.destinationConnectors.connector.push(owner, { ...owner, metaDataId: 3, name: 'Shared sender',
        properties: { '@class': sender.class, '@reference': '../../connector[2]/properties' } });
    channel.nextMetaDataId = 4;
    const writes: Request[] = [];
    const channelWrites: Request[] = [];
    const recordChannelWrite = (request: Request) => { channelWrites.push(request); return true; };
    await mockEngine(page, {
        'GET /channels/shared': fixtureXml('channel', channel),
        'PUT /channels/shared': recordChannelWrite,
        'POST /channels': recordChannelWrite,
        [`GET ${path}`]: '<linked-hash-map/>',
        [`PUT ${path}/*`]: (request: Request) => { writes.push(request); return '<set/>'; }
    });
    await page.goto('/channels/shared/edit');
    await page.getByRole('tab', { name: 'Destinations', exact: true }).click();
    await page.getByRole('row', { name: /Shared sender/ }).getByRole('cell', { name: sender.name, exact: true }).click();
    await expect(field(page)).toHaveValue('owner.factory');
    const picker = page.getByRole('combobox', { name: 'Connection Template' });
    await picker.locator('..').getByRole('button', { name: 'Save', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'Save Connection Template', exact: true });
    await dialog.getByRole('textbox').fill('Shared sender settings');
    await dialog.getByRole('textbox').press('Enter');
    await expect(picker).toHaveValue('Shared sender settings');

    expect(writes.map(nameOf)).toEqual(['Shared sender settings']);
    expect(new URL(writes[0].url()).pathname).toBe(`/api${path}/Shared%20sender%20settings`);
    expect(writes[0].headers()).toMatchObject({ accept: 'application/xml', 'content-type': 'application/xml' });
    const stored = await page.evaluate(xml => {
        const { documentElement: root } = new DOMParser().parseFromString(xml, 'application/xml');
        const map = root.querySelector(':scope > connectionProperties');
        return {
            bean: root.tagName,
            fields: Object.fromEntries([...root.children].filter(child => child !== map).map(child => [child.tagName, child.textContent])),
            mapClass: map?.getAttribute('class'),
            entries: [...(map?.children ?? [])].map(entry => ({
                tag: entry.tagName, values: [...entry.children].map(child => [child.tagName, child.textContent])
            }))
        };
    }, writes[0].postData()!);
    expect(stored).toEqual({
        bean, fields: {
            useJndi: 'false', jndiProviderUrl: '', jndiInitialContextFactory: '', jndiConnectionFactoryName: '',
            connectionFactoryClass: 'owner.factory'
        },
        mapClass: 'linked-hash-map',
        entries: [{ tag: 'entry', values: [['string', 'brokerURL'], ['string', 'tcp://owner.example.test:61616']] }]
    });
    expect(channelWrites).toHaveLength(0);
});
