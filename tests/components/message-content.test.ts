// @vitest-environment jsdom
import { expect, test } from 'vitest';
import { act, fireEvent, isInaccessible, screen, waitFor, within } from '@testing-library/react';
import {
    XML, SERIALIZED_HL7, destination, escapePayload, fixtures, fixturesWithDestination, withDestinationResponse, withRawStage
} from '../../e2e/message-content-fixtures.js';
import type { EngineRequest } from '../engine.js';
import { gate } from '../extract/gate.js';
import { mountApp } from './app.jsx';

async function open(overrides: Record<string, unknown>) {
    const { requests } = await mountApp('/messages/c-started', { fixtures: { ...fixtures, ...overrides } });
    return () => requests.filter(r => r.path.endsWith('/datatypes/_serialize')).map(r => r.body);
}

async function select(name = '12345', resend = false) {
    const cell = await screen.findByRole('cell', { name });
    fireEvent.click(cell, { detail: 1 });
    if (resend) {
        fireEvent.click(cell, { detail: 2 });
        fireEvent.doubleClick(cell, { detail: 2 });
    }
}

for (const target of ['source', 'destination', 'unchecked destination', 'retired destination', 'removed after opening', 'unverified deployment']) {
    test(`status forbidden on row resend preserves routing for ${target}`, async () => {
        const message = withDestinationResponse(withRawStage('source payload', 'RAW'), 'ok', 'RAW')
            .replace('<response><content>ok', '<raw><content>destination payload</content></raw><response><content>ok');
        let summaryReads = 0;
        const summary = (includeOriginal: boolean) => {
            const connector = (id: number, name: string) => `<connector><metaDataId>${id}</metaDataId><name>${name}</name><enabled>true</enabled></connector>`;
            const current = connector(2, 'Other writer') + (includeOriginal ? connector(1, destination.connectorName) : '');
            return `<list><channelSummary><channelId>c-started</channelId><channelStatus><deployedDate><time>1</time></deployedDate>
                <deployedRevisionDelta>${target === 'unverified deployment' ? 1 : 0}</deployedRevisionDelta><channel><id>c-started</id>
                <destinationConnectors>${current}</destinationConnectors></channel></channelStatus></channelSummary></list>`;
        };
        const posts: string[] = [];
        await open({
            ...fixturesWithDestination,
            'GET /channels/c-started/messages/12345': message,
            'GET /channels/c-started/status': { __status: 403, body: 'Forbidden' },
            'POST /channels/_getSummary': () => {
                summaryReads++;
                return summary(target !== 'retired destination' && (target !== 'removed after opening' || summaryReads === 1));
            },
            'POST /channels/c-started/messagesWithObj': (req: EngineRequest) => {
                posts.push(String(req.postData()));
                return { long: 1 };
            }
        });
        const source = target === 'source';
        await select(source ? '12345' : destination.connectorName, true);
        const dialog = await screen.findByRole('dialog', { name: 'Message' });
        const form = within(dialog);
        const checkbox = (name: string) => within(form.getByRole('row', { name })).getByRole('checkbox') as HTMLInputElement;
        if (source) expect(dialog.textContent).toContain('Send to all deployed destinations.');
        else if (target === 'retired destination') {
            expect(form.queryByText(destination.connectorName)).toBeNull();
            expect(checkbox('Other writer').checked).toBe(false);
        } else if (target === 'unverified deployment') {
            expect(isInaccessible(form.getByText(/Individual destinations are unavailable/))).toBe(false);
        } else {
            const box = checkbox(destination.connectorName);
            expect(box.checked).toBe(true);
            if (target === 'unchecked destination') fireEvent.click(box);
        }
        fireEvent.click(form.getByRole('button', { name: 'Process Message' }));
        if (target === 'removed after opening') {
            expect(isInaccessible(await screen.findByText(/Reopen the message to refresh/))).toBe(false);
            expect(posts).toHaveLength(0);
            return;
        }
        if (target === 'unverified deployment') {
            const sendAll = await screen.findByRole('button', { name: 'Send to All' });
            expect(posts).toHaveLength(0);
            fireEvent.click(sendAll);
        }
        await waitFor(() => expect(dialog.isConnected).toBe(false));
        expect(screen.queryByRole('dialog', { name: 'Message' })).toBeNull();
        expect(posts).toHaveLength(1);
        if (source || target === 'unverified deployment') expect(posts[0]).not.toContain('destinationMetaDataIds');
        else expect(JSON.parse(posts[0])['com.mirth.connect.donkey.model.message.RawMessage'].destinationMetaDataIds.int)
            .toEqual(target === 'destination' ? [1] : []);
    });
}

