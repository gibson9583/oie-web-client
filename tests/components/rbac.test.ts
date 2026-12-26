// @vitest-environment jsdom
import { expect, test, vi } from 'vitest';
import type { Platform } from '@oie/web-shell';
import { act, screen } from '@testing-library/react';
import { mountApp } from './app.jsx';

const protectedReads = /^\/api\/(?:channels(?:\/|$)|channelgroups(?:\/|$)|alerts(?:\/|$)|events(?:\/|$)|users$|codeTemplate(?:s|Libraries)(?:\/|$)|server\/(?:settings|channelTags|channelDependencies|channelMetadata|globalScripts|resources|configurationMap)$|extensions\/(?:connectors|plugins|Data%20Pruner|datapruner)(?:\/|$))/;

const denials = [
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

// Spy on cold imports without stubbing any view or reimplementing route resolution.
function observeLoaders() {
    const loaded: string[] = [];
    for (const view of ['users', 'messages', 'alerts', 'alert-editor', 'alert-wizard', 'channel-editor',
        'channel-wizard', 'filter-transformer', 'code-templates', 'extensions', 'global-scripts', 'events']) {
        vi.doMock(`../../web-administrator/client/react/views/${view}.jsx`, async actual => {
            loaded.push(view);
            return actual();
        });
    }
    return loaded;
}

for (const [path, group, task, nav] of denials) {
    test(`direct ${path} denies ${group}/${task} before protected reads`, async () => {
        const loaded = observeLoaders();
        const reads: string[] = [];
        const checkTask = vi.fn((g: string, t: string) => g !== group || t !== task);
        const entry = '/plugins/test-rbac/entry.js';
        vi.doMock(entry, () => ({
            register: (p: Platform) => p.setAuthorizationController({ checkTask }),
        }));
        await mountApp(path, {
            plugins: [{ id: 'test-rbac', entry }],
            intercept(url, init) {
                if ((init.method ?? 'GET') === 'GET' && protectedReads.test(url)) {
                    reads.push(url);
                    return new Response('Missing permission', { status: 403 });
                }
            },
        });
        const heading = await screen.findByRole('heading', { name: 'Access denied' });
        expect(heading.closest('[role=status]')?.textContent).toContain(
            "You don't have permission to view this page. Contact your administrator if you need access.");
        expect(document.querySelector('.shell .topbar button.user-chip')).toBeTruthy();
        expect(document.querySelector('.view-error, [role=dialog]')).toBeNull();
        if (nav) expect(screen.queryByRole('button', { name: nav })).toBeNull();
        expect(checkTask).toHaveBeenCalledWith(group, task);
        expect(reads).toEqual([]);
        expect(loaded).toEqual([]);
    });
}

test('allowed users route mounts its loader and reads the protected list exactly once', async () => {
    const loaded = observeLoaders();
    const { requests } = await mountApp('/users');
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
    const entry = '/plugins/test-rbac/entry.js';
    vi.doMock(entry, () => ({
        register: (p: Platform) => p.setAuthorizationController({
            checkTask: (group, task) => group !== 'view' || task !== 'doShowUsers' || allowed,
        }),
    }));
    const { requests } = await mountApp('/users', { plugins: [{ id: 'test-rbac', entry }] });
    await started;
    expect(requests.some(r => r.path === '/api/users')).toBe(false);
    allowed = false;
    await act(async () => { release(); await held; });
    await screen.findByRole('heading', { name: 'Access denied' });
    expect(requests.some(r => r.path === '/api/users')).toBe(false);
});
