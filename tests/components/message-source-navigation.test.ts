// @vitest-environment jsdom
import { expect, test } from 'vitest';
import { act, fireEvent, screen, within } from '@testing-library/react';
import { ORIGIN, UPSTREAM, ORIGINAL_ID, map, singular, message, navigationFixtures } from '../../e2e/message-source-navigation-fixtures.js';
import type { EngineRequest } from '../engine.js';
import { gate } from '../extract/gate.js';
import { mountApp, disposeApp } from './app.jsx';
import { cell, click, dialog, dismiss, visible } from './message-actions.js';

const target = `/messages/${UPSTREAM}?messageId=42`;
const origin = '/messages/' + ORIGIN;
const pair = () => [message(UPSTREAM, '42'), message(UPSTREAM, '43')];

async function setup(messages: ReturnType<typeof message>[], path = target, overrides = {}, failure?: string) {
    const searches: URL[] = [];
    const base = navigationFixtures(messages, accept => expect.soft(accept).toBe('application/xml'));
    const fixtures: Record<string, unknown> = { ...base, ...overrides };
    let attempts = 0;
    const failedPath = failure === 'metadata' ? 'metaDataColumns' : failure === 'search' ? 'messages' : 'messages/' + failure;
    for (const endpoint of ['messages', 'messages/maxMessageId', 'messages/count', 'metaDataColumns'] as const) {
        const key = `GET /channels/*/${endpoint}` as const;
        const reply = base[key];
        fixtures[key] = (request: EngineRequest) => {
            if (endpoint === 'messages') searches.push(new URL(request.url()));
            if (endpoint === failedPath && ++attempts === 1) return { __status: 403, body: { error: failure + ' unavailable' } };
            return typeof reply === 'function' ? reply(request) : reply;
        };
    }
    const { requests } = await mountApp(path, { fixtures });
    const details = () => requests.filter(r => /\/messages\/\d+$/.test(r.path));
    return { searches, details };
}

function expectPageSearch(url: URL) {
    expect(url.pathname).toBe(`/api/channels/${UPSTREAM}/messages`);
    expect(url.searchParams.has('minMessageId')).toBe(false);
    expect(url.searchParams.get('maxMessageId')).toBe('43');
    expect(url.searchParams.get('offset')).toBe('0');
    expect(url.searchParams.get('limit')).toBe('21');
}

for (const endpoint of ['maxMessageId', 'count', 'search', 'metadata']) {
    test(`a ${endpoint} failure is visible and an ordinary search can recover`, async () => {
        const { searches, details } = await setup(pair(), target, {}, endpoint);
        expect((await dialog('Error')).textContent).toContain(`${endpoint} unavailable`);
        expect(details()).toHaveLength(0);
        expect(searches).toHaveLength(endpoint === 'search' ? 1 : 0);
        await dismiss();
        await click('Search');
        await cell('43');
        expect(document.querySelector('table.msg-table tr.selected')).toBeNull();
        expectPageSearch(searches.at(-1)!);
        expect(location.href).toMatch(new RegExp('/messages/' + UPSTREAM + '$'));
    });
}

test('the source trail shows a single hop from a destination row, and hides without a source', async () => {
    await setup([message(ORIGIN, ORIGINAL_ID, singular()), message(ORIGIN, '7')], origin);
    fireEvent.click(await cell(ORIGINAL_ID));
    const row = document.querySelector<HTMLElement>('table.msg-table tr.selected + tr')!;
    fireEvent.click(within(row).getByRole('cell', { name: 'HTTP Sender' }));
    const trail = await screen.findByRole('navigation', { name: 'Message source trail' });
    expect(trail.textContent).toBe(`Upstream #42›Origin #${ORIGINAL_ID}`);
    expect(trail.closest('.panel-header')?.textContent).toBe(trail.textContent);
    fireEvent.click(await cell('7'));
    expect((await visible('Message 7')).closest('.panel-header')).not.toBeNull();
    expect(screen.queryByRole('navigation', { name: 'Message source trail' })).toBeNull();
});