async function selectStage(stage: string) {
    await select(stage === 'Response' ? destination.connectorName : '12345');
    if (stage !== 'Raw') {
        const tab = await screen.findByRole('tab', { name: stage });
        fireEvent.mouseDown(tab, { button: 0 });
        fireEvent.click(tab);
    }
}

async function fullScreen(stage: string) {
    fireEvent.click(await screen.findByRole('button', { name: 'Full Screen' }));
    const connector = stage === 'Response' ? destination.connectorName : 'Source';
    return screen.findByRole('dialog', { name: `Message 12345 — ${connector} — ${stage}` });
}

async function showTree(stage = 'Raw') {
    await selectStage(stage);
    const dialog = await fullScreen(stage);
    fireEvent.click(await within(dialog).findByRole('radio', { name: 'Tree View' }));
    const tree = within(await within(dialog).findByRole('region', { name: 'Message tree' }));
    const filter = await tree.findByRole('searchbox', { name: 'Filter fields' });
    const grid = within(tree.getByRole('treegrid'));
    expect(filter.matches(':disabled, [readonly]')).toBe(false);
    return {
        tree,
        fields(value: string, ...names: string[]) {
            fireEvent.change(filter, { target: { value } });
            for (const name of names) {
                const field = grid.getByText(name);
                expect(field.closest('td')).not.toBeNull();
                expect(isInaccessible(field)).toBe(false);
            }
        },
        text() {
            fireEvent.click(within(dialog).getByRole('radio', { name: 'Text' }));
            return dialog.querySelector('pre:not([hidden])')?.textContent;
        }
    };
}

const notice = 'Parsed with current channel settings. Historical messages may have used different settings.';

test('HL7v2 stays in Text when channel settings are unavailable and framing is ambiguous', async () => {
    const hl7 = 'MSH|^~\\&|TEST|SENDER|RECV|FAC|20261116||ADT^A01|TREE001|P|2.5.1#PID|1||||SAMPLE^PERSON';
    const payloads = await open({
        'GET /channels/c-started/messages/12345': withRawStage(hl7, 'HL7V2'),
        'GET /channels/c-started': { __status: 204 }
    });
    await select();
    const dialog = await fullScreen('Raw');
    expect((await within(dialog).findByRole('status')).textContent)
        .toBe('Tree View is unavailable because the HL7v2 segment boundaries are unclear.');
    expect(within(dialog).queryByRole('radio', { name: 'Tree View' })).toBeNull();
    expect(dialog.querySelector('pre')?.textContent).toBe(hl7);
    expect(payloads()).toEqual([]);
});

test('strict Encoded HL7v2 uses HAPI framing even with a custom outbound delimiter saved', async () => {
    // OIE 4.6.0 strict output uses CR regardless of the configured delimiter.
    const encoded = 'MSH|^~\\&|PDQ|HOSP|MPI|HOSP|202610251200||QBP^Q22^QBP_Q21|QRY001|P|2.5.1'
        + '\rQPD|IHE PDQ Query|QRY001|@PID.5.1^DOE\rRCP|I\r';
    const message = XML.replace(/<encoded>[\s\S]*?<\/encoded>/, () =>
        `<encoded><content>${escapePayload(encoded)}</content><dataType>HL7V2</dataType></encoded>`);
    const payloads = await open({
        'GET /channels/c-started/messages/12345': message,
        'GET /channels/c-started': '<channel><id>c-started</id><sourceConnector><transformer>'
            + '<outboundProperties><deserializationProperties><useStrictParser>true</useStrictParser>'
            + '<segmentDelimiter>#</segmentDelimiter></deserializationProperties></outboundProperties></transformer></sourceConnector></channel>',
        'POST /datatypes/_serialize?dataType=HL7V2&props=segmentDelimiter%3D%5Cr%0AuseStrictParser%3Dtrue%0AconvertLineBreaks%3Dfalse': {
            format: 'xml', data: '<QBP_Q21 xmlns="urn:hl7-org:v2xml"><QPD><QPD.1><CE.1>IHE PDQ Query</CE.1>'
                + '</QPD.1></QPD><RCP><RCP.1>I</RCP.1></RCP></QBP_Q21>'
        }
    });
    const { fields } = await showTree('Encoded');
    fields('IHE PDQ Query', 'QPD.1', 'IHE PDQ Query');
    expect(payloads()).toEqual([encoded]);
});

