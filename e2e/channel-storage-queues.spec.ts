import type { Page, Request } from '@playwright/test';
import { test, expect } from './base.js';
import { fixtureXml, mockEngine } from './mock.js';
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
    await storage.fill('1');
    await expect(storage).toHaveValue('1');
    await save.click();

    const error = page.getByRole('dialog', { name: 'Cannot Save Channel', exact: true });
    await expect(error).toContainText('Disable source connector queueing before using Disabled message storage.');
    expect(writes).toEqual([]);
    await error.getByRole('button', { name: 'OK', exact: true }).click();

    await storage.fill('5');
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

for (const tab of ['Source', 'Destinations'] as const) {
    test(`${tab} connector import and Save and Deploy cannot overlap`, async ({ page }) => {
        let channel = makeChannel('queue-import');
        const imported = structuredClone(tab === 'Source' ? channel.sourceConnector : channel.destinationConnectors.connector[0]);
        if (tab === 'Source') imported.properties.sourceConnectorProperties.respondAfterProcessing = false;
        else imported.properties.destinationConnectorProperties.queueEnabled = true;
        let releaseResources!: () => void, releaseSave!: () => void;
        const resources = new Promise<void>(resolve => { releaseResources = resolve; });
        const writeGate = new Promise<void>(resolve => { releaseSave = resolve; });
        let readingResources = false, saving = false;
        const mutations: string[] = [];
        await mockEngine(page, {
            'GET /channels/queue-import': () => ({ channel }),
            'PUT /channels/queue-import': async (request: Request) => {
                saving = true;
                await writeGate;
                channel = request.postDataJSON().channel;
                mutations.push(channel.properties.messageStorageMode);
                return true;
            },
            'POST /channels/queue-import/_deploy': () => { mutations.push('deploy'); return ''; }
        });
        const storage = page.getByRole('slider', { name: 'Message storage mode' });
        const save = page.getByRole('button', { name: 'Save Changes', exact: true });
        const deploy = page.getByRole('button', { name: 'Deploy Channel', exact: true });
        const openTab = (name: string) => page.getByRole('tab', { name, exact: true }).click();
        try {
            await page.goto('/channels/queue-import/edit');
            await storage.fill('1');
            await expect(storage).toHaveValue('1');
            await openTab(tab);
            await page.route('**/api/server/resources', async route => {
                readingResources = true;
                await resources;
                await route.fallback();
            });
            const chooser = page.waitForEvent('filechooser');
            await page.getByRole('button', { name: 'Import Connector', exact: true }).click();
            await (await chooser).setFiles({ name: 'connector.xml', mimeType: 'text/xml', buffer: Buffer.from(fixtureXml('connector', imported)) });
            await expect.poll(() => readingResources).toBe(true);

            for (const action of [save, deploy, page.getByRole('button', { name: 'Debug Channel', exact: true })]) {
                await action.click();
                const warning = page.getByRole('dialog', { name: 'Warning', exact: true });
                await expect(warning).toContainText('Wait for the connector import to finish, then try again.');
                await warning.getByRole('button', { name: 'Close', exact: true }).last().click();
            }
            expect(mutations).toEqual([]);
            expect(saving).toBe(false);

            releaseResources();
            if (tab === 'Source') await expect(page.locator('select:has(option[value="on"]):has(option[value="off"])')).toHaveValue('on');
            else await expect(page.getByRole('radio', { name: 'Always', exact: true })).toBeChecked();
            await save.click();
            const error = page.getByRole('dialog', { name: 'Cannot Save Channel', exact: true });
            await expect(error).toContainText(`Disable ${tab === 'Source' ? 'source connector' : 'destination'} queueing`);
            await error.getByRole('button', { name: 'OK', exact: true }).click();
            expect(mutations).toEqual([]);

            await openTab('Summary');
            await storage.fill('5');
            await expect(storage).toHaveValue('5');
            await openTab(tab);
            await deploy.click();
            await page.getByRole('dialog', { name: 'Deploy Channel', exact: true }).getByRole('button', { name: 'Save and Deploy', exact: true }).click();
            await expect.poll(() => saving).toBe(true);
            // A queued task event must still be rejected inside the save lock.
            await page.locator('button').filter({ hasText: /^Import Connector$/ }).dispatchEvent('click');
            await expect(page.locator('input[type="file"]')).toHaveCount(0);
            releaseSave();
            await expect.poll(() => mutations).toEqual(['DEVELOPMENT', 'deploy']);
            if (tab === 'Source') {
                expect(channel.sourceConnector.properties.sourceConnectorProperties.respondAfterProcessing).toBe(false);
            } else {
                const destinations = channel.destinationConnectors.connector;
                expect(destinations).toHaveLength(2);
                expect(destinations[1].properties.destinationConnectorProperties.queueEnabled).toBe(true);
            }
        } finally {
            releaseResources();
            releaseSave();
        }
    });
}
