// @vitest-environment jsdom
import { expect, test } from 'vitest';
import { fireEvent, isInaccessible, screen, waitFor, within } from '@testing-library/react';
import type { EngineRequest } from '../engine.js';
import { mountApp } from './app.jsx';
import { press } from './editor-controls.js';

for (const self of [false, true]) {
    const outcomes = ['unchanged', 'policy rejection', 'accepted replacement', 'failed response', 'lost response', 'lost response with history'];
    for (const outcome of outcomes) {
        test(`Edit ${self ? 'Account' : 'User'} retries partial saves after ${outcome}`, async () => {
            const id = self ? 1 : 2;
            const passwordA = 'FirstAcceptedPassword1!';
            const passwordB = 'ReplacementPassword2!';
            const passwordC = 'FreshRecoveryPassword3!';
            const history = outcome === 'lost response with history';
            const accepted = new Set<string>();
            const writes: string[] = [];
            let savedPassword = 'OriginalPassword';
            const profiles: object[] = [];
            const failedProfiles = outcome === 'accepted replacement' ? 2 : 1;
            const { requests } = await mountApp(self ? '/' : '/users', { fixtures: {
                [`PUT /users/${id}`]: (request: EngineRequest) => {
                    profiles.push(request.postDataJSON().user);
                    return profiles.length <= failedProfiles
                        ? { __status: 500, body: { message: 'Profile temporarily unavailable' } } : '';
                },
                [`PUT /users/${id}/password`]: (request: EngineRequest) => {
                    const value = String(request.postData());
                    writes.push(value);
                    if (value === passwordB && outcome === 'policy rejection') {
                        return { list: { string: ['Password violates policy'] } };
                    }
                    if (accepted.has(value) && (history || ['unchanged', 'policy rejection', 'accepted replacement'].includes(outcome))) {
                        return { list: { string: ['Password was recently used'] } };
                    }
                    if (value === passwordB && outcome === 'failed response') {
                        return { __status: 503, body: 'Password service temporarily unavailable' };
                    }
                    savedPassword = value;
                    accepted.add(value);
                    if (value === passwordB && outcome.startsWith('lost response')) throw new TypeError('connection reset');
                    return '';
                },
            } });
            if (self) {
                await screen.findByText('Demo Started');
                const account = screen.getByTitle('Account');
                expect(account.matches(':disabled, [aria-disabled=true]')).toBe(false);
                fireEvent.keyDown(account, { key: 'Enter' });
                await press(await screen.findByRole('menuitem', { name: 'Edit Account' }));
            } else {
                await press(await screen.findByRole('cell', { name: 'operator' }));
                await press(await screen.findByRole('button', { name: 'Edit User' }));
            }
            const dialog = await screen.findByRole('dialog', { name: /Edit User/ });
            const fields = dialog.querySelectorAll<HTMLInputElement>('input[type=password]');
            expect(fields.length).toBe(2);
            const save = async (value: string) => {
                for (const input of fields) fill(input, value);
                await press(within(dialog).getByRole('button', { name: 'Save' }));
            };
            const dismiss = async (message: string) => {
                const error = await screen.findByRole('dialog', { name: 'Error' });
                expect(error.textContent).toContain(message);
                await press(within(error).getAllByRole('button', { name: 'Close' }).at(-1)!);
                await waitFor(() => expect(error.isConnected).toBe(false));
            };
            const status = () => within(dialog).getByRole('status').textContent;
            await save(passwordA);
            await dismiss('Profile temporarily unavailable');
            expect(status()).toContain('Password saved.');
            expect(profiles).toHaveLength(1);
            if (outcome !== 'unchanged') {
                await save(passwordB);
                await dismiss(outcome === 'policy rejection' ? 'Password violates policy'
                    : outcome === 'accepted replacement' ? 'Profile temporarily unavailable'
                        : outcome === 'failed response' ? 'Password service temporarily unavailable' : 'connection reset');
                if (outcome.startsWith('lost response') || outcome === 'failed response') expect(status()).toBe('');
                expect(profiles).toHaveLength(outcome === 'accepted replacement' ? 2 : 1);
            }
            const finalPassword = outcome === 'accepted replacement' ? passwordB : passwordA;
            await save(finalPassword);
            if (history) {
                await dismiss('Password was recently used');
                expect(profiles).toHaveLength(1);
                expect(savedPassword).toBe(passwordB);
                expect(status()).toBe('');
                await save(passwordC);
            }
            await waitFor(() => expect(dialog.isConnected).toBe(false));
            expect(savedPassword).toBe(history ? passwordC : finalPassword);
            expect(profiles).toHaveLength(failedProfiles + 1);
            expect(profiles[0]).toMatchObject({ id, username: self ? 'admin' : 'operator' });
            expect(profiles).toEqual(Array(profiles.length).fill(profiles[0]));
            expect(JSON.stringify(profiles)).not.toContain('Password');
            expect(writes).toEqual(outcome === 'unchanged' ? [passwordA]
                : outcome === 'policy rejection' || outcome === 'accepted replacement' ? [passwordA, passwordB]
                    : history ? [passwordA, passwordB, passwordA, passwordC] : [passwordA, passwordB, passwordA]);
            expect(requests.filter(req => req.method !== 'GET')).toHaveLength(profiles.length + writes.length);
        });
    }
}

