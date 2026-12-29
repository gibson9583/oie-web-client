import { test, expect } from './base.js';
import { mockEngine } from './mock.js';
import { responseTypes } from './response-types-fixture.js';

async function open(page: any, prepare?: (channel: any) => void) {
    const { initial, writes, fixtures } = responseTypes(prepare);
    await mockEngine(page, fixtures);
    await page.goto('/channels/response-types/edit');
    await page.getByRole('button', { name: 'Set Data Types', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'Set Data Types', exact: true });
    const row = (name: string) => dialog.locator('tbody tr').filter({ has: page.getByRole('cell', { name, exact: true }) });
    const save = async () => {
        await dialog.getByRole('button', { name: 'OK', exact: true }).click();
        await page.getByRole('button', { name: 'Save Changes', exact: true }).click();
        await expect.poll(() => writes.length).toBe(1);
        return writes[0];
    };
    return { initial, writes, dialog, row, save };
}

test(`Escape discards response type and property changes`, async ({ page }) => {
    const { initial, dialog, row, writes } = await open(page);
    const response = row('Primary — Response');
    const inbound = response.getByRole('combobox', { name: 'Primary — Response inbound type', exact: true });
    await inbound.selectOption('HL7V2');
    await expect(inbound).toBeFocused();
    await expect(inbound).toHaveValue('HL7V2');

    // Escape leaves the inline editor before it dismisses Set Data Types.
    await page.keyboard.press('Escape');
    await expect(response).toBeFocused();
    await expect(dialog).toBeVisible();
    await expect(inbound).toHaveValue('HL7V2');
    await page.keyboard.press('Escape');
    await expect(dialog).toHaveCount(0);
    await page.locator('.panel input[type=text]').first().fill('Only change the name');
    await page.getByRole('button', { name: 'Save Changes', exact: true }).click();
    await expect.poll(() => writes.length).toBe(1);
    for (const [index, dest] of writes[0].destinationConnectors.connector.entries()) {
        expect(dest.responseTransformer).toEqual(initial.destinationConnectors.connector[index].responseTransformer);
    }
});

test('hidden response array errors block OK and preserve imported metadata when repaired', async ({ page }) => {
    const { dialog, row, save } = await open(page, channel => {
        const response = channel.destinationConnectors.connector[0].responseTransformer;
        for (const side of ['inbound', 'outbound']) {
            response[`${side}DataType`] = 'DELIMITED';
            response[`${side}Properties`] = {
                '@class': 'com.mirth.connect.plugins.datatypes.delimited.DelimitedDataTypeProperties', future: { keep: 'properties' },
                serializationProperties: { columnWidths: { int: side === 'inbound' ? '0' : [7, 2], '@class': 'int-array', '@future': 'keep' } },
                deserializationProperties: {},
            };
        }
    });
    await dialog.getByRole('button', { name: 'OK', exact: true }).click();
    await expect(dialog).toBeVisible();
    await expect(dialog.getByRole('alert').first()).toContainText('Primary — Response inbound:');
    await row('Primary — Response').getByRole('cell', { name: 'Primary — Response', exact: true }).click();
    const widths = dialog.getByLabel('Column Widths', { exact: true }).first();
    await expect(widths).toHaveValue('0');
    await widths.fill('5,3');
    await row('Source Connector').getByRole('cell', { name: 'Source Connector', exact: true }).click();
    const saved = (await save()).destinationConnectors.connector[0].responseTransformer;
    expect(saved.inboundProperties.serializationProperties.columnWidths).toEqual({ int: [5, 3], '@class': 'int-array', '@future': 'keep' });
    expect(saved.outboundProperties.serializationProperties.columnWidths).toEqual({ int: [7, 2], '@class': 'int-array', '@future': 'keep' });
    expect(saved.inboundProperties.future).toEqual({ keep: 'properties' });
    expect(saved.futureSetting).toEqual({ value: 'Primary' });
});
