import { makeChannel, CASES } from './connector-fixtures.js';

export const CHANNEL_ID = 'reference-channel';

const template = (id: string, name: string, contexts: string[], type = 'DRAG_AND_DROP_CODE', code?: string) => ({
    '@version': '4.6.0', id, name, revision: 1,
    contextSet: { delegate: { contextType: contexts } },
    properties: {
        '@class': 'com.mirth.connect.model.codetemplates.BasicCodeTemplateProperties', type,
        code: code ?? (type === 'FUNCTION' ? `function ${id}() {}` : `${id}();`)
    }
});

const connector = (name: string) => {
    const c = CASES.find((k: any) => k.name === name)!;
    return { transportName: c.name, properties: (c.properties as any)() };
};
export const JS_CHANNEL_ID = 'reference-js-channel';
const jsChannel = () => {
    const channel = makeChannel(JS_CHANNEL_ID, { source: connector('JavaScript Reader'), destination: connector('JavaScript Writer') });
    const hl7Properties = () => ({
        '@class': 'com.mirth.connect.plugins.datatypes.hl7v2.HL7v2DataTypeProperties',
        '@version': channel['@version'],
        batchProperties: {
            '@class': 'com.mirth.connect.plugins.datatypes.hl7v2.HL7v2BatchProperties',
            '@version': channel['@version'], splitType: 'MSH_Segment', batchScript: ''
        }
    });
    Object.assign(channel.sourceConnector.transformer, { inboundProperties: hl7Properties(), outboundProperties: hl7Properties() });
    return channel;
};

export const FIXTURES = {
    [`GET /channels/${CHANNEL_ID}`]: { channel: makeChannel(CHANNEL_ID) },
    [`GET /channels/${JS_CHANNEL_ID}`]: { channel: jsChannel() },
    'GET /codeTemplateLibraries': { list: { codeTemplateLibrary: [{
        '@version': '4.6.0', id: 'lib-ref', name: 'Demo Lib', revision: 1, description: '',
        includeNewChannels: true, enabledChannelIds: '', disabledChannelIds: '',
        codeTemplates: { codeTemplate: [
            template('srcHelper', 'Src Helper', ['SOURCE_FILTER_TRANSFORMER']),
            template('deployOnly', 'Deploy Only', ['CHANNEL_DEPLOY']),
            template('respHelper', 'Resp Helper', ['DESTINATION_RESPONSE_TRANSFORMER']),
            template('postOnly', 'Post Only', ['CHANNEL_POSTPROCESSOR'], 'FUNCTION'),
            template('readerOnly', 'Reader Only', ['SOURCE_RECEIVER'], 'FUNCTION'),
            template('writerOnly', 'Writer Only', ['DESTINATION_DISPATCHER'], 'FUNCTION'),
            template('batchOnly', 'Batch Only', ['CHANNEL_BATCH'], 'FUNCTION'),
            template('reviewDollarArg', 'Dollar Arg', ['CHANNEL_DEPLOY'], 'FUNCTION', 'function reviewDollarArg($value) {}')
        ] }
    }] } }
};

export const PLUGIN = `
    export function register(p) {
        p.registerReferences('Zeta Functions', [
            { name: 'Zeta Everywhere', description: 'Zeta.', code: 'zeta()' },
            { name: 'Zeta Call', code: 'function zetaCall(a, b) {}', type: 'FUNCTION' },
            { name: 'Ref Helper', code: 'function $refHelper($value) {}', type: 'FUNCTION' }
        ]);
        p.registerReferences('Alpha Functions', [
            { name: 'Alpha Source Only', code: 'alpha()', contexts: ['SOURCE_FILTER_TRANSFORMER'] },
            { name: 'Alpha Postprocessor Only', code: 'alphaPost()', contexts: ['CHANNEL_POSTPROCESSOR'] },
            { name: 'Alpha Reader Only', code: 'alphaReader()', contexts: ['SOURCE_RECEIVER'] },
            { name: 'Alpha Writer Only', code: 'alphaWriter()', contexts: ['DESTINATION_DISPATCHER'] },
            { name: 'Alpha Batch Only', code: 'alphaBatch()', contexts: ['CHANNEL_BATCH'] }
        ]);
        p.registerReferences('Conversion Functions', [{ name: 'Convert Demo to XML', code: 'demo()' }]);
        // Malformed entries are dropped, not rendered.
        p.registerReferences('Broken Functions', [
            { code: 'nameless()' },
            { name: 'String Contexts', code: 'bad()', contexts: 'SOURCE_FILTER_TRANSFORMER' }
        ]);
        p.registerReferences({ not: 'a string' }, [{ name: 'Object Category', code: 'obj()' }]);
    }`;
