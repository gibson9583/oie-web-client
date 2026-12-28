// @vitest-environment jsdom
import { expect, test, vi } from 'vitest';
import { act, fireEvent, isInaccessible, screen, waitFor, within } from '@testing-library/react';
import type { Platform } from '@oie/web-shell';
import { baseTemplate, catalog, channelNames, defaultLibrary, explicit, fixtures, library } from '../../e2e/command-palette-suggestions-fixtures.js';
import { makeChannel } from '../../e2e/connector-fixtures.js';
import { DEFAULT_FIXTURES } from '../../e2e/fixtures.js';
import type { EngineRequest } from '../engine.js';
import { mountApp } from './app.jsx';

const messages = '/messages/c-started';
const editChannel = '/channels/c-started/edit';
const explicitTemplate = '/code-templates?libraryId=explicit&templateId=explicit-template';
const defaultTemplate = '/code-templates?libraryId=default&templateId=default-template';
const path = () => location.pathname + location.search;
const input = () => document.querySelector<HTMLInputElement>('.view-body input[type="text"]')!;
const button = (name: string) => screen.findByRole('button', { name });
const rows = (group?: string) => Array.from(document.querySelectorAll<HTMLElement>(group ? `.cmdk-opt[data-group="${group}"]` : '.cmdk-opt'));
const suggested = () => rows('Suggested');
const recent = () => rows('Recent');
const label = (row: HTMLElement) => row.querySelector('.cmdk-label')!.textContent;
const hint = (row: HTMLElement) => row.querySelector('.cmdk-hint')?.textContent;
const pip = (row: HTMLElement) => row.querySelector('.cmdk-pip')?.className;
const options = (name: string) => rows().filter(row => label(row) === name);

async function click(element: HTMLElement) {
    expect(isInaccessible(element)).toBe(false);
    expect(element.matches(':disabled')).toBe(false);
    await act(async () => { fireEvent.click(element); });
}

async function open() {
    await waitFor(() => expect(document.querySelector('.shell')).toBeTruthy());
    await act(async () => { fireEvent.keyDown(document, { key: 'k', ctrlKey: true }); });
    await screen.findByRole('dialog', { name: 'Command palette' });
}

async function close() {
    await act(async () => { fireEvent.keyDown(document, { key: 'Escape' }); });
    expect(document.querySelector('.cmdk')).toBeNull();
}

function fill(field: HTMLElement, value: string) {
    expect(isInaccessible(field)).toBe(false);
    expect(field.closest(':disabled, [readonly], [inert]')).toBeNull();
    fireEvent.change(field, { target: { value } });
}

function search(value: string) {
    fill(screen.getByRole('combobox', { name: 'Search views, channels, templates and commands' }), value);
}

async function selectTemplate(name: string) {
    const tree = await screen.findByRole('treegrid');
    await click(await within(tree).findByText(name));
}

async function expectDashboard() {
    for (const name of ['Demo Started', 'Demo Stopped']) expect(isInaccessible(await screen.findByText(name))).toBe(false);
}

test('messages suggest editing their channel even when the optional channel-name request fails', async () => {
    let namesReads = 0;
    await mountApp(messages, { fixtures: { ...fixtures, 'GET /channels/idsAndNames': () => ++namesReads === 1
        ? channelNames : { __status: 503 } } });
    await waitFor(() => expect(namesReads).toBe(1));
    await open();
    expect(namesReads).toBe(2);
    expect(document.querySelector('.cmdk-group')?.textContent).toBe('Suggested');
    expect(hint(suggested()[0])).toBe('edit');
    expect(label(suggested()[0])).toMatch(/Demo Started|c-started/);
    await click(suggested()[0]);
    await waitFor(() => expect(input()?.value).toBe('Demo Started'));
    expect(path()).toBe(editChannel);
});

