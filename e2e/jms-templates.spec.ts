import type { Page, Request } from '@playwright/test';
import { test, expect } from './base.js';
import { fixtureXml, mockEngine } from './mock.js';
import { CASES, makeChannel } from './connector-fixtures.js';

const JMS = 'com.mirth.connect.connectors.jms.JmsConnectorProperties';
const templatesPath = '/connectors/jms/templates';
const storedPath = '/extensions/JMS/properties';
const predefined = ['— Select a template —', 'ActiveMQ', 'JBoss Messaging / MQ'];
const template = (factory: string, properties: string[][] = []) => ({
    useJndi: false, jndiProviderUrl: '', jndiInitialContextFactory: '', jndiConnectionFactoryName: '',
    connectionFactoryClass: factory,
    connectionProperties: {
        '@class': 'linked-hash-map',
        ...(properties.length ? { entry: properties.map(string => ({ string })) } : {})
    }
});
type Templates = Map<string, ReturnType<typeof template>>;
type Connector = 'JMS Listener' | 'JMS Sender';
const requestName = (req: Request) => decodeURIComponent(new URL(req.url()).pathname.split('/').pop()!);

function pause() {
    let release!: () => void;
    const waiting = new Promise<void>(resolve => { release = resolve; });
    return { waiting, release };
}

type FailedReply = { __status: number; body: { message: string } };
async function openPanel(page: Page, connector: Connector, templates: Templates, beforeReply?: (req: Request) => void | FailedReply | Promise<void | FailedReply>, initialProperties = {}) {
    const source = connector === 'JMS Listener';
    const id = 'jms-templates';
    const settings = (name: Connector) => ({
        transportName: name,
        properties: { ...CASES.find(c => c.name === name)!.properties(), ...(name === connector ? initialProperties : {}) }
    });
    const channel = makeChannel(id, { source: settings('JMS Listener'), destination: settings('JMS Sender') });
    const reply = async (req: Request, body: object) => (await beforeReply?.(req)) ?? body;
    const templateMap = () => ({ entry: Array.from(templates, ([name, value]) =>
        ({ string: name, [JMS]: { '@version': '4.7.0', ...value } })) });
    await mockEngine(page, {
        [`GET /channels/${id}`]: { channel },
        [`GET ${templatesPath}`]: (req: Request) => {
            expect(req.headers().accept).toContain('application/xml');
            return reply(req, { 'linked-hash-map': templateMap() });
        },
        [`GET ${storedPath}?propertyKeys=templates`]: (req: Request) => {
            expect(req.headers().accept).toContain('application/xml');
            return reply(req, { properties: { property: {
                '@name': 'templates', $: fixtureXml('linked-hash-map', templateMap())
            } } });
        },
        [`PUT ${templatesPath}/*`]: (req: Request) => {
            templates.set(requestName(req), req.postDataJSON()[JMS]);
            return reply(req, { set: { string: [...templates.keys()] } });
        },
        [`DELETE ${templatesPath}/*`]: (req: Request) => {
            templates.delete(requestName(req)); // The engine also succeeds for a missing name.
            return reply(req, { set: { string: [...templates.keys()] } });
        }
    });
    await page.goto(`/channels/${id}/edit`);
    await page.getByRole('tab', { name: source ? 'Source' : 'Destinations', exact: true }).click();
    if (!source) await page.getByRole('cell', { name: connector, exact: true }).first().click();
    return page.locator('select').filter({ has: page.locator('option', { hasText: 'Select a template' }) });
}

