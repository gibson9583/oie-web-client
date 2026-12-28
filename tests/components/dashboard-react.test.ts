// @vitest-environment jsdom
import { expect, test, vi } from 'vitest';
import { act, fireEvent, isInaccessible, screen, waitFor, within } from '@testing-library/react';
import { gate } from '../extract/gate.js';
import { mountApp } from './app.jsx';
import { click, dialog, fill, visible } from './message-actions.js';
import { STATUSES_WITH_CONNECTORS } from '../../e2e/dashboard-react-fixtures.js';
import { SAMPLE_CHANNELS } from '../../e2e/fixtures.js';

const button = (name: string) => screen.queryByRole('button', { name });

test('renders the status board with the Dashboard Tasks pane', async () => {
    await mountApp('/dashboard');
    await visible('Demo Started');
    await visible('Demo Stopped');
    expect(isInaccessible(document.querySelector<HTMLElement>('.shell')!)).toBe(false);
    await visible('Dashboard Tasks');
    expect(button('Refresh')).not.toBeNull();
    expect(button('Start')).toBeNull();
    expect(button('Stop')).toBeNull();
});

async function menuAction(target: Element, name: string | RegExp) {
    fireEvent.contextMenu(target);
    const item = await screen.findByRole('menuitem', { name });
    await act(async () => { fireEvent.click(item); });
}

test('hiding Dashboard Type stops a failed lookup from retrying until the column is shown again', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    let reads = 0;
    const { requests } = await mountApp('/dashboard', { fixtures: {
        'GET /channels': () => ++reads === 1 ? { __status: 503, body: 'Temporarily unavailable' }
            : { list: { channel: { ...SAMPLE_CHANNELS[0], sourceConnector: { transportName: 'TCP Listener' } } } }
    } });
    await visible('Demo Started');
    const toggle = () => menuAction(document.querySelector('[role="treegrid"] th')!, /Type/);
    await toggle();
    await waitFor(() => expect(reads).toBe(1));
    await toggle();
    expect(screen.queryByRole('columnheader', { name: /Type/ })).toBeNull();
    const pollCount = () => requests.filter(r => r.path === '/api/channels/statuses').length;
    const initial = pollCount();
    await act(async () => { await vi.advanceTimersByTimeAsync(61_000); });
    expect(pollCount()).toBeGreaterThan(initial);
    expect(reads).toBe(1);
    await toggle();
    await visible('TCP Listener');
    expect(reads).toBe(2);
});

test('selecting a stopped channel reveals Start and POSTs the bulk _start endpoint', async () => {
    const { requests } = await mountApp('/dashboard');
    fireEvent.click(await visible('Demo Stopped'));
    await click('Start');
    expect(requests).toContainEqual({ method: 'POST', path: '/api/channels/_start', body: 'channelId=c-stopped' });
});

test('Start can include prerequisite channels and lets the engine order one bulk request', async () => {
    const { requests } = await mountApp('/dashboard', { fixtures: {
        'GET /channels/statuses': { list: { dashboardStatus: [
            { channelId: 'dependent', name: 'Dependent', state: 'STOPPED', statistics: {} },
            { channelId: 'middle', name: 'Middle', state: 'STOPPED', statistics: {} },
            { channelId: 'prerequisite', name: 'Prerequisite', state: 'STOPPED', statistics: {} },
        ] } },
        'GET /server/channelDependencies': { set: { channelDependency: [
            { dependentId: 'dependent', dependencyId: 'middle' },
            { dependentId: 'middle', dependencyId: 'prerequisite' }
        ] } },
    } });
    fireEvent.click(await visible('Dependent'));
    await click('Start');
    const prompt = await dialog('Channel dependencies');
    await visible('Middle', prompt);
    await visible('Prerequisite', prompt);
    await click('Include and start', prompt);
    const starts = requests.filter(r => r.method === 'POST' && r.path === '/api/channels/_start');
    expect(starts).toHaveLength(1);
    expect(new URLSearchParams(String(starts[0].body)).getAll('channelId').sort())
        .toEqual(['dependent', 'middle', 'prerequisite']);
});

