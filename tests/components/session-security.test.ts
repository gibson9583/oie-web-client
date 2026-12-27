// @vitest-environment jsdom
import { expect, test, vi } from 'vitest';
import { act, screen } from '@testing-library/react';
import { mountApp } from './app.jsx';
import { press } from './editor-controls.js';
import { account, bundled, visible } from './admin-actions.js';

for (const exit of ['expiry', 'logout', 'idle']) {
    test(`channel credentials are discarded without persistence on ${exit}`, async () => {
        let expired = false;
        if (exit === 'idle') vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval', 'setTimeout', 'clearTimeout'] });
        const { store, expire } = await mountApp('/channels', { plugins: bundled, fixtures: {
            'GET /users/current': () => expired ? { __status: 401 } : { user: { id: 1, username: 'admin' } },
            'GET /server/publicSettings': { publicSettings: {
                administratorAutoLogoutIntervalEnabled: exit === 'idle', administratorAutoLogoutIntervalField: '1'
            } }
        } });
        await vi.waitFor(() => visible(screen.getByText('Demo Started')), { timeout: 4000 });
        act(() => {
            store.setState('editingChannel', { id: 'synthetic', sourceConnector: { properties: { password: 'SYNTHETIC-DB-SECRET' } } });
            store.setState('editingChannelDirty', true);
        });
        if (exit === 'expiry') {
            expired = true;
            await expire('/users/current');
        } else if (exit === 'logout') {
            await press((await account()).getByRole('menuitem', { name: 'Sign out' }));
        } else {
            await act(async () => { await vi.advanceTimersByTimeAsync(90_000); });
        }
        visible(document.querySelector<HTMLInputElement>('input[type=password]')!);
        expect(store.getState('editingChannel')).toBeNull();
        expect(JSON.stringify(localStorage)).not.toContain('SYNTHETIC-DB-SECRET');
        expect(JSON.stringify(sessionStorage)).not.toContain('SYNTHETIC-DB-SECRET');
    });
}