for (const connector of ['JMS Listener', 'JMS Sender'] as const) {
    test(`${connector} leaves a clean channel clean when a property rename is canceled or rejected`, async ({ page }) => {
        const initial = { connectionProperties: template('', [['brokerURL', 'tcp://example.invalid'], ['clientID', '1.00']]).connectionProperties };
        const templates: Templates = new Map();
        const picker = await openPanel(page, connector, templates, undefined, initial);
        const name = page.getByPlaceholder('Name', { exact: true }).first();
        const saveChannel = page.getByRole('button', { name: 'Save Changes', exact: true });
        await expect(name).toHaveValue('brokerURL');
        await expect(saveChannel).toHaveCount(0);
        await name.fill('changed');
        await expect(saveChannel).toHaveCount(0);
        await name.press('Escape');
        await expect(name).toHaveValue('brokerURL');
        await expect(saveChannel).toHaveCount(0);
        await name.fill('');
        await name.pressSequentially('CLIENTID');
        await name.press('Tab');
        await expect(name).toHaveValue('brokerURL');
        await expect(saveChannel).toHaveCount(0);

        await name.fill('newBroker');
        await name.press('Enter');
        await expect(saveChannel).toBeEnabled();
        await name.fill('broker');
        await picker.locator('..').getByRole('button', { name: 'Save', exact: true }).click();
        const dialog = page.getByRole('dialog', { name: 'Save Connection Template' });
        await dialog.getByRole('textbox').fill('Copy');
        await dialog.getByRole('button', { name: 'OK', exact: true }).click();
        await expect(picker).toHaveValue('Copy');
        expect(templates.get('Copy')?.connectionProperties.entry?.[0].string[0]).toBe('broker');
    });

    test(`${connector} keeps property names unique through template and channel saves`, async ({ page }) => {
        const entries = [['brokerURL', 'primary'], ['Legacy', 'upper'], ['legacy', 'lower'], ['property 1', 'existing'], ['', 'empty key']];
        const wire = (pairs: string[][]) => ({ '@class': 'linked-hash-map', entry: pairs.map(string => ({ string })) });
        const templates: Templates = new Map();
        const picker = await openPanel(page, connector, templates, undefined, {
            connectionProperties: wire([['brokerURL', 'superseded'], ...entries])
        });
        const table = page.locator('label.cform-label').filter({ hasText: /^Connection Properties:/ }).locator('xpath=following-sibling::div[1]');
        const names = table.getByPlaceholder('Name', { exact: true });
        const values = table.getByPlaceholder('Value', { exact: true });
        await table.getByRole('button', { name: 'Add', exact: true }).click();
        await expect(names.last()).toHaveValue('Property 2');
        for (const duplicate of ['brokerURL', 'BROKERurl', 'property 2', '']) {
            await names.last().fill(duplicate);
            await names.last().press('Enter');
            await expect(names.last()).toHaveValue('Property 2');
        }
        // Passing an existing name while typing a longer unique name must work.
        await names.last().fill('');
        await names.last().pressSequentially('brokerURL2');
        await values.last().fill('backup');
        await expect(names.last()).toHaveValue('brokerURL2');
        await names.first().fill('changed');
        await names.first().press('Escape');
        await expect(names.first()).toHaveValue('brokerURL');
        const expected = wire([...entries, ['brokerURL2', 'backup']]);

        const button = (name: string) => picker.locator('..').getByRole('button', { name, exact: true });
        const dialog = page.getByRole('dialog');
        await names.last().fill('LEGACY');
        await button('Save').click();
        await dialog.getByRole('textbox').fill('Copy');
        await dialog.getByRole('button', { name: 'OK', exact: true }).click();
        await expect(picker).toHaveValue('Copy');
        expect(templates.get('Copy')?.connectionProperties).toEqual(expected);
        await values.first().fill('interim');
        await button('Load').click();
        await dialog.getByRole('button', { name: 'Load', exact: true }).click();
        await expect(values.first()).toHaveValue('primary');
        await expect(names).toHaveCount(6);
        await values.first().fill('updated');
        const save = page.waitForRequest(req => req.method() === 'PUT' && new URL(req.url()).pathname === '/api/channels/jms-templates');
        await page.getByRole('button', { name: 'Save Changes', exact: true }).click();
        const channel = (await save).postDataJSON().channel;
        const dest = channel.destinationConnectors.connector;
        const edited = connector === 'JMS Listener' ? channel.sourceConnector : Array.isArray(dest) ? dest[0] : dest;
        expect(edited.properties.connectionProperties).toEqual(wire([['brokerURL', 'updated'], ...entries.slice(1), ['brokerURL2', 'backup']]));
    });

    test(`${connector} preserves exact template names, saved order and connection settings`, async ({ page }) => {
        const names = ['Broker', '7', '1', '1.0', 'null', '9007199254740993', 'true', 'entry', 'toString', '__proto__'];
        const templates: Templates = new Map(names.map(name => [name, template(`cf.${name}`)]));
        const pairs = [['clientID', '1.00'], ['brokerName', 'null'], ['1.0', '9007199254740993'], ['A&B', ' true ']];
        const broker = { ...template('cf.Broker', pairs), useJndi: true, jndiProviderUrl: 'null',
            jndiInitialContextFactory: '1.00', jndiConnectionFactoryName: '9007199254740993' };
        templates.set('Broker', broker);
        const sel = await openPanel(page, connector, templates);
        const options = sel.locator('option');
        const button = (name: string) => sel.locator('..').getByRole('button', { name, exact: true });
        const dialog = page.getByRole('dialog');
        const field = (key: string) => page.locator(`[data-fkey="${key}"]`).first();
        const load = async (name: string) => {
            await sel.selectOption(name);
            await button('Load').click();
            await dialog.getByRole('button', { name: 'Load', exact: true }).click();
        };
        await expect(options).toHaveText([...predefined, ...names]);
        await load('1');
        await expect(field('connectionFactoryClass')).toHaveValue('cf.1');
        await load('1.0');
        await expect(field('connectionFactoryClass')).toHaveValue('cf.1.0');
        await load('Broker');
        await expect(field('jndiProviderUrl')).toHaveValue('null');
        await expect(field('jndiInitialContextFactory')).toHaveValue('1.00');
        await expect(field('jndiConnectionFactoryName')).toHaveValue('9007199254740993');
        for (const [i, [name, value]] of pairs.entries()) {
            await expect(page.getByPlaceholder('Name', { exact: true }).nth(i)).toHaveValue(name);
            await expect(page.getByPlaceholder('Value', { exact: true }).nth(i)).toHaveValue(value);
        }

        const copy = 'Broker & copy';
        await button('Save').click();
        await dialog.getByRole('textbox').fill(copy);
        await dialog.getByRole('button', { name: 'OK', exact: true }).click();
        await expect(sel).toHaveValue(copy);
        expect(templates.get(copy)).toEqual(broker);
        await expect(options).toHaveText([...predefined, ...names, copy]);

        await sel.selectOption('1.0');
        await button('Delete').click();
        const deleted = page.waitForRequest(req => req.method() === 'DELETE');
        await dialog.getByRole('button', { name: 'Delete', exact: true }).click();
        expect(new URL((await deleted).url()).pathname).toBe(`/api${templatesPath}/1.0`);
        await expect(options).toHaveText([...predefined, ...names.filter(name => name !== '1.0'), copy]);
        await expect(sel).toHaveValue('null');
        await load('1');
        await expect(field('connectionFactoryClass')).toHaveValue('cf.1');
    });
}