function fill(input: HTMLElement, value: string) {
    expect(isInaccessible(input)).toBe(false);
    expect(input.closest(':disabled, [readonly], [inert]')).toBeNull();
    fireEvent.input(input, { target: { value } });
}

async function users(fixtures = {}) {
    const { requests } = await mountApp('/', { fixtures });
    await screen.findByText('Demo Started');
    fireEvent.click(screen.getByRole('button', { name: 'Users' }));
    const operator = await screen.findByRole('cell', { name: 'operator' });
    return { requests, operator };
}

async function openForm(user?: string, fixtures = {}) {
    const { requests } = await users(fixtures);
    if (user) fireEvent.click(screen.getByRole('cell', { name: user }));
    fireEvent.click(await screen.findByRole('button', { name: user ? 'Edit User' : 'New User' }));
    const dialog = await screen.findByRole('dialog', { name: user ? /Edit User/ : /New User/ });
    const username = dialog.querySelector<HTMLInputElement>('input[type=text]')!;
    const passwords = dialog.querySelectorAll<HTMLInputElement>('input[type=password]');
    const save = async () => {
        const button = within(dialog).getByRole('button', { name: 'Save' });
        expect(button.matches(':disabled')).toBe(false);
        fireEvent.click(button);
        await waitFor(() => expect(document.querySelector('.modal')).toBeNull());
    };
    return { dialog, username, passwords, requests, save };
}

test('Users view lists users and gates task actions on selection', async () => {
    const { operator } = await users();
    expect(location.pathname).toBe('/users');
    expect(screen.getByRole('cell', { name: 'Erator' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'New User' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Edit User' })).toBeNull();
    fireEvent.click(operator);
    await screen.findByRole('button', { name: 'Edit User' });
    expect(screen.getByRole('button', { name: 'Delete User' })).toBeTruthy();
});

test('New User dialog shows the configured password requirements', async () => {
    const { dialog } = await openForm(undefined, {
        'GET /server/passwordRequirements': { minLength: 8, minUpper: 1, minLower: 0, minNumeric: 1, minSpecial: 0 },
    });
    expect(isInaccessible(await within(dialog).findByText(/at least 8 characters, 1 uppercase letter, 1 number/i))).toBe(false);
});

test('New User dialog marks the mandatory fields (Username, Password, Confirm) like Swing', async () => {
    const { dialog, username } = await openForm();
    expect(within(dialog).getAllByText('*')).toHaveLength(3);
    expect(isInaccessible(within(username.closest<HTMLElement>('.field')!).getByText('*'))).toBe(false);
});

test('Edit User exposes an optional password section (no required-asterisk on it)', async () => {
    const { dialog, passwords } = await openForm('operator');
    expect(passwords).toHaveLength(2);
    expect(within(dialog).getAllByText('*')).toHaveLength(1);
    expect(isInaccessible(within(dialog).getByText(/Leave blank to keep the current password/i))).toBe(false);
});

test('Edit User leaves the password untouched when the fields are blank', async () => {
    const { dialog, requests, save } = await openForm('operator');
    const organization = within(dialog).getByText('Organization').closest('.field')!.querySelector('input')!;
    fill(organization, 'Acme');
    await save();
    const puts = requests.filter(r => r.method === 'PUT');
    expect(puts.map(r => r.path)).toEqual(['/api/users/2']);
    expect(JSON.parse(String(puts[0].body)).user).toMatchObject({ id: 2, username: 'operator', organization: 'Acme' });
});

test('Edit User resets the password through the engine policy, like Swing', async () => {
    const { passwords, requests, save } = await openForm('operator');
    expect(passwords).toHaveLength(2);
    for (const field of passwords) fill(field, 'NewPassw0rd!');
    await save();
    expect(requests.some(r => r.method === 'POST' && r.path === '/api/users/_checkPassword')).toBe(false);
    expect(requests.find(r => r.method === 'PUT' && r.path === '/api/users/2/password')?.body).toBe('NewPassw0rd!');
});

test('Save and Create stay disabled until the required fields are filled, like Swing', async () => {
    const { dialog, username, passwords } = await openForm();
    const create = within(dialog).getByRole<HTMLButtonElement>('button', { name: 'Create' });
    expect(create.disabled).toBe(true);
    fill(username, 'newguy');
    expect(create.disabled).toBe(true);
    fill(passwords[0], 'Passw0rd!');
    expect(create.disabled).toBe(true);
    fill(passwords[1], 'Passw0rd!');
    expect(create.disabled).toBe(false);
    fill(username, '');
    expect(create.disabled).toBe(true);
});

test('renaming your own account requires a new password, like Swing', async () => {
    const { dialog, username, requests } = await openForm('admin');
    fill(username, 'renamed-admin');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save' }));
    expect(isInaccessible(await screen.findByText('If you are changing your username, you must also update your password.'))).toBe(false);
    expect(requests.some(r => r.method === 'PUT' && r.path === '/api/users/1')).toBe(false);
});

test('New User dialog includes the extended profile fields (country/role/business/description)', async () => {
    const { dialog } = await openForm();
    for (const label of ['Country', 'Role', 'Business', 'Description']) {
        expect(isInaccessible(within(dialog).getByText(label))).toBe(false);
    }
});
