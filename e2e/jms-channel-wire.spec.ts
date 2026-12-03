import type { Download, Request } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { expect, test } from './base.js';
import { mockEngine } from './mock.js';
import { CASES, fixtureDestinations, makeChannel } from './connector-fixtures.js';

const id = 'jms-channel-exact-text';
const route = `/channels/${id}`;
const listenerClass = 'com.mirth.connect.connectors.jms.JmsReceiverProperties';
const senderClass = 'com.mirth.connect.connectors.jms.JmsDispatcherProperties';
const normalChannelXml = '<channel version="4.7.0"><id>other</id><name>Other</name><revision>2</revision><sourceConnector><enabled>true</enabled></sourceConnector></channel>';

function jmsChannelXml(mapValue: string, revision = 3, channelId = id) {
    return `<channel version="4.7.0"><id>${channelId}</id><name>Exact JMS</name><revision>${revision}</revision>
        <description>1.00</description>
        <sourceConnector><metaDataId>0</metaDataId><enabled>true</enabled><properties class="${listenerClass}" version="4.7.0">
            <useJndi>false</useJndi><connectionFactoryClass>1.00</connectionFactoryClass>
            <username>false</username><password>null</password><destinationName>open&#13;&#10;close</destinationName>
            <connectionProperties class="linked-hash-map"><entry><string>1.00</string><string>${mapValue}</string></entry>
            <entry><string>false</string><string>null</string></entry></connectionProperties>
        </properties></sourceConnector>
        <destinationConnectors><connector><metaDataId>1</metaDataId><enabled>false</enabled>
            <properties class="${senderClass}" version="4.7.0"><template>1.00</template></properties>
        </connector></destinationConnectors></channel>`;
}

test('one channel read preserves exact strings and reads one revision at a time', async ({ page }) => {
    let revision = 3;
    const accepts: string[] = [];
    await mockEngine(page, { [`GET ${route}`]: (request: Request) => {
        accepts.push(request.headers().accept);
        return jmsChannelXml('1.00', revision);
    } });
    await page.goto('/events');
    const read = () => page.evaluate(async channelId => (await import(String('/core/api.js'))).channels.get(channelId), id);
    const result = await read();
    const source = result.sourceConnector.properties;
    expect([source.connectionFactoryClass, source.username, source.password, source.destinationName]).toEqual(['1.00', 'false', 'null', 'open\r\nclose']);
    expect(source.connectionProperties.entry.map((entry: { string: string[] }) => entry.string)).toEqual([['1.00', '1.00'], ['false', 'null']]);
    expect(result.destinationConnectors.connector.properties.template).toBe('1.00');
    expect(result.revision).toBe(3);
    revision = 4;
    expect((await read()).revision).toBe(4);
    expect(accepts).toEqual(['application/xml', 'application/xml']);
});

test('native JMS references survive channel and list reads and unrelated channel writes', async ({ page }) => {
    const wire = jmsChannelXml('first&#xd;second&#x1f;last');
    const writes: { method: string, type: string | undefined, body: string | null }[] = [];
    function captureWrite(request: Request) {
        writes.push({ method: request.method(), type: request.headers()['content-type'], body: request.postData() });
        return true;
    }
    await mockEngine(page, {
        [`GET ${route}`]: wire,
        'GET /channels?pollingOnly=false': `<list>${wire}${normalChannelXml}</list>`,
        [`PUT ${route}`]: captureWrite,
        'POST /channels': captureWrite
    });
    await page.goto('/events');
    const result = await page.evaluate(async channelId => {
        const { channels } = await import(String('/core/api.js'));
        const model = await channels.get(channelId);
        const list = await channels.list(undefined, false);
        await channels.update(channelId, { ...model, description: 'An unrelated edit' });
        await channels.create({ ...model, id: 'copy' });
        return { model, list };
    }, id);
    const source = result.model.sourceConnector.properties;
    expect(source.connectionProperties.entry[0].string).toEqual(['1.00', 'first\rsecond\x1flast']);
    expect(source.destinationName).toBe('open\r\nclose');
    expect(result.list.map((channel: { id: string }) => channel.id)).toEqual([id, 'other']);
    expect(result.list[0].sourceConnector.properties).toEqual(source);
    expect(result.list[1]).toMatchObject({ revision: 2, sourceConnector: { enabled: true } });
    expect(writes.map(write => [write.method, write.type])).toEqual([['PUT', 'application/xml'], ['POST', 'application/xml']]);
    for (const write of writes) {
        expect(write.body).toContain('<string>first&#13;second&#31;last</string>');
        expect(write.body).toContain('<destinationName>open&#13;&#10;close</destinationName>');
    }
    expect(writes[0].body).toContain('<description>An unrelated edit</description>');
    expect(writes[1].body).toContain('<description>1.00</description>');
});