test('associated explicit and default libraries appear, and a template suggestion opens the exact template', async () => {
    await mountApp(messages, {
        fixtures, plugins: [{ id: 'datapruner', version: '1.0.0', entry: '/plugins/datapruner/web/plugin.js' }],
    });
    await open();
    await waitFor(() => expect(suggested().map(label)).toEqual([
        'Demo Started', 'Explicit Library', 'Explicit Library Helper', 'Default Library', 'Default Library Helper',
    ]));
    search('#demo');
    expect(rows().map(hint)).toEqual(['edit', 'messages', 'edit', 'messages']);
    search('/events');
    expect(rows().map(label)).toEqual(['Events']);
    search('>prune');
    expect(rows().map(label)).toEqual(['Settings: Data Pruner']);
    search('');
    await click(options('Explicit Library Helper')[0]);
    await button('Export Code Template');
    expect(path()).toBe(explicitTemplate);
    expect(screen.getByText('Name', { selector: '.field *' }).closest('.field')!.querySelector('input')?.value).toBe('Explicit Library Helper');
});

test('suggestions are capped while template search can reach entries beyond the cap', async () => {
    const many = library('many', 'Shared Functions', { codeTemplates: { codeTemplate: Array.from({ length: 9 }, (_, i) => ({
        ...baseTemplate, id: 'helper-' + i, name: 'Helper ' + i,
    })) } });
    await mountApp(messages, { fixtures: { ...fixtures, 'GET /codeTemplateLibraries': catalog(many) } });
    await open();
    await waitFor(() => expect(suggested()).toHaveLength(6));
    expect(suggested().map(label)).not.toContain('Helper 8');
    search('Helper 8');
    expect(rows().map(label)).toEqual(['Helper 8']);
});

test('a template recent remains available after navigating to an unrelated view', async () => {
    await mountApp(messages, { fixtures });
    await open();
    await waitFor(() => expect(options('Explicit Library Helper')).toHaveLength(1));
    await click(options('Explicit Library Helper')[0]);
    await button('Export Code Template');
    await click(await button('Events'));
    expect(path()).toBe('/events');
    await open();
    expect(suggested()).toHaveLength(0);
    expect(recent().map(label)).toEqual(['Explicit Library Helper']);
    await click(recent()[0]);
    await button('Export Code Template');
    expect(path()).toBe(explicitTemplate);
});

test('editor suggestions open messages through the existing unsaved-change guard', async () => {
    await mountApp(editChannel, { fixtures });
    await waitFor(() => expect(input()?.value).toBe('Demo Started'));
    fill(input(), 'Unsaved channel name');
    fireEvent.blur(input());
    await open();
    expect(hint(suggested()[0])).toBe('messages');
    await click(suggested()[0]);
    const prompt = await screen.findByRole('dialog', { name: 'Unsaved Changes' });
    await click(within(prompt).getByRole('button', { name: 'Cancel' }));
    expect(path()).toBe(editChannel);
    expect(input().value).toBe('Unsaved channel name');
});

test('connector editors suggest both the parent channel and its messages', async () => {
    await mountApp('/channels/c-started/transformer/0', { fixtures });
    await button('Back to Channel');
    await open();
    expect(suggested().slice(0, 2).map(hint)).toEqual(['edit', 'messages']);
    expect(label(suggested()[0])).toBe('Demo Started');
});

test('selected libraries and templates suggest only channels using their library', async () => {
    await mountApp('/code-templates?libraryId=explicit', { fixtures });
    await button('Export Library');
    await open();
    expect(suggested().map(label)).toEqual(['Demo Started', 'Demo Started']);
    await close();
    await selectTemplate('Unrelated Library Helper');
    await button('Export Code Template');
    await open();
    expect(suggested().map(label)).toEqual(['Demo Stopped', 'Demo Stopped']);
});

