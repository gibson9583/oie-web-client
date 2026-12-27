// @vitest-environment jsdom
import { expect, test, vi } from 'vitest';
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { channelStatus } from '../../e2e/dialog-actions-fixtures.js';
import type { EngineRequest } from '../engine.js';
import { mountApp } from './app.jsx';
import { press } from './editor-controls.js';
import { click, dialog, dismiss, fill, visible } from './message-actions.js';

async function select(first: string, second?: string) {
    fireEvent.click(await visible(first));
    if (second) fireEvent.click(await visible(second), { ctrlKey: true });
}

for (const kind of ['channel', 'alert'] as const) {
    for (const multiple of [false, true]) {
        test(`${kind} deletion names exactly the confirmed targets (${multiple ? 'multiple' : 'single'})`, async () => {
            const names = kind === 'channel' ? ['Demo Started', 'Demo Stopped'] : ['Error Alert', 'Deploy Alert'];
            const ids = kind === 'channel' ? ['c-started', 'c-stopped'] : ['al-1', 'al-2'];
            const removed: string[] = [];
            await mountApp('/' + kind + 's', { fixtures: {
                [`DELETE /${kind}s/*`]: (request: EngineRequest) => {
                    removed.push(new URL(request.url()).pathname.split('/').pop()!);
                    return '';
                },
            } });
            await select(names[0], multiple ? names[1] : undefined);
            const title = `Delete ${kind}s`;
            const action = kind === 'channel' ? 'Delete Channel' : 'Delete Alert';
            await click(action);
            const form = await dialog(title);
            expect(form.textContent).toContain(`"${names[0]}"`);
            if (multiple) expect(form.textContent).toContain(`"${names[1]}"`);
            else expect(form.textContent).not.toContain(names[1]);
            expect(form.textContent).toContain('This cannot be undone.');
            expect(removed).toEqual([]);
            await click('Cancel', form);
            expect(screen.queryByRole('dialog', { name: title })).toBeNull();
            expect(removed).toEqual([]);
            await click(action);
            await click('Delete', await dialog(title));
            expect(removed).toEqual(multiple ? ids : [ids[0]]);
        });
    }
}

const clearStats = 'Clear Statistics';
const byName = (name: string) => screen.getByText(name);
const row = (name: string) => byName(name).closest('tr')!;
const item = () => screen.findByRole('menuitem', { name: clearStats });

async function dashboard(statuses: (writes: EngineRequest[]) => unknown, fixtures = {}) {
    const writes: EngineRequest[] = [];
    const app = await mountApp('/dashboard', { fixtures: {
        'GET /channels/statuses': () => ({ list: { dashboardStatus: statuses(writes) } }),
        'POST /channels/_clearStatistics': (request: EngineRequest) => { writes.push(request); return ''; },
        ...fixtures,
    } });
    return { writes, store: app.store, platform: app.platform };
}

async function picker() {
    await click(clearStats);
    return dialog(clearStats);
}

function errored(form: HTMLElement) {
    return within(form).getByRole('checkbox', { name: 'Errored' }) as HTMLInputElement;
}

async function clearErrors(form: HTMLElement) {
    fireEvent.click(errored(form));
    expect(errored(form).checked).toBe(true);
    await click('Clear', form);
    expect(screen.queryByRole('dialog', { name: clearStats })).toBeNull();
}

