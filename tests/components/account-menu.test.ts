// @vitest-environment jsdom
import { expect, test } from 'vitest';
import { screen, waitFor } from '@testing-library/react';
import { mountApp } from './app.jsx';
import { press } from './editor-controls.js';
import { account, button, bundled, path, show } from './admin-actions.js';

async function select(name: string) {
    const { requests } = await mountApp('/', { plugins: bundled });
    await show('Demo Started');
    await press((await account()).getByRole('menuitem', { name }));
    return requests;
}

test('Sign out returns to the login screen', async () => {
    const requests = await select('Sign out');
    await button('Sign in');
    expect(requests.some(r => r.method === 'POST' && r.path === '/api/users/_logout')).toBe(true);
});

test('Change Password opens the self-service modal for the current user', async () => {
    await select('Change Password');
    await show('Change Password — admin');
});

test('Settings jumps to the Administrator (user prefs) tab, not Server', async () => {
    await select('Settings');
    await screen.findByRole('tab', { name: 'Administrator', selected: true });
    await waitFor(() => expect(screen.getByText('Server Default').closest('select')?.disabled).toBe(false));
    expect(path()).toContain('/settings?tab=administrator');
    expect(document.querySelector('.tab.active')?.textContent).toContain('Administrator');
});
