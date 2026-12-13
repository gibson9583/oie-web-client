/*
 * Tests for core/oie.js — runnable with `node client/core/oie.test.js`.
 * Focus: the transformer-template base64 codec. The engine annotates
 * Transformer.inboundTemplate / outboundTemplate with Base64StringConverter, so
 * those fields arrive as { '@encoding': 'base64', '$': <base64> } and must
 * round-trip byte-for-byte — including HL7 '\r' segment separators that XML
 * would otherwise normalize to '\n'.
 */

import { decodeChannelTemplates, encodeChannelTemplates, validateChannel, validateChannelStorageQueues } from './oie.js';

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

// Swing's storage matrix: each column is none, source, destination, or both.
const storageQueueMatrix = {
    DEVELOPMENT: [0, 0, 0, 0],
    PRODUCTION: [0, 0, 0, 0],
    RAW: [0, 0, 1, 1],
    METADATA: [0, 1, 1, 2],
    DISABLED: [0, 1, 1, 2]
};
for (const [mode, expected] of Object.entries(storageQueueMatrix)) {
    for (const [index, [sourceQueue, destinationQueue]] of [[false, false], [true, false], [false, true], [true, true]].entries()) {
        for (const wireStrings of [false, true]) {
            const flag = value => wireStrings ? String(value) : value;
            const channel = withDests(connector(true), connector(false));
            channel.properties = { messageStorageMode: mode };
            channel.sourceConnector.properties.sourceConnectorProperties = { respondAfterProcessing: flag(!sourceQueue) };
            channel.destinationConnectors.connector[1].properties.destinationConnectorProperties = { queueEnabled: flag(destinationQueue) };
            const label = `${mode}, source=${sourceQueue}, disabled destination=${destinationQueue}, strings=${wireStrings}`;
            eq(label, validateChannelStorageQueues(channel).length, expected[index]);
            eq(`save validates ${label}`, validateChannel(channel).length, expected[index]);
        }
    }
}
const defaultQueues = withDests(connector(true));
defaultQueues.properties = { messageStorageMode: 'DISABLED' };
eq('missing queue properties do not enable queues', validateChannelStorageQueues(defaultQueues).length, 0);

console.log(`\noie.test: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
