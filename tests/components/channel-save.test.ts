// @vitest-environment jsdom
import { expect, test } from 'vitest';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { makeChannel } from '../../e2e/connector-fixtures.js';
import { fixtureXml } from '../../e2e/mock.js';
import type { EngineRequest } from '../engine.js';
import { mountApp } from './app.jsx';
import { change, check, click, close, modal, plugins, press, route, shown, tab, visibleField } from './channel-controls.js';
import { chooseFile } from './import-file.js';

const extensions = plugins('connector-vm', 'transformer-steps', 'datatype-hl7v2', 'datatype-raw', 'datatype-xml');

async function open(path: string, fixtures: Record<string, unknown>) {
    await mountApp(path, { fixtures, plugins: extensions });
}

async function openWizard() {
    await click('Open in Wizard');
    await screen.findByRole('button', { name: 'Channel Options' });
}

async function dismissProblem(message: string, title = 'Cannot Save Channel') {
    const problem = await modal(title);
    expect(problem.textContent).toContain(message);
    if (title === 'Cannot Save Channel') await click('OK', problem);
    else await close(problem);
}

async function openChannel(channel: ReturnType<typeof makeChannel>, surface = 'edit', routes = {}) {
    const writes: typeof channel[] = [];
    await open(`/channels/${channel.id}/${surface}`, {
        [`GET /channels/${channel.id}`]: () => ({ channel: writes.at(-1) ?? channel }),
        [`PUT /channels/${channel.id}`]: (request: EngineRequest) => { writes.push(request.postDataJSON().channel); return true; },
        ...routes,
    });
    return writes;
}

for (const surface of ['edit', 'guided', 'transformer/0']) {
    test(`F03: ${surface} preserves its original baseline and guarded payload`, async () => {
        let channel: any = makeChannel('guard');
        channel.revision = 3;
        const stamp = Date.now() + 86400000;
        channel.exportData = { metadata: { enabled: true, lastModified: { time: stamp, timezone: 'UTC' }, userId: 1 } };
        let reads = 0;
        const writes: EngineRequest[] = [];
        await open(`/channels/guard/${surface}`, {
            'GET /channels/guard': () => { reads++; return { channel }; },
            'PUT /channels/guard': (req: EngineRequest) => {
                writes.push(req);
                channel = req.postDataJSON().channel;
                return true;
            },
        });
        const transformer = surface === 'transformer/0';
        if (transformer) await click('Add New Step');
        else change(await visibleField('.view-body input'), 'My unsaved name');
        // Another admin changes the channel within the timestamp's same second.
        // Revision and payload preflight must detect it even if its time is unchanged.
        channel = { ...channel, revision: 4, name: 'Concurrent change', exportData: { metadata: { ...channel.exportData.metadata, userId: 2 } } };
        const save = transformer ? 'Save Channel' : 'Save Changes';
        await click(save);
        const conflict = await modal('Channel Modified');
        expect(writes).toHaveLength(0);
        await click('Cancel', conflict);
        await click(save);
        await click('Overwrite', await modal('Channel Modified'));
        await waitFor(() => expect(writes).toHaveLength(1));
        if (surface === 'guided') await shown('Demo Started');
        const req = writes[0];
        expect(new URL(req.url()).searchParams.get('override')).toBe('false');
        const submitted = req.postDataJSON().channel;
        expect(submitted.revision).toBe(5);
        expect(submitted.exportData.metadata.lastModified.time).toBeLessThan(stamp);
        expect(Math.abs(Date.now() - submitted.exportData.metadata.lastModified.time)).toBeLessThan(10_000);
        expect(submitted.exportData.metadata.userId).toBe(1);
        expect(reads).toBeGreaterThanOrEqual(3);
    });
}

test('F03: classic-to-wizard handoff keeps the pre-edit channel baseline', async () => {
    let channel: any = makeChannel('handoff-guard');
    channel.revision = 2;
    let writes = 0;
    await open('/channels/handoff-guard/edit', {
        'GET /channels/handoff-guard': () => ({ channel }),
        'PUT /channels/handoff-guard': () => { writes++; return true; },
    });
    change(await visibleField('.view-body input'), 'Retain local edit');
    channel = { ...channel, revision: 3, name: 'Changed in Swing' };
    await openWizard();
    await click('Save Changes');
    const conflict = await modal('Channel Modified');
    expect(writes).toBe(0);
    await click('Cancel', conflict);
    expect((await visibleField('.view-body input')).value).toBe('Retain local edit');
});

