import type { Page, Request } from '@playwright/test';
import { test, expect } from './base.js';
import { fixtureXml, mockEngine } from './mock.js';
import { CASES, fixtureDestinations, makeChannel } from './connector-fixtures.js';

const JMS = 'com.mirth.connect.connectors.jms.JmsConnectorProperties';
const templatesPath = '/connectors/jms/templates';
const predefined = ['— Select a template —', 'ActiveMQ', 'JBoss Messaging / MQ'];
const template = (factory: string, properties: string[][] = []) => ({
    useJndi: false, jndiProviderUrl: '', jndiInitialContextFactory: '', jndiConnectionFactoryName: '',
    connectionFactoryClass: factory,
    connectionProperties: {
        '@class': 'linked-hash-map',
        ...(properties.length ? { entry: properties.map(string => ({ string })) } : {})
    }
});
type Templates = Map<string, ReturnType<typeof template> | null>;
type Connector = 'JMS Listener' | 'JMS Sender';
const requestName = (req: Request) => decodeURIComponent(new URL(req.url()).pathname.split('/').pop()!);

function templateRequests(page: Page) {
    const requests: string[] = [];
    page.on('request', req => {
        const path = new URL(req.url()).pathname;
        if (path === '/api' + templatesPath || path.startsWith('/api' + templatesPath + '/')
            || path === '/api/extensions/JMS/properties') requests.push(`${req.method()} ${path}`);
    });
    return requests;
}

function pause() {
    let release!: () => void;
    const waiting = new Promise<void>(resolve => { release = resolve; });
    return { waiting, release };
}

type FailedReply = { __status: number; body: { message: string } };
type TemplateReply = void | FailedReply | string;
async function openPanel(page: Page, connector: Connector, templates: Templates, beforeReply?: (req: Request) => TemplateReply | Promise<TemplateReply>, initialProperties = {}) {
    const source = connector === 'JMS Listener';
    const id = 'jms-templates';
    const settings = (name: Connector) => ({
        transportName: name,
        properties: { ...CASES.find(c => c.name === name)!.properties(), ...(name === connector ? initialProperties : {}) }
    });
    const channel = makeChannel(id, { source: settings('JMS Listener'), destination: settings('JMS Sender') });
    const reply = async (req: Request, body: object) => (await beforeReply?.(req)) ?? body;
    const templateMap = () => ({ entry: Array.from(templates, ([name, value]) =>
        value === null ? { string: name, null: null } : { string: name, [JMS]: { '@version': '4.7.0', ...value } }) });
    await mockEngine(page, {
        [`GET /channels/${id}`]: { channel },
        [`GET ${templatesPath}`]: (req: Request) => {
            expect(req.headers().accept).toContain('application/xml');
            return reply(req, { 'linked-hash-map': templateMap() });
        },
        [`PUT ${templatesPath}/*`]: (req: Request) => {
            expect(req.headers().accept).toBe('application/xml');
            templates.set(requestName(req), req.postDataJSON()[JMS]);
            return reply(req, { set: { string: [...templates.keys()] } });
        },
        [`DELETE ${templatesPath}/*`]: (req: Request) => {
            expect(req.headers().accept).toBe('application/xml');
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
        const templates: Templates = new Map([['Same property name', template('cf.loaded', [['newBroker', 'loaded']])]]);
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
        expect(templates.get('Copy')?.connectionProperties.entry?.[0].string[0]).toBe('newBroker');
        await name.press('Escape');
        await expect(name).toHaveValue('newBroker');

        await name.fill('stale-name');
        await picker.selectOption('Same property name');
        const load = picker.locator('..').getByRole('button', { name: 'Load', exact: true });
        const loadDialog = page.getByRole('dialog', { name: 'Load Template' });
        await load.click();
        await loadDialog.getByRole('button', { name: 'Cancel', exact: true }).click();
        await expect(name).toHaveValue('stale-name');
        await load.click();
        await loadDialog.getByRole('button', { name: 'Load', exact: true }).click();
        await expect(name).toHaveValue('newBroker');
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
        await values.first().press('Enter');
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

test('template options and confirmations distinguish invisible whitespace without changing the name', async ({ page }) => {
    const names = ['Broker A', 'Broker  A', 'Broker\tA', 'Broker\u00a0A', 'Broker[2 spaces]A', 'Broker [Production]'];
    const labels = ['Broker A', 'Broker[2 spaces]A', 'Broker[tab]A', 'Broker[nonbreaking space]A', 'Broker[[2 spaces]A', 'Broker [Production]'];
    const templates: Templates = new Map(names.map((name, i) => [name, template(`cf.${i}`)]));
    const sel = await openPanel(page, 'JMS Listener', templates);
    const picker = page.getByRole('combobox', { name: 'Connection Template' });
    const button = (name: string) => sel.locator('..').getByRole('button', { name, exact: true });
    const dialog = page.getByRole('dialog');
    await expect(picker.locator('option')).toHaveText([...predefined, ...labels]);
    for (const [index, label] of labels.entries()) {
        await expect(picker.getByRole('option', { name: label, exact: true })).toHaveAttribute('value', names[index]);
    }

    await picker.selectOption({ label: labels[1] });
    await expect(picker).toHaveValue(names[1]);
    await button('Load').click();
    await expect(dialog).toContainText(`template "${labels[1]}"?`);
    await dialog.getByRole('button', { name: 'Load', exact: true }).click();
    await expect(page.locator('[data-fkey="connectionFactoryClass"]').first()).toHaveValue('cf.1');

    await button('Save').click();
    await expect(dialog.getByRole('textbox')).toHaveValue(names[1]);
    await dialog.getByRole('button', { name: 'OK', exact: true }).click();
    await expect(dialog).toContainText(`existing template "${labels[1]}"?`);
    await dialog.getByRole('button', { name: 'Cancel', exact: true }).click();

    await button('Delete').click();
    await expect(dialog).toContainText(`connection template "${labels[1]}"?`);
    await dialog.getByRole('button', { name: 'Delete', exact: true }).click();
    await expect(picker).toHaveValue(names[2]);
    expect([...templates.keys()]).toEqual(names.filter((_, index) => index !== 1));
});

test('whitespace next to a bracket stays distinct from a literal template marker', async ({ page }) => {
    const names = ['[  x', '[2 spaces]x'];
    const labels = ['[[[2 spaces]x', '[[2 spaces]x'];
    const templates: Templates = new Map(names.map((name, i) => [name, template(`cf.${i}`)]));
    const picker = await openPanel(page, 'JMS Listener', templates);
    const remove = picker.locator('..').getByRole('button', { name: 'Delete', exact: true });
    const dialog = page.getByRole('dialog', { name: 'Delete Template' });

    await expect(picker.locator('option')).toHaveText([...predefined, ...labels]);
    for (const [index, label] of labels.entries()) {
        await picker.selectOption({ label });
        await expect(picker).toHaveValue(names[index]);
        await remove.click();
        await expect(dialog).toContainText(`connection template "${label}"?`);
        await dialog.getByRole('button', { name: 'Cancel', exact: true }).click();
    }
});

test('successive choices keep keyboard focus in the connection template selector', async ({ page }) => {
    const sel = await openPanel(page, 'JMS Listener', new Map([['Broker', template('cf.broker')]]));
    await expect(sel).toBeEnabled();
    await sel.focus();
    await expect(sel).toBeFocused();
    await sel.selectOption('ActiveMQ');
    await expect(sel).toHaveValue('ActiveMQ');
    await expect(sel).toBeFocused();
    await sel.selectOption('JBoss Messaging / MQ');
    await expect(sel).toHaveValue('JBoss Messaging / MQ');
    await expect(sel).toBeFocused();
});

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
            return route.fulfill({ contentType: 'application/xml', body: '<set><string>Copy</string></set>' });
        });
        const put = page.waitForRequest(req => req.method() === 'PUT' && new URL(req.url()).pathname === path);
        await button('Save').click();
        await dialog.getByRole('textbox').fill('Copy');
        await dialog.getByRole('button', { name: 'OK', exact: true }).click();
        const req = await put;
        expect(req.headers()['content-type']).toContain('application/xml');
        expect(req.headers().accept).toBe('application/xml');
        const saved = await page.evaluate(xml => {
            const root = new DOMParser().parseFromString(xml, 'application/xml').documentElement;
            return [root.tagName, root.querySelector('connectionFactoryClass')?.textContent,
                ...Array.from(root.querySelectorAll('connectionProperties > entry > string'), field => field.textContent)];
        }, req.postData()!);
        expect(saved).toEqual([JMS, factory, ...pair]);
        await expect(sel).toHaveValue('Copy');
    });
}

