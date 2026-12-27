// @vitest-environment jsdom
import { expect, test } from 'vitest';
import { fireEvent, isInaccessible, screen, waitFor, within } from '@testing-library/react';
import { makeChannel } from '../../e2e/connector-fixtures.js';
import type { EngineRequest } from '../engine.js';
import { mountApp } from './app.jsx';
import { press } from './editor-controls.js';
import { readParts } from './import-file.js';

const dialog = (name: string) => screen.findByRole('dialog', { name });

async function click(name: string | RegExp, root = document.body) {
    const [target] = await within(root).findAllByRole('button', { name });
    await press(target);
}

async function graphTab(root = document.body) {
    const tab = await within(root).findByRole('tab', { name: 'Deploy/Start Dependencies' });
    fireEvent.mouseDown(tab, { button: 0 });
    await press(tab);
    expect(tab.getAttribute('aria-selected')).toBe('true');
}

for (const accept of [false, true]) for (const change of ['addition', 'removal']) {
    test(`classic dependency reopening reflects an external ${change} after ${accept ? 'OK' : 'Cancel'}`, async () => {
        const edge = { dependentId: 'refresh', dependencyId: 'root' };
        let graph = change === 'removal' ? [edge] : [];
        await mountApp('/channels/refresh/edit', { fixtures: {
            'GET /channels/refresh': { channel: makeChannel('refresh') },
            'GET /channels/idsAndNames': { map: { entry: [{ string: ['root', 'External prerequisite'] }] } },
            'GET /server/channelDependencies': () => ({ set: { channelDependency: graph } }),
        } });
        await click('Set Dependencies');
        const initial = await dialog('Channel Dependencies');
        await click(accept ? 'OK' : 'Cancel', initial);
        await waitFor(() => expect(initial.isConnected).toBe(false));
        graph = change === 'addition' ? [edge] : [];
        await click('Set Dependencies');
        const reopened = await dialog('Channel Dependencies');
        await graphTab(reopened);
        if (change === 'addition') expect(isInaccessible(await within(reopened).findByText('External prerequisite'))).toBe(false);
        else expect(within(reopened).queryByText('External prerequisite')).toBeNull();
    });
}

const shared = { '@version': '4.6.0', id: 'shared', name: 'Shared', revision: 1, includeNewChannels: false, codeTemplates: '' };

async function saveMembership(surface: string, fixtures: Record<string, unknown>, rename = false) {
    await mountApp('/channels/deps/' + (surface === 'classic' ? 'edit' : 'guided'), { fixtures: {
        'GET /channels/deps': { channel: makeChannel('deps') },
        'PUT /channels/deps': true,
        ...fixtures,
    } });
    const classic = surface === 'classic';
    if (rename && !classic) fireEvent.change(await screen.findByDisplayValue('RT deps'), { target: { value: 'Changed channel' } });
    await click(classic ? 'Set Dependencies' : 'Dependencies');
    const root = classic ? await dialog('Channel Dependencies') : document.body;
    const [box] = await within(root).findAllByRole<HTMLInputElement>('checkbox');
    expect(box.checked).toBe(false);
    await press(box);
    if (classic) {
        await click('OK', root);
        await click('OK', await dialog('Save Code Template Libraries'));
    } else await click('Save Changes');
}

async function conflictDuringSave(surface: string) {
    const libraries = [shared];
    const writes: EngineRequest[] = [];
    await saveMembership(surface, {
        'GET /codeTemplateLibraries': () => ({ list: { codeTemplateLibrary: libraries } }),
        'POST /codeTemplateLibraries/_bulkUpdate': (request: EngineRequest) => {
            writes.push(request);
            return { result: { overrideNeeded: writes.length === 1, librariesSuccess: writes.length > 1 } };
        },
    });
    const conflict = await dialog('Code Template Libraries Modified');
    libraries.push({ ...shared, id: 'new', name: 'Added during prompt' });
    return { writes, conflict };
}

test('F02: wizard overwrites a library conflict like Swing', async () => {
    const { writes, conflict } = await conflictDuringSave('wizard');
    expect(isInaccessible(conflict)).toBe(false);
    await click('Overwrite', conflict);
    expect(isInaccessible(await screen.findByText('Channel “RT deps” saved.', { selector: '.toast-msg' }))).toBe(false);
    await screen.findByText('Demo Started');
    expect(writes.map(r => new URL(r.url()).searchParams.get('override'))).toEqual(['false', 'true']);
    const [original, retry] = await Promise.all(writes.map(readParts));
    expect(original.libraries.list.codeTemplateLibrary).toEqual([expect.objectContaining({ id: 'shared' })]);
    expect(retry.libraries.list.codeTemplateLibrary).toEqual(expect.arrayContaining([
        expect.objectContaining({ id: 'new', name: 'Added during prompt' }),
    ]));
});