test('Stop warns about dependents and can act on only the original selection', async () => {
    const { requests } = await mountApp('/dashboard', { fixtures: {
        'GET /channels/statuses': { list: { dashboardStatus: [
            { channelId: 'dependent', name: 'Dependent', state: 'STARTED', statistics: {} },
            { channelId: 'prerequisite', name: 'Prerequisite', state: 'STARTED', statistics: {} },
        ] } },
        'GET /server/channelDependencies': { set: { channelDependency: [
            { dependentId: 'dependent', dependencyId: 'prerequisite' }
        ] } },
    } });
    fireEvent.click(await visible('Prerequisite'));
    await click('Stop');
    const prompt = await dialog('Channel dependencies');
    await visible('Dependent', prompt);
    await click('Selected only', prompt);
    expect(requests).toContainEqual({ method: 'POST', path: '/api/channels/_stop', body: 'channelId=prerequisite' });
});

test('selecting a started channel reveals Pause and Stop (not Start)', async () => {
    await mountApp('/dashboard');
    fireEvent.click(await visible('Demo Started'));
    for (const name of ['Pause', 'Stop', 'View Messages', 'Clear Statistics']) {
        expect(isInaccessible(await screen.findByRole('button', { name }))).toBe(false);
    }
    expect(button('Start')).toBeNull();
});

test('re-emits dashboard:selection on channel selection', async () => {
    const { store } = await mountApp('/dashboard');
    const started = await visible('Demo Started');
    let selection: string[] = [];
    store.on('dashboard:selection', items => { selection = items.map((item: any) => item.channelId); });
    fireEvent.click(started);
    await waitFor(() => expect(selection).toEqual(['c-started']));
});

test('View Messages opens the first selected channel when selection order differs from the status response', async () => {
    await mountApp('/dashboard');
    fireEvent.click(await visible('Demo Stopped'));
    fireEvent.click(await visible('Demo Started'), { ctrlKey: true });
    await click('View Messages');
    await waitFor(() => expect(location.href).toMatch(/\/messages\/c-stopped$/));
    await screen.findByRole('region', { name: 'Message results', busy: false });
});

async function expandChannel(statuses = STATUSES_WITH_CONNECTORS) {
    const app = await mountApp('/dashboard', { fixtures: { 'GET /channels/statuses': statuses } });
    const row = (await visible('Conn Channel')).closest('tr')!;
    fireEvent.click(row.querySelector('.twisty')!);
    return app;
}

test('View Messages task filters to the selected source and keeps channel actions hidden', async () => {
    await expandChannel();
    fireEvent.click(await visible('Source'));
    expect(button('Remove All Messages')).toBeNull();
    await click('View Messages');
    await waitFor(() => expect(location.href).toMatch(/\/messages\/c-conn\?metaDataId=0$/));
    await screen.findByRole('region', { name: 'Message results', busy: false });
});

test('View Messages menu uses the right-clicked destination even when the source was selected', async () => {
    await expandChannel();
    fireEvent.click(await visible('Source'));
    await menuAction(await visible('Destination 1'), 'View Messages');
    await waitFor(() => expect(location.href).toMatch(/\/messages\/c-conn\?metaDataId=1$/));
    await screen.findByRole('region', { name: 'Message results', busy: false });
});

async function stopDestination(queueEnabled: boolean) {
    const statuses = structuredClone(STATUSES_WITH_CONNECTORS);
    statuses.list.dashboardStatus.splice(1);
    const destination = statuses.list.dashboardStatus[0].childStatuses!.dashboardStatus[1];
    Object.assign(destination, { queueEnabled });
    const { requests } = await expandChannel(statuses);
    await menuAction(await visible('Destination 1'), 'Stop Connector');
    return () => requests.filter(r => r.path === '/api/channels/c-conn/connector/1/_stop');
}

test('stopping a non-queued destination connector warns instead of silently doing nothing', async () => {
    const stops = await stopDestination(false);
    await visible(/queueing is not enabled/i);
    await visible(/Queueing must be enabled for a destination connector/i);
    expect(stops()).toHaveLength(0);
});

test('stopping a queued destination connector stops it with no warning', async () => {
    const stops = await stopDestination(true);
    expect(stops()).toContainEqual(expect.objectContaining({ method: 'POST' }));
    expect(screen.queryByText(/queueing is not enabled/i)).toBeNull();
});

