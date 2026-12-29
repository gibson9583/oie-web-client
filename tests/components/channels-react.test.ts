// @vitest-environment jsdom
import { describe, expect, test } from 'vitest';
import { fireEvent, screen } from '@testing-library/react';
import { GROUPS_FIXTURE } from '../../e2e/channels-group-fixture.js';
import { makeChannel } from '../../e2e/connector-fixtures.js';
import { fixtureXml } from '../../e2e/mock.js';
import type { EngineRequest } from '../engine.js';
import { mountApp } from './app.jsx';
import { click, close, modal, press, route, shown } from './channel-controls.js';
import { chooseFile, readParts } from './import-file.js';

async function channels(overrides: Record<string, unknown> = {}) {
    const bulk: EngineRequest[] = [];
    const { requests, store } = await mountApp('/channels', { fixtures: {
        ...GROUPS_FIXTURE,
        'POST /codeTemplateLibraries/_bulkUpdate': (request: EngineRequest) => {
            bulk.push(request);
            return { codeTemplateLibrarySaveResult: { overrideNeeded: false, librariesSuccess: true, codeTemplateResults: {} } };
        },
        ...overrides,
    } });
    await screen.findByRole('button', { name: 'New Channel' });
    expect(location.pathname).toBe('/channels');
    return {
        store,
        mutations: () => requests.filter(r => r.method !== 'GET').map(r => r.method + ' ' + r.path),
        payload(method: string, path: string) {
            const matching = requests.filter(r => r.method === method && r.path === '/api/' + path);
            expect(matching).toHaveLength(1);
            return String(matching[0].body);
        },
        async parts() {
            expect(bulk).toHaveLength(1);
            return readParts(bulk[0]);
        },
    };
}

