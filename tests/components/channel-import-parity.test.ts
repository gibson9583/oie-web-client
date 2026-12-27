// @vitest-environment jsdom
import { expect, test } from 'vitest';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { fixtureXml } from '../../e2e/mock.js';
import { CASES, makeChannel } from '../../e2e/connector-fixtures.js';
import type { EngineRequest } from '../engine.js';
import {
    at, channelWrite, channelXml, click, decision, dialog, fill, groupXml, importedLibrary, importFile,
    invalidChannelSummary, invalidLifecycleScript, legacyChannel, missingJmsDraft, setup, visible, type ChannelWrite
} from './channel-import.js';

for (const format of ['xml', 'json', 'group']) {
    test(`reserved metadata blocks ${format} import before prompts and writes`, async () => {
        const { requests, writes } = await setup();
        const channel = makeChannel('c-started');
        channel.name = 'Demo Started';
        channel.properties.metaDataColumns.metaDataColumn[0].name = 'mEsSaGe_Id';
        const xml = fixtureXml('channel', channel);
        channel.properties = [{ metaDataColumns: [{ 'com.mirth.connect.donkey.model.channel.MetaDataColumn':
            { name: { '@class': 'string', $: 'metadata_id' }, type: 'STRING' } }] }];
        const content = format === 'xml' ? xml : format === 'json' ? JSON.stringify({ channel })
            : `<list>${groupXml('new', 'New', channelXml('first', 'First', importedLibrary) + xml)}</list>`;
        const before = requests.length;
        await importFile(content, format === 'group' ? 'Import Group' : 'Import Channel');
        const keyword = format === 'json' ? 'METADATA_ID' : 'MESSAGE_ID';
        expect((await dialog('Error')).textContent).toContain(`${keyword} is a reserved keyword`);
        expect(requests.slice(before).filter(r => r.method === 'POST' || r.method === 'PUT')).toEqual([]);
        expect(writes).toEqual([]);
    });
}

test('Import Channel rejects an engine XML channel list without writing channels', async () => {
    const { requests } = await setup();
    const before = requests.length;
    await importFile(`<list>${channelXml('first', 'First Channel')}${channelXml('second', 'Second Channel')}</list>`, 'Import Channel');
    expect((await dialog('Error')).textContent).toContain('Not a valid channel XML file');
    expect(requests.slice(before).filter(r => r.method === 'POST' || r.method === 'PUT')).toEqual([]);
    await at(/\/channels$/);
});

async function importNewDraft(id: string, content: string) {
    const writes: EngineRequest[] = [];
    const app = await setup({
        [`GET /channels/${id}`]: () => content.startsWith('<') ? writes[0]?.postData() ?? null : writes[0]?.postDataJSON() ?? null,
        'POST /channels': (request: EngineRequest) => { writes.push(request); return true; },
        'POST /javascript/_validate': (request: EngineRequest) => ({
            error: request.postData() === invalidLifecycleScript ? 'Error on line 1: syntax error.' : null
        })
    });
    await importFile(content, 'Import Channel');
    await screen.findByRole('button', { name: 'Save Changes' });
    return async () => {
        await click('Save Changes');
        await waitFor(() => expect(writes).toHaveLength(1));
        expect(app.requests.filter(r => r.method === 'PUT' || r.path.endsWith('/_deploy'))).toEqual([]);
        return writes[0];
    };
}

