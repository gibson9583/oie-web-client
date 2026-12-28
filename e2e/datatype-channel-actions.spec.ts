import { test, expect } from './base.js';
import { mockEngine } from './mock.js';
import { legacyChannel, bundledLibrary, delimitedFixture, expectNormalized } from './delimited-channel-fixture.js';
import type { Page } from '@playwright/test';

async function importFile(page: Page, channel: any, wrapped = true) {
    const chooser = page.waitForEvent('filechooser');
    await page.getByRole('button', { name: 'Import Channel', exact: true }).click();
    await (await chooser).setFiles({ name: 'delimited.json', mimeType: 'application/json',
        buffer: Buffer.from(JSON.stringify(wrapped ? { channel } : channel)) });
}

async function setup(page: Page, channels: any[] = [], overrides: Record<string, any> = {}) {
    const { fixtures, writes, events } = delimitedFixture(channels, overrides);
    await mockEngine(page, fixtures);
    await page.goto('/channels');
    await expect(page.getByRole('button', { name: 'Import Channel', exact: true })).toBeVisible();
    return { writes, events };
}

test('invalid JSON response arrays prevent library writes; corrected import can retry', async ({ page }) => {
    const { writes, events } = await setup(page);
    const channel = legacyChannel();
    channel.exportData.codeTemplateLibraries = { codeTemplateLibrary: [bundledLibrary] };
    channel.destinationConnectors.connector[0].responseTransformer.outboundProperties.deserializationProperties.columnWidths = '0';
    await importFile(page, channel);
    const error = page.getByRole('dialog', { name: 'Error', exact: true });
    await expect(error).toContainText('responseTransformer outbound');
    expect(events).toEqual([]);
    expect(writes).toEqual([]);
    await error.getByRole('button', { name: 'Close', exact: true }).last().click();
    channel.destinationConnectors.connector[0].responseTransformer.outboundProperties.deserializationProperties.columnWidths = null;
    await importFile(page, channel);
    await page.getByRole('dialog', { name: 'Import Channel', exact: true }).getByRole('button', { name: 'Yes', exact: true }).click();
    await expect(page).toHaveURL(/\/channels\/copy-delimited\/edit/);
    expect(events).toEqual(['library']);
    await page.getByRole('button', { name: 'Save Changes', exact: true }).click();
    await expect(page.getByText('Saved Legacy Delimited', { exact: true })).toBeVisible();
    expect(events).toEqual(['library', 'create']);
    expectNormalized(expect, writes[0]);
    expect(writes[0].exportData).not.toHaveProperty('codeTemplateLibraries');
});