test('reverse suggestions include an undeployed channel absent from the visited dashboard cache', async () => {
    const undeployed = library('undeployed-library', 'Undeployed Library', { enabledChannelIds: { string: 'c-undeployed' } });
    await mountApp('/dashboard', { fixtures: {
        ...fixtures,
        'GET /channels/idsAndNames': { map: { entry: [
            ...channelNames.map.entry, { string: ['c-undeployed', 'Undeployed Channel'] },
        ] } },
        'GET /channels/c-undeployed': { channel: { ...makeChannel('c-undeployed'), name: 'Undeployed Channel' } },
        'GET /codeTemplateLibraries': catalog(undeployed),
    } });
    await expectDashboard();
    await click(await button('Code Templates'));
    await selectTemplate('Undeployed Library');
    await button('Export Library');
    await open();
    expect(suggested().map(label)).toEqual(['Undeployed Channel', 'Undeployed Channel']);
    await click(suggested()[0]);
    await waitFor(() => expect(input()?.value).toBe('Undeployed Channel'));
    expect(path()).toBe('/channels/c-undeployed/edit');
});

test('reverse suggestions find an undeployed channel created after the palette first opened', async () => {
    let channel: any = null;
    let associated = false;
    await mountApp('/events', { plugins: [{ id: 'connector-vm', version: '1.0.0', entry: '/plugins/connector-vm/web/plugin.js' }], fixtures: {
        'GET /channels/idsAndNames': () => ({ map: { entry: [
            { string: ['existing', 'Existing Channel'] },
            ...(channel ? [{ string: [channel.id, channel.name] }] : []),
        ] } }),
        'GET /channels/*': () => ({ channel }),
        'POST /channels': (request: EngineRequest) => {
            channel = request.postDataJSON().channel;
            channel.revision = 1;
            return true;
        },
        'GET /codeTemplateLibraries': () => catalog(library('shared', 'Shared Library', {
            enabledChannelIds: associated ? { string: channel.id } : '',
        })),
        'POST /codeTemplateLibraries/_bulkUpdate': () => {
            associated = true;
            return { result: { librariesSuccess: true, overrideNeeded: false } };
        },
    } });
    await open();
    search('#Existing Channel');
    expect(rows().map(label)).toEqual(['Existing Channel', 'Existing Channel']);
    await close();
    await click(await button('Channels'));
    await click(await button('New Channel'));
    const chooser = screen.getByRole('dialog', { name: 'New Channel' });
    await click(within(chooser).getByRole('button', { name: /^Wizard/ }));
    await button('Next');
    fill(document.querySelector<HTMLInputElement>('.view-body input')!, 'Created After Palette');
    await click(await button('Next'));
    const checkbox = screen.getAllByRole<HTMLInputElement>('checkbox')[0];
    if (!checkbox.checked) await click(checkbox);
    expect(checkbox.checked).toBe(true);
    for (let step = 0; step < 5; step++) await click(await button('Next'));
    await click(within(screen.getByRole('main')).getByRole('button', { name: 'Create Channel' }));
    await waitFor(() => expect(path()).toBe('/channels'));
    expect(associated).toBe(true);
    expect(channel.name).toBe('Created After Palette');
    await click(await button('Code Templates'));
    for (const target of ['Shared Library', 'Shared Library Helper']) {
        await selectTemplate(target);
        await open();
        expect(suggested().map(label)).toEqual(['Created After Palette', 'Created After Palette']);
        await close();
    }
});

async function discovery(path: string, inventory: (read: number) => unknown, overrides = {}) {
    let reads = 0;
    await mountApp(path, { fixtures: {
        ...fixtures,
        'GET /codeTemplateLibraries': catalog(defaultLibrary),
        'GET /channels/idsAndNames': () => inventory(++reads),
        ...overrides,
    } });
    return () => reads;
}

async function openDefaultTemplate() {
    await click(await button('Code Templates'));
    await selectTemplate('Default Library Helper');
    await button('Export Code Template');
}

const dashboardLabels = ['Demo Started', 'Demo Started', 'Demo Stopped', 'Demo Stopped'];