for (const collection of ['unwrapped', 'wrapped', 'qualified'] as const) {
    test(`JSON import preserves numeric and wrapped metadata names (${collection} collection)`, async () => {
        const channel = makeChannel('wrapped-metadata');
        const names = [0, 'LARGE', ['SOURCE'], { '@class': 'string', $: 'TYPE' }, { $: 'CUSTOM' },
            { '@class': 'java.lang.String', $: 'QUALIFIED' }, ['LARGE_ARRAY'], { $: 'LARGE_SCALAR' }];
        const expected = ['0', '9007199254740993', 'SOURCE', 'TYPE', 'CUSTOM', 'QUALIFIED', '9007199254740995', '9007199254740997']
            .map((name, index) => ({ name, type: 'STRING', mappingName: `mapping${index}` }));
        const alias = collection === 'qualified' ? 'com.mirth.connect.donkey.model.channel.MetaDataColumn' : 'metaDataColumn';
        const columns = { [alias]: expected.map((column, index) => ({ ...column, name: names[index] })) };
        channel.properties.metaDataColumns = collection === 'unwrapped' ? columns : [columns];
        if (collection === 'wrapped') channel.properties = [channel.properties];
        const content = JSON.stringify({ channel }).replace('"LARGE"', '9007199254740993')
            .replace('"LARGE_ARRAY"', '9007199254740995').replace('"LARGE_SCALAR"', '9007199254740997');
        const save = await importNewDraft(channel.id, content);
        const revert = screen.getByRole('button', { name: 'Revert' });
        const fields = revert.closest('.panel')!.querySelectorAll<HTMLInputElement>('input[type=text]');
        expect(Array.from(fields, input => input.value)).toEqual(expected.flatMap(column => [column.name, column.mappingName]));
        if (collection !== 'qualified') {
            fill(fields[2], '0');
            fireEvent.click(revert);
            await decision('Revert Custom Metadata', 'Revert');
        }
        expect((await save()).postDataJSON().channel.properties.metaDataColumns[alias]).toEqual(expected);
    });
}

const age = (kind = 'Metadata') => screen.getByRole<HTMLInputElement>('spinbutton', { name: kind + ' pruning age (days)' });
const archiving = () => screen.getByRole<HTMLInputElement>('checkbox', { name: 'Allow message archiving' });
const errors = () => screen.getByRole<HTMLInputElement>('checkbox', { name: /Prune errored messages/i });

for (const [shape, collection, wrapper] of [
    ['empty object', {}, 'exportData'], ['linked list', { '@class': 'linked-list' }, 'metadata'], ['empty text', '', 'metadata']
] as const) {
    test(`JSON import with singleton ${wrapper} preserves ${shape} columns and saves invalid scripts disabled`, async () => {
        const channel = makeChannel('empty-metadata');
        channel.properties.metaDataColumns = [collection];
        const script = { '@class': 'string', $: invalidLifecycleScript };
        channel.deployScript = wrapper === 'exportData' ? [script] : script;
        channel.undeployScript = [];
        const metadata = { enabled: true, pruningSettings: [{ pruneMetaDataDays: 10 }] };
        channel.exportData = wrapper === 'exportData' ? [{ metadata }] : { metadata: [metadata] };
        const save = await importNewDraft(channel.id, JSON.stringify({ channel }));
        await visible('No custom metadata columns');
        expect(age().value).toBe('10');
        expect(archiving().checked).toBe(false);
        const saved = (await save()).postDataJSON().channel;
        expect((await dialog('Warning')).textContent).toContain('Channel saved disabled');
        expect(saved.properties.metaDataColumns).toEqual(collection);
        expect(saved).toMatchObject({
            deployScript: invalidLifecycleScript, undeployScript: '',
            exportData: { metadata: { enabled: false, pruningSettings: { pruneMetaDataDays: 10, archiveEnabled: false } } }
        });
    });
}

for (const format of ['json', 'xml'] as const) {
    for (const empty of [false, true]) {
        test(`${format} import preserves storage and archiving with ${empty ? 'empty' : 'padded'} pruning settings`, async () => {
            const channel = makeChannel('pruning-record');
            const archiveEnabled = empty || format === 'xml';
            const pruneErroredMessages = format === 'json';
            channel.properties.messageStorageMode = { '@class': 'com.mirth.connect.model.MessageStorageMode', $: 'DISABLED' };
            channel.exportData = { metadata: { enabled: true, pruningSettings: empty ? { pruneErroredMessages: [] } : [{
                pruneMetaDataDays: ['010'], pruneContentDays: [{ '@class': 'int', $: '060' }],
                archiveEnabled: [{ '@class': 'boolean', $: String(archiveEnabled) }],
                pruneErroredMessages: [String(pruneErroredMessages)]
            }] } };
            const data = format === 'xml' ? fixtureXml('channel', channel) : JSON.stringify({ channel });
            const save = await importNewDraft(channel.id, data);
            expect(screen.getByRole<HTMLInputElement>('slider', { name: 'Message storage mode' }).value).toBe('1');
            if (empty) {
                fireEvent.click(screen.getByRole('radio', { name: 'Prune metadata older than' }));
                fill(age(), '10');
            } else {
                expect(age().value).toBe('10');
                expect(age('Content').value).toBe('60');
                fill(age('Content'), '9');
                await click('Open in Wizard');
                for (let step = 0; step < 6; step++) {
                    await click('Next');
                    if (step === 1) expect(errors().checked).toBe(pruneErroredMessages);
                }
                expect(document.querySelector('.wiz-pane')!.textContent).toMatch(/Message storage\s*Disabled/);
                await click('Classic editor');
            }
            await screen.findByRole('checkbox', { name: 'Allow message archiving' });
            expect(archiving().checked).toBe(archiveEnabled);
            expect(errors().checked).toBe(!empty && pruneErroredMessages);
            const write = await save();
            const expected = { pruneMetaDataDays: 10, archiveEnabled, ...(!empty && { pruneContentDays: 9, pruneErroredMessages }) };
            if (format === 'json') {
                const pruning = write.postDataJSON().channel.exportData.metadata.pruningSettings;
                expect(pruning).toMatchObject(expected);
                if (empty) expect(pruning).not.toHaveProperty('pruneErroredMessages');
            } else for (const [key, value] of Object.entries(expected)) expect(write.postData()).toContain(`<${key}>${value}</${key}>`);
        });
    }
}

