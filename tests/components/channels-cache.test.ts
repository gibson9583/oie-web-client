// @vitest-environment jsdom
import { expect, test } from 'vitest';
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { channelList, fixtures, TAGS } from '../../e2e/channels-cache-fixtures.js';
import { SAMPLE_CHANNELS } from '../../e2e/fixtures.js';
import { makeChannel } from '../../e2e/connector-fixtures.js';
import { fixtureXml } from '../../e2e/mock.js';
import type { EngineRequest } from '../engine.js';
import { gate } from '../extract/gate.js';
import { mountApp } from './app.jsx';
import { press } from './editor-controls.js';
import { click, dialog, dismiss, fill, visible } from './message-actions.js';

const view = () => document.querySelector<HTMLElement>('.view-body')!;
const status = () => view()?.querySelector('[role=status]')?.textContent ?? '';
const alert = () => view()?.querySelector('[role=alert]')?.textContent;
const name = (text: string) => within(view()).queryByText(text);
const load = (overrides: Record<string, unknown>) => mountApp('/channels', { fixtures: { ...fixtures, ...overrides } });

async function loaded() {
    await screen.findByText('Demo Started');
    const row = await visible('Demo Started', view());
    await visible('Demo Stopped', view());
    await waitFor(() => expect(row.closest('tr')?.draggable).toBe(true));
    expect(status()).not.toContain('Loading channels');
}

async function dashboard() {
    await click('Dashboard');
    await waitFor(() => expect(location.pathname).toBe('/dashboard'));
    await screen.findByRole('row', { name: /Demo Started/ });
}

async function channels() {
    await click('Channels');
    await waitFor(() => expect(location.pathname).toBe('/channels'));
}

function toggle(group: string, choice: string) {
    const root = screen.getByRole('radiogroup', { name: group });
    fireEvent.click(within(root).getByRole('radio', { name: choice }));
}

test('first visit shows loading until the channel request completes', async () => {
    const held = gate();
    await load({ 'GET /channels': async () => { await held.hold(); return channelList(); } });
    try {
        await held.started;
        await waitFor(() => expect(status()).toContain('Loading channels'));
        expect(name('No channels')).toBeNull();
        expect(screen.getByRole('button', { name: 'Refresh' }).matches(':disabled')).toBe(false);
        await act(async () => held.release());
        await loaded();
    } finally { held.release(); }
});

test('a filter with no matches stays distinct from loading during a live refresh', async () => {
    const held = gate();
    let refreshing = false;
    await load({ 'GET /channels': async () => {
        if (refreshing) await held.hold();
        return channelList();
    } });
    try {
        await loaded();
        toggle('Row grouping', 'Channel view');
        const filter = screen.getByPlaceholderText('Enter channel tag or name');
        fill(filter, 'No such channel');
        await visible('No matching channels', view());
        expect(name('No channels')).toBeNull();
        refreshing = true;
        await click('Refresh');
        await held.started;
        await visible('No matching channels', view());
        expect(status()).not.toContain('Loading channels');
        await act(async () => held.release());
        await visible('No matching channels', view());
        fill(filter, '');
        await visible('Demo Started', view());
        await visible('Demo Stopped', view());
    } finally { held.release(); }
});

test('a hidden tag still reports stale filtering after its refresh fails', async () => {
    let failing = false;
    await load({
        'GET /server/channelTags': () => failing ? { __status: 503, body: { error: 'Tag refresh unavailable' } } : TAGS,
    });
    await loaded();
    toggle('Tag display', 'Off');
    const filter = screen.getByPlaceholderText('Enter channel tag or name');
    fill(filter, 'Cached tag');
    await visible('Demo Started', view());
    expect(name('Demo Stopped')).toBeNull();
    expect(view().querySelector('.tag')).toBeNull();
    failing = true;
    await click('Refresh');
    await waitFor(() => expect(alert()).toContain('Tag refresh unavailable'));
    expect(alert()).toMatch(/stale/i);
    if (screen.queryByRole('dialog', { name: 'Error' })) await dismiss();
    expect(screen.queryByRole('dialog')).toBeNull();
    fill(filter, '');
    await visible('Demo Stopped', view());
    expect(alert()).toContain('Tag refresh unavailable');
    expect(alert()).not.toMatch(/stale/i);
});

