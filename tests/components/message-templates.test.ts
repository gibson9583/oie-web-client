// @vitest-environment jsdom
import { expect, test } from 'vitest';
import { act, fireEvent, isInaccessible, screen, waitFor, within } from '@testing-library/react';
import { CASES, makeChannel } from '../../e2e/connector-fixtures.js';
import { templateText } from '../../e2e/editor-import-fixtures.js';
import type { EngineRequest } from '../engine.js';
import { gate } from '../extract/gate.js';
import { mountApp } from './app.jsx';
import { select } from './connector-panel.js';
import { click, dialog } from './channel-import.js';
import { plugins, press, tab } from './editor-controls.js';

const panel = () => within(screen.getByRole('tabpanel', { name: 'Message Templates' }));
const field = () => panel().getByRole('textbox', { name: 'Inbound Template' }) as HTMLTextAreaElement;
const typeSelect = () => panel().getAllByRole('combobox')[0] as HTMLSelectElement;

async function openTemplates(channel: any, route: string, fixtures = {}) {
    const writes: any[] = [];
    await mountApp(`/channels/${channel.id}/${route}`, {
        plugins: plugins('connector-vm', 'connector-http', 'connector-database', 'transformer-steps',
            'datatype-xml', 'datatype-hl7v2', 'datatype-dicom', 'datatype-json'),
        fixtures: {
            [`GET /channels/${channel.id}`]: () => ({ channel: writes.at(-1) ?? channel }),
            [`PUT /channels/${channel.id}`]: (req: EngineRequest) => { writes.push(req.postDataJSON().channel); return true; },
            ...fixtures,
        },
    });
    await tab('Message Templates');
    await panel().findByRole('textbox', { name: 'Inbound Template' });
    return writes;
}

async function changeType(value: string) {
    await select(typeSelect(), value);
    await press(within(await dialog('Warning')).getAllByRole('button', { name: 'Close' }).at(-1)!);
    expect(typeSelect().value).toBe(value);
}

for (const [route, receiver, xmlBody, locked] of [
    ['filter/1', 'Channel Reader', false, true],
    ['transformer/1', 'Channel Reader', false, true],
    ['response/1', 'Channel Reader', false, false],
    ['filter/0', 'Database Reader', false, true],
    ['transformer/0', 'HTTP Listener', true, true],
    ['filter/0', 'HTTP Listener', false, false]
] as const) {
    test(`${route} follows the Swing inbound type restriction for ${receiver} (XML body ${xmlBody})`, async () => {
        const properties = CASES.find(connector => connector.name === receiver)!.properties();
        if ('xmlBody' in properties) properties.xmlBody = xmlBody;
        const channel = makeChannel('type-lock', { source: { transportName: receiver, properties } });
        channel.sourceConnector.transformer.inboundDataType = 'XML';
        await openTemplates(channel, route);
        expect(typeSelect().matches(':disabled')).toBe(locked);
        expect(panel().getAllByRole('button', { name: 'Properties…' })[0].matches(':disabled')).toBe(false);
        expect(isInaccessible(field()) || field().matches(':disabled, [readonly]')).toBe(false);
    });
}

for (const [route, handler] of [['filter/0', 'None'], ['transformer/0', 'Regex']] as const) {
    test(`source ${route} keeps the attachment handler aligned with inbound type (starting with ${handler})`, async () => {
        const channel = makeChannel('attachment-type');
        const original = handler === 'Regex' ? { type: 'Regex', className: 'com.mirth.connect.server.attachments.regex.RegexAttachmentHandlerProvider',
            properties: { entry: { string: ['regex.pattern', 'content'] } } } : {};
        Object.assign(channel.properties.attachmentProperties, original);
        const initialHandler = structuredClone(channel.properties.attachmentProperties);
        const writes = await openTemplates(channel, route);
        for (const [i, type] of ['DICOM', 'JSON'].entries()) {
            await changeType(type);
            await click('Save Channel');
            await waitFor(() => expect(writes).toHaveLength(i + 1));
            expect(writes[i].sourceConnector.transformer.inboundDataType).toBe(type);
            const saved = writes[i].properties.attachmentProperties;
            if (handler === 'None' && type === 'DICOM') {
                expect(saved).toMatchObject({ type: 'DICOM', className: 'com.mirth.connect.server.attachments.dicom.DICOMAttachmentHandlerProvider' });
            } else {
                expect(saved).toEqual(initialHandler);
            }
        }
    });
}

async function openFile(file: File) {
    await press(panel().getAllByRole('button', { name: 'Open File…' })[0]);
    const input = document.querySelector<HTMLInputElement>('input[type=file]')!;
    expect(input.matches(':disabled')).toBe(false);
    fireEvent.change(input, { target: { files: [file] } });
}

test('opening a template file after accepting XML properties uses the current draft', async () => {
    const channel = makeChannel('templates');
    Object.assign(channel.sourceConnector.transformer, {
        inboundTemplate: '  original\rsegment', outboundTemplate: '{"original":true}', outboundDataType: 'JSON',
    });
    const writes = await openTemplates(channel, 'transformer/0');
    await changeType('XML');
    await press(panel().getAllByRole('button', { name: 'Properties…' })[0]);
    const properties = await screen.findByRole('dialog');
    await press(within(properties).getByRole('checkbox', { name: 'Strip Namespaces' }));
    await click('OK', properties);
    await openFile(new File(['<updated/>'], 'sample.xml', { type: 'text/xml' }));
    await waitFor(() => expect(field().value).toBe('<updated/>'));
    await click('Save Channel');
    await waitFor(() => expect(writes).toHaveLength(1));
    const saved = writes[0].sourceConnector.transformer;
    expect(templateText(saved.inboundTemplate)).toBe('<updated/>');
    expect(saved.inboundProperties.serializationProperties.stripNamespaces).toBe(true);
});

for (const newer of ['template edit', 'type change', 'second file'] as const) {
    test(`a pending DICOM conversion respects a newer ${newer}`, async () => {
        const channel = makeChannel('dicom-template');
        Object.assign(channel.sourceConnector.transformer, { inboundDataType: 'DICOM', inboundTemplate: '<original/>' });
        const pending = gate();
        const first = Buffer.from('first').toString('base64');
        const writes = await openTemplates(channel, 'filter/0', {
            'POST /datatypes/_serialize': async (request: EngineRequest) => {
                if (request.postData() === first) await pending.hold();
                return { format: 'xml', data: request.postData() === first ? '<first/>' : '<second/>', meta: {} };
            },
        });
        const expected = newer === 'type change' ? '{"updated":true}' : newer === 'second file' ? '<second/>' : '<edited/>';
        try {
            await openFile(new File(['first'], 'first.dcm', { type: 'application/dicom' }));
            await pending.started;
            if (newer === 'second file') {
                await openFile(new File(['second'], 'second.dcm', { type: 'application/dicom' }));
            } else {
                if (newer === 'type change') await changeType('JSON');
                expect(field().matches(':disabled, [readonly]')).toBe(false);
                fireEvent.input(field(), { target: { value: expected } });
            }
            await waitFor(() => expect(field().value).toBe(expected));
        } finally { await act(async () => pending.release()); }
        await click('Save Channel');
        await waitFor(() => expect(writes).toHaveLength(1));
        const saved = writes[0].sourceConnector.transformer;
        expect(saved.inboundDataType).toBe(newer === 'type change' ? 'JSON' : 'DICOM');
        expect(templateText(saved.inboundTemplate)).toBe(expected);
    });
}