test('shared JMS destination settings stay read-only and retain their reference on a channel save', async ({ page }) => {
    // Stock 4.7 retries this cyclic synchronized map in reference mode. A
    // second destination sharing the first one's properties gets this path.
    const alias = { '@class': senderClass, '@reference': '../../connector/properties' };
    const sync = 'java.util.Collections$SynchronizedMap';
    const connectionProperties = {
        '@class': sync, '@serialization': 'custom',
        'java.util.Collections_-SynchronizedMap': { default: {
            m: { '@class': 'linked-hash-map', entry: { string: ['brokerURL', 'tcp://broker:61616'] } },
            mutex: { '@class': sync, '@reference': '../../..' }
        } }
    };
    let channel = makeChannel(id, { destination: { transportName: 'JMS Sender', properties: {
        '@class': senderClass, '@version': '4.7.0', useJndi: false, connectionFactoryClass: 'cf.Shared',
        connectionProperties, destinationName: 'orders', template: '${message.encodedData}'
    } } });
    const [first] = channel.destinationConnectors.connector;
    channel.destinationConnectors.connector.push({ ...first, metaDataId: 2, name: 'Second', properties: alias });
    channel.nextMetaDataId = 3;
    let channelWrites = 0;
    const templateWrites: string[] = [];
    page.on('request', req => {
        if (req.method() !== 'GET' && new URL(req.url()).pathname.includes('/connectors/jms/templates')) {
            templateWrites.push(req.method());
        }
    });
    await mockEngine(page, {
        [`GET ${route}`]: () => ({ channel }),
        'GET /connectors/jms/templates': { 'linked-hash-map': {} },
        [`PUT ${route}`]: (req: Request) => {
            channel = req.postDataJSON().channel;
            channelWrites++;
            return true;
        }
    });
    await page.goto(`${route}/edit`);
    await page.getByRole('tab', { name: 'Destinations', exact: true }).click();
    const factory = page.locator('input[data-fkey="connectionFactoryClass"]');
    const template = page.getByRole('combobox', { name: 'Connection Template' });
    await expect(factory).toHaveValue('cf.Shared');
    await expect(page.getByPlaceholder('Value', { exact: true })).toHaveValue('tcp://broker:61616');
    await expect(template).toBeEnabled();
    await page.getByRole('cell', { name: 'JMS Sender', exact: true }).nth(1).click();
    await expect(page.getByText('This connector shares another connector’s settings.', { exact: false })).toBeVisible();
    await expect(factory).toHaveCount(0);
    await expect(template).toHaveCount(0);
    const errorDialog = page.getByRole('dialog', { name: 'Error', exact: true });
    await page.getByRole('button', { name: 'Export Connector', exact: true }).click();
    await expect(errorDialog).toContainText('Transfer the whole channel');
    await errorDialog.getByRole('button', { name: 'Close', exact: true }).last().click();
    // A connector-only JSON file made by an older client has no settings
    // owner. Loading it must never bind to the same position in a new channel.
    const chooser = page.waitForEvent('filechooser');
    await page.getByRole('button', { name: 'Import Connector', exact: true }).click();
    await (await chooser).setFiles({ name: 'Second.json', mimeType: 'application/json',
        buffer: Buffer.from(JSON.stringify({ connector: channel.destinationConnectors.connector[1] })) });
    await expect(errorDialog).toContainText('Transfer the whole channel');
    await errorDialog.getByRole('button', { name: 'Close', exact: true }).last().click();
    await expect(page.locator('.dest-grid').getByRole('cell', { name: 'JMS Sender', exact: true })).toHaveCount(2);
    await page.getByRole('tab', { name: 'Summary', exact: true }).click();
    await page.getByPlaceholder('Describe what this channel does…').fill('Unrelated description change');
    await page.getByRole('button', { name: 'Save Changes', exact: true }).click();
    await expect.poll(() => channelWrites).toBe(1);
    expect(channel.description).toBe('Unrelated description change');
    const [original, shared] = channel.destinationConnectors.connector;
    expect(original.properties.connectionProperties).toEqual(connectionProperties);
    expect(shared.properties).toEqual(alias);
    expect(templateWrites).toEqual([]);
});

