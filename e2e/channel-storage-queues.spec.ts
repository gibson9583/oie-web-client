import type { Page, Request } from '@playwright/test';
import { test, expect } from './base.js';
import { mockEngine } from './mock.js';
import { makeChannel } from './connector-fixtures.js';

async function setup(page: Page, surface: 'edit' | 'guided') {
    let channel = makeChannel('queue-storage');
    if (surface === 'edit') {
        channel.properties.messageStorageMode = 'RAW';
        channel.sourceConnector.properties.sourceConnectorProperties.respondAfterProcessing = false;
    } else {
        const destination = structuredClone(channel.destinationConnectors.connector[0]);
        destination.metaDataId = 2;
        destination.name = 'Queued Archive';
        destination.enabled = false;
        destination.properties.destinationConnectorProperties.queueEnabled = true;
        channel.destinationConnectors.connector.push(destination);
    }
    const writes: string[] = [];
    await mockEngine(page, {
        'GET /channels/queue-storage': () => ({ channel }),
        'PUT /channels/queue-storage': (request: Request) => {
            channel = request.postDataJSON().channel;
            writes.push(channel.properties.messageStorageMode);
            return true;
        }
    });
    await page.goto(`/channels/queue-storage/${surface}`);
    return writes;
}

test('classic save blocks Disabled storage with source queueing enabled', async ({ page }) => {
    const writes = await setup(page, 'edit');
    const storage = page.getByRole('slider', { name: 'Message storage mode' });
    const save = page.getByRole('button', { name: 'Save Changes', exact: true });
    await storage.press('Home');
    await expect(storage).toHaveValue('1');
    await save.click();

    const error = page.getByRole('dialog', { name: 'Cannot Save Channel', exact: true });
    await expect(error).toContainText('Disable source connector queueing before using Disabled message storage.');
    expect(writes).toEqual([]);
    await error.getByRole('button', { name: 'OK', exact: true }).click();

    await storage.press('End');
    await expect(storage).toHaveValue('5');
    await save.click();
    await expect.poll(() => writes).toEqual(['DEVELOPMENT']);
});

test('guided save blocks Raw storage when a disabled destination still has queueing enabled', async ({ page }) => {
    const writes = await setup(page, 'guided');
    await page.locator('.wiz-step', { hasText: 'Channel Options' }).click();
    const save = page.getByRole('button', { name: 'Save Changes', exact: true });
    await page.getByRole('button', { name: 'Raw', exact: true }).click();
    await save.click();

    const warning = page.getByRole('dialog', { name: 'Warning', exact: true });
    await expect(warning).toContainText('Disable destination queueing before using Raw message storage (Queued Archive).');
    expect(writes).toEqual([]);
    await warning.getByRole('button', { name: 'Close', exact: true }).last().click();

    await page.getByRole('button', { name: 'Production', exact: true }).click();
    await save.click();
    await expect.poll(() => writes).toEqual(['PRODUCTION']);
});
