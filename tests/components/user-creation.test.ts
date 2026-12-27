// @vitest-environment jsdom
import { expect, onTestFinished, test } from 'vitest';
import { act, screen, waitFor, within } from '@testing-library/react';
import type { EngineRequest } from '../engine.js';
import { mountApp } from './app.jsx';
import { action, bundled, choose, dialog, fill, gate, visible } from './admin-actions.js';

async function openForm(fixtures: Record<string, unknown>) {
    await mountApp('/users', { plugins: bundled, fixtures });
    await action('New User');
    const form = await dialog('New User');
    fill(form.querySelector('input[type=text]')!, 'partial-user');
    const passwords = form.querySelectorAll<HTMLInputElement>('input[type=password]');
    fill(passwords[0], 'SyntheticPassw0rd!');
    fill(passwords[1], 'SyntheticPassw0rd!');
    return form;
}

async function newUser(fixtures: Record<string, unknown>) {
    const form = await openForm(fixtures);
    await choose('New User', 'Create');
    await choose('Error', 'Close');
    return form;
}

test('F17: duplicate clicks submit one create and an unknown outcome cannot be retried', async () => {
    const pending = gate();
    onTestFinished(pending.release);
    let creates = 0, passwords = 0;
    const form = await openForm({
        'POST /users/_checkPassword': '',
        'POST /users': async () => { creates++; await pending.promise; throw new TypeError('Failed to fetch'); },
        'PUT /users/*/password': () => { passwords++; return ''; },
    });
    const create = within(form).getByRole('button', { name: 'Create' });
    expect(create.matches(':disabled, [aria-disabled=true]')).toBe(false);
    act(() => { create.click(); create.click(); });
    await waitFor(() => expect(creates).toBe(1));
    expect(within(form).getByRole<HTMLButtonElement>('button', { name: 'Saving…' }).disabled).toBe(true);
    await pending.finish();
    await choose('Error', 'Close');
    expect((await within(form).findByRole('status')).textContent).toContain('could not be confirmed');
    expect(within(form).getByRole<HTMLButtonElement>('button', { name: 'Outcome Unknown' }).disabled).toBe(true);
    expect(creates).toBe(1);
    expect(passwords).toBe(0);
});

test('F17: resume after password request failure without creating again', async () => {
    let creates = 0, passwords = 0;
    const form = await newUser({
        'POST /users/_checkPassword': '',
        'POST /users': () => { creates++; return ''; },
        'GET /users': () => ({ list: { user: creates ? [{ id: 42, username: 'partial-user' }] : [] } }),
        'PUT /users/42/password': () => ++passwords === 1 ? { __status: 503, body: 'password failed' } : '',
    });
    expect((await within(form).findByRole('status')).textContent).toContain('Password setup is incomplete');
    expect(screen.getAllByRole('cell', { hidden: true, name: 'partial-user' })).toHaveLength(1);
    expect(creates).toBe(1);
    await choose('New User', 'Retry Password Setup');
    expect(form.isConnected).toBe(false);
    expect(creates).toBe(1);
    expect(passwords).toBe(2);
});

for (const lookup of ['failure', 'missing']) {
    test(`F17: ${lookup} account lookup cannot retry against a replacement username`, async () => {
        let creates = 0, passwords = 0, lookups = 0;
        const replacement = gate();
        const form = await newUser({
            'POST /users/_checkPassword': '',
            'POST /users': () => { creates++; return ''; },
            'GET /users': async () => {
                if (!creates) return { list: { user: [] } };
                if (++lookups === 1) return lookup === 'failure' ? { __status: 503, body: 'lookup failed' } : { list: { user: [] } };
                await replacement.promise;
                return { list: { user: [{ id: 99, username: 'partial-user' }] } };
            },
            'PUT /users/*/password': () => { passwords++; return ''; },
        });
        await replacement.finish();
        await screen.findByRole('cell', { hidden: true, name: 'partial-user' });
        expect((await within(form).findByRole('status')).textContent).toContain('identity could not be verified');
        const verify = within(form).getByRole<HTMLButtonElement>('button', { name: 'Verify Account' });
        expect(verify.disabled).toBe(true);
        verify.click();
        expect(within(form).queryByRole('button', { name: 'Retry Password Setup' })).toBeNull();
        expect(creates).toBe(1);
        expect(passwords).toBe(0);
    });
}

test('F17: a verified password retry stays bound to its original account ID', async () => {
    let created = false, replaced = false;
    const writes: string[] = [];
    await newUser({
        'POST /users/_checkPassword': '',
        'POST /users': () => { created = true; return ''; },
        'GET /users': () => ({ list: { user: created ? [{ id: replaced ? 99 : 42, username: 'partial-user' }] : [] } }),
        'PUT /users/*/password': (req: EngineRequest) => {
            writes.push(new URL(req.url()).pathname);
            return { __status: replaced ? 404 : 503, body: 'Password setup failed' };
        },
    });
    replaced = true;
    await choose('New User', 'Retry Password Setup');
    visible(await dialog('Error'));
    expect(writes).toEqual(['/api/users/42/password', '/api/users/42/password']);
});