// A restored channel can have two independent senders and a third that
// shares the second sender's settings. Stock XStream binds by XML position.
function sharedSenderChannel() {
    const sender = CASES.find(connector => connector.name === 'JMS Sender')!;
    const channel = makeChannel(id, { destination: { transportName: sender.name, properties: sender.properties() } });
    const [first] = fixtureDestinations(channel);
    first.name = 'A';
    first.properties.connectionFactoryClass = 'factory.A';
    const second = structuredClone(first);
    second.metaDataId = 2;
    second.name = 'B';
    second.properties.connectionFactoryClass = 'factory.B';
    const sync = 'java.util.Collections$SynchronizedMap';
    second.properties.connectionProperties = {
        '@class': sync, '@serialization': 'custom', 'java.util.Collections_-SynchronizedMap': { default: {
            m: { '@class': 'linked-hash-map', entry: { string: ['brokerURL', 'tcp://B.example:61616'] } },
            mutex: { '@class': sync, '@reference': '../../..' }
        } }
    };
    const third = { ...structuredClone(second), metaDataId: 3, name: 'C',
        properties: { '@class': senderClass, '@reference': '../../connector[2]/properties' } };
    channel.destinationConnectors.connector = [first, second, third];
    channel.nextMetaDataId = 4;
    return channel;
}

for (const action of ['Save Changes', 'Export Channel']) {
    for (const change of ['move owner up', 'move owner after alias', 'delete owner']) {
        test(`${action} keeps shared JMS settings bound to the original owner: ${change}`, async ({ page }) => {
            const channel = sharedSenderChannel();
            const writes: any[] = [];
            const downloads: Download[] = [];
            if (action === 'Export Channel') {
                await page.addInitScript(() => Reflect.deleteProperty(window, 'showSaveFilePicker'));
                page.on('download', file => downloads.push(file));
            }
            await mockEngine(page, {
                [`GET ${route}`]: () => ({ channel }),
                [`PUT ${route}`]: (req: Request) => { writes.push(req.postDataJSON().channel); return true; }
            });
            await page.goto(`${route}/edit`);
            await page.getByRole('tab', { name: 'Destinations', exact: true }).click();
            await page.locator('.dest-grid').getByRole('cell', { name: 'JMS Sender', exact: true }).nth(1).click();
            if (change === 'delete owner') {
                await page.getByRole('button', { name: 'Delete Destination', exact: true }).click();
                await page.getByRole('dialog').getByRole('button', { name: 'Delete', exact: true }).click();
            } else {
                const button = change === 'move owner up' ? 'Move Dest. Up' : 'Move Dest. Down';
                await page.getByRole('button', { name: button, exact: true }).click();
            }
            await page.getByRole('button', { name: action, exact: true }).click();
            if (change === 'move owner up') {
                let transferred;
                if (action === 'Export Channel') {
                    await expect.poll(() => downloads.length).toBe(1);
                    transferred = JSON.parse(await readFile(await downloads[0].path(), 'utf8')).channel;
                    expect(writes).toHaveLength(0);
                } else {
                    await expect.poll(() => writes.length).toBe(1);
                    transferred = writes[0];
                }
                const [owner, other, alias] = fixtureDestinations(transferred);
                expect([owner.name, other.name, alias.name]).toEqual(['B', 'A', 'C']);
                expect(owner.properties.connectionFactoryClass).toBe('factory.B');
                expect(other.properties.connectionFactoryClass).toBe('factory.A');
                expect(alias.properties['@reference']).toMatch(/^(?:\.\.\/\.\.\/|\/channel\/destinationConnectors\/)connector(?:\[1\])?\/properties$/);
            } else {
                await expect(page.getByRole('dialog', { name: 'Error', exact: true })).toContainText(/referenc|shared/i);
                expect(writes).toHaveLength(0);
                expect(downloads).toHaveLength(0);
            }
        });
    }
}

