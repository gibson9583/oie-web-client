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
    test('healthy: identity up top, an ok pip down below', async () => {
        await mountApp('/dashboard');
        await show('Demo Started');
        await waitFor(() => expect(document.querySelector('.server-chip')?.textContent).toContain('E2E Engine'));
        expect(document.querySelector('.server-chip .pip')).toBeNull();
        expect(document.querySelector('.statusbar .pip')?.className).toMatch(/\bok\b/);
        expect(document.querySelector('.statusbar')?.textContent).toContain('test - E2E Engine as admin');
    });
});