for (const source of ['factory field', 'property map']) {
    test(`copying a JMS template preserves carriage returns from its ${source}`, async ({ page }) => {
        const factory = source === 'factory field' ? 'cf.\rExample\r\n1' : 'cf.Example';
        const pair = source === 'property map' ? ['broker\rname', 'a\r\n<&"b'] : ['broker', 'value'];
        const templates: Templates = new Map([['Original', template(factory, [pair])]]);
        const sel = await openPanel(page, 'JMS Sender', templates);
        const button = (name: string) => sel.locator('..').getByRole('button', { name, exact: true });
        const dialog = page.getByRole('dialog');
        await sel.selectOption('Original');
        await button('Load').click();
        await dialog.getByRole('button', { name: 'Load', exact: true }).click();
        const path = `/api${templatesPath}/Copy`;
        await page.route(url => url.pathname === path, route => {
            templates.set('Copy', template(factory, [pair]));
            return route.fulfill({ json: { set: { string: 'Copy' } } });
        });
        const put = page.waitForRequest(req => req.method() === 'PUT' && new URL(req.url()).pathname === path);
        await button('Save').click();
        await dialog.getByRole('textbox').fill('Copy');
        await dialog.getByRole('button', { name: 'OK', exact: true }).click();
        const req = await put;
        expect(req.headers()['content-type']).toContain('application/xml');
        const saved = await page.evaluate(xml => {
            const root = new DOMParser().parseFromString(xml, 'application/xml').documentElement;
            return [root.tagName, root.querySelector('connectionFactoryClass')?.textContent,
                ...Array.from(root.querySelectorAll('connectionProperties > entry > string'), field => field.textContent)];
        }, req.postData()!);
        expect(saved).toEqual([JMS, factory, ...pair]);
        await expect(sel).toHaveValue('Copy');
    });
}

test('template Save copies imported properties into a LinkedHashMap in displayed order', async ({ page }) => {
    const templates: Templates = new Map();
    const sel = await openPanel(page, 'JMS Listener', templates, undefined, {
        connectionProperties: { '@class': 'tree-map', entry: [{ string: ['broker', 'first'] }] }
    });
    const table = page.locator('label.cform-label').filter({ hasText: /^Connection Properties:/ }).locator('xpath=following-sibling::div[1]');
    await table.getByRole('button', { name: 'Add', exact: true }).click();
    await table.getByPlaceholder('Name', { exact: true }).last().fill('aaa');
    await table.getByPlaceholder('Value', { exact: true }).last().fill('second');
    await sel.locator('..').getByRole('button', { name: 'Save', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'Save Connection Template' });
    await dialog.getByRole('textbox').fill('Copy');
    await dialog.getByRole('button', { name: 'OK', exact: true }).click();
    await expect(sel).toHaveValue('Copy');
    expect(templates.get('Copy')?.connectionProperties).toEqual(template('', [
        ['broker', 'first'], ['aaa', 'second']
    ]).connectionProperties);
});

