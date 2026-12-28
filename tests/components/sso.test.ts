// @vitest-environment jsdom
import { describe, expect, test } from 'vitest';
import { screen } from '@testing-library/react';
import { mountApp } from './app.jsx';
import { visibleField } from './editor-controls.js';

describe('SSO through the engine', () => {
    test('an engine without the extension offers local sign-in only', async () => {
        const { requests } = await mountApp('/', { fixtures: {
            'GET /users/current': { __status: 401 }, 'GET /extensions/oidcauth/public': { __status: 404 },
        } });
        await visibleField('input[type=password]');
        expect(requests.some(r => r.path === '/api/extensions/oidcauth/public')).toBe(true);
        expect(screen.queryByRole('button', { name: /Sign in with/ })).toBeNull();
    });
});