test('reverse channel discovery refreshes once per opening and retries failures without dropping prior results', async () => {
    const reads = await discovery(defaultTemplate, read => {
        if (read === 2) return { __status: 503 };
        return read === 1 ? channelNames : { map: { entry: [{ string: ['c-new', 'New Undeployed Channel'] }] } };
    });
    await button('Export Code Template');
    for (let opening = 1; opening <= 3; opening++) {
        await open();
        expect(suggested().map(label)).toEqual(opening < 3 ? dashboardLabels : ['New Undeployed Channel', 'New Undeployed Channel']);
        expect(reads()).toBe(opening);
        await close();
    }
});

for (const change of ['rename', 'delete', 'delete-all'] as const) {
    test(`reverse discovery uses the authoritative ${change} inventory after visiting Dashboard`, async () => {
        const current = change === 'rename'
            ? [{ string: ['c-started', 'Renamed Channel'] }, { string: ['c-stopped', 'Demo Stopped'] }]
            : change === 'delete' ? [{ string: ['c-stopped', 'Demo Stopped'] }] : [];
        const labels = current.flatMap(entry => [entry.string[1], entry.string[1]]);
        let inventory = channelNames.map.entry;
        const reads = await discovery('/dashboard', () => ({ map: { entry: inventory } }));
        await expectDashboard();
        await click(await button('Code Templates'));
        inventory = current;
        for (const target of ['Default Library', 'Default Library Helper']) {
            const beforeSelection = reads();
            await selectTemplate(target);
            if (target === 'Default Library') expect(reads()).toBe(beforeSelection + 1);
            const beforePalette = reads();
            await open();
            expect(suggested().map(label)).toEqual(labels);
            expect(reads()).toBe(beforePalette + 1);
            for (const entry of current) {
                const state = entry.string[0] === 'c-started' ? 'ok' : 'err';
                expect(pip(options(entry.string[1])[0])).toBe('cmdk-pip ' + state);
            }
            search('#');
            expect(rows().map(label)).toEqual(labels);
            await close();
        }
    });
}

test('reverse discovery retains the last successful inventory through failed reads, including empty inventories', async () => {
    const reads = await discovery('/dashboard', read => {
        if (read % 2 === 1) return { __status: 503 };
        return { map: { entry: read === 2 ? [{ string: ['c-started', 'Current Name'] }] : [] } };
    });
    await expectDashboard();
    await openDefaultTemplate();
    for (let opening = 1; opening <= 5; opening++) {
        await open();
        const labels = opening === 1 ? dashboardLabels : opening < 4 ? ['Current Name', 'Current Name'] : [];
        expect(suggested().map(label)).toEqual(labels);
        expect(reads()).toBe(opening);
        if (opening < 4) expect(pip(suggested()[0])).toBe('cmdk-pip ok');
        search('#');
        expect(rows().map(label)).toEqual(labels);
        await close();
    }
});

test('failed first reverse discovery retains newer Dashboard channels after an ordinary palette inventory', async () => {
    let responseMode: 'ordinary' | 'failed' | 'empty' = 'ordinary';
    const reads = await discovery('/events', () => {
        if (responseMode === 'failed') return { __status: 503 };
        return { map: { entry: responseMode === 'empty' ? [] : [{ string: ['c-started', 'Old Ordinary Name'] }] } };
    });
    await open();
    search('#');
    expect(rows().map(label)).toEqual(['Old Ordinary Name', 'Old Ordinary Name']);
    await close();
    expect(reads()).toBe(1);
    await click(await button('Dashboard'));
    await expectDashboard();
    await openDefaultTemplate();
    for (const [index, mode] of (['failed', 'empty', 'failed'] as const).entries()) {
        responseMode = mode;
        await open();
        const labels = index === 0 ? dashboardLabels : [];
        expect(suggested().map(label)).toEqual(labels);
        search('#');
        expect(rows().map(label)).toEqual(labels);
        expect(reads()).toBe(index + 2);
        await close();
    }
});

