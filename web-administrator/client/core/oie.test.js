/*
 * Tests for core/oie.js — runnable with `node client/core/oie.test.js`.
 * Focus: the transformer-template base64 codec. The engine annotates
 * Transformer.inboundTemplate / outboundTemplate with Base64StringConverter, so
 * those fields arrive as { '@encoding': 'base64', '$': <base64> } and must
 * round-trip byte-for-byte — including HL7 '\r' segment separators that XML
 * would otherwise normalize to '\n'.
 */

import { decodeChannelTemplates, encodeChannelTemplates, validateChannel, validateChannelStorageQueues } from './oie.js';
import { normalizeImportedChannelRecords, normalizeImportedConnectorProperties } from '../react/channel-settings.ts';

let pass = 0, fail = 0;
function eq(label, got, want) {
    if (got === want) { pass++; return; }
    fail++;
    console.error(`FAIL  ${label}\n  got:  ${JSON.stringify(got)}\n  want: ${JSON.stringify(want)}`);
}

// A representative HL7 template using real CR separators, plus a non-ASCII char
// to exercise UTF-8 handling.
const HL7 = 'MSH|^~\\&|EPIC|Süd\rPID|1||123^^^^MR\rOBX|1|NM|x||5';
// Independent reference base64 (Node Buffer) — also cross-checks the btoa-based
// encoder in oie.js produces standard, byte-identical base64.
const b64 = Buffer.from(HL7, 'utf8').toString('base64');

// Build a channel covering all transformer slots: source, destination, response.
const channelWire = () => ({
    sourceConnector: { transformer: { inboundTemplate: { '@encoding': 'base64', '$': b64 }, outboundTemplate: null } },
    destinationConnectors: {
        connector: [
            {
                transformer: { inboundTemplate: { '@encoding': 'base64', '$': b64 }, outboundTemplate: { '@encoding': 'base64', '$': b64 } },
                responseTransformer: { inboundTemplate: { '@encoding': 'base64', '$': b64 }, outboundTemplate: null }
            }
        ]
    }
});

// ---- decode: wrapper object -> plain text with CR preserved ----
const decoded = decodeChannelTemplates(channelWire());
eq('decode source inbound -> text', decoded.sourceConnector.transformer.inboundTemplate, HL7);
eq('decode keeps CR', decoded.sourceConnector.transformer.inboundTemplate.includes('\r'), true);
eq('decode keeps UTF-8', decoded.sourceConnector.transformer.inboundTemplate.includes('Süd'), true);
eq('decode dest response inbound', decoded.destinationConnectors.connector[0].responseTransformer.inboundTemplate, HL7);
eq('decode leaves null null', decoded.sourceConnector.transformer.outboundTemplate, null);

// ---- encode: plain text -> wrapper object ----
const plain = {
    sourceConnector: { transformer: { inboundTemplate: HL7, outboundTemplate: '' } },
    destinationConnectors: { connector: [{ transformer: { inboundTemplate: HL7, outboundTemplate: null } }] }
};
const encoded = encodeChannelTemplates(plain);
eq('encode wraps with @encoding', encoded.sourceConnector.transformer.inboundTemplate['@encoding'], 'base64');
eq('encode base64 matches', encoded.sourceConnector.transformer.inboundTemplate.$, b64);
eq('encode leaves empty string', encoded.sourceConnector.transformer.outboundTemplate, '');
eq('encode leaves null', encoded.destinationConnectors.connector[0].transformer.outboundTemplate, null);

