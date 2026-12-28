// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { expect, test } from 'vitest';
import { act, screen, within } from '@testing-library/react';
import { makeChannel } from '../../e2e/connector-fixtures.js';
import { DEFAULT_FIXTURES } from '../../e2e/fixtures.js';
import { fixtureXml } from '../../e2e/mock.js';
import type { EngineRequest } from '../engine.js';
import { gate } from '../extract/gate.js';
import {
    acceptChannelOverwrite, at, channelWrite, channelXml, click, decision, dialog, existingGroups, fill,
    groupXml, importedLibrary, importFile, latestChannel, legacyChannel, library, setup, template, visible,
    type ChannelWrite, type Model,
} from './channel-import.js';

function mutations(requests: { method: string; path: string }[]) {
    return requests.filter(request => request.method !== 'GET' && request.path !== '/api/javascript/_validate')
        .map(request => request.method + ' ' + request.path);
}

test('group import remaps same-ID different-name groups and preserves unrelated groups', async () => {
    const { writes } = await setup();
    await importFile(groupXml('g-1', 'Imported Group'));
    await visible('Imported 1 group(s) from parity.xml');
    const groups = writes[0].parts.channelGroups.set.channelGroup;
    expect(writes[0].override).toBe('false');
    expect(groups).toHaveLength(2);
    expect(groups.find((group: Model) => group.id === 'g-1').name).toBe('Demo Group');
    expect(groups.find((group: Model) => group.name === 'Imported Group').id).not.toBe('g-1');
});

test('named-group overwrite is explicit and replaces its membership without deleting unrelated groups', async () => {
    const { writes } = await setup();
    await importFile(groupXml('g-1', 'Demo Group'));
    expect((await dialog('Import Group')).textContent).toContain('overwrite the existing group');
    expect(writes).toHaveLength(0);
    await decision('Import Group', 'Yes');
    await visible('Imported 1 group(s) from parity.xml');
    expect(writes[0].parts.channelGroups.set.channelGroup).toEqual([expect.objectContaining({ id: 'g-1', revision: 7, channels: { channel: [{ id: 'c-stopped' }] } })]);
});

test('named-group create-new keeps the existing group', async () => {
    const { writes } = await setup();
    await importFile(groupXml('g-1', 'Demo Group'));
    await decision('Import Group', 'No');
    fill(await within(await dialog('Import Group')).findByRole('textbox'), 'Imported Copy');
    await decision('Import Group', 'OK');
    await visible('Imported 1 group(s) from parity.xml');
    const groups = writes[0].parts.channelGroups.set.channelGroup;
    expect(groups).toHaveLength(2);
    expect(groups.find((group: Model) => group.name === 'Demo Group').id).toBe('g-1');
    expect(groups.find((group: Model) => group.name === 'Imported Copy').id).not.toBe('g-1');
});

test('group changes made while the conflict dialog is open are not overwritten', async () => {
    let groups = existingGroups();
    const { writes } = await setup({ 'GET /channelgroups': () => ({ list: { channelGroup: groups } }) });
    await importFile(groupXml('g-1', 'Demo Group'));
    await dialog('Import Group');
    groups = [{ ...groups[0], revision: 8 }];
    await decision('Import Group', 'Yes');
    expect((await dialog('Error')).textContent).toContain('Channel groups changed during import');
    expect(writes).toHaveLength(0);
});

test('shared group library exports contain each template only once', async () => {
    const { writes } = await setup();
    await importFile(groupXml('new-group', 'Imported Group', channelXml('first', 'First', importedLibrary) + channelXml('second', 'Second', importedLibrary)));
    await decision('Import Group', 'Yes');
    await visible('Imported 1 group(s) from parity.xml');
    const bulk = writes.find(write => write.path.includes('codeTemplateLibraries'))!;
    expect(bulk.override).toBe('false');
    expect(bulk.parts.libraries.list.codeTemplateLibrary[0].codeTemplates.codeTemplate).toEqual([{ '@version': '4.6.0', id: 'tpl' }]);
    expect(bulk.parts.updatedCodeTemplates.list.codeTemplate).toHaveLength(1);
    expect(bulk.parts.libraries.list.codeTemplateLibrary[0].enabledChannelIds.string).toEqual(['first', 'second']);
});

