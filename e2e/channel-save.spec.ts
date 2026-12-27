import type { Locator, Page, Request } from '@playwright/test';
import { test, expect } from './base.js';
import { fixtureXml, mockEngine } from './mock.js';
import { makeChannel } from './connector-fixtures.js';

test('F03: transformer/0 preserves its original baseline and guarded payload', async ({ page }) => {
    let channel: any = makeChannel('guard');
    channel.revision = 3;
    const stamp = Date.now() + 86400000;
    channel.exportData = { metadata: { enabled: true, lastModified: { time: stamp, timezone: 'UTC' }, userId: 1 } };
    let reads = 0, writes = 0;
    await mockEngine(page, {
        'GET /channels/guard': () => { reads++; return { channel }; },
        'PUT /channels/guard': (req: any) => {
            writes++;
            expect(new URL(req.url()).searchParams.get('override')).toBe('false');
            const submitted = req.postDataJSON().channel;
            expect(submitted.revision).toBe(5);
            expect(submitted.exportData.metadata.lastModified.time).toBeLessThan(stamp);
            expect(Math.abs(Date.now() - submitted.exportData.metadata.lastModified.time)).toBeLessThan(10_000);
            expect(submitted.exportData.metadata.userId).toBe(1);
            channel = submitted;
            return true;
        },
    });
    await page.goto('/channels/guard/transformer/0');
    await page.getByRole('button', { name: 'Add New Step', exact: true }).first().click();
    // Another admin changes the channel within the timestamp's same second.
    // Revision and payload preflight must detect it even if its time is unchanged.
    channel = { ...channel, revision: 4, name: 'Concurrent change', exportData: { metadata: { ...channel.exportData.metadata, userId: 2 } } };
    const save = page.getByRole('button', { name: 'Save Channel', exact: true });
    await save.click();
    const conflict = page.getByRole('dialog', { name: 'Channel Modified', exact: true });
    await expect(conflict).toBeVisible();
    expect(writes).toBe(0);
    await conflict.getByRole('button', { name: 'Cancel', exact: true }).click();
    await expect(save).toBeVisible();
    await save.click();
    await conflict.getByRole('button', { name: 'Overwrite', exact: true }).click();
    await expect.poll(() => writes).toBe(1);
    expect(reads).toBeGreaterThanOrEqual(3);
});

const button = (scope: Page | Locator, name: string) => scope.getByRole('button', { name, exact: true });
const dialog = (page: Page, name: string) => page.getByRole('dialog', { name, exact: true });
const save = (page: Page) => button(page, 'Save Changes');
const channelOptions = (page: Page) => page.locator('.wiz-step', { hasText: 'Channel Options' });
const sourceQueue = (page: Page) => page.locator('select:has(option[value="on"]):has(option[value="off"])');

async function openWizard(page: Page) {
    await button(page, 'Open in Wizard').click();
    await expect(channelOptions(page)).toBeVisible();
}

async function dismissProblem(page: Page, message: string, title = 'Cannot Save Channel') {
    const problem = dialog(page, title);
    await expect(problem).toContainText(message);
    await button(problem, title === 'Cannot Save Channel' ? 'OK' : 'Close').last().click();
}

async function openChannel(page: Page, channel: ReturnType<typeof makeChannel>, surface = 'edit', routes = {}) {
    const writes: typeof channel[] = [];
    await mockEngine(page, {
        [`GET /channels/${channel.id}`]: () => ({ channel: writes.at(-1) ?? channel }),
        [`PUT /channels/${channel.id}`]: (request: Request) => { writes.push(request.postDataJSON().channel); return true; },
        ...routes
    });
    await page.goto(`/channels/${channel.id}/${surface}`);
    return writes;
}

const metadataPanel = (page: Page) => page.locator('.panel').filter({ has: button(page, 'Revert') });
const lossWarning = (page: Page) => dialog(page, 'Custom Metadata Data Loss');

async function revert(page: Page) {
    await button(page, 'Revert').click();
    await button(dialog(page, 'Revert Custom Metadata'), 'Revert').click();
}

