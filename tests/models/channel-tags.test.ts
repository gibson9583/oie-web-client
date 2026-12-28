// @vitest-environment jsdom
import { expect, test } from 'vitest';
import api from '@oie/web-api';
import { makeChannel } from '../../e2e/connector-fixtures.js';
import { loadChannelForEdit } from '../../web-administrator/client/core/channel-save.js';
import { persistChannelEdits, persistChannelModel } from '../../web-administrator/client/react/channel-persistence.js';
import { installEngine, type EngineRequest } from '../engine.js';

const channelXml = `<channel><id>xml-tags</id><exportData><channelTags>
  <channelTag><id>tag-negzero</id><name>-0</name><channelIds><string>xml-tags</string></channelIds></channelTag>
  <channelTag><id>tag-null</id><name>null</name><channelIds><string>xml-tags</string></channelIds></channelTag>
</channelTags></exportData></channel>`;
const tags = [
    { id: 'tag-negzero', name: '-0', channelIds: { string: ['xml-tags'] } },
    { id: 'tag-null', name: 'null', channelIds: { string: ['xml-tags'] } },
];

// Both paths consume the same editor model but only the classic editor also
// flushes carried library & dependency changes via persistChannelEdits.
for (const [surface, persist] of [['edit', persistChannelEdits], ['guided', persistChannelModel]] as const) {
    for (const [label, failure, message] of [
        ['unavailable', { __status: 503, body: 'channel unavailable' }, 'channel unavailable'],
        ['empty', '', 'channel was removed'],
        ['wrong root', '<error/>', 'invalid channel XML'],
        ['duplicate ID', channelXml.replace('tag-null', 'tag-negzero'), 'invalid channel tag XML'],
        ['missing name', channelXml.replace('<name>null</name>', ''), 'invalid channel tag XML'],
    ] as const) {
        test(`${surface} keeps tag edits for retry after ${label}`, async () => {
            let channel = makeChannel('xml-tags');
            channel.exportData = { ...channel.exportData, channelTags: { channelTag: structuredClone(tags) } };
            let failing = false;
            const requests = await installEngine({
                'GET /channels/xml-tags': () => failing ? failure : { channel },
                'GET /server/channelTags': () => failing ? { __status: 503 } : { set: { channelTag: tags } },
                'PUT /channels/xml-tags': (request: EngineRequest) => {
                    channel = request.postDataJSON().channel;
                    return true;
                },
            });
            const writes = () => requests.filter(request => request.method() !== 'GET'
                && new URL(request.url()).pathname !== '/api/javascript/_validate');
            const draft = await loadChannelForEdit('xml-tags');
            draft.name = 'Retained tag edit';
            failing = true;
            await expect(persist(draft)).rejects.toThrow(message);
            expect(writes()).toHaveLength(0);
            expect(draft.name).toBe('Retained tag edit');
            expect(requests.map(request => request.headers().accept)).toEqual([
                expect.stringContaining('application/xml'), expect.stringContaining('application/xml'),
            ]);
            failing = false;
            await expect(persist(draft)).resolves.toBe(true);
            expect(writes().map(r => r.method() + ' ' + new URL(r.url()).pathname)).toEqual(['PUT /api/channels/xml-tags']);
            expect(writes()[0].postDataJSON().channel).toMatchObject({
                name: 'Retained tag edit',
                exportData: { channelTags: { channelTag: tags.map(({ id, name }) => ({ id, name })) } },
            });
            await expect(persist(draft)).resolves.toBe(true);
            expect(writes().map(r => r.method() + ' ' + new URL(r.url()).pathname)).toEqual(['PUT /api/channels/xml-tags']);
        });
    }
}

for (const [label, xml] of [
    ['empty', ''],
    ['wrong root', '<error/>'],
    ['missing name', '<set><channelTag><id>missing-name</id></channelTag></set>'],
    ['duplicate ID', '<set><channelTag><id>duplicate</id><name>a</name></channelTag><channelTag><id>duplicate</id><name>b</name></channelTag></set>'],
]) {
    test('tag API rejects ' + label, async () => {
        const requests = await installEngine({ 'GET /server/channelTags': xml });
        await expect(api.server.channelTags()).rejects.toThrow('Engine returned invalid channel tag XML');
        expect(requests).toHaveLength(1);
        expect(requests[0].headers().accept).toContain('application/xml');
    });
}

test('channel tag fallback rejects XML belonging to another channel', async () => {
    await installEngine({ 'GET /channels/xml-tags': channelXml.replace('<id>xml-tags</id>', '<id>other</id>') });
    await expect(api.channels.tags('xml-tags')).rejects.toThrow('Engine returned invalid channel tag XML');
});

test('channel tag XML round-trips Java strings and membership', async () => {
    await installEngine({ 'GET /channels/xml-tags': channelXml });
    await expect(api.channels.tags('xml-tags')).resolves.toEqual(tags);
});