for (const origin of ['channel', 'template', 'connector XML import'] as const) {
    test(`copying java.util.Properties from a JMS ${origin} retains the connection settings`, async ({ page }) => {
        const broker = { '@name': 'brokerURL', '$': 'tcp://broker.example:61616' };
        const timeout = { '@name': 'closeTimeout', '$': '00150' };
        const rows = origin === 'channel' ? [broker] : [{ '@name': '', '$': '' }, broker, timeout];
        const imported = { '@class': origin === 'connector XML import' ? 'java.util.Properties' : 'properties',
            property: origin === 'channel' ? broker : rows };
        const templates: Templates = new Map([['Imported', { ...template('cf.imported'), connectionProperties: imported }]]);
        const picker = await openPanel(page, origin === 'channel' ? 'JMS Listener' : 'JMS Sender', templates,
            undefined, origin === 'channel' ? { connectionProperties: imported } : {});
        const button = (name: string) => picker.locator('..').getByRole('button', { name, exact: true });
        const dialog = page.getByRole('dialog');
        if (origin === 'template') {
            await picker.selectOption('Imported');
            await button('Load').click();
            await dialog.getByRole('button', { name: 'Load', exact: true }).click();
        } else if (origin === 'connector XML import') {
            const sender = CASES.find(connector => connector.name === 'JMS Sender')!;
            const definition = makeChannel('import', { destination: { transportName: sender.name,
                properties: { ...sender.properties(), connectionProperties: imported } } });
            const chooser = page.waitForEvent('filechooser');
            await page.getByRole('button', { name: 'Import Connector', exact: true }).click();
            await (await chooser).setFiles({ name: 'sender.xml', mimeType: 'application/xml',
                buffer: Buffer.from(fixtureXml('connector', fixtureDestinations(definition)[0])) });
            await expect(page.locator('.dest-grid tbody tr')).toHaveCount(2);
        }

        await button('Save').click();
        await dialog.getByRole('textbox').fill('Copy');
        await dialog.getByRole('button', { name: 'OK', exact: true }).click();
        await expect(picker).toHaveValue('Copy');
        expect(templates.get('Copy')?.connectionProperties).toEqual(
            template('', rows.map(property => [property['@name'], property.$])).connectionProperties);

        if (origin !== 'template') {
            const value = page.getByPlaceholder('Value', { exact: true }).nth(rows.indexOf(broker));
            await expect(value).toHaveValue(broker.$);
            await value.fill('tcp://updated.example:61616');
            await value.press('Enter');
            const saved = page.waitForRequest(req => req.method() === 'PUT' && new URL(req.url()).pathname === '/api/channels/jms-templates');
            await page.getByRole('button', { name: 'Save Changes', exact: true }).click();
            const channel = (await saved).postDataJSON().channel;
            const connector = origin === 'channel' ? channel.sourceConnector : fixtureDestinations(channel).at(-1)!;
            expect(connector.properties.connectionProperties).toEqual({ '@class': imported['@class'],
                property: rows.map(property => property === broker ? { ...broker, '$': 'tcp://updated.example:61616' } : property) });
        }
    });
}

