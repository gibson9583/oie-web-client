// @vitest-environment jsdom
import { resolve } from 'node:path';
import express from 'express';
import { afterEach, expect, onTestFinished, test, vi } from 'vitest';
import type { Platform } from '@oie/web-shell';
import { act, fireEvent, isInaccessible, screen, waitFor, within } from '@testing-library/react';
import { makeChannel } from '../../e2e/connector-fixtures.js';
import { DEFAULT_FIXTURES } from '../../e2e/fixtures.js';
import type { WebAdminConfig } from '../../web-administrator/server/config.js';
import { install } from '../../web-administrator/server/plugins.js';
import { retainedDraftFixtures } from '../../e2e/rbac-fixtures.js';
import { mountApp } from './app.jsx';
import { change, dirty, tab, visibleField } from './channel-controls.js';

const bundled = install(express(), {
    pluginDirs: [resolve(import.meta.dirname, '../../web-administrator/plugins')],
} as WebAdminConfig);
const entry = '/plugins/test-rbac/entry.js';

const protectedReads = /^\/api\/(?:channels(?:\/|$)|channelgroups(?:\/|$)|alerts(?:\/|$)|events(?:\/|$)|users$|codeTemplate(?:s|Libraries)(?:\/|$)|server\/(?:settings|channelTags|channelDependencies|channelMetadata|globalScripts|resources|configurationMap)$|extensions\/(?:connectors|plugins|Data%20Pruner|datapruner)(?:\/|$))/;

const denials = [
    ['/channels', 'view', 'doShowChannel', 'Channels'],
    ['/settings?tab=server', 'view', 'doShowSettings', 'Settings'],
    ['/messages/c-started', 'view', 'doShowMessages'],
    ['/channels/c-started/edit', 'channel', 'doEditChannel'],
    ['/channels/c-started/transformer/0', 'channelEdit', 'doEditTransformer'],
    ['/alerts/al-1/edit', 'alert', 'doEditAlert'],
    ['/channels/new/guided', 'channel', 'doNewChannel'],
    ['/alerts/new/guided', 'alert', 'doNewAlert'],
    ['/alerts', 'view', 'doShowAlerts', 'Alerts'],
    ['/alerts/al-1/edit', 'view', 'doShowAlerts'],
    ['/alerts/al-1/guided', 'alert', 'doEditAlert'],
    ['/alerts/al-1/guided', 'view', 'doShowAlerts'],
    ['/alerts/new-alert/edit?new=1', 'view', 'doShowAlerts'],
    ['/alerts/new/guided', 'view', 'doShowAlerts'],
    ['/channels/c-started/edit', 'view', 'doShowChannel'],
    ['/channels/c-started/filter/0', 'channelEdit', 'doEditFilter'],
    ['/channels/c-started/filter/0', 'view', 'doShowChannel'],
    ['/channels/c-started/guided', 'channel', 'doEditChannel'],
    ['/channels/c-started/guided', 'view', 'doShowChannel'],
    ['/channels/c-started/response/1', 'channelEdit', 'doEditResponseTransformer'],
    ['/channels/c-started/response/1', 'view', 'doShowChannel'],
    ['/channels/c-started/transformer/0', 'view', 'doShowChannel'],
    ['/channels/new-channel/edit?new=1', 'view', 'doShowChannel'],
    ['/channels/new/guided', 'view', 'doShowChannel'],
    ['/code-templates', 'channel', 'doEditCodeTemplates', 'Code Templates'],
    ['/events', 'view', 'doShowEvents', 'Events'],
    ['/extensions', 'view', 'doShowExtensions', 'Extensions'],
    ['/global-scripts', 'channel', 'doEditGlobalScripts', 'Global Scripts'],
    ['/messages', 'view', 'doShowMessages', 'Messages'],
    ['/users', 'view', 'doShowUsers', 'Users'],
];

const views = ['channels', 'settings', 'users', 'messages', 'alerts', 'alert-editor', 'alert-wizard', 'channel-editor',
    'channel-wizard', 'filter-transformer', 'code-templates', 'extensions', 'global-scripts', 'events'];

afterEach(() => {
    vi.doUnmock(entry);
    for (const view of views) vi.doUnmock(`../../web-administrator/client/react/views/${view}.jsx`);
});