for (const change of ['edit', 'load']) {
    test(`a source property ${change} preserves the destination's shared broker settings`, async ({ page }) => {
        const sync = 'java.util.Collections$SynchronizedMap';
        const broker = ['brokerURL', 'tcp://shared.example:61616'];
        const connector = (name: string, map: object) => ({ transportName: name, properties: {
            ...CASES.find(connector => connector.name === name)!.properties(), connectionProperties: map
        } });
        let channel = makeChannel(id, {
            source: connector('JMS Listener', {
                '@class': sync, '@serialization': 'custom', 'java.util.Collections_-SynchronizedMap': { default: {
                    m: { '@class': 'linked-hash-map', entry: { string: broker } }, mutex: { '@class': sync, '@reference': '../../..' }
                } }
            }),
            destination: connector('JMS Sender', { '@class': 'linked-hash-map',
                '@reference': '../../../../sourceConnector/properties/connectionProperties/java.util.Collections_-SynchronizedMap/default/m' })
        });
        const writes: any[] = [], copies: any[] = [];
        await mockEngine(page, {
            [`GET ${route}`]: () => ({ channel }),
            [`PUT ${route}`]: (req: Request) => {
                channel = req.postDataJSON().channel;
                writes.push(channel);
                return true;
            },
            'GET /connectors/jms/templates': { 'linked-hash-map': {} },
            'PUT /connectors/jms/templates/Copy': (req: Request) => {
                copies.push(req.postDataJSON()['com.mirth.connect.connectors.jms.JmsConnectorProperties']);
                return { set: { string: 'Copy' } };
            }
        });
        await page.goto(`${route}/edit`);
        await page.getByRole('tab', { name: 'Source', exact: true }).click();
        const value = page.getByPlaceholder('Value', { exact: true }).first();
        const picker = page.getByRole('combobox', { name: 'Connection Template' });
        await expect(value).toHaveValue(broker[1]);
        if (change === 'edit') {
            await value.fill('tcp://edited.example:61616');
            await value.press('Enter');
        } else {
            await picker.selectOption('ActiveMQ');
            await picker.locator('..').getByRole('button', { name: 'Load', exact: true }).click();
            await page.getByRole('dialog').getByRole('button', { name: 'Load', exact: true }).click();
        }
        const newValue = change === 'edit' ? 'tcp://edited.example:61616' : 'failover:(tcp://localhost:61616)?maxReconnectAttempts=0';
        await expect(value).toHaveValue(newValue);
        await page.getByRole('tab', { name: 'Destinations', exact: true }).click();
        await expect(value).toHaveValue(broker[1]);
        await picker.locator('..').getByRole('button', { name: 'Save', exact: true }).click();
        const dialog = page.getByRole('dialog');
        await dialog.getByRole('textbox').fill('Copy');
        await dialog.getByRole('button', { name: 'OK', exact: true }).click();
        await expect(picker).toHaveValue('Copy');
        const independent = { '@class': 'linked-hash-map', entry: [{ string: broker }] };
        expect(copies.map(copy => copy.connectionProperties)).toEqual([independent]);
        await page.getByRole('button', { name: 'Save Changes', exact: true }).click();
        await expect.poll(() => writes.length).toBe(1);
        expect(fixtureDestinations(channel)[0].properties.connectionProperties).toEqual(independent);
        expect(channel.sourceConnector.properties.connectionProperties.entry[0].string).toEqual(['brokerURL', newValue]);
    });
}