for (const { name, body, convertLineBreaks, data, patientName } of [
    {
        name: 'lets the engine parse CRLF with line break conversion off',
        body: '\r\nPID|1||||SAMPLE^PERSON\r\n',
        convertLineBreaks: false,
        data: SERIALIZED_HL7,
        patientName: 'SAMPLE^PERSON'
    },
    {
        name: 'labels the current parse of historical mixed framing',
        body: '\rPID|1||||SAMPLE^PERSON#NTE|1||follow-up',
        convertLineBreaks: true,
        // With the currently saved CR delimiter, OIE 4.6.0 reads the old # boundary as data.
        data: SERIALIZED_HL7.replace('PERSON</PID.5.2></PID.5>', 'PERSON#NTE</PID.5.2></PID.5>'
            + '<PID.6><PID.6.1>1</PID.6.1></PID.6><PID.7/><PID.8><PID.8.1>follow-up</PID.8.1></PID.8>'),
        patientName: 'SAMPLE^PERSON#NTE'
    }
]) {
    test(`the HL7v2 tree ${name}`, async () => {
        const raw = 'MSH|^~\\&|TEST|SENDER|RECV|FAC|20261116||ADT^A01|TREE001|P|2.5.1' + body;
        const payloads = await open({
            'GET /channels/c-started/messages/12345': withRawStage(raw, 'HL7V2'),
            'GET /channels/c-started': { channel: { id: 'c-started', sourceConnector: {
                transformer: { inboundProperties: { serializationProperties: { segmentDelimiter: '\\r', convertLineBreaks } } }
            } } },
            [`POST /datatypes/_serialize?dataType=HL7V2&props=segmentDelimiter%3D%5Cr%0AconvertLineBreaks%3D${convertLineBreaks}`]:
                { format: 'xml', data }
        });
        const { fields, tree, text } = await showTree();
        expect(isInaccessible(tree.getByText(notice))).toBe(false);
        fields('PID.5', patientName);
        expect(text()).toBe(raw.replace(/\r\n?/g, '\n'));
        expect(payloads()).toEqual([raw]);
    });
}

test('the HL7v2 tree keeps a hyphenated MSH facility in a CR-delimited message', async () => {
    const raw = 'MSH|^~\\&|TEST|ACME-LAB|RECV|FAC|20261116||ADT^A01|TREE001|P|2.5.1\rPID|1||||SAMPLE^PERSON';
    const payloads = await open({
        'GET /channels/c-started/messages/12345': withRawStage(raw, 'HL7V2'),
        'GET /channels/c-started': { channel: { id: 'c-started', sourceConnector: {
            transformer: { inboundProperties: { serializationProperties: { segmentDelimiter: '\\r', convertLineBreaks: true } } }
        } } },
        'POST /datatypes/_serialize?dataType=HL7V2&props=segmentDelimiter%3D%5Cr%0AconvertLineBreaks%3Dtrue': {
            format: 'xml', data: SERIALIZED_HL7.replace('<MSH.4.1>SENDER</MSH.4.1>', '<MSH.4.1>ACME-LAB</MSH.4.1>')
        }
    });
    const { fields } = await showTree();
    fields('MSH.4', 'ACME-LAB');
    fields('PID.5', 'SAMPLE^PERSON');
    expect(payloads()).toEqual([raw]);
});

