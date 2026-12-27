import { test, expect } from './base.js';
import { mockEngine } from './mock.js';
import { fixture, properties } from './delimited-fixtures.js';
import type { Page, Request } from '@playwright/test';

async function setup(page: Page, channel = fixture(), surface = 'edit') {
    let server = structuredClone(channel);
    const writes: any[] = [];
    await mockEngine(page, {
        [`GET /channels/${channel.id}`]: () => ({ channel: server }),
        [`PUT /channels/${channel.id}`]: (request: Request) => {
            server = request.postDataJSON().channel;
            writes.push(structuredClone(server));
            return true;
        }
    });
    await page.goto(`/channels/${channel.id}/${surface}`);
    return writes;
}
async function dialog(page: Page) {
    await page.getByRole('button', { name: 'Set Data Types', exact: true }).click();
    return page.getByRole('dialog', { name: 'Set Data Types', exact: true });
}
async function save(page: Page, writes: any[], expected: number) {
    await page.getByRole('button', { name: 'Save Changes', exact: true }).click();
    await expect.poll(() => writes.length).toBe(expected);
    await expect(page.locator('.toast').filter({ hasText: 'Saved' }).first()).toBeVisible();
}

test('engine true/false/null column names stay valid and save as strings', async ({ page }) => {
    const channel = fixture();
    channel.sourceConnector.transformer.inboundProperties = properties(null, { string: ['true', 'false', 'null', 'normal'] });
    channel.sourceConnector.transformer.outboundProperties = properties(null, { string: 'true' });
    const writes = await setup(page, channel);
    const modal = await dialog(page);
    const names = modal.getByLabel('Column Names', { exact: true });
    await expect(names.first()).toHaveValue('true,false,null,normal');
    await expect(names.first()).toHaveAttribute('aria-invalid', 'false');
    await modal.getByRole('button', { name: 'Cancel', exact: true }).click();
    await page.locator('.panel input[type=text]').first().fill('Unrelated rename');
    await save(page, writes, 1);
    expect(writes[0].sourceConnector.transformer.inboundProperties.serializationProperties.columnNames).toEqual({ string: ['true', 'false', 'null', 'normal'] });
    expect(writes[0].sourceConnector.transformer.outboundProperties.serializationProperties.columnNames).toEqual({ string: 'true' });
});

test('invalid Delimited widths/names block OK even on hidden rows, then valid values save as typed arrays', async ({ page }) => {
    const writes = await setup(page);
    const modal = await dialog(page);
    const widths = modal.getByLabel('Column Widths', { exact: true }).first();
    for (const invalid of ['0', '-1', '1.5', '2147483648', '5,,3']) {
        await widths.fill(invalid);
        await expect(widths).toHaveAttribute('aria-invalid', 'true');
        await modal.getByRole('button', { name: 'OK', exact: true }).click();
        await expect(modal).toBeVisible();
        expect(writes).toHaveLength(0);
    }
    await modal.locator('table.dt tbody tr').nth(1).locator('td').first().click();
    await modal.getByRole('button', { name: 'OK', exact: true }).click();
    await expect(modal).toBeVisible();
    await modal.locator('table.dt tbody tr').first().locator('td').first().click();
    await expect(widths).toHaveValue('5,,3');
    await widths.fill('+5,3,');
    await expect(widths).toHaveAttribute('aria-invalid', 'false');
    await modal.getByLabel('Column Names', { exact: true }).first().fill('1bad');
    await modal.getByRole('button', { name: 'OK', exact: true }).click();
    await expect(modal).toBeVisible();
    await modal.getByLabel('Column Names', { exact: true }).first().fill('first,second,');
    await modal.getByLabel('Column Widths', { exact: true }).nth(1).fill('4,2');
    await modal.getByRole('button', { name: 'OK', exact: true }).click();
    await save(page, writes, 1);
    expect(writes[0].sourceConnector.transformer.inboundProperties.serializationProperties).toMatchObject({ columnWidths: { int: [5, 3] }, columnNames: { string: ['first', 'second'] } });
    expect(writes[0].sourceConnector.transformer.outboundProperties.deserializationProperties.columnWidths).toEqual({ int: [4, 2] });
});
