// @vitest-environment jsdom
import { describe, expect, test } from 'vitest';
import { within } from '@testing-library/react';
import { mountApp } from './app.jsx';
import { visibleField } from './editor-controls.js';
import { button, choose, dialog, login, show } from './admin-actions.js';

describe('login', () => {
    test('a grace-period login opens the change-password dialog with the engine message, like Swing', async () => {
        let authed = false;
        await mountApp('/', { fixtures: {
            'GET /users/current': () => authed ? { user: { id: 1, username: 'admin' } } : { __status: 401 },
            'POST /users/_login': () => { authed = true; return { status: 'SUCCESS_GRACE_PERIOD', message: 'Your password expires in 3 days.' }; },
        } });
        await login();
        const modal = await dialog('Change Password — admin');
        expect(within(modal).getByRole('alert').textContent).toBe('Your password expires in 3 days.');
        await choose('Change Password — admin', 'Cancel');
        await visibleField('.shell');
        await show('Demo Started');
    });

    test('an MFA login with no matching web authenticator shows a clear message', async () => {
        await mountApp('/', { fixtures: {
            'GET /users/current': { __status: 401 },
            'POST /users/_login': {
                status: 'FAIL', message: 'Enter your authentication code.',
                clientPluginClass: 'com.acme.mirth.totp.TotpAuthenticationClientPlugin',
            },
        } });
        await login();
        await show(/multi-factor login method that is not available/i);
        await button('Sign in');
    });

    test('shows an error on bad credentials', async () => {
        await mountApp('/', { fixtures: {
            'GET /users/current': { __status: 401 }, 'POST /users/_login': { status: 'FAIL' },
        } });
        await login('admin', 'wrong');
        await show('Invalid username or password.');
        await button('Sign in');
    });
});