for (const surface of ['classic', 'wizard']) {
    test(`F02: ${surface} merges memberships into current guarded libraries`, async () => {
        let reads = 0;
        const writes: EngineRequest[] = [];
        await saveMembership(surface, {
            'GET /codeTemplateLibraries': () => ({ list: { codeTemplateLibrary: ++reads === 1 ? [shared] : [
                { ...shared, name: 'Renamed in Swing', revision: 8, enabledChannelIds: { string: ['other'] } },
                { ...shared, id: 'new-library', name: 'Concurrent addition' },
            ] } }),
            'POST /codeTemplateLibraries/_bulkUpdate': (request: EngineRequest) => {
                writes.push(request);
                return { codeTemplateLibrarySaveResult: { librariesSuccess: true, overrideNeeded: false } };
            },
        }, true);
        await expect.poll(() => writes.length).toBe(1);
        if (surface === 'wizard') await screen.findByText('Demo Started');
        expect(reads).toBe(2);
        expect(new URL(writes[0].url()).searchParams.get('override')).toBe('false');
        const { libraries } = await readParts(writes[0]);
        expect(libraries.list.codeTemplateLibrary).toEqual(expect.arrayContaining([
            expect.objectContaining({ id: 'shared', name: 'Renamed in Swing', revision: 8, enabledChannelIds: { string: ['other', 'deps'] } }),
            expect.objectContaining({ id: 'new-library' }),
        ]));
    });

    test(`F02: ${surface} cancels a library conflict like Swing`, async () => {
        const { writes, conflict } = await conflictDuringSave(surface);
        await click('Cancel', conflict);
        if (surface === 'classic') await dialog('Channel Dependencies');
        else await screen.findByRole('button', { name: 'Save Changes' });
        expect(writes).toHaveLength(1);
        expect(new URL(writes[0].url()).searchParams.get('override')).toBe('false');
        expect((await readParts(writes[0])).libraries.list.codeTemplateLibrary).toEqual([
            expect.objectContaining({ id: 'shared', enabledChannelIds: { string: ['deps'] } }),
        ]);
    });
}

test.each(['classic', 'wizard'])('F02: %s saves the core graph without Web Support and preserves fresh Swing edges', async surface => {
    let reads = 0, writes = 0;
    let graph = [{ dependentId: 'other', dependencyId: 'root' }];
    await mountApp(surface === 'classic' ? '/channels/deps/edit' : '/channels/deps/guided', { fixtures: {
        'GET /channels/deps': { channel: makeChannel('deps') },
        'GET /channels/idsAndNames': { map: { entry: [{ string: ['root', 'Prerequisite'] }] } },
        'GET /extensions/websupport/webplugins': { __status: 404 },
        'GET /server/channelDependencies': () => ({ set: { channelDependency: ++reads === 1 ? [] : graph } }),
        'PUT /server/channelDependencies': (req: EngineRequest) => {
            writes++;
            graph = req.postDataJSON().set.channelDependency;
            return '';
        },
        'PUT /channels/deps': true,
    } });
    if (surface === 'classic') {
        await click('Set Dependencies');
        const dependencies = await dialog('Channel Dependencies');
        await graphTab(dependencies);
        await click('Add', dependencies);
        const add = await dialog('Add Dependency');
        const box = await within(add).findByRole<HTMLInputElement>('checkbox', { name: 'Prerequisite' });
        await press(box);
        expect(box.checked).toBe(true);
        await click('OK', add);
        await click('OK', dependencies);
        await click('OK', await dialog('Save Dependencies'));
        await waitFor(() => expect(dependencies.isConnected).toBe(false));
    } else {
        await click('Dependencies');
        await graphTab();
        await click('Add channel');
        const modal = await screen.findByRole('dialog');
        await press(await within(modal).findByRole('checkbox', { name: 'Prerequisite' }));
        await click(/^Add/, modal);
        await click('Save Changes');
        expect(isInaccessible(await screen.findByText('Channel “RT deps” saved.', { selector: '.toast-msg' }))).toBe(false);
        await screen.findByText('Demo Started');
    }
    expect(writes).toBe(1);
    expect(graph).toEqual([
        { dependentId: 'other', dependencyId: 'root' },
        { dependentId: 'deps', dependencyId: 'root' },
    ]);
    expect(reads).toBeGreaterThanOrEqual(3);
});