test('channel import converts a bundled legacy library before saving its template', async () => {
    const { writes } = await setup();
    const legacyLibrary = readFileSync(resolve(import.meta.dirname, '../../e2e/fixtures/code-template-library-3.4.2.xml'), 'utf8')
        .replace(/<\/?list>/g, '');
    await importFile(channelXml('test-channel', 'Test Channel', legacyLibrary), 'Import Channel');
    await decision('Import Channel', 'Yes');
    await at(/\/channels\/test-channel\/edit/);
    const bulk = writes.find(write => write.path.includes('codeTemplateLibraries'))!;
    expect(bulk.override).toBe('false');
    expect(bulk.parts.updatedCodeTemplates.list.codeTemplate).toEqual([expect.objectContaining({
        id: '10000000-0000-4000-8000-000000000002',
        properties: expect.objectContaining({ type: 'FUNCTION', code: 'function testFunction() {\n    return 1 < 2 && 2 > 1;\n}' })
    })]);
    expect(bulk.parts.libraries.list.codeTemplateLibrary[0].enabledChannelIds.string).toEqual(['test-channel']);
});

test('discarding a single imported channel leaves it absent from the engine', async () => {
    const { requests } = await setup();
    await importFile(fixtureXml('channel', makeChannel('discarded')), 'Import Channel');
    await at(/\/channels\/discarded\/edit/);
    await click('Back to Channels');
    await decision('Unsaved Changes', "Don't Save");
    await visible('Demo Started');
    expect(mutations(requests)).toEqual([]);
});

test('leaving Channels during import inventory skips dependency writes and the draft', async () => {
    const inventory = gate();
    let delayInventory = false;
    let dependencyReads = 0;
    const { requests } = await setup({
        'GET /channels': async () => {
            if (delayInventory) {
                delayInventory = false;
                await inventory.hold();
            }
            return DEFAULT_FIXTURES['GET /channels'];
        },
        'GET /server/channelDependencies': () => {
            dependencyReads++;
            return { set: {} };
        }
    });
    const backup = makeChannel('abandoned');
    backup.exportData = { dependentIds: { string: 'c-started' }, codeTemplateLibraries: { codeTemplateLibrary: library('bundled') } };
    const { setPrefs } = await import('../../web-administrator/client/core/prefs.js');
    act(() => setPrefs({ importLibrariesWithChannels: 'yes' }));
    delayInventory = true;
    try {
        await importFile(fixtureXml('channel', backup), 'Import Channel');
        await inventory.started;
        await click('Dashboard');
        await at(/\/dashboard$/);
        await expect.poll(() => screen.queryByRole('button', { name: 'Import Channel' })).toBeNull();
        await act(async () => { inventory.release(); });

        await click('Channels');
        await importFile(fixtureXml('channel', makeChannel('next-import')), 'Import Channel');
        await at(/\/channels\/next-import\/edit/);
        expect(mutations(requests)).toEqual([]);
        expect(dependencyReads).toBe(0);
    } finally { inventory.release(); }
});

test('bundled library overwrite asks separately before replacing existing template code', async () => {
    const { writes } = await setup({ 'GET /codeTemplateLibraries': { list: { codeTemplateLibrary: [library('lib', [template('tpl'), template('keep')]), library('untouched')] } } });
    await importFile(channelXml('new-channel', 'New Channel', importedLibrary), 'Import Channel');
    await decision('Import Channel', 'Yes');
    await decision('Import Library Conflict', 'Overwrite');
    expect(writes).toHaveLength(0);
    await decision('Import Code Template Conflict', 'Overwrite');
    await at(/\/channels\/new-channel\/edit/);
    const bulk = writes[0];
    expect(bulk.parts.libraries.list.codeTemplateLibrary).toHaveLength(2);
    expect(bulk.parts.libraries.list.codeTemplateLibrary[0].codeTemplates.codeTemplate.map((item: Model) => item.id)).toEqual(['tpl', 'keep']);
    expect(bulk.parts.updatedCodeTemplates.list.codeTemplate[0]).toMatchObject({ id: 'tpl', revision: 3, properties: { code: 'imported code' } });
    expect(bulk.parts.removedLibraryIds.set.string).toEqual([]);
});

