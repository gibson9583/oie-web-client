// @vitest-environment jsdom
import { expect, test } from 'vitest';
import { act, fireEvent, isInaccessible, screen, waitFor, within } from '@testing-library/react';
import { actions, fixtures, panels, serverConfiguration } from '../../e2e/settings-save-fixtures.js';
import { mountApp } from './app.jsx';
import { press } from './editor-controls.js';
import { gate } from '../extract/gate.js';
import { chooseFile } from './import-file.js';
import { pendingPicker, pendingRead } from './pending-file.js';
import type { EngineRequest } from '../engine.js';

async function openPanel(tab: string, overrides: Record<string, unknown> = {}) {
    const app = await mountApp('/settings?tab=' + encodeURIComponent(tab), {
        fixtures: { ...fixtures, ...overrides },
        plugins: tab === 'Resources' ? [{ id: 'directoryresource', entry: '/plugins/directoryresource/web/plugin.js' }] : [],
    });
    const section = await screen.findByRole('tab', { name: tab });
    await waitFor(() => {
        expect(section.getAttribute('data-state')).toBe('active');
        expect(document.querySelector('.tab-body .loading-block')).toBeNull();
        // The task pane replaces its disabled buttons after the tab body renders.
        if (tab === 'Tags' || tab === 'Resources') {
            expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Save' }).disabled).toBe(false);
        }
    });
    return app;
}

async function settings(tab: string, button: string, method: string, path: string, expired: boolean) {
    const pending = gate();
    const writes: EngineRequest[] = [];
    let taskReads = 0;
    const app = await openPanel(tab, {
        'GET /databaseTasks': () => {
            taskReads++;
            return { map: { entry: [{ string: 'task-1', databaseTask: {
                id: 'task-1', name: 'Compact tables', description: '', status: button === 'Cancel Task' ? 'RUNNING' : 'IDLE',
            } }] } };
        },
        [method + ' ' + path]: async (request: EngineRequest) => {
            writes.push(request);
            await pending.hold();
            return expired ? '' : { __status: 503, body: 'Synthetic action failure' };
        },
    });
    if (tab === 'Administrator') {
        await waitFor(() => expect(screen.getByText('Server Default').closest('select')?.disabled).toBe(false));
    }
    return async (failure = 'Synthetic action failure') => {
        await pending.started;
        expect(writes).toHaveLength(1);
        if (expired) await app.expire();
        await act(async () => { pending.release(); });
        if (expired) {
            expect(document.querySelector('[role=dialog], .toast-msg')).toBeNull();
            expect(screen.getByRole('button', { name: 'Sign in' })).toBeTruthy();
            expect(location.pathname).toBe('/');
            if (tab === 'Database Tasks') expect(taskReads).toBe(1);
        } else {
            const error = await screen.findByRole('dialog', { name: 'Error' });
            expect(error.textContent).toContain(failure);
            if (button === 'Save') {
                fireEvent.click(within(error).getAllByRole('button', { name: 'Close' }).at(-1)!);
                expect(document.querySelector<HTMLElement>('.content-row')?.inert).toBe(false);
                expect((await screen.findByRole('button', { name: button }) as HTMLButtonElement).disabled).toBe(false);
            }
        }
        expect(writes).toHaveLength(1);
        expect(app.requests.filter(r => r.method !== 'GET').map(r => r.method + ' ' + r.path))
            .toEqual([method + ' /api' + path]);
        return writes[0];
    };
}