test('the Raw HL7v2 tree honors Convert Line Breaks for mixed segment boundaries', async () => {
    const raw = 'MSH|^~\\&|TEST|SENDER|RECV|FAC|20261116||ADT^A01|TREE001|P|2.5.1#PID|1||||SAMPLE^PERSON\rNTE|1||note';
    const payloads = await open({
        'GET /channels/c-started/messages/12345': withRawStage(raw, 'HL7V2'),
        'GET /channels/c-started': { channel: { id: 'c-started', sourceConnector: {
            transformer: { inboundProperties: { serializationProperties: {
                '@class': 'com.mirth.connect.plugins.datatypes.hl7v2.HL7v2SerializationProperties',
                segmentDelimiter: '#', convertLineBreaks: true
            } } }
        } } },
        'POST /datatypes/_serialize?dataType=HL7V2&props=segmentDelimiter%3D%23%0AconvertLineBreaks%3Dtrue': {
            format: 'xml', data: SERIALIZED_HL7.replace('</HL7Message>',
                '<NTE><NTE.1><NTE.1.1>1</NTE.1.1></NTE.1><NTE.2/><NTE.3><NTE.3.1>note</NTE.3.1></NTE.3></NTE></HL7Message>')
        }
    });
    const { fields } = await showTree();
    fields('PID.5', 'SAMPLE^PERSON');
    fields('NTE.3', 'note');
    expect(payloads()).toEqual([raw]);
});

test('a configured custom HL7v2 delimiter preserves punctuation in field values', async () => {
    const raw = 'MSH|^~\\&|TEST|ACME-LAB|RECV|FAC|20261116||ADT^A01|TREE001|P|2.5.1#PID|1||||SAMPLE^PERSON'
        + '#PV1|1|I|UNIT-ICU|A#NTE|1||ZONE:OPS|A';
    const data = SERIALIZED_HL7.replace('<MSH.4.1>SENDER</MSH.4.1>', '<MSH.4.1>ACME-LAB</MSH.4.1>')
        .replace('</HL7Message>', '<PV1><PV1.1><PV1.1.1>1</PV1.1.1></PV1.1><PV1.2><PV1.2.1>I</PV1.2.1></PV1.2>'
            + '<PV1.3><PV1.3.1>UNIT-ICU</PV1.3.1></PV1.3><PV1.4><PV1.4.1>A</PV1.4.1></PV1.4></PV1>'
            + '<NTE><NTE.1><NTE.1.1>1</NTE.1.1></NTE.1><NTE.2/><NTE.3><NTE.3.1>ZONE:OPS</NTE.3.1></NTE.3>'
            + '<NTE.4><NTE.4.1>A</NTE.4.1></NTE.4></NTE></HL7Message>');
    const payloads = await open({
        'GET /channels/c-started/messages/12345': withRawStage(raw, 'HL7V2'),
        'GET /channels/c-started': { channel: { id: 'c-started', sourceConnector: {
            transformer: { inboundProperties: { serializationProperties: { segmentDelimiter: '#', convertLineBreaks: false } } }
        } } },
        'POST /datatypes/_serialize?dataType=HL7V2&props=segmentDelimiter%3D%23%0AconvertLineBreaks%3Dfalse': { format: 'xml', data }
    });
    const { fields } = await showTree();
    fields('MSH.4', 'ACME-LAB');
    fields('PID.5', 'SAMPLE^PERSON');
    fields('PV1.3', 'UNIT-ICU');
    fields('NTE.3', 'ZONE:OPS');
    expect(payloads()).toEqual([raw]);
});

test('a historical headerless HL7v2 message displays the current engine parse', async () => {
    const raw = 'OBX|1|ST|CODE||LAB|mg/dL|||||F#NTE|1||comment';
    const payloads = await open({
        'GET /channels/c-started/messages/12345': withRawStage(raw, 'HL7V2'),
        'GET /channels/c-started': { channel: { id: 'c-started', sourceConnector: {
            transformer: { inboundProperties: { serializationProperties: { segmentDelimiter: '\\r', convertLineBreaks: false } } }
        } } },
        'POST /datatypes/_serialize?dataType=HL7V2&props=segmentDelimiter%3D%5Cr%0AconvertLineBreaks%3Dfalse': {
            format: 'xml', data: '<HL7Message><OBX><OBX.11><OBX.11.1>F#NTE</OBX.11.1></OBX.11></OBX></HL7Message>'
        }
    });
    const { fields, tree, text } = await showTree();
    fields('OBX.11', 'F#NTE');
    expect(isInaccessible(tree.getByText(notice))).toBe(false);
    expect(payloads()).toEqual([raw]);
    expect(text()).toBe(raw);
});