// Shapes emitted by the stock 4.7.0 serializer for Java Map implementations.
const broker = ['brokerURL', 'tcp://broker.example:61616'];
const backing = template('', [broker]).connectionProperties;
const representedMaps = {
    unmodifiable: { '@class': 'java.util.Collections$UnmodifiableMap', m: backing },
    synchronized: { '@class': 'java.util.Collections$SynchronizedMap', '@serialization': 'custom',
        'java.util.Collections_-SynchronizedMap': { default: {
            m: { '@class': 'java.util.Collections$UnmodifiableMap', m: backing },
            mutex: { '@class': 'java.util.Collections$SynchronizedMap', '@reference': '../../..' }
        } } },
    identity: { '@class': 'java.util.IdentityHashMap', '@serialization': 'custom', 'unserializable-parents': '',
        'java.util.IdentityHashMap': { default: { size: '1' }, int: '1', string: broker } },
    singleton: { '@class': 'singleton-map', entry: { string: broker } }
};

test('restored JMS templates load and copy shared settings, property maps and backing maps', async ({ page }) => {
    // A synchronized map's mutex makes stock OIE 4.7 retry with XStream
    // references. These paths are from its serialized template list.
    const sync = 'java.util.Collections$SynchronizedMap';
    const original = { ...template('cf.original'), connectionProperties: {
        '@class': sync, '@serialization': 'custom', 'java.util.Collections_-SynchronizedMap': { default: {
            m: backing, mutex: { '@class': sync, '@reference': '../../..' }
        } }
    } };
    const entries = [
        { string: 'Unrelated', [JMS]: template('cf.other') },
        { string: 'Original', [JMS]: original },
        { string: 'Alias', [JMS]: { '@reference': `../../entry[2]/${JMS}` } },
        { string: 'Map Alias', [JMS]: { ...template('cf.map'), connectionProperties: {
            '@class': sync, '@reference': `../../../entry[2]/${JMS}/connectionProperties`
        } } },
        { string: 'Backing Alias', [JMS]: { ...template('cf.backing'), connectionProperties: {
            '@class': 'java.util.Collections$UnmodifiableMap', m: { '@class': 'linked-hash-map',
                '@reference': `../../../../entry[2]/${JMS}/connectionProperties/java.util.Collections_-SynchronizedMap/default/m` }
        } } }
    ];
    const xml = fixtureXml('linked-hash-map', { entry: entries });
    const templates: Templates = new Map();
    const picker = await openPanel(page, 'JMS Listener', templates, req => req.method() === 'GET' ? xml : undefined);
    const controls = picker.locator('..');
    const dialog = page.getByRole('dialog');
    for (const [name, factory] of [['Alias', 'cf.original'], ['Map Alias', 'cf.map'], ['Backing Alias', 'cf.backing']]) {
        await picker.selectOption(name);
        await controls.getByRole('button', { name: 'Load', exact: true }).click();
        await dialog.getByRole('button', { name: 'Load', exact: true }).click();
        await expect(page.locator('[data-fkey="connectionFactoryClass"]').first()).toHaveValue(factory);
        await expect(page.getByPlaceholder('Name', { exact: true })).toHaveValue(broker[0]);
        await expect(page.getByPlaceholder('Value', { exact: true })).toHaveValue(broker[1]);
        const copy = `Copy of ${name}`;
        await controls.getByRole('button', { name: 'Save', exact: true }).click();
        await dialog.getByRole('textbox').fill(copy);
        await dialog.getByRole('button', { name: 'OK', exact: true }).click();
        await expect(picker).toHaveValue(copy);
        expect(templates.get(copy)).toMatchObject({ connectionFactoryClass: factory, connectionProperties: backing });
    }
});

