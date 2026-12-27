// @vitest-environment jsdom
import { describe, expect, test, vi } from 'vitest';
import { act, fireEvent, isInaccessible, screen, waitFor, within } from '@testing-library/react';
import { welcomeFixtures, type Stage } from '../../e2e/welcome-fixtures.js';
import type { EngineRequest } from '../engine.js';
import { gate } from '../extract/gate.js';
import { mountApp } from './app.jsx';
import { press } from './editor-controls.js';

const password = 'FirstAcceptedPassword1!';
const user = { id: 1, username: 'admin', custom: 'keep me' };

async function login(fixtures: Record<string, unknown>, currentUser: object = user) {
    let authed = false;
    const app = await mountApp('/', { fixtures: {
        'GET /users/current': () => authed ? { user: currentUser } : { __status: 401 },
        'POST /users/_login': () => { authed = true; return { status: 'SUCCESS' }; },
        ...fixtures,
    } });
    await submitLogin();
    return app;
}

async function submitLogin() {
    const submit = await screen.findByRole('button', { name: 'Sign in' });
    fireEvent.change(screen.getByPlaceholderText('admin'), { target: { value: 'admin' } });
    fireEvent.change(document.querySelector('input[type=password]')!, { target: { value: 'admin' } });
    expect(submit.matches(':disabled')).toBe(false);
    fireEvent.click(submit);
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
for (const status of [401, 421]) {
    for (const stage of stages) {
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
                const wizard = await welcome();
                fillPassword(wizard);
                finish(wizard);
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
}

function pendingLogin(prerequisite: 'firstlogin' | 'notification' | 'scope') {
    for (const status of [401, 421]) {
        for (const failure of [false, true]) {
            const outcome = failure ? 'failure' : 'success';
            const title = prerequisite === 'notification'
                ? `login notification acknowledgement ${status} fences a pending firstlogin ${outcome}`
                : prerequisite === 'scope'
                    ? `login ${status} during a pending preference scope ${outcome} cannot publish a stale user`
                    : `Welcome ${status} during pending firstlogin ${outcome} cannot open a stale wizard`;
            test(title, async () => {
                const read = gate();
                const result = vi.fn(async (ok: string) => {
                    await read.hold();
                    return failure ? { __status: 500 } : ok;
                });
                const notification = prerequisite === 'notification';
                const app = await login({
                    'GET /server/publicSettings': { publicServerSettings: {
                        loginNotificationEnabled: notification, loginNotificationMessage: 'Read this before proceeding.',
                    } },
                    'POST /users/1/notificationAcknowledged': async () => {
                        await read.started;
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
                    await read.started;
                    if (!notification) await expect(app.api.default.get('/server/test-expiry')).rejects.toThrow();
                    await expect.poll(() => observe.mock.calls.length).toBe(1);
                    await act(async () => read.release());
                    await expectUnpublished(app);
                    expect(result).toHaveBeenCalledExactlyOnceWith(prerequisite === 'scope' ? 'scoped-engine' : 'true');
                    expect(app.requests.filter(r => r.method !== 'GET').map(r => r.path))
                        .toEqual(notification ? ['/api/users/_login', '/api/users/1/notificationAcknowledged'] : ['/api/users/_login']);
                } finally { off(); read.release(); }
            });
        }
    }
}

function welcome() {
    return screen.findByRole('dialog', { name: 'Welcome to Open Integration Engine' });
}

function fill(input: HTMLElement, value: string) {
    expect(isInaccessible(input)).toBe(false);
    expect(input.closest(':disabled, [readonly], [inert]')).toBeNull();
    fireEvent.input(input, { target: { value } });
}

function fillPassword(wizard: HTMLElement, value = password) {
    const inputs = Array.from(wizard.querySelectorAll<HTMLInputElement>('input[type=password]'));
    expect(inputs).toHaveLength(2);
    for (const input of inputs) fill(input, value);
    return inputs;
}

function finish(wizard: HTMLElement) {
    const button = within(wizard).getByRole('button', { name: 'Finish' });
    expect(button.matches(':disabled')).toBe(false);
    fireEvent.click(button);
}

async function dismissError(message: string) {
    const dialog = await screen.findByRole('dialog', { name: 'Error' });
    expect(dialog.textContent).toContain(message);
    await press(within(dialog).getAllByRole('button', { name: 'Close' }).at(-1)!);
    await welcome();
}

async function setup(stage: Stage | null, rejected = false) {
    const scenario = welcomeFixtures(stage, rejected);
    const app = await login(scenario.fixtures);
    const wizard = await welcome();
    const firstName = within(wizard).getByText('First Name').closest('.field')!.querySelector('input')!;
    fillPassword(wizard);
    return {
        ...scenario, wizard, firstName,
        complete: async () => {
            finish(wizard);
            await dashboard();
            expect(app.requests.filter(r => r.path.endsWith('/preferences/firstlogin') && r.method === 'PUT')
                .map(r => [r.path, r.body])).toEqual(Array(scenario.calls.preferences).fill(['/api/users/1/preferences/firstlogin', 'false']));
            expect(scenario.calls.logouts).toBe(0);
        },
    };
}

async function dashboard() {
    const row = await screen.findByText('Demo Started');
    expect(isInaccessible(row)).toBe(false);
    expect(row.closest('.shell')).not.toBeNull();
}

for (const stage of ['profile', 'preference'] as const) {
    test(`Welcome retries only unfinished writes after ${stage} failure`, async () => {
        const { wizard, firstName, calls, complete } = await setup(stage);
        fill(firstName, 'Updated');
        finish(wizard);
        await dismissError(`Failed ${stage} write`);
        expect(within(wizard).getByRole('status').textContent).toContain(stage === 'profile'
            ? 'Your password was saved.' : 'Your password and profile were saved.');
        await complete();
        expect(calls.passwords).toEqual([password]);
        expect(calls.profiles).toHaveLength(stage === 'profile' ? 2 : 1);
        expect(calls.profiles.at(-1)).toMatchObject({ id: 1, firstName: 'Updated', unknownProfileField: 'keep me' });
        expect(calls.preferences).toBe(stage === 'preference' ? 2 : 1);
    });
}

for (const scenario of [
    { name: 'retries the selected password after a replacement password response is lost', commit: true, history: false },
    { name: 'blocks stale password completion after a lost response and recovers with a new password', commit: true, history: true },
    { name: 'conservatively retries after a replacement password connection fails before commit', commit: false, history: false },
]) {
    test(`Welcome ${scenario.name}`, async () => {
        const other = 'SecondAcceptedPassword2!';
        const rejected = 'PolicyRejectedPassword3!';
        const recovery = 'FreshRecoveryPassword4!';
        const accepted = new Set<string>();
        const passwords: string[] = [];
        let current = 'OriginalPassword', profiles = 0, preferences = 0;
        await login({
            'GET /users/*/preferences/firstlogin': 'true',
            'PUT /users/1/password': (request: EngineRequest) => {
                const value = String(request.postData());
                passwords.push(value);
                if (value === rejected) return { list: { string: ['Password violates policy'] } };
                if (scenario.history && accepted.has(value)) return { list: { string: ['Password was recently used'] } };
                if (value !== other || scenario.commit) {
                    current = value;
                    accepted.add(value);
                }
                if (value === other) throw new TypeError('connection reset');
                return '';
            },
            'PUT /users/1': () => ++profiles === 1 ? { __status: 500, body: { message: 'Profile write failed' } } : '',
            'PUT /users/1/preferences/firstlogin': () => { preferences++; return ''; },
        });
        const wizard = await welcome();
        const submit = (value: string) => {
            fillPassword(wizard, value);
            finish(wizard);
        };
        submit(password);
        await dismissError('Profile write failed');
        submit(other);
        await dismissError('connection reset');
        expect(current).toBe(scenario.commit ? other : password);
        if (scenario.history) {
            for (const [value, message] of [
                [other, 'Password was recently used'],
                [rejected, 'Password violates policy'],
                [password, 'Password was recently used'],
            ]) {
                submit(value);
                await dismissError(message);
                expect(document.querySelector('.shell')).toBeNull();
                expect(profiles).toBe(1);
                expect(preferences).toBe(0);
            }
            expect(current).toBe(other);
            expect(passwords).toEqual([password, other, other, rejected, password]);
        }
        submit(scenario.history ? recovery : password);
        await dashboard();
        expect(current).toBe(scenario.history ? recovery : password);
        expect(passwords).toEqual(scenario.history
            ? [password, other, other, rejected, password, recovery] : [password, other, password]);
        expect(profiles).toBe(2);
        expect(preferences).toBe(1);
    });
}

test('Welcome restores the selected profile after a replacement profile response is lost', async () => {
    let current = 'Original', preferences = 0;
    const profiles: string[] = [];
    const passwords: string[] = [];
    const { store } = await login({
        'GET /users/*/preferences/firstlogin': 'true',
        'PUT /users/1/password': (request: EngineRequest) => { passwords.push(String(request.postData())); return ''; },
        'PUT /users/1': (request: EngineRequest) => {
            current = request.postDataJSON().user.firstName;
            profiles.push(current);
            if (current === 'Profile B') throw new TypeError('connection reset');
            return '';
        },
        'PUT /users/1/preferences/firstlogin': () => ++preferences === 1
            ? { __status: 500, body: { message: 'Preference write failed' } } : '',
    }, { id: 1, username: 'admin', firstName: current });
    const wizard = await welcome();
    fillPassword(wizard);
    const submit = (name: string) => {
        fill(within(wizard).getByText('First Name').closest('.field')!.querySelector('input')!, name);
        finish(wizard);
    };
    submit('Profile A');
    await dismissError('Preference write failed');
    submit('Profile B');
    await dismissError('connection reset');
    submit('Profile A');
    await dashboard();
    expect(current).toBe('Profile A');
    expect(store.getState('user').firstName).toBe(current);
    expect(profiles).toEqual(['Profile A', 'Profile B', 'Profile A']);
    expect(passwords).toEqual([password]);
    expect(preferences).toBe(2);
});

test('Welcome saves edited profile fields after a partial completion', async () => {
    const { wizard, firstName, calls, failNext, complete } = await setup('preference');
    fill(firstName, 'First profile');
    finish(wizard);
    await dismissError('Failed preference write');
    fill(firstName, 'Corrected profile');
    fill(wizard.querySelector('textarea')!, '  Description whitespace remains  \n');
    failNext('profile');
    finish(wizard);
    await dismissError('Failed profile write');
    expect(within(wizard).getByRole('status').textContent).toBe('Your password was saved. Select Finish to retry the remaining changes.');
    await complete();
    expect(calls.passwords).toEqual([password]);
    expect(calls.profiles.map(profile => profile.firstName)).toEqual(['First profile', 'Corrected profile', 'Corrected profile']);
    expect(calls.profiles[1].description).toBe('  Description whitespace remains  \n');
    expect(calls.preferences).toBe(2);
});

for (const rejected of [false, true]) {
    test(`Welcome retries a password ${rejected ? 'policy rejection' : 'failed response'} without accepting a receipt`, async () => {
        const { wizard, calls, complete } = await setup(rejected ? null : 'password', rejected);
        finish(wizard);
        await dismissError(rejected ? 'Password was rejected' : 'Failed password write');
        expect(calls.profiles).toHaveLength(0);
        expect(calls.preferences).toBe(0);
        await complete();
        expect(calls.passwords).toEqual([password, password]);
        expect(calls.profiles).toHaveLength(1);
        expect(calls.preferences).toBe(1);
    });
}

test('Welcome permits an intentional new password and retains the last confirmed receipt after policy rejection', async () => {
    const { wizard, calls, failNext, rejectNextPassword, complete } = await setup('profile');
    const other = 'SecondAcceptedPassword2!';
    finish(wizard);
    await dismissError('Failed profile write');
    rejectNextPassword();
    fillPassword(wizard, other);
    finish(wizard);
    await dismissError('Password was rejected');
    fillPassword(wizard);
    failNext('profile');
    finish(wizard);
    await dismissError('Failed profile write');
    expect(calls.passwords).toEqual([password, other]);
    fillPassword(wizard, other);
    await complete();
    expect(calls.passwords).toEqual([password, other, other]);
    expect(calls.preferences).toBe(1);
});

test('Welcome re-arms session expiry for consecutive authenticated attempts', async () => {
    const app = await login({ 'GET /users/*/preferences/firstlogin': { __status: 401 } });
    await expectUnpublished(app);
    await submitLogin();
    await expectUnpublished(app);
    expect(app.requests.filter(r => r.path === '/api/users/_login')).toHaveLength(2);
    expect(app.requests.filter(r => r.path.endsWith('/preferences/firstlogin'))).toHaveLength(2);
});

pendingLogin('firstlogin');

async function pendingPassword(status?: number) {
    const requirements = gate();
    const write = gate();
    const app = await login({
        'GET /users/*/preferences/firstlogin': 'true',
        'GET /server/passwordRequirements': async () => {
            if (!status) return {};
            await requirements.hold();
            return { __status: status };
        },
        'PUT /users/1/password': async () => { await write.hold(); return ''; },
    });
    try {
        const wizard = await welcome();
        const value = status ? 'FirstPassword1!' : password;
        fillPassword(wizard, value);
        finish(wizard);
        await write.started;
        if (status) {
            await requirements.started;
            await act(async () => requirements.release());
        } else await act(async () => { await expect(app.api.default.get('/session-expiry-probe')).rejects.toThrow(); });
        await expectUnpublished(app);
        await act(async () => write.release());
        await expectUnpublished(app);
        expect(app.requests.filter(r => r.method !== 'GET').map(r => r.path))
            .toEqual(['/api/users/_login', '/api/users/1/password']);
        expect(app.requests.find(r => r.path === '/api/users/1/password')?.body).toBe(value);
        expect(app.requests.some(r => r.path === '/api/server/id')).toBe(false);
        expect(screen.queryByText('Welcome — your account is ready')).toBeNull();
    } finally { requirements.release(); write.release(); }
}

test('Welcome expiry closes an in-flight password dialog and discards its late continuation', () => pendingPassword());

describe('login prerequisite session fencing', () => {
    pendingLogin('notification');
    pendingLogin('scope');

    for (const status of [401, 421]) {
        test(`login public settings ${status} prevents setup and shell publication`, async () => {
            const app = await login({ 'GET /server/publicSettings': { __status: status } });
            await expectUnpublished(app);
            expect(app.requests.some(r => r.path === '/api/server/publicSettings')).toBe(true);
            expect(app.requests.filter(r => r.method !== 'GET' || r.path.endsWith('/preferences/firstlogin') || r.path === '/api/server/id')
                .map(r => r.path)).toEqual(['/api/users/_login']);
        });

        test(`Welcome password requirements ${status} closes the dialog and fences a late password write`, () => pendingPassword(status));
    }

    for (const stage of ['publicSettings', 'firstlogin', 'scope']) {
        test(`login tolerates a non-authentication failure at ${stage}`, async () => {
            const failed = vi.fn(() => ({ __status: 500 }));
            await login({
                'GET /server/publicSettings': stage === 'publicSettings' ? failed : { publicServerSettings: { loginNotificationEnabled: false } },
                'GET /users/*/preferences/firstlogin': stage === 'firstlogin' ? failed : 'false',
                'GET /server/id': stage === 'scope' ? failed : 'engine',
            });
            await waitFor(() => expect(document.querySelector('.statusbar')?.textContent).toContain('as admin'));
            await dashboard();
            expect(failed).toHaveBeenCalled();
        });
    }
});

describe('Welcome retry and dialog parity', () => {
    for (const status of [401, 421]) {
        test(`Welcome password requirements ${status} closes an idle dialog without saving or logging out`, async () => {
            const requirements = gate();
            const app = await login({
                'GET /users/*/preferences/firstlogin': 'true',
                'GET /server/passwordRequirements': async () => { await requirements.hold(); return { __status: status }; },
            });
            try {
                const inputs = fillPassword(await welcome(), 'WelcomeReviewPassword1!');
                await requirements.started;
                await act(async () => requirements.release());
                await expectUnpublished(app);
                expect(inputs.map(input => input.value)).toEqual(['', '']);
                expect(app.requests.filter(r => r.method !== 'GET').map(r => r.path)).toEqual(['/api/users/_login']);
            } finally { requirements.release(); }
        });
    }
});
