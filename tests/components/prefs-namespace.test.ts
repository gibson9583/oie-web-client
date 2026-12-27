// @vitest-environment jsdom
import { expect, test } from 'vitest';
import { screen, within } from '@testing-library/react';
import { mountApp } from './app.jsx';
import { action, bundled, fill, show } from './admin-actions.js';

test('system preferences are stored under the per-server, per-user key', async () => {
    await mountApp('/settings?tab=administrator', { plugins: bundled });
    expect((await screen.findByRole('tab', { name: 'Administrator' })).className).toMatch(/active/);
    const label = await show('Dashboard refresh interval (seconds)');
    fill(within(label.parentElement!).getByRole('spinbutton'), '42');
    await action('Save');
    await show(/Preferences saved/);
    expect(localStorage.getItem('webadmin-prefs:e2e-server-1:1')).toContain('"dashboardRefreshSeconds":42');
    expect(localStorage.getItem('webadmin-prefs')).toBeNull();
    expect(localStorage.getItem('webadmin-prefs:e2e-server-1')).toBeNull();
});
