// @vitest-environment jsdom
import { expect, test } from 'vitest';
import { act, fireEvent, screen, waitFor } from '@testing-library/react';
import type { EngineRequest } from '../engine.js';
import { gate } from '../extract/gate.js';
import { mountApp } from './app.jsx';
import { cell, click, dialog, dismiss, fill, visible } from './message-actions.js';
import { preferenceKey, invalidSize, events, eventResponse } from '../../e2e/event-page-size-fixtures.js';

const size = () => screen.getByRole('spinbutton', { name: 'Page Size' });
const submit = () => fireEvent.keyDown(size(), { key: 'Enter' });
const searchTask = () => click('Search', document.querySelector<HTMLElement>('.view-tasks')!);
const counts = (text: string) => waitFor(() => expect(document.querySelector('.counts')?.textContent).toBe(text));

async function closeError(text = invalidSize) {
    expect((await dialog('Error')).textContent).toContain(text);
    await dismiss();
}

async function openEvents(overrides: Record<string, unknown> = {}) {
    const searches: { offset: number; limit: number }[] = [];
    const calls: string[] = [];
    await mountApp('/events', {
        fixtures: {
            'GET /events/maxEventId': '1044',
            'GET /events/count': { long: 45 },
            ...overrides,
            'GET /events': (request: EngineRequest) => {
                const params = new URL(request.url()).searchParams;
                searches.push({ offset: Number(params.get('offset')), limit: Number(params.get('limit')) });
                const respond = overrides['GET /events'];
                return typeof respond === 'function' ? respond(request) : eventResponse(request);
            },
        },
        intercept: path => { if (path === '/api/events' || path === '/api/events/count') calls.push(path); },
    });
    await cell('Event 1000');
    return { searches, calls };
}

test('new events enter only on Search, including after Prev returns to page one', async () => {
    let newest = 1009, lookups = 0;
    const bounds: string[] = [];
    const matching = (request: EngineRequest) => {
        const max = new URL(request.url()).searchParams.get('maxEventId');
        bounds.push(String(max));
        return events.filter(row => row.id <= newest && row.id <= Number(max)).reverse();
    };
    localStorage.setItem(preferenceKey, JSON.stringify({ eventPageSize: 5 }));
    await mountApp('/events', { fixtures: {
        'GET /events/maxEventId': () => { lookups++; return { int: newest }; },
        'GET /events': (request: EngineRequest) => {
            const offset = Number(new URL(request.url()).searchParams.get('offset'));
            return { list: { serverEvent: matching(request).slice(offset, offset + 5) } };
        },
        'GET /events/count': (request: EngineRequest) => String(matching(request).length),
    } });
    const names = () => screen.getAllByRole('cell', { name: /^Event / });
    const page = () => names().map(item => item.textContent);
    const firstPage = ['Event 1009', 'Event 1008', 'Event 1007', 'Event 1006', 'Event 1005'];
    await waitFor(() => expect(page()).toEqual(firstPage));
    newest += 2;
    await click('Next');
    expect(page()).toEqual(['Event 1004', 'Event 1003', 'Event 1002', 'Event 1001', 'Event 1000']);
    await counts('6–10 of 10');
    await click('Prev');
    expect(page()).toEqual(firstPage);
    expect(lookups).toBe(1);
    expect(bounds).toEqual(Array(6).fill('1009'));
    fireEvent.contextMenu(names()[0]);
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Refresh' }));
    await waitFor(() => expect(bounds).toHaveLength(8));
    expect(page()).toEqual(firstPage);
    newest++;
    await searchTask();
    expect(page()[0]).toBe('Event 1012');
    expect(bounds.slice(6)).toEqual(['1009', '1009', '1012', '1012']);
});

test('failed counts keep full and partial pages usable and retry on Prev', async () => {
    let fail = false;
    await openEvents({ 'GET /events/count': () => fail ? { __status: 500 } : '45' });
    fail = true;
    fill(size(), '37');
    submit();
    await counts('1–37 of unknown');
    await click('Next');
    await counts('38–45 of unknown');
    await cell('Event 1044');
    expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Next' }).disabled).toBe(true);
    fail = false;
    await click('Prev');
    await counts('1–37 of 45');
});

for (const failure of ['search', 'maxEventId']) {
    test(`custom event page sizes can be retried after ${failure} failure`, async () => {
        let fail = false;
        const { searches } = await openEvents({
            [failure === 'search' ? 'GET /events' : 'GET /events/maxEventId']: (request: EngineRequest) => fail
                ? { __status: 500, body: { error: `${failure} unavailable` } }
                : failure === 'search' ? eventResponse(request) : '1044',
        });
        fail = true;
        fill(size(), '1');
        submit();
        await closeError(`${failure} unavailable`);
        await counts('1–45 of 45');
        if (failure === 'maxEventId') expect(searches).toHaveLength(1);
        fail = false;
        submit();
        await counts('1–1 of 45');
        expect(searches.at(-1)).toEqual({ offset: 0, limit: 1 });
    });
}

for (const replacement of ['invalid', 'newer'] as const) {
    test(`pending event page-size search ${replacement === 'invalid' ? 'survives invalid input' : 'yields to a newer search'}`, async () => {
        const pending = gate();
        let countReads = 0;
        const { searches, calls } = await openEvents({ 'GET /events': async (request: EngineRequest) => {
            if (replacement === 'invalid' && new URL(request.url()).searchParams.get('limit') === '37') await pending.hold();
            return eventResponse(request);
        }, 'GET /events/count': async () => {
            if (++countReads === 2 && replacement === 'newer') await pending.hold();
            return { long: 45 };
        } });
        try {
            fill(size(), '37');
            submit();
            await pending.started;
            expect(searches.at(-1)?.limit).toBe(37);
            await waitFor(() => expect(calls).toHaveLength(4));
            fill(size(), replacement === 'invalid' ? '' : '1');
            submit();
            if (replacement === 'invalid') {
                await closeError();
                expect(calls).toHaveLength(4);
            } else {
                await counts('1–1 of 45');
            }
            await act(async () => pending.release());
            await counts(replacement === 'invalid' ? '1–37 of 45' : '1–1 of 45');
        } finally { pending.release(); }
    });
}

test('zero is a valid boundary and a superseded maximum ID cannot launch a stale query', async () => {
    const pending = gate();
    let lookups = 0;
    const bounds: (string | null)[] = [];
    await mountApp('/events', { fixtures: {
        'GET /events/maxEventId': async () => {
            if (++lookups === 1) return '0';
            if (lookups === 2) { await pending.hold(); return '1000'; }
            return '1044';
        },
        'GET /events': (request: EngineRequest) => {
            const bound = new URL(request.url()).searchParams.get('maxEventId');
            bounds.push(bound);
            return bound === '0' ? { list: { serverEvent: [] } } : eventResponse(request);
        },
        'GET /events/count': (request: EngineRequest) => new URL(request.url()).searchParams.get('maxEventId') === '0' ? '0' : '45',
    } });
    await visible('No events found');
    try {
        await searchTask();
        await pending.started;
        expect(lookups).toBe(2);
        await searchTask();
        await counts('1–45 of 45');
        await act(async () => pending.release());
        expect(bounds).toEqual(['0', '1044']);
    } finally { pending.release(); }
});
