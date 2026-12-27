import { makeChannel } from './connector-fixtures.js';

const PKG = 'com.mirth.connect.plugins.datatypes.delimited';
export const properties = (widths: any = null, names: any = null) => ({
    '@class': `${PKG}.DelimitedDataTypeProperties`, '@version': '4.6.0', future: { keep: 'unknown' },
    serializationProperties: { '@class': `${PKG}.DelimitedSerializationProperties`, '@version': '4.6.0', columnDelimiter: ',', recordDelimiter: '\\n', columnWidths: widths, columnNames: names, quoteToken: '"', quoteEscapeToken: '\\', escapeWithDoubleQuote: true, numberedRows: false, ignoreCR: true, future: '17' },
    deserializationProperties: { '@class': `${PKG}.DelimitedDeserializationProperties`, '@version': '4.6.0', columnDelimiter: ',', recordDelimiter: '\\n', columnWidths: widths, quoteToken: '"', quoteEscapeToken: '\\', escapeWithDoubleQuote: true },
});
export function fixture() {
    const channel = makeChannel('delimited-arrays');
    for (const connector of [channel.sourceConnector, channel.destinationConnectors.connector[0]]) {
        for (const transformer of [connector.transformer, connector.responseTransformer].filter(Boolean)) {
            for (const side of ['inbound', 'outbound']) {
                transformer[`${side}DataType`] = 'DELIMITED';
                transformer[`${side}Properties`] = properties();
            }
        }
    }
    return channel;
}