test('malformed pairs and references outside the source map remain ordinary mapping values', async () => {
    const row = message(ORIGIN, ORIGINAL_ID, map([
        { string: ['sourceChannelId', UPSTREAM] },
        { string: 'sourceMessageId', long: '-42' },
        { string: 'sourceChannelIds', list: { string: [UPSTREAM, ORIGIN] } },
        { string: 'sourceMessageIds', list: { long: ['42'] } },
        { string: ['ordinaryValue', 'keep this value'] },
    ]));
    Object.assign(row.connectorMessages.entry[0].connectorMessage, {
        connectorMapContent: singular(), channelMapContent: singular(), responseMapContent: singular(),
    });
    await setup([row], origin);
    fireEvent.click(await cell(ORIGINAL_ID));
    const tab = await screen.findByRole('tab', { name: 'Mappings' });
    fireEvent.mouseDown(tab, { button: 0 });
    fireEvent.click(tab);
    const mappings = (await screen.findByRole('columnheader', { name: 'Scope' })).closest('table.dt') as HTMLTableElement;
    expect(mappings.querySelectorAll('tbody tr')).toHaveLength(11);
    expect(within(mappings).queryByRole('link')).toBeNull();
    fireEvent.doubleClick(within(mappings).getByRole('cell', { name: 'ordinaryValue' }));
    expect((await dialog('Mapping Value')).textContent).toContain('keep this value');
});

test('an absent source message reports unavailability without fetching a different message', async () => {
    const { searches, details } = await setup([]);
    await visible(/message 42.*could not be located/i);
    expect(searches.length).toBeLessThanOrEqual(1);
    expect(details()).toHaveLength(0);
    expect(screen.queryByRole('tab', { name: 'Raw' })).toBeNull();
});

test('invalid message query IDs fail without a broad search', async () => {
    for (const id of ['invalid', '0', '9223372036854775808', '']) {
        const { searches, details } = await setup([message(ORIGIN, ORIGINAL_ID)], origin + '?messageId=' + id);
        await visible(/invalid message/i);
        expect(searches).toHaveLength(0);
        expect(details()).toHaveLength(0);
        await disposeApp();
    }
});

test('a manual search before channel names load supersedes source navigation', async () => {
    const names = gate();
    const { searches, details } = await setup([message(UPSTREAM, '43')], target, {
        'GET /channels/idsAndNames': async () => {
            await names.hold();
            return { map: { entry: [{ string: [UPSTREAM, 'Upstream'] }] } };
        },
    });
    try {
        await names.started;
        expect(searches).toHaveLength(0);
        await click('Advanced…');
        const advanced = await dialog('Advanced Search Filter');
        const bounds = advanced.querySelectorAll<HTMLInputElement>('input[type=number]');
        expect(bounds[0].value).toBe('');
        expect(bounds[1].value).toBe('');
        await click('OK', advanced);
        await click('Search');
        await cell('43');
        expect(location.href).toMatch(new RegExp('/messages/' + UPSTREAM + '$'));
        expectPageSearch(searches[0]);
        expect(document.querySelector('table.msg-table tr.selected')).toBeNull();
        await act(async () => names.release());
        await visible('Channel Messages - Upstream');
        await cell('43');
        expect(searches).toHaveLength(1);
        expect(details()).toHaveLength(0);
    } finally { names.release(); }
});

test('invalid positioning counts fail without searching and ordinary searches recover', async () => {
    for (const rank of [null, 'oops', -1, 1.5, '2147483661']) {
        const { searches, details } = await setup(pair(), target, {
            [`GET /channels/${UPSTREAM}/messages/count`]: { long: rank },
        });
        expect((await dialog('Error')).textContent).toContain('Unable to determine the message page');
        expect(searches).toHaveLength(0);
        expect(details()).toHaveLength(0);
        await dismiss();
        await click('Search');
        await cell('43');
        expect(searches).toHaveLength(1);
        expectPageSearch(searches[0]);
        expect(details()).toHaveLength(0);
        await disposeApp();
    }
});