test('deleting the last saved template selects the last predefined template', async ({ page }) => {
    const templates: Templates = new Map([['only_one', template('cf.only_one')]]);
    const sel = await openPanel(page, 'JMS Listener', templates);
    await expect(sel.locator('option')).toHaveText([...predefined, 'only_one']);
    await sel.selectOption('only_one');
    await sel.locator('..').getByRole('button', { name: 'Load', exact: true }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'Load', exact: true }).click();
    await expect(page.locator('[data-fkey="connectionFactoryClass"]').first()).toHaveValue('cf.only_one');
    await sel.selectOption('only_one');
    await sel.locator('..').getByRole('button', { name: 'Delete', exact: true }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'Delete', exact: true }).click();
    await expect(sel.locator('option')).toHaveText(predefined);
    await expect(sel).toHaveValue('JBoss Messaging / MQ');
    await expect(sel.locator('..').getByRole('button', { name: 'Delete', exact: true })).toBeDisabled();
    expect(templates.size).toBe(0);
});

test('Load and Save confirm before they replace connection settings or a saved template', async ({ page }) => {
    const templates: Templates = new Map([['Broker', template('cf.broker')]]);
    const sel = await openPanel(page, 'JMS Listener', templates);
    const dialog = page.getByRole('dialog');
    const button = (name: string) => sel.locator('..').getByRole('button', { name, exact: true });
    const field = page.locator('[data-fkey="connectionFactoryClass"]').first();
    const puts: string[] = [];
    page.on('request', req => { if (req.method() === 'PUT') puts.push(requestName(req)); });

    await sel.selectOption('ActiveMQ');
    await button('Load').click();
    await expect(dialog).toContainText('Overwrite the current connection settings with the template "ActiveMQ"?');
    await dialog.getByRole('button', { name: 'Cancel', exact: true }).click();
    await expect(dialog).toHaveCount(0);
    await expect(field).toHaveValue('org.example.CF');
    await sel.selectOption('Broker');
    await button('Load').click();
    await dialog.getByRole('button', { name: 'Load', exact: true }).click();
    await expect(field).toHaveValue('cf.broker');

    await field.fill('changed.Factory');
    for (const [submit, choice] of [['OK', 'Cancel'], ['Enter', 'Overwrite']]) {
        await button('Save').click();
        await expect(dialog.getByRole('textbox')).toHaveValue('Broker');
        if (submit === 'Enter') await dialog.getByRole('textbox').press('Enter');
        else await dialog.getByRole('button', { name: submit, exact: true }).click();
        await expect(dialog).toContainText('Overwrite the existing template "Broker"?');
        await dialog.getByRole('button', { name: choice, exact: true }).click();
    }
    await expect.poll(() => templates.get('Broker')?.connectionFactoryClass).toBe('changed.Factory');
    expect(puts).toEqual(['Broker']);

    await button('Save').click();
    await dialog.getByRole('textbox').fill('Fresh');
    await dialog.getByRole('button', { name: 'OK', exact: true }).click();
    await expect(sel).toHaveValue('Fresh');
    expect(puts).toEqual(['Broker', 'Fresh']);
});

for (const action of ['Load', 'Delete'] as const) {
    test(`${action} uses the confirmed name when a pending Save selects another template`, async ({ page }) => {
        const templates: Templates = new Map([['Retired', template('cf.retired')]]);
        const put = pause();
        const sel = await openPanel(page, 'JMS Sender', templates, req => {
            if (req.method() === 'PUT') return put.waiting;
        });
        await sel.selectOption('Retired');
        const dialog = page.getByRole('dialog');
        const button = (name: string) => sel.locator('..').getByRole('button', { name, exact: true });
        try {
            await button('Save').click();
            await dialog.getByRole('textbox').fill('Replacement');
            await dialog.getByRole('button', { name: 'OK', exact: true }).click();
            await expect.poll(() => templates.has('Replacement')).toBe(true);
            await button(action).click();
            await expect(dialog).toContainText('"Retired"');
            put.release();
            await expect(sel).toHaveValue('Replacement');
            await dialog.getByRole('button', { name: action, exact: true }).click();
            if (action === 'Load') await expect(page.locator('[data-fkey="connectionFactoryClass"]').first()).toHaveValue('cf.retired');
            else await expect(sel.locator('option')).toHaveText([...predefined, 'Replacement']);
            await expect(sel).toHaveValue('Replacement');
            expect([...templates.keys()]).toEqual(action === 'Load' ? ['Retired', 'Replacement'] : ['Replacement']);
        } finally { put.release(); }
    });
}