test('a headerless HL7v2 segment keeps delimiters inside its values', async () => {
    const raw = 'OBX|1|ST|CODE||LAB-ABC|mg/dL|||||F';
    const payloads = await open({
        'GET /channels/c-started/messages/12345': withRawStage(raw, 'HL7V2'),
        'GET /channels/c-started': { channel: { id: 'c-started', sourceConnector: {
            transformer: { inboundProperties: { serializationProperties: { segmentDelimiter: '\\r' } } }
        } } },
        'POST /datatypes/_serialize?dataType=HL7V2&props=segmentDelimiter%3D%5Cr': {
            format: 'xml', data: '<HL7Message><OBX><OBX.5><OBX.5.1>LAB-ABC</OBX.5.1></OBX.5>'
                + '<OBX.6><OBX.6.1>mg/dL</OBX.6.1></OBX.6></OBX></HL7Message>'
        }
    });
    const { fields } = await showTree();
    fields('OBX.5', 'LAB-ABC');
    fields('OBX.6', 'mg/dL');
    expect(payloads()).toEqual([raw]);
});

test('a typed HL7v2 destination response uses the configured input settings', async () => {
    const ack = 'MSH_^~\\&_RECV_FAC_TEST_SENDER_20261209__ACK^A01^ACK_20261209_P_2.5.1#MSA_AA_TREE001';
    const response = `<response><status>SENT</status><message>${escapePayload(ack)}</message></response>`;
    const payloads = await open({
        ...fixturesWithDestination,
        'GET /channels/c-started/messages/12345': withDestinationResponse(XML, response, 'HL7V2'),
        'GET /channels/c-started': '<channel><id>c-started</id><destinationConnectors><connector><metaDataId>1</metaDataId>'
            + '<responseTransformer><inboundProperties><serializationProperties>'
            + '<segmentDelimiter>#</segmentDelimiter><convertLineBreaks>false</convertLineBreaks>'
            + '</serializationProperties></inboundProperties></responseTransformer></connector></destinationConnectors></channel>',
        'POST /datatypes/_serialize?dataType=HL7V2&props=segmentDelimiter%3D%23%0AconvertLineBreaks%3Dfalse': {
            format: 'xml', data: '<HL7Message><MSA><MSA.1><MSA.1.1>AA</MSA.1.1></MSA.1></MSA></HL7Message>'
        }
    });
    const { fields } = await showTree('Response');
    fields('MSA.1', 'AA');
    expect(payloads()).toEqual([ack]);
});

test('RAW destination ACKs get field tooltips and stay in Text', async () => {
    // The engine stores a destination response with the response transformer's inbound datatype.
    const ack = 'MSH|^~\\&|RECV|FAC|TEST|SENDER|20261209||ACK^A01^ACK|TREE002|P|2.5.1\rMSA|AA|TREE001';
    const response = `<response><status>SENT</status><message>${escapePayload(ack)}</message></response>`;
    const payloads = await open({
        ...fixturesWithDestination,
        'GET /channels/c-started/messages/12345': withDestinationResponse(XML, response, 'RAW'),
        'GET /webplugins': { __status: 404 },
        'GET /extensions/websupport/webplugins': [],
        'POST /extensions/websupport/datatypes/_serialize?dataType=HL7V2': {
            format: 'xml',
            data: '<HL7Message><MSA><MSA.1><MSA.1.1>AA</MSA.1.1></MSA.1></MSA></HL7Message>',
            meta: { descriptions: { 'MSA.1': 'Acknowledgment Code' } }
        }
    });
    await selectStage('Response');
    const tooltip = '[data-tooltip="MSA-1 · Acknowledgment Code"]';
    await waitFor(() => expect(document.querySelector(tooltip)?.textContent).toBe('AA'));
    const dialog = await fullScreen('Response');
    await waitFor(() => expect(dialog.querySelector(tooltip)?.textContent).toBe('AA'));
    expect(within(dialog).queryByRole('radio', { name: 'Tree View' })).toBeNull();
    expect(payloads()).toEqual([ack]);
});

