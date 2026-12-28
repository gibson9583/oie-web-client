// @vitest-environment jsdom
import { expect, test } from 'vitest';
import { act, fireEvent, isInaccessible, screen, waitFor, within } from '@testing-library/react';
import { fixtureDestinations, makeChannel } from '../../e2e/connector-fixtures.js';
import { ruleType, step, stepType, templateText, xml } from '../../e2e/editor-import-fixtures.js';
import type { EngineRequest } from '../engine.js';
import { gate } from '../extract/gate.js';
import { mountApp } from './app.jsx';
import { click, dialog, fill } from './channel-import.js';
import { mapVariable, plugins, press, tab, visibleField } from './editor-controls.js';
import { chooseFile } from './import-file.js';

const upload = (task: string, content: string) => chooseFile(task, content, 'import.xml');

async function setup(channel: any, route = 'edit', fixtures = {}) {
    const writes: any[] = [];
    const app = await mountApp(`/channels/${channel.id}/${route}`, {
        plugins: plugins('connector-vm', 'transformer-steps', 'datatype-xml', 'datatype-raw', 'datatype-hl7v2'),
        fixtures: {
            [`GET /channels/${channel.id}`]: { channel },
            [`PUT /channels/${channel.id}`]: (request: EngineRequest) => { writes.push(request.postDataJSON().channel); return true; },
            ...fixtures,
        },
    });
    const save = async () => {
        await click(route === 'edit' ? 'Save Changes' : 'Save Channel');
        await waitFor(() => expect(writes).toHaveLength(1));
        return writes[0];
    };
    return { ...app, save, writes };
}

for (const kind of ['filter', 'transformer', 'response']) {
    test(`${kind} XML append retains existing settings, order and disabled imported elements`, async () => {
        const channel = makeChannel(`append-${kind}`);
        const connector = kind === 'response' ? channel.destinationConnectors.connector[0] : channel.sourceConnector;
        const key = kind === 'response' ? 'responseTransformer' : kind;
        const type = kind === 'filter' ? ruleType : stepType;
        connector[key].elements = { [type]: step('Existing') };
        const initial = structuredClone(connector[key]);
        const imported = { ...initial, elements: { [type]: { ...step('Imported'), enabled: false } }, inboundDataType: 'XML', outboundDataType: 'XML', inboundTemplate: 'imported template' };
        const { save } = await setup(channel, `${kind}/${kind === 'response' ? 1 : 0}`);
        await upload(`Import ${kind === 'response' ? 'Response Transformer' : kind === 'filter' ? 'Filter' : 'Transformer'}`, xml(kind === 'filter' ? 'filter' : 'transformer', imported));
        await click('Append');
        await waitFor(() => expect(document.querySelectorAll('input.grid-name')).toHaveLength(2));
        const sent = await save();
        const result = (kind === 'response' ? fixtureDestinations(sent)[0] : sent.sourceConnector)[key];
        expect(result.elements[type].map((element: any) => element.name)).toEqual(['Existing', 'Imported']);
        expect(result.elements[type][1].enabled).toBe(false);
        for (const property of ['inboundDataType', 'outboundDataType', 'inboundTemplate']) expect(templateText(result[property])).toEqual(initial[property]);
    });
}