for (const method of ['DELETE', 'PUT'] as const) {
    test(`a pending ${method} prevents Load and Delete for that name and preserves access to other templates`, async ({ page }) => {
        const templates: Templates = new Map([['Broker', template('cf.old')], ['Other', template('cf.other')]]);
        const held = pause(), received = pause();
        const mutations: string[] = [];
        const sel = await openPanel(page, 'JMS Sender', templates, req => {
            if (req.method() !== 'GET') mutations.push(req.method());
            if (req.method() === method) { received.release(); return held.waiting; }
        });
        const button = (name: string) => sel.locator('..').getByRole('button', { name, exact: true });
        const choose = (name: string) => page.getByRole('dialog').getByRole('button', { name, exact: true }).click();
        const field = page.locator('[data-fkey="connectionFactoryClass"]').first();
        await sel.selectOption('Broker');
        try {
            if (method === 'PUT') {
                await field.fill('cf.new');
                await button('Save').click();
                await choose('OK');
                await choose('Overwrite');
            } else {
                await button('Delete').click();
                await choose('Delete');
            }
            await received.waiting;
            await expect(button('Load')).toBeDisabled();
            await expect(button('Delete')).toBeDisabled();
            await sel.selectOption('Other');
            await button('Load').click();
            await choose('Load');
            await expect(field).toHaveValue('cf.other');
            await sel.selectOption('Broker');
            await expect(button('Load')).toBeDisabled();
            if (method === 'DELETE') templates.set('Broker', template('cf.recreated'));
        } finally { held.release(); }
        if (method === 'DELETE') {
            expect(templates.get('Broker')?.connectionFactoryClass).toBe('cf.recreated');
            const error = page.getByRole('dialog', { name: 'Error', exact: true });
            await expect(error).toContainText('The engine still lists template "Broker" after Delete.');
            await error.getByRole('button', { name: 'Close', exact: true }).last().click();
            await expect(sel).toHaveValue('Broker');
            await expect(button('Load')).toBeDisabled();
            await button('Retry template list').click();
            await button('Load').click();
            await choose('Load');
            await expect(field).toHaveValue('cf.recreated');
        } else {
            await button('Load').click();
            await choose('Load');
            await expect(field).toHaveValue('cf.new');
        }
        await expect(button('Save')).toBeEnabled();
        expect(mutations).toEqual([method]);
    });
}

test('Save verifies an unknown name after a cold failure or another editor creates it', async ({ page }) => {
    const templates: Templates = new Map([['Existing', template('cf.original')]]);
    const failure = { __status: 503, body: { message: 'List unavailable' } };
    let unavailable = true;
    const puts: string[] = [];
    const sel = await openPanel(page, 'JMS Listener', templates, req => {
        if (req.method() === 'GET' && unavailable) return failure;
        if (req.method() === 'PUT') puts.push(requestName(req));
    });
    const dialog = page.getByRole('dialog');
    const dismissError = async (message: string) => {
        await expect(dialog).toContainText(message);
        await dialog.getByRole('button', { name: 'Close', exact: true }).last().click();
    };
    const saveAs = async (name: string) => {
        await sel.locator('..').getByRole('button', { name: 'Save', exact: true }).click();
        await dialog.getByRole('textbox').fill(name);
        await dialog.getByRole('button', { name: 'OK', exact: true }).click();
    };
    await dismissError('List unavailable');
    await saveAs('Existing');
    await dismissError('List unavailable');
    unavailable = false;
    // A successful HTTP response with the wrong envelope cannot establish absence.
    await page.route('**/api' + templatesPath, route => route.fulfill({ contentType: 'application/xml', body: '<list/>' }), { times: 1 });
    await saveAs('Existing');
    await dismissError('invalid template map');
    await saveAs('Existing');
    await expect(dialog).toContainText('Overwrite the existing template "Existing"?');
    await dialog.getByRole('button', { name: 'Cancel' }).click();
    templates.set('Created after entry', template('cf.external'));
    await saveAs('Created after entry');
    await expect(dialog).toContainText('Overwrite the existing template "Created after entry"?');
    await dialog.getByRole('button', { name: 'Cancel' }).click();
    expect(puts).toEqual([]);
    expect(templates.get('Existing')?.connectionFactoryClass).toBe('cf.original');
    expect(templates.get('Created after entry')?.connectionFactoryClass).toBe('cf.external');
});

test('a list failure after leaving the panel does not open a dialog over Summary', async ({ page }) => {
    const held = pause(), received = pause();
    let reads = 0;
    const sel = await openPanel(page, 'JMS Listener', new Map([['Broker', template('cf.broker')]]), async req => {
        if (req.method() === 'GET' && ++reads === 1) {
            received.release(); await held.waiting;
            return { __status: 503, body: { message: 'Old panel read failed' } };
        }
    });
    try {
        await received.waiting;
        await page.getByRole('tab', { name: 'Summary' }).click();
        await expect(sel).toHaveCount(0);
    } finally { held.release(); }
    await page.getByRole('tab', { name: 'Source' }).click();
    await expect(sel.locator('option')).toHaveText([...predefined, 'Broker']);
    await expect(page.getByRole('dialog')).toHaveCount(0);
});