// ---- full round-trip: decode(encode(x)) === x ----
const roundTrip = decodeChannelTemplates(encodeChannelTemplates({
    sourceConnector: { transformer: { inboundTemplate: HL7, outboundTemplate: null } },
    destinationConnectors: { connector: [] }
}));
eq('round-trip is byte-identical (CR intact)', roundTrip.sourceConnector.transformer.inboundTemplate, HL7);
const bomTemplate = '\uFEFF' + HL7;
const bomBase64 = Buffer.from(bomTemplate, 'utf8').toString('base64');
const bomChannel = { sourceConnector: { transformer: { inboundTemplate: { '@encoding': 'base64', '$': bomBase64 } } } };
const bomDecoded = decodeChannelTemplates(bomChannel);
eq('decode keeps leading U+FEFF', bomDecoded.sourceConnector.transformer.inboundTemplate, bomTemplate);
eq('save preserves the original UTF-8 bytes', encodeChannelTemplates(bomDecoded).sourceConnector.transformer.inboundTemplate.$, bomBase64);

// ---- safety: empty / malformed channels don't throw ----
eq('null channel ok', JSON.stringify(decodeChannelTemplates(null) ?? null), 'null');
eq('no transformers ok', JSON.stringify(encodeChannelTemplates({ sourceConnector: {} })), JSON.stringify({ sourceConnector: {} }));

// ---- validateChannel: a channel must keep an enabled destination (issue #57) ----
const NEEDS_ENABLED = 'At least one destination must be enabled';
const connector = (enabled) => ({ transportName: 'Channel Writer', enabled, properties: { '@class': 'x' } });
const withDests = (...dests) => ({ name: 'c', sourceConnector: connector(true), destinationConnectors: { connector: dests } });
eq('all destinations disabled -> problem', validateChannel(withDests(connector(false), connector(false))).includes(NEEDS_ENABLED), true);
eq('wire "false" string counts as disabled', validateChannel(withDests(connector('false'))).includes(NEEDS_ENABLED), true);
eq('one enabled destination -> ok', validateChannel(withDests(connector(false), connector(true))).includes(NEEDS_ENABLED), false);
eq('absent enabled flag means enabled', validateChannel(withDests(connector(undefined))).includes(NEEDS_ENABLED), false);
eq('no destinations reports the missing-destination problem instead', validateChannel(withDests()).includes(NEEDS_ENABLED), false);

for (const [age, valid] of [[0, true], [2147483647, true], [-1, false], [1.5, false], [2147483648, false]]) {
    const channel = withDests(connector(true));
    channel.exportData = { metadata: { pruningSettings: { pruneMetaDataDays: age, pruneContentDays: age } } };
    eq(`pruning age ${age}`, validateChannel(channel).length, valid ? 0 : 2);
}

function channelWithQueues(mode, source, destination) {
    const channel = withDests(connector(true), { ...connector(false), name: 'Archive' });
    channel.properties = { messageStorageMode: mode };
    channel.sourceConnector.properties.sourceConnectorProperties = source;
    channel.destinationConnectors.connector[1].properties.destinationConnectorProperties = destination;
    return channel;
}

// Swing's storage matrix includes queueing on a disabled destination.
const storageQueueMatrix = {
    DEVELOPMENT: [0, 0, 0, 0],
    PRODUCTION: [0, 0, 0, 0],
    RAW: [0, 0, 1, 1],
    METADATA: [0, 1, 1, 2],
    DISABLED: [0, 1, 1, 2]
};
const queueCombinations = [[false, false], [true, false], [false, true], [true, true]];
for (const [mode, expected] of Object.entries(storageQueueMatrix)) {
    for (const [index, [source, destination]] of queueCombinations.entries()) {
        const channel = channelWithQueues(mode, { respondAfterProcessing: !source }, { queueEnabled: destination });
        eq(`${mode}, source=${source}, disabled destination=${destination}`, validateChannel(channel).length, expected[index]);
    }
}