for (const panel of panels) {
    for (const expired of [false, true]) {
        test(`${panel.tab} save ${expired ? 'discards completion after expiry' : 'still reports a current-session failure'}`, async () => {
            const complete = await settings(panel.tab, 'Save', 'PUT', panel.path, expired);
            fireEvent.click(await screen.findByRole('button', { name: 'Save' }));
            const write = await complete(panel.failure);
            if (panel.tab === 'Server') expect(write.postDataJSON()).toMatchObject(fixtures['GET /server/settings']);
            if (panel.tab === 'Administrator') expect(write.postData()).toBe('<null/>');
            if (panel.tab === 'Tags') {
                expect(write.postDataJSON()).toEqual({ set: { channelTag: [
                    { id: 'tag-1', name: 'Original tag', channelIds: '' },
                ] } });
            }
            if (panel.tab === 'Resources') expect(write.postDataJSON()).toEqual(fixtures['GET /server/resources']);
            if (panel.tab === 'Configuration Map') expect(write.postDataJSON()).toEqual(fixtures['GET /server/configurationMap']);
        });
    }
}

for (const action of actions) {
    for (const expired of [false, true]) {
        if (action.button === 'Restore Config' && !expired) continue;
        test(`${action.button} ${expired ? 'discards completion after expiry' : 'reports a current-session failure'}`, async () => {
            const complete = await settings(action.tab, action.button, action.method, action.path, expired);
            if (action.select) fireEvent.click(await screen.findByRole('cell', { name: action.select }));
            fireEvent.click(await screen.findByRole('button', { name: action.button }));
            if (action.button === 'Restore Config') {
                const file = new File([serverConfiguration], 'settings.xml', { type: 'application/xml' });
                fireEvent.change(document.querySelector('input[type=file]')!, { target: { files: [file] } });
            }
            if (action.confirm) {
                const dialog = await screen.findByRole('dialog', { name: action.confirm });
                fireEvent.click(within(dialog).getByRole('button', { name: action.accept }));
            }
            const write = await complete();
            if (action.button === 'Restore Config') {
                expect(write.postData()).toBe(serverConfiguration);
                expect(Object.fromEntries(new URL(write.url()).searchParams)).toEqual({ deploy: 'true', overwriteConfigMap: 'false' });
            } else if (action.button === 'Send Test Email') {
                expect(write.postDataJSON()).toEqual({ properties: { property: [
                    { '@name': 'port', $: '' }, { '@name': 'encryption', $: 'none' }, { '@name': 'host', $: '' },
                    { '@name': 'timeout', $: '' }, { '@name': 'authentication', $: 'false' }, { '@name': 'username', $: '' },
                    { '@name': 'password', $: '' }, { '@name': 'toAddress', $: '' }, { '@name': 'fromAddress', $: '' },
                ] } });
            } else expect(write.postData()).toBeNull();
        });
    }
}

const dirty = () => !window.dispatchEvent(new Event('beforeunload', { cancelable: true }));
const dialog = (name: string) => screen.findByRole('dialog', { name });

async function click(name: string, root = document.body) {
    const button = (await within(root).findAllByRole('button', { name })).at(-1)!;
    await press(button);
}

test('Administrator can save local preferences while the background color is loading', async () => {
    const pending = gate();
    const { requests } = await openPanel('Administrator', {
        'GET /users/1/preferences/backgroundColor': async () => {
            await pending.hold();
            return '<awt-color><red>255</red><green>136</green><blue>0</blue><alpha>255</alpha></awt-color>';
        },
        'PUT /users/1/preferences/backgroundColor': '',
    });
    await pending.started;
    const color = document.querySelector<HTMLOptionElement>('option[value="custom"]')!.closest('select')!;
    const font = document.querySelector<HTMLOptionElement>('option[value="plexmono"]')!.closest('select')!;
    expect(color.disabled).toBe(true);
    expect(font.disabled).toBe(false);
    fireEvent.change(font, { target: { value: 'plexmono' } });
    await click('Save');
    expect(document.documentElement.dataset.fontMono).toBe('plexmono');
    expect(dirty()).toBe(false);
    expect(requests.filter(r => r.method === 'PUT')).toEqual([]);
    expect(font.disabled).toBe(false);
    fireEvent.change(font, { target: { value: 'b612mono' } });
    await act(async () => { pending.release(); });
    await waitFor(() => expect(color.value).toBe('custom'));
    expect(document.querySelector<HTMLInputElement>('input[type=color]')?.value).toBe('#ff8800');
    expect(font.value).toBe('b612mono');
    expect(dirty()).toBe(true);
    expect(requests.filter(r => r.method === 'PUT')).toEqual([]);
});