test('metadata loss warnings and Revert survive editor handoff and failed save', async ({ page }) => {
    const channel = makeChannel('metadata');
    channel.properties.metaDataColumns.metaDataColumn.push(
        { name: 'TYPE', type: 'STRING', mappingName: 'mirth_type' },
        { name: 'ARCHIVE', type: 'STRING', mappingName: 'mirth_archive' }
    );
    const writes = await openChannel(page, channel);
    let attempts = 0;
    await page.route('**/api/channels/metadata*', route => route.request().method() === 'PUT' && ++attempts === 1
        ? route.fulfill({ status: 503, json: { error: 'Save unavailable' } }) : route.fallback());
    const name = metadataPanel(page).locator('input[type=text]').first();
    await name.fill('');
    await save(page).click();
    await dismissProblem(page, 'Custom metadata column names cannot be blank', 'Error');
    await name.fill('ROUTE');
    await openWizard(page);
    await channelOptions(page).click();
    const fields = page.locator('.panel').filter({ has: button(page, 'Add column') });
    await fields.getByRole('combobox').nth(1).selectOption('NUMBER');
    await fields.locator('button.btn-danger').last().click();

    const warning = lossWarning(page);
    const confirm = button(warning, 'Save Anyway');
    const losses = ['SOURCE (STRING, removed)', 'TYPE (STRING → NUMBER)', 'ARCHIVE (STRING, removed)'];
    await save(page).click();
    for (const loss of losses) await expect(warning).toContainText(loss);
    await button(warning, 'Cancel').click();
    expect(attempts).toBe(0);

    await save(page).click();
    await confirm.click();
    await dismissProblem(page, 'Save unavailable', 'Error');

    await button(page, 'Classic editor').click();
    await save(page).click();
    for (const loss of losses) await expect(warning).toContainText(loss);
    await confirm.click();
    await expect.poll(() => writes.length).toBe(1);
    await expect(save(page)).toBeHidden();

    const metadata = metadataPanel(page);
    const type = metadata.getByRole('combobox').last();
    await type.selectOption('STRING');
    await metadata.getByTitle('Remove column', { exact: true }).first().click();
    await openTab(page, 'Source');
    await openTab(page, 'Summary');
    await revert(page);
    await expect(metadata.locator('input[value=ROUTE]')).toBeVisible();
    await expect(type).toHaveValue('NUMBER');
    await page.locator('input[value=mirth_source]').fill('new_mapping');
    await save(page).click();
    await expect.poll(() => writes.length).toBe(2);
    await expect(warning).toHaveCount(0);
});

async function importFile(page: Page, kind: 'Channel' | 'Connector', model: unknown, format: 'xml' | 'json') {
    const chooser = page.waitForEvent('filechooser');
    await button(page, `Import ${kind}`).click();
    const tag = kind.toLowerCase();
    const content = format === 'xml' ? fixtureXml(tag, model) : JSON.stringify({ [tag]: model });
    await (await chooser).setFiles({ name: `${tag}.${format}`, mimeType: `application/${format}`, buffer: Buffer.from(content) });
}

async function saveAndDeploy(page: Page) {
    await button(page, 'Deploy Channel').click();
    await button(dialog(page, 'Deploy Channel'), 'Save and Deploy').click();
}

const typedTrue = { '@class': 'boolean', $: 'true' };
const openTab = (page: Page, name: string) => page.getByRole('tab', { name, exact: true }).click();
const storageMode = (page: Page) => page.getByRole('slider', { name: 'Message storage mode' });

function gate() {
    let release!: () => void;
    const wait = new Promise<void>(resolve => { release = resolve; });
    let started = false;
    return { release, hold: () => { started = true; return wait; }, started: () => started };
}

async function openQueueImport(page: Page, tab: 'Source' | 'Destinations', imported: Record<string, any>,
    pending: { resources: ReturnType<typeof gate>; save: ReturnType<typeof gate> }) {
    const channel = makeChannel('imported-queue');
    // Start on the opposite source setting so the UI assertion waits for import.
    const source = tab === 'Source';
    if (source) channel.sourceConnector.properties.sourceConnectorProperties.respondAfterProcessing = true;
    let count = 0;
    const writes = await openChannel(page, channel, 'edit', {
        'POST /channels/imported-queue/_deploy': () => { count++; return ''; }
    });
    await storageMode(page).fill('1');
    await openTab(page, tab);
    await page.route('**/api/server/resources', async route => { await pending.resources.hold(); await route.fallback(); });
    await page.route('**/api/channels/imported-queue*', async route => {
        if (route.request().method() === 'PUT') await pending.save.hold();
        await route.fallback();
    });
    imported.name = 'Imported queue';
    await importFile(page, 'Connector', imported, 'xml');
    return { writes, deployments: () => count };
}