test('an unresolved JMS template reference leaves the current connection settings intact', async ({ page }) => {
    const current = { ...template('cf.keep', [broker]), useJndi: true, jndiProviderUrl: 'jnp://broker.example:1099',
        jndiInitialContextFactory: 'ctx.keep', jndiConnectionFactoryName: 'jms/Keep' };
    const xml = fixtureXml('linked-hash-map', { entry: {
        string: 'Unavailable', [JMS]: { '@reference': `../../entry[9]/${JMS}` }
    } });
    const templates: Templates = new Map();
    const picker = await openPanel(page, 'JMS Sender', templates, req => req.method() === 'GET' ? xml : undefined, current);
    const controls = picker.locator('..');
    await picker.selectOption('Unavailable');
    await controls.getByRole('button', { name: 'Load', exact: true }).click();
    const dialog = page.getByRole('dialog');
    await dialog.getByRole('button', { name: 'Load', exact: true }).click();
    await expect(dialog).toContainText(/reference/i);
    await dialog.getByRole('button', { name: 'OK', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Save Changes', exact: true })).toHaveCount(0);
    await controls.getByRole('button', { name: 'Save', exact: true }).click();
    await dialog.getByRole('textbox').fill('Current Settings');
    await dialog.getByRole('button', { name: 'OK', exact: true }).click();
    await expect(picker).toHaveValue('Current Settings');
    expect(templates.get('Current Settings')).toMatchObject(current);
});

for (const [kind, map] of Object.entries(representedMaps)) {
    test(`JMS copies and edits the stock ${kind} map without losing rows`, async ({ page }) => {
        const imported = { ...template('cf.imported'), connectionProperties: map };
        const templates: Templates = new Map([['Imported', imported as ReturnType<typeof template>]]);
        const picker = await openPanel(page, 'JMS Listener', templates, undefined, { connectionProperties: map });
        const controls = picker.locator('..');
        const table = page.locator('label.cform-label').filter({ hasText: /^Connection Properties:/ }).locator('xpath=following-sibling::div[1]');
        const value = table.getByPlaceholder('Value', { exact: true }).first();
        const dialog = page.getByRole('dialog');
        await controls.getByRole('button', { name: 'Save', exact: true }).click();
        await dialog.getByRole('textbox').fill('Copy');
        await dialog.getByRole('button', { name: 'OK', exact: true }).click();
        await expect(picker).toHaveValue('Copy');
        expect(templates.get('Copy')?.connectionProperties).toEqual(backing);

        await expect(value).toHaveValue(broker[1]);
        await value.fill('updated');
        await value.press('Enter');
        await table.getByRole('button', { name: 'Add', exact: true }).click();
        const saved = page.waitForRequest(req => req.method() === 'PUT' && new URL(req.url()).pathname === '/api/channels/jms-templates');
        await page.getByRole('button', { name: 'Save Changes', exact: true }).click();
        expect((await saved).postDataJSON().channel.sourceConnector.properties.connectionProperties).toEqual(
            template('', [[broker[0], 'updated'], ['Property 1', '']]).connectionProperties);

        await picker.selectOption('Imported');
        await controls.getByRole('button', { name: 'Load', exact: true }).click();
        await dialog.getByRole('button', { name: 'Load', exact: true }).click();
        await expect(value).toHaveValue(broker[1]);
        await expect(table.getByPlaceholder('Name', { exact: true })).toHaveCount(1);
    });
}

test('JMS accepts direct string entries from previous JSON exports and handles unreadable entries atomically', async ({ page }) => {
    await mockEngine(page);
    await page.goto('/events');
    const result = await page.evaluate(async () => {
        const { jmsPropertyRows, writeJmsPropertyRows } = await import(String('/connectors/property-drafts.js'));
        const oldExport = { '@class': 'another-entry-map', entry: [{ string: [1, false] }, { string: [true, 42] }] };
        const rows = jmsPropertyRows(oldExport);
        const before = structuredClone(oldExport);
        return { rows, before, after: writeJmsPropertyRows(oldExport, rows),
            singletonAfterRemovingOnlyRow: writeJmsPropertyRows({ '@class': 'singleton-map', entry: { string: ['k', 'v'] } }, []),
            checkedTree: jmsPropertyRows({ '@class': 'java.util.Collections$CheckedNavigableMap',
                m: { '@class': 'tree-map', comparator: { '@class': 'java.lang.String$CaseInsensitiveComparator' },
                    entry: { string: ['clientID', '001'] } }, sm: { '@reference': '../m' }, nm: { '@reference': '../m' } }),
            oldProperties: jmsPropertyRows({ '@class': 'properties', property: { '@name': 9, $: false } }),
            malformed: jmsPropertyRows({ entry: [{ string: ['k', 'v'] }, null] }),
            unresolved: jmsPropertyRows({ '@class': 'java.util.Collections$UnmodifiableMap', m: { '@reference': '../../other' } }) };
    });
    expect(result.rows).toEqual([['1', 'false'], ['true', '42']]);
    expect(result.before['@class']).toBe('another-entry-map');
    expect(result.after).toEqual(template('', result.rows).connectionProperties);
    expect(result.singletonAfterRemovingOnlyRow).toEqual(template('').connectionProperties);
    expect(result.checkedTree).toEqual([['clientID', '001']]);
    expect(result.oldProperties).toEqual([['9', 'false']]);
    expect(result.malformed).toBeNull();
    expect(result.unresolved).toBeNull();
});

test('unrecognized JMS properties cannot be silently erased by table edits or template actions', async ({ page }) => {
    // Stock XStream emits a custom Java stream for ConcurrentSkipListMap.
    const unknown = { '@class': 'java.util.concurrent.ConcurrentSkipListMap', '@serialization': 'custom',
        'unserializable-parents': '', 'java.util.concurrent.ConcurrentSkipListMap': { default: '', string: broker, null: '' } };
    const templates: Templates = new Map([['Unknown', { ...template('cf.other'), connectionProperties: unknown }]]);
    const requests = templateRequests(page);
    const picker = await openPanel(page, 'JMS Sender', templates, undefined, {
        connectionFactoryClass: 'cf.original', connectionProperties: unknown
    });
    const controls = picker.locator('..');
    const table = page.locator('label.cform-label').filter({ hasText: /^Connection Properties:/ }).locator('xpath=following-sibling::div[1]');
    const dialog = page.getByRole('dialog');
    await expect(table).toContainText(/format/i);
    await expect(table.getByRole('button', { name: 'Add', exact: true })).toHaveCount(0);
    await controls.getByRole('button', { name: 'Save', exact: true }).click();
    await dialog.getByRole('textbox').fill('Copy');
    await dialog.getByRole('button', { name: 'OK', exact: true }).click();
    await expect(dialog).toContainText(/format/i);
    await dialog.getByRole('button', { name: 'Close', exact: true }).last().click();
    await picker.selectOption('Unknown');
    await controls.getByRole('button', { name: 'Load', exact: true }).click();
    await dialog.getByRole('button', { name: 'Load', exact: true }).click();
    await expect(dialog).toContainText(/format/i);
    await dialog.getByRole('button', { name: 'OK', exact: true }).click();
    await expect(page.locator('[data-fkey="connectionFactoryClass"]').first()).toHaveValue('cf.original');
    expect(requests.filter(request => request.startsWith('PUT'))).toEqual([]);
    await page.locator('[data-fkey="username"]').first().fill('new user');
    const saved = page.waitForRequest(req => req.method() === 'PUT' && new URL(req.url()).pathname === '/api/channels/jms-templates');
    await page.getByRole('button', { name: 'Save Changes', exact: true }).click();
    const sender = fixtureDestinations((await saved).postDataJSON().channel)[0];
    expect(sender.properties.connectionProperties).toEqual(unknown);
});

test('template Save copies imported properties into a LinkedHashMap in displayed order', async ({ page }) => {
    const templates: Templates = new Map();
    const sel = await openPanel(page, 'JMS Listener', templates, undefined, {
        connectionProperties: { '@class': 'tree-map', entry: [{ string: ['broker', 'first'] }] }
    });
    const table = page.locator('label.cform-label').filter({ hasText: /^Connection Properties:/ }).locator('xpath=following-sibling::div[1]');
    await table.getByRole('button', { name: 'Add', exact: true }).click();
    await table.getByPlaceholder('Name', { exact: true }).last().fill('aaa');
    await table.getByPlaceholder('Value', { exact: true }).last().fill('second');
    await table.getByPlaceholder('Value', { exact: true }).last().press('Enter');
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

test('saved null JMS template values remain selectable alongside usable templates', async ({ page }) => {
    const broken = 'Broken & archived';
    const retired = 'Retired & empty';
    const templates: Templates = new Map([[broken, null], [retired, null], ['Broker', template('cf.broker')]]);
    const requests = templateRequests(page);
    const sel = await openPanel(page, 'JMS Listener', templates);
    const button = (name: string) => sel.locator('..').getByRole('button', { name, exact: true });
    const dialog = page.getByRole('dialog');
    const factory = page.locator('[data-fkey="connectionFactoryClass"]').first();
    await expect(sel.locator('option')).toHaveText([...predefined, broken, retired, 'Broker']);

    await sel.selectOption('Broker');
    await button('Load').click();
    await dialog.getByRole('button', { name: 'Load', exact: true }).click();
    await expect(factory).toHaveValue('cf.broker');

    await sel.selectOption(broken);
    await button('Load').click();
    await dialog.getByRole('button', { name: 'Load', exact: true }).click();
    await expect(dialog).toContainText(`The template "${broken}" no longer exists on the server.`);
    await dialog.getByRole('button', { name: 'Close', exact: true }).last().click();
    await expect(factory).toHaveValue('cf.broker');

    await button('Save').click();
    await expect(dialog.getByRole('textbox')).toHaveValue(broken);
    await dialog.getByRole('button', { name: 'OK', exact: true }).click();
    await expect(dialog).toContainText(`Overwrite the existing template "${broken}"?`);
    await expect.poll(() => templates.get(broken)).toBeNull();
    await dialog.getByRole('button', { name: 'Overwrite', exact: true }).click();
    await expect.poll(() => templates.get(broken)?.connectionFactoryClass).toBe('cf.broker');
    await expect(button('Save')).toBeEnabled();

    await sel.selectOption(retired);
    await button('Delete').click();
    await expect(dialog).toContainText(`Delete the connection template "${retired}"?`);
    await dialog.getByRole('button', { name: 'Delete', exact: true }).click();
    await expect(sel.locator('option')).toHaveText([...predefined, broken, 'Broker']);
    await expect(sel).toHaveValue('Broker');
    expect(templates.has(retired)).toBe(false);
    expect(requests).toEqual([
        `GET /api${templatesPath}`,
        `PUT /api${templatesPath}/${encodeURIComponent(broken)}`,
        `DELETE /api${templatesPath}/${encodeURIComponent(retired)}`
    ]);
});

test('a nonempty XStream null value fails the refresh and retains the previous list', async ({ page }) => {
    const sel = await openPanel(page, 'JMS Listener', new Map([['Broker', template('cf.broker')]]));
    await expect(sel.locator('option')).toHaveText([...predefined, 'Broker']);
    await page.route(`**/api${templatesPath}`, route => route.fulfill({
        contentType: 'application/xml',
        body: '<linked-hash-map><entry><string>Invalid</string><null>text</null></entry></linked-hash-map>'
    }), { times: 1 });
    await page.getByRole('tab', { name: 'Summary', exact: true }).click();
    await page.getByRole('tab', { name: 'Source', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'Error', exact: true });
    await expect(dialog).toContainText('Engine returned invalid template map XML');
    await dialog.getByRole('button', { name: 'Close', exact: true }).last().click();
    await expect(sel.locator('option')).toHaveText([...predefined, 'Broker']);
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

test('canceling a template overwrite returns keyboard focus to Save', async ({ page }) => {
    const templates: Templates = new Map([['Broker', template('cf.broker')]]);
    const requests = templateRequests(page);
    const sel = await openPanel(page, 'JMS Listener', templates);
    const save = sel.locator('..').getByRole('button', { name: 'Save', exact: true });
    const dialog = page.getByRole('dialog', { name: 'Save Connection Template' });
    await sel.selectOption('Broker');
    await save.focus();

    for (const key of ['Escape', 'Enter']) {
        await page.keyboard.press('Enter');
        await expect(dialog.getByRole('textbox')).toBeFocused();
        await page.keyboard.press('Enter');
        await expect(dialog.getByRole('button', { name: 'Overwrite' })).toBeVisible();
        await expect(dialog.getByRole('textbox')).toHaveCount(0);
        if (key === 'Enter') await dialog.getByRole('button', { name: 'Cancel' }).focus();
        await page.keyboard.press(key);
        await expect(dialog).toHaveCount(0);
        await expect(save).toBeFocused();
    }

    expect(requests).toEqual([`GET /api${templatesPath}`]);
});

test('accepting an untouched template name follows the Swing single-line prompt', async ({ page }) => {
    const cases = [
        { selected: 'Carriage\rReturn', input: 'CarriageReturn', target: 'Carriage\rReturn', label: 'Carriage[carriage return]Return' },
        { selected: 'Line\nBreak', input: 'Line Break', target: 'Line Break', label: 'Line Break' },
        { selected: '  Padded  ', input: '  Padded  ', target: 'Padded', label: 'Padded' }
    ];
    const names = new Set(cases.flatMap(({ selected, target }) => [selected, target]));
    const templates: Templates = new Map(Array.from(names, name => [name, template('cf.old')]));
    const requests = templateRequests(page);
    const picker = await openPanel(page, 'JMS Listener', templates);
    const save = picker.locator('..').getByRole('button', { name: 'Save', exact: true });
    const dialog = page.getByRole('dialog', { name: 'Save Connection Template' });
    await page.locator('[data-fkey="connectionFactoryClass"]').first().fill('cf.new');

    for (const { selected, input, target, label } of cases) {
        await picker.selectOption(selected);
        await save.click();
        const textbox = dialog.getByRole('textbox');
        await expect(textbox).toHaveValue(input);
        await textbox.press('Enter');
        await expect(dialog).toContainText(`Overwrite the existing template "${label}"?`);
        await dialog.getByRole('button', { name: 'Overwrite', exact: true }).click();
        await expect(save).toBeEnabled();
        await expect(picker).toHaveValue(target);
        expect(templates.get(target)?.connectionFactoryClass).toBe('cf.new');
        if (target !== selected) expect(templates.get(selected)?.connectionFactoryClass).toBe('cf.old');
    }
    expect([...templates.keys()]).toEqual([...names]);
    expect(requests).toEqual([`GET /api${templatesPath}`, ...cases.map(({ target }) => `PUT /api${templatesPath}/${encodeURIComponent(target)}`)]);
});

for (const dialogStage of ['Name', 'Overwrite', 'Load', 'Delete', 'Warning'] as const) {
    test(`browser Back closes the JMS template ${dialogStage} dialog`, async ({ page }) => {
        const templates: Templates = new Map([['Broker', template('cf.original')]]);
        const requests = templateRequests(page);
        const picker = await openPanel(page, 'JMS Listener', templates);
        await page.getByRole('button', { name: 'Back to Channels', exact: true }).click();
        await expect(page).toHaveURL(/\/channels$/);
        await page.evaluate(async path => {
            const routerModule = '/core/router.js';
            const router = await import(routerModule);
            router.navigate(path);
        }, '/channels/jms-templates/edit');
        await page.getByRole('tab', { name: 'Source', exact: true }).click();
        await picker.selectOption('Broker');
        const button = (name: string) => picker.locator('..').getByRole('button', { name, exact: true });
        const dialog = page.getByRole('dialog');
        const action = dialogStage === 'Load' || dialogStage === 'Delete' ? dialogStage : 'Save';
        await button(action).click();
        if (dialogStage === 'Overwrite') {
            await dialog.getByRole('textbox').press('Enter');
            await expect(dialog.getByRole('button', { name: 'Overwrite', exact: true })).toBeVisible();
        } else if (dialogStage === 'Warning') {
            await dialog.getByRole('textbox').fill('ActiveMQ');
            await dialog.getByRole('textbox').press('Enter');
            await expect(dialog).toContainText('reserved template');
        } else {
            await expect(dialog).toBeVisible();
        }

        await page.goBack();
        await expect(page).toHaveURL(/\/channels$/);
        await expect(dialog).toHaveCount(0);
        await expect(picker).toHaveCount(0);
        await page.goForward();
        await page.getByRole('tab', { name: 'Source', exact: true }).click();
        await expect(picker).toBeEnabled();
        await expect(dialog).toHaveCount(0);
        expect(requests.every(request => request.startsWith('GET '))).toBe(true);
        expect(templates.get('Broker')?.connectionFactoryClass).toBe('cf.original');
    });
}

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
            await expect(sel.locator('option')).toHaveText([...predefined, 'Other']);
            await expect(sel).toHaveValue('Other');
            await page.getByRole('tab', { name: 'Summary', exact: true }).click();
            await page.getByRole('tab', { name: 'Destinations', exact: true }).click();
            await page.getByRole('cell', { name: 'JMS Sender', exact: true }).first().click();
            await expect(sel.locator('option')).toHaveText([...predefined, 'Other', 'Broker']);
            await sel.selectOption('Broker');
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

test('a failed initial list is read again on connector entry', async ({ page }) => {
    const templates: Templates = new Map([['Existing', template('cf.original')]]);
    let reads = 0;
    const sel = await openPanel(page, 'JMS Listener', templates, req => {
        if (req.method() === 'GET' && ++reads === 1) return { __status: 503, body: { message: 'List unavailable' } };
    });
    const dialog = page.getByRole('dialog');
    await expect(dialog).toContainText('List unavailable');
    await dialog.getByRole('button', { name: 'Close', exact: true }).last().click();
    await expect(sel.locator('option')).toHaveText(predefined);
    await page.getByRole('tab', { name: 'Summary', exact: true }).click();
    await page.getByRole('tab', { name: 'Source', exact: true }).click();
    await expect(sel.locator('option')).toHaveText([...predefined, 'Existing']);
    expect(reads).toBe(2);
});

test('Save retries a failed template list before deciding whether to overwrite', async ({ page }) => {
    const templates: Templates = new Map([['Existing', template('cf.original')]]);
    const requests = templateRequests(page);
    let reads = 0;
    const sel = await openPanel(page, 'JMS Listener', templates, req => {
        if (req.method() === 'GET' && ++reads <= 2) return { __status: 503, body: { message: 'List unavailable' } };
    });
    const save = sel.locator('..').getByRole('button', { name: 'Save', exact: true });
    const dialog = page.getByRole('dialog');
    const path = '/api' + templatesPath;
    async function enterName(name: string) {
        await save.click();
        await dialog.getByRole('textbox').fill(name);
        await dialog.getByRole('button', { name: 'OK', exact: true }).click();
    }
    async function dismissError() {
        await expect(dialog).toContainText('List unavailable');
        await dialog.getByRole('button', { name: 'Close', exact: true }).last().click();
    }
    await dismissError();
    await enterName('Existing');
    await dismissError();
    expect(requests).toEqual([`GET ${path}`, `GET ${path}`]);
    await enterName('Existing');
    await expect(dialog).toContainText('Overwrite the existing template "Existing"?');
    await dialog.getByRole('button', { name: 'Cancel', exact: true }).click();
    await expect(sel.locator('option')).toHaveText([...predefined, 'Existing']);
    expect(templates.get('Existing')?.connectionFactoryClass).toBe('cf.original');
    await enterName('New');
    await expect(sel).toHaveValue('New');
    expect(requests).toEqual([`GET ${path}`, `GET ${path}`, `GET ${path}`, `PUT ${path}/New`]);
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

test('reopening JMS panels shares an in-flight template read', async ({ page }) => {
    const held = pause(), received = pause();
    let reads = 0;
    const sel = await openPanel(page, 'JMS Listener', new Map([['Broker', template('cf.broker')]]), req => {
        if (req.method() === 'GET' && ++reads === 1) {
            received.release();
            return held.waiting;
        }
    });
    const summary = page.getByRole('tab', { name: 'Summary', exact: true });
    const source = page.getByRole('tab', { name: 'Source', exact: true });
    try {
        await received.waiting;
        for (let i = 0; i < 2; i++) {
            await summary.click();
            await expect(sel).toHaveCount(0);
            await source.click();
            await expect(sel).toBeDisabled();
        }
    } finally { held.release(); }
    await expect(sel).toBeEnabled();
    await expect(sel.locator('option')).toHaveText([...predefined, 'Broker']);
    expect(reads).toBe(1);
});

test('a template read queued behind a write is skipped when its panel closes', async ({ page }) => {
    const held = pause(), received = pause();
    const templates: Templates = new Map([['Broker', template('cf.broker')]]);
    const requests = templateRequests(page);
    const sel = await openPanel(page, 'JMS Listener', templates, req => {
        if (req.method() === 'PUT') {
            received.release();
            return held.waiting;
        }
    });
    const summary = page.getByRole('tab', { name: 'Summary', exact: true });
    const source = page.getByRole('tab', { name: 'Source', exact: true });
    const dialog = page.getByRole('dialog');
    try {
        await sel.locator('..').getByRole('button', { name: 'Save', exact: true }).click();
        await dialog.getByRole('textbox').fill('Copy');
        await dialog.getByRole('button', { name: 'OK', exact: true }).click();
        await received.waiting;
        await summary.click();
        await source.click();
        await expect(sel).toBeDisabled();
        await summary.click();
        await expect(sel).toHaveCount(0);
    } finally { held.release(); }
    await expect.poll(() => templates.has('Copy')).toBe(true);
    await expect(page.getByRole('dialog')).toHaveCount(0);
    // Wait for the write to settle while the panel remains closed.
    await page.waitForLoadState('networkidle');
    expect(requests).toEqual([`GET /api${templatesPath}`, `PUT /api${templatesPath}/Copy`]);
    await source.click();
    await expect(sel.locator('option')).toHaveText([...predefined, 'Broker', 'Copy']);
    expect(requests).toEqual([`GET /api${templatesPath}`, `PUT /api${templatesPath}/Copy`, `GET /api${templatesPath}`]);
});

for (const [action, method] of [['Save', 'PUT'], ['Delete', 'DELETE']] as const) {
    test(`a rejected ${action} keeps the selected template and its old settings`, async ({ page }) => {
        const templates: Templates = new Map([['Broker', template('cf.old')], ['Other', template('cf.other')]]);
        const requests = templateRequests(page);
        const sel = await openPanel(page, 'JMS Listener', templates);
        const path = '/api' + templatesPath + '/Broker';
        await page.route(url => url.pathname === path, route => route.fulfill({ status: 500, body: `${action} failed` }));
        const button = (name: string) => sel.locator('..').getByRole('button', { name, exact: true });
        const dialog = page.getByRole('dialog');
        const factory = page.locator('[data-fkey="connectionFactoryClass"]').first();
        await sel.selectOption('Broker');
        await factory.fill('cf.unsaved');
        await button(action).click();
        if (action === 'Save') await dialog.getByRole('button', { name: 'OK', exact: true }).click();
        await dialog.getByRole('button', { name: action === 'Save' ? 'Overwrite' : 'Delete', exact: true }).click();
        await expect(dialog).toContainText(`${action} failed`);
        await dialog.getByRole('button', { name: 'Close', exact: true }).last().click();

        await expect(sel.locator('option')).toHaveText([...predefined, 'Broker', 'Other']);
        await expect(sel).toHaveValue('Broker');
        await expect(factory).toHaveValue('cf.unsaved');
        await expect(button('Delete')).toBeEnabled();
        await button('Load').click();
        await dialog.getByRole('button', { name: 'Load', exact: true }).click();
        await expect(factory).toHaveValue('cf.old');
        expect(templates.get('Broker')?.connectionFactoryClass).toBe('cf.old');
        expect(requests).toEqual(['GET /api' + templatesPath, `${method} ${path}`]);
    });
}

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

test('acknowledged writes update the visible control across field edits without reading the list again', async ({ page }) => {
    const templates: Templates = new Map([['Broker', template('cf.broker')]]);
    const put = pause(), del = pause();
    const requests = templateRequests(page);
    const sel = await openPanel(page, 'JMS Listener', templates, req => {
        if (req.method() === 'PUT') return put.waiting;
        if (req.method() === 'DELETE') return del.waiting;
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
        await expect(sel.locator('option')).toHaveText([...predefined, 'Broker']);
        put.release();
        await expect(sel).toHaveValue('Copy');
        await button('Load').click();
        await dialog.getByRole('button', { name: 'Load', exact: true }).click();
        await expect(field).toHaveValue(factory);

        await button('Delete').click();
        await dialog.getByRole('button', { name: 'Delete', exact: true }).click();
        await expect.poll(() => templates.has('Copy')).toBe(false);
        await field.fill('changed.during.delete');
        await expect(sel).toHaveValue('Copy');
        del.release();
        await expect(sel.locator('option')).toHaveText([...predefined, 'Broker']);
        await expect(sel).toHaveValue('Broker');
        expect(requests).toEqual([
            'GET /api' + templatesPath, 'PUT /api' + templatesPath + '/Copy', 'DELETE /api' + templatesPath + '/Copy'
        ]);
    } finally { put.release(); del.release(); }
});

test('Delete uses the current list until the connector is reopened', async ({ page }) => {
    const templates: Templates = new Map([['Broker', template('cf.broker')]]);
    const sel = await openPanel(page, 'JMS Listener', templates);
    await sel.selectOption('Broker');
    templates.set('Other editor', template('cf.external'));
    const button = (name: string) => sel.locator('..').getByRole('button', { name, exact: true });
    const dialog = page.getByRole('dialog');
    await button('Delete').click();
    await dialog.getByRole('button', { name: 'Delete', exact: true }).click();
    await expect(sel.locator('option')).toHaveText(predefined);
    await expect(sel).toHaveValue('JBoss Messaging / MQ');
    await page.getByRole('tab', { name: 'Summary', exact: true }).click();
    await page.getByRole('tab', { name: 'Source', exact: true }).click();
    await expect(sel.locator('option')).toHaveText([...predefined, 'Other editor']);
    await sel.selectOption('Other editor');
    await button('Load').click();
    await dialog.getByRole('button', { name: 'Load', exact: true }).click();
    await expect(page.locator('[data-fkey="connectionFactoryClass"]').first()).toHaveValue('cf.external');
});

test('a successful response updates the local list and reopening reads the stored state', async ({ page }) => {
    const templates: Templates = new Map([['Broker', template('cf.old')]]);
    const requests = templateRequests(page);
    const sel = await openPanel(page, 'JMS Listener', templates);
    const path = '/api' + templatesPath;
    // The stock servlet acknowledges a write even when persistence fails.
    await page.route(url => url.pathname === path + '/Copy' || url.pathname === path + '/Broker', route =>
        route.fulfill({ json: route.request().method() === 'PUT' ? { set: { string: ['Broker', 'Copy'] } } : { set: {} } }));
    const button = (name: string) => sel.locator('..').getByRole('button', { name, exact: true });
    const dialog = page.getByRole('dialog');
    const factory = page.locator('[data-fkey="connectionFactoryClass"]').first();
    await sel.selectOption('Broker');
    await factory.fill('cf.copy');
    await button('Save').click();
    await dialog.getByRole('textbox').fill('Copy');
    await dialog.getByRole('button', { name: 'OK', exact: true }).click();
    await expect(sel).toHaveValue('Copy');
    await expect(sel.locator('option')).toHaveText([...predefined, 'Broker', 'Copy']);
    await factory.fill('cf.unsaved');
    await button('Load').click();
    await dialog.getByRole('button', { name: 'Load', exact: true }).click();
    await expect(factory).toHaveValue('cf.copy');
    await sel.selectOption('Broker');
    await button('Delete').click();
    await dialog.getByRole('button', { name: 'Delete', exact: true }).click();
    await expect(sel.locator('option')).toHaveText([...predefined, 'Copy']);
    await expect(sel).toHaveValue('Copy');
    expect(requests).toEqual([`GET ${path}`, `PUT ${path}/Copy`, `DELETE ${path}/Broker`]);

    await page.getByRole('tab', { name: 'Summary', exact: true }).click();
    await page.getByRole('tab', { name: 'Source', exact: true }).click();
    await expect(sel.locator('option')).toHaveText([...predefined, 'Broker']);
    expect(requests).toEqual([`GET ${path}`, `PUT ${path}/Copy`, `DELETE ${path}/Broker`, `GET ${path}`]);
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

for (const method of ['GET', 'PUT', 'DELETE']) {
    test(`session expiry during template ${method} leaves sign-in accessible`, async ({ page }) => {
        const templates: Templates = new Map([['Broker', template('cf.original')]]);
        const sel = await openPanel(page, 'JMS Listener', templates);
        await expect(sel.locator('option')).toHaveText([...predefined, 'Broker']);
        let refusals = 0;
        await page.route('**/api' + templatesPath + '**', route => {
            if (route.request().method() !== method) return route.fallback();
            refusals++;
            return route.fulfill({ status: 401 });
        });
        const dialog = page.getByRole('dialog');
        if (method === 'GET') {
            await page.getByRole('tab', { name: 'Summary', exact: true }).click();
            await page.getByRole('tab', { name: 'Source', exact: true }).click();
        } else if (method === 'DELETE') {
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
        expect(refusals).toBe(1);
        expect([...templates.keys()]).toEqual(['Broker']);
    });
}

test('a failed template write remains visible after moving to Summary in the same session', async ({ page }) => {
    const received = pause(), held = pause();
    const requests = templateRequests(page);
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
    const path = '/api' + templatesPath;
    expect(requests).toEqual([`GET ${path}`, `DELETE ${path}/Broker`]);
    await page.getByRole('tab', { name: 'Source', exact: true }).click();
    await expect(sel.locator('option')).toHaveText(predefined);
    await expect(sel).toBeEnabled();
    expect(requests).toEqual([`GET ${path}`, `DELETE ${path}/Broker`, `GET ${path}`]);
});

test('dot-segment names can be loaded without issuing a normalized write', async ({ page }) => {
    const writes: string[] = [];
    page.on('request', req => {
        const path = new URL(req.url()).pathname;
        if (path.startsWith('/api/connectors/jms/') && ['PUT', 'DELETE'].includes(req.method())) writes.push(path);
    });
    const names = ['.', '..'];
    const templates: Templates = new Map(names.map(name => [name, template(`factory${name}`)]));
    const picker = await openPanel(page, 'JMS Listener', templates);
    const action = (name: string) => picker.locator('..').getByRole('button', { name, exact: true });
    const dialog = page.getByRole('dialog');
    const button = (name: string) => dialog.getByRole('button', { name, exact: true });

    for (const name of names) {
        await picker.selectOption(name);
        await action('Load').click();
        await button('Load').click();
        await expect(page.locator('[data-fkey="connectionFactoryClass"]').first()).toHaveValue(`factory${name}`);

        await action('Delete').click();
        await expect(dialog).toContainText('Use the Swing client to delete it.');
        await button('Close').last().click();

        await action('Save').click();
        await expect(dialog.getByRole('textbox')).toHaveValue(name);
        await dialog.getByRole('textbox').press('Enter');
        await expect(dialog).toContainText('Please enter a different template name.');
        await button('OK').click();
        await expect(dialog.getByRole('textbox')).toHaveValue('');
        await button('Cancel').click();
    }
    expect(writes).toEqual([]);
    expect([...templates.keys()]).toEqual(names);
});
