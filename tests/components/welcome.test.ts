// @vitest-environment jsdom
import { describe, expect, test } from 'vitest';
import { screen, within } from '@testing-library/react';
import { mountApp } from './app.jsx';
import { press, visibleField } from './editor-controls.js';
import { choose, dialog, fill, login, show } from './admin-actions.js';

describe('first-login welcome wizard', () => {
    const title = 'Welcome to Open Integration Engine';

    async function signIn(first: boolean, fixtures = {}) {
        let authed = false;
        const app = await mountApp('/', { fixtures: {
            'GET /users/current': () => authed ? { user: { id: 1, username: 'admin' } } : { __status: 401 },
            'POST /users/_login': () => { authed = true; return { status: 'SUCCESS' }; },
            'GET /users/*/preferences/firstlogin': String(first),
            ...fixtures,
        } });
        await login();
        return app;
    }

    async function finish(password: string, confirm: string) {
        const wizard = await dialog(title);
        const fields = wizard.querySelectorAll<HTMLInputElement>('input[type=password]');
        fill(fields[0], password);
        fill(fields[1], confirm);
        await press(within(wizard).getByRole('button', { name: 'Finish' }));
    }

    async function cancel(reason: string) {
        await choose(reason, 'Close');
        await choose(title, 'Close');
        await show('Sign-in canceled — set a new password to continue.');
    }

    test('mismatched passwords keep the wizard open', async () => {
        await signIn(true);
        await finish('S3cretPass!', 'different');
        await show('Passwords do not match');
        expect(screen.getByText(title).closest('.modal')?.getAttribute('data-state')).toBe('open');
        await cancel('Warning');
    });

    test('a password the engine policy rejects keeps the wizard open', async () => {
        const message = 'Password is too short. Minimum length is 15 characters';
        const { requests } = await signIn(true, { 'PUT /users/*/password': { list: { string: [message] } } });
        await finish('123', '123');
        await show(new RegExp(message));
        expect(screen.getByText(title).closest('.modal')?.getAttribute('data-state')).toBe('open');
        expect(requests.some(r => r.method === 'PUT' && r.path.endsWith('/preferences/firstlogin'))).toBe(false);
        await cancel('Error');
    });

    test('no wizard once first-login is complete', async () => {
        await signIn(false);
        await visibleField('.shell');
        await show('Dashboard Tasks');
        await show('Demo Started');
        expect(screen.queryByText(title)).toBeNull();
    });
});