for (const surface of ['edit', 'guided', 'transformer/0']) {
    test(`F03: ${surface} keeps Swing's same-user overwrite behavior`, async () => {
        let channel: any = makeChannel('same-user');
        channel.exportData = { metadata: { enabled: true, lastModified: { time: Date.now(), timezone: 'UTC' }, userId: 1 } };
        let writes = 0;
        await open(`/channels/same-user/${surface}`, {
            'GET /channels/same-user': () => ({ channel }),
            'PUT /channels/same-user': (req: EngineRequest) => { writes++; channel = req.postDataJSON().channel; return true; },
        });
        if (surface.startsWith('transformer')) {
            await click('Add New Step');
        } else change(await visibleField('.view-body input'), 'My local changes');
        channel = { ...channel, revision: Number(channel.revision) + 1, description: 'Saved by the same user in Swing' };
        await click(surface.startsWith('transformer') ? 'Save Channel' : 'Save Changes');
        await waitFor(() => expect(writes).toBe(1));
        if (surface === 'guided') await shown('Demo Started');
        expect(screen.queryByRole('dialog', { name: 'Channel Modified' })).toBeNull();
    });
}

async function metadataPanel(button = 'Revert') {
    return (await screen.findByRole('button', { name: button })).closest<HTMLElement>('.panel')!;
}