for (const panel of panels.filter(panel => panel.tab === 'Tags' || panel.tab === 'Resources')) {
    test(`${panel.tab} post-save refresh stops silently after expiry`, async () => {
        const pending = gate();
        let saved = false;
        const { expire, requests } = await openPanel(panel.tab, {
            ['PUT ' + panel.path]: () => { saved = true; return ''; },
            ['GET ' + panel.path]: async () => {
                if (!saved) return fixtures[('GET ' + panel.path) as keyof typeof fixtures];
                await pending.hold();
                return { __status: 503, body: 'Late refresh failure' };
            },
        });
        await click('Save');
        await pending.started;
        await expire();
        await act(async () => { pending.release(); });
        expect(screen.queryByRole('dialog')).toBeNull();
        expect(screen.getByRole('button', { name: 'Sign in' })).toBeTruthy();
        expect(location.pathname).toBe('/');
        expect(requests.filter(r => r.path === '/api' + panel.path).map(r => r.method)).toEqual(['GET', 'PUT', 'GET']);
    });
}

async function importMap() {
    await click('Import Map');
    const file = new File(['key=imported value\n'], 'settings.properties', { type: 'text/plain' });
    fireEvent.change(document.querySelector('input[type=file]')!, { target: { files: [file] } });
}

for (const expired of [false, true]) {
    for (const outcome of ['load', 'error']) {
        test(`Configuration Map file ${outcome} ${expired ? 'is discarded after expiry' : 'completes in the current editor'}`, async () => {
            const { expire } = await openPanel('Configuration Map');
            const complete = pendingRead();
            await importMap();
            if (expired) await expire();
            await complete(outcome);
            if (expired) {
                expect(screen.queryByRole('dialog')).toBeNull();
                expect(screen.getByRole('button', { name: 'Sign in' })).toBeTruthy();
                expect(dirty()).toBe(false);
            } else if (outcome === 'error') {
                expect((await dialog('Error')).textContent).toContain('Import failed:');
                expect(dirty()).toBe(false);
            } else {
                await click('Import', await dialog('Import Configuration Map'));
                expect(isInaccessible(await screen.findByDisplayValue('imported value'))).toBe(false);
                expect(dirty()).toBe(true);
            }
        });
    }
}

test('Configuration Map import confirmation cannot change the draft after expiry', async () => {
    const { expire } = await openPanel('Configuration Map');
    await importMap();
    await dialog('Import Configuration Map');
    await expire();
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.queryByText(/Imported/, { selector: '.toast-msg' })).toBeNull();
    expect(dirty()).toBe(false);
});

for (const [tab, button] of [['Configuration Map', 'Export Map'], ['Server', 'Backup Config']]) {
    test(`${button} picker is discarded after expiry`, async () => {
        const picker = pendingPicker();
        const { expire } = await openPanel(tab, { 'GET /server/configuration': '<serverConfiguration/>' });
        await click(button);
        await picker.started;
        await expire();
        await picker.complete();
        expect(screen.queryByRole('dialog')).toBeNull();
    });
}

test('server restore rejects reserved metadata before confirmation', async () => {
    const { requests } = await openPanel('Server');
    const channels = '<channels><channel><properties><metaDataColumns><metaDataColumn><name>MetaData_Id</name>'
        + '</metaDataColumn></metaDataColumns></properties></channel></channels>';
    await chooseFile('Restore Config', serverConfiguration.replace('</serverConfiguration>', channels + '</serverConfiguration>'), 'settings.xml');
    expect((await dialog('Error')).textContent).toContain('METADATA_ID is a reserved keyword');
    expect(screen.queryByRole('dialog', { name: 'Restore Server Configuration' })).toBeNull();
    expect(requests.filter(r => r.method === 'PUT')).toEqual([]);
});

