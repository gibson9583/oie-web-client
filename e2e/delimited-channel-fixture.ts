import { makeChannel } from './connector-fixtures.js';

export function legacyChannel() {
    const channel = makeChannel('copy-delimited');
    channel.name = 'Legacy Delimited';
    channel.exportData = { metadata: { enabled: true } };
    for (const connector of [channel.sourceConnector, channel.destinationConnectors.connector[0]]) {
        for (const transformer of [connector.transformer, connector.responseTransformer].filter(Boolean)) {
            for (const side of ['inbound', 'outbound']) {
                transformer[`${side}DataType`] = 'DELIMITED';
                transformer[`${side}Properties`] = {
                    '@class': 'com.mirth.connect.plugins.datatypes.delimited.DelimitedDataTypeProperties',
                    '@version': '4.6.0', future: { keep: true },
                    serializationProperties: { columnWidths: null, columnNames: '', unknown: 42 },
                    deserializationProperties: { columnWidths: { int: [] }, optional: null },
                };
            }
        }
    }
    channel.sourceConnector.transformer.outboundProperties.serializationProperties.columnWidths = '5,3';
    channel.sourceConnector.transformer.outboundProperties.serializationProperties.columnNames = 'ª,µ,º';
    channel.destinationConnectors.connector[0].transformer.inboundProperties.serializationProperties.columnWidths = { int: 7, '@class': 'int-array', '@future': 'keep' };
    return channel;
}

export function expectNormalized(expect: (value: unknown) => any, channel: any, input: 'json' | 'xml' = 'json') {
    const destination = Array.isArray(channel.destinationConnectors.connector)
        ? channel.destinationConnectors.connector[0] : channel.destinationConnectors.connector;
    for (const connector of [channel.sourceConnector, destination]) {
        for (const transformer of [connector.transformer, connector.responseTransformer].filter(Boolean)) {
            for (const side of ['inbound', 'outbound']) {
                const props = transformer[`${side}Properties`];
                expect(props.future).toEqual({ keep: input === 'xml' ? 'true' : true });
                expect(props.serializationProperties.unknown).toBe(input === 'xml' ? '42' : 42);
                expect(props.deserializationProperties).toEqual({ optional: input === 'xml' ? '' : null });
                if (transformer === channel.sourceConnector.transformer && side === 'outbound') {
                    expect(props.serializationProperties.columnWidths).toEqual({ int: [5, 3] });
                    expect(props.serializationProperties.columnNames).toEqual({ string: ['ª', 'µ', 'º'] });
                } else {
                    expect(props.serializationProperties).not.toHaveProperty('columnNames');
                    if (transformer === destination.transformer && side === 'inbound') {
                        expect(props.serializationProperties.columnWidths).toEqual({ int: 7, '@class': 'int-array', '@future': 'keep' });
                    } else expect(props.serializationProperties).not.toHaveProperty('columnWidths');
                }
            }
        }
    }
}

export const bundledLibrary = {
    id: 'bundled-delimited', name: 'Bundled Delimited', revision: 0, includeNewChannels: false,
    enabledChannelIds: { string: ['copy-delimited'] }, disabledChannelIds: null, codeTemplates: null,
};

export function delimitedFixture(channels: any[] = [], overrides: Record<string, any> = {}) {
    const writes: any[] = [];
    const events: string[] = [];
    const fixtures = {
        'GET /channels': () => ({ list: { channel: channels } }),
        'GET /channels/*': (request: any) => {
            const id = decodeURIComponent(new URL(request.url()).pathname.split('/').at(-1)!);
            const channel = channels.find(channel => channel.id === id);
            return channel ? { channel } : { __status: 404, body: { error: 'Channel not found' } };
        },
        'GET /codeTemplateLibraries': { list: { codeTemplateLibrary: [] } },
        'POST /codeTemplateLibraries/_bulkUpdate': () => {
            events.push('library');
            return { codeTemplateLibrarySaveResult: { librariesSuccess: true, overrideNeeded: false, codeTemplateResults: {} } };
        },
        'PUT /channels/*': (request: any) => { events.push('import'); writes.push(request.postDataJSON().channel); return true; },
        'POST /channels': (request: any) => { events.push('create'); writes.push(request.postDataJSON().channel); return true; },
        ...overrides,
    };
    return { fixtures, writes, events };
}