// Spy on cold imports without stubbing any view or reimplementing route resolution.
function observeLoaders() {
    const loaded: string[] = [];
    for (const view of views) {
        vi.doMock(`../../web-administrator/client/react/views/${view}.jsx`, async actual => {
            loaded.push(view);
            return actual();
        });
    }
    return loaded;
}

function authorization(checkTask: (group: string, task: string) => boolean) {
    vi.doMock(entry, () => ({
        register: (p: Platform) => p.setAuthorizationController({ checkTask }),
    }));
    return [...bundled, { id: 'test-rbac', version: '1.0.0', entry }];
}

function forbidReads(paths = protectedReads) {
    const reads: string[] = [];
    function intercept(url: string, init: RequestInit) {
        if ((init.method ?? 'GET') === 'GET' && paths.test(url)) {
            reads.push(url);
            return new Response('Missing permission: test protected resource', { status: 403 });
        }
    }
    return { reads, intercept };
}

async function expectDenied(message = "You don't have permission to view this page. Contact your administrator if you need access.") {
    const heading = await screen.findByRole('heading', { name: 'Access denied' });
    expect(heading.closest('[role=status]')?.textContent).toContain(message);
    expect(isInaccessible(document.querySelector<HTMLElement>('.shell .topbar button.user-chip')!)).toBe(false);
    expect(document.querySelector('.view-error, [role=dialog]')).toBeNull();
}

for (const [path, group, task, nav] of denials) {
    test(`direct ${path} denies ${group}/${task} before protected reads`, async () => {
        const loaded = observeLoaders();
        const { reads, intercept } = forbidReads();
        const checkTask = vi.fn((g: string, t: string) => g !== group || t !== task);
        const { platform, store } = await mountApp(path, { plugins: authorization(checkTask), intercept });
        await expectDenied();
        const installed = store.getState('webPlugins') as { id: string; status: string }[];
        expect(installed.filter(plugin => plugin.status === 'loaded').map(plugin => plugin.id))
            .toEqual([...bundled.map(plugin => plugin.id), 'test-rbac']);
        expect(platform.settingsPanels().map(panel => panel.label)).toContain('Data Pruner');
        if (nav) expect(screen.queryByRole('button', { name: nav })).toBeNull();
        expect(checkTask).toHaveBeenCalledWith(group, task);
        expect(reads).toEqual([]);
        expect(loaded).toEqual([]);
    });
}

test('allowed users route mounts its loader and reads the protected list exactly once', async () => {
    const loaded = observeLoaders();
    const { requests } = await mountApp('/users', { plugins: bundled });
    await screen.findByRole('cell', { name: 'operator' });
    expect(requests.filter(r => r.method === 'GET' && protectedReads.test(r.path)).map(r => r.path))
        .toEqual(['/api/users']);
    expect(loaded).toEqual(['users']);
});

test('revocation while the Users view imports prevents the protected read', async () => {
    let allowed = true;
    let start!: () => void, release!: () => void;
    const started = new Promise<void>(resolve => { start = resolve; });
    const held = new Promise<void>(resolve => { release = resolve; });
    vi.doMock('../../web-administrator/client/react/views/users.jsx', async actual => {
        start();
        await held;
        return actual();
    });
    const { requests } = await mountApp('/users', {
        plugins: authorization((group, task) => group !== 'view' || task !== 'doShowUsers' || allowed),
    });
    await started;
    expect(requests.some(r => r.path === '/api/users')).toBe(false);
    allowed = false;
    await act(async () => { release(); await held; });
    await screen.findByRole('heading', { name: 'Access denied' });
    expect(requests.some(r => r.path === '/api/users')).toBe(false);
});

const button = (name: string) => screen.getByRole('button', { name });
const input = () => document.querySelector<HTMLInputElement>('.view-body input')!;

async function click(element: HTMLElement) {
    expect(isInaccessible(element)).toBe(false);
    expect(element.matches(':disabled')).toBe(false);
    await act(async () => { fireEvent.click(element); });
}

const tasks = (name: string) => {
    const pane = screen.getByText(name).closest<HTMLElement>('.rail-pane')!;
    expect(isInaccessible(pane)).toBe(false);
    return within(pane);
};

test('an allowed dashboard still hides a denied dashboard task', async () => {
    await mountApp('/dashboard', { plugins: authorization((g, t) => g !== 'dashboard' || t !== 'doRefreshStatuses') });
    expect(isInaccessible(await screen.findByText('Demo Started'))).toBe(false);
    expect(button('Dashboard')).toBeTruthy();
    expect(tasks('Dashboard Tasks').queryByRole('button', { name: 'Refresh' })).toBeNull();
});