test('Server restore file read is discarded after expiry', async () => {
    const { expire } = await openPanel('Server');
    const complete = pendingRead();
    await chooseFile('Restore Config', serverConfiguration, 'settings.xml');
    await expire();
    await complete();
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.getByRole('button', { name: 'Sign in' })).toBeTruthy();
});

test('Run Task shows the engine confirmation as plain text and names the task', async () => {
    await openPanel('Database Tasks', { 'GET /databaseTasks': { map: { entry: [{ string: 'addIndex', databaseTask: {
        id: 'addIndex', name: 'Add Metadata Index', description: '', status: 'IDLE',
        confirmationMessage: '<html>This index will only be created on channels that are stopped. Make<br/>sure there is enough disk space on the server running the database.<br/>Are you sure you wish to continue?</html>',
    } }] } } });
    fireEvent.click(await screen.findByRole('cell', { name: 'Add Metadata Index' }));
    await click('Run Task');
    const confirm = await dialog('Run Database Task');
    expect(confirm.querySelector('.modal-body')?.textContent?.replace(/\s+/g, ' ').trim()).toBe(
        'Database task "Add Metadata Index": This index will only be created on channels that are stopped. Make sure there is enough disk space on the server running the database. Are you sure you wish to continue?');
    await click('Cancel', confirm);
});

test('Resources blocks editing after a failed discard until Refresh restores the saved list', async () => {
    const resourceClass = 'com.mirth.connect.plugins.directoryresource.DirectoryResourceProperties';
    const resources = [
        ...fixtures['GET /server/resources'].list[resourceClass],
        { id: 'extra', name: 'Extra', type: 'Directory', pluginPointName: 'Directory Resource', directory: 'extra' },
    ];
    let reads = 0;
    const { requests } = await openPanel('Resources', {
        'GET /server/resources': () => ++reads === 2 ? { __status: 503 } : { list: { [resourceClass]: resources } },
        'PUT /server/resources': '',
    });
    await press(await screen.findByRole('cell', { name: 'Extra' }));
    await click('Remove Resource');
    await click('Remove', await dialog('Remove Resource'));
    await press(await screen.findByRole('cell', { name: 'Default Resource' }));
    const recursion = () => screen.getByRole<HTMLInputElement>('checkbox', { name: 'Include All Subdirectories' });
    expect(recursion().checked).toBe(true);
    await press(recursion());
    await click('Refresh');
    await click('Yes', await dialog('Warning'));
    const error = await dialog('Error');
    expect(error.textContent).toContain('Error loading resources:');
    await click('Close', error);
    expect(dirty()).toBe(false);
    expect(screen.queryByRole('cell', { name: 'Default Resource' })).toBeNull();
    await waitFor(() => {
        expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Save' }).disabled).toBe(true);
        expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Add Resource' }).disabled).toBe(true);
    });
    await click('Refresh');
    await press(await screen.findByRole('cell', { name: 'Default Resource' }));
    expect(recursion().checked).toBe(true);
    expect(reads).toBe(3);
    fireEvent.change(document.querySelector('textarea')!, { target: { value: 'Updated description' } });
    await click('Save');
    const writes = requests.filter(r => r.method === 'PUT');
    expect(writes).toHaveLength(1);
    expect(JSON.parse(String(writes[0].body)).list[resourceClass]).toEqual([
        { ...resources[0], description: 'Updated description' }, resources[1],
    ]);
});

async function reloadResource(overrides: Record<string, unknown>) {
    let reloaded = false;
    const pending = gate();
    await openPanel('Resources', {
        'GET /extensions/directoryresource/resources/Default%20Resource/libraries': () => ({ list: { string: [reloaded ? 'new.jar' : 'old.jar'] } }),
        'POST /server/resources/Default%20Resource/_reload': async () => { await pending.hold(); reloaded = true; return ''; },
        ...overrides,
    });
    fireEvent.click(await screen.findByRole('cell', { name: 'Default Resource' }));
    expect(isInaccessible(await screen.findByText('old.jar'))).toBe(false);
    await click('Reload Resource');
    await click('Yes', await dialog('Select an Option'));
    await pending.started;
    return () => act(async () => { pending.release(); });
}