for (const result of [
    { librariesSuccess: false, overrideNeeded: true },
    { librariesSuccess: true, overrideNeeded: false, codeTemplateResults: { entry: { codeTemplateUpdateResult: { success: false, cause: { detailMessage: 'template rejected' } } } } }
]) test(`bundled libraries abort following writes on ${result.overrideNeeded ? 'concurrent edits' : 'partial template failure'}`, async () => {
    const { requests } = await setup({
        'POST /codeTemplateLibraries/_bulkUpdate': { codeTemplateLibrarySaveResult: result },
    });
    await importFile(groupXml('new-group', 'Imported Group', channelXml('first', 'First', importedLibrary)));
    await decision('Import Group', 'Yes');
    expect((await dialog('Error')).textContent).toContain(result.overrideNeeded ? 'changed during import' : 'template rejected');
    expect(mutations(requests)).toEqual(['POST /api/codeTemplateLibraries/_bulkUpdate']);
});

test('an unreadable group baseline prevents library and channel writes', async () => {
    let failRead = false;
    const { requests } = await setup({
        'GET /channelgroups': () => failRead ? { __status: 500, body: 'group read rejected' } : { list: { channelGroup: existingGroups() } },
    });
    failRead = true;
    await importFile(groupXml('new', 'Imported Group', channelXml('new-channel', 'New Channel', importedLibrary)));
    expect((await dialog('Error')).textContent).toContain('group read rejected');
    expect(mutations(requests)).toEqual([]);
});

