import type { Page, Request } from '@playwright/test';
import { test, expect } from './base.js';
import { fixtureXml, mockEngine } from './mock.js';
import { CASES, makeChannel } from './connector-fixtures.js';

const JMS = 'com.mirth.connect.connectors.jms.JmsConnectorProperties';
const templatesPath = '/connectors/jms/templates';
const predefined = ['— Select a template —', 'ActiveMQ', 'JBoss Messaging / MQ'];
const template = (factory: string, properties: string[][] = [], fields = {}) => fixtureXml(JMS, {
    useJndi: false, jndiProviderUrl: '', jndiInitialContextFactory: '', jndiConnectionFactoryName: '',
    connectionFactoryClass: factory,
    connectionProperties: {
        '@class': 'linked-hash-map',
        ...(properties.length ? { entry: properties.map(string => ({ string })) } : {})
    }, ...fields
});
type Templates = Map<string, string>;
type Connector = 'JMS Listener' | 'JMS Sender';
const requestName = (req: Request) => decodeURIComponent(new URL(req.url()).pathname.split('/').pop()!);

async function openPanel(page: Page, connector: Connector, templates: Templates) {
    const c = CASES.find(x => x.name === connector)!;
    const source = c.mode === 'SOURCE';
    const id = 'jms-templates';
    const channel = makeChannel(id, { [source ? 'source' : 'destination']: { transportName: connector, properties: c.properties() } });
    await mockEngine(page, {
        [`GET /channels/${id}`]: { channel },
        [`GET ${templatesPath}`]: (req: Request) => {
            expect(req.headers().accept).toContain('application/xml');
            return '<linked-hash-map>' + Array.from(templates, ([name, xml]) =>
                `<entry>${fixtureXml('string', name)}${xml}</entry>`).join('') + '</linked-hash-map>';
        },
        [`PUT ${templatesPath}/*`]: (req: Request) => {
            expect(req.headers()['content-type']).toBe('application/xml');
            templates.set(requestName(req), req.postData()!);
            return { set: { string: [...templates.keys()] } };
        },
        [`DELETE ${templatesPath}/*`]: (req: Request) => {
            templates.delete(requestName(req)); // The engine also succeeds for a missing name.
            return { set: { string: [...templates.keys()] } };
        }
    });
    await page.goto(`/channels/${id}/edit`);
    await page.getByRole('tab', { name: source ? 'Source' : 'Destinations', exact: true }).click();
    if (!source) await page.getByRole('cell', { name: connector, exact: true }).first().click();
    return page.locator('select').filter({ has: page.locator('option', { hasText: 'Select a template' }) });
}