test('Reload Resource updates loaded libraries even when the resource list read fails', async () => {
    let reads = 0;
    const complete = await reloadResource({
        'GET /server/resources': () => ++reads === 2 ? { __status: 503 } : fixtures['GET /server/resources'],
    });
    await complete();
    const error = await dialog('Error');
    expect(error.textContent).toContain('Error loading resources:');
    await click('Close', error);
    expect(isInaccessible(await screen.findByText('new.jar'))).toBe(false);
    expect(screen.getByRole('row', { name: /Default Resource/ }).className).toMatch(/selected/);
    expect(dirty()).toBe(false);
    expect(reads).toBe(2);
});

test('Reload Resource asks before refreshing over edits made while the POST was pending', async () => {
    let reads = 0;
    const complete = await reloadResource({
        'GET /server/resources': () => { reads++; return fixtures['GET /server/resources']; },
    });
    const recursion = () => screen.getByRole<HTMLInputElement>('checkbox', { name: 'Include All Subdirectories' });
    const description = () => document.querySelector('textarea')!;
    expect(recursion().checked).toBe(true);
    fireEvent.click(recursion());
    expect(description().closest(':disabled, [readonly], [inert]')).toBeNull();
    fireEvent.change(description(), { target: { value: 'Unsaved description' } });
    await complete();
    const warning = await dialog('Warning');
    expect(warning.textContent).toContain('Any unsaved changes will be lost');
    await click('No', warning);
    expect(isInaccessible(await screen.findByText('new.jar'))).toBe(false);
    expect(recursion().checked).toBe(false);
    expect(description().value).toBe('Unsaved description');
    await click('Reload Resource');
    expect((await dialog('Warning')).textContent).toContain('You must save before reloading any resources.');
    expect(reads).toBe(1);
});

for (const choice of ['Remove', 'Cancel']) {
    test(`Reload Resource waits for a pending removal decision: ${choice}`, async () => {
        const resourceClass = 'com.mirth.connect.plugins.directoryresource.DirectoryResourceProperties';
        let resources = [
            ...fixtures['GET /server/resources'].list[resourceClass],
            { id: 'extra', name: 'Extra', type: 'Directory', pluginPointName: 'Directory Resource', directory: 'extra' },
        ];
        const writes: string[][] = [];
        let reads = 0;
        const complete = await reloadResource({
            'GET /server/resources': () => { reads++; return { list: { [resourceClass]: resources } }; },
            'PUT /server/resources': (req: EngineRequest) => {
                resources = req.postDataJSON().list[resourceClass];
                writes.push(resources.map(resource => resource.id));
                return '';
            },
        });
        const extra = () => screen.queryAllByRole('cell', { name: 'Extra' });
        fireEvent.click(extra()[0]);
        await click('Remove Resource');
        const remove = await dialog('Remove Resource');
        expect(remove.textContent).toContain('Remove resource "Extra"?');
        await complete();
        expect(reads).toBe(1);
        await click(choice, remove);
        if (choice === 'Remove') {
            const warning = await dialog('Warning');
            expect(warning.textContent).toContain('Any unsaved changes will be lost');
            await click('No', warning);
            expect(extra()).toHaveLength(0);
            expect(dirty()).toBe(true);
            expect(reads).toBe(1);
            await click('Save');
        }
        expect(writes).toEqual(choice === 'Remove' ? [['Default Resource']] : []);
        await waitFor(() => expect(reads).toBe(2));
        expect(document.querySelector<HTMLElement>('.content-row')?.inert).toBe(false);
        expect(extra()).toHaveLength(choice === 'Remove' ? 0 : 1);
        expect(dirty()).toBe(false);
    });
}