for (const scope of ['Channel', 'Group'] as const) for (const [catalogStatus, behavior] of [
    [200, 'remaps resource assignments when the catalog is available'],
    [403, 'keeps resource assignments when the catalog is forbidden'],
    [503, 'keeps resource assignments when the catalog is unavailable'],
    [401, 'stops when the session expires during the catalog read']
] as const) {
    test(`${scope} import ${behavior}`, async () => {
        let resourceReads = 0;
        const catalog = gate();
        let dependencies: { dependentId: string; dependencyId: string }[] = [];
        const { requests } = await setup({
            'GET /server/resources': async () => {
                resourceReads++;
                await catalog.hold();
                return catalogStatus !== 200 ? { __status: catalogStatus } : { list: { directoryResourceProperties: {
                    id: 'target-resource', name: 'Shared Resource'
                } } };
            },
            'GET /server/channelDependencies': () => ({ set: { channelDependency: dependencies } }),
            'PUT /server/channelDependencies': (request: EngineRequest) => {
                dependencies = request.postDataJSON().set.channelDependency;
                return '';
            },
        });
        const channel = makeChannel('resource-import');
        channel.properties.resourceIds = { '@class': 'linked-hash-map', entry: { string: ['source-resource', 'Shared Resource'] } };
        channel.exportData = {
            codeTemplateLibraries: { codeTemplateLibrary: library('lib', [template('tpl')]) },
            dependencyIds: { string: 'c-started' }
        };
        const channelBackup = fixtureXml('channel', channel);
        const groupMember = fixtureXml('channel', { ...channel, id: 'resource-second', name: 'Second Resource Channel', exportData: null });
        const backup = scope === 'Channel' ? channelBackup : groupXml('resource-group', 'Resource Group', channelBackup + groupMember);

        try {
            await importFile(backup, `Import ${scope}`);
            await catalog.started;
            expect(resourceReads).toBe(1);
            await at(/\/channels$/);
            expect(mutations(requests)).toEqual([]);
        } finally { await act(async () => { catalog.release(); }); }
        if (catalogStatus === 401) {
            await screen.findByRole('button', { name: 'Sign in' });
            expect(screen.queryByRole('dialog')).toBeNull();
            expect(mutations(requests)).toEqual([]);
            return;
        }
        if (catalogStatus === 503) {
            const notice = await dialog('Error Loading Resources');
            expect(notice.textContent).toContain('The import will keep the resource assignments from the backup.');
            expect(notice.textContent).toContain('HTTP 503.');
            expect(mutations(requests)).toEqual([]);
            await decision('Error Loading Resources', 'OK');
        }
        await dialog(`Import ${scope}`);
        expect(screen.queryByRole('dialog', { name: 'Error Loading Resources' })).toBeNull();
        await decision(`Import ${scope}`, 'Yes');
        if (scope === 'Channel') {
            await at(/\/channels\/resource-import\/edit/);
            await click('Save Changes');
            await visible(`Saved ${channel.name}`);
        } else {
            await visible('Imported 1 group(s) from parity.xml');
        }
        expect(resourceReads).toBe(1);
        expect(dependencies).toEqual([{ dependentId: 'resource-import', dependencyId: 'c-started' }]);
        expect(mutations(requests)).toEqual([
            'POST /api/codeTemplateLibraries/_bulkUpdate',
            'PUT /api/server/channelDependencies',
            ...(scope === 'Channel' ? ['POST /api/channels'] : [
                'PUT /api/channels/resource-import', 'PUT /api/channels/resource-second', 'POST /api/channelgroups/_bulkUpdate'
            ])
        ]);
        const channels = requests.filter(r => r.method !== 'GET' && r.path.startsWith('/api/channels'));
        expect(channels).toHaveLength(scope === 'Channel' ? 1 : 2);
        const expectedId = catalogStatus === 200 ? 'target-resource' : 'source-resource';
        for (const { body } of channels) {
            expect(body).toContain(`<string>${expectedId}</string><string>Shared Resource</string>`);
        }
    });
}

test('cancelling a group rename keeps completed channels and sends no group write', async () => {
    const { requests } = await setup();
    await importFile(groupXml('g-1', 'Demo Group', channelXml('new-channel', 'New Channel')));
    await decision('Import Group', 'No');
    await decision('Import Group', 'Cancel');
    await visible('Group import cancelled. 1 channel(s) already imported have been kept.');
    expect(mutations(requests)).toEqual(['PUT /api/channels/new-channel']);
});

test('group libraries bind to the final copied channel ID instead of a colliding server channel', async () => {
    let created = '';
    const { writes } = await setup({ 'PUT /channels/*': (request: EngineRequest) => { created = String(request.postData()); return true; } });
    const bundled = importedLibrary.replace('<enabledChannelIds/>', '<enabledChannelIds><string>c-started</string></enabledChannelIds>');
    await importFile(groupXml('new-group', 'Imported Group', channelXml('c-started', 'Different Channel', bundled)));
    await decision('Import Group', 'Yes');
    await visible('Imported 1 group(s) from parity.xml');
    const finalId = created.match(/<id>([^<]+)<\/id>/)?.[1];
    expect(finalId).toBeTruthy();
    expect(finalId).not.toBe('c-started');
    const bulk = writes.find(write => write.path.includes('codeTemplateLibraries'))!;
    expect(bulk.parts.libraries.list.codeTemplateLibrary[0].enabledChannelIds.string).toEqual([finalId]);
    const groups = writes.find(write => write.path.includes('channelgroups'))!.parts.channelGroups.set.channelGroup;
    expect(groups.find((group: Model) => group.id === 'new-group').channels.channel).toEqual([{ id: finalId }]);
    expect(groups.find((group: Model) => group.id === 'g-1').channels.channel).toEqual([{ id: 'c-started' }]);
});