for (const connector of ['JMS Listener', 'JMS Sender'] as const) {
    test(`${connector} preserves exact template names, saved order and connection settings`, async ({ page }) => {
        const names = ['Broker', '7', '1', '1.0', 'null', '9007199254740993', 'true', 'entry', 'toString', '__proto__'];
        const templates: Templates = new Map(names.map(name => [name, template(`cf.${name}`)]));
        const pairs = [['clientID', '1.00'], ['brokerName', 'null'], ['1.0', '9007199254740993'], ['A&B', ' true ']];
        const broker = template('cf.Broker', pairs, { useJndi: true, jndiProviderUrl: 'null',
            jndiInitialContextFactory: '1.00', jndiConnectionFactoryName: '9007199254740993' });
        templates.set('Broker', broker);
        const sel = await openPanel(page, connector, templates);
        const options = sel.locator('option');
        const button = (name: string) => sel.locator('..').getByRole('button', { name, exact: true });
        const dialog = page.getByRole('dialog');
        const field = (key: string) => page.locator(`[data-fkey="${key}"]`).first();
        const load = async (name: string) => {
            await sel.selectOption(name);
            await button('Load').click();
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
        await load('1');
        await expect(field('connectionFactoryClass')).toHaveValue('cf.1');
    });
}

test('deleting the last saved template refreshes the dropdown to the predefined templates', async ({ page }) => {
    const templates: Templates = new Map([['only_one', template('cf.only_one')]]);
    const sel = await openPanel(page, 'JMS Listener', templates);
    await expect(sel.locator('option')).toHaveText([...predefined, 'only_one']);
    await sel.selectOption('only_one');
    await sel.locator('..').getByRole('button', { name: 'Load', exact: true }).click();
    await expect(page.locator('[data-fkey="connectionFactoryClass"]').first()).toHaveValue('cf.only_one');
    await sel.selectOption('only_one');
    await sel.locator('..').getByRole('button', { name: 'Delete', exact: true }).click();
    const refreshed = page.waitForResponse(res => res.request().method() === 'GET' && new URL(res.url()).pathname === `/api${templatesPath}`);
    await page.getByRole('dialog').getByRole('button', { name: 'Delete', exact: true }).click();
    await refreshed;
    await expect(sel.locator('option')).toHaveText(predefined);
    expect(templates.size).toBe(0);
});

test('Delete uses the confirmed name when a pending Save selects another template', async ({ page }) => {
    const templates: Templates = new Map([['Retired', template('cf.retired')]]);
    const sel = await openPanel(page, 'JMS Sender', templates);
    await sel.selectOption('Retired');
    const dialog = page.getByRole('dialog');
    const button = (name: string) => sel.locator('..').getByRole('button', { name, exact: true });
    let release!: () => void;
    const pending = new Promise<void>(resolve => { release = resolve; });
    await page.route(url => url.pathname === '/api' + templatesPath, async route => {
        await pending;
        await route.fallback();
    }, { times: 1 });
    try {
        await button('Save').click();
        await dialog.getByRole('textbox').fill('Replacement');
        const refresh = page.waitForRequest(req => new URL(req.url()).pathname === '/api' + templatesPath);
        await dialog.getByRole('button', { name: 'OK', exact: true }).click();
        await refresh;
        await button('Delete').click();
        await expect(dialog).toContainText('"Retired"');
        release();
        await expect(sel).toHaveValue('Replacement');
        await dialog.getByRole('button', { name: 'Delete', exact: true }).click();
        await expect(sel.locator('option')).toHaveText([...predefined, 'Replacement']);
        await expect(sel).toHaveValue('Replacement');
        expect([...templates.keys()]).toEqual(['Replacement']);
    } finally { release(); }
});

test('a template copy preserves CR and CRLF in JNDI fields and property pairs', async ({ page }) => {
    const key = 'client\rID', value = 'alpha\r\n<&"bravo';
    const templates: Templates = new Map([['Original', template('cf', [[key, value]], { jndiProviderUrl: 'a\rb' })]]);
    const sel = await openPanel(page, 'JMS Listener', templates);
    await sel.selectOption('Original');
    await sel.locator('..').getByRole('button', { name: 'Load', exact: true }).click();
    await sel.locator('..').getByRole('button', { name: 'Save', exact: true }).click();
    const dialog = page.getByRole('dialog');
    await dialog.getByRole('textbox').fill('Copy');
    await dialog.getByRole('button', { name: 'OK', exact: true }).click();
    await expect(sel).toHaveValue('Copy');
    const copied = await page.evaluate(xml => {
        const root = new DOMParser().parseFromString(xml, 'application/xml').documentElement;
        return [root.tagName, root.querySelector('jndiProviderUrl')?.textContent,
            ...Array.from(root.querySelectorAll('connectionProperties > entry > string'), el => el.textContent)];
    }, templates.get('Copy')!);
    expect(copied).toEqual([JMS, 'a\rb', key, value]);
});

for (const connector of ['JMS Listener', 'JMS Sender'] as const) {
    test(`${connector} keeps exact connection strings when a channel is reopened and edited`, async ({ page }) => {
        const source = connector === 'JMS Listener';
        const id = 'jms-text';
        const c = CASES.find(x => x.name === connector)!;
        const channel = makeChannel(id, { [source ? 'source' : 'destination']: { transportName: connector, properties: c.properties() } });
        const props = (model: any) => (source ? model.sourceConnector : model.destinationConnectors.connector[0]).properties;
        const p = props(channel);
        const exact = [['clientID', '1.00'], ['1', 'null'], ['1.0', '9007199254740993']];
        p.connectionProperties.entry = exact.map(string => ({ string }));
        Object.assign(p, { jndiProviderUrl: 'null', jndiInitialContextFactory: '1e3', jndiConnectionFactoryName: '1.0' });
        const json = structuredClone(channel);
        Object.assign(props(json), { jndiProviderUrl: null, jndiInitialContextFactory: 1000, jndiConnectionFactoryName: 1 });
        props(json).connectionProperties.entry = [{ string: ['clientID', 1] }, { string: [1, null] }, { string: [1, 9007199254740992] }];
        let written: any;
        await mockEngine(page, {
            [`GET /channels/${id}`]: (req: Request) => ({ channel: req.headers().accept === 'application/xml' ? channel : json }),
            [`PUT /channels/${id}`]: (req: Request) => { written = props(req.postDataJSON().channel); return true; },
        });
        await page.goto(`/channels/${id}/edit`);
        await page.getByRole('tab', { name: source ? 'Source' : 'Destinations', exact: true }).click();
        if (!source) await page.getByRole('cell', { name: connector, exact: true }).first().click();
        await expect(page.getByPlaceholder('Value', { exact: true }).first()).toHaveValue('1.00');
        await page.locator('[data-fkey="destinationName"]').first().fill('queue.updated');
        await page.getByRole('button', { name: 'Save Changes', exact: true }).click();
        await expect.poll(() => written).toEqual({ ...p, destinationName: 'queue.updated' });
    });
}

test('listed JMS channels match XML by ID and preserve carriage returns on create and update', async ({ page }) => {
    const c = CASES.find(x => x.name === 'JMS Listener')!;
    const ids = ['jms-a', 'jms-b'];
    const exact = ids.map((id, index) => {
        const properties = {
            ...c.properties(), jndiConnectionFactoryName: index ? '1e0' : '1.0',
            connectionProperties: { '@class': 'linked-hash-map', entry: { string: ['client\rID', `${id}\r\nvalue`] } }
        };
        return makeChannel(id, { source: { transportName: c.name, properties } });
    });
    const wire = structuredClone(exact);
    for (const channel of wire) channel.sourceConnector.properties.jndiConnectionFactoryName = 1;
    let stale = false;
    const writes: string[] = [];
    const write = (req: Request) => {
        expect(req.headers()['content-type']).toBe('application/xml');
        writes.push(req.postData()!);
        return true;
    };
    await mockEngine(page, {
        'GET /channels?channelId=jms-a&channelId=jms-b': (req: Request) => {
            if (req.headers().accept !== 'application/xml') return { list: { channel: wire } };
            const channels = structuredClone(exact).reverse();
            if (stale) channels[0].revision++;
            return { list: { channel: channels } };
        },
        'POST /channels': write, 'PUT /channels/jms-b': write,
    });
    await page.goto('/');
    const save = () => page.evaluate(async ids => {
        const { channels } = await import(String('/core/api.js'));
        const [a, b] = await channels.list(ids);
        await channels.create(a);
        await channels.update(b.id, b);
    }, ids);
    stale = true;
    await expect(save()).rejects.toThrow(/Channel changed/);
    expect(writes).toHaveLength(0);
    stale = false;
    await save();
    const saved = await page.evaluate(writes => writes.map(text => {
        const xml = new DOMParser().parseFromString(text, 'application/xml');
        const p = xml.querySelector('channel > sourceConnector > properties')!;
        return [p.querySelector('jndiConnectionFactoryName')?.textContent,
            ...Array.from(p.querySelectorAll('connectionProperties > entry > string'), n => n.textContent)];
    }), writes);
    expect(saved).toEqual([['1.0', 'client\rID', 'jms-a\r\nvalue'], ['1e0', 'client\rID', 'jms-b\r\nvalue']]);
});
