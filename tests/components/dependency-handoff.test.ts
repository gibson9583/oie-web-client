// @vitest-environment jsdom
import { expect, test } from 'vitest';
import { fireEvent, isInaccessible, screen, waitFor, within } from '@testing-library/react';
import { makeChannel } from '../../e2e/connector-fixtures.js';
import type { EngineRequest } from '../engine.js';
import { mountApp } from './app.jsx';
import { press } from './editor-controls.js';
import { readParts } from './import-file.js';

const dialog = (name: string) => screen.findByRole('dialog', { name });
const closeProtected = () => !window.dispatchEvent(new Event('beforeunload', { cancelable: true }));

async function button(name: string | RegExp, root = document.body) {
    const [target] = await within(root).findAllByRole('button', { name });
    await press(target);
}

async function tab(name: string, root = document.body) {
    const target = await within(root).findByRole('tab', { name });
    fireEvent.mouseDown(target, { button: 0 });
    await press(target);
}

async function checkbox(checked: boolean, root = document.body) {
    const [box] = await within(root).findAllByRole<HTMLInputElement>('checkbox');
    expect(box.checked).toBe(checked);
    expect(box.matches(':disabled, [aria-disabled=true]')).toBe(false);
    return box;
}

async function classicDialog() {
    await button('Classic editor');
    await button('Set Dependencies');
    return dialog('Channel Dependencies');
}

async function saved(name: string) {
    expect(isInaccessible(await screen.findByText('Saved ' + name, { selector: '.toast-msg' }))).toBe(false);
}

for (const surface of ['wizard', 'classic']) {
    for (const initial of [false, true]) {
        for (const concurrent of [false, true]) {
            test(`${surface}: ${initial ? 'enable' : 'disable'} after ${concurrent ? 'externally fulfilled' : 'ordinary'} library refresh`, async () => {
                let channel = makeChannel('refresh-library');
                let enabled = initial, reads = 0;
                const writes: string[][] = [];
                await mountApp('/channels/refresh-library/guided', { fixtures: {
                    'GET /channels/refresh-library': () => ({ channel }),
                    'PUT /channels/refresh-library': (req: EngineRequest) => { channel = req.postDataJSON().channel; return true; },
                    'GET /codeTemplateLibraries': () => ({ list: { codeTemplateLibrary: [{
                        '@version': '4.6.0', id: 'shared', name: 'Shared Library', revision: ++reads,
                        includeNewChannels: false, codeTemplates: null,
                        enabledChannelIds: { string: enabled ? ['other-channel', channel.id] : ['other-channel'] },
                        disabledChannelIds: enabled ? null : { string: [channel.id] },
                    }] } }),
                    'POST /codeTemplateLibraries/_bulkUpdate': async (request: EngineRequest) => {
                        const { libraries } = await readParts(request);
                        const ids = libraries.list.codeTemplateLibrary[0].enabledChannelIds.string;
                        writes.push(ids);
                        enabled = ids.includes(channel.id);
                        return { result: { overrideNeeded: false, librariesSuccess: true } };
                    },
                } });
                await button('Dependencies');
                fireEvent.click(await checkbox(initial));
                if (concurrent) enabled = !initial;
                const previousReads = reads;
                if (surface === 'wizard') {
                    await button('Basics');
                    await button('Dependencies');
                    await expect.poll(() => reads).toBeGreaterThan(previousReads);
                    fireEvent.click(await checkbox(!initial));
                    await button('Save Changes');
                    await waitFor(() => expect(location.pathname).toBe('/channels'));
                    await screen.findByText('Demo Started');
                } else {
                    const dependencies = await classicDialog();
                    fireEvent.click(await checkbox(!initial, dependencies));
                    await button('OK', dependencies);
                    if (concurrent) await button('OK', await dialog('Save Code Template Libraries'));
                    await waitFor(() => expect(dependencies.isConnected).toBe(false));
                    await button('Save Changes');
                    await saved(channel.name);
                }
                expect(enabled).toBe(initial);
                expect(writes).toHaveLength(concurrent ? 1 : 0);
                for (const ids of writes) expect(ids).toContain('other-channel');
            });
        }
    }
}