for (const stage of ['warning', 'overwrite', 'rename']) test(`channel import closes without another dialog when the session expires during ${stage}`, async () => {
    const { expire, requests } = await setup();
    await importFile(channelXml('c-started', 'Demo Started'), 'Import Channel');
    await dialog('Warning');
    if (stage !== 'warning') {
        await decision('Warning', 'OK');
        await dialog('Import Channel');
        if (stage === 'rename') {
            await decision('Import Channel', 'No');
            await within(await dialog('Import Channel')).findByRole('textbox');
        }
    }
    await expire();
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(mutations(requests)).toEqual([]);
});

for (const format of ['xml', 'json'] as const) {
    test(`${format} imported draft asks before saving over an intervening creation`, async () => {
        const calls: ChannelWrite[] = [];
        let latestReads = 0;
        const { requests } = await setup({
            'GET /channels/new-channel': () => { latestReads++; return { channel: { ...latestChannel(2).channel, id: 'new-channel' } }; },
            'PUT /channels/new-channel': (request: EngineRequest) => { calls.push(channelWrite(request)); return true; }
        });
        const channel = { ...makeChannel('new-channel'), name: 'New Channel' };
        await importFile(format === 'xml' ? fixtureXml('channel', channel) : JSON.stringify({ channel }), 'Import Channel');
        await screen.findByRole('button', { name: 'Save Changes' });
        expect(latestReads).toBe(0);
        expect(calls).toHaveLength(0);
        await click('Save Changes');
        await decision('Channel Modified', 'Cancel');
        expect(mutations(requests)).toEqual([]);
        await click('Save Changes');
        await decision('Channel Modified', 'Overwrite');
        await visible('Saved New Channel');
        expect(mutations(requests)).toEqual(['PUT /api/channels/new-channel']);
        expect(calls).toHaveLength(1);
        expect(calls[0].override).toBe('false');
        expect(calls[0].body).toContain('New Channel');
    });

    test(`${format} conflict lookup and library bindings use the resolved overwrite ID`, async () => {
        const sourceId = 'exported-channel', calls: (ChannelWrite & { id: string })[] = [];
        let latestReads = 0, sourceReads = 0;
        const { writes } = await setup({
            'GET /channels/c-started': () => { latestReads++; return latestChannel(2); },
            'GET /channels/exported-channel': () => { sourceReads++; return { channel: { ...latestChannel(1).channel, id: sourceId } }; },
            'PUT /channels/*': (request: EngineRequest) => {
                calls.push({ ...channelWrite(request), id: new URL(request.url()).pathname.split('/').at(-1)! });
                return calls.length > 1;
            }
        });
        const content = format === 'xml'
            ? channelXml(sourceId, 'Demo Started', importedLibrary.replace('<enabledChannelIds/>', `<enabledChannelIds><string>${sourceId}</string></enabledChannelIds>`))
            : JSON.stringify({ channel: { '@version': '4.6.0', id: sourceId, name: 'Demo Started', revision: 1,
                exportData: { codeTemplateLibraries: { codeTemplateLibrary: [{ ...library('lib', [template('tpl')]), enabledChannelIds: { string: [sourceId] } }] } } } });
        await importFile(content, 'Import Channel');
        await acceptChannelOverwrite();
        await decision('Import Channel', 'Yes');
        await dialog('Channel Modified');
        expect(latestReads).toBe(1);
        expect(sourceReads).toBe(0);
        expect(calls).toHaveLength(1);
        await decision('Channel Modified', 'Overwrite');
        await visible(`Imported parity.${format}`);
        expect(calls).toEqual([
            { id: 'c-started', override: 'false', startEdit: null, body: expect.any(String) },
            { id: 'c-started', override: 'true', startEdit: null, body: calls[0].body }
        ]);
        expect(calls[0].body).not.toContain(sourceId);
        expect(calls[0].body).not.toContain('codeTemplateLibraries');
        const libraries = writes.filter(write => write.path.includes('codeTemplateLibraries'));
        expect(libraries).toHaveLength(1);
        expect(libraries[0].parts.libraries.list.codeTemplateLibrary[0].enabledChannelIds.string).toEqual(['c-started']);
    });
}