for (const field of ['exportData', 'metadata', 'pruningSettings', 'pruneMetaDataDays'] as const) {
    test(`XML import with null ${field} saves invalid scripts disabled and preserves pruning edits`, async () => {
        const channel = makeChannel('xml-null-metadata');
        channel.deployScript = invalidLifecycleScript;
        const marker = { '@class': 'null' };
        const pruningSettings = field === 'pruningSettings' ? marker : { pruneMetaDataDays: marker, pruneContentDays: marker };
        const metadata = field === 'metadata' ? marker : { enabled: true, pruningSettings };
        channel.exportData = field === 'exportData' ? marker : { metadata };
        const save = await importNewDraft(channel.id, fixtureXml('channel', channel));
        expect(age().disabled).toBe(true);
        expect(age('Content').disabled).toBe(true);
        fireEvent.click(screen.getByRole('radio', { name: 'Prune metadata older than' }));
        fill(age(), '10');
        const write = await save();
        expect((await dialog('Warning')).textContent).toContain('Channel saved disabled');
        const savedData = String(write.postData()).match(/<exportData\b[\s\S]*?<\/exportData>/)?.[0];
        expect(savedData).toContain('<enabled>false</enabled>');
        expect(savedData).toContain('<pruneMetaDataDays>10</pruneMetaDataDays>');
        expect(savedData).not.toContain('class="null"');
    });
}

const invalidMessage = 'The engine saved "Missing JMS" as an invalid channel.';

async function closeWarning() {
    const warning = await dialog('Warning');
    expect(warning.textContent).toContain(invalidMessage);
    fireEvent.click(within(warning).getAllByRole('button', { name: 'Close' }).at(-1)!);
    await waitFor(() => expect(warning.isConnected).toBe(false));
}

for (const savedByThisEdit of [true, false]) {
    test(`invalid import with a concurrent revision advance ${savedByThisEdit ? 'warns for this save' : 'ignores a later save'}`, async () => {
        const { channel, placeholder } = missingJmsDraft();
        channel.exportData = { metadata: { enabled: true } };
        const updates: ChannelWrite[] = [];
        let existing = false;
        let summaries = 0;
        const { store } = await setup({
            'GET /channels/missing-jms': () => {
                if (!existing) return null;
                if (updates.length === 2) return placeholder(3);
                return { channel: { ...channel, revision: updates.length + 1,
                    exportData: { metadata: { userId: 2 } } } };
            },
            'PUT /channels/missing-jms': (request: EngineRequest) => {
                updates.push(channelWrite(request));
                return updates.length === 2;
            },
            'POST /channels/_getSummary?ignoreNewChannels=true': () => {
                summaries++;
                const original = updates[1].body!;
                const xml = savedByThisEdit ? original : original.replace(/<lastModified>\s*<time>\d+/, '<lastModified><time>0');
                return invalidChannelSummary(xml, 3);
            }
        });
        await importFile(fixtureXml('channel', channel), 'Import Channel');
        await screen.findByRole('button', { name: 'Save Changes' });
        existing = true;
        await click('Save Changes');
        await decision('Channel Modified', 'Overwrite');
        await decision('Channel Modified', 'Overwrite');
        if (savedByThisEdit) {
            await closeWarning();
            expect(screen.getByRole<HTMLInputElement>('checkbox', { name: 'Enabled' }).checked).toBe(false);
            expect(store.getState('editingChannel').revision).toBe(3);
        } else {
            await visible('Saved Missing JMS');
            expect(screen.queryByRole('dialog', { name: 'Warning' })).toBeNull();
            expect(screen.getByRole<HTMLInputElement>('checkbox', { name: 'Enabled' }).checked).toBe(true);
        }
        expect(summaries).toBe(1);
        expect(updates.map(update => update.override)).toEqual(['false', 'true']);
        expect(updates[1].body).toContain('<revision>2</revision>');
    });
}

