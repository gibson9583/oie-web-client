// @vitest-environment jsdom
import { beforeEach, expect, test, vi } from 'vitest';
import { act, fireEvent, screen, within } from '@testing-library/react';
import { setState } from '../../web-administrator/client/core/store.js';
import { captureEngineSession, discardEngineResponses } from '../../web-administrator/client/core/engine-fetch.js';
import { writeImportedChannel } from '../../web-administrator/client/react/channel-import-write.js';
import { installEngine, type EngineRequest } from '../engine.js';
import { mountApp } from '../components/app.jsx';

const channel = { '@version': '4.6.0', id: 'c-started', name: 'Demo Started', revision: 1 };
const xml = '<channel version="4.6.0"><id>c-started</id><name>Demo Started</name><revision>1</revision></channel>';
const latest = (userId?: string | number) => ({ channel: { ...channel, revision: 8,
    exportData: { metadata: { userId, lastModified: { time: 1_900_000_000_000, timezone: 'UTC' } } } } });
const submit = (format: 'xml' | 'json') =>
    writeImportedChannel(channel, captureEngineSession(), format === 'xml' ? xml : undefined);

beforeEach(() => { setState('user', { id: 1 }); });

function checkWire(requests: EngineRequest[], format: string, overrides: boolean[]) {
    const writes = requests.filter(r => r.method() === 'PUT');
    expect(writes.map(r => new URL(r.url()).search)).toEqual(overrides.map(o => '?override=' + o));
    for (const request of writes) {
        expect(new URL(request.url()).pathname).toBe('/api/channels/c-started');
        expect(request.headers()['content-type']).toContain('application/' + format);
        expect(request.postData()).toBe(format === 'xml' ? xml : JSON.stringify({ channel }));
    }
}

async function conflict(read: unknown, retry: unknown = true) {
    let writes = 0;
    return installEngine({
        'GET /channels/c-started': read,
        'PUT /channels/c-started': () => ++writes === 1 ? false : retry,
    });
}

async function conflictDialog() {
    const dialog = await screen.findByRole('dialog', { name: 'Channel Modified' });
    expect(dialog.textContent).toContain('The saved channel "Demo Started" has changed, or its edit timestamp could not be verified. Overwrite it with your changes?');
    return dialog;
}

// Only the Channels view owns the success toast and releases the import action on cancel.
async function cancelJsonImport(read: unknown) {
    const writes: EngineRequest[] = [];
    const app = await mountApp('/channels', { fixtures: {
        'GET /channels/c-started': read,
        'PUT /channels/c-started': (request: EngineRequest) => {
            writes.push(request);
            return writes.length > 1;
        },
    } });
    const mutationsAndLookup = () => app.requests
        .filter(r => r.method !== 'GET' || r.path === '/api/channels/c-started').map(r => r.method);
    await screen.findAllByText(channel.name);
    const upload = async () => {
        fireEvent.click(screen.getByRole('button', { name: 'Import Channel' }));
        const file = new File([JSON.stringify({ channel })], 'parity.json', { type: 'application/json' });
        fireEvent.change(document.querySelector('input[type=file]')!, { target: { files: [file] } });
        const warning = await screen.findByRole('dialog', { name: 'Warning' });
        fireEvent.click(within(warning).getByRole('button', { name: 'OK' }));
        const overwrite = await screen.findByRole('dialog', { name: 'Import Channel' });
        fireEvent.click(within(overwrite).getByRole('button', { name: 'Yes' }));
    };

    await upload();
    const dialog = await conflictDialog();
    expect(mutationsAndLookup()).toEqual(['PUT', 'GET']);
    checkWire(writes, 'json', [false]);
    await act(async () => { fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' })); });
    expect(document.querySelector('[role=dialog], .toast-msg')).toBeNull();
    expect(mutationsAndLookup()).toEqual(['PUT', 'GET']);

    await upload();
    await screen.findByText('Imported parity.json', { selector: '.toast-msg' });
    expect(mutationsAndLookup()).toEqual(['PUT', 'GET', 'PUT']);
    checkWire(writes, 'json', [false, false]);
}

for (const format of ['xml', 'json'] as const) {
    for (const year of [2001, 2040]) {
        test(`${format} overwrite import omits startEdit with browser clock ${year}`, async () => {
            vi.useFakeTimers({ toFake: ['Date'] });
            vi.setSystemTime(new Date(`${year}-01-01T00:00:00Z`));
            const requests = await installEngine({ 'PUT /channels/c-started': true });
            await expect(submit(format)).resolves.toBe(true);
            checkWire(requests, format, [false]);
            expect(requests).toHaveLength(1);
        });
    }

    test(`${format} import retries a conflict saved by the current user without prompting`, async () => {
        const requests = await conflict(latest('1'));
        await expect(submit(format)).resolves.toBe(true);
        expect(screen.queryByRole('dialog')).toBeNull();
        expect(requests.map(r => r.method())).toEqual(['PUT', 'GET', 'PUT']);
        checkWire(requests, format, [false, true]);
    });

    for (const saver of ['another user', 'unknown user']) for (const choice of ['Cancel', 'Overwrite']) {
        test(`${format} import lets the user ${choice.toLowerCase()} a conflict saved by ${saver}`, async () => {
            const read = latest(saver === 'another user' ? 2 : undefined);
            if (format === 'json' && choice === 'Cancel') return cancelJsonImport(read);
            const requests = await conflict(read);
            const pending = submit(format);
            const dialog = await conflictDialog();
            expect(requests.map(r => r.method())).toEqual(['PUT', 'GET']);
            checkWire(requests, format, [false]);
            fireEvent.click(within(dialog).getByRole('button', { name: choice }));
            await expect(pending).resolves.toBe(choice === 'Overwrite');
            expect(screen.queryByRole('dialog')).toBeNull();
            if (choice === 'Cancel') {
                checkWire(requests, format, [false]);
                await expect(submit(format)).resolves.toBe(true);
            }
            expect(requests.map(r => r.method())).toEqual(['PUT', 'GET', 'PUT']);
            checkWire(requests, format, [false, choice === 'Overwrite']);
        });
    }
}

for (const [failure, read, retry, message] of [
    ['lookup error', { __status: 500, body: 'latest channel lookup failed' }, true, 'latest channel lookup failed'],
    ['missing channel', { channel: null }, true, 'channel was removed'],
    ['wrong channel ID', { channel: { ...latest(1).channel, id: 'other' } }, true, 'channel was removed'],
    ['retry rejected', latest(1), false, 'engine did not confirm the channel save'],
    ['retry error', latest(1), { __status: 500, body: 'forced overwrite failed' }, 'forced overwrite failed'],
] as const) {
    test(`channel overwrite import stops safely on ${failure}`, async () => {
        const requests = await conflict(read, retry);
        await expect(submit('xml')).rejects.toThrow(message);
        expect(requests.map(r => r.method())).toEqual(failure.startsWith('retry') ? ['PUT', 'GET', 'PUT'] : ['PUT', 'GET']);
        checkWire(requests, 'xml', failure.startsWith('retry') ? [false, true] : [false]);
    });
}

test('an old conflict prompt cannot authorize an overwrite in a replacement session', async () => {
    const requests = await conflict(latest(2));
    const pending = submit('json');
    const dialog = await screen.findByRole('dialog', { name: 'Channel Modified' });
    discardEngineResponses();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Overwrite' }));
    await expect(pending).rejects.toThrow('previous session');
    checkWire(requests, 'json', [false]);
});