test('group import keeps completed libraries once and skips a declined channel conflict', async () => {
    const calls: { id: string; override: string | null; startEdit: string | null }[] = [];
    const { writes } = await setup({
        'GET /channels/c-started': latestChannel(2),
        'PUT /channels/*': (request: EngineRequest) => {
            const id = new URL(request.url()).pathname.split('/').at(-1)!;
            const { override, startEdit } = channelWrite(request);
            calls.push({ id, override, startEdit });
            return id !== 'c-started';
        }
    });
    await importFile(groupXml('new-group', 'Imported Group', channelXml('c-started', 'Demo Started', importedLibrary) + channelXml('good', 'Good')));
    await acceptChannelOverwrite();
    await decision('Import Group', 'Yes');
    await dialog('Channel Modified');
    expect(writes.filter(write => write.path.includes('codeTemplateLibraries'))).toHaveLength(1);
    expect(writes.filter(write => write.path.includes('channelgroups'))).toHaveLength(0);
    await decision('Channel Modified', 'Cancel');
    expect((await dialog('Warning')).textContent).toContain('Imported 1 group(s) from parity.xml; 1 channel(s) were skipped or failed.');
    expect(calls).toEqual([
        { id: 'c-started', override: 'false', startEdit: null },
        { id: 'good', override: 'false', startEdit: null }
    ]);
    const libraries = writes.filter(write => write.path.includes('codeTemplateLibraries'));
    expect(libraries).toHaveLength(1);
    expect(libraries[0].parts.libraries.list.codeTemplateLibrary[0].enabledChannelIds.string).toEqual(['c-started']);
    const groups = writes.find(write => write.path.includes('channelgroups'))!.parts.channelGroups.set.channelGroup;
    expect(groups.find((group: Model) => group.id === 'new-group').channels.channel).toEqual([{ id: 'good' }]);
    expect(groups.find((group: Model) => group.id === 'g-1').channels.channel).toEqual([{ id: 'c-started' }]);
    expect(screen.queryByRole('dialog', { name: 'Error' })).toBeNull();
});

for (const stage of ['lookup', 'prompt', 'retry'] as const) {
    test(`group channel conflict stops further writes when the session expires during ${stage}`, async () => {
        const calls: ChannelWrite[] = [];
        const { requests, expire } = await setup({
            'GET /channels/c-started': stage === 'lookup' ? { __status: 401 } : latestChannel(stage === 'prompt' ? 2 : 1),
            'PUT /channels/*': (request: EngineRequest) => {
                calls.push(channelWrite(request));
                return calls.length > 1 ? { __status: 401 } : false;
            }
        });
        await importFile(groupXml('new-group', 'Imported Group', channelXml('c-started', 'Demo Started') + channelXml('good', 'Good')));
        await acceptChannelOverwrite();
        if (stage === 'prompt') {
            await dialog('Channel Modified');
            await expire();
        }
        await screen.findByRole('button', { name: 'Sign in' });
        expect(screen.queryByRole('dialog')).toBeNull();
        expect(calls.map(call => call.override)).toEqual(stage === 'retry' ? ['false', 'true'] : ['false']);
        const update = 'PUT /api/channels/c-started';
        expect(mutations(requests)).toEqual(stage === 'retry' ? [update, update] : [update]);
    });
}

