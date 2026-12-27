// @vitest-environment jsdom
import { expect, test, vi } from 'vitest';
import { act, fireEvent, isInaccessible, screen } from '@testing-library/react';
import { entry, gate, logEngine } from '../../e2e/server-log-fixtures.js';
import type { EngineRequest } from '../engine.js';
import { mountApp } from './app.jsx';

const plugins = ['server-log', 'connection-status'].map(id => ({ id, version: '1.0.0', entry: `/plugins/${id}/web/plugin.js` }));
const rows = () => Array.from(document.querySelectorAll('table.server-log tbody tr'), row => row.textContent);
const paused = () => screen.getByTitle('Pause or resume the live log');
const reset = () => screen.getByRole('button', { name: 'Reset' });
const clear = () => click(screen.getByTitle('Clear the displayed log'));
const tick = () => act(async () => { await vi.advanceTimersByTimeAsync(5001); });
const release = (held: ReturnType<typeof gate>) => act(async () => { held.release(); await held.promise; });

async function setup(read: (request: EngineRequest) => unknown) {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const { store } = await mountApp('/dashboard', { plugins, fixtures: { 'GET /extensions/serverlog': read } });
    await vi.waitFor(() => expect(rows()).toHaveLength(2), { timeout: 4000 });
    return store;
}

async function click(element: HTMLElement) {
    expect(isInaccessible(element)).toBe(false);
    expect(element.closest(':disabled, [inert], [aria-disabled=true]')).toBeNull();
    await act(async () => { fireEvent.click(element); });
}

async function tab(name: string) {
    const trigger = screen.getByRole('tab', { name });
    fireEvent.mouseDown(trigger, { button: 0 });
    await click(trigger);
}

async function remount(surface: 'route' | 'cards' | 'dock') {
    if (surface === 'route') {
        await click(screen.getByRole('button', { name: 'Channels' }));
        await vi.waitFor(() => screen.getByRole('button', { name: 'New Channel' }));
        expect(location.pathname).toBe('/channels');
        await click(screen.getByRole('button', { name: 'Dashboard' }));
        await vi.waitFor(() => screen.getByTitle('Clear the displayed log'));
        expect(location.pathname).toBe('/dashboard');
    } else {
        if (surface === 'cards') await click(screen.getByRole('button', { name: 'Card view' }));
        else await tab('Connection Log');
        expect(document.querySelector('table.server-log')).toBeNull();
        if (surface === 'cards') await click(await vi.waitFor(() => screen.getByRole('button', { name: 'Table view' })));
        else await tab('Server Log');
    }
    expect(isInaccessible(document.querySelector<HTMLElement>('table.server-log')!)).toBe(false);
}

function expectOnly(text: string) {
    expect(rows()).toHaveLength(1);
    expect(rows()[0]).toContain(text);
}

for (const surface of ['dock', 'cards', 'route'] as const) {
    test(`a ${surface} remount preserves Clear and recovers an engine restart with reused IDs`, async () => {
        const engine = logEngine();
        await setup(engine.read);
        await clear();
        expect(rows()).toEqual(['No server log entries yet.']);
        await remount(surface);
        await tick();
        expect(rows()).toEqual(['No server log entries yet.']);
        await clear();
        engine.entries.push(entry(12));
        await tick();
        expectOnly('Server log entry 12');
        await remount(surface);
        expectOnly('Server log entry 12');
        engine.entries = [11, 12, 13].map(id => ({
            ...entry(id, `Restarted entry ${id}`),
            date: { time: 1700000010000 + id, timezone: 'UTC' },
        }));
        await remount(surface);
        expect(Array.from(document.querySelectorAll('table.server-log tbody tr td:last-child'), cell => cell.textContent)).toEqual([
            '(test:1): Restarted entry 13', '(test:1): Restarted entry 12', '(test:1): Restarted entry 11',
        ]);
        engine.entries.push(entry(14, 'Live after restart'));
        await tick();
        expect(rows()).toHaveLength(4);
        expect(rows().filter(text => text?.includes('Live after restart'))).toHaveLength(1);
    });
}

test('refreshing the same user with a normalized ID or renamed username preserves the live log', async () => {
    const engine = logEngine();
    const store = await setup(engine.read);
    const user = store.getState('user');
    await act(async () => {
        store.setState('user', { ...user, id: String(user.id) });
        store.setState('user', { ...user, username: 'renamed-admin' });
    });
    expect(rows()).toHaveLength(2);
    engine.entries.push(entry(12));
    await tick();
    expect(rows()).toHaveLength(3);
    expect(rows().filter(text => text?.includes('Server log entry 12'))).toHaveLength(1);
    expect(engine.calls.at(-1)).toEqual({ cursor: 10, size: 100 });
    await remount('route');
    expect(rows()).toHaveLength(3);
});

