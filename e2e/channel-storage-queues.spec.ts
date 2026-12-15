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

for (const fixture of [
    'omitted response flag',
    'uppercase response flag',
    'empty source settings',
    'whitespace-only source settings',
    'wrapped true response flag',
    'uppercase destination flag',
    'wrapped destination flag',
    'null source settings',
    'singleton source settings',
    'singleton true response flag',
    'singleton destination flag',
    'singleton typed destination flag',
    'singleton destination settings',
    'singleton source properties',
    'singleton destination properties'
] as const) {
    const needsCorrection = !fixture.includes('true response flag');
    const json = fixture.startsWith('singleton') || fixture === 'null source settings';
    test(`Save and Deploy ${needsCorrection ? 'blocks incompatible queueing' : 'keeps source queueing off'} after importing ${fixture}`, async ({ page }) => {
        let channel = makeChannel('imported-queue');
        const fromSource = !fixture.includes('destination');
        const imported = structuredClone(fromSource ? channel.sourceConnector : channel.destinationConnectors.connector[0]);
        const typedTrue = { '@class': 'boolean', $: 'true' };
        imported.name = 'Imported queue';
        const props = imported.properties;
        const compatibleSourceFlag = fixture === 'singleton true response flag' ? [typedTrue] : typedTrue;
        if (fixture === 'omitted response flag') delete props.sourceConnectorProperties.respondAfterProcessing;
        else if (fixture === 'uppercase response flag') props.sourceConnectorProperties.respondAfterProcessing = 'FALSE';
        else if (fixture === 'empty source settings') props.sourceConnectorProperties = {};
        else if (fixture === 'whitespace-only source settings') props.sourceConnectorProperties = ' \n ';
        else if (fixture === 'null source settings') props.sourceConnectorProperties = null;
        else if (fixture === 'singleton source properties') props.sourceConnectorProperties.respondAfterProcessing = false;
        else if (fixture === 'singleton source settings') {
            props.sourceConnectorProperties = [{ ...props.sourceConnectorProperties, respondAfterProcessing: [false], processingThreads: 2 }];
        } else if (!needsCorrection) {
            props.sourceConnectorProperties.respondAfterProcessing = compatibleSourceFlag;
            props.sourceConnectorProperties.processingThreads = 2;
        } else {
            const settings = props.destinationConnectorProperties;
            if (fixture === 'singleton destination settings') props.destinationConnectorProperties = [{ ...settings, queueEnabled: true, retryCount: 7 }];
            else if (fixture === 'singleton destination flag') settings.queueEnabled = [true];
            else if (fixture === 'singleton typed destination flag') settings.queueEnabled = [typedTrue];
            else settings.queueEnabled = fixture === 'wrapped destination flag' ? typedTrue : 'TRUE';
        }
        if (fixture.endsWith('properties')) imported.properties = [props];
        const writes: unknown[] = [];
        let deployments = 0;
        await mockEngine(page, {
            'GET /channels/imported-queue': () => ({ channel }),
            'PUT /channels/imported-queue': (request: Request) => {
                channel = request.postDataJSON().channel;
                const settings = fromSource ? channel.sourceConnector.properties.sourceConnectorProperties
                    : channel.destinationConnectors.connector[1].properties.destinationConnectorProperties;
                const saved = Array.isArray(settings) ? settings[0] : settings;
                writes.push(saved?.[fromSource ? 'respondAfterProcessing' : 'queueEnabled']);
                if (fixture === 'singleton source settings') expect(saved.processingThreads).toBe(2);
                if (fixture === 'singleton destination settings') expect(saved.retryCount).toBe(7);
                return true;
            },
            'POST /channels/imported-queue/_deploy': () => { deployments++; return ''; }
        });

        const button = (name: string) => page.getByRole('button', { name, exact: true });
        const saveAndDeploy = async () => {
            if (fromSource) {
                await button('Deploy Channel').click();
                await page.getByRole('dialog', { name: 'Deploy Channel', exact: true }).getByRole('button', { name: 'Save and Deploy', exact: true }).click();
            } else await button('Save & Deploy').click();
        };
        await page.goto('/channels/imported-queue/edit');
        await page.getByRole('slider', { name: 'Message storage mode' }).fill(fromSource ? '1' : '3');
        await page.getByRole('tab', { name: fromSource ? 'Source' : 'Destinations', exact: true }).click();
        const chooser = page.waitForEvent('filechooser');
        await button('Import Connector').click();
        await (await chooser).setFiles(json
            ? { name: 'connector.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify({ connector: imported })) }
            : { name: 'connector.xml', mimeType: 'text/xml', buffer: Buffer.from(fixtureXml('connector', imported)) });

        if (fromSource) {
            await expect.poll(() => page.evaluate(async () =>
                (await import(String('/core/store.js'))).getState('editingChannel').sourceConnector.name
            )).toBe('Imported queue');
            const queue = page.locator('select:has(option[value="on"]):has(option[value="off"])');
            if (needsCorrection) {
                await saveAndDeploy();
                const error = page.getByRole('dialog', { name: 'Cannot Save Channel', exact: true });
                await expect(error).toContainText('Disable source connector queueing before using Disabled message storage.');
                expect(writes).toEqual([]);
                expect(deployments).toBe(0);
                await error.getByRole('button', { name: 'OK', exact: true }).click();
                await expect(queue).toHaveValue('on');
                await queue.selectOption('off');
            } else {
                await expect(queue).toHaveValue('off');
                await expect(page.locator('input[type="number"][min="1"]')).toHaveValue('2');
            }
        } else {
            await expect(page.getByRole('row', { name: /Imported queue/ })).toBeVisible();
            await expect(page.getByRole('radio', { name: 'Always', exact: true })).toBeChecked();
            await button('Open in Wizard').click();
            await saveAndDeploy();
            const warning = page.getByRole('dialog', { name: 'Warning', exact: true });
            await expect(warning).toContainText('Disable destination queueing before using Raw message storage (Imported queue).');
            expect(writes).toEqual([]);
            expect(deployments).toBe(0);
            await warning.getByRole('button', { name: 'Close', exact: true }).last().click();

            await page.locator('.wiz-step', { hasText: 'Destinations' }).click();
            await page.getByText('Imported queue', { exact: true }).click();
            await expect(page.getByRole('radio', { name: 'Always', exact: true })).toBeChecked();
            await page.getByRole('radio', { name: 'Never', exact: true }).check();
        }
        await saveAndDeploy();
        await expect.poll(() => deployments).toBe(1);
        expect(writes).toEqual([needsCorrection ? fromSource : compatibleSourceFlag]);
    });
}

for (const field of ['storage mode', 'channel properties', 'source properties', 'destination properties', 'destinations'] as const) {
    test(`Save checks queue compatibility after importing singleton JSON ${field}`, async ({ page }) => {
        const channel = makeChannel('wrapped-storage');
        const source = field === 'source properties';
        const guided = field === 'destinations';
        channel.properties.messageStorageMode = source ? 'DISABLED' : 'RAW';
        if (source) channel.sourceConnector.properties.sourceConnectorProperties.respondAfterProcessing = false;
        else channel.destinationConnectors.connector[0].properties.destinationConnectorProperties.queueEnabled = true;
        if (field === 'storage mode') channel.properties.messageStorageMode = ['RAW'];
        if (field === 'channel properties') channel.properties = [channel.properties];
        if (field === 'source properties') channel.sourceConnector.properties = [channel.sourceConnector.properties];
        if (field === 'destination properties') {
            const dest = channel.destinationConnectors.connector[0];
            dest.properties = [dest.properties];
        }
        if (field === 'destinations') channel.destinationConnectors = [channel.destinationConnectors];
        let saved: typeof channel;
        let deployments = 0;
        await mockEngine(page, {
            'GET /channels/wrapped-storage': () => saved ? { channel: saved } : null,
            'POST /channels': (request: Request) => {
                saved = request.postDataJSON().channel;
                return true;
            },
            'POST /channels/wrapped-storage/_deploy': () => { deployments++; return ''; }
        });
        const button = (name: string) => page.getByRole('button', { name, exact: true });
        const saveImportedChannel = async () => {
            if (guided) {
                await button('Channels').click();
                await page.getByRole('dialog').getByRole('button', { name: 'Save', exact: true }).click();
                return;
            }
            await button('Deploy Channel').click();
            await page.getByRole('dialog', { name: 'Deploy Channel', exact: true })
                .getByRole('button', { name: 'Save and Deploy', exact: true }).click();
        };
        await page.goto('/channels');
        await expect(page.getByText('Demo Started', { exact: true })).toBeVisible();
        const chooser = page.waitForEvent('filechooser');
        await button('Import Channel').click();
        await (await chooser).setFiles({
            name: 'channel.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify({ channel }))
        });

        const storage = page.getByRole('slider', { name: 'Message storage mode' });
        await expect(storage).toBeVisible();
        if (guided) await button('Open in Wizard').click();
        await saveImportedChannel();
        const error = page.getByRole('dialog', { name: guided ? 'Warning' : 'Cannot Save Channel', exact: true });
        await expect(error).toContainText(source
            ? 'Disable source connector queueing before using Disabled message storage.'
            : 'Disable destination queueing before using Raw message storage (Destination 1).');
        expect(saved).toBeUndefined();
        expect(deployments).toBe(0);
        const dismiss = error.getByRole('button', { name: guided ? 'Close' : 'OK', exact: true });
        await dismiss.last().click();

        if (source) {
            await expect(storage).toHaveValue('1');
            await page.getByRole('tab', { name: 'Source', exact: true }).click();
            await page.locator('select:has(option[value="on"]):has(option[value="off"])').selectOption('off');
        } else if (guided) {
            await button('Production').click();
        } else {
            await expect(storage).toHaveValue('3');
            await page.getByRole('tab', { name: 'Destinations', exact: true }).click();
            await page.getByRole('radio', { name: 'Never', exact: true }).check();
        }
        await saveImportedChannel();
        await expect.poll(() => saved).toBeDefined();
        if (guided) await expect(page).toHaveURL(/\/channels$/);
        else await expect.poll(() => deployments).toBe(1);
        const savedMode = guided ? 'PRODUCTION' : source ? 'DISABLED' : 'RAW';
        expect(saved.properties.messageStorageMode).toEqual(field === 'storage mode' ? [savedMode] : savedMode);
        if (source) expect(saved.sourceConnector.properties.sourceConnectorProperties.respondAfterProcessing).toBe(true);
        else expect(saved.destinationConnectors.connector[0].properties.destinationConnectorProperties.queueEnabled).toBe(guided);
    });
}