test('with no RBAC controller, the Dashboard nav and Refresh task are visible', async () => {
    await mountApp('/dashboard', { plugins: bundled });
    await screen.findByText('Dashboard Tasks');
    expect(button('Dashboard')).toBeTruthy();
    expect(tasks('Dashboard Tasks').getByRole('button', { name: 'Refresh' })).toBeTruthy();
});

for (const path of ['/settings', '/settings?tab=server']) {
    test(`${path} with no permitted settings sections remains usable`, async () => {
        const { reads, intercept } = forbidReads(/^\/api\/(?:server\/(?:settings|channelTags|resources|configurationMap)$|extensions\/(?:Data%20Pruner|datapruner)(?:\/|$))/);
        await mountApp(path, { plugins: authorization(g => !g.startsWith('settings_')), intercept });
        await expectDenied('No settings sections are available with your current permissions. Contact your administrator if you need access.');
        expect(screen.queryAllByRole('tab')).toHaveLength(0);
        expect(screen.queryByText('Server Tasks', { selector: '.rail-pane *' })).toBeNull();
        expect(reads).toEqual([]);
        await click(button('Users'));
        await screen.findByRole('cell', { name: 'operator' });
        expect(location.pathname + location.search).toBe('/users');
        expect(screen.queryByRole('heading', { name: 'Access denied' })).toBeNull();
    });
}

test('a forbidden settings deep link falls back to a permitted tab', async () => {
    const { reads, intercept } = forbidReads(/^\/api\/server\/settings$/);
    const plugins = authorization((g, t) => !g.startsWith('settings_') || g === 'settings_Administrator' || (g === 'settings_Tags' && t === 'doRefresh'));
    await mountApp('/settings?tab=server', { plugins, intercept });
    await screen.findByRole('tab', { name: 'Administrator' });
    expect(isInaccessible(await screen.findByText(/Dashboard refresh interval/))).toBe(false);
    expect(screen.getByText('Server Default', { selector: 'option' }).closest('select')?.disabled).toBe(false);
    expect(screen.queryByText(/Missing permission/)).toBeNull();
    for (const name of ['Server', 'Configuration Map', 'Database Tasks', 'Resources']) {
        expect(screen.queryByRole('tab', { name })).toBeNull();
    }
    const tags = screen.getByRole('tab', { name: 'Tags' });
    fireEvent.mouseDown(tags, { button: 0 });
    await click(tags);
    const pane = tasks('Tag Tasks');
    expect(pane.getByRole('button', { name: 'Refresh' })).toBeTruthy();
    for (const name of ['Save', 'Add Tag']) expect(pane.queryByRole('button', { name })).toBeNull();
    expect(reads).toEqual([]);
    expect(document.querySelector('.view-error, [role=dialog]')).toBeNull();
});

function observeFailures() {
    const errors: string[] = [];
    const record = (event: ErrorEvent) => errors.push(event.message);
    window.addEventListener('error', record);
    onTestFinished(() => window.removeEventListener('error', record));
    return errors;
}

async function renameDraft(value: string) {
    const name = await visibleField('.view-body input[type=text]');
    change(name, value);
    fireEvent.blur(name);
}

async function expectDraft(value: string) {
    await waitFor(() => expect(input()?.value).toBe(value));
    expect(isInaccessible(input())).toBe(false);
}

async function classic(kind: string) {
    await click(await screen.findByRole('button', { name: 'New ' + kind }));
    return within(await screen.findByRole('dialog', { name: 'New ' + kind })).getByRole('button', { name: /^Classic editor/ });
}

test('a real new Alert classic draft rechecks create permission before mounting', async () => {
    const errors = observeFailures();
    const { reads, intercept } = forbidReads();
    let denyNew = false;
    const { store } = await mountApp('/alerts', {
        plugins: authorization((g, t) => !denyNew || g !== 'alert' || t !== 'doNewAlert'),
        intercept: (path, init) => denyNew ? intercept(path, init) : undefined,
    });
    await screen.findByText('Error Alert');
    const trigger = await classic('Alert');
    denyNew = true;
    await click(trigger);
    await expectDenied();
    expect(reads).toEqual([]);
    expect(store.getState('editingAlertDirty')).not.toBe(true);
    expect(dirty()).toBe(true);
    expect(errors).toEqual([]);
});

