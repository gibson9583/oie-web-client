// @vitest-environment jsdom
import { expect, test } from 'vitest';
import { isInaccessible, screen, waitFor, within } from '@testing-library/react';
import { fixtureDestinations } from '../../e2e/connector-fixtures.js';
import { click, dialog, fill } from './channel-import.js';
import { editor, select } from './connector-panel.js';
import { press, tab, visibleField } from './editor-controls.js';
import { fixture, properties } from '../../e2e/delimited-fixtures.js';

async function setup(channel = fixture(), surface = 'edit') {
    const { writes } = await editor(channel, surface);
    return async () => {
        const count = writes.length;
        await click('Save Changes');
        await waitFor(() => expect(writes).toHaveLength(count + 1));
        const toast = await screen.findAllByText(/Saved/, { selector: '.toast-msg' });
        expect(isInaccessible(toast[0])).toBe(false);
        return writes[count].postDataJSON().channel;
    };
}

async function open() {
    await click('Set Data Types');
    return dialog('Set Data Types');
}

const field = (modal: HTMLElement, label: string, i = 0) => within(modal).getAllByLabelText<HTMLInputElement>(label)[i];
const dataType = (modal: HTMLElement) => modal.querySelector<HTMLSelectElement>('table.dt tbody tr select')!;
async function check(checkbox: HTMLInputElement, checked = true) {
    if (checkbox.checked !== checked) await press(checkbox);
    expect(checkbox.checked).toBe(checked);
}

test('Delimited defaults omit arrays and a save repairs legacy null/empty arrays on every transformer side', async () => {
    const channel = fixture();
    channel.destinationConnectors.connector[0].responseTransformer.inboundProperties.serializationProperties.columnWidths = { int: [] };
    const save = await setup(channel);
    const modal = await open();
    await select(dataType(modal), 'RAW');
    await select(dataType(modal), 'DELIMITED');
    expect(field(modal, 'Column Widths').value).toBe('');
    await click('OK', modal);
    const saved = await save();
    for (const connector of [saved.sourceConnector, fixtureDestinations(saved)[0]]) {
        for (const transformer of [connector.transformer, connector.responseTransformer].filter(Boolean)) {
            for (const side of ['inbound', 'outbound']) {
                const props = transformer[`${side}Properties`];
                expect(props.serializationProperties).not.toHaveProperty('columnWidths');
                expect(props.serializationProperties).not.toHaveProperty('columnNames');
                expect(props.deserializationProperties).not.toHaveProperty('columnWidths');
            }
        }
    }
    expect(fixtureDestinations(saved)[0].responseTransformer.inboundProperties.future).toEqual({ keep: 'unknown' });
});

test('Delimited lists preserve singleton/array wire shapes, cancel edits, and omit cleared lists', async () => {
    const channel = fixture();
    const inbound = properties({ int: 5 }, { string: ['first', 'second'] });
    channel.sourceConnector.transformer.inboundProperties = inbound;
    channel.sourceConnector.transformer.outboundProperties = properties({ int: [5, 3] }, { string: 'only' });
    const save = await setup(channel);
    let modal = await open();
    expect(field(modal, 'Column Widths').value).toBe('5');
    expect(field(modal, 'Column Widths', 1).value).toBe('5,3');
    expect(field(modal, 'Column Names').value).toBe('first,second');
    fill(field(modal, 'Column Widths'), '9,7');
    await click('Cancel', modal);
    modal = await open();
    expect(field(modal, 'Column Widths').value).toBe('5');
    await click('OK', modal);
    const saved = await save();
    expect(saved.sourceConnector.transformer.inboundProperties.serializationProperties).toEqual(inbound.serializationProperties);
    expect(saved.sourceConnector.transformer.outboundProperties.serializationProperties.columnNames).toEqual({ string: 'only' });
    modal = await open();
    fill(field(modal, 'Column Widths'), '');
    fill(field(modal, 'Column Names'), '');
    await click('OK', modal);
    const cleared = await save();
    const sent = cleared.sourceConnector.transformer.inboundProperties;
    expect(sent.serializationProperties).not.toHaveProperty('columnWidths');
    expect(sent.serializationProperties).not.toHaveProperty('columnNames');
    expect(sent.future).toEqual({ keep: 'unknown' });
    expect(sent.serializationProperties.future).toBe('17');
});

test('engine-accepted legacy column names survive an unrelated save', async () => {
    const channel = fixture();
    channel.sourceConnector.transformer.inboundProperties.serializationProperties.columnNames = { string: ['ª', 'µ', 'º'] };
    const save = await setup(channel);
    fill(await visibleField('.panel input[type=text]'), 'Legacy column names retained');
    const saved = await save();
    expect(saved.sourceConnector.transformer.inboundProperties.serializationProperties.columnNames)
        .toEqual({ string: ['ª', 'µ', 'º'] });
});

