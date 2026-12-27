import { makeChannel } from './connector-fixtures.js';

export const MAPPER = 'com.mirth.connect.plugins.mapper.MapperStep';

const INBOUND = [
    'MSH|^~\\&|EPIC|GENHOSP|LAB|GENHOSP|20261024101500||ADT^A01|MSG00001|P|2.5.1',
    'EVN|A01|20261024101500',
    'PID|1||448812^^^MRN^MR||DOE^JANE^Q||19800412|F|||123 MAIN ST^^SPRINGFIELD^IL^62701||(217)555-0134',
    'PV1|1|I|4W^401^A',
    'OBX|1|NM|8867-4^Heart rate^LN||72|/min',
    'OBX|2|NM|8480-6^Systolic BP^LN||128|mm[Hg]'
].join('\r');
export const OUTBOUND = 'MSH|^~\\&|OUT|FAC\rPID|1||||';

const DESCRIPTIONS = {
    PID: 'Patient Identification', 'PID.1': 'Set ID - PID', 'PID.2': 'Patient ID', 'PID.3': 'Patient Identifier List',
    'PID.5': 'Patient Name', 'PID.5.1': 'Family Name', 'PID.5.2': 'Given Name', 'PID.8': 'Administrative Sex', 'PID.8.1': 'Value'
};


// The engine's ER7Reader shape: an empty element per blank field, and every
// populated field wrapped in components (MSH.1/MSH.2 stay plain text).
function hl7Xml(er7: string) {
    const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
    const segments = er7.split('\r').filter(Boolean).map(line => {
        const parts = line.split('|');
        const id = parts[0];
        const fields = id === 'MSH' ? ['|', parts[1], ...parts.slice(2)] : parts.slice(1);
        return `<${id}>${fields.map((field, i) => {
            const name = `${id}.${i + 1}`;
            if (id === 'MSH' && i < 2) return `<${name}>${esc(field)}</${name}>`;
            if (!field) return `<${name}/>`;
            return `<${name}>${field.split('^').map((c, j) => (c ? `<${name}.${j + 1}>${esc(c)}</${name}.${j + 1}>` : `<${name}.${j + 1}/>`)).join('')}</${name}>`;
        }).join('')}</${id}>`;
    });
    return `<HL7Message>${segments.join('')}</HL7Message>`;
}

export function treeFixture({ serialize = hl7Xml, dataType = 'HL7V2', template = INBOUND, kind = 'transformer', connectorId = 0, preprocessingScript = 'return message;' } = {}) {
    let channel = makeChannel('mtree');
    channel.preprocessingScript = preprocessingScript;
    const connector = connectorId === 0 ? channel.sourceConnector : channel.destinationConnectors.connector[0];
    Object.assign(connector.transformer, { inboundDataType: dataType, inboundTemplate: template, outboundTemplate: OUTBOUND });
    const writes: any[] = [];
    const fixtures = {
        'GET /channels/mtree': () => ({ channel }),
        'PUT /channels/mtree': (request: any) => { channel = request.postDataJSON().channel; writes.push(channel); return true; },
        'GET /webplugins': [],
        'POST /datatypes/_serialize': (request: { postData(): unknown }) => {
            const text = String(request.postData() || '');
            const root = text.startsWith('MSH|^~\\&|EPIC') ? 'ADT-A01 (2.5.1) (Admit/Visit Notification)' : '';
            const descriptions = text.startsWith('MSH|') ? DESCRIPTIONS : {};
            return { format: 'xml', data: serialize(text), meta: { root, descriptions } };
        },
    };
    return { fixtures, writes, route: `/channels/mtree/${kind}/${connectorId}` };
}