const sourceWarning = 'Disable source connector queueing before using Metadata message storage.';
const destinationWarning = 'Disable destination queueing before using Metadata message storage (Archive).';
const typedBoolean = text => ({ '@class': 'boolean', $: text });
// XStream distinguishes omitted settings from supplied records whose flags default to false.
for (const [source, destination, warnings, mode = 'METADATA'] of [
    [undefined, undefined, [], 'DISABLED'],
    [{}, { queueEnabled: 'FALSE' }, [sourceWarning]],
    ['  \n ', {}, [sourceWarning]],
    [null, {}, [sourceWarning]],
    [[], {}, []],
    [{ '@class': 'null' }, {}, []],
    [{ respondAfterProcessing: 'fAlSe' }, { queueEnabled: 'TrUe' }, [sourceWarning, destinationWarning]],
    [{ respondAfterProcessing: 'tRuE' }, { queueEnabled: 'TRUE' }, [destinationWarning]],
    [{ respondAfterProcessing: ' true ' }, { queueEnabled: ' true ' }, [sourceWarning]],
    [{ respondAfterProcessing: typedBoolean('FaLsE') }, { queueEnabled: typedBoolean('TrUe') }, [sourceWarning, destinationWarning]],
    [[{ respondAfterProcessing: [typedBoolean('false')] }], {}, [sourceWarning]],
    [{ respondAfterProcessing: [typedBoolean('true')] }, {}, []],
    [{ respondAfterProcessing: true }, [{ queueEnabled: [typedBoolean('true')] }], [destinationWarning]],
    [{ respondAfterProcessing: true }, [{ queueEnabled: [typedBoolean('false')] }], []],
    [null, [{ queueEnabled: [true] }], [sourceWarning, destinationWarning], ['METADATA']],
    [null, [{ queueEnabled: [true] }], [sourceWarning, destinationWarning], { $: 'METADATA' }],
    [null, [{ queueEnabled: [true] }], [], null],
    [null, [{ queueEnabled: [true] }], [], ['PRODUCTION']]
]) {
    const channel = channelWithQueues(mode, source, destination);
    const label = `queue flags mode=${JSON.stringify(mode)}, source=${JSON.stringify(source)}, destination=${JSON.stringify(destination)}`;
    const snapshot = JSON.stringify(channel);
    eq(label, JSON.stringify(validateChannelStorageQueues(channel)), JSON.stringify(warnings));
    eq(`${label} preserves the wire model`, JSON.stringify(channel), snapshot);
}

// JSON import keeps the distinction between an omitted Java record and a
// supplied record whose primitive enabled flag defaults to false.
for (const [exportData, enabled] of [
    [[], undefined],
    [[{ metadata: [] }], undefined],
    [[{ metadata: [{ '@class': 'null' }] }], undefined],
    [[{ metadata: [null] }], false],
    [[{ metadata: [{}] }], false],
    [[{ metadata: [{ enabled: [typedBoolean('true')] }] }], true],
    [[{ metadata: [{ enabled: [typedBoolean('false')] }] }], false]
]) {
    const channel = { exportData };
    normalizeImportedChannelRecords(channel);
    eq(`imported metadata from ${JSON.stringify(exportData)}`, channel.exportData?.metadata?.enabled, enabled);
}

const wrappedQueue = { '@version': '4.6.0', threadCount: [{ '@class': 'int', $: '010' }] };
const legacyQueue = { '@version': '3.4.0', reattachAttachments: [] };
const bareDestinations = [
    { properties: [{ '@class': 'connector', arbitrary: [1, 2], destinationConnectorProperties: [wrappedQueue] }] },
    { properties: { '@class': 'other', destinationConnectorProperties: legacyQueue } }
];
const importedChannel = {
    destinationConnectors: bareDestinations,
    exportData: [{ dependencyIds: { string: ['a', 'b'] }, metadata: [{ enabled: true, pruningSettings: [{
        pruneMetaDataDays: [], pruneContentDays: [{ '@class': 'int', $: '09' }], archiveEnabled: false
    }] }] }]
};
normalizeImportedChannelRecords(importedChannel);
eq('bare destinations remain an array', importedChannel.destinationConnectors, bareDestinations);
eq('omitted destination enabled flag in a channel import follows the engine default', bareDestinations[0].enabled, false);
eq('connector property siblings survive unwrapping', JSON.stringify(bareDestinations[0].properties.arbitrary), '[1,2]');
eq('queue worker count keeps its XStream octal value', wrappedQueue.threadCount, 8);
eq('omitted wrapped queue values match the saved engine model', `${wrappedQueue.retryIntervalMillis},${wrappedQueue.reattachAttachments}`, '0,false');
eq('legacy queue keeps the reattach field absent for engine migration', Object.hasOwn(legacyQueue, 'reattachAttachments'), false);
eq('dependency collection survives unwrapping', JSON.stringify(importedChannel.exportData.dependencyIds), '{"string":["a","b"]}');
eq('omitted ages stay absent and padded ages become decimal', JSON.stringify(importedChannel.exportData.metadata.pruningSettings),
    '{"pruneContentDays":9,"archiveEnabled":false}');

