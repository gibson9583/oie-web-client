import { makeChannel } from './connector-fixtures.js';

export function responseTypes(prepare?: (channel: any) => void) {
    let channel = makeChannel('response-types');
    const first = ([] as any[]).concat(channel.destinationConnectors.connector)[0];
    first.name = 'Primary';
    const second = structuredClone(first);
    second.metaDataId = 2;
    second.name = 'Secondary';
    second.enabled = false;
    channel.nextMetaDataId = 3;
    channel.destinationConnectors.connector = [first, second];
    for (const dest of [first, second]) {
        dest.responseTransformer.inboundDataType = 'RAW';
        dest.responseTransformer.outboundDataType = 'RAW';
        dest.responseTransformer.inboundProperties = { '@class': 'com.mirth.connect.plugins.datatypes.raw.RawDataTypeProperties' };
        dest.responseTransformer.outboundProperties = { '@class': 'com.mirth.connect.plugins.datatypes.raw.RawDataTypeProperties' };
        dest.responseTransformer.futureSetting = { value: dest.name };
    }
    for (const transformer of [channel.sourceConnector.transformer, first.transformer, second.transformer]) {
        transformer.inboundDataType = 'RAW';
        transformer.outboundDataType = 'RAW';
        transformer.inboundProperties = { '@class': 'com.mirth.connect.plugins.datatypes.raw.RawDataTypeProperties' };
        transformer.outboundProperties = { '@class': 'com.mirth.connect.plugins.datatypes.raw.RawDataTypeProperties' };
    }
    channel.sourceConnector.transformer.inboundProperties.batchProperties = {
        '@class': 'com.mirth.connect.plugins.datatypes.raw.RawBatchProperties', '@version': '4.6.0',
        splitType: 'JavaScript', batchScript: '',
    };
    prepare?.(channel);
    const initial = structuredClone(channel);
    const writes: any[] = [];
    const fixtures = {
        'GET /channels/response-types': () => ({ channel }),
        'PUT /channels/response-types': (req: any) => {
            channel = req.postDataJSON().channel;
            writes.push(structuredClone(channel));
            return 'true';
        },
    };
    return { initial, writes, fixtures };
}