test('Server Log keeps its entries when the selection changes (no remount wipe)', async () => {
    await mountApp('/dashboard', {
        plugins: [{ id: 'server-log', version: '1.0.0', entry: '/plugins/server-log/web/plugin.js' }],
        fixtures: {
            'GET /extensions/serverlog': { serverLogItem: [
                { id: '1', level: 'ERROR', category: 'test', lineNumber: '1',
                    message: 'boom log entry', date: { time: 1700000000000, timezone: 'UTC' } },
            ] },
        },
    });
    const entry = await visible(/boom log entry/);
    fireEvent.click(await visible('Demo Stopped'));
    expect(await visible(/boom log entry/)).toBe(entry);
    expect(screen.queryByText('No server log entries yet.')).toBeNull();
});

test('Send Message opens the editor dialog from the dashboard task pane', async () => {
    await mountApp('/dashboard');
    fireEvent.click(await visible('Demo Started'));
    await click('Send Message');
    expect(isInaccessible(await screen.findByRole('button', { name: 'Process Message' }))).toBe(false);
    expect(isInaccessible(document.querySelector<HTMLElement>('.modal-overlay')!)).toBe(false);
});

const statuses = { list: { dashboardStatus: [
    { channelId: 'visible', name: 'Visible Channel', state: 'STARTED', statistics: {} },
    { channelId: 'hidden', name: 'Hidden Channel', state: 'STARTED', statistics: {} },
] } };

for (const surface of ['table menu', 'cards task pane']) {
    test(`${surface} stops only selected channels that still match the filter`, async () => {
        const { requests } = await mountApp('/dashboard', { fixtures: { 'GET /channels/statuses': statuses } });
        const board = document.getElementById('app')!;
        const cards = surface === 'cards task pane';
        if (cards) await click('Card view');
        const filter = await screen.findByPlaceholderText(cards ? 'Filter channels & tags…' : 'Enter channel tag or name');
        fireEvent.click(await visible('Hidden Channel', board));
        await screen.findByRole('button', { name: 'Stop' });
        fill(filter, 'Visible Channel');
        expect(within(board).queryByText('Hidden Channel')).toBeNull();
        await waitFor(() => expect(button('Stop')).toBeNull());
        fill(filter, '');
        expect(button('Stop')).toBeNull();

        fireEvent.click(await visible('Visible Channel', board));
        fireEvent.click(await visible('Hidden Channel', board), { ctrlKey: true });
        if (cards) {
            fill(filter, 'Visible Channel');
            await click('Stop');
        } else {
            fireEvent.contextMenu(await visible('Visible Channel', board));
            const item = await screen.findByRole('menuitem', { name: 'Stop' });
            fireEvent.input(filter, { target: { value: 'Visible Channel' } });
            expect(within(board).queryByText('Hidden Channel')).toBeNull();
            await act(async () => { fireEvent.click(item); });
        }
        expect(requests).toContainEqual({ method: 'POST', path: '/api/channels/_stop', body: 'channelId=visible' });
    });
}

for (const mode of ['text', 'channel chip'] as const) {
    test(`Dashboard keeps selections cleared by ${mode} filtering while tags load`, async () => {
        const tags = gate();
        const { requests } = await mountApp('/dashboard', { fixtures: {
            'GET /channels/statuses': statuses,
            'GET /server/channelTags': async () => {
                await tags.hold();
                return { set: { channelTag: [] } };
            },
        } });
        try {
            await tags.started;
            fireEvent.click(await visible('Hidden Channel'));
            fireEvent.click(await visible('Visible Channel'), { ctrlKey: true });
            const board = document.querySelector<HTMLElement>('.dash-content')!;
            expect(within(board).getAllByRole('row', { selected: true })).toHaveLength(2);
            const filter = screen.getByPlaceholderText('Enter channel tag or name');
            if (mode === 'channel chip') {
                fill(filter, 'Channel');
                await visible('Hidden Channel', board);
                fireEvent.click(await screen.findByRole('option', { name: /Visible Channel/ }));
            } else {
                fill(filter, 'Visible Channel');
            }
            expect(within(board).queryByText('Hidden Channel')).toBeNull();
            if (mode === 'channel chip') {
                fireEvent.click(screen.getByTitle('Remove'));
            } else {
                fill(filter, '');
            }
            await visible('Hidden Channel', board);
            await click('Stop');
            expect(requests).toContainEqual({ method: 'POST', path: '/api/channels/_stop', body: 'channelId=visible' });
        } finally {
            await act(async () => tags.release());
        }
    });
}