const xmlQueue = { '@version': '4.6.0', queueEnabled: true };
const xmlDraft = channelWithQueues('PRODUCTION', {}, xmlQueue);
const xmlDestination = xmlDraft.destinationConnectors.connector[1];
xmlDestination.enabled = true;
normalizeImportedConnectorProperties(xmlDestination, true, 'xml');
eq('editable XML checks omitted queue workers and retry interval', validateChannel(xmlDraft).length, 2);
eq('editable XML fills the modern attachment default in place', xmlQueue.reattachAttachments, false);

xmlDraft.destinationConnectors.connector.shift();
for (const enabled of [undefined, typedBoolean('false')]) {
    xmlDestination.enabled = enabled;
    normalizeImportedConnectorProperties(xmlDestination, true, 'xml');
    eq(`editable XML displays and blocks an omitted or false destination flag (${JSON.stringify(enabled)})`,
        `${xmlDestination.enabled},${validateChannel(xmlDraft).join(',')}`, `false,${NEEDS_ENABLED}`);
}

for (const [format, supplied] of [['xml', ''], ['json', null], ['json', [null]], ['xml', undefined]]) {
    const connector = { properties: supplied === undefined ? {} : { destinationConnectorProperties: supplied } };
    normalizeImportedConnectorProperties(connector, true, format);
    eq(`editable ${format} queue settings from ${JSON.stringify(supplied)}`, JSON.stringify(connector.properties), supplied === undefined
        ? '{}' : '{"destinationConnectorProperties":{"threadCount":0,"retryIntervalMillis":0}}');
}

for (const [value, warnings] of [
    [2, 0], ['+0x2', 0], ['#2', 0], [{ '@class': 'int', $: '010' }, 0],
    ['-0x1', 2], ['#0', 2], ['008', 2], ['2\n', 2], [2147483648, 2],
    [[], 2], [null, 2], [[{ '@class': 'null', $: 3 }], 2]
]) {
    const channel = channelWithQueues('PRODUCTION', {}, { queueEnabled: true, threadCount: value, retryIntervalMillis: value });
    channel.destinationConnectors.connector[1].enabled = true;
    eq(`active queue numeric settings from ${JSON.stringify(value)}`, validateChannel(channel).length, warnings);
}

const retryWarning = 'Retry interval must be greater than zero (Archive).';
for (const [retryCount, retryIntervalMillis, enabled, warning] of [
    [3, 0, true, retryWarning],
    [[{ '@class': 'int', $: '+0x3' }], 0, true, retryWarning],
    [3, 1000, true, ''],
    [0, 0, true, ''],
    [3, 0, false, '']
]) {
    const channel = channelWithQueues('PRODUCTION', {}, { queueEnabled: false, threadCount: 0, retryCount, retryIntervalMillis });
    channel.destinationConnectors.connector[1].enabled = enabled;
    eq(`nonqueued retries ${JSON.stringify(retryCount)} at ${retryIntervalMillis}ms (enabled=${enabled})`,
        validateChannel(channel).join(', '), warning);
}

console.log(`\noie.test: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