test('full transformer XML replacement imports data types, properties and templates and clears existing steps', async () => {
    const channel = makeChannel('replace-transformer');
    channel.sourceConnector.transformer.elements = { [stepType]: step('Existing') };
    channel.sourceConnector.transformer.outboundTemplate = 'old template';
    const imported = {
        '@version': '4.6.0', elements: '', inboundDataType: 'RAW', outboundDataType: 'XML',
        inboundTemplate: '001', outboundTemplate: '',
        inboundProperties: { '@class': 'com.mirth.connect.plugins.datatypes.raw.RawDataTypeProperties', '@version': '4.6.0', batchProperties: { '@class': 'com.mirth.connect.plugins.datatypes.raw.RawBatchProperties', splitType: 'JavaScript', batchScript: 'return null;' } },
        outboundProperties: { '@class': 'com.mirth.connect.plugins.datatypes.xml.XMLDataTypeProperties', '@version': '4.6.0', serializationProperties: { '@class': 'com.mirth.connect.plugins.datatypes.xml.XMLSerializationProperties', stripNamespaces: false } }
    };
    const { save } = await setup(channel, 'transformer/0');
    await upload('Import Transformer', xml('transformer', imported));
    await click('Replace');
    await waitFor(() => expect(document.querySelectorAll('input.grid-name')).toHaveLength(0));
    const sent = await save();
    expect(sent.sourceConnector.transformer.elements).toBeNull();
    expect(templateText(sent.sourceConnector.transformer.inboundTemplate)).toBe('001');
    expect(templateText(sent.sourceConnector.transformer.outboundTemplate)).toBe('');
    expect(sent.sourceConnector.transformer.outboundDataType).toBe('XML');
    expect(sent.sourceConnector.transformer.outboundProperties.serializationProperties.stripNamespaces).toBe(false);
    expect(fixtureDestinations(sent)[0].transformer.inboundDataType).toBe('XML');
});

test('wrong connector mode and failed resource lookup leave destination list untouched', async () => {
    const channel = makeChannel('failed-connector');
    const { writes } = await setup(channel, 'edit', {
        'GET /server/resources': { __status: 500, body: 'Resource lookup failed' },
    });
    await tab('Destinations');
    for (const [connector, message] of [
        [channel.sourceConnector, /You must be on the Source tab/],
        [channel.destinationConnectors.connector[0], /Import failed:.*Resource lookup failed/],
    ] as const) {
        await upload('Import Connector', xml('connector', connector));
        const error = await dialog('Error');
        expect(isInaccessible(await within(error).findByText(message))).toBe(false);
        await press(within(error).getAllByRole('button', { name: 'Close' }).at(-1)!);
    }
    expect(screen.queryByRole('cell', { name: 'Destination 2' })).toBeNull();
    expect(writes).toHaveLength(0);
});

async function pendingImport(channel: any) {
    const pending = gate();
    const app = await setup(channel, 'edit', {
        'GET /server/resources': async () => { await pending.hold(); return {}; },
    });
    await tab('Destinations');
    await upload('Import Connector', xml('connector', channel.destinationConnectors.connector[0]));
    await pending.started;
    return { ...app, release: () => act(async () => pending.release()) };
}

test('destination import ignores a delayed resource response after the user leaves the destinations tab', async () => {
    const channel = makeChannel('stale-connector');
    const { save, release } = await pendingImport(channel);
    await tab('Summary');
    await release();
    fill(await visibleField('.panel input[type=text]'), 'Unrelated draft');
    const sent = await save();
    expect(fixtureDestinations(sent)).toHaveLength(1);
    expect(fixtureDestinations(sent)[0]).toEqual(channel.destinationConnectors.connector[0]);
});

test('connector import stops when the engine session expires during resource lookup', async () => {
    const channel = makeChannel('expired-connector');
    const { store, expire, release, writes } = await pendingImport(channel);
    const beforeExpiry = store.getState('editingChannel');
    await expire();
    await release();
    expect(fixtureDestinations(beforeExpiry)).toHaveLength(1);
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(writes).toHaveLength(0);
});