describe('Channels React view', () => {
    test.each(['Enter', 'F10'])('Shift+%s opens row actions without entering the channel editor', async key => {
        await channels();
        const row = (await shown('Demo Started')).closest('tr')!;
        expect(fireEvent.keyDown(row, { key, shiftKey: true })).toBe(false);
        await screen.findByRole('menuitem', { name: 'Edit Channel' });
        expect(location.pathname).toBe('/channels');
    });

    test('renders the grouped channel tree with a real group and the Default Group', async () => {
        await channels();

        const grid = await screen.findByRole('treegrid');
        for (const name of ['[Demo Group]', '[Default Group]']) {
            expect((await shown(name, grid)).closest('td')).toBeTruthy();
        }

        await shown('Demo Started');
        await shown('Demo Stopped');

        expect(document.querySelector('.filterbar .counts')?.textContent).toBe('2 Groups, 2 Channels, 2 Enabled');
    });

    test('keeps successfully loaded channels visible when an auxiliary load fails', async () => {
        await channels({
            'GET /channels/statuses': { __status: 500, body: { error: 'status service unavailable' } }
        });

        await close(await screen.findByRole('dialog'));
        await shown('Demo Started');
        await shown('Demo Stopped');
        expect(document.querySelector('.view-body [role="alert"]')?.textContent).toContain('status service unavailable');
    });

    test('twisty collapses a group, hiding its channel rows', async () => {
        await channels();
        await shown('Demo Started');

        const demoGroupRow = screen.getByRole('row', { name: /\[Demo Group\]/ });
        fireEvent.click(demoGroupRow.querySelector<HTMLElement>('.twisty')!);

        expect(screen.queryByText('Demo Started')).toBeNull();
        await shown('Demo Stopped');
    });

    test('selecting a channel reveals the selection-gated Channel Tasks', async () => {
        await channels();

        await screen.findByRole('button', { name: 'New Channel' });
        expect(screen.queryByRole('button', { name: 'Edit Channel' })).toBeNull();
        expect(screen.queryByRole('button', { name: 'Delete Channel' })).toBeNull();
        expect(screen.queryByRole('button', { name: 'View Messages' })).toBeNull();

        await press(await shown('Demo Stopped'));
        await screen.findByRole('button', { name: 'Edit Channel' });
        await screen.findByRole('button', { name: 'Delete Channel' });
        await screen.findByRole('button', { name: 'Clone Channel' });
        await screen.findByRole('button', { name: 'Export Channel' });
        await screen.findByRole('button', { name: 'View Messages' });
        await screen.findByRole('button', { name: 'Disable Channel' });
        await screen.findByRole('button', { name: 'Assign To Group' });
    });

    test('selecting a real group reveals Group Tasks and the group-deploy buttons', async () => {
        await channels();

        await screen.findByRole('button', { name: 'New Group' });
        expect(screen.queryByRole('button', { name: 'Edit Group Details' })).toBeNull();
        expect(screen.queryByRole('button', { name: 'Delete Group' })).toBeNull();
        expect(screen.queryByRole('button', { name: 'Export Group' })).toBeNull();

        await press(await shown('[Demo Group]'));
        await screen.findByRole('button', { name: 'Edit Group Details' });
        await screen.findByRole('button', { name: 'Delete Group' });
        await screen.findByRole('button', { name: 'Export Group' });
        await screen.findByRole('button', { name: 'Deploy Channel' });
    });

    test('consolidates a group\'s bundled libraries before importing any channel like Swing', async () => {
        const { mutations, parts } = await channels({ 'GET /codeTemplateLibraries': { list: { codeTemplateLibrary: [] } } });
        await chooseFile('Import Group', `<channelGroup version="4.6.0">
                <id>group-with-libraries</id><name>Group With Libraries</name><revision>1</revision>
                <channels>
                    <channel version="4.6.0"><id>group-channel-a</id><name>Group Channel A</name><revision>1</revision>
                        <exportData><codeTemplateLibraries><codeTemplateLibrary version="4.6.0">
                            <id>group-library</id><name>Group Library</name><revision>1</revision>
                            <codeTemplates><codeTemplate version="4.6.0"><id>group-template-a</id><name>Template A</name><revision>0</revision>
                                <properties version="4.6.0"><type>FUNCTION</type><code>function a() {}</code></properties>
                            </codeTemplate></codeTemplates><includeNewChannels>false</includeNewChannels>
                            <enabledChannelIds/><disabledChannelIds/>
                        </codeTemplateLibrary></codeTemplateLibraries></exportData>
                    </channel>
                    <channel version="4.6.0"><id>group-channel-b</id><name>Group Channel B</name><revision>1</revision>
                        <exportData><codeTemplateLibraries><codeTemplateLibrary version="4.6.0">
                            <id>group-library</id><name>Group Library</name><revision>1</revision>
                            <codeTemplates><codeTemplate version="4.6.0"><id>group-template-b</id><name>Template B</name><revision>0</revision>
                                <properties version="4.6.0"><type>FUNCTION</type><code>function b() {}</code></properties>
                            </codeTemplate></codeTemplates><includeNewChannels>false</includeNewChannels>
                            <enabledChannelIds/><disabledChannelIds/>
                        </codeTemplateLibrary></codeTemplateLibraries></exportData>
                    </channel>
                </channels>
            </channelGroup>`, 'libraries-group.xml');

        const dialog = await modal('Import Group');
        expect(dialog.textContent).toContain('Group With Libraries');
        await click('Yes', dialog);
        await shown('Imported 1 group(s) from libraries-group.xml');

        expect(mutations().filter(path => path.startsWith('PUT /api/channels/') || path.includes('codeTemplateLibraries'))).toEqual([
            'POST /api/codeTemplateLibraries/_bulkUpdate', 'PUT /api/channels/group-channel-a', 'PUT /api/channels/group-channel-b',
        ]);
        const submitted = JSON.stringify(await parts());
        expect(submitted).toContain('group-channel-a');
        expect(submitted).toContain('group-channel-b');
        expect(submitted).toContain('group-template-a');
        expect(submitted).toContain('group-template-b');
    });

    test('does not import group channels when the consolidated library save fails', async () => {
        const { mutations } = await channels({
            'GET /codeTemplateLibraries': { list: { codeTemplateLibrary: [] } },
            'POST /codeTemplateLibraries/_bulkUpdate': {
                codeTemplateLibrarySaveResult: {
                    overrideNeeded: false,
                    librariesSuccess: false,
                    librariesCause: { detailMessage: 'library set rejected' },
                    codeTemplateResults: {}
                }
            }
        });
        await chooseFile('Import Group', `<channelGroup version="4.6.0"><id>rejected-group</id><name>Rejected Group</name>
                <channels><channel version="4.6.0"><id>rejected-channel</id><name>Rejected Channel</name><revision>1</revision>
                    <exportData><codeTemplateLibraries><codeTemplateLibrary version="4.6.0">
                        <id>rejected-library</id><name>Rejected Library</name><revision>0</revision>
                        <codeTemplates/><includeNewChannels>false</includeNewChannels><enabledChannelIds/><disabledChannelIds/>
                    </codeTemplateLibrary></codeTemplateLibraries></exportData>
                </channel></channels></channelGroup>`, 'rejected-libraries-group.xml');

        const dialog = await modal('Import Group');
        await click('Yes', dialog);
        expect((await modal('Error')).textContent).toContain('library set rejected');
        expect(mutations()).toEqual(['POST /api/codeTemplateLibraries/_bulkUpdate']);
    });

    test('imports Swing Default Group channels without persisting the reserved group', async () => {
        const { mutations, payload } = await channels();
        await chooseFile('Import Group', `<channelGroup version="4.6.0">
                <id>Default Group</id><name>[Default Group]</name>
                <channels><channel version="4.6.0"><id>default-import</id><name>Default Import</name><revision>1</revision></channel></channels>
            </channelGroup>`, 'default-group.xml');

        await shown('Imported 1 group(s) from default-group.xml');
        expect(payload('PUT', 'channels/default-import')).toContain('<id>default-import</id>');
        expect(mutations()).not.toContain('POST /api/channelgroups/_bulkUpdate');
    });

    test('imports the full channels embedded in a Swing channel-group export', async () => {
        const groups: EngineRequest[] = [];
        const { payload } = await channels({
            'PUT /channels/c-imported': true,
            'POST /channelgroups/_bulkUpdate': (request: EngineRequest) => { groups.push(request); return true; },
        });
        await chooseFile('Import Group', `<channelGroup version="4.6.0">
                  <id>g-imported</id>
                  <name>Imported Group</name>
                  <revision>1</revision>
                  <description>Swing export</description>
                  <channels>
                    <channel version="4.6.0">
                      <id>c-imported</id>
                      <name>Imported Channel</name>
                      <revision>1</revision>
                    </channel>
                  </channels>
                </channelGroup>`, 'imported-group.xml');
        await shown('Imported 1 group(s) from imported-group.xml');
        const channel = payload('PUT', 'channels/c-imported');
        expect(channel).toContain('<id>c-imported</id>');
        expect(channel).toContain('<name>Imported Channel</name>');
        expect(groups).toHaveLength(1);
        const group = (await readParts(groups[0])).channelGroups.set.channelGroup;
        expect(group).toContainEqual(expect.objectContaining({
            id: 'g-imported', channels: { channel: [{ id: 'c-imported' }] },
        }));
    });

    test('channel import reports a dependency-save failure but still imports like Swing', async () => {
        const { store } = await channels({
            'PUT /server/channelDependencies': { __status: 500, body: { error: 'dependency write failed' } },
        });
        await chooseFile('Import Channel', `<channel version="4.6.0">
            <id>dependency-failure</id><name>Dependency Failure</name><revision>1</revision>
            ${fixtureXml('sourceConnector', makeChannel('dependency-failure').sourceConnector)}
            <exportData><dependencyIds><string>upstream</string></dependencyIds></exportData>
        </channel>`, 'dependency-failure.xml');
        const error = await modal('Error');
        expect(error.textContent).toContain('dependency write failed');
        await click('OK', error);
        await route(/\/channels\/dependency-failure\/edit/);
        await screen.findByDisplayValue('Dependency Failure');
        const draft = store.getState('editingChannel');
        expect(draft.id).toBe('dependency-failure');
        expect(draft.exportData).not.toHaveProperty('dependencyIds');
    });

    test('channel import preserves dependency links and remaps server-specific resource ids by name', async () => {
        let graph = [{ dependentId: 'existing-dependent', dependencyId: 'existing-prerequisite' }];
        const { payload } = await channels({
            'POST /channels': true,
            'GET /server/channelDependencies': () => ({ set: { channelDependency: graph } }),
            'PUT /server/channelDependencies': (req: any) => { graph = req.postDataJSON().set.channelDependency; return ''; },
            'GET /server/resources': { list: { directoryResourceProperties: [
                { id: 'resource-new', name: 'Shared Resource', type: 'Directory' },
                { id: 'resource-also', name: 'Shared Resource', type: 'Directory' },
                { id: 'resource-existing', name: '1.00', type: 'Directory' },
                { id: 'pinned', type: 'Directory' }
            ] } }
        });
        const channel = makeChannel('imported-channel');
        channel.name = 'Imported Dependency Channel';
        const resources = (...pairs: [string, string | null][]) => ({
            '@class': 'linked-hash-map', entry: pairs.map(([id, name]) => name === null ? { string: id, null: null } : { string: [id, name] })
        });
        channel.properties.resourceIds = resources(['resource-old', 'Shared Resource'], ['unavailable', 'Other Resource']);
        channel.sourceConnector.properties.sourceConnectorProperties.resourceIds = resources(['resource-existing', null]);
        channel.destinationConnectors.connector[0].properties.destinationConnectorProperties.resourceIds = resources(
            ['destination-resource-old', 'Shared Resource'], ['resource-new', 'Old Label'], ['pinned', 'Shared Resource']);
        channel.exportData = { dependentIds: { string: 'downstream' }, dependencyIds: { string: 'upstream' } };
        await chooseFile('Import Channel', fixtureXml('channel', channel), 'dependency-channel.xml');

        await screen.findByDisplayValue(channel.name);
        expect(JSON.parse(payload('PUT', 'server/channelDependencies'))).toEqual({
            set: { channelDependency: [
                { dependentId: 'existing-dependent', dependencyId: 'existing-prerequisite' },
                { dependentId: 'downstream', dependencyId: 'imported-channel' },
                { dependentId: 'imported-channel', dependencyId: 'upstream' }
            ] }
        });
        await route(/\/channels\/imported-channel\/edit/);
        await click('Save Changes');
        const channelBody = payload('POST', 'channels');
        for (const id of ['resource-new', 'resource-also']) {
            expect(channelBody.split(`<string>${id}</string><string>Shared Resource</string>`)).toHaveLength(3);
        }
        expect(channelBody).toContain('<string>unavailable</string><string>Other Resource</string>');
        expect(channelBody).toContain('<string>resource-existing</string><string>1.00</string>');
        expect(channelBody).toContain('<string>pinned</string><null/>');
        expect(channelBody).not.toContain('resource-old');
        expect(channelBody).not.toContain('destination-resource-old');
        expect(channelBody).not.toContain('<dependentIds>');
        expect(channelBody).not.toContain('<dependencyIds>');
    });

    test('JSON channel bundles import libraries and templates in one bulk request', async () => {
        const { mutations, parts } = await channels();
        await chooseFile('Import Channel', JSON.stringify({
                id: 'json-channel', name: 'JSON Channel', revision: 3,
                sourceConnector: makeChannel('json-channel').sourceConnector,
                exportData: { codeTemplateLibraries: { codeTemplateLibrary: [{
                    '@version': '4.6.0', id: 'json-library', name: 'JSON Library', revision: 7,
                    codeTemplates: { codeTemplate: [{
                        '@version': '4.6.0', id: 'json-template', name: 'JSON Template', revision: 9,
                        properties: { '@version': '4.6.0', type: 'FUNCTION', code: 'return true;' }
                    }] }
                }] } }
            }), 'bundled-channel.json');

        const dialog = await modal('Import Channel');
        await click('Yes', dialog);
        await route(/\/channels\/json-channel\/edit/);
        await screen.findByDisplayValue('JSON Channel');
        const body = await parts();
        expect(body.libraries).toBeDefined();
        expect(body.updatedCodeTemplates.list.codeTemplate).toEqual([
            expect.objectContaining({ id: 'json-template', revision: 0 }),
        ]);
        expect(mutations()).not.toContain('PUT /api/codeTemplateLibraries');
    });

    test('XML channel bundles merge an existing library association in one bulk request like Swing', async () => {
        const { parts } = await channels();
        await chooseFile('Import Channel', `<channel version="4.6.0">
                <id>xml-library-channel</id><name>XML Library Channel</name><revision>1</revision>
                ${fixtureXml('sourceConnector', makeChannel('xml-library-channel').sourceConnector)}
                <exportData><codeTemplateLibraries><codeTemplateLibrary version="4.6.0">
                    <id>lib-1</id><name>Demo Library</name><revision>1</revision>
                    <codeTemplates><codeTemplate version="4.6.0"><id>tpl-1</id></codeTemplate></codeTemplates>
                    <includeNewChannels>false</includeNewChannels><enabledChannelIds/><disabledChannelIds/>
                </codeTemplateLibrary></codeTemplateLibraries></exportData>
            </channel>`, 'library-channel.xml');

        const dialog = await modal('Import Channel');
        await click('Yes', dialog);
        await click('Overwrite', await modal('Import Library Conflict'));
        await route(/\/channels\/xml-library-channel\/edit/);
        await screen.findByDisplayValue('XML Library Channel');
        const body = await parts();
        expect(body.libraries.list.codeTemplateLibrary).toContainEqual(expect.objectContaining({
            id: 'lib-1', enabledChannelIds: { string: ['xml-library-channel'] },
        }));
        expect(body.updatedCodeTemplates).toEqual({ list: { codeTemplate: [] } });
    });

    test('Deploy Channel moves to the dashboard on success', async () => {
        const { payload } = await channels({ 'POST /channels/_deploy': '' });
        await press(await shown('Demo Stopped'));
        await click('Deploy Channel');
        await route(/\/dashboard/);
        await shown('Dashboard Tasks');
        await shown('Demo Started');
        expect(JSON.parse(payload('POST', 'channels/_deploy')).set.string).toEqual(['c-stopped']);
    });

    test('Deploy Channel can include an enabled prerequisite through Swing\'s deploy dependency path', async () => {
        const { payload } = await channels({
            'GET /server/channelDependencies': { set: { channelDependency: [
                { dependentId: 'c-stopped', dependencyId: 'c-started' }
            ] } },
            'POST /channels/_deploy': ''
        });
        await press(await shown('Demo Stopped'));
        await click('Deploy Channel');

        const dialog = await modal('Channel dependencies');
        await shown('Demo Started', dialog);
        await click('Include and deploy', dialog);
        await route(/\/dashboard/);
        await shown('Dashboard Tasks');
        await shown('Demo Started');
        const ids = JSON.parse(payload('POST', 'channels/_deploy')).set.string.sort();
        expect(ids).toEqual(['c-started', 'c-stopped']);
    });

    test('a deploy failure shows the error detail modal and stays on Channels', async () => {
        await channels({
            'POST /channels/_deploy?returnErrors=true': { __status: 500, body: { error: 'compile failed' } },
        });
        await press(await shown('Demo Stopped'));
        await click('Deploy Channel');

        await shown('Channel Deployment Failed');
        await route(/\/channels/);
    });

});