test('a lost Delete acknowledgement and failed refresh keep that name unavailable until retry', async ({ page }) => {
    const templates: Templates = new Map([['Broker', template('cf.old')], ['Other', template('cf.other')]]);
    let listDown = false;
    let deletes = 0;
    const sel = await openPanel(page, 'JMS Listener', templates, req => {
        if (req.method() === 'DELETE') {
            deletes++; listDown = true;
            return { __status: 502, body: { message: 'Delete response lost' } };
        }
        if (req.method() === 'GET' && listDown) return { __status: 503, body: { message: 'Engine unavailable' } };
    });
    const button = (name: string) => sel.locator('..').getByRole('button', { name, exact: true });
    const dialog = page.getByRole('dialog');
    await sel.selectOption('Broker');
    await button('Delete').click();
    await dialog.getByRole('button', { name: 'Delete', exact: true }).click();
    await expect(dialog).toContainText('Delete response lost');
    await dialog.getByRole('button', { name: 'Close', exact: true }).last().click();
    await expect(button('Retry template list')).toBeEnabled();
    await expect(button('Load')).toBeDisabled();
    await expect(button('Delete')).toBeDisabled();
    await sel.selectOption('Other');
    await expect(button('Load')).toBeEnabled();
    listDown = false;
    templates.set('Broker', template('cf.recreated'));
    await button('Retry template list').click();
    await expect(button('Retry template list')).toHaveCount(0);
    await sel.selectOption('Broker');
    await button('Load').click();
    await dialog.getByRole('button', { name: 'Load', exact: true }).click();
    await expect(page.locator('[data-fkey="connectionFactoryClass"]').first()).toHaveValue('cf.recreated');
    expect(deletes).toBe(1);
});

test('Save waits for the list and checks names fetched on connector entry', async ({ page }) => {
    const templates: Templates = new Map([['Broker', template('cf.broker')]]);
    const first = pause();
    const sel = await openPanel(page, 'JMS Listener', templates, req => {
        if (req.method() === 'GET') return first.waiting;
    });
    const save = sel.locator('..').getByRole('button', { name: 'Save', exact: true });
    try { await expect(save).toBeDisabled(); } finally { first.release(); }
    await expect(save).toBeEnabled();
    templates.set('Other editor', template('cf.external'));
    await page.getByRole('tab', { name: 'Destinations', exact: true }).click();
    await page.getByRole('cell', { name: 'JMS Sender', exact: true }).first().click();
    await expect(sel.locator('option')).toHaveText([...predefined, 'Broker', 'Other editor']);
    await save.click();
    const dialog = page.getByRole('dialog');
    await dialog.getByRole('textbox').fill('Other editor');
    await dialog.getByRole('button', { name: 'OK', exact: true }).click();
    await expect(dialog).toContainText('Overwrite the existing template "Other editor"?');
    await dialog.getByRole('button', { name: 'Cancel', exact: true }).click();
    expect(templates.get('Other editor')?.connectionFactoryClass).toBe('cf.external');

    await page.route('**/api' + templatesPath, route => route.fulfill({ status: 503, body: 'List unavailable' }), { times: 1 });
    await page.getByRole('tab', { name: 'Source', exact: true }).click();
    await expect(dialog).toContainText('List unavailable');
    await dialog.getByRole('button', { name: 'Close', exact: true }).last().click();
    await expect(sel.locator('option')).toHaveText([...predefined, 'Broker', 'Other editor']);
});

test('verified writes update the visible control across field edits using the persisted list', async ({ page }) => {
    const templates: Templates = new Map([['Broker', template('cf.broker')]]);
    const put = pause(), del = pause(), verify = pause(), verifying = pause();
    const operations: string[] = [];
    const sel = await openPanel(page, 'JMS Listener', templates, req => {
        const storedRead = new URL(req.url()).pathname.endsWith(storedPath);
        operations.push(storedRead ? 'VERIFY' : req.method());
        if (req.method() === 'PUT') return put.waiting;
        if (req.method() === 'DELETE') return del.waiting;
        if (storedRead) { verifying.release(); return verify.waiting; }
    });
    const button = (name: string) => sel.locator('..').getByRole('button', { name, exact: true });
    const dialog = page.getByRole('dialog');
    const field = page.locator('[data-fkey="connectionFactoryClass"]').first();
    const factory = await field.inputValue();
    try {
        await button('Save').click();
        await dialog.getByRole('textbox').fill('Copy');
        await dialog.getByRole('button', { name: 'OK', exact: true }).click();
        await expect.poll(() => templates.has('Copy')).toBe(true);
        await expect(button('Save')).toBeDisabled();
        await field.fill('changed.during.save');
        put.release();
        await verifying.waiting;
        await expect(button('Save')).toBeDisabled();
        await expect(sel.locator('option')).toHaveText([...predefined, 'Broker']);
        await expect(page.getByText('Connection template saved', { exact: true })).toHaveCount(0);
        verify.release();
        await expect(sel).toHaveValue('Copy');
        await button('Load').click();
        await dialog.getByRole('button', { name: 'Load', exact: true }).click();
        await expect(field).toHaveValue(factory);

        await button('Delete').click();
        await dialog.getByRole('button', { name: 'Delete', exact: true }).click();
        await expect.poll(() => templates.has('Copy')).toBe(false);
        await field.fill('changed.during.delete');
        del.release();
        await expect(sel.locator('option')).toHaveText([...predefined, 'Broker']);
        await expect(sel).toHaveValue('Broker');
        expect(operations).toEqual(['GET', 'GET', 'PUT', 'VERIFY', 'DELETE', 'VERIFY']);
    } finally { put.release(); del.release(); verify.release(); }
});