for (const endpoint of ['GET /channels', 'GET /channels/statuses']) {
    test(`a first-visit ${endpoint} failure does not claim that fresh data is stale`, async () => {
        await load({ [endpoint]: { __status: 503, body: { error: 'Initial read unavailable' } } });
        await waitFor(() => expect(alert()).toContain('Initial read unavailable'));
        expect(alert()).not.toMatch(/stale/i);
        if (endpoint === 'GET /channels/statuses') expect(name('Demo Started')).toBeTruthy();
        else expect(name('Demo Started')).toBeNull();
    });
}

for (const endpoint of ['GET /channels', 'GET /channelgroups', 'GET /server/channelTags', 'GET /channels/statuses'] as const) {
    test(`a forbidden ${endpoint} response removes that cached data`, async () => {
        let denied = false;
        await load({ [endpoint]: () => denied && location.pathname === '/channels'
            ? { __status: 403, body: { error: 'Access no longer permitted' } } : fixtures[endpoint] });
        await loaded();
        await dashboard();
        denied = true;
        await channels();
        await waitFor(() => expect(alert()).toContain('Access no longer permitted'));
        expect(alert()).not.toMatch(/stale/i);
        if (screen.queryByRole('dialog', { name: 'Error' })) await dismiss();
        if (endpoint === 'GET /channels') {
            expect(name('Demo Started')).toBeNull();
            expect(name('Demo Stopped')).toBeNull();
            expect(name('No channels')).toBeNull();
        } else {
            await visible('Demo Started', view());
            if (endpoint === 'GET /channelgroups') expect(name('[Cached group]')).toBeNull();
            if (endpoint === 'GET /server/channelTags') expect(name('Cached tag')).toBeNull();
            if (endpoint === 'GET /channels/statuses') expect(view().querySelector('.cell-flag')).toBeNull();
        }
    });
}

test('a superseded refresh cannot overwrite newer rows or the next navigation snapshot', async () => {
    const older = gate(), returning = gate();
    let reads = 0;
    const latest = [{ ...SAMPLE_CHANNELS[0], name: 'Newest channel', revision: 3 }];
    await load({ 'GET /channels': async () => {
        if (location.pathname !== '/channels') return channelList();
        const read = ++reads;
        if (read === 2) { await older.hold(); return channelList([{ ...SAMPLE_CHANNELS[0], name: 'Obsolete channel', revision: 2 }]); }
        if (read >= 4) await returning.hold();
        return read === 1 ? channelList() : channelList(latest);
    } });
    try {
        await loaded();
        await click('Refresh');
        await older.started;
        expect(reads).toBe(2);
        await click('Refresh');
        await visible('Newest channel', view());
        await act(async () => older.release());
        await visible('Newest channel', view());
        expect(name('Obsolete channel')).toBeNull();
        await dashboard();
        await channels();
        await returning.started;
        expect(reads).toBe(4);
        expect(view().textContent).not.toContain('Refreshing channels');
        await visible('Newest channel', view());
        expect(name('Obsolete channel')).toBeNull();
        await act(async () => returning.release());
    } finally { older.release(); returning.release(); }
});

test('a response from an unmounted Channels view cannot replace its last completed snapshot', async () => {
    const abandoned = gate(), returning = gate();
    let reads = 0;
    await load({ 'GET /channels': async () => {
        if (location.pathname !== '/channels') return channelList();
        const read = ++reads;
        if (read === 2) { await abandoned.hold(); return channelList([{ ...SAMPLE_CHANNELS[0], name: 'Abandoned response' }]); }
        if (read === 3) await returning.hold();
        return channelList();
    } });
    try {
        await loaded();
        await click('Refresh');
        await abandoned.started;
        expect(reads).toBe(2);
        await dashboard();
        await act(async () => abandoned.release());
        await channels();
        await returning.started;
        expect(reads).toBe(3);
        expect(view().textContent).not.toContain('Refreshing channels');
        await visible('Demo Started', view());
        await visible('Demo Stopped', view());
        expect(name('Abandoned response')).toBeNull();
        await act(async () => returning.release());
        await loaded();
    } finally { abandoned.release(); returning.release(); }
});

async function clone(source: unknown, overrides = {}) {
    const writes: EngineRequest[] = [];
    await load({
        'GET /channels/c-started': source,
        'POST /channels': (request: EngineRequest) => { writes.push(request); return true; },
        ...overrides,
    });
    await loaded();
    await press(name('Demo Started')!);
    await click('Clone Channel');
    return writes;
}

