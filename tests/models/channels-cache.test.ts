// @vitest-environment jsdom
import { expect, test } from 'vitest';
import { channels as api } from '../../web-administrator/client/core/api.js';
import { CASES, makeChannel } from '../../e2e/connector-fixtures.js';
import { installEngine } from '../engine.js';

test('filtered channel lists and current definitions use one XML read each and preserve exact text through save', async () => {
    const ids = ['c024448d-2534-4d50-90c4-9b58ed9a815b', '8ba5cd50-2812-4337-a82e-2e7ad8c4a30e'];
    const reader = CASES.find(connector => connector.name === 'File Reader')!;
    const channels = ids.map((id, index) => {
        const source = { transportName: reader.name, properties: { ...reader.properties(), fileFilter: index ? '1.0' : '1.00' } };
        const channel = makeChannel(id, { source });
        channel.description = 'first\r\nsecond\x1fthird';
        return channel;
    });
    const requests = await installEngine({
        'GET /channels': () => ({ list: { channel: [channels[1], channels[0]] } }),
        [`GET /channels/${ids[0]}`]: () => ({ channel: { ...channels[0], name: 'null', revision: 4 } }),
        [`PUT /channels/${ids[0]}`]: true,
    });
    const list = await api.list(ids, true);
    const current = await api.get(ids[0]);
    await api.update(ids[0], { ...current, name: 'Edited file reader' });
    expect(requests.filter(r => r.method() === 'GET').map(r => {
        const url = new URL(r.url());
        return [url.pathname + url.search, r.headers().accept];
    })).toEqual([
        [`/api/channels?channelId=${ids[0]}&channelId=${ids[1]}&pollingOnly=true`, 'application/xml'],
        [`/api/channels/${ids[0]}`, 'application/xml']
    ]);
    expect(list.map((channel: any) => [channel.id, channel.revision, channel.sourceConnector.properties.fileFilter]))
        .toEqual([[ids[1], 3, '1.0'], [ids[0], 3, '1.00']]);
    expect(current).toMatchObject({
        id: ids[0], name: 'null', revision: 4, description: channels[0].description,
        sourceConnector: { enabled: true, properties: { fileFilter: '1.00', anonymous: true } }
    });
    expect(list[1].description).toBe(channels[0].description);
    const writes = requests.filter(r => r.method() === 'PUT');
    expect(writes).toHaveLength(1);
    expect(new URL(writes[0].url()).pathname).toBe('/api/channels/' + ids[0]);
    expect(writes[0].headers()['content-type']).toBe('application/xml');
    const savedXml = writes[0].postData();
    expect(savedXml).toContain('<name>Edited file reader</name>');
    expect(savedXml).toContain('<description>first&#13;&#10;second&#31;third</description>');
});