for (const cards of [false, true]) {
    test(`clear statistics resets only the chosen counters across selected channels and connectors in ${cards ? 'card' : 'table'} view`, async () => {
        const { writes } = await dashboard(requests => [
            channelStatus('first', 'First channel', 7, requests.length ? 0 : 1),
            channelStatus('second', 'Second channel', 3, requests.length ? 0 : 1),
            channelStatus('third', 'Third channel', 5),
        ]);
        await visible('First channel');
        const destination = () => row('First channel destination');
        if (cards) await click('Card view');
        else {
            fireEvent.click(row('First channel').querySelector('.twisty')!);
            expect(destination().querySelector('.cell-flag-err')?.textContent).toBe('1');
        }
        await select('First channel', 'Second channel');
        let form = await picker();
        expect(form.textContent).toContain('"First channel"');
        expect(form.textContent).toContain('"Second channel"');
        expect(form.textContent).not.toContain('Third channel');
        const checked = () => within(form).queryAllByRole('checkbox', { checked: true });
        expect(within(form).getAllByRole('checkbox')).toHaveLength(4);
        expect(checked()).toHaveLength(0);
        await click('Clear', form);
        expect((await dialog('Warning')).textContent).toContain('Select at least one statistic to clear');
        await dismiss('Warning');
        expect(await dialog(clearStats)).toBe(form);
        expect(writes).toHaveLength(0);
        fireEvent.click(errored(form));
        await click('Invert Selection', form);
        expect(errored(form).checked).toBe(false);
        expect(checked()).toHaveLength(3);
        await click('Cancel', form);
        expect(screen.queryByRole('dialog', { name: clearStats })).toBeNull();
        expect(writes).toHaveLength(0);
        form = await picker();
        expect(checked()).toHaveLength(0);
        await clearErrors(form);
        expect(writes).toHaveLength(1);
        expect(writes[0].headers()['content-type']).toContain('application/xml');
        expect(Object.fromEntries(new URL(writes[0].url()).searchParams)).toEqual({
            received: 'false', filtered: 'false', sent: 'false', error: 'true'
        });
        expect(writes[0].postData()).toBe('<map>'
            + '<entry><string>first</string><list><null/><int>0</int><int>7</int><int>12</int></list></entry>'
            + '<entry><string>second</string><list><null/><int>0</int><int>3</int><int>12</int></list></entry></map>');
        if (cards) {
            fireEvent.click(screen.getByRole('radio', { name: 'Lifetime' }));
            expect(screen.queryByRole('button', { name: clearStats })).toBeNull();
            fireEvent.contextMenu(byName('First channel'));
            await screen.findByRole('menuitem', { name: 'View Messages' });
            expect(screen.queryByRole('menuitem', { name: clearStats })).toBeNull();
        } else {
            await waitFor(() => expect(destination().querySelector('.cell-flag-err')).toBeNull());
            within(destination()).getByRole('cell', { name: '17' });
        }
    });
}

async function poll(name: string) {
    await act(async () => { await vi.advanceTimersByTimeAsync(21_000); });
    return screen.findByText(name);
}

for (const surface of ['channel', 'group', 'card']) {
    test(`clear statistics uses the current ${surface} menu targets when opening the picker`, async () => {
        vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
        const primary = channelStatus('primary', 'Original name', 7);
        const departed = channelStatus('departed', 'Departed', 3);
        const incoming = channelStatus('incoming', 'Incoming', 5);
        let statuses = [primary, departed, incoming];
        let groupMembers = [primary, departed];
        const { writes, store } = await dashboard(() => statuses, {
            'GET /channelgroups': () => ({ list: { channelGroup: {
                id: 'group', name: 'Processing', channels: { channel: groupMembers.map(ch => ({ id: ch.channelId })) }
            } } }),
        });
        await visible(primary.name);
        if (surface === 'card') await click('Card view');
        let selection: string[][] = [];
        if (surface === 'group') {
            store.on('dashboard:selection', (rows: { channelId: string; name: string }[]) => {
                selection = rows.map(r => [r.channelId, r.name]).sort();
            });
            fireEvent.contextMenu(row('[Processing]'));
        } else {
            await select(primary.name, departed.name);
            fireEvent.contextMenu(byName(primary.name));
        }
        await item();
        const updated = channelStatus('primary', 'Current name', 17);
        statuses = surface === 'group' ? [updated, departed, incoming] : [updated, incoming];
        groupMembers = [updated, incoming];
        await poll(updated.name);
        if (surface === 'group') {
            await waitFor(() => expect(row('[Processing]').compareDocumentPosition(row(incoming.name)) & Node.DOCUMENT_POSITION_FOLLOWING)
                .toBe(Node.DOCUMENT_POSITION_FOLLOWING));
        }
        fireEvent.click(await item());
        let form = await dialog(clearStats);
        expect(form.textContent).toContain(updated.name);
        expect(form.textContent).not.toContain(departed.name);
        if (surface === 'group') {
            expect(form.textContent).toContain(incoming.name);
            await click('Cancel', form);
            const selected = screen.getAllByRole('row', { selected: true });
            expect(selected).toHaveLength(2);
            expect(selected).toContain(row(updated.name));
            expect(selected).toContain(row(incoming.name));
            expect(selection).toEqual([[incoming.channelId, incoming.name], [updated.channelId, updated.name]]);
            form = await picker();
            expect(form.textContent).toContain(incoming.name);
            expect(form.textContent).toContain(updated.name);
            expect(form.textContent).not.toContain(departed.name);
            await click('Cancel', form);
            fireEvent.contextMenu(row('[Processing]'));
            fireEvent.click(await item());
            form = await dialog(clearStats);
        } else expect(form.textContent).not.toContain(incoming.name);
        statuses = [channelStatus('primary', 'Changed after opening', 27)];
        groupMembers = statuses;
        await poll('Changed after opening');
        await clearErrors(form);
        expect(writes).toHaveLength(1);
        const entries = String(writes[0].postData()).match(/<entry>.*?<\/entry>/g);
        const primaryEntry = '<entry><string>primary</string><list><null/><int>0</int><int>17</int><int>12</int></list></entry>';
        const incomingEntry = '<entry><string>incoming</string><list><null/><int>0</int><int>5</int><int>12</int></list></entry>';
        expect(entries?.sort()).toEqual(surface === 'group' ? [incomingEntry, primaryEntry] : [primaryEntry]);
    });
}

