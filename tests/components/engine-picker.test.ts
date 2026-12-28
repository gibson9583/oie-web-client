// @vitest-environment jsdom
import { describe, expect, test, vi } from 'vitest';
import { act, screen } from '@testing-library/react';
import { mountApp } from './app.jsx';
import { visibleField } from './editor-controls.js';
import { account, button, bundled, fill, login, path, visible } from './admin-actions.js';

describe('engine picker', () => {
    const TWO_ENGINES = {
        engines: [
            { key: 'k:production', name: 'Production' },
            { key: 'k:staging', name: 'Staging' },
        ],
        devMode: false,
        version: '0.1.0',
    };
    const single = { engines: [{ key: 'k:only', name: 'Only' }], devMode: false };

    async function signedOut(config: object) {
        await mountApp('/', { config, fixtures: { 'GET /users/current': { __status: 401 } } });
        visible(await button('Sign in'));
    }

    test('multiple engines show a dropdown by name', async () => {
        await signedOut(TWO_ENGINES);
        const picker = await visibleField<HTMLSelectElement>('.login-card select');
        expect(Array.from(picker.options, option => option.textContent)).toEqual(['Production', 'Staging']);
        expect(screen.queryByText('Custom URL…')).toBeNull();
    });

    test('single engine hides the picker (just user/password)', async () => {
        await signedOut(single);
        expect(document.querySelector('.login-card select')).toBeNull();
    });

    test('devMode offers a Custom URL option that reveals a URL field', async () => {
        await signedOut({ engines: [{ key: 'k:prod', name: 'Prod' }], devMode: true });
        const picker = await visibleField<HTMLSelectElement>('.login-card select');
        expect(screen.queryByPlaceholderText('https://host:8443')).toBeNull();
        fill(picker, 'custom');
        fill(await screen.findByPlaceholderText('https://host:8443'), 'localhost:8443');
        await login();
        expect((await visibleField('.login-error')).textContent).toBe('Enter a full engine URL, e.g. https://host:8443.');
    });

    test('a mid-session ENGINE_UNKNOWN refusal drops the tab to the login screen', async () => {
        vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval', 'setTimeout', 'clearTimeout'] });
        let refused = false;
        await mountApp('/', { config: TWO_ENGINES, plugins: bundled, intercept: () => {
            if (refused) return Response.json({
                error: 'ENGINE_UNKNOWN', message: 'The selected engine is no longer available on this server. Choose an engine and sign in again.',
            }, { status: 421 });
        } });
        await vi.waitFor(() => {
            expect(path()).toBe('/dashboard');
            for (const name of ['Demo Started', 'Demo Stopped']) {
                visible(screen.getByText(name).closest<HTMLElement>('tr, [role="row"]')!);
            }
        }, { timeout: 4000 });
        refused = true;
        await act(async () => { await vi.advanceTimersByTimeAsync(15_000); });
        visible(screen.getByRole('button', { name: 'Sign in' }));
        expect(document.querySelector('.login-notice')?.textContent).toBe(
            'The engine you were signed in to is no longer available — choose an engine and sign in again.');
    });

    test('account menu offers Switch Engine when more than one engine', async () => {
        await mountApp('/', { config: TWO_ENGINES, plugins: bundled });
        await screen.findByText('Demo Started');
        visible((await account()).getByRole('menuitem', { name: 'Switch Engine' }));
    });

    test('account menu hides Switch Engine with a single engine', async () => {
        await mountApp('/', { config: single, plugins: bundled });
        await screen.findByText('Demo Started');
        const menu = await account();
        visible(screen.getByRole('menu'));
        expect(menu.queryByRole('menuitem', { name: 'Switch Engine' })).toBeNull();
    });
});