test('a newer ordinary inventory refreshes a previously successful empty reverse inventory', async () => {
    let responseMode: 'empty' | 'new-channel' | 'failed' = 'empty';
    const reads = await discovery(defaultTemplate, () => {
        if (responseMode === 'failed') return { __status: 503 };
        return { map: { entry: responseMode === 'empty' ? [] : [{ string: ['c-new', 'New Channel'] }] } };
    });
    await button('Export Code Template');
    await open();
    expect(suggested()).toHaveLength(0);
    await close();
    expect(reads()).toBe(1);
    responseMode = 'new-channel';
    await click(await button('Events'));
    await open();
    search('#');
    expect(rows().map(label)).toEqual(['New Channel', 'New Channel']);
    await close();
    expect(reads()).toBe(2);
    responseMode = 'failed';
    await openDefaultTemplate();
    await open();
    expect(suggested().map(label)).toEqual(['New Channel', 'New Channel']);
    search('#');
    expect(rows().map(label)).toEqual(['New Channel', 'New Channel']);
    expect(reads()).toBe(3);
});

test('leaving an empty template inventory still suggests the current Channels selection', async () => {
    const reads = await discovery('/dashboard', () => ({ map: { entry: [] } }), {
        'GET /channels': { list: { channel: [{ ...makeChannel('c-current'), name: 'Current Selection' }] } },
    });
    await expectDashboard();
    await openDefaultTemplate();
    await open();
    expect(suggested()).toHaveLength(0);
    await close();
    await click(await button('Channels'));
    await click(await screen.findByText('Current Selection'));
    await open();
    expect(suggested().filter(pip).map(label)).toEqual(['Current Selection', 'Current Selection']);
    search('#Current Selection');
    expect(rows().map(label)).toEqual(['Current Selection', 'Current Selection']);
    expect(reads()).toBe(1);
});

test('leaving template discovery preserves newer Dashboard channels, names and runtime status', async () => {
    let newerDashboard = false;
    const reads = await discovery('/dashboard', () => ({ map: { entry: [{ string: ['c-started', 'Discovery Name'] }] } }), {
        'GET /channels/statuses': () => newerDashboard ? { list: { dashboardStatus: [
            { channelId: 'c-started', name: 'Dashboard Current', state: 'PAUSED', statistics: {} },
            { channelId: 'c-new', name: 'Dashboard New', state: 'STOPPED', statistics: {} },
        ] } } : DEFAULT_FIXTURES['GET /channels/statuses'],
    });
    await expectDashboard();
    await openDefaultTemplate();
    await open();
    expect(suggested().map(label)).toEqual(['Discovery Name', 'Discovery Name']);
    expect(pip(suggested()[0])).toBe('cmdk-pip ok');
    await close();
    newerDashboard = true;
    await click(await button('Dashboard'));
    for (const name of ['Dashboard Current', 'Dashboard New']) expect(isInaccessible(await screen.findByText(name))).toBe(false);
    await open();
    search('#');
    expect(rows().map(label)).toEqual(['Dashboard Current', 'Dashboard Current', 'Dashboard New', 'Dashboard New']);
    expect(pip(options('Dashboard Current')[0])).toBe('cmdk-pip warn');
    expect(pip(options('Dashboard New')[0])).toBe('cmdk-pip err');
    await close();
    await click(screen.getByText('Dashboard New'));
    await open();
    expect(suggested().filter(pip).map(label)).toEqual(['Dashboard New', 'Dashboard New']);
    expect(reads()).toBe(1);
});

const states = [['Demo Started', 'ok'], ['Demo Stopped', 'err']];

for (const surface of ['dashboard', 'cards'] as const) {
    test(`${surface} selection preserves status in suggested and searched channels`, async () => {
        await mountApp('/dashboard', { fixtures: { ...fixtures, 'GET /codeTemplateLibraries': catalog() } });
        await expectDashboard();
        if (surface === 'cards') await click(await button('Card view'));
        for (const [name, state] of states) {
            await open();
            search('#' + name);
            expect(pip(options(name)[0])).toBe('cmdk-pip ' + state);
            await close();
            await click(await screen.findByText(name));
            await open();
            expect(suggested()).toHaveLength(2);
            expect(pip(suggested()[0])).toBe('cmdk-pip ' + state);
            search('#' + name);
            expect(pip(options(name)[0])).toBe('cmdk-pip ' + state);
            await close();
        }
    });
}

