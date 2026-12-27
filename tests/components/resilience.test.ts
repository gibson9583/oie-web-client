// @vitest-environment jsdom
import { describe, expect, test } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import { mountApp } from './app.jsx';
import { press, visibleField } from './editor-controls.js';
import { action, show } from './admin-actions.js';

describe('an engine endpoint that fails', () => {
    test('a 500 on a view load is reported, dismissible, and the shell survives', async () => {
        await mountApp('/events', { fixtures: { 'GET /events': { __status: 500, body: { message: 'database gone' } } } });
        await visibleField('.shell');
        const modal = await screen.findByRole('dialog');
        expect(modal.textContent).toContain('Event search failed');
        await press(within(modal).getByText('Close', { selector: 'button.btn-primary' }));
        expect(screen.queryByRole('dialog')).toBeNull();
        await visibleField('.topbar');
        await action('Dashboard');
        await show('Demo Started');
    });
});

describe('connection status in the status bar', () => {
    test('an engine that stops answering is reported while the browser stays online', async () => {
        let refused = false;
        await mountApp('/dashboard', { intercept: () => {
            if (refused) throw new TypeError('connection refused');
        } });
        await show('Demo Started');
        refused = true;
        await action('Refresh');
        await waitFor(() => expect(document.querySelector('.statusbar')?.textContent).toContain('Engine unreachable'));
        expect(navigator.onLine).toBe(true);
        expect(document.querySelector('.statusbar .pip')?.className).toMatch(/\bwarn\b/);
        await visibleField('.status-retry');
        refused = false;
        await action('Refresh');
        const { queryClient } = await import('../../web-administrator/client/react/queries.js');
        await waitFor(() => {
            expect(queryClient.isFetching()).toBe(0);
            expect(document.querySelector('.statusbar .pip')?.className).toMatch(/\bok\b/);
        });
    });

    test('healthy: identity up top, an ok pip down below', async () => {
        await mountApp('/dashboard');
        await show('Demo Started');
        await waitFor(() => expect(document.querySelector('.server-chip')?.textContent).toContain('E2E Engine'));
        expect(document.querySelector('.server-chip .pip')).toBeNull();
        expect(document.querySelector('.statusbar .pip')?.className).toMatch(/\bok\b/);
        expect(document.querySelector('.statusbar')?.textContent).toContain('test - E2E Engine as admin');
    });
});