test('a group reference preceding its channel definition does not suppress the import', async () => {
    let channelWrites = 0;
    const { writes } = await setup({ 'PUT /channels/later-channel': () => { channelWrites++; return true; } });
    await importFile(`<list>${groupXml('first-group', 'First Group', '<channel><id>later-channel</id></channel>')}${groupXml('second-group', 'Second Group', channelXml('later-channel', 'Later Channel'))}</list>`);
    await decision('Select an Option', 'Yes');
    await visible('Imported 2 group(s) from parity.xml');
    expect(channelWrites).toBe(1);
    const groups = writes[0].parts.channelGroups.set.channelGroup;
    expect(groups.find((group: Model) => group.id === 'second-group').channels.channel).toEqual([{ id: 'later-channel' }]);
    expect(groups.find((group: Model) => group.id === 'first-group').channels).toBeNull();
});

test('pre-3.5 group import restores shared libraries and deployment dependencies', async () => {
    const legacyLibrary = readFileSync(resolve(import.meta.dirname, '../../e2e/fixtures/code-template-library-3.4.2.xml'), 'utf8')
        .replace(/<\/?list>/g, '');
    const dependent = legacyChannel.replace('</channel>', `
        <codeTemplateLibraries>${legacyLibrary}</codeTemplateLibraries>
        <dependencyIds><string>legacy-peer</string></dependencyIds>
        <dependentIds><string>c-started</string></dependentIds>
    </channel>`);
    const peer = legacyChannel.replace('legacy-backup', 'legacy-peer').replace('Legacy backup', 'Legacy peer')
        .replace('</channel>', `
            <codeTemplateLibraries>
                <codeTemplateLibrary reference="../../../channel/codeTemplateLibraries/codeTemplateLibrary"/>
            </codeTemplateLibraries>
            <dependentIds><string>legacy-backup</string></dependentIds>
        </channel>`);
    const channels: ChannelWrite[] = [];
    let dependencies: Model[] = [];
    let dependencyWrites = 0;
    const { writes } = await setup({
        'GET /server/channelDependencies': () => ({ set: { channelDependency: dependencies } }),
        'PUT /server/channelDependencies': (request: EngineRequest) => {
            dependencyWrites++;
            dependencies = request.postDataJSON().set.channelDependency;
            return '';
        },
        'PUT /channels/*': (request: EngineRequest) => { channels.push(channelWrite(request)); return true; }
    });
    const xml = groupXml('legacy-group', 'Legacy group', dependent + peer).replace('4.6.0', '3.4.2');
    await importFile(xml);
    await decision('Select an Option', 'Yes');
    const bundlePrompt = await dialog('Import Group');
    expect(bundlePrompt.textContent).toContain('has code template library included');
    expect(channels).toHaveLength(0);
    await click('Yes', bundlePrompt);
    await visible('Imported 1 group(s) from parity.xml');

    expect(writes.map(write => write.path)).toEqual(['/api/codeTemplateLibraries/_bulkUpdate', '/api/channelgroups/_bulkUpdate']);
    expect(writes[0].parts.libraries.list.codeTemplateLibrary[0].enabledChannelIds.string).toEqual(['legacy-backup', 'legacy-peer']);
    expect(writes[0].parts.updatedCodeTemplates.list.codeTemplate).toEqual([expect.objectContaining({
        id: '10000000-0000-4000-8000-000000000002',
        properties: expect.objectContaining({ type: 'FUNCTION', code: 'function testFunction() {\n    return 1 < 2 && 2 > 1;\n}' })
    })]);
    expect(dependencies).toEqual([
        { dependentId: 'c-started', dependencyId: 'legacy-backup' },
        { dependentId: 'legacy-backup', dependencyId: 'legacy-peer' }
    ]);
    expect(dependencyWrites).toBe(1);
    expect(channels).toHaveLength(2);
    for (const { body } of channels) {
        expect(body).toContain('<channel version="3.4.2">');
        expect(body).not.toMatch(/<(?:codeTemplateLibraries|dependentIds|dependencyIds)\b/);
    }
    const groups = writes[1].parts.channelGroups.set.channelGroup;
    expect(groups.find((group: Model) => group.id === 'legacy-group').channels.channel).toEqual([
        { id: 'legacy-backup' }, { id: 'legacy-peer' }
    ]);
});
