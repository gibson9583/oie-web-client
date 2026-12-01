import type { Request } from '@playwright/test';
import { expect, test } from './base.js';
import { mockEngine } from './mock.js';

const id = 'jms-channel-exact-text';
const route = `/channels/${id}`;
const listenerClass = 'com.mirth.connect.connectors.jms.JmsReceiverProperties';
const senderClass = 'com.mirth.connect.connectors.jms.JmsDispatcherProperties';
const wantsXml = (request: Request) => request.headers().accept === 'application/xml';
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

test('channel reads recover Java JMS strings coerced by the stock JSON bridge', async ({ page }) => {
    const channel = { id, name: 'Exact JMS', revision: 3, sourceConnector: { properties: {
        '@class': listenerClass, connectionFactoryClass: 1, username: false, password: null, destinationName: 'open\nclose',
        connectionProperties: { '@class': 'linked-hash-map', entry: [{ string: [1, 1] }, { string: [false, null] }] }
    } }, destinationConnectors: { connector: { properties: { '@class': senderClass, template: 1 } } } };
    let xmlRevision = 3;
    const formats: string[] = [];
    await mockEngine(page, { [`GET ${route}`]: (request: Request) => {
        formats.push(wantsXml(request) ? 'xml' : 'json');
        return wantsXml(request) ? jmsChannelXml('1.00', xmlRevision) : { channel };
    } });
    await page.goto('/events');
    const read = () => page.evaluate(async channelId => (await import(String('/core/api.js'))).channels.get(channelId), id);
    const result = await read();
    const source = result.sourceConnector.properties;
    expect([source.connectionFactoryClass, source.username, source.password, source.destinationName]).toEqual(['1.00', 'false', 'null', 'open\r\nclose']);
    expect(source.connectionProperties.entry.map((entry: { string: string[] }) => entry.string)).toEqual([['1.00', '1.00'], ['false', 'null']]);
    expect(result.destinationConnectors.connector.properties.template).toBe('1.00');
    expect(formats).toEqual(['json', 'xml']);
    xmlRevision = 4;
    await expect(read()).rejects.toThrow('Channel changed while reading JMS connection settings.');
});

test('native JMS references survive channel and list fallback and unrelated channel writes', async ({ page }) => {
    const wire = jmsChannelXml('first&#xd;second&#x1f;last');
    const error = { __status: 500, body: { message: 'Request failed.', status: '500' } };
    const writes: { method: string, type: string | undefined, body: string | null }[] = [];
    function captureWrite(request: Request) {
        writes.push({ method: request.method(), type: request.headers()['content-type'], body: request.postData() });
        return true;
    }
    await mockEngine(page, {
        [`GET ${route}`]: (request: Request) => wantsXml(request) ? wire : error,
        'GET /channels?pollingOnly=false': (request: Request) => wantsXml(request) ? `<list>${wire}${normalChannelXml}</list>` : error,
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

test('channel list recovers settings from one XML read of the same selection', async ({ page }) => {
    const otherId = 'jms-channel-exact-text-other';
    const ordinary = (channelId: string, connectionFactoryClass: string | null) => ({ id: channelId, name: 'Exact JMS', revision: 3,
        sourceConnector: { properties: { '@class': listenerClass, connectionFactoryClass } } });
    const json = { list: { channel: [ordinary(id, null), ordinary(otherId, null)] } };
    const queries: Array<{ params: string, xml: boolean }> = [];
    await mockEngine(page, { 'GET /channels': (request: Request) => {
        queries.push({ params: new URL(request.url()).search, xml: wantsXml(request) });
        return wantsXml(request) ? `<list>${jmsChannelXml('1.00', 3, otherId)}${jmsChannelXml('1.00')}</list>` : json;
    } });
    await page.goto('/events');
    const result = await page.evaluate(async ids => (await import(String('/core/api.js'))).channels.list(ids, true), [id, otherId]);
    expect(result.map((channel: { id: string }) => channel.id)).toEqual([id, otherId]);
    expect(result.map((channel: any) => channel.sourceConnector.properties.connectionFactoryClass)).toEqual(['1.00', '1.00']);
    expect(queries.map(({ xml }) => xml)).toEqual([false, true]);
    expect(queries[0].params).toBe(`?channelId=${id}&channelId=${otherId}&pollingOnly=true`);
    expect(queries[0].params).toBe(queries[1].params);
});