async function openWizard(id: string) {
    let channel = makeChannel(id);
    let graph: { dependentId: string; dependencyId: string }[] = [];
    const writes: string[] = [];
    await mountApp('/channels/' + id + '/guided', { fixtures: {
        ['GET /channels/' + id]: () => ({ channel }),
        'GET /channels/idsAndNames': { map: { entry: [{ string: ['root', 'Prerequisite'] }] } },
        'GET /server/resources': { list: { directoryResourceProperties: [{ id: 'shared-resource', name: 'Shared Resource', type: 'Directory' }] } },
        ['PUT /channels/' + id]: (req: EngineRequest) => { channel = req.postDataJSON().channel; writes.push('channel'); return true; },
        'POST /codeTemplateLibraries/_bulkUpdate': () => { writes.push('library'); return { result: { librariesSuccess: true, overrideNeeded: false } }; },
        'GET /server/channelDependencies': () => ({ set: { channelDependency: graph } }),
        'PUT /server/channelDependencies': (req: EngineRequest) => {
            writes.push('graph');
            graph = req.postDataJSON().set.channelDependency;
            return '';
        },
    } });
    await button('Dependencies');
    return { writes, get channel() { return channel; }, get graph() { return graph; } };
}

async function addPrerequisite(name = 'Prerequisite') {
    await tab('Deploy/Start Dependencies');
    await button('Add channel');
    const modal = await screen.findByRole('dialog');
    await press(await within(modal).findByRole('checkbox', { name }));
    await button(/^Add/, modal);
}

async function removePrerequisite(dependencies: HTMLElement) {
    await tab('Deploy/Start Dependencies', dependencies);
    fireEvent.click(await within(dependencies).findByText('Prerequisite'));
    await button('Remove', dependencies);
}

test('dependency refresh carries local intent and external changes through a cancelled classic dialog', async () => {
    let channel = makeChannel('refresh-intent');
    let graph: { dependentId: string; dependencyId: string }[] = [];
    let graphWrites = 0;
    await mountApp('/channels/refresh-intent/guided', { fixtures: {
        'GET /channels/refresh-intent': () => ({ channel }),
        'PUT /channels/refresh-intent': (req: EngineRequest) => { channel = req.postDataJSON().channel; return true; },
        'GET /channels/idsAndNames': { map: { entry: [{ string: ['local', 'Local prerequisite'] }, { string: ['external', 'External prerequisite'] }] } },
        'GET /server/channelDependencies': () => ({ set: { channelDependency: graph } }),
        'PUT /server/channelDependencies': (req: EngineRequest) => { graphWrites++; graph = req.postDataJSON().set.channelDependency; return ''; },
    } });
    await button('Dependencies');
    await addPrerequisite('Local prerequisite');
    graph = [{ dependentId: 'refresh-intent', dependencyId: 'external' }];
    const dependencies = await classicDialog();
    await tab('Deploy/Start Dependencies', dependencies);
    const local = await within(dependencies).findByText('Local prerequisite');
    expect(isInaccessible(local)).toBe(false);
    expect(isInaccessible(await within(dependencies).findByText('External prerequisite'))).toBe(false);
    await press(local);
    await button('Remove', dependencies);
    await button('Cancel', dependencies);
    await button('Open in Wizard');
    await button('Dependencies');
    await tab('Deploy/Start Dependencies');
    expect(isInaccessible(await screen.findByText('Local prerequisite'))).toBe(false);
    expect(isInaccessible(await screen.findByText('External prerequisite'))).toBe(false);
    expect(graphWrites).toBe(0);
    await button('Save Changes');
    await screen.findByText('Demo Started');
    expect(location.pathname).toBe('/channels');
    expect(graphWrites).toBe(1);
    expect(graph).toEqual([
        { dependentId: 'refresh-intent', dependencyId: 'external' },
        { dependentId: 'refresh-intent', dependencyId: 'local' },
    ]);
});