test('a matching invalid revision from another user still requires overwrite confirmation', async () => {
    const { channel, placeholder } = missingJmsDraft();
    const updates: ChannelWrite[] = [];
    let existing = false;
    let summaries = 0;
    await setup({
        'GET /channels/missing-jms': () => {
            if (!existing) return null;
            if (updates.length) return placeholder(2);
            return { channel: { ...makeChannel(channel.id), name: channel.name, revision: 1,
                exportData: { metadata: { userId: 1 } } } };
        },
        'PUT /channels/missing-jms': (request: EngineRequest) => { updates.push(channelWrite(request)); return true; },
        'POST /channels/_getSummary?ignoreNewChannels=true': () => {
            summaries++;
            return invalidChannelSummary(updates[0].body!.replace('<userId>1</userId>', '<userId>2</userId>'), 2);
        }
    });
    await importFile(fixtureXml('channel', channel), 'Import Channel');
    await screen.findByRole('button', { name: 'Save Changes' });
    existing = true;
    await click('Save Changes');
    await visible('Saved Missing JMS');
    expect(screen.queryByRole('dialog', { name: 'Warning' })).toBeNull();
    expect(summaries).toBe(1);
    expect(updates[0].body).toContain('<revision>2</revision>');
    expect(updates[0].body).toContain('<userId>1</userId>');

    fill(screen.getByPlaceholderText('Describe what this channel does…'), 'Another edit');
    await click('Save Changes');
    await decision('Channel Modified', 'Cancel');
    expect(updates).toHaveLength(1);
});

async function invalidDraft() {
    const { channel, jms, placeholder } = missingJmsDraft();
    const creates: ChannelWrite[] = [];
    const deploys: string[] = [];
    await setup({
        'GET /channels/missing-jms': () => creates.length ? placeholder() : null,
        'POST /channels': (request: EngineRequest) => { creates.push(channelWrite(request)); return true; },
        'POST /channels/_getSummary?ignoreNewChannels=true': () => invalidChannelSummary(creates[0].body!, 1),
        'POST /channels/*/_deploy': (request: EngineRequest) => { deploys.push(request.url()); return ''; }
    });
    await importFile(fixtureXml('channel', channel), 'Import Channel');
    return () => {
        expect(creates).toHaveLength(1);
        expect(creates[0].body).toContain(jms.class);
        expect(deploys).toEqual([]);
    };
}

for (const debug of [false, true]) {
    test(`classic ${debug ? 'Debug Deploy' : 'Save and Deploy'} stops after a confirmed invalid import`, async () => {
        const checkWrites = await invalidDraft();
        await click(debug ? 'Debug Channel' : 'Deploy Channel');
        await click(debug ? 'Debug Deploy' : 'Save and Deploy');
        await dialog('Warning');
        expect(screen.queryByRole('dialog', { name: 'Debug Channel Deploy Options', hidden: true })).toBeNull();
        await closeWarning();
        await at(/\/channels\/missing-jms\/edit/);
        expect(screen.queryByRole('button', { name: 'Save Changes' })).toBeNull();
        expect(screen.queryByText(/^(Deploying Missing JMS|Deployed Missing JMS in debug mode)$/)).toBeNull();
        await click('Deploy Channel');
        expect((await dialog('Warning')).textContent).toContain(invalidMessage);
        checkWrites();
    });
}

