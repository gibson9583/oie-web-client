// @vitest-environment jsdom
import { expect, test, vi } from 'vitest';
import { act, screen } from '@testing-library/react';
import { mountApp } from './app.jsx';

const policy = { administratorAutoLogoutIntervalEnabled: true, administratorAutoLogoutIntervalField: '1' };

test('F13: a transient policy read recovers without restarting the idle deadline', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval', 'setTimeout', 'clearTimeout'] });
    let reads = 0, logouts = 0;
    await mountApp('/users', { fixtures: {
        'GET /server/publicSettings': () => ++reads === 1 ? { __status: 503 } : policy,
        'POST /users/_inactivityLogout': () => { logouts++; return ''; },
    } });
    await vi.waitFor(() => screen.getByRole('button', { name: 'New User' }), { timeout: 4000 });
    await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });
    expect(reads).toBeGreaterThan(1);
    expect(screen.getByRole('button', { name: 'Sign in' })).toBeTruthy();
    expect(logouts).toBe(1);
});