test('XML-typed HL7Message payloads show their literal node hierarchy', async () => {
    const transformed = SERIALIZED_HL7.replace('<PID.5.2>PERSON</PID.5.2>',
        '<PID.5.3><PID.5.3.2>PERSON</PID.5.3.2></PID.5.3>');
    const message = XML.replace(/<transformed>[\s\S]*?<\/transformed>/, () =>
        `<transformed><content>${escapePayload(transformed)}</content><dataType>XML</dataType></transformed>`);
    await open({ 'GET /channels/c-started/messages/12345': message });
    const { fields, tree } = await showTree('Transformed');
    fields('PID.', 'PID.1.1', 'PID.5', 'PID.5.3.2', 'PERSON');
    expect(tree.queryByText('SAMPLE^^&PERSON')).toBeNull();
    expect(tree.queryByRole('columnheader', { name: 'Name' })).toBeNull();
});

const detail = 'GET /channels/c-started/messages/12345';
const body = () => document.querySelector('.content-toolbar')?.parentElement?.querySelector('pre')?.textContent;

for (const [failure, response] of [
    ['wrong root', '<html>error</html>'],
    ['DTD', '<!DOCTYPE message [<!ENTITY x "unsafe">]><message><content>&x;</content></message>'],
    ['500', { __status: 500, body: { error: 'synthetic detail unavailable' } }],
    ['401', { __status: 401 }]
] as const) {
    test(`message detail ${failure} rejects safely without a JSON retry`, async () => {
        let calls = 0;
        await open({ [detail]: () => { calls++; return response; } });
        await select();
        if (failure === '401') await screen.findByRole('button', { name: 'Sign in' });
        else {
            const error = await screen.findByRole('dialog', { name: 'Error' });
            expect(error.textContent).toContain(failure === '500' ? 'synthetic detail unavailable' : 'invalid message XML');
        }
        expect(calls).toBe(1);
        expect(document.querySelector('.content-toolbar')).toBeNull();
    });
}

for (const late of ['success', 'failure']) {
    test(`message detail ignores a stale ${late} after selection changes`, async () => {
        const pending = gate();
        await open({ [detail]: async () => {
            await pending.hold();
            return late === 'success' ? XML : { __status: 500, body: 'stale failure' };
        } });
        await select('12345', true);
        await pending.started;
        await select('12346');
        await waitFor(() => expect(body()).toContain('CURRENT-NCPDP'));
        await act(async () => pending.release());
        expect(screen.queryByRole('dialog', { name: 'Error' })).toBeNull();
        expect(screen.queryByRole('dialog', { name: 'Message' })).toBeNull();
        expect(body()).toContain('CURRENT-NCPDP');
        expect(body()).not.toContain('SYNTHETIC-NCPDP');
    });
}

test('message detail does not reuse an old selection after selecting A then B then A', async () => {
    const pending = gate();
    let calls = 0;
    await open({ [detail]: async () => {
        if (++calls === 1) { await pending.hold(); return XML.replace('SYNTHETIC-NCPDP', 'STALE-NCPDP'); }
        return XML;
    } });
    await select();
    await pending.started;
    expect(calls).toBe(1);
    await select('12346');
    await waitFor(() => expect(body()).toContain('CURRENT-NCPDP'));
    await select();
    await waitFor(() => expect(body()).toContain('SYNTHETIC-NCPDP'));
    await act(async () => pending.release());
    expect(body()).toContain('SYNTHETIC-NCPDP');
    expect(body()).not.toContain('STALE-NCPDP');
});

test('late attachment failure cannot post an error over a new message selection', async () => {
    const pending = gate();
    await open({ [detail + '/attachments']: async () => {
        await pending.hold();
        return { __status: 500, body: 'stale attachment failure' };
    } });
    await select();
    await pending.started;
    await select('12346');
    await waitFor(() => expect(body()).toContain('CURRENT-NCPDP'));
    await act(async () => pending.release());
    expect(screen.queryByRole('dialog', { name: 'Error' })).toBeNull();
    expect(body()).toContain('CURRENT-NCPDP');
});