for (const kind of ['resource', 'graph', 'library']) {
    test(`F09: ${kind}-only edits stay dirty through both editor switches`, async () => {
        const state = await openWizard('pending');
        if (kind === 'resource') {
            await tab('Library Resources');
            fireEvent.click(await checkbox(false));
        } else if (kind === 'graph') await addPrerequisite();
        else fireEvent.click(await checkbox(false));
        await screen.findByRole('button', { name: 'Save Changes' });
        await screen.findByRole('button', { name: 'Save & Deploy' });
        expect(closeProtected()).toBe(true);
        await button('Back to Channels');
        await button('Cancel', await dialog('Unsaved channel'));
        const dependencies = await classicDialog();
        if (kind === 'graph') {
            await tab('Deploy/Start Dependencies', dependencies);
            expect(isInaccessible(await within(dependencies).findByText('Prerequisite'))).toBe(false);
        } else if (kind === 'library') {
            fireEvent.click(await checkbox(true, dependencies));
            await checkbox(false, dependencies);
        }
        await button('Cancel', dependencies);
        await button('Open in Wizard');
        await button('Dependencies');
        if (kind === 'library') await checkbox(true);
        expect(closeProtected()).toBe(true);
        await button('Classic editor');
        await button('Save Changes');
        await saved(state.channel.name);
        expect(state.writes).toEqual(kind === 'resource' ? ['channel'] : ['channel', kind]);
        if (kind === 'resource') expect(JSON.stringify(state.channel.properties.resourceIds)).toContain('shared-resource');
        else if (kind === 'graph') expect(state.graph).toEqual([{ dependentId: 'pending', dependencyId: 'root' }]);
        expect(closeProtected()).toBe(false);
    });
}

for (const kind of ['library', 'graph']) {
    test(`F09: accepting a reverted ${kind} selection clears pending wizard changes`, async () => {
        const { writes } = await openWizard('revert');
        if (kind === 'library') fireEvent.click(await checkbox(false));
        else await addPrerequisite();
        const dependencies = await classicDialog();
        if (kind === 'library') fireEvent.click(await checkbox(true, dependencies));
        else await removePrerequisite(dependencies);
        await button('OK', dependencies);
        await waitFor(() => expect(dependencies.isConnected).toBe(false));
        expect(writes).toEqual([]);
        const name = document.querySelector<HTMLInputElement>('.view-body input')!;
        expect(isInaccessible(name)).toBe(false);
        expect(name.closest(':disabled, [readonly], [inert]')).toBeNull();
        fireEvent.change(name, { target: { value: 'Keep the channel edit' } });
        await button('Save Changes');
        await saved('Keep the channel edit');
        expect(writes).toEqual(['channel']);
        await button('Open in Wizard');
        await button('Dependencies');
        if (kind === 'library') await checkbox(false);
        else {
            await tab('Deploy/Start Dependencies');
            expect(screen.queryByText('Prerequisite')).toBeNull();
        }
    });
}

test('F09: cancel confirmation before accepting a reversion preserves wizard intents', async () => {
    const state = await openWizard('mixed');
    fireEvent.click(await checkbox(false));
    await addPrerequisite();
    const dependencies = await classicDialog();
    await removePrerequisite(dependencies);
    await button('OK', dependencies);
    await button('Cancel', await dialog('Save Code Template Libraries'));
    await button('Cancel', dependencies);
    expect(state.writes).toEqual([]);
    await button('Save Changes');
    await saved('RT mixed');
    expect(state.writes).toEqual(['channel', 'library', 'graph']);
    expect(state.graph).toEqual([{ dependentId: 'mixed', dependencyId: 'root' }]);
});