test('Alert classic creation and wizard handoff retain create-only access and the dirty guard', async () => {
    const errors = observeFailures();
    await mountApp('/alerts', { plugins: authorization((g, t) => g !== 'alert' || t !== 'doEditAlert') });
    await screen.findByText('Error Alert');
    await click(await classic('Alert'));
    await renameDraft('Create-only draft');
    await click(button('Open in Wizard'));
    await screen.findByRole('button', { name: 'Next' });
    await expectDraft('Create-only draft');
    await click(button('Classic editor'));
    await screen.findByRole('button', { name: 'Open in Wizard' });
    await expectDraft('Create-only draft');
    expect(dirty()).toBe(true);
    await click(button('Dashboard'));
    const dialog = await screen.findByRole('dialog', { name: 'Unsaved Changes' });
    await click(within(dialog).getByRole('button', { name: 'Cancel' }));
    await expectDraft('Create-only draft');
    expect(dirty()).toBe(true);
    expect(errors).toEqual([]);
});

test('a create-only channel draft returns from Transformer with its name and dirty guard', async () => {
    const errors = observeFailures();
    await mountApp('/channels', { plugins: authorization((g, t) => g !== 'channel' || t !== 'doEditChannel') });
    await screen.findByText('Demo Started');
    await click(await classic('Channel'));
    await renameDraft('New draft Transformer');
    await tab('Source');
    await click(button('Edit Transformer'));
    await click(await screen.findByRole('button', { name: 'Back to Channel' }));
    await screen.findByRole('tab', { name: 'Source', selected: true });
    await tab('Summary');
    await expectDraft('New draft Transformer');
    expect(dirty()).toBe(true);
    const leave = async (choice: string) => {
        await click(button('Dashboard'));
        const dialog = await screen.findByRole('dialog', { name: 'Unsaved Changes' });
        await click(within(dialog).getByRole('button', { name: choice }));
    };
    await leave('Cancel');
    await expectDraft('New draft Transformer');
    await leave("Don't Save");
    expect(isInaccessible(await screen.findByText('Demo Started'))).toBe(false);
    expect(dirty()).toBe(false);
    expect(errors).toEqual([]);
});