test('Delete selects a saved template added by another editor after the panel opened', async ({ page }) => {
    const templates: Templates = new Map([['Broker', template('cf.broker')]]);
    const sel = await openPanel(page, 'JMS Listener', templates);
    await sel.selectOption('Broker');
    templates.set('Other editor', template('cf.external'));
    const button = (name: string) => sel.locator('..').getByRole('button', { name, exact: true });
    const dialog = page.getByRole('dialog');
    await button('Delete').click();
    await dialog.getByRole('button', { name: 'Delete', exact: true }).click();
    await expect(sel.locator('option')).toHaveText([...predefined, 'Other editor']);
    await expect(sel).toHaveValue('Other editor');
    await button('Load').click();
    await dialog.getByRole('button', { name: 'Load', exact: true }).click();
    await expect(page.locator('[data-fkey="connectionFactoryClass"]').first()).toHaveValue('cf.external');
});

test('Save only reports success when the engine returns the submitted connection properties', async ({ page }) => {
    const broker = template('org.example.CF', [['clientID', 'old']]);
    const templates: Templates = new Map([['Broker', broker]]);
    let writes = 0;
    const sel = await openPanel(page, 'JMS Listener', templates, req => {
        if (req.method() === 'PUT') {
            writes++;
            templates.set('Broker', broker);
        }
    });
    const button = (name: string) => sel.locator('..').getByRole('button', { name, exact: true });
    const dialog = page.getByRole('dialog');
    await sel.selectOption('Broker');
    await button('Load').click();
    await dialog.getByRole('button', { name: 'Load', exact: true }).click();
    await page.getByPlaceholder('Value', { exact: true }).fill('new');
    await button('Save').click();
    await dialog.getByRole('button', { name: 'OK', exact: true }).click();
    await dialog.getByRole('button', { name: 'Overwrite', exact: true }).click();
    await expect(dialog).toContainText('The engine returned different settings for template "Broker" after Save.');
    await expect(page.getByText('Connection template saved', { exact: true })).toHaveCount(0);
    await dialog.getByRole('button', { name: 'Close', exact: true }).last().click();
    await expect(button('Load')).toBeDisabled();
    await button('Retry template list').click();
    await button('Load').click();
    await dialog.getByRole('button', { name: 'Load', exact: true }).click();
    await expect(page.getByPlaceholder('Value', { exact: true })).toHaveValue('old');
    expect(writes).toBe(1);
});

test('a missing stored list after Save leaves the last good list and retries only the read', async ({ page }) => {
    const templates: Templates = new Map([['Broker', template('cf.broker')]]);
    let writes = 0;
    const sel = await openPanel(page, 'JMS Sender', templates, req => {
        if (req.method() === 'PUT') writes++;
    });
    await page.route(url => url.pathname.endsWith(storedPath), route =>
        route.fulfill({ contentType: 'application/xml', body: '<properties/>' }), { times: 1 });
    const button = (name: string) => sel.locator('..').getByRole('button', { name, exact: true });
    const dialog = page.getByRole('dialog');
    await sel.selectOption('Broker');
    await button('Save').click();
    await dialog.getByRole('textbox').fill('Copy');
    await dialog.getByRole('button', { name: 'OK', exact: true }).click();
    await expect(dialog).toContainText('The engine did not return its saved JMS template list.');
    await expect(page.getByText('Connection template saved', { exact: true })).toHaveCount(0);
    await dialog.getByRole('button', { name: 'Close', exact: true }).last().click();
    await expect(sel.locator('option')).toHaveText([...predefined, 'Broker']);
    await expect(sel).toHaveValue('Broker');
    await expect(button('Load')).toBeEnabled();
    await button('Retry template list').click();
    await expect(sel.locator('option')).toHaveText([...predefined, 'Broker', 'Copy']);
    await expect(button('Retry template list')).toHaveCount(0);
    expect(writes).toBe(1);
});

