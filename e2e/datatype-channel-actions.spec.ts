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

test('failed JSON channel write retries with the same normalized payload', async ({ page }) => {
    const attempts: any[] = [];
    await setup(page, [], { 'POST /channels': (request: any) => {
        attempts.push(request.postDataJSON().channel);
        return attempts.length === 1 ? { __status: 500, body: 'channel write failed' } : true;
    } });
    const channel = legacyChannel();
    await importFile(page, channel);
    const save = page.getByRole('button', { name: 'Save Changes', exact: true });
    await save.click();
    const error = page.getByRole('dialog', { name: 'Error', exact: true });
    await expect(error).toContainText('channel write failed');
    await error.getByRole('button', { name: 'Close', exact: true }).last().click();
    await save.click();
    await page.getByRole('dialog', { name: 'Creation Outcome Unknown' }).getByRole('button', { name: 'Retry Creation' }).click();
    await expect(page.getByText('Saved Legacy Delimited', { exact: true })).toBeVisible();
    expect(attempts).toHaveLength(2);
    expect(attempts[1].id).toBe(attempts[0].id);
    expect(attempts[1].sourceConnector).toEqual(attempts[0].sourceConnector);
    expect(attempts[1].destinationConnectors).toEqual(attempts[0].destinationConnectors);
    expectNormalized(expect, attempts[1]);
});

test('Clone normalizes its isolated model and preserves the source channel', async ({ page }) => {
    await page.addInitScript(() => {
        const original = window.structuredClone;
        window.structuredClone = (value: any, options?: StructuredSerializeOptions) => {
            if (value?.id === 'copy-delimited') (window as any).__cloneSource = { value, before: JSON.stringify(value) };
            return original(value, options);
        };
    });
    const source = legacyChannel();
    const { writes } = await setup(page, [source]);
    await page.getByText(source.name, { exact: true }).click();
    await page.getByRole('button', { name: 'Clone Channel', exact: true }).click();
    const prompt = page.getByRole('dialog', { name: 'Clone Channel' });
    await prompt.getByRole('textbox').fill('Delimited clone');
    await prompt.getByRole('button', { name: 'OK' }).click();
    const save = page.getByRole('button', { name: 'Save Changes', exact: true });
    await expect(save).toBeEnabled();
    expect(writes).toHaveLength(0);
    await save.click();
    await expect(page.getByText('Saved Delimited clone', { exact: true })).toBeVisible();
    expect(writes).toHaveLength(1);
    expect(writes[0].id).not.toBe(source.id);
    expect(writes[0].name).toBe('Delimited clone');
    expect(writes[0].revision).toBe(0);
    expectNormalized(expect, writes[0], 'xml');
    expect(await page.evaluate(() => {
        const captured = (window as any).__cloneSource;
        return captured && JSON.stringify(captured.value) === captured.before;
    })).toBe(true);
});
