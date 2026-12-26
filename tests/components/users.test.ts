// @vitest-environment jsdom
import { expect, test } from 'vitest';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import type { EngineRequest } from '../engine.js';
import { mountApp } from './app.jsx';

for (const self of [false, true]) {
    const outcomes = self
        ? ['unchanged', 'accepted replacement', 'failed response', 'lost response with history']
        : ['policy rejection', 'accepted replacement', 'failed response', 'lost response'];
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
            const { requests } = await mountApp('/users', { fixtures: {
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
            const row = await screen.findByRole('cell', { name: 'operator' });
            if (self) {
                fireEvent.keyDown(screen.getByTitle('Account'), { key: 'Enter' });
                fireEvent.click(await screen.findByRole('menuitem', { name: 'Edit Account' }));
            } else {
                fireEvent.click(row);
                fireEvent.click(await screen.findByRole('button', { name: 'Edit User' }));
            }
            const dialog = await screen.findByRole('dialog', { name: /Edit User/ });
            const fields = dialog.querySelectorAll('input[type=password]');
            expect(fields.length).toBe(2);
            const save = (value: string) => {
                for (const input of fields) fireEvent.input(input, { target: { value } });
                fireEvent.click(within(dialog).getByRole('button', { name: 'Save' }));
            };
            const dismiss = async (message: string) => {
                const error = await screen.findByRole('dialog', { name: 'Error' });
                expect(error.textContent).toContain(message);
                fireEvent.click(within(error).getAllByRole('button', { name: 'Close' }).at(-1)!);
                await waitFor(() => expect(error.isConnected).toBe(false));
            };
            const status = () => within(dialog).getByRole('status').textContent;
            save(passwordA);
            await dismiss('Profile temporarily unavailable');
            expect(status()).toContain('Password saved.');
            expect(profiles).toHaveLength(1);
            if (outcome !== 'unchanged') {
                save(passwordB);
                await dismiss(outcome === 'policy rejection' ? 'Password violates policy'
                    : outcome === 'accepted replacement' ? 'Profile temporarily unavailable'
                        : outcome === 'failed response' ? 'Password service temporarily unavailable' : 'connection reset');
                if (outcome.startsWith('lost response') || outcome === 'failed response') expect(status()).toBe('');
                expect(profiles).toHaveLength(outcome === 'accepted replacement' ? 2 : 1);
            }
            const finalPassword = outcome === 'accepted replacement' ? passwordB : passwordA;
            save(finalPassword);
            if (history) {
                await dismiss('Password was recently used');
                expect(profiles).toHaveLength(1);
                expect(savedPassword).toBe(passwordB);
                expect(status()).toBe('');
                save(passwordC);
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