for (const action of ['Create Channel', 'Save on exit']) {
    test(`wizard warns when the engine saves an invalid import via ${action}`, async () => {
        const checkWrites = await invalidDraft();
        await click('Open in Wizard');
        await at(/\/channels\/new\/guided/);
        if (action === 'Save on exit') {
            await screen.findByRole('button', { name: 'Next' });
            await click('Channels');
            await decision('Unsaved channel', 'Save');
        } else {
            for (let step = 0; step < 6; step++) await click('Next');
            await click(action);
        }
        const warning = await dialog('Warning');
        expect(warning.textContent).toContain(invalidMessage);
        expect(warning.textContent).toContain('export the original definition for recovery');
        await at(/\/channels$/);
        expect(screen.queryByText('Channel “Missing JMS” created.')).toBeNull();
        checkWrites();
    });
}

for (const choice of ['Cancel', 'Save and Open']) {
    test(`legacy channel conversion requires explicit persistence consent (${choice})`, async () => {
        const posted: ChannelWrite[] = [];
        const converted = { channel: { ...makeChannel('legacy-backup'), name: 'Legacy backup', revision: 1,
            exportData: { metadata: { enabled: false } } } };
        await setup({
            'POST /channels': (request: EngineRequest) => { posted.push(channelWrite(request)); return true; },
            'GET /channels/legacy-backup': () => posted.length ? converted : null
        });
        await importFile(legacyChannel, 'Import Channel');
        await decision('Select an Option', 'Yes');
        const conversion = await dialog('Convert Legacy Channel');
        expect(conversion.textContent).toContain('Save "Legacy backup"');
        expect(posted).toHaveLength(0);
        await click(choice, conversion);
        if (choice === 'Cancel') {
            expect(conversion.isConnected).toBe(false);
            await at(/\/channels$/);
            expect(posted).toHaveLength(0);
        } else {
            await at(/\/channels\/legacy-backup\/edit$/);
            await screen.findByRole('tab', { name: 'Summary' });
            expect(screen.queryByRole('button', { name: 'Save Changes' })).toBeNull();
            expect(posted).toHaveLength(1);
            expect(posted[0].body).toContain('<channel version="3.4.2">');
            expect(posted[0].body).toContain('<enabled>false</enabled>');
            expect(posted[0].body).toContain('<steps/>');
            expect(posted[0].body).not.toContain('<exportData');
        }
    });
}

test('a legacy SMB backup keeps the Swing migration defaults when opened and saved', async () => {
    const fileConnector = (name: string) => ({
        transportName: name,
        properties: {
            ...CASES.find(connector => connector.name === name)!.properties(),
            '@version': '3.8.0', scheme: 'SMB', host: 'fileserver/share',
            anonymous: false, username: 'file-user', password: 'test-only'
        }
    });
    const channel = makeChannel('legacy-smb', { source: fileConnector('File Reader'), destination: fileConnector('File Writer') });
    channel['@version'] = '3.8.0';
    const posted: ChannelWrite[] = [];
    await setup({
        'GET /channels/legacy-smb': () => posted[0]?.body ?? null,
        'POST /channels': (request: EngineRequest) => { posted.push(channelWrite(request)); return true; }
    }, [{ id: 'connector-file', version: '1.0.0', entry: '/plugins/connector-file/web/plugin.js' }]);
    await importFile(fixtureXml('channel', channel), 'Import Channel');
    await decision('Select an Option', 'Yes');
    for (const name of ['Source', 'Destinations']) {
        const tab = await screen.findByRole('tab', { name });
        fireEvent.mouseDown(tab, { button: 0 });
        fireEvent.click(tab);
        if (name === 'Destinations') fireEvent.click(await screen.findByRole('cell', { name: 'Destination 1' }));
        await waitFor(() => expect(document.querySelector<HTMLSelectElement>('[data-fkey="schemeProperties.smbMinVersion"]')?.value)
            .toBe('SMB1'));
    }
    expect(posted).toHaveLength(0);
    await click('Save Changes');
    await waitFor(() => expect(posted).toHaveLength(1));
    expect(posted[0].body?.match(/<smbMinVersion>SMB1<\/smbMinVersion>/g)).toHaveLength(2);
    expect(posted[0].body?.match(/<smbMaxVersion>SMB311<\/smbMaxVersion>/g)).toHaveLength(2);
});
