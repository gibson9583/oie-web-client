// @vitest-environment jsdom
import { expect, test } from 'vitest';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { setPrefs } from '../../web-administrator/client/core/prefs.js';
import { MessagesView } from '../../web-administrator/client/react/views/messages.js';
import { gate } from './gate.js';
import { installEngine, type EngineRequest } from '../engine.js';

const channelId = 'c-started';
const endpoint = 'GET /channels/c-started/messages';
const message = (id: number) => ({ messageId: String(id), channelId,
    connectorMessages: { entry: { int: 0, connectorMessage: { metaDataId: 0, connectorName: 'Source', status: 'RECEIVED' } } } });
const refused = { __status: 503, body: { error: 'Unavailable' } };
const click = (name: string) => fireEvent.click(screen.getByRole('button', { name }));
const feedback = (text: string) => waitFor(() => expect(screen.getByText(text).closest('[role=status]')).toBeTruthy());
const criteria = () => screen.getByPlaceholderText('Search message content…');
const region = () => screen.getByRole('region', { name: 'Message results' });

async function open(fixtures: Record<string, unknown>, query = {}) {
    await installEngine({
        [endpoint]: { list: { message: [message(1000)] } },
        [endpoint + '/maxMessageId']: { long: 1000 },
        'GET /channels/idsAndNames': { map: { entry: [{ string: [channelId, 'Demo Started'] }] } },
        ...fixtures
    });
    setPrefs({ textSearchWarning: false });
    render(<MessagesView params={{ channelId }} query={query} />);
}

async function closeError() {
    const error = await screen.findByRole('dialog', { name: 'Error' });
    fireEvent.click(within(error).getByText('Close'));
    await waitFor(() => expect(error.isConnected).toBe(false));
}

for (const failure of ['boundary', 'position']) {
    test(`an initial ${failure} failure is not reported as an empty success and can be retried`, async () => {
        let fail = true, searches = 0;
        await open({
            [endpoint + '/maxMessageId']: () => failure === 'boundary' && fail ? refused : { long: 1000 },
            [endpoint + '/count']: () => failure === 'position' && fail ? refused : { long: 2 },
            [endpoint]: () => { searches++; return { list: { message: [message(42)] } }; },
        }, failure === 'position' ? { messageId: '42' } : {});
        await closeError();
        expect(screen.getByText(/^Search failed/).closest('[role=status]')).toBeTruthy();
        expect(region().getAttribute('aria-busy')).toBe('false');
        expect(region().textContent).toContain('Search did not complete.');
        expect(screen.queryByText('No messages found')).toBeNull();
        expect(searches).toBe(0);
        fail = false;
        click('Search');
        await feedback('Search complete.');
        expect(screen.getByRole('cell', { name: '42' })).toBeTruthy();
        expect(searches).toBe(1);
    });
}

test('idsAndNames discovery failure does not mislabel a successful message search', async () => {
    await open({ 'GET /channels/idsAndNames': refused });
    await closeError();
    await feedback('Search complete.');
    expect(screen.getByRole('cell', { name: '1000' })).toBeTruthy();
});

for (const olderFails of [false, true]) {
    test(`superseded ${olderFails ? 'failure' : 'success'} before the latest response cannot change its feedback`, async () => {
        const old = gate(), latest = gate();
        let searches = 0;
        await open({
            [endpoint]: async () => {
                const call = ++searches;
                if (call === 2) {
                    await old.hold();
                    return olderFails ? refused : { list: { message: [message(2)] } };
                }
                if (call === 3) { await latest.hold(); return { list: { message: [] } }; }
                return { list: { message: [message(1)] } };
            }
        });
        try {
            await feedback('Search complete.');
            click('Search');
            await waitFor(() => expect(searches).toBe(2));
            fireEvent.change(criteria(), { target: { value: 'latest' } });
            fireEvent.keyDown(criteria(), { key: 'Enter' });
            await waitFor(() => expect(searches).toBe(3));
            await act(async () => old.release());
            await feedback('Searching messages…');
            expect(region().getAttribute('aria-busy')).toBe('true');
            await act(async () => latest.release());
            await feedback('Search complete. No messages found.');
            expect(screen.queryByRole('dialog', { name: 'Error' })).toBeNull();
            expect(screen.queryByRole('cell', { name: '2' })).toBeNull();
            expect(screen.getByText(/^Current Search:/).textContent).toContain('latest');
            expect(searches).toBe(3);
        } finally { old.release(); latest.release(); }
    });
}

for (const action of ['‹ Prev', '« First', 'Last »']) {
    test(`${action} failure does not suggest Search as a retry of the displayed result`, async () => {
        let fail = false;
        const requests: URLSearchParams[] = [];
        await open({
            [endpoint]: (request: EngineRequest) => {
                const params = new URL(request.url()).searchParams;
                requests.push(params);
                if (fail) return refused;
                return { list: { message: Array.from({ length: 21 }, (_, i) => message(1000 - Number(params.get('offset')) - i)) } };
            },
            [endpoint + '/count']: { long: 100 },
        });
        await feedback('Search complete.');
        click('Count');
        await screen.findByText('1–20 of 100');
        click('Next ›');
        await screen.findByText('21–40 of 100');
        const summary = screen.getByText(/^Current Search:/).textContent;
        fireEvent.change(criteria(), { target: { value: 'staged criteria' } });
        fail = true;
        click(action);
        await closeError();
        await feedback('Search failed.');
        expect(screen.getByText('21–40 of 100')).toBeTruthy();
        expect(screen.getByText(/^Current Search:/).textContent).toBe(summary);
        expect(requests.at(-1)!.get('textSearch')).toBeNull();
        expect(requests.at(-1)!.get('offset')).toBe(action === 'Last »' ? '80' : '0');
        click('Search');
        await closeError();
        await feedback('Search failed. Try Search again.');
        expect(requests.at(-1)!.get('textSearch')).toBe('staged criteria');
        expect(requests.at(-1)!.get('offset')).toBe('0');
        expect(requests).toHaveLength(4);
    });
}