for (const { family, kind, group, create, edit } of [
    { family: 'channels', kind: 'Channel', group: 'channel', create: 'doNewChannel', edit: 'doEditChannel' },
    { family: 'alerts', kind: 'Alert', group: 'alert', create: 'doNewAlert', edit: 'doEditAlert' },
]) {
    const deny = (task: string) => authorization((g, t) => g !== group || t !== task);
    const newItem = `New ${kind}`;
    test(`retained dirty ${kind} resumes the same editor after denied Wizard access recovers`, async () => {
        const errors = observeFailures();
        let denied = false;
        const { platform } = await mountApp(`/${family}/retained/edit`, {
            plugins: authorization((g, t) => !denied || g !== group || t !== edit),
            fixtures: retainedDraftFixtures,
        });
        await renameDraft('Resume this retained draft');
        const open = await screen.findByRole('button', { name: 'Open in Wizard' });
        denied = true;
        await click(open);
        await expectDenied();
        denied = false;
        await act(async () => { platform.router.navigate(`/${family}/retained/edit`); });
        if (kind === 'Channel') await tab('Summary');
        await expectDraft('Resume this retained draft');
        expect(screen.queryByRole('dialog')).toBeNull();
        expect(dirty()).toBe(true);
        expect(errors).toEqual([]);
    });

    for (const id of ['new', '%6eew']) {
        test(`${kind} wizard ${id} rejects a denied create action before protected reads`, async () => {
            const { reads, intercept } = forbidReads();
            await mountApp(`/${family}/${id}/guided`, { plugins: deny(create), intercept });
            await expectDenied();
            expect(reads).toEqual([]);
        });

        test(`${kind} wizard ${id} permits creation when editing existing objects is denied`, async () => {
            await mountApp(`/${family}/${id}/guided`, { plugins: deny(edit) });
            await screen.findByRole('button', { name: 'Next' });
            expect(isInaccessible(input())).toBe(false);
            expect(input().closest(':disabled, [readonly], [inert]')).toBeNull();
            fireEvent.change(input(), { target: { value: 'Create-only wizard' } });
            expect(button('Next').matches(':disabled')).toBe(false);
            expect(screen.queryByRole('heading', { name: 'Access denied' })).toBeNull();
        });
    }

    for (const query of ['', '?new=1']) {
        test(`existing ${kind} ${query || 'without query'} cannot borrow create permission`, async () => {
            const { reads, intercept } = forbidReads();
            await mountApp(`/${family}/existing/edit${query}`, { plugins: deny(edit), intercept });
            await expectDenied();
            expect(reads).toEqual([]);
        });
    }

    test(`an in-memory ${kind} draft cannot grant create permission to a different ID`, async () => {
        let denyNew = false, guardReads = false;
        const { reads, intercept } = forbidReads();
        const { platform, store } = await mountApp(`/${family}`, {
            plugins: authorization((g, t) => g !== group || (t !== edit && !(denyNew && t === create))),
            intercept: (url, init) => guardReads ? intercept(url, init) : undefined,
        });
        await click(await screen.findByRole('button', { name: newItem }));
        const chooser = screen.getByRole('dialog', { name: newItem });
        guardReads = denyNew = true;
        await click(within(chooser).getByText('Classic editor'));
        await expectDenied();
        denyNew = false;
        const model = () => {
            const { id, name } = store.getState(`editing${kind}`);
            return { id, name };
        };
        const retained = model();
        const target = `/${family}/different-existing/edit?new=1`;
        const enterDifferent = async () => {
            await act(async () => { platform.router.navigate(target); });
            return within(await screen.findByRole('dialog', { name: 'Unsaved changes' }));
        };
        await click((await enterDifferent()).getByRole('button', { name: 'Cancel' }));
        expect(model()).toEqual(retained);
        expect(reads).toEqual([]);
        await click((await enterDifferent()).getByRole('button', { name: 'Discard Changes' }));
        await waitFor(() => expect(location.pathname + location.search).toBe(target));
        await expectDenied();
        expect(reads).toEqual([]);
    });

    test(`New ${kind} from list starts fresh after a denied persisted-editor handoff`, async () => {
        let denyEdit = false, reads = 0;
        const { platform, store } = await mountApp(`/${family}/persisted/edit`, {
            plugins: authorization((g, t) => !denyEdit || g !== group || t !== edit),
            fixtures: {
                'GET /channels/persisted': () => {
                    reads++;
                    return { channel: { ...makeChannel('persisted'), name: 'Persisted channel' } };
                },
                'GET /alerts/persisted': () => {
                    reads++;
                    return { alertModel: { ...DEFAULT_FIXTURES['GET /alerts'].list.alertModel[0], id: 'persisted', name: 'Persisted alert' } };
                },
            },
        });
        await waitFor(() => expect(document.querySelector<HTMLInputElement>('.view-body input[type=text]')?.value).toBe(`Persisted ${kind.toLowerCase()}`));
        denyEdit = true;
        await click(button('Open in Wizard'));
        await expectDenied();
        expect(store.getState(`editing${kind}`)?.id).toBe('persisted');
        await act(async () => { platform.router.navigate(`/${family}`); });
        await click(await screen.findByRole('button', { name: newItem }));
        await click(within(screen.getByRole('dialog', { name: newItem })).getByText('Wizard'));
        await screen.findByRole('button', { name: 'Next' });
        expect(location.pathname + location.search).toBe(`/${family}/new/guided?fresh=1`);
        expect(input().value).toBe('');
        expect(screen.queryByRole('heading', { name: 'Access denied' })).toBeNull();
        expect(reads).toBe(1);
    });
}

for (const denied of ['doNewChannel', 'doCloneChannel']) {
    test(`Clone is unavailable from both channel menus without ${denied}`, async () => {
        await mountApp('/channels', { plugins: authorization((g, t) => g !== 'channel' || t !== denied) });
        const row = await screen.findByText('Demo Started');
        await click(row);
        expect(button('Edit Channel')).toBeTruthy();
        expect(screen.queryByRole('button', { name: 'Clone Channel' })).toBeNull();
        fireEvent.contextMenu(row, { button: 2 });
        await screen.findByRole('menuitem', { name: 'Edit Channel' });
        expect(screen.queryByRole('menuitem', { name: 'Clone Channel' })).toBeNull();
    });
}
