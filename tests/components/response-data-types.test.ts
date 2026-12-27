// @vitest-environment jsdom
import { expect, test } from 'vitest';
import { screen, within } from '@testing-library/react';
import { responseTypes } from '../../e2e/response-types-fixture.js';
import { mountApp } from './app.jsx';
import { change, check, click, close, modal, press, shown, visibleField, plugins } from './channel-controls.js';

async function open(prepare?: (channel: any) => void) {
    const { initial, writes, fixtures } = responseTypes(prepare);
    await mountApp('/channels/response-types/edit', { fixtures, plugins: plugins('datatype-hl7v2', 'datatype-delimited', 'datatype-raw', 'datatype-xml') });
    await click('Set Data Types');
    const dialog = await modal('Set Data Types');
    const row = (name: string) => within(dialog).getByRole('cell', { name }).closest('tr')!;
    const save = async () => {
        await click('OK', dialog);
        await click('Save Changes');
        await expect.poll(() => writes.length).toBe(1);
        return writes[0];
    };
    return { initial, writes, dialog, row, save };
}

test('each destination has an editable response with ACK validation, including disabled destinations', async () => {
    const { initial, dialog, row, save } = await open();
    expect(dialog.querySelectorAll('tbody tr')).toHaveLength(5);
    for (const name of ['Primary — Response', 'Secondary — Response']) {
        change(row(name).querySelectorAll('select')[0], 'HL7V2');
        change(row(name).querySelectorAll('select')[1], 'HL7V2');
        await shown('Response Validation', dialog);
        expect(within(dialog).queryByText('Response Generation')).toBeNull();
        change(within(dialog).getByText('Successful ACK Codes').closest('.field')!.querySelector('input')!, 'AA');
    }
    const saved = await save();
    for (const [index, dest] of saved.destinationConnectors.connector.entries()) {
        expect(dest.responseTransformer).toMatchObject({ inboundDataType: 'HL7V2', outboundDataType: 'HL7V2',
            inboundProperties: { responseValidationProperties: { successfulACKCode: 'AA' } },
            futureSetting: { value: dest.name } });
        expect(dest.transformer).toEqual(initial.destinationConnectors.connector[index].transformer);
    }
});

test('source outbound updates destination input without touching response types or properties', async () => {
    const { initial, row, save } = await open();
    change(row('Source Connector').querySelectorAll('select')[1], 'XML');
    const saved = await save();
    for (const [index, dest] of saved.destinationConnectors.connector.entries()) {
        expect(dest.transformer.inboundDataType).toBe('XML');
        expect(dest.responseTransformer).toEqual(initial.destinationConnectors.connector[index].responseTransformer);
    }
});

test('destination outbound aligns only its own response types', async () => {
    const { initial, row, save } = await open();
    change(row('Primary').querySelectorAll('select')[1], 'XML');
    expect(row('Primary — Response').querySelectorAll('select')[0].value).toBe('XML');
    expect(row('Primary — Response').querySelectorAll('select')[1].value).toBe('XML');
    const saved = await save();
    expect(saved.destinationConnectors.connector[1].responseTransformer).toEqual(initial.destinationConnectors.connector[1].responseTransformer);
});

test('bulk response selection exposes validation and leaves unselected transformers intact', async () => {
    const { initial, dialog, row, save } = await open();
    await check(within(dialog).getByRole('radio', { name: 'Bulk Edit' }));
    expect(dialog.querySelectorAll('tbody input[type=checkbox]:checked')).toHaveLength(0);
    for (const name of ['Primary — Response', 'Secondary — Response']) await check(within(row(name)).getByRole('checkbox'));
    const panels = () => dialog.querySelectorAll('.panel:has(.panel-header)');
    change(panels()[0].querySelector('select')!, 'HL7V2');
    change(panels()[1].querySelector('select')!, 'HL7V2');
    await shown('Response Validation', dialog);
    expect(within(dialog).queryByText('Response Generation')).toBeNull();
    change(within(dialog).getByText('Successful ACK Codes').closest('.field')!.querySelector('input')!, 'CA');
    await click('Apply to Selected Connectors', dialog);
    const saved = await save();
    expect(saved.sourceConnector.transformer).toEqual(initial.sourceConnector.transformer);
    for (const [index, dest] of saved.destinationConnectors.connector.entries()) {
        expect(dest.transformer).toEqual(initial.destinationConnectors.connector[index].transformer);
        expect(dest.responseTransformer.inboundProperties.responseValidationProperties.successfulACKCode).toBe('CA');
        expect(dest.responseTransformer.outboundDataType).toBe('HL7V2');
    }
});