test('revoked log access clears the remount cache and restored access shows only new entries', async () => {
    const engine = logEngine();
    let authorized = true;
    await setup(request => {
        const response = engine.read(request);
        return authorized ? response : { __status: 403, body: { message: 'Synthetic log access denied' } };
    });
    authorized = false;
    await remount('route');
    expectOnly('Server Log unavailable:');
    expect(rows()[0]).toContain('Synthetic log access denied');
    expect(isInaccessible(document.querySelector<HTMLElement>('.shell')!)).toBe(false);
    const calls = engine.calls.length;
    await remount('dock');
    expect(engine.calls.length).toBe(calls + 1);
    await act(async () => { await vi.advanceTimersByTimeAsync(1); });
    expectOnly('Server Log unavailable:');
    expect(rows().join()).not.toContain('Server log entry');
    authorized = true;
    engine.entries.push(entry(12, 'Newly authorized live entry'));
    await tick();
    expectOnly('Newly authorized live entry');
    await remount('route');
    expectOnly('Newly authorized live entry');
});

async function oldPoll(message: string) {
    const engine = logEngine();
    const held = gate();
    let waiting = false;
    await setup(async request => {
        const response = engine.read(request);
        if (engine.calls.length === 2) {
            waiting = true;
            await held.promise;
        }
        return response;
    });
    engine.entries.push(entry(12, message));
    await tick();
    expect(waiting).toBe(true);
    return { engine, held };
}

test('Reset supersedes a pending old poll and replaces it with current retained history', async () => {
    const { engine, held } = await oldPoll('Superseded poll row');
    try {
        engine.entries = [entry(20, 'Latest retained snapshot')];
        await click(reset());
        await release(held);
        expectOnly('Latest retained snapshot');
        expect(rows().join()).not.toContain('Superseded poll row');
        engine.entries.push(entry(21, 'Live after reset'));
        await tick();
        expect(rows()).toHaveLength(2);
        expect(rows().filter(text => text?.includes('Live after reset'))).toHaveLength(1);
    } finally { held.release(); }
});

for (const lifecycle of ['live', 'pause-resume', 'route'] as const) {
    test(`Clear cancels a queued Reset without dropping new entries across ${lifecycle}`, async () => {
        const { engine, held } = await oldPoll('Pending before Reset and Clear');
        try {
            if (lifecycle === 'pause-resume') await click(paused());
            await click(reset());
            await clear();
            if (lifecycle === 'route') await remount('route');
            await release(held);
            expect(rows()).toEqual(['No server log entries yet.']);
            engine.entries.push(entry(13, 'First entry after cleared Reset'));
            if (lifecycle === 'pause-resume') await click(paused());
            else await tick();
            expectOnly('First entry after cleared Reset');
            engine.entries.push(entry(14, 'Second entry after cleared Reset'));
            await tick();
            expect(rows()).toHaveLength(2);
            expect(rows().filter(text => text?.includes('First entry after cleared Reset'))).toHaveLength(1);
            expect(rows().filter(text => text?.includes('Second entry after cleared Reset'))).toHaveLength(1);
        } finally { held.release(); }
    });
}

test('a superseded permission denial purges cached rows even when a queued paused Reset fails', async () => {
    const engine = logEngine();
    const denied = gate(), retry = gate();
    await setup(async request => {
        const response = engine.read(request);
        if (engine.calls.length === 1) return response;
        if (engine.calls.length === 2) {
            await denied.promise;
            return { __status: 403, body: { message: 'Synthetic log access revoked' } };
        }
        await retry.promise;
        return { __status: 503, body: { message: 'Synthetic reset unavailable' } };
    });
    try {
        await tick();
        expect(engine.calls).toHaveLength(2);
        await click(paused());
        await click(reset());
        await release(denied);
        expect(engine.calls).toHaveLength(3);
        expect(rows().join()).not.toContain('Server log entry');
        await release(retry);
        expect(rows().join()).toContain('Synthetic reset unavailable');
        expect(paused().textContent).toBe('⏵');
        await tick();
        expect(engine.calls).toHaveLength(3);
        await remount('route');
        expect(engine.calls).toHaveLength(4);
        expect(reset().matches(':disabled')).toBe(false);
        await tick();
        expect(engine.calls).toHaveLength(4);
        expectOnly('Synthetic reset unavailable');
        expect(rows().join()).not.toContain('Server log entry');
    } finally { denied.release(); retry.release(); }
});
