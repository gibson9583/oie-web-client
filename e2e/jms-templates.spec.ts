import type { Locator, Page, Request } from '@playwright/test';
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

async function saveAs(page: Page, select: Locator, name: string) {
    await select.locator('..').getByRole('button', { name: 'Save', exact: true }).click();
    const dialog = page.getByRole('dialog');
    await dialog.getByRole('textbox').fill(name);
    await dialog.getByRole('button', { name: 'OK', exact: true }).click();
}

async function openPanel(page: Page, connector: Connector, templates: Templates, guided = false) {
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
    if (guided) {
        await page.goto(`/channels/${id}/guided`);
        await page.locator('.wiz-step', { hasText: source ? 'Source' : 'Destinations' }).click();
    } else {
        await page.goto(`/channels/${id}/edit`);
        await page.getByRole('tab', { name: source ? 'Source' : 'Destinations', exact: true }).click();
        if (!source) await page.getByRole('cell', { name: connector, exact: true }).first().click();
    }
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

test('a late template refresh cannot replace the newer list or selection', async ({ page }) => {
    const templates: Templates = new Map([['Seed', template('cf.seed')]]);
    const sel = await openPanel(page, 'JMS Listener', templates);
    await sel.selectOption('Seed');
    let release!: () => void, captured!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    const older = new Promise<void>(resolve => { captured = resolve; });
    await page.route(url => url.pathname === '/api' + templatesPath, async route => {
        const body = '<linked-hash-map>' + [...templates].map(([key, value]) =>
            '<entry>' + fixtureXml('string', key) + value + '</entry>').join('') + '</linked-hash-map>';
        captured();
        await gate;
        await route.fulfill({ contentType: 'application/xml', body });
    }, { times: 1 });
    try {
        await saveAs(page, sel, 'First');
        await older;
        await saveAs(page, sel, 'Second');
        await expect(sel).toHaveValue('Second');
        const finished = page.waitForResponse(r => new URL(r.url()).pathname === '/api' + templatesPath);
        release();
        await finished;
        await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
        await expect(sel).toHaveValue('Second');
        await expect(sel.locator('option')).toHaveText([...predefined, 'Seed', 'First', 'Second']);
    } finally { release(); }
});

test('overlapping saves to the same name persist the last confirmed settings', async ({ page }) => {
    const templates: Templates = new Map();
    const sel = await openPanel(page, 'JMS Sender', templates);
    const field = page.locator('[data-fkey="connectionFactoryClass"]').first();
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    const path = '/api' + templatesPath + '/Broker';
    await page.route(url => url.pathname === path, async route => {
        await gate;
        await route.fallback();
    }, { times: 1 });
    try {
        const first = page.waitForRequest(req => new URL(req.url()).pathname === path);
        await field.fill('first.Factory');
        await saveAs(page, sel, 'Broker');
        await first;
        await field.fill('last.Factory');
        await saveAs(page, sel, 'Broker');
        release();
        await expect(page.getByText('Connection template saved', { exact: true })).toHaveCount(2);
        await expect(sel).toHaveValue('Broker');
        expect(templates.get('Broker')).toContain('last.Factory');
    } finally { release(); }
});

test('failed template writes and refreshes recover without dropping the last valid list', async ({ page }) => {
    const templates: Templates = new Map([['Seed', template('seed.Factory')]]);
    const sel = await openPanel(page, 'JMS Listener', templates);
    await sel.selectOption('Seed');
    const failed = { status: 503, body: 'temporary outage' };
    await page.route(url => url.pathname === '/api' + templatesPath, route => route.fulfill(failed), { times: 1 });
    await sel.locator('..').getByRole('button', { name: 'Load', exact: true }).click();
    await expect(page.getByText('temporary outage', { exact: true })).toBeVisible();
    await expect(page.locator('.content-row')).toHaveJSProperty('inert', false);
    await page.getByRole('dialog', { name: 'Error', exact: true }).getByRole('button', { name: 'Close', exact: true }).last().click();
    await page.route(url => url.pathname === '/api' + templatesPath + '/Copy', route => route.fulfill(failed), { times: 1 });
    await saveAs(page, sel, 'Copy');
    await expect(page.getByText('temporary outage', { exact: true })).toBeVisible();
    await page.getByRole('dialog', { name: 'Error', exact: true }).getByRole('button', { name: 'Close', exact: true }).last().click();
    expect([...templates.keys()]).toEqual(['Seed']);
    await page.route(url => url.pathname === '/api' + templatesPath, route => route.fulfill(failed), { times: 1 });
    await saveAs(page, sel, 'Copy');
    await expect(page.getByText(/Could not refresh connection templates/)).toBeVisible();
    await expect(sel).toHaveValue('Seed');
    expect([...templates.keys()]).toEqual(['Seed', 'Copy']);
    await page.getByRole('dialog', { name: 'Warning', exact: true }).getByRole('button', { name: 'Close', exact: true }).last().click();
    await saveAs(page, sel, 'Copy');
    await expect(sel).toHaveValue('Copy');
    await expect(sel.locator('option')).toHaveText([...predefined, 'Seed', 'Copy']);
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
        Object.assign(p, { jndiProviderUrl: 'null', jndiInitialContextFactory: '1e3', jndiConnectionFactoryName: '1.0',
            clientId: '1.00', username: '42.00', password: '9876.50', destinationName: '1e2' });
        const json = structuredClone(channel);
        Object.assign(props(json), { jndiProviderUrl: null, jndiInitialContextFactory: 1000, jndiConnectionFactoryName: 1,
            clientId: 1, username: 42, password: 9876.5, destinationName: 100 });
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
        for (const key of ['clientId', 'username', 'password', 'destinationName']) {
            await expect(page.locator(`[data-fkey="${key}"]`).first()).toHaveValue(p[key]);
        }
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

test('a channel read uses its exact requested ID even when JSON shortened it', async ({ page }) => {
    const props = { ...CASES.find(c => c.name === 'JMS Listener')!.properties(), clientId: '1.00' };
    const xml = makeChannel('1.00', { source: { transportName: 'JMS Listener', properties: props } });
    const wire = structuredClone(xml);
    wire.id = 1;
    wire.sourceConnector.properties.clientId = 1;
    await mockEngine(page, {
        'GET /channels/1.00': (req: Request) => ({ channel: req.headers().accept === 'application/xml' ? xml : wire }),
    });
    await page.goto('/');
    const value = await page.evaluate(async () => {
        const { channels } = await import(String('/core/api.js'));
        const channel = await channels.get('1.00');
        return [channel.id, channel.sourceConnector.properties.clientId];
    });
    expect(value).toEqual(['1.00', '1.00']);
});

test('an ordinary channel ID retains its numeric-looking name on list and read', async ({ page }) => {
    const exact = makeChannel('stable-id', {});
    exact.name = '1.00';
    const wire = { ...exact, name: 1 };
    await mockEngine(page, {
        'GET /channels': { list: { channel: wire } },
        'GET /channels/stable-id': (req: Request) => ({ channel: req.headers().accept === 'application/xml' ? exact : wire })
    });
    await page.goto('/');
    const names = await page.evaluate(async () => {
        const { channels } = await import(String('/core/api.js'));
        return [(await channels.list())[0].name, (await channels.get('stable-id')).name];
    });
    expect(names).toEqual(['1.00', '1.00']);
});

test('an unfiltered channel list reads XML only for the JMS channels that need it', async ({ page }) => {
    const jms = CASES.find(c => c.name === 'JMS Listener')!;
    const exact = ['jms-one', 'vm', 'jms-two'].map(id => makeChannel(id, id === 'vm' ? {} :
        { source: { transportName: jms.name, properties: jms.properties() } }));
    const wire = structuredClone(exact);
    for (const c of wire.filter(c => c.id !== 'vm')) c.sourceConnector.properties.jndiProviderUrl = null;
    const xmlIds: string[][] = [];
    await mockEngine(page, {
        'GET /channels': (req: Request) => {
            if (req.headers().accept !== 'application/xml') return { list: { channel: wire } };
            const ids = new URL(req.url()).searchParams.getAll('channelId');
            xmlIds.push(ids);
            return { list: { channel: exact.filter(c => !ids.length || ids.includes(c.id)).reverse() } };
        }
    });
    await page.goto('/');
    const values = await page.evaluate(async () => {
        const { channels } = await import(String('/core/api.js'));
        return (await channels.list()).map((c: any) => c.id);
    });
    expect(values).toEqual(['jms-one', 'vm', 'jms-two']);
    expect(xmlIds.length).toBeGreaterThan(0);
    for (const ids of xmlIds) expect(ids).toEqual(['jms-one', 'jms-two']);
});

test('coerced IDs and names still identify distinct channel models through reordering and retries', async ({ page }) => {
    const jms = CASES.find(c => c.name === 'JMS Listener')!;
    const exact = ['10.0', '10'].map((id, i) => {
        const c = makeChannel(id, i ? {} : { source: { transportName: jms.name, properties: jms.properties() } });
        c.name = i ? '20' : '20.0';
        c.description = i ? 'vm' : 'jms';
        return c;
    });
    const wire = exact.map(c => ({ ...c, id: 10, name: 20 }));
    let stale = false;
    await mockEngine(page, {
        'GET /channels/idsAndNames': { map: { entry: exact.map(c => ({ string: [c.id, c.name] })).reverse() } },
        'GET /channels': (req: Request) => {
            const ids = new URL(req.url()).searchParams.getAll('channelId');
            const records = exact.filter(c => !ids.length || ids.includes(c.id));
            if (req.headers().accept !== 'application/xml') return { list: { channel: records.map(c => wire[exact.indexOf(c)]) } };
            expect(ids).toHaveLength(2);
            const candidates = structuredClone(records).reverse();
            if (stale) candidates[0].revision++;
            return { list: { channel: candidates } };
        },
    });
    await page.goto('/');
    const list = (ids?: string[]) => page.evaluate(async ids => {
        const { channels } = await import(String('/core/api.js'));
        return (await channels.list(ids)).map((c: any) => [c.id, c.name, c.description, c.sourceConnector.transportName]);
    }, ids);
    const expected = [['10.0', '20.0', 'jms', 'JMS Listener'], ['10', '20', 'vm', 'Channel Reader']];
    expect(await list()).toEqual(expected);
    stale = true;
    await expect(list(['10', '10.0'])).rejects.toThrow(/Channel changed/);
    stale = false;
    expect(await list(['10', '10.0'])).toEqual(expected);
});

test('a large JMS subset uses the bulk endpoint and keeps the polling filter', async ({ page }) => {
    const file = CASES.find(c => c.name === 'File Reader')!;
    const jms = CASES.find(c => c.name === 'JMS Sender')!;
    const source = { transportName: file.name, properties: file.properties() };
    const exact = Array.from({ length: 110 }, (_, i) => makeChannel(`00000000-0000-4000-8000-${String(i).padStart(12, '0')}`,
        { source, destination: { transportName: jms.name, properties: jms.properties() } }));
    const plain = makeChannel('plain', { source });
    const wire = structuredClone(exact);
    wire.forEach(c => { c.destinationConnectors.connector[0].properties.clientId = null; });
    let bulk: string | null = null;
    await mockEngine(page, {
        'GET /channels?pollingOnly=true': { list: { channel: [...wire, plain] } },
        'POST /channels/_getChannels?pollingOnly=true': (req: Request) => {
            expect(req.headers().accept).toBe('application/xml');
            bulk = req.postData();
            return fixtureXml('list', { channel: exact });
        },
    });
    await page.goto('/');
    const count = await page.evaluate(async () => (await (await import(String('/core/api.js'))).channels.list(undefined, true)).length);
    expect(count).toBe(111);
    expect(bulk).toBe(fixtureXml('set', { string: exact.map(c => c.id) }));
});

for (const surface of ['classic', 'guided']) {
    test(`${surface} saves the current server template after an in-flight Load`, async ({ page }) => {
        const templates: Templates = new Map([['Broker', template('old.Factory')]]);
        const sel = await openPanel(page, 'JMS Listener', templates, surface === 'guided');
        const field = page.locator('[data-fkey="connectionFactoryClass"]').first();
        const load = sel.locator('..').getByRole('button', { name: 'Load', exact: true });
        await page.locator('[data-fkey="destinationName"]').first().fill('queue.changed');
        const save = page.getByRole('button', { name: 'Save Changes', exact: true }).first();
        await expect(save).toBeVisible();
        await sel.selectOption('Broker');
        templates.set('Broker', template('new.Factory'));
        const writes: string[] = [];
        await page.route(url => url.pathname === '/api/channels/jms-templates', async route => {
            if (route.request().method() !== 'PUT') return route.fallback();
            writes.push(route.request().postDataJSON().channel.sourceConnector.properties.connectionFactoryClass);
            await route.fulfill({ contentType: 'application/json', body: '{"boolean":true}' });
        });
        let release!: () => void;
        const gate = new Promise<void>(resolve => { release = resolve; });
        await page.route(url => url.pathname === '/api' + templatesPath, async route => {
            await gate;
            await route.fallback();
        }, { times: 1 });
        try {
            const reading = page.waitForRequest(req => new URL(req.url()).pathname === '/api' + templatesPath);
            await load.click();
            await reading;
            await expect(page.getByText('Loading connection template…', { exact: true })).toBeVisible();
            await expect(page.locator('.content-row')).toHaveJSProperty('inert', true);
            // Invoke the actual task handler even though the browser now fences user input.
            await page.getByRole('button', { name: 'Save Changes', exact: true, includeHidden: true }).first().evaluate((button: HTMLButtonElement) => button.click());
            expect(writes).toEqual([]);
            release();
            await expect(field).toHaveValue('new.Factory');
            await expect(page.locator('.content-row')).toHaveJSProperty('inert', false);
            await save.click();
            await expect.poll(() => writes).toEqual(['new.Factory']);
        } finally { release(); }
    });
}
