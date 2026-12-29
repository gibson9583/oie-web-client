// @vitest-environment jsdom
import { expect, test, vi } from 'vitest';
import { act, fireEvent, screen, waitFor } from '@testing-library/react';
import { disposeApp, mountApp } from './app.jsx';
import { press, visibleField } from './editor-controls.js';
import { bundled, path, show, visible } from './admin-actions.js';
import { labels, open, search } from './palette-actions.js';

async function dashboard(fixtures = {}) {
    await mountApp('/dashboard', { plugins: bundled, fixtures });
    await show('Demo Started');
    await visibleField('.rail-nav');
}

for (const collapsed of [false, true]) {
    test(`opening the compact drawer and pressing Escape preserves the ${collapsed ? 'collapsed' : 'expanded'} desktop rail`, async () => {
        await dashboard();
        const toggle = await visibleField<HTMLButtonElement>('.rail-toggle');
        await press(toggle);
        if (!collapsed) await press(toggle);
        const key = 'oie-rail-collapsed:e2e-server-1:1';
        const saved = collapsed ? '1' : '0';
        expect(localStorage.getItem(key)).toBe(saved);

        vi.stubGlobal('matchMedia', (query: string) => ({ matches: query === '(max-width: 768px)' }));
        if (!collapsed) await press(await visibleField('.rail-backdrop'));
        expect(toggle.getAttribute('aria-expanded')).toBe('false');
        await press(toggle);
        const item = await visibleField<HTMLButtonElement>('.rail [data-nav-item]');
        await waitFor(() => expect(document.activeElement).toBe(item));
        expect(toggle.getAttribute('aria-expanded')).toBe('true');
        expect(localStorage.getItem(key)).toBe(saved);
        fireEvent.keyDown(item, { key: 'Escape' });
        expect(document.activeElement).toBe(toggle);
        expect(toggle.getAttribute('aria-expanded')).toBe('false');
        expect(localStorage.getItem(key)).toBe(saved);

        await disposeApp();
        await dashboard();
        expect(document.querySelector('.rail-toggle')?.getAttribute('aria-expanded')).toBe(String(!collapsed));
    });
}

test('compact Customize lets Escape cancel a rename before closing the drawer', async () => {
    await dashboard();
    vi.stubGlobal('matchMedia', (query: string) => ({ matches: query === '(max-width: 768px)' }));
    const toggle = await visibleField<HTMLButtonElement>('.rail-toggle');
    const gear = await visibleField<HTMLButtonElement>('#rail-customize');
    const item = await visibleField<HTMLButtonElement>('.rail [data-nav-item]');
    await press(gear);
    await press(item);
    const name = await screen.findByRole('textbox', { name: 'Item name' });
    fireEvent.keyDown(name, { key: 'Escape' });
    await waitFor(() => expect(document.activeElement).toBe(document.querySelector('.rail [data-nav-item]')));
    act(() => gear.focus());
    fireEvent.keyDown(gear, { key: 'Escape', isComposing: true });
    expect(document.activeElement).toBe(gear);
    expect(gear.getAttribute('aria-pressed')).toBe('true');
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    fireEvent.keyDown(gear, { key: 'Escape' });
    expect(document.activeElement).toBe(toggle);
    expect(gear.getAttribute('aria-pressed')).toBe('false');
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
});

test('the palette can start compact Customize and moving focus outside keeps the drawer closed', async () => {
    await dashboard();
    const toggle = await visibleField<HTMLButtonElement>('.rail-toggle');
    const gear = await visibleField<HTMLButtonElement>('#rail-customize');
    await press(toggle);
    vi.stubGlobal('matchMedia', (query: string) => ({ matches: query === '(max-width: 768px)' }));
    fireEvent(window, new CustomEvent('webadmin:customize-nav'));
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    expect(gear.getAttribute('aria-pressed')).toBe('true');
    act(() => gear.focus());
    act(() => toggle.focus());
    expect(document.activeElement).toBe(toggle);
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    expect(gear.getAttribute('aria-pressed')).toBe('false');
});

test('the Other actions are ordinary entries now, and still run', async () => {
    await dashboard();
    const other = screen.getByText('Other', { selector: '.rail-nav .pane-title' }).closest('.rail-pane')!;
    expect(Array.from(other.querySelectorAll<HTMLElement>('[data-nav-item]'), el => el.dataset.navItem))
        .toEqual(['rest-api', 'keyboard-help', 'about', 'homepage', 'report-issue']);
    expect(other.querySelector('.rail-action-mark')).toBeNull();
    await press(other.querySelector('[data-nav-item="about"]')!);
    visible(await screen.findByRole('dialog'));
});

test('Keyboard Shortcuts stays available as a single palette command when hidden in the rail', async () => {
    await dashboard();
    const help = await visibleField<HTMLButtonElement>('.rail [data-nav-item="keyboard-help"]');
    expect(help.getAttribute('aria-label')).toBe('Keyboard Shortcuts');
    expect(document.querySelector('.topbar [aria-label="Keyboard shortcuts" i]')).toBeNull();
    const gear = await visibleField('#rail-customize');
    await press(gear);
    await press(help.closest('.rail-row')!.querySelector('.rail-eye')!);
    await press(gear);
    expect(document.querySelector('.rail [data-nav-item="keyboard-help"]')).toBeNull();
    await open();
    for (const prefix of ['', '/', '>']) {
        search(prefix + 'Keyboard Shortcuts');
        expect(labels()).toEqual(['Keyboard Shortcuts']);
    }
    await press(await visibleField('.cmdk-opt'));
    visible(await screen.findByRole('dialog', { name: 'Keyboard Shortcuts' }));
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
