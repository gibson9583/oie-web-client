// @vitest-environment jsdom
import { expect, test, vi } from 'vitest';
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { mountApp } from './app.jsx';

const password = 'FirstAcceptedPassword1!';
const user = { id: 1, username: 'admin', custom: 'keep me' };

async function login(fixtures: Record<string, unknown>) {
    let authed = false;
    const app = await mountApp('/', { fixtures: {
        'GET /users/current': () => authed ? { user } : { __status: 401 },
        'POST /users/_login': () => { authed = true; return { status: 'SUCCESS' }; },
        ...fixtures,
    } });
    const submit = await screen.findByRole('button', { name: 'Sign in' });
    fireEvent.change(screen.getByPlaceholderText('admin'), { target: { value: 'admin' } });
    fireEvent.change(document.querySelector('input[type=password]')!, { target: { value: 'admin' } });
    fireEvent.click(submit);
    return app;
}

async function expectUnpublished(app: Awaited<ReturnType<typeof login>>) {
    await waitFor(() => {
        const signIn = screen.getByRole('button', { name: 'Sign in' }) as HTMLButtonElement;
        expect(signIn.disabled).toBe(false);
        expect(document.querySelector('.shell, [role=dialog]')).toBeNull();
    });
    expect(app.store.getState('user')).toBeFalsy();
    expect(app.store.scopedKey('probe')).not.toContain('scoped-engine');
}

const stages = ['firstlogin', 'password', 'profile', 'preference', 'scope'];
for (const [status, stage] of [
    [401, 'password'], [401, 'preference'], [401, 'scope'],
    [421, 'firstlogin'], [421, 'profile'], [421, 'preference'],
] as const) {
    test(`Welcome ${status} at ${stage} ends login before later writes or shell publication`, async () => {
        const calls: string[] = [];
        const result = (name: string, ok = '') => {
            calls.push(name);
            return name === stage ? { __status: status } : ok;
        };
        const app = await login({
            'GET /users/*/preferences/firstlogin': () => result('firstlogin', 'true'),
            'PUT /users/1/password': () => result('password'),
            'PUT /users/1': () => result('profile'),
            'PUT /users/1/preferences/firstlogin': () => result('preference'),
            'GET /server/id': () => result('scope', 'scoped-engine'),
            'POST /users/_logout': () => result('logout'),
        });
        if (stage !== 'firstlogin') {
            const wizard = await screen.findByRole('dialog', { name: 'Welcome to Open Integration Engine' });
            const fields = wizard.querySelectorAll('input[type=password]');
            expect(fields.length).toBe(2);
            for (const input of fields) fireEvent.input(input, { target: { value: password } });
            fireEvent.click(within(wizard).getByRole('button', { name: 'Finish' }));
        }
        await expect.poll(() => calls).toContain(stage);
        await expectUnpublished(app);
        expect(calls).toEqual(stages.slice(0, stages.indexOf(stage) + 1));
        const puts = app.requests.filter(req => req.method === 'PUT');
        expect(puts.map(req => req.path)).toEqual([
            '/api/users/1/password', '/api/users/1', '/api/users/1/preferences/firstlogin',
        ].slice(0, stages.indexOf(stage)));
        if (puts[0]) expect(puts[0].body).toBe(password);
        if (puts[1]) expect(JSON.parse(String(puts[1].body))).toMatchObject({ user });
        if (puts[2]) expect(puts[2].body).toBe('false');
    });
}

for (const status of [401, 421]) {
    const failure = status === 401;
    const outcome = failure ? 'failure' : 'success';
    for (const prerequisite of ['firstlogin', 'notification', 'scope']) {
        const title = prerequisite === 'notification'
            ? `login notification acknowledgement ${status} fences a pending firstlogin ${outcome}`
            : prerequisite === 'scope'
                ? `login ${status} during a pending preference scope ${outcome} cannot publish a stale user`
                : `Welcome ${status} during pending firstlogin ${outcome} cannot open a stale wizard`;
        test(title, async () => {
            let release!: () => void;
            const held = new Promise<void>(resolve => { release = resolve; });
            let pending!: () => void;
            const started = new Promise<void>(resolve => { pending = resolve; });
            const result = vi.fn(async (ok: string) => {
                pending();
                await held;
                return failure ? { __status: 500 } : ok;
            });
            const notification = prerequisite === 'notification';
            const app = await login({
                'GET /server/publicSettings': { publicServerSettings: {
                    loginNotificationEnabled: notification, loginNotificationMessage: 'Read this before proceeding.',
                } },
                'POST /users/1/notificationAcknowledged': async () => {
                    await started;
                    return { __status: status };
                },
                'GET /users/*/preferences/firstlogin': () => prerequisite === 'scope' ? 'false' : result('true'),
                'GET /server/id': () => result('scoped-engine'),
                'GET /server/test-expiry': { __status: status },
            });
            const observe = vi.fn();
            const off = status === 401 ? app.api.onSessionExpired(observe) : app.api.onEngineUnknown(observe);
            try {
                if (notification) {
                    const dialog = await screen.findByRole('dialog', { name: 'Login Notification' });
                    fireEvent.click(within(dialog).getByRole('button', { name: 'I Accept' }));
                }
                await started;
                if (!notification) await expect(app.api.default.get('/server/test-expiry')).rejects.toThrow();
                await expect.poll(() => observe.mock.calls.length).toBe(1);
                await act(async () => { release(); await held; });
                await expectUnpublished(app);
                expect(result).toHaveBeenCalledExactlyOnceWith(prerequisite === 'scope' ? 'scoped-engine' : 'true');
                expect(app.requests.filter(r => r.method !== 'GET').map(r => r.path))
                    .toEqual(notification ? ['/api/users/_login', '/api/users/1/notificationAcknowledged'] : ['/api/users/_login']);
            } finally { off(); release(); }
        });
    }
}
