// @vitest-environment jsdom
import { expect, test, vi } from 'vitest';
import { screen } from '@testing-library/react';
import type { Platform } from '@oie/web-shell';
import { mountApp } from './app.jsx';
import { press } from './editor-controls.js';
import { pressPaletteShortcut } from './palette-actions.js';
import { button, show, visible } from './admin-actions.js';

const failures = [
    { name: 'no entry', entry: null },
    { name: 'empty entry', entry: '' },
    { name: 'no controller', register: () => {} },
    { name: 'null controller', register: (p: Platform) => p.setAuthorizationController(null) },
    { name: 'invalid controller', register: (p: Platform) => p.setAuthorizationController({} as any) },
    { name: 'throwing initialize', register: (p: Platform) => p.setAuthorizationController({
        checkTask: () => true, initialize() { throw new Error('init failed'); },
    }) },
    { name: 'throw before installing', register: () => { throw new Error('register failed'); } },
];

for (const kind of ['known', 'declared']) {
    for (const failure of failures) {
        test(`${kind} authorization provider: ${failure.name} blocks bootstrap`, async () => {
            const id = kind === 'declared' ? 'custom-access' : 'rbac';
            const register = vi.fn(failure.register);
            // Only the remote ES module is synthetic. The production code
            // discovers the engine manifest, interprets flags and calls register.
            vi.doMock(`/api/webplugins/${id}/web/plugin.js`, () => ({ register }));
            const bootError = vi.spyOn(console, 'error').mockImplementation(() => {});
            const { platform, requests } = await mountApp('/dashboard', {
                fixtures: {
                    'GET /webplugins': [id],
                    [`GET /webplugins/${id}/plugin.json`]: {
                        id, version: '1.0.0', authorization: kind === 'declared' || undefined,
                        client: { entry: failure.register ? 'web/plugin.js' : failure.entry },
                    },
                },
            });
            expect((await screen.findByRole('alert')).textContent).toContain('Unable to load access controls');
            for (const name of ['Reload', 'Sign out']) expect(screen.getByRole('button', { name })).toBeTruthy();
            expect(screen.queryByRole('button', { name: 'Dashboard' })).toBeNull();
            expect(screen.queryByText('Demo Started')).toBeNull();
            pressPaletteShortcut();
            expect(document.querySelector('.cmdk')).toBeNull();
            expect(platform.checkTask('view', 'doShowDashboard')).toBe(false);
            expect(requests.filter(r => r.path.startsWith('/api/channels'))).toEqual([]);
            expect(register).toHaveBeenCalledTimes(failure.register ? 1 : 0);
            expect(bootError).toHaveBeenCalledExactlyOnceWith('[plugins] access controls could not be loaded:',
                expect.objectContaining({ message: expect.stringContaining(
                    failure.register ? 'failed to initialize' : 'has no entry module') }));
            const { loadPlugins } = await import('@oie/web-shell');
            const first = loadPlugins();
            expect(loadPlugins()).toBe(first);
            await expect(first).rejects.toThrow('Authorization plugin ' + id);
            expect(register).toHaveBeenCalledTimes(failure.register ? 1 : 0);
        });
    }
}

// The required provider cases above must fail closed. An ordinary plugin
// throwing before changing the controller is recoverable, even for throw null.
for (const failure of ['register', 'null-register']) {
    test(`an ordinary plugin ${failure} failure does not disable access`, async () => {
        const register = vi.fn(() => {
            if (failure === 'register') throw new Error('ordinary failure');
            throw null;
        });
        vi.doMock('/api/webplugins/ordinary/web/plugin.js', () => ({ register }));
        const registrationError = vi.spyOn(console, 'error').mockImplementation(() => {});
        const { platform } = await mountApp('/dashboard', {
            fixtures: {
                'GET /webplugins': ['ordinary'],
                'GET /webplugins/ordinary/plugin.json': { id: 'ordinary', client: { entry: 'web/plugin.js' } },
            },
        });
        await screen.findByRole('button', { name: 'Dashboard' });
        await screen.findByText('Demo Started');
        expect(register).toHaveBeenCalledTimes(1);
        expect(registrationError).toHaveBeenCalledExactlyOnceWith('[plugins] ordinary register failed:',
            failure === 'register' ? expect.any(Error) : null);
        expect(platform.checkTask('view', 'doShowDashboard')).toBe(true);
    });
}

async function expectPermitted(fixtures: Record<string, unknown>, missing = false) {
    const { platform } = await mountApp('/dashboard', { fixtures });
    if (missing) {
        const dialog = await screen.findByRole('dialog');
        expect(visible(dialog).textContent).toContain('The Web Support plugin is not installed');
        await press(dialog.querySelector('.btn-primary')!);
    }
    visible(await button('Dashboard'));
    await show('Demo Started');
    expect(platform.checkTask('view', 'doShowDashboard')).toBe(true);
}

for (const mode of ['empty', 'missing']) {
    test(`successful ${mode} discovery preserves engines without RBAC`, async () => {
        await expectPermitted(mode === 'missing' ? {
            'GET /webplugins': { __status: 404 },
            'GET /extensions/websupport/webplugins': { __status: 405 },
        } : { 'GET /webplugins': [] }, mode === 'missing');
    });
}

for (const failure of ['incompatible', 'no-entry', 'empty-entry']) {
    test(`an ordinary plugin ${failure} failure does not disable access`, async () => {
        const register = vi.fn(() => { throw new Error('ordinary failure'); });
        vi.doMock('/api/webplugins/ordinary/web/plugin.js', () => ({ register }));
        await expectPermitted({
            'GET /webplugins': ['ordinary'],
            'GET /webplugins/ordinary/plugin.json': {
                id: 'ordinary', version: '1.0.0',
                oie: { apiMin: failure === 'incompatible' ? '999.0' : undefined },
                client: { entry: failure === 'no-entry' ? null : failure === 'empty-entry' ? '' : 'web/plugin.js' },
            },
        });
        expect(register).not.toHaveBeenCalled();
    });
}