test('Clone keeps shared XML references in the draft through Save', async () => {
    const source = makeChannel('c-started');
    source.destinationConnectors.connector[0].filter = { '@reference': '../../../sourceConnector/filter' };
    const writes = await clone(fixtureXml('channel', source));
    const prompt = await dialog('Clone Channel');
    fill(within(prompt).getByRole('textbox'), 'Shared filter');
    await click('OK', prompt);
    await click('Save Changes');
    await visible('Saved Shared filter');
    expect(writes).toHaveLength(1);
    expect(writes[0].postData()).toContain('<name>Shared filter</name>');
    expect(writes[0].postData()).toContain('reference="../../../sourceConnector/filter"');
});

test('Clone refuses the engine placeholder for an invalid channel', async () => {
    const writes = await clone('<channel version="4.6.0"><id>c-started</id><name>Demo Started</name>'
        + '<revision>1</revision><nextMetaDataId>1</nextMetaDataId>'
        + '<description>This channel is invalid. Verify all required extensions are loaded correctly.</description>'
        + '<sourceConnector><filter/><transformer/></sourceConnector><destinationConnectors/></channel>');
    expect((await dialog('Error')).textContent).toContain('invalid and cannot be cloned');
    expect(screen.queryByRole('dialog', { name: 'Clone Channel' })).toBeNull();
    expect(writes).toHaveLength(0);
});

test('Clone performs no write when its source has been removed since the list loaded', async () => {
    const writes = await clone({ __status: 404, body: { error: 'Channel no longer exists' } });
    expect((await dialog('Error')).textContent).toContain('Channel no longer exists');
    expect(writes).toHaveLength(0);
});

test('Clone performs no write when the engine returns no source channel', async () => {
    const writes = await clone({ __status: 204 });
    expect((await dialog('Error')).textContent).toContain('Channel is no longer available');
    expect(writes).toHaveLength(0);
});

test('Clone cannot write after logout while its fresh source request is pending', async () => {
    const held = gate();
    let reads = 0, authenticated = true;
    const writes = await clone(async () => { reads++; await held.hold(); return { channel: makeChannel('c-started') }; }, {
        'GET /users/current': () => authenticated ? { user: { id: 1, username: 'admin' } } : { __status: 401 },
        'POST /users/_logout': () => { authenticated = false; return ''; },
    });
    try {
        await held.started;
        expect(reads).toBe(1);
        fireEvent(screen.getByTitle('Account'), new MouseEvent('pointerdown', { bubbles: true, button: 0 }));
        fireEvent.click(await screen.findByRole('menuitem', { name: 'Sign out' }));
        await screen.findByRole('button', { name: 'Sign in' });
        await act(async () => held.release());
        expect(writes).toHaveLength(0);
        expect(screen.queryByRole('dialog')).toBeNull();
        screen.getByRole('button', { name: 'Sign in' });
    } finally { held.release(); }
});

test('Clone reads the current source and opens an independent draft until Save', async () => {
    const held = gate();
    const source = makeChannel('c-started');
    Object.assign(source, { name: 'Renamed by another administrator', description: 'Current engine description', revision: 9 });
    let reads = 0;
    const writes = await clone(async () => { reads++; await held.hold(); return { channel: source }; });
    try {
        await held.started;
        expect(reads).toBe(1);
        expect(writes).toHaveLength(0);
    } finally { await act(async () => held.release()); }
    const prompt = await dialog('Clone Channel');
    const input = within(prompt).getByRole<HTMLInputElement>('textbox');
    expect(input.value).toBe(source.name);
    fill(input, 'Reviewed channel');
    await click('OK', prompt);
    await screen.findByRole('button', { name: 'Save Changes' });
    expect(location.pathname + location.search).toMatch(/\/channels\/[\da-f-]{36}\/edit\?new=1$/);
    const id = location.pathname.split('/')[2];
    expect(document.querySelector<HTMLInputElement>('.view-body input')?.value).toBe('Reviewed channel');
    expect(writes).toHaveLength(0);
    await click('Save Changes');
    await visible('Saved Reviewed channel');
    expect(writes).toHaveLength(1);
    expect(writes[0].postDataJSON().channel).toMatchObject({
        id, name: 'Reviewed channel', description: 'Current engine description', revision: 0,
        preprocessingScript: source.preprocessingScript,
    });
    expect(location.pathname + location.search).toBe(`/channels/${id}/edit?new=1`);
});