test('invalid bulk lists cannot apply; type switches discard obsolete list errors', async () => {
    const save = await setup();
    const modal = await open();
    await check(field(modal, 'Bulk Edit'));
    await check(modal.querySelectorAll<HTMLInputElement>('table.dt tbody tr input[type=checkbox]')[0]);
    fill(field(modal, 'Column Widths'), '0');
    await click('Apply to Selected Connectors', modal);
    await click('OK', modal);
    expect(modal.isConnected && !isInaccessible(modal)).toBe(true);
    await check(field(modal, 'Single Edit'));
    expect(field(modal, 'Column Widths').value).toBe('');
    fill(field(modal, 'Column Widths'), '0');
    await select(dataType(modal), 'RAW');
    await click('OK', modal);
    const saved = await save();
    expect(saved.sourceConnector.transformer.inboundDataType).toBe('RAW');
});

test('partial bulk ignores disabled invalid outbound lists while applying valid inbound lists', async () => {
    const save = await setup();
    const modal = await open();
    await check(field(modal, 'Bulk Edit'));
    await check(modal.querySelectorAll<HTMLInputElement>('table.dt tbody tr input[type=checkbox]')[0]);
    await check(modal.querySelectorAll<HTMLInputElement>('table.dt tbody tr input[type=checkbox]')[1]);
    fill(field(modal, 'Column Widths'), '5,3');
    fill(field(modal, 'Column Widths', 1), '0');
    await check(within(modal).getByRole('checkbox', { name: 'Outbound' }), false);
    await click('Apply to Selected Connectors', modal);
    await click('OK', modal);
    expect(modal.isConnected).toBe(false);
    const saved = await save();
    for (const connector of [saved.sourceConnector, fixtureDestinations(saved)[0]]) {
        expect(connector.transformer.inboundProperties.serializationProperties.columnWidths).toEqual({ int: [5, 3] });
        expect(connector.transformer.outboundProperties.deserializationProperties).not.toHaveProperty('columnWidths');
        expect(connector.transformer.outboundProperties.future).toEqual({ keep: 'unknown' });
    }
});

for (const disabled of ['targets', 'sides']) {
    test(`unused invalid bulk draft does not block OK with no selected ${disabled}`, async () => {
        const save = await setup();
        const modal = await open();
        await check(field(modal, 'Bulk Edit'));
        fill(field(modal, 'Column Widths'), '0');
        const targets = () => modal.querySelectorAll<HTMLInputElement>('table.dt tbody tr input[type=checkbox]');
        if (disabled === 'sides') {
            await check(targets()[0]);
            for (const name of ['Inbound', 'Outbound']) await check(within(modal).getByRole('checkbox', { name }), false);
        } else {
            for (let i = 0; i < targets().length; i++) await check(targets()[i], false);
        }
        await click('Apply to Selected Connectors', modal);
        const warning = await dialog('Warning');
        expect(warning.textContent).toContain(disabled === 'targets' ? 'Select at least one connector' : 'Choose Inbound and/or Outbound to apply');
        await press(within(warning).getAllByRole('button', { name: 'Close' }).at(-1)!);
        await click('OK', modal);
        expect(modal.isConnected).toBe(false);
        const saved = await save();
        expect(saved.sourceConnector.transformer.inboundProperties.serializationProperties).not.toHaveProperty('columnWidths');
    });
}

for (const surface of ['transformer/0', 'transformer/1', 'response/1']) {
    test(`Delimited ${surface} properties use the same validation and cancel contract`, async () => {
        const save = await setup(fixture(), surface);
        await tab('Message Templates');
        await press((await screen.findAllByRole('button', { name: 'Properties…' }))[0]);
        let modal = await dialog('Inbound Data Type Properties — Delimited Text');
        fill(field(modal, 'Column Widths'), '0');
        await click('OK', modal);
        expect(modal.isConnected && !isInaccessible(modal)).toBe(true);
        await click('Cancel', modal);
        await press((await screen.findAllByRole('button', { name: 'Properties…' }))[0]);
        modal = await dialog('Inbound Data Type Properties — Delimited Text');
        expect(field(modal, 'Column Widths').value).toBe('');
        fill(field(modal, 'Column Widths'), '5,3');
        fill(field(modal, 'Column Names'), 'first,second');
        await click('OK', modal);
        await click('Back to Channel');
        const saved = await save();
        const connector = surface === 'transformer/0' ? saved.sourceConnector : fixtureDestinations(saved)[0];
        const target = surface.startsWith('response') ? connector.responseTransformer : connector.transformer;
        expect(target.inboundProperties.serializationProperties).toMatchObject({ columnWidths: { int: [5, 3] }, columnNames: { string: ['first', 'second'] }, future: '17' });
    });
}
