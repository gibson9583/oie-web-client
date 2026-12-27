// @vitest-environment jsdom
import { expect, test, vi } from 'vitest';
import { act, fireEvent, isInaccessible, screen, waitFor } from '@testing-library/react';
import type { Platform } from '@oie/web-shell';
import { makeChannel } from '../../e2e/connector-fixtures.js';
import { mountApp } from './app.jsx';
import { activate, labels, open, search } from './palette-actions.js';

const singleton = (id = 'clinical-alpha', name = 'Clinical Admissions') => ({
    map: { entry: { string: [id, name] } },
});
const hints = () => Array.from(document.querySelectorAll('.cmdk-opt .cmdk-hint'), element => element.textContent);

async function events(response: unknown, plugins: object[] = []) {
    const app = await mountApp('/events', { fixtures: { 'GET /channels/idsAndNames': response }, plugins });
    await screen.findByPlaceholderText('Event name contains…');
    return app;
}

async function close() {
    await act(async () => { fireEvent.keyDown(document, { key: 'Escape' }); });
    expect(document.querySelector('.cmdk')).toBeNull();
}

test('direct Channels landing decodes a singleton XStream map and navigates to edit', async () => {
    let calls = 0;
    const channel = makeChannel('clinical-alpha');
    await mountApp('/channels', { fixtures: {
        'GET /channels/idsAndNames': () => { calls++; return singleton(); },
        'GET /channels/clinical-alpha': { channel },
    } });
    await screen.findByRole('button', { name: 'New Channel' });
    await open();
    search('#clinical');
    expect(labels()).toEqual(['Clinical Admissions', 'Clinical Admissions']);
    expect(hints()).toEqual(['edit', 'messages']);
    await activate('edit');
    await waitFor(() => expect(document.querySelector<HTMLInputElement>('.view-body input[type="text"]')?.value).toBe(channel.name));
    expect(location.pathname + location.search).toBe('/channels/clinical-alpha/edit');
    expect(document.querySelector('.cmdk')).toBeNull();
    expect(calls).toBe(1);
});

test('malformed map entries cannot hide valid channels or become object-valued labels', async () => {
    await events({ map: { entry: [
        { string: ['clinical-alpha', 'Clinical Admissions'] },
        { string: ['bad-name', { value: 'not a String' }] },
        { string: [{ value: 'not an ID' }, 'Invalid ID'] },
        { string: ['missing-name'] },
        { string: ['', 'Empty ID'] },
        null,
    ] } });
    await open();
    search('#');
    expect(labels()).toEqual(['Clinical Admissions', 'Clinical Admissions']);
    search('c');
    expect(labels().filter(text => text === 'Clinical Admissions')).toHaveLength(2);
});

test('primitive channel names render as text and empty names fall back to the channel ID', async () => {
    await events({ map: { entry: [
        { string: ['numeric-name', 27] },
        { string: ['boolean-name', false] },
        { string: ['null-name', null] },
        { string: ['empty-name', ''] },
    ] } });
    await open();
    search('#');
    expect(labels()).toEqual(['27', '27', 'false', 'false', 'null-name', 'null-name', 'empty-name', 'empty-name']);
    search('#false');
    expect(labels()).toEqual(['false', 'false']);
});

test('a populated dashboard cache bypasses the fallback endpoint', async () => {
    let calls = 0;
    await mountApp('/dashboard', { fixtures: {
        'GET /channels/idsAndNames': () => { calls++; return { __status: 500 }; },
    } });
    expect(isInaccessible(await screen.findByText('Demo Started'))).toBe(false);
    await open();
    search('#demo');
    expect(labels()).toEqual(['Demo Started', 'Demo Started', 'Demo Stopped', 'Demo Stopped']);
    await close();
    await open();
    search('#demo');
    expect(document.querySelectorAll('.cmdk-opt')).toHaveLength(4);
    expect(calls).toBe(0);
});

for (const [title, reopen] of [
    ['closing and reopening while pending prevents the earlier response from replacing current results', true],
    ['a response arriving after close does not reopen the palette or seed stale fallback data', false],
] as const) {
    test(title, async () => {
        let calls = 0, replied = false;
        let release!: () => void;
        const gate = new Promise<void>(resolve => { release = resolve; });
        await events(async () => {
            if (++calls === 1) {
                await gate;
                replied = true;
                return singleton('stale', 'Stale Clinical');
            }
            return singleton('fresh', 'Fresh Clinical');
        });
        try {
            await open();
            if (reopen) search('#');
            expect(calls).toBe(1);
            await close();
            if (reopen) {
                await open();
                search('#');
                expect(labels()).toEqual(['Fresh Clinical', 'Fresh Clinical']);
            }
            await act(async () => { release(); await gate; });
            expect(replied).toBe(true);
            if (!reopen) {
                expect(document.querySelector('.cmdk')).toBeNull();
                await open();
                search('#');
            }
            expect(labels()).toEqual(['Fresh Clinical', 'Fresh Clinical']);
            expect(calls).toBe(2);
        } finally { release(); }
    });
}

test('successful fallback results are reused when the palette is reopened', async () => {
    let calls = 0;
    await events(() => { calls++; return singleton(); });
    await open();
    search('#clinical');
    expect(document.querySelectorAll('.cmdk-opt')).toHaveLength(2);
    await close();
    await open();
    search('#clinical');
    expect(labels()).toEqual(['Clinical Admissions', 'Clinical Admissions']);
    expect(calls).toBe(1);
});

for (const [name, denied, expected] of [
    ['edit only', ['doShowMessages'], ['edit']],
    ['messages only', ['doShowChannel'], ['messages']],
    ['neither channel action', ['doShowChannel', 'doShowMessages'], []],
] as const) {
    test(`fallback channel actions respect permission gating: ${name}`, async () => {
        let calls = 0;
        const entry = '/plugins/test-palette-rbac/entry.js';
        const register = vi.fn((p: Platform) => p.setAuthorizationController({
            checkTask: (g, t) => g !== 'view' || !denied.some(task => task === t),
        }));
        vi.doMock(entry, () => ({ register }));
        const { platform } = await events(() => { calls++; return singleton(); }, [{ id: 'test-palette-rbac', version: '1.0.0', entry }]);
        expect(register).toHaveBeenCalled();
        expect(platform.checkTask('view', 'doShowChannel')).toBe(expected.some(hint => hint === 'edit'));
        expect(platform.checkTask('view', 'doShowMessages')).toBe(expected.some(hint => hint === 'messages'));
        expect(platform.checkTask('view', 'doShowEvents')).toBe(true);
        await open();
        search('#clinical');
        expect(hints()).toEqual(expected);
        search('/events');
        expect(document.querySelectorAll('.cmdk-opt')).toHaveLength(1);
        expect(calls).toBe(expected.length ? 1 : 0);
    });
}