test('cold Cards selection supplies status without a classic Dashboard cache', async () => {
    localStorage.setItem('webadmin-prefs:e2e-server-1:1', JSON.stringify({ dashboardView: 'cards' }));
    await mountApp('/dashboard', { fixtures: { ...fixtures, 'GET /codeTemplateLibraries': catalog() } });
    await button('Table view');
    for (const [name, state] of states) {
        await click(await screen.findByText(name));
        await open();
        const pips = ['cmdk-pip ' + state, 'cmdk-pip ' + state];
        expect(suggested().map(label)).toEqual([name, name]);
        expect(suggested().map(pip)).toEqual(pips);
        search('#' + name);
        expect(options(name).map(pip)).toEqual(pips);
        await close();
    }
});

async function withPermissions(start: string, denied: string[], libraries: unknown) {
    const id = 'suggestions-rbac-probe';
    const entry = `/plugins/${id}/entry.js`;
    const register = vi.fn((p: Platform) => p.setAuthorizationController({
        checkTask: (group, task) => !denied.includes(group + ':' + task),
    }));
    vi.doMock(entry, () => ({ register }));
    await mountApp(start, { plugins: [{ id, version: '1.0.0', entry }], fixtures: {
        ...fixtures, 'GET /codeTemplateLibraries': libraries,
    } });
    await waitFor(() => expect(register).toHaveBeenCalled());
    return (...tasks: string[]) => { denied = tasks; };
}

test('suggestions respect edit and template permissions at render and at activation', async () => {
    let libraryReads = 0;
    const edit = 'channel:doEditChannel', templates = 'codeTemplate:doRefreshCodeTemplates';
    const deny = await withPermissions(messages, [edit, templates], () => { libraryReads++; return catalog(explicit); });
    await waitFor(() => expect(document.querySelector('.msg-table')).toBeTruthy());
    await open();
    expect(suggested()).toHaveLength(0);
    expect(libraryReads).toBe(0);
    await close();
    deny();
    await open();
    expect(suggested().map(label)).toEqual(['Demo Started', 'Explicit Library', 'Explicit Library Helper']);
    const rendered = suggested()[0];
    deny(edit);
    await click(rendered);
    expect(path()).toBe(messages);
    expect(screen.getByRole('dialog', { name: 'Command palette' })).toBeTruthy();
    const helper = options('Explicit Library Helper')[0];
    deny(edit, templates);
    await click(helper);
    expect(path()).toBe(messages);
    expect(screen.getByRole('dialog', { name: 'Command palette' })).toBeTruthy();
    await close();
    await open();
    expect(suggested()).toHaveLength(0);
    expect(recent()).toHaveLength(0);
});

for (const surface of ['dashboard', 'cards', 'channels'] as const) {
    test(`${surface} suggestions enforce the contextual message permission both before and after rendering`, async () => {
        const permission = surface === 'channels' ? 'channel:doViewMessages' : 'dashboard:doShowMessages';
        const start = surface === 'channels' ? '/channels' : '/dashboard';
        const deny = await withPermissions(start, [permission], catalog());
        if (surface === 'cards') await click(await button('Card view'));
        await click(await screen.findByText('Demo Started'));
        await open();
        expect(suggested().map(hint)).toEqual(['edit']);
        await close();
        deny();
        await open();
        expect(suggested().map(hint)).toEqual(['edit', 'messages']);
        const rendered = suggested()[1];
        deny(permission);
        await click(rendered);
        expect(path()).toBe(start);
        expect(screen.getByRole('dialog', { name: 'Command palette' })).toBeTruthy();
        await close();
        await open();
        expect(recent()).toHaveLength(0);
    });
}