test('one filtered XML list preserves engine order and exact JMS settings', async ({ page }) => {
    const ids = ['c024448d-2534-4d50-90c4-9b58ed9a815b', '8ba5cd50-2812-4337-a82e-2e7ad8c4a30e'];
    const queries: Array<{ params: string, accept: string }> = [];
    await mockEngine(page, { 'GET /channels': (request: Request) => {
        queries.push({ params: new URL(request.url()).search, accept: request.headers().accept });
        return `<list>${jmsChannelXml('1.0', 4, ids[1])}${jmsChannelXml('1.00', 3, ids[0])}</list>`;
    } });
    await page.goto('/events');
    const result = await page.evaluate(async ids => (await import(String('/core/api.js'))).channels.list(ids, true), ids);
    expect(result.map((channel: any) => [channel.id, channel.revision, channel.sourceConnector.properties.connectionProperties.entry[0].string[1]]))
        .toEqual([[ids[1], 4, '1.0'], [ids[0], 3, '1.00']]);
    expect(queries).toEqual([{ params: `?channelId=${ids[0]}&channelId=${ids[1]}&pollingOnly=true`, accept: 'application/xml' }]);
});

// ObjectXMLSerializer starts the document again in reference mode when a Java
// object points back to itself (e.g. Collections.synchronizedMap's mutex).
test('XML reads consume the complete engine serialization exactly once', async ({ page }) => {
    const restart = '|__>==INVALID==<__|';
    const data = `<![CDATA[${restart}]]><!--${restart}--><?literal ${restart}?>`;
    const detail = jmsChannelXml(data);
    const ids = Array.from({ length: 36 }, (_, index) => `jms-${index}`);
    const rows = ids.map(channelId => jmsChannelXml(data, 3, channelId));
    const inventory = `<list>${rows.join('')}</list>`;
    const partialList = `<list>${rows.slice(0, 32).join('')}<channel><id>`;
    let wire = detail;
    await mockEngine(page, {
        [`GET ${route}`]: () => wire,
        'GET /channels?pollingOnly=false': partialList + restart + inventory
    });
    await page.goto('/events');
    const read = () => page.evaluate(async channelId => {
        const { getXml, channels } = await import(String('/core/api.js'));
        const raw = await getXml(`/channels/${channelId}`);
        const channel = await channels.get(channelId);
        return { raw, value: channel.sourceConnector.properties.connectionProperties.entry[0].string[1] };
    }, id);
    expect(await read()).toEqual({ raw: detail, value: restart });
    wire = `<channel><description>${data}</description><sourceConnector>` + restart + detail;
    expect(await read()).toEqual({ raw: detail, value: restart });
    const listed = await page.evaluate(async () => {
        const { channels } = await import(String('/core/api.js'));
        return (await channels.list(undefined, false)).map((channel: { id: string }) => channel.id);
    });
    expect(listed).toEqual(ids);
    wire = '<channel><sourceConnector>' + restart + '<channel><revision>';
    await expect(read()).rejects.toThrow('invalid channel XML');
});

for (const [label, separator, encoded] of [['tab', '\t', '&#9;'], ['line feed', '\n', '&#10;']]) {
    test(`channel writes retain a Java Properties key containing a ${label} alongside its space variant`, async ({ page }) => {
        const keys = [`broker${separator}URL`, 'broker URL'];
        const properties = `<connectionProperties class="properties"><property name="broker${encoded}URL">first</property><property name="broker URL">second</property></connectionProperties>`;
        const wire = normalChannelXml.replace('<enabled>true</enabled>', `<enabled>true</enabled><properties class="${listenerClass}">${properties}</properties>`);
        const writes: Array<{ type: string; body: string | null }> = [];
        function receive(request: Request) {
            writes.push({ type: request.headers()['content-type'], body: request.postData() });
            return true;
        }
        await mockEngine(page, { 'GET /channels/other': wire, 'PUT /channels/other': receive, 'POST /channels': receive });
        await page.goto('/events');
        const names = await page.evaluate(async () => {
            const { channels } = await import(String('/core/api.js'));
            const channel = await channels.get('other');
            await channels.update('other', { ...channel, description: 'Changed' });
            await channels.create({ ...channel, id: 'copy' });
            return channel.sourceConnector.properties.connectionProperties.property.map((p: { '@name': string }) => p['@name']);
        });
        expect(names).toEqual(keys);
        expect(writes).toHaveLength(2);
        for (const write of writes) {
            expect(write.type).toBe('application/xml');
            expect(write.body).toContain(properties);
        }
    });
}