test('replacing a transformer refreshes the open message tree even if its old template finishes last', async () => {
    const channel = makeChannel('replace-open-tree');
    const original = '<message><before>old</before></message>';
    const replacement = '<message xmlns:n="urn:new"><n:after>new</n:after></message>';
    Object.assign(channel.sourceConnector.transformer, {
        inboundDataType: 'XML', inboundTemplate: original, outboundTemplate: '', elements: { [stepType]: step('Existing') }
    });
    const pending = gate();
    const { save } = await setup(channel, 'transformer/0', {
        'POST /datatypes/_serialize': async (request: EngineRequest) => {
            const text = request.postData();
            if (text === original) await pending.hold();
            return { format: 'xml', data: text, meta: {} };
        },
    });
    await tab('Message Trees');
    await pending.started;
    const tree = () => screen.getByRole('region', { name: 'Inbound message tree (msg)' });
    try {
        const transformer = { ...channel.sourceConnector.transformer, inboundTemplate: replacement };
        await chooseFile('Import Transformer', JSON.stringify({ transformer }), 'transformer.json');
        await click('Replace');
        expect(isInaccessible(await within(tree()).findByText('n:after'))).toBe(false);
    } finally {
        await act(async () => pending.release());
    }
    const after = within(tree()).getByText('n:after');
    fireEvent.click(after);
    const mapping = "msg.*::['after'].toString()";
    expect(tree().querySelector('.mt-foot')!.textContent).toContain(mapping);
    expect(within(tree()).queryByText('before')).toBeNull();
    await mapVariable(after);
    const saved = await save();
    expect(saved.sourceConnector.transformer.elements['com.mirth.connect.plugins.mapper.MapperStep'][0].mapping).toBe(mapping);
});

test('Swing source XML replaces source with id zero, aligns destinations and automatic attachment handling', async () => {
    const channel = makeChannel('import-source');
    channel.properties.attachmentProperties.type = 'DICOM';
    const imported = structuredClone(channel.sourceConnector);
    imported.metaDataId = 55;
    imported.transformer.outboundDataType = 'XML';
    imported.transformer.inboundDataType = 'RAW';
    imported.transformer.elements = { [stepType]: step('Imported source step') };
    imported.properties.sourceConnectorProperties.processBatch = false;
    const { save } = await setup(channel);
    await tab('Source');
    await upload('Import Connector', xml('connector', imported));
    expect(isInaccessible(await screen.findByRole('button', { name: 'Edit Transformer (1)' }))).toBe(false);
    const sent = await save();
    expect(sent.sourceConnector.metaDataId).toBe(0);
    expect(sent.sourceConnector.properties.sourceConnectorProperties.processBatch).toBe(false);
    expect(fixtureDestinations(sent)[0].transformer.inboundDataType).toBe('XML');
    expect(fixtureDestinations(sent)[0].transformer.inboundProperties['@class']).toContain('XML');
    expect(sent.properties.attachmentProperties.type).toBe('None');
});

test('cancelled replacement and malformed XML preserve the edited draft', async () => {
    const channel = makeChannel('cancel-transformer');
    channel.sourceConnector.transformer.elements = { [stepType]: step('Existing') };
    const { save } = await setup(channel, 'transformer/0');
    fill(await visibleField('input.grid-name'), 'Local draft');
    await upload('Import Transformer', xml('transformer', { elements: { [stepType]: step('Imported') } }));
    await click('Cancel');
    expect((await visibleField('input.grid-name')).value).toBe('Local draft');
    await upload('Import Transformer', '<filter><elements/></filter>');
    expect(isInaccessible(await screen.findByText(/Expected a valid <transformer> export/))).toBe(false);
    await press(within(await dialog('Error')).getAllByRole('button', { name: 'Close' }).at(-1)!);
    expect((await visibleField('input.grid-name')).value).toBe('Local draft');
    const sent = await save();
    expect(sent.sourceConnector.transformer.elements[stepType][0].name).toBe('Local draft');
});

test('empty modern filter XML can replace all rules and legacy layouts fail without clearing the draft', async () => {
    const channel = makeChannel('empty-filter');
    channel.sourceConnector.filter.elements = { [ruleType]: step('Keep until replaced') };
    const { save } = await setup(channel, 'filter/0');
    await upload('Import Filter', '<filter version="3.4.0"><rules><rule><name>Legacy rule</name></rule></rules></filter>');
    const error = await dialog('Error');
    expect(error.textContent).toContain('legacy export requires engine migration');
    await press(within(error).getAllByRole('button', { name: 'Close' }).at(-1)!);
    expect((await visibleField('input.grid-name')).value).toBe('Keep until replaced');
    await upload('Import Filter', '<filter version="4.6.0"/>');
    await click('Replace');
    expect(document.querySelector('input.grid-name')).toBeNull();
    const sent = await save();
    expect(sent.sourceConnector.filter.elements).toBeNull();
});