test('bulk selection starts empty and resets when re-entered', async () => {
    const { initial, dialog, row, writes } = await open();
    await check(within(dialog).getByRole('radio', { name: 'Bulk Edit' }));
    expect(dialog.querySelectorAll('tbody input[type=checkbox]:checked')).toHaveLength(0);
    await check(within(row('Primary — Response')).getByRole('checkbox'));
    await check(within(dialog).getByRole('radio', { name: 'Single Edit' }));
    await check(within(dialog).getByRole('radio', { name: 'Bulk Edit' }));
    expect(dialog.querySelectorAll('tbody input[type=checkbox]:checked')).toHaveLength(0);
    change(dialog.querySelector<HTMLSelectElement>('.panel select')!, 'HL7V2');
    await click('Apply to Selected Connectors', dialog);
    const warning = await modal('Warning');
    expect(warning.textContent).toContain('Select at least one connector');
    await close(warning);
    await click('OK', dialog);
    change(await visibleField('.panel input[type=text]'), 'Bulk selection unchanged');
    await click('Save Changes');
    await expect.poll(() => writes.length).toBe(1);
    for (const [index, dest] of writes[0].destinationConnectors.connector.entries()) {
        expect(dest.responseTransformer).toEqual(initial.destinationConnectors.connector[index].responseTransformer);
    }
});

test('Cancel discards response type and property changes', async () => {
    const { initial, dialog, row, writes } = await open();
    change(row('Primary — Response').querySelectorAll('select')[0], 'HL7V2');
    await click('Cancel', dialog);
    expect(dialog.isConnected).toBe(false);
    change(await visibleField('.panel input[type=text]'), 'Only change the name');
    await click('Save Changes');
    await expect.poll(() => writes.length).toBe(1);
    for (const [index, dest] of writes[0].destinationConnectors.connector.entries()) {
        expect(dest.responseTransformer).toEqual(initial.destinationConnectors.connector[index].responseTransformer);
    }
});

test('failed validation and Cancel do not materialize a missing response transformer', async () => {
    const { dialog, row, writes } = await open(channel => {
        delete channel.destinationConnectors.connector[0].responseTransformer;
    });
    change(row('Primary — Response').querySelectorAll('select')[0], 'DELIMITED');
    change(within(dialog).getAllByLabelText('Column Widths')[0], '0');
    await press(within(row('Source Connector')).getByRole('cell', { name: 'Source Connector' }));
    await click('OK', dialog);
    expect(screen.getByRole('dialog', { name: 'Set Data Types' })).toBe(dialog);
    await click('Cancel', dialog);
    change(await visibleField('.panel input[type=text]'), 'Unrelated name edit');
    await click('Save Changes');
    await expect.poll(() => writes.length).toBe(1);
    expect(writes[0].destinationConnectors.connector[0]).not.toHaveProperty('responseTransformer');
});

test('response-only inbound bulk can save while disabled outbound has an invalid array draft', async () => {
    const { initial, dialog, row, save } = await open();
    await check(within(dialog).getByRole('radio', { name: 'Bulk Edit' }));
    await check(within(row('Primary — Response')).getByRole('checkbox'));
    const panels = () => dialog.querySelectorAll('.panel:has(.panel-header)');
    change(panels()[0].querySelector('select')!, 'XML');
    change(panels()[1].querySelector('select')!, 'DELIMITED');
    change(within(dialog).getAllByLabelText('Column Widths')[0], '0');
    await check(within(dialog).getByRole('checkbox', { name: 'Outbound' }), false);
    await click('Apply to Selected Connectors', dialog);
    const saved = await save();
    expect(saved.destinationConnectors.connector[0].responseTransformer).toMatchObject({ inboundDataType: 'XML', outboundDataType: 'RAW', futureSetting: { value: 'Primary' } });
    expect(saved.sourceConnector.transformer).toEqual(initial.sourceConnector.transformer);
    expect(saved.destinationConnectors.connector[0].transformer).toEqual(initial.destinationConnectors.connector[0].transformer);
    expect(saved.destinationConnectors.connector[1]).toEqual(initial.destinationConnectors.connector[1]);
});
