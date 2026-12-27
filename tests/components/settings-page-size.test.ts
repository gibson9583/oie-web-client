// @vitest-environment jsdom
import { expect, test } from 'vitest';
import { screen, waitFor } from '@testing-library/react';
import { DEFAULT_FIXTURES } from '../../e2e/fixtures.js';
import type { EngineRequest } from '../engine.js';
import { disposeApp, mountApp } from './app.jsx';
import { action, bundled, choose, dialog, fill, visible } from './admin-actions.js';

const preferenceKey = 'webadmin-prefs:e2e-server-1:1';
const field = (kind: 'Message' | 'Event') => screen.getByRole<HTMLInputElement>('spinbutton', { name: `${kind} browser page size` });
const saved = () => JSON.parse(localStorage.getItem(preferenceKey) || '{}');
const dirty = () => !window.dispatchEvent(new Event('beforeunload', { cancelable: true }));

async function openSettings(preferences?: Record<string, number>, fixtures = {}) {
    if (preferences) localStorage.setItem(preferenceKey, JSON.stringify(preferences));
    const { requests } = await mountApp('/settings?tab=administrator', { plugins: bundled, fixtures });
    await waitFor(() => expect(screen.getByText('Server Default').closest('select')?.disabled).toBe(false));
    return () => requests.filter(request => request.method === 'PUT');
}

async function save() {
    await action('Save');
    await waitFor(() => expect(dirty()).toBe(false));
    visible(await screen.findByText(/Preferences saved/, { selector: '.toast-msg' }));
}

async function closeError(text: string) {
    expect((await dialog('Error')).textContent).toContain(text);
    await choose('Error', 'Close');
}

test('a previously saved event size of 20 survives the new default', async () => {
    await openSettings({ messagePageSize: 37, eventPageSize: 20 });
    expect(field('Message').value).toBe('37');
    expect(field('Event').value).toBe('20');
    await save();
    expect(saved()).toMatchObject({ messagePageSize: 37, eventPageSize: 20 });
    for (const [route, endpoint, size, limit] of [
        ['/messages/c-started', '/channels/c-started/messages', 37, 38],
        ['/events', '/events', 20, 20],
    ] as const) {
        await disposeApp();
        const searches: EngineRequest[] = [];
        await mountApp(route, { plugins: bundled, fixtures: {
            ['GET ' + endpoint]: (r: EngineRequest) => {
                searches.push(r);
                return endpoint === '/events' ? DEFAULT_FIXTURES['GET /events'] : { list: { message: [] } };
            },
        } });
        await waitFor(() => expect(searches.length).toBeGreaterThan(0));
        await screen.findByText(endpoint === '/events' ? 'Server startup' : 'No messages found');
        expect(new URL(searches[0].url()).searchParams.get('limit')).toBe(String(limit));
        expect((await screen.findByRole<HTMLInputElement>('spinbutton', { name: 'Page Size' })).value).toBe(String(size));
    }
});

for (const kind of ['Message', 'Event'] as const) {
    test(`invalid ${kind.toLowerCase()} defaults retain the draft without saving any settings`, async () => {
        const writes = await openSettings({ messagePageSize: 37, eventPageSize: 55 });
        const before = saved();
        const themeBefore = document.documentElement.dataset.theme;
        fill(field(kind === 'Message' ? 'Event' : 'Message'), '88');
        fill(document.querySelector('option[value="dark"]')!.closest('select')!, themeBefore === 'dark' ? 'light' : 'dark');
        for (const value of ['', '0', '-1', '1.5', '1000', '1e2']) {
            fill(field(kind), value);
            await action('Save');
            await closeError(`${kind} browser page size must be a whole number from 1 to 999.`);
            expect(saved()).toEqual(before);
            expect(writes()).toHaveLength(0);
            expect(dirty()).toBe(true);
            expect(field(kind).value).toBe(value);
            expect(document.documentElement.dataset.theme).toBe(themeBefore);
            expect(screen.queryByText(/Preferences saved/, { selector: '.toast-msg' })).toBeNull();
        }
        fill(field(kind), '1');
        await save();
        expect(saved()).toMatchObject(kind === 'Message'
            ? { messagePageSize: 1, eventPageSize: 88 } : { messagePageSize: 88, eventPageSize: 1 });
        expect(writes()).toHaveLength(1);
    });
}

test('custom page-size drafts remain retryable after a background-color save failure', async () => {
    let fail = true;
    const writes = await openSettings(undefined, {
        'PUT /users/1/preferences/backgroundColor': () => fail ? { __status: 503, body: { error: 'color unavailable' } } : '',
    });
    fill(field('Message'), '1');
    fill(field('Event'), '37');
    await action('Save');
    await closeError('Could not save background color:');
    expect(field('Message').value).toBe('1');
    expect(field('Event').value).toBe('37');
    expect(dirty()).toBe(true);
    fail = false;
    await save();
    expect(writes()).toHaveLength(2);
    expect(saved()).toMatchObject({ messagePageSize: 1, eventPageSize: 37 });
});