async function revert() {
    await click('Revert');
    await click('Revert', await modal('Revert Custom Metadata'));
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

test('Revert recovers qualified metadata columns and a legacy blank row on an invalid channel', async () => {
    await open('/channels/metadata/edit', {
        'GET /channels/metadata': invalidMetadataPlaceholder,
        'POST /channels/_getSummary?ignoreNewChannels=true': invalidNumberMetadataSummary()
            .replaceAll('metaDataColumn>', 'com.mirth.connect.donkey.model.channel.MetaDataColumn>')
    });
    await revert();
    const panel = await metadataPanel();
    const fields = panel.querySelectorAll<HTMLInputElement>('input[type=text]');
    expect(fields).toHaveLength(4);
    expect(fields[0].value).toBe('SOURCE');
    expect(fields[1].value).toBe('mirth_source');
    expect(fields[2].value).toBe('');
    expect(within(panel).getAllByRole<HTMLSelectElement>('combobox')[0].value).toBe('NUMBER');
});

test('reserved metadata names block classic and wizard saves before loss confirmation', async () => {
    const writes = await openChannel(makeChannel('metadata'));
    change((await metadataPanel()).querySelector<HTMLInputElement>('input[type=text]')!, 'Message_Id');
    await click('Save Changes');
    await dismissProblem('MESSAGE_ID is a reserved keyword');
    await openWizard();
    await click('Channel Options');
    const firstName = async () => (await metadataPanel('Add column')).querySelector<HTMLInputElement>('input[type=text]')!;
    change(await firstName(), 'metadata_id');
    await click('Save Changes');
    await dismissProblem('METADATA_ID is a reserved keyword', 'Warning');
    expect(writes).toHaveLength(0);
    change(await firstName(), 'SOURCE_MESSAGE_ID');
    await click('Save Changes');
    await click('Save Anyway', await modal('Custom Metadata Data Loss'));
    await waitFor(() => expect(writes.length).toBe(1));
    await shown('Demo Started');
});

test('empty metadata stays empty across guided handoff, failed readback and Revert', async () => {
    const channel = makeChannel('empty');
    channel.properties.metaDataColumns = null;
    const writes: typeof channel[] = [];
    let readbackFailed = false;
    await open('/channels/empty/guided', {
        'GET /channels/empty': () => {
            if (!writes.length) return { channel };
            readbackFailed = true;
            return { __status: 503 };
        },
        'PUT /channels/empty': (request: EngineRequest) => { writes.push(request.postDataJSON().channel); return true; },
    });
    await click('Channel Options');
    await shown(/No custom columns/);
    await click('Classic editor');
    const empty = () => shown('No custom metadata columns');
    await empty();
    change(await visibleField('.view-body input'), 'Updated name');
    await click('Save Changes');
    await waitFor(() => expect(writes.length).toBe(1));
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Save Changes' })).toBeNull());
    expect(readbackFailed).toBe(true);
    await click('Add', await metadataPanel());
    await screen.findByTitle('Remove column');
    await revert();
    await empty();
});

test('Revert restores the initial metadata columns and mappings on a new channel', async () => {
    await open('/channels', {});
    await click('New Channel');
    await press(await shown('Classic editor'));
    change(await visibleField('input[value=SOURCE]'), 'UNSAVED');
    change(await visibleField('input[value=mirth_type]'), 'new_mapping');
    await tab('Source');
    await tab('Summary');

    await revert();
    await visibleField('input[value=SOURCE]');
    await visibleField('input[value=TYPE]');
    await visibleField('input[value=mirth_type]');
});

function retentionChannel(metadataDays = 30) {
    const channel = makeChannel('retention');
    channel.exportData = { metadata: { enabled: true, pruningSettings: { pruneMetaDataDays: metadataDays, pruneContentDays: 10 } } };
    return channel;
}

const ageField = (field: string) => screen.findByRole<HTMLInputElement>('spinbutton', { name: field + ' pruning age (days)' });
const retentionOrderError = 'Content pruning age cannot be greater than metadata pruning age';

for (const guided of [false, true]) {
    const field = guided ? 'Content' : 'Metadata';
    test(`${field} pruning checks blank and reversed ages on ${guided ? 'classic-to-wizard handoff' : 'classic save'}`, async () => {
        const writes = await openChannel(retentionChannel());
        const age = () => ageField(field);
        change(await age(), '');
        if (guided) await openWizard();
        await click('Save Changes');
        await dismissProblem(`${field} pruning age cannot be blank`, guided ? 'Warning' : undefined);
        expect((await age()).disabled).toBe(false);
        expect((await age()).value).toBe('');
        change(await age(), guided ? '31' : '2');
        await click('Save Changes');
        await dismissProblem(retentionOrderError, guided ? 'Warning' : undefined);
        expect(writes).toEqual([]);

        if (guided) {
            change(await age(), '30');
            await click('Channel Options');
        } else {
            await check(await screen.findByRole('radio', { name: 'Prune when message metadata is removed' }));
            expect((await ageField('Content')).disabled).toBe(true);
            expect((await ageField('Content')).value).toBe('10');
        }
        await click('Save Changes');
        await waitFor(() => expect(writes.length).toBe(1));
        if (guided) await shown('Demo Started');
        const settings = writes[0].exportData.metadata.pruningSettings;
        if (guided) expect(settings).toMatchObject({ pruneMetaDataDays: 30, pruneContentDays: 30 });
        else {
            expect(settings.pruneMetaDataDays).toBe(2);
            expect(settings).not.toHaveProperty('pruneContentDays');
        }
    });
}

test('the transformer save path also checks channel pruning ages', async () => {
    const writes = await openChannel(retentionChannel(2), 'transformer/0');
    await click('Add New Step');
    await click('Save Channel');
    expect((await modal('Cannot Save Channel')).textContent).toContain(retentionOrderError);
    expect(writes).toEqual([]);
});

async function saveAndDeploy() {
    await click('Deploy Channel');
    await click('Save and Deploy', await modal('Deploy Channel'));
}

async function saveOnExit() {
    await click('Channels');
    await click('Save', await screen.findByRole('dialog'));
}

const typedTrue = { '@class': 'boolean', $: 'true' };
const sourceQueue = () => visibleField<HTMLSelectElement>('select:has(option[value="on"]):has(option[value="off"])');
const storageMode = () => screen.findByRole<HTMLInputElement>('slider', { name: 'Message storage mode' });

async function openQueueImport(surface: 'Source' | 'Destinations', format: 'xml' | 'json', imported: Record<string, any>) {
    const channel = makeChannel('imported-queue');
    if (surface === 'Source') channel.sourceConnector.properties.sourceConnectorProperties.respondAfterProcessing = false;
    let count = 0;
    const writes = await openChannel(channel, 'edit', {
        'POST /channels/imported-queue/_deploy': () => { count++; return ''; }
    });
    change(await storageMode(), surface === 'Destinations' ? '3' : '1');
    await tab(surface);
    imported.name = 'Imported queue';
    if (format === 'json') imported.properties = [imported.properties];
    const content = format === 'xml' ? fixtureXml('connector', imported) : JSON.stringify({ connector: imported });
    await chooseFile('Import Connector', content, `connector.${format}`);
    return { writes, deployments: () => count };
}

for (const [format, flag] of [['xml', typedTrue], ['json', [typedTrue]]] as const) {
    test(`${format.toUpperCase()} source connector import preserves a typed response flag`, async () => {
        const imported = makeChannel('template').sourceConnector;
        const settings = { respondAfterProcessing: flag, processingThreads: 2 };
        imported.properties.sourceConnectorProperties = settings;
        const { writes, deployments } = await openQueueImport('Source', format, imported);
        await waitFor(async () => expect((await sourceQueue()).value).toBe('off'));
        await saveAndDeploy();
        await waitFor(() => expect(deployments()).toBe(1));
        await shown('Demo Started');
        expect(writes).toHaveLength(1);
        expect(writes[0].sourceConnector.properties.sourceConnectorProperties).toMatchObject(settings);
    });
}

test('a disabled imported destination with singleton queue settings blocks guided deployment', async () => {
    const imported = makeChannel('template').destinationConnectors.connector[0];
    imported.properties.destinationConnectorProperties = [{ queueEnabled: [typedTrue], retryCount: 7 }];
    imported.enabled = [false];
    const { writes, deployments } = await openQueueImport('Destinations', 'json', imported);
    expect((await screen.findByRole('row', { name: /Imported queue/ })).textContent).toContain('Disabled');
    await openWizard();
    await click('Save & Deploy');
    await dismissProblem('Disable destination queueing before using Raw message storage (Imported queue).', 'Warning');
    await click('Destinations');
    await press(await shown('Destination 1'));
    await click('Remove');
    await check(await screen.findByRole('radio', { name: 'Never' }));
    await saveOnExit();
    await dismissProblem('At least one destination must be enabled', 'Warning');
    expect(writes).toEqual([]);
    expect(deployments()).toBe(0);
});

for (const surface of ['source', 'destination', 'guided'] as const) {
    test(`singleton JSON channel settings block incompatible ${surface} saves until corrected`, async () => {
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
        await open('/channels', {
            'GET /channels/wrapped-storage': () => saved ? { channel: saved } : null,
            'POST /channels': (request: EngineRequest) => {
                saved = request.postDataJSON().channel;
                return true;
            },
            'POST /channels/wrapped-storage/_deploy': () => { deployments++; return ''; }
        });
        const saveImportedChannel = guided ? saveOnExit : saveAndDeploy;
        await shown('Demo Started');
        await chooseFile('Import Channel', JSON.stringify({ channel }), 'channel.json');
        const storage = await storageMode();
        const problem = source
            ? 'Disable source connector queueing before using Disabled message storage.'
            : 'Disable destination queueing before using Raw message storage (Destination 1).';
        if (guided) await openWizard();
        await saveImportedChannel();
        await dismissProblem(problem, guided ? 'Warning' : undefined);
        expect(saved).toBeUndefined();
        expect(deployments).toBe(0);

        if (source) {
            expect(storage.value).toBe('1');
            await tab('Source');
            change(await sourceQueue(), 'off');
        } else if (guided) {
            await click('Production');
            await click('Next');
            await click('Next');
            expect((await screen.findByRole<HTMLInputElement>('radio', { name: 'On Failure' })).checked).toBe(true);
            await click('Advanced Queue Settings');
            const workers = () => screen.getByRole<HTMLInputElement>('spinbutton', { name: 'Queue threads' });
            const interval = () => screen.getByRole<HTMLInputElement>('spinbutton', { name: 'Retry interval (ms)' });
            expect(workers().value).toBe('0');
            expect(interval().value).toBe('0');
            await saveImportedChannel();
            await dismissProblem('Queue threads must be greater than zero (Destination 1).', 'Warning');
            expect(saved).toBeUndefined();
            change(workers(), '1');
            change(interval(), '10000');
        } else {
            expect(storage.value).toBe('3');
            await tab('Destinations');
            expect((await screen.findByRole<HTMLInputElement>('radio', { name: 'Always' })).checked).toBe(true);
            for (const label of ['Validate Response', 'Reattach Attachments']) {
                const field = (await shown(label)).parentElement!;
                expect(within(field).getByRole<HTMLInputElement>('radio', { name: 'No' }).checked).toBe(true);
            }
            await click('Advanced Queue Settings');
            const settings = await modal('Settings');
            const fields = within(settings).getAllByRole<HTMLInputElement>('spinbutton');
            expect(fields[0].value).toBe('4');
            expect(fields[0].disabled).toBe(true);
            expect(fields[2].value).toBe('0');
            expect(fields[2].disabled).toBe(false);
            fireEvent.input(fields[2], { target: { value: '3' } });
            await click('OK', settings);
            await shown('Interval 30000 ms / 3 Threads / Group By deployment');
            await check(await screen.findByRole('radio', { name: 'Never' }));
            const destination = () => screen.findByRole('row', { name: /Destination 1/ });
            expect((await destination()).textContent).toContain('Disabled');
            await click('Save Changes');
            await dismissProblem('At least one destination must be enabled');
            expect(saved).toBeUndefined();
            expect(deployments).toBe(0);

            fireEvent.contextMenu(await destination());
            await press(await screen.findByRole('menuitem', { name: 'Enable Destination' }));
            expect((await destination()).textContent).toContain('Enabled');
        }
        await saveImportedChannel();
        await waitFor(() => expect(saved).toBeDefined());
        if (guided) {
            await route(/\/channels$/);
            await screen.findByRole('button', { name: 'New Channel' });
        } else await waitFor(() => expect(deployments).toBe(1));
        await shown('Demo Started');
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