for (const tab of ['Source', 'Destinations'] as const) {
    test(`${tab} connector import and Save and Deploy cannot overlap`, async ({ page }) => {
        const source = tab === 'Source';
        const template = makeChannel('template');
        const imported = source ? template.sourceConnector : template.destinationConnectors.connector[0];
        if (source) {
            delete imported.properties.sourceConnectorProperties.respondAfterProcessing;
            imported.properties.sourceConnectorProperties.processingThreads = 2;
        } else {
            const queue = imported.properties.destinationConnectorProperties;
            Object.assign(queue, { queueEnabled: typedTrue, retryCount: { '@class': 'int', $: '010' }, queueBufferSize: '010' });
            for (const key of ['threadCount', 'retryIntervalMillis', 'reattachAttachments']) delete queue[key];
        }
        const pending = { resources: gate(), save: gate() };
        try {
            const { writes, deployments } = await openQueueImport(page, tab, imported, pending);
            await expect.poll(pending.resources.started).toBe(true);
            for (const action of ['Save Changes', 'Deploy Channel', 'Debug Channel']) {
                await button(page, action).click();
                await dismissProblem(page, 'Wait for the connector import to finish, then try again.', 'Warning');
            }
            expect(pending.save.started()).toBe(false);
            expect(deployments()).toBe(0);
            pending.resources.release();
            if (source) await expect(sourceQueue(page)).toHaveValue('on');
            else await expect(page.getByRole('radio', { name: 'Always', exact: true })).toBeChecked();
            await save(page).click();
            await dismissProblem(page, `Disable ${source ? 'source connector' : 'destination'} queueing`);
            if (source) await sourceQueue(page).selectOption('off');
            else {
                await openTab(page, 'Summary');
                await storageMode(page).fill('5');
                await openTab(page, tab);
                await save(page).click();
                await expect(dialog(page, 'Cannot Save Channel')).toContainText('Retry interval must be greater than zero');
                await dismissProblem(page, 'Queue threads must be greater than zero');
                await page.getByRole('row', { name: /Imported queue/ }).getByRole('cell', { name: '2', exact: true }).click();
                await button(page, 'Advanced Queue Settings').click();
                const settings = dialog(page, 'Settings');
                const numbers = settings.getByRole('spinbutton');
                await numbers.nth(1).fill('10000');
                await numbers.nth(2).fill('2');
                await button(settings, 'OK').click();
            }
            expect(pending.save.started()).toBe(false);
            await saveAndDeploy(page);
            await expect.poll(pending.save.started).toBe(true);
            // Dispatch even when the editor is inert to simulate a queued task event.
            await page.locator('button').filter({ hasText: /^Import Connector$/ }).dispatchEvent('click');
            await expect(page.locator('input[type="file"]')).toHaveCount(0);
            expect(deployments()).toBe(0);
            pending.save.release();
            await expect.poll(deployments).toBe(1);
            expect(writes).toHaveLength(1);
            expect(writes[0].properties.messageStorageMode).toBe(source ? 'DISABLED' : 'DEVELOPMENT');
            if (!source) expect(writes[0].destinationConnectors.connector).toHaveLength(2);
            if (source) expect(writes[0].sourceConnector.properties.sourceConnectorProperties).toMatchObject({
                respondAfterProcessing: true, processingThreads: 2
            });
            else expect(writes[0].destinationConnectors.connector[1].properties.destinationConnectorProperties).toMatchObject({
                '@version': '4.6.0', queueEnabled: typedTrue, retryCount: 8, queueBufferSize: 8,
                threadCount: 2, retryIntervalMillis: 10000, reattachAttachments: false
            });
        } finally {
            pending.resources.release();
            pending.save.release();
        }
    });
}
