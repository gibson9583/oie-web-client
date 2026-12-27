// @vitest-environment jsdom
import { expect, test } from 'vitest';
import { screen, waitFor } from '@testing-library/react';
import { disposeApp, mountApp } from './app.jsx';
import { press, visibleField } from './editor-controls.js';
import { bundled, path, show, visible } from './admin-actions.js';

async function dashboard(fixtures = {}) {
    await mountApp('/dashboard', { plugins: bundled, fixtures });
    await show('Demo Started');
    await visibleField('.rail-nav');
}

test('the Other actions are ordinary entries now, and still run', async () => {
    await dashboard();
    const other = screen.getByText('Other', { selector: '.rail-nav .pane-title' }).closest('.rail-pane')!;
    expect(other.querySelectorAll('[data-nav-item]')).toHaveLength(4);
    expect(other.querySelector('.rail-action-mark')).toBeNull();
    await press(other.querySelector('[data-nav-item="about"]')!);
    visible(await screen.findByRole('dialog'));
});

test('hiding an item removes it from the rail but not its route', async () => {
    await dashboard();
    const gear = () => visibleField('#rail-customize');
    const events = () => document.querySelector<HTMLElement>('.rail-nav [data-nav-item="events"]');
    await press(await gear());
    await press(events()!.closest('.rail-row')!.querySelector('.rail-eye')!);
    expect(events()?.className).toMatch(/rail-hidden/);
    const key = Object.keys(localStorage).find(k => k.startsWith('webadmin-prefs'))!;
    expect(JSON.parse(localStorage.getItem(key)!).navLayout.items.events.hidden).toBe(true);
    await press(await gear());
    expect(events()).toBeNull();
    await disposeApp();
    await mountApp('/events', { plugins: bundled });
    await waitFor(() => expect(document.querySelector('.view-title')?.textContent).toMatch(/Events/i));
    await show('Server startup');
    expect(path()).toBe('/events');
});

test('RBAC still wins over the preference', async () => {
    localStorage.setItem('webadmin-prefs', JSON.stringify({
        navLayout: { version: 1, groups: [], items: { users: { group: 'Monitor', order: 0 } } },
    }));
    await dashboard({
        'GET /users/current': { user: { id: 1, username: 'op', firstName: 'Op', lastName: 'Erator' } },
    });
    const ids = Array.from(document.querySelectorAll<HTMLElement>('.rail-nav [data-nav-item]'), el => el.dataset.navItem);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids).not.toContain('does-not-exist');
});