test('clear statistics resolves a connector menu by its current channel and metadata ID', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    let channel = channelStatus('primary', 'Original', 7);
    const { writes } = await dashboard(() => channel);
    await visible('Original');
    fireEvent.click(row('Original').querySelector('.twisty')!);
    fireEvent.contextMenu(byName('Original destination'));
    channel = channelStatus('primary', 'Renamed', 7);
    await poll('Renamed destination');
    fireEvent.click(await item());
    const form = await dialog(clearStats);
    expect(form.textContent).toContain('Renamed destination');
    await click('Cancel', form);
    fireEvent.contextMenu(byName('Renamed destination'));
    channel = channelStatus('primary', 'Replacement', 17);
    channel.childStatuses.dashboardStatus[1].name = 'Renamed destination';
    await poll('Replacement');
    await act(async () => { fireEvent.click(await item()); });
    expect(screen.queryByRole('menuitem', { name: clearStats })).toBeNull();
    expect(screen.queryByRole('dialog', { name: clearStats })).toBeNull();
    expect(writes).toHaveLength(0);
});

test('connector clear statistics follows the statistics range and the clear permission', async () => {
    const { platform } = await dashboard(() => [channelStatus('first', 'First channel', 7)]);
    await visible('First channel');
    fireEvent.click(row('First channel').querySelector('.twisty')!);
    const task = () => screen.queryByRole('button', { name: clearStats });
    const menuItem = async () => {
        fireEvent.contextMenu(byName('Archive'));
        await screen.findByRole('menuitem', { name: 'Refresh' });
        const found = screen.queryByRole('menuitem', { name: clearStats });
        fireEvent.keyDown(screen.getByRole('menu'), { key: 'Escape' });
        await waitFor(() => expect(screen.queryByRole('menu')).toBeNull());
        return found;
    };
    await press(byName('Source'));
    expect(task()).not.toBeNull();
    expect(await menuItem()).not.toBeNull();
    await press(screen.getByRole('radio', { name: 'Lifetime' }));
    expect(task()).toBeNull();
    expect(await menuItem()).toBeNull();
    await press(screen.getByRole('radio', { name: 'Current' }));
    expect(task()).not.toBeNull();
    platform.setAuthorizationController({ checkTask: (group: string, action: string) =>
        group !== 'dashboard' || action !== 'doClearStats' });
    await press(byName('First channel destination'));
    expect(task()).toBeNull();
    expect(await menuItem()).toBeNull();
});

test('remove-all confirmation names only the channels included by the running-channel option', async () => {
    const removed: string[] = [];
    await mountApp('/dashboard', { fixtures: {
        'DELETE /channels/*/messages/_removeAll?clearStatistics=true&restartRunningChannels=false': (request: EngineRequest) => {
            removed.push(new URL(request.url()).pathname.split('/')[3]);
            return '';
        },
    } });
    await select('Demo Started', 'Demo Stopped');
    await click('Remove All Messages');
    const options = await dialog('Remove All Messages');
    expect(options.textContent).toContain('"Demo Started"');
    expect(options.textContent).toContain('"Demo Stopped"');
    await click('Remove All', options);
    const confirmation = await dialog('Remove All Messages');
    expect(confirmation.textContent).toContain('channel "Demo Stopped"');
    expect(confirmation.textContent).not.toContain('Demo Started');
    fill(within(confirmation).getByRole('textbox'), 'REMOVEALL');
    await click('OK', confirmation);
    expect(removed).toEqual(['c-stopped']);
});
