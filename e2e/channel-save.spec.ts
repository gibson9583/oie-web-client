import type { Locator, Page, Request } from '@playwright/test';
import { test, expect } from './base.js';
import { fixtureXml, mockEngine } from './mock.js';
import { makeChannel } from './connector-fixtures.js';

for (const surface of ['edit', 'guided', 'transformer/0']) {
    test(`F03: ${surface} preserves its original baseline and guarded payload`, async ({ page }) => {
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
        await page.goto(`/channels/guard/${surface}`);
        if (surface.startsWith('transformer')) {
            await page.getByRole('button', { name: 'Add New Step', exact: true }).first().click();
        }
        else await page.locator('.view-body input').first().fill('My unsaved name');
        // Another admin changes the channel within the timestamp's same second.
        // Revision and payload preflight must detect it even if its time is unchanged.
        channel = { ...channel, revision: 4, name: 'Concurrent change', exportData: { metadata: { ...channel.exportData.metadata, userId: 2 } } };
        const save = page.getByRole('button', { name: surface.startsWith('transformer') ? 'Save Channel' : 'Save Changes', exact: true });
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
}

test('F03: classic-to-wizard handoff keeps the pre-edit channel baseline', async ({ page }) => {
    let channel: any = makeChannel('handoff-guard');
    channel.revision = 2;
    let writes = 0;
    await mockEngine(page, {
        'GET /channels/handoff-guard': () => ({ channel }),
        'PUT /channels/handoff-guard': () => { writes++; return true; },
    });
    await page.goto('/channels/handoff-guard/edit');
    await page.locator('.view-body input').first().fill('Retain local edit');
    channel = { ...channel, revision: 3, name: 'Changed in Swing' };
    await page.getByRole('button', { name: 'Open in Wizard', exact: true }).click();
    await page.getByRole('button', { name: 'Save Changes', exact: true }).click();
    const conflict = page.getByRole('dialog', { name: 'Channel Modified', exact: true });
    await expect(conflict).toBeVisible();
    expect(writes).toBe(0);
    await conflict.getByRole('button', { name: 'Cancel', exact: true }).click();
    await expect(page.locator('.view-body input').first()).toHaveValue('Retain local edit');
});

for (const surface of ['edit', 'guided', 'transformer/0']) {
    test(`F03: ${surface} keeps Swing's same-user overwrite behavior`, async ({ page }) => {
        let channel: any = makeChannel('same-user');
        channel.exportData = { metadata: { enabled: true, lastModified: { time: Date.now(), timezone: 'UTC' }, userId: 1 } };
        let writes = 0;
        await mockEngine(page, {
            'GET /channels/same-user': () => ({ channel }),
            'PUT /channels/same-user': (req: any) => { writes++; channel = req.postDataJSON().channel; return true; },
        });
        await page.goto(`/channels/same-user/${surface}`);
        if (surface.startsWith('transformer')) {
            await page.getByRole('button', { name: 'Add New Step', exact: true }).first().click();
        } else await page.locator('.view-body input').first().fill('My local changes');
        channel = { ...channel, revision: Number(channel.revision) + 1, description: 'Saved by the same user in Swing' };
        await page.getByRole('button', { name: surface.startsWith('transformer') ? 'Save Channel' : 'Save Changes', exact: true }).click();
        await expect.poll(() => writes).toBe(1);
        await expect(page.getByRole('dialog', { name: 'Channel Modified', exact: true })).toHaveCount(0);
    });
}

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

const invalidMetadataPlaceholder = '<channel version="4.6.0"><id>metadata</id><name>Missing JMS</name><revision>3</revision>'
    + '<description>This channel is invalid. Verify all required extensions are loaded correctly.</description>'
    + '<nextMetaDataId>1</nextMetaDataId><sourceConnector><filter/><transformer/></sourceConnector>'
    + '<destinationConnectors/><properties><metaDataColumns/></properties>'
    + '<exportData><metadata><enabled>false</enabled><userId>1</userId></metadata></exportData></channel>';

function invalidMetadataSummary(...names: string[]) {
    const original = makeChannel('metadata');
    original.name = 'Missing JMS';
    original.properties.metaDataColumns = { metaDataColumn: names.map(name => ({ name, type: 'STRING', mappingName: `mirth_${name.toLowerCase()}` })) };
    return '<list><channelSummary><channelId>metadata</channelId><channelStatus>'
        + fixtureXml('channel', original) + '</channelStatus></channelSummary></list>';
}

const invalidNumberMetadataSummary = () => invalidMetadataSummary('SOURCE', '').replace('<type>STRING</type>', '<type>number</type>');

test('Revert recovers qualified metadata columns and a legacy blank row on an invalid channel', async ({ page }) => {
    await mockEngine(page, {
        'GET /channels/metadata': invalidMetadataPlaceholder,
        'POST /channels/_getSummary?ignoreNewChannels=true': invalidNumberMetadataSummary()
            .replaceAll('metaDataColumn>', 'com.mirth.connect.donkey.model.channel.MetaDataColumn>')
    });
    await page.goto('/channels/metadata/edit');
    await revert(page);
    const fields = metadataPanel(page).locator('input[type=text]');
    await expect(fields).toHaveCount(4);
    await expect(fields.nth(0)).toHaveValue('SOURCE');
    await expect(fields.nth(1)).toHaveValue('mirth_source');
    await expect(fields.nth(2)).toHaveValue('');
    await expect(metadataPanel(page).getByRole('combobox').first()).toHaveValue('NUMBER');
});

for (const scenario of ['missing schema', 'missing name', 'unknown type', 'forbidden summary', 'session lost', 'ordinary conflict', 'invalid conflict']) {
    test(`saving over an invalid channel stops on ${scenario}`, async ({ page }) => {
        const conflict = scenario.endsWith('conflict');
        const replacement = { ...makeChannel('metadata'), name: 'Missing JMS' };
        replacement.properties.metaDataColumns.metaDataColumn[0].type = 'NUMBER';
        const attempts: string[] = [];
        let summaryReads = 0;
        await mockEngine(page, {
            'GET /channels/metadata': () => scenario === 'ordinary conflict' && !attempts.length
                ? { channel: replacement } : invalidMetadataPlaceholder,
            'POST /channels/_getSummary?ignoreNewChannels=true': () => {
                if (attempts.length) return invalidMetadataSummary(++summaryReads === 1 ? 'LATE' : 'NEW');
                // The repaired draft can remove a legacy blank row without losing named metadata.
                if (conflict) return invalidNumberMetadataSummary();
                summaryReads++;
                if (scenario === 'forbidden summary') return { __status: 403 };
                if (scenario === 'missing schema') return invalidMetadataSummary().replace('<metaDataColumns/>', '');
                if (scenario === 'missing name') return invalidMetadataSummary('ARCHIVE').replace('<name>ARCHIVE</name>', '');
                if (scenario === 'unknown type') return invalidMetadataSummary('ARCHIVE').replace('<type>STRING</type>', '<type>DATE</type>');
                return invalidMetadataSummary('ARCHIVE');
            },
            'PUT /channels/metadata': (request: Request) => {
                attempts.push(new URL(request.url()).searchParams.get('override')!);
                return attempts.length > 1;
            },
        });
        await page.goto('/channels');
        const result = await page.evaluate(async ({ replacement, scenario, conflict }) => {
            const { beginImportedChannelEdit, loadChannelForEdit, saveChannelModel } = await import(String('/core/channel-save.js'));
            const { discardEngineResponses } = await import(String('/core/engine-fetch.js'));
            const draft = conflict ? Object.assign(await loadChannelForEdit('metadata'), replacement) : replacement;
            if (!conflict) beginImportedChannelEdit(draft);
            const warnings: string[][] = [];
            try {
                await saveChannelModel(draft, {
                    userId: 1, confirmConflict: async () => true,
                    confirmMetaDataLoss: async (losses: { name: string }[]) => {
                        warnings.push(losses.map(loss => loss.name));
                        if (scenario === 'session lost') discardEngineResponses();
                        return true;
                    }
                });
            } catch (error: any) { return { error: error.message, warnings }; }
            return { error: '', warnings };
        }, { replacement, scenario, conflict });
        const failure = scenario === 'session lost' ? 'previous session' : 'Cannot verify the original custom metadata columns';
        expect(result.error).toContain(conflict ? 'The saved channel changed' : failure);
        if (conflict) expect(result.warnings).toEqual([['LATE']]);
        expect(attempts).toEqual(conflict ? ['false'] : []);
        expect(summaryReads).toBe(conflict ? 2 : 1);
    });
}

test('reserved metadata names block classic and wizard saves before loss confirmation', async ({ page }) => {
    const writes = await openChannel(page, makeChannel('metadata'));
    await metadataPanel(page).locator('input[type=text]').first().fill('Message_Id');
    await save(page).click();
    await dismissProblem(page, 'MESSAGE_ID is a reserved keyword');
    await openWizard(page);
    await channelOptions(page).click();
    const fields = page.locator('.panel').filter({ has: button(page, 'Add column') }).locator('input[type=text]');
    await fields.first().fill('metadata_id');
    await save(page).click();
    await dismissProblem(page, 'METADATA_ID is a reserved keyword', 'Warning');
    expect(writes).toHaveLength(0);
    await fields.first().fill('SOURCE_MESSAGE_ID');
    await save(page).click();
    await button(lossWarning(page), 'Save Anyway').click();
    await expect.poll(() => writes.length).toBe(1);
});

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

test('empty metadata stays empty across guided handoff, failed readback and Revert', async ({ page }) => {
    const channel = makeChannel('empty');
    channel.properties.metaDataColumns = null;
    const writes = await openChannel(page, channel, 'guided');
    await page.route('**/api/channels/empty', route => writes.length ? route.fulfill({ status: 503 }) : route.fallback());
    await channelOptions(page).click();
    await expect(page.getByText(/No custom columns/)).toBeVisible();
    await button(page, 'Classic editor').click();
    const empty = page.getByText('No custom metadata columns', { exact: true });
    await expect(empty).toBeVisible();
    await page.locator('.view-body input').first().fill('Updated name');
    await save(page).click();
    await expect.poll(() => writes.length).toBe(1);
    await expect(save(page)).toBeHidden();
    await button(metadataPanel(page), 'Add').click();
    await expect(page.getByTitle('Remove column', { exact: true })).toBeVisible();
    await revert(page);
    await expect(empty).toBeVisible();
});

test('Revert restores the initial metadata columns and mappings on a new channel', async ({ page }) => {
    await mockEngine(page);
    await page.goto('/channels');
    await button(page, 'New Channel').first().click();
    await page.getByText('Classic editor', { exact: true }).click();
    await page.locator('input[value=SOURCE]').fill('UNSAVED');
    await page.locator('input[value=mirth_type]').fill('new_mapping');
    await openTab(page, 'Source');
    await openTab(page, 'Summary');

    await revert(page);
    await expect(page.locator('input[value=SOURCE]')).toBeVisible();
    await expect(page.locator('input[value=TYPE]')).toBeVisible();
    await expect(page.locator('input[value=mirth_type]')).toBeVisible();
});

function retentionChannel(metadataDays = 30) {
    const channel = makeChannel('retention');
    channel.exportData = { metadata: { enabled: true, pruningSettings: { pruneMetaDataDays: metadataDays, pruneContentDays: 10 } } };
    return channel;
}

const metadataAge = (page: Page) => page.getByRole('spinbutton', { name: 'Metadata pruning age (days)' });
const contentAge = (page: Page) => page.getByRole('spinbutton', { name: 'Content pruning age (days)' });
const retentionOrderError = 'Content pruning age cannot be greater than metadata pruning age';

for (const guided of [false, true]) {
    const field = guided ? 'Content' : 'Metadata';
    test(`${field} pruning checks blank and reversed ages on ${guided ? 'classic-to-wizard handoff' : 'classic save'}`, async ({ page }) => {
        const writes = await openChannel(page, retentionChannel());
        const age = guided ? contentAge(page) : metadataAge(page);
        await age.fill('');
        if (guided) await openWizard(page);
        await save(page).click();
        await dismissProblem(page, `${field} pruning age cannot be blank`, guided ? 'Warning' : undefined);
        await expect(age).toBeEnabled();
        await expect(age).toHaveValue('');
        await age.fill(guided ? '31' : '2');
        await save(page).click();
        await dismissProblem(page, retentionOrderError, guided ? 'Warning' : undefined);
        expect(writes).toEqual([]);

        if (guided) {
            await age.fill('30');
            await channelOptions(page).click();
        } else {
            await page.getByRole('radio', { name: 'Prune when message metadata is removed' }).check();
            await expect(contentAge(page)).toBeDisabled();
            await expect(contentAge(page)).toHaveValue('10');
        }
        await save(page).click();
        await expect.poll(() => writes.length).toBe(1);
        const settings = writes[0].exportData.metadata.pruningSettings;
        if (guided) expect(settings).toMatchObject({ pruneMetaDataDays: 30, pruneContentDays: 30 });
        else {
            expect(settings.pruneMetaDataDays).toBe(2);
            expect(settings).not.toHaveProperty('pruneContentDays');
        }
    });
}

test('the transformer save path also checks channel pruning ages', async ({ page }) => {
    const writes = await openChannel(page, retentionChannel(2), 'transformer/0');
    await button(page, 'Add New Step').first().click();
    await button(page, 'Save Channel').click();
    await expect(dialog(page, 'Cannot Save Channel')).toContainText(retentionOrderError);
    expect(writes).toEqual([]);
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

async function saveOnExit(page: Page) {
    await button(page, 'Channels').click();
    await button(page.getByRole('dialog'), 'Save').click();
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

async function openQueueImport(page: Page, tab: 'Source' | 'Destinations', format: 'xml' | 'json', imported: Record<string, any>,
    pending?: { resources: ReturnType<typeof gate>; save: ReturnType<typeof gate> }) {
    const channel = makeChannel('imported-queue');
    // Start on the opposite source setting so the UI assertion waits for import.
    const source = tab === 'Source';
    if (source) channel.sourceConnector.properties.sourceConnectorProperties.respondAfterProcessing = !!pending;
    let count = 0;
    const writes = await openChannel(page, channel, 'edit', {
        'POST /channels/imported-queue/_deploy': () => { count++; return ''; }
    });
    await storageMode(page).fill(tab === 'Destinations' && !pending ? '3' : '1');
    await openTab(page, tab);
    if (pending) {
        await page.route('**/api/server/resources', async route => { await pending.resources.hold(); await route.fallback(); });
        await page.route('**/api/channels/imported-queue*', async route => {
            if (route.request().method() === 'PUT') await pending.save.hold();
            await route.fallback();
        });
    }
    imported.name = 'Imported queue';
    if (format === 'json') imported.properties = [imported.properties];
    await importFile(page, 'Connector', imported, format);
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
            const { writes, deployments } = await openQueueImport(page, tab, 'xml', imported, pending);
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

for (const [format, flag] of [['xml', typedTrue], ['json', [typedTrue]]] as const) {
    test(`${format.toUpperCase()} source connector import preserves a typed response flag`, async ({ page }) => {
        const imported = makeChannel('template').sourceConnector;
        const settings = { respondAfterProcessing: flag, processingThreads: 2 };
        imported.properties.sourceConnectorProperties = settings;
        const { writes, deployments } = await openQueueImport(page, 'Source', format, imported);
        await expect(sourceQueue(page)).toHaveValue('off');
        await saveAndDeploy(page);
        await expect.poll(deployments).toBe(1);
        expect(writes).toHaveLength(1);
        expect(writes[0].sourceConnector.properties.sourceConnectorProperties).toMatchObject(settings);
    });
}

test('a disabled imported destination with singleton queue settings blocks guided deployment', async ({ page }) => {
    const imported = makeChannel('template').destinationConnectors.connector[0];
    imported.properties.destinationConnectorProperties = [{ queueEnabled: [typedTrue], retryCount: 7 }];
    imported.enabled = [false];
    const { writes, deployments } = await openQueueImport(page, 'Destinations', 'json', imported);
    await expect(page.getByRole('row', { name: /Imported queue/ })).toContainText('Disabled');
    await openWizard(page);
    await button(page, 'Save & Deploy').click();
    await dismissProblem(page, 'Disable destination queueing before using Raw message storage (Imported queue).', 'Warning');
    await page.locator('.wiz-step', { hasText: 'Destinations' }).click();
    await page.getByText('Destination 1', { exact: true }).click();
    await button(page, 'Remove').click();
    await page.getByRole('radio', { name: 'Never', exact: true }).check();
    await saveOnExit(page);
    await dismissProblem(page, 'At least one destination must be enabled', 'Warning');
    expect(writes).toEqual([]);
    expect(deployments()).toBe(0);
});

for (const surface of ['source', 'destination', 'guided'] as const) {
    test(`singleton JSON channel settings block incompatible ${surface} saves until corrected`, async ({ page }) => {
        const channel = makeChannel('wrapped-storage');
        const source = surface === 'source';
        const guided = surface === 'guided';
        const mode = source ? 'disabled' : 'Raw';
        channel.properties.messageStorageMode = [mode];
        channel.properties = [channel.properties];
        const connector = source ? channel.sourceConnector : channel.destinationConnectors.connector[0];
        const advanced = { retryCount: 4, retryIntervalMillis: 30_000, threadCount: 3, queueBufferSize: 16 };
        if (source) connector.properties.sourceConnectorProperties = [{ respondAfterProcessing: [false], processingThreads: 2 }];
        else {
            const queue = connector.properties.destinationConnectorProperties;
            queue.queueEnabled = [true];
            queue.sendFirst = [guided];
            if (guided) Object.assign(queue, { threadCount: [], retryIntervalMillis: [], reattachAttachments: [] });
            else connector.properties.destinationConnectorProperties = [{
                ...queue, rotate: [false], regenerateTemplate: [false], includeFilterTransformer: [false],
                validateResponse: [false], reattachAttachments: [false],
                ...Object.fromEntries(Object.entries(advanced).map(([field, value]) => [field, { '@class': 'int', $: `0${value.toString(8)}` }])),
                threadCount: [], threadAssignmentVariable: { '@class': 'string', $: 'deployment' }
            }];
        }
        if (!guided) connector.properties = [connector.properties];
        if (surface === 'destination') connector.enabled = [false];
        if (guided) channel.destinationConnectors = [channel.destinationConnectors];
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
        const saveImportedChannel = guided ? saveOnExit : saveAndDeploy;
        await page.goto('/channels');
        await expect(page.getByText('Demo Started', { exact: true })).toBeVisible();
        await importFile(page, 'Channel', channel, 'json');
        const storage = storageMode(page);
        await expect(storage).toBeVisible();
        const problem = source
            ? 'Disable source connector queueing before using Disabled message storage.'
            : 'Disable destination queueing before using Raw message storage (Destination 1).';
        if (guided) await openWizard(page);
        await saveImportedChannel(page);
        await dismissProblem(page, problem, guided ? 'Warning' : undefined);
        expect(saved).toBeUndefined();
        expect(deployments).toBe(0);

        if (source) {
            await expect(storage).toHaveValue('1');
            await page.getByRole('tab', { name: 'Source', exact: true }).click();
            await sourceQueue(page).selectOption('off');
        } else if (guided) {
            await button(page, 'Production').click();
            await button(page, 'Next').click();
            await button(page, 'Next').click();
            await expect(page.getByRole('radio', { name: 'On Failure', exact: true })).toBeChecked();
            await button(page, 'Advanced Queue Settings').click();
            const workers = page.getByRole('spinbutton', { name: 'Queue threads', exact: true });
            const interval = page.getByRole('spinbutton', { name: 'Retry interval (ms)', exact: true });
            await expect(workers).toHaveValue('0');
            await expect(interval).toHaveValue('0');
            await saveImportedChannel(page);
            await dismissProblem(page, 'Queue threads must be greater than zero (Destination 1).', 'Warning');
            expect(saved).toBeUndefined();
            await workers.fill('1');
            await interval.fill('10000');
        } else {
            await expect(storage).toHaveValue('3');
            await openTab(page, 'Destinations');
            await expect(page.getByRole('radio', { name: 'Always', exact: true })).toBeChecked();
            for (const label of ['Validate Response', 'Reattach Attachments']) {
                await expect(page.getByText(label, { exact: true }).locator('..').getByRole('radio', { name: 'No', exact: true })).toBeChecked();
            }
            await button(page, 'Advanced Queue Settings').click();
            const settings = dialog(page, 'Settings');
            await expect(settings.getByRole('spinbutton').first()).toHaveValue('4');
            await expect(settings.getByRole('spinbutton').first()).toBeDisabled();
            const workers = settings.getByRole('spinbutton').nth(2);
            await expect(workers).toHaveValue('0');
            await workers.fill('3');
            await button(settings, 'OK').click();
            await expect(page.getByText('Interval 30000 ms / 3 Threads / Group By deployment', { exact: true })).toBeVisible();
            await page.getByRole('radio', { name: 'Never', exact: true }).check();
            const destination = page.getByRole('row', { name: /Destination 1/ });
            await expect(destination).toContainText('Disabled');
            await save(page).click();
            await dismissProblem(page, 'At least one destination must be enabled');
            expect(saved).toBeUndefined();
            expect(deployments).toBe(0);

            await destination.click({ button: 'right' });
            await page.getByRole('menuitem', { name: 'Enable Destination', exact: true }).click();
            await expect(destination).toContainText('Enabled');
        }
        await saveImportedChannel(page);
        await expect.poll(() => saved).toBeDefined();
        if (guided) await expect(page).toHaveURL(/\/channels$/);
        else await expect.poll(() => deployments).toBe(1);
        expect(saved.properties.messageStorageMode).toEqual(guided ? 'PRODUCTION' : [mode]);
        if (surface === 'destination') expect(saved.destinationConnectors.connector[0].enabled).toBe(true);
        if (source) expect(saved.sourceConnector.properties.sourceConnectorProperties).toMatchObject({
            respondAfterProcessing: true, processingThreads: 2
        });
        else expect(saved.destinationConnectors.connector[0].properties.destinationConnectorProperties).toMatchObject(guided
            ? { queueEnabled: [true], sendFirst: [true], threadCount: '1', retryIntervalMillis: '10000', reattachAttachments: false }
            : { ...advanced, queueEnabled: false, rotate: false, regenerateTemplate: false, includeFilterTransformer: false,
                threadAssignmentVariable: 'deployment', validateResponse: [false], reattachAttachments: [false] });
    });
}
