// @vitest-environment jsdom
import { expect, test } from 'vitest';
import { screen } from '@testing-library/react';
import { mountApp } from './app.jsx';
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
