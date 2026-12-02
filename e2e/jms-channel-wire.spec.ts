import type { Request } from '@playwright/test';
import { expect, test } from './base.js';
import { mockEngine } from './mock.js';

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