test('reserved JMS names reopen an empty name prompt and preserve Swing name whitespace', async ({ page }) => {
    const templates: Templates = new Map([['Broker', template('cf.Broker')]]);
    const sel = await openPanel(page, 'JMS Listener', templates);
    const save = sel.locator('..').getByRole('button', { name: 'Save', exact: true });
    const prompt = page.getByRole('dialog', { name: 'Save Connection Template', exact: true });
    const textbox = prompt.getByRole('textbox');
    const warning = page.getByRole('dialog', { name: 'Warning', exact: true });
    await sel.selectOption('Broker');
    await save.click();
    await expect(textbox).toHaveValue('Broker');
    for (const reserved of ['ActiveMQ', 'JBoss Messaging / MQ']) {
        await textbox.fill(' ' + reserved + ' ');
        await textbox.press('Enter');
        await expect(warning).toContainText('"' + reserved + '" is a reserved template');
        await page.keyboard.press('Escape');
        await expect(textbox).toHaveValue('');
        await expect(textbox).toBeFocused();
        expect([...templates.keys()]).toEqual(['Broker']);
    }
    const name = '\u00a0Broker\u00a0';
    await page.keyboard.insertText(' ' + name + ' ');
    await page.keyboard.press('Enter');
    await expect(sel).toHaveValue(name);
    expect([...templates.keys()]).toEqual(['Broker', name]);

    await save.click();
    await textbox.fill('ActiveMQ');
    await textbox.press('Enter');
    await warning.getByRole('button', { name: 'OK', exact: true }).click();
    await prompt.getByRole('button', { name: 'Cancel', exact: true }).click();
    await expect(prompt).toHaveCount(0);
    await expect(sel).toHaveValue(name);
    expect([...templates.keys()]).toEqual(['Broker', name]);
});

for (const operation of ['GET', 'PUT', 'DELETE', 'verification']) {
    test(`session expiry during template ${operation} leaves sign-in accessible`, async ({ page }) => {
        const templates: Templates = new Map([['Broker', template('cf.original')]]);
        const sel = await openPanel(page, 'JMS Listener', templates);
        await expect(sel.locator('option')).toHaveText([...predefined, 'Broker']);
        let refusals = 0;
        const method = operation === 'verification' ? 'GET' : operation;
        const path = operation === 'verification' ? storedPath : templatesPath;
        await page.route('**/api' + path + '**', route => {
            if (route.request().method() !== method) return route.fallback();
            refusals++;
            return route.fulfill({ status: 401 });
        });
        const dialog = page.getByRole('dialog');
        if (method === 'DELETE') {
            await sel.selectOption('Broker');
            await sel.locator('..').getByRole('button', { name: 'Delete', exact: true }).click();
            await dialog.getByRole('button', { name: 'Delete', exact: true }).click();
        } else {
            await sel.locator('..').getByRole('button', { name: 'Save', exact: true }).click();
            await dialog.getByRole('textbox').fill('New template');
            await dialog.getByRole('button', { name: 'OK', exact: true }).click();
        }
        await expect(page.getByRole('button', { name: 'Sign in', exact: true })).toBeVisible();
        await expect(page.getByText('Your session expired', { exact: false })).toBeVisible();
        await expect(dialog).toHaveCount(0);
        await expect(page.getByText('Connection template saved', { exact: true })).toHaveCount(0);
        expect(refusals).toBe(1);
        expect([...templates.keys()]).toEqual(operation === 'verification' ? ['Broker', 'New template'] : ['Broker']);
    });
}

test('a failed template write remains visible after moving to Summary in the same session', async ({ page }) => {
    const received = pause(), held = pause();
    const sel = await openPanel(page, 'JMS Listener', new Map([['Broker', template('cf.original')]]), async req => {
        if (req.method() === 'DELETE') {
            received.release();
            await held.waiting;
            return { __status: 502, body: { message: 'Delete response lost' } };
        }
    });
    const dialog = page.getByRole('dialog');
    try {
        await sel.selectOption('Broker');
        await sel.locator('..').getByRole('button', { name: 'Delete', exact: true }).click();
        await dialog.getByRole('button', { name: 'Delete', exact: true }).click();
        await received.waiting;
        await page.getByRole('tab', { name: 'Summary' }).click();
        await expect(sel).toHaveCount(0);
    } finally { held.release(); }
    await expect(dialog).toContainText('Delete response lost');
    await dialog.getByRole('button', { name: 'Close', exact: true }).last().click();
    await expect(page.getByRole('tab', { name: 'Summary' })).toHaveAttribute('aria-selected', 'true');
});
