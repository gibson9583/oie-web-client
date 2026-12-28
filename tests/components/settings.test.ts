// @vitest-environment jsdom
import { expect, test, vi } from 'vitest';
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import type { Platform } from '@oie/web-shell';
import { mountApp } from './app.jsx';
import { labels, open, search } from './palette-actions.js';
import { press, tab, visibleField } from './editor-controls.js';
import { action, button, bundled, path, show } from './admin-actions.js';
import { FIXTURES } from '../../e2e/settings-view-fixtures.js';

const setup = (route = '/settings') => mountApp(route, { fixtures: FIXTURES, plugins: bundled });

test('Settings opens on the Server tab with its task pane and loaded fields', async () => {
    await setup('/');
    await show('Demo Started');
    await action('Settings');
    expect((await screen.findByRole('tab', { name: 'Server' })).className).toMatch(/active/);
    expect(path()).toContain('/settings');
    const field = (await show('Server name')).closest('.field')!;
    expect(field.querySelector('input')?.value).toBe('Primary Engine');
    for (const name of ['Refresh', 'Save', 'Backup Config', 'Restore Config', 'Clear All Statistics']) await button(name);
});

test('switching tabs swaps the task pane without a route change', async () => {
    await setup();
    await button('Clear All Statistics');
    await tab('Administrator');
    await button('Restore Defaults');
    await button('Save');
    expect(screen.queryByRole('button', { name: 'Backup Config' })).toBeNull();
    expect(path()).toContain('/settings');
    await tab('Configuration Map');
    await button('Import Map');
    await button('Export Map');
    expect((await visibleField('table.dt tbody tr input')).value).toBe('db.url');
    await tab('Database Tasks');
    await screen.findByRole('cell', { name: 'Compact tables' });
    await button('Refresh');
    expect(screen.queryByRole('button', { name: 'Save' })).toBeNull();
});

test('Configuration Map accepts held Space in editable cells and guards repeated actions', async () => {
    await setup('/settings?tab=Configuration%20Map');
    const comment = await screen.findByRole('textbox', { name: 'Comment' });
    const row = comment.closest<HTMLElement>('tr[tabindex]')!;
    const value = within(row).getByLabelText('Value');
    const actions = within(row).getByRole('button', { name: 'Row actions' });
    // A canceled keydown prevents the browser from inserting the next space.
    expect(fireEvent.keyDown(comment, { key: ' ', repeat: true })).toBe(true);
    expect(fireEvent.keyDown(comment, { key: 'Enter', repeat: true })).toBe(false);
    for (const target of [row, value, actions]) {
        expect(fireEvent.keyDown(target, { key: ' ', repeat: true })).toBe(false);
        expect(fireEvent.keyDown(target, { key: 'Enter', repeat: true })).toBe(false);
    }
    expect(fireEvent.keyDown(comment, { key: 'Enter', repeat: true, isComposing: true })).toBe(true);
});

test.each(['plugin dialog', 'legacy RBAC editor'])('Keyboard help and focus navigation respect an open %s', async kind => {
    const entry = '/plugins/roles/entry.js';
    vi.doMock(entry, () => ({ register(p: Platform) {
        p.registerSettingsPanel({ label: 'Roles', component() {
            const h = p.React.createElement;
            const controls = [h('input', { 'aria-label': 'Role name' }), h('button', null, 'Cancel')];
            if (kind === 'legacy RBAC editor') {
                return h('div', { className: 'rbac-overlay' }, h('div', { className: 'panel rbac-editor' }, ...controls));
            }
            return h('div', { role: 'dialog', 'aria-label': 'Add role' }, ...controls);
        } });
    } }));
    await mountApp('/settings?tab=Roles', { plugins: [{ id: 'roles', entry }] });
    const name = await screen.findByRole('textbox', { name: 'Role name' });
    const dialog = name.parentElement!;
    const opener = screen.getByRole('tab', { name: 'Roles' });
    const dashboard = await button('Dashboard');
    // jsdom has no layout. Supply boxes only for the dialog and remembered navigation target.
    for (const el of [dialog, dashboard, dashboard.closest('[data-region]')!]) {
        Object.defineProperty(el, 'getClientRects', { value: () => [new DOMRect(0, 0, 100, 20)] });
    }
    const help = await button('Keyboard Shortcuts');
    act(() => help.focus());
    await press(help);
    expect(screen.queryByRole('dialog', { name: 'Keyboard Shortcuts' })).toBeNull();
    expect(document.activeElement).toBe(help);

    act(() => dashboard.focus());
    act(() => opener.focus());
    expect(fireEvent.keyDown(opener, { key: 'k', metaKey: true })).toBe(true);
    expect(fireEvent.keyDown(opener, { key: '?', shiftKey: true })).toBe(true);
    act(() => name.focus());
    expect(fireEvent.keyDown(name, { key: 'F6' })).toBe(true);
    expect(fireEvent.keyDown(name, { key: 'k', ctrlKey: true })).toBe(true);
    expect(document.querySelector('.cmdk')).toBeNull();
    expect(document.activeElement).toBe(name);

    const cancel = within(dialog).getByRole('button', { name: 'Cancel' });
    act(() => cancel.focus());
    expect(fireEvent.keyDown(cancel, { key: '?', shiftKey: true })).toBe(true);
    expect(screen.queryByRole('dialog', { name: 'Keyboard Shortcuts' })).toBeNull();
    expect(document.activeElement).toBe(cancel);

    async function chooseNavigation() {
        dialog.hidden = true;
        act(() => opener.focus());
        await open();
        search('>Focus navigation');
        expect(labels()).toEqual(['Focus navigation']);
        fireEvent.keyDown(document.activeElement!, { key: 'Enter' });
        expect(document.querySelector('.cmdk')).toBeNull();
    }

    await chooseNavigation();
    // A plugin can finish an async read between palette dismissal and dispatch.
    dialog.hidden = false;
    act(() => name.focus());
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
    expect(document.activeElement).toBe(name);

    await chooseNavigation();
    await waitFor(() => expect(document.activeElement).toBe(dashboard));
    act(() => opener.focus());
    expect(fireEvent.keyDown(opener, { key: 'F6' })).toBe(false);
    expect(document.activeElement).toBe(dashboard);
    expect(fireEvent.keyDown(dashboard, { key: '?', shiftKey: true, repeat: true })).toBe(false);
    expect(screen.queryByRole('dialog', { name: 'Keyboard Shortcuts' })).toBeNull();
    expect(fireEvent.keyDown(dashboard, { key: '?', shiftKey: true })).toBe(false);
    await screen.findByRole('dialog', { name: 'Keyboard Shortcuts' });
});

test('Tags tab gates the Remove Tag task on selection', async () => {
    await setup();
    await tab('Tags');
    const inbound = await screen.findByRole('cell', { name: 'Inbound' });
    await button('Add Tag');
    await button('Save');
    expect(screen.queryByRole('button', { name: 'Remove Tag' })).toBeNull();
    await press(inbound);
    await button('Remove Tag');
    await show('Demo Started');
});
