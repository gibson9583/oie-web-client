// @vitest-environment jsdom
import { expect, test } from 'vitest';
import { act, fireEvent, screen, waitFor } from '@testing-library/react';
import { CID, PATH, feedbackFixtures, message, rows } from '../../e2e/message-search-feedback-fixtures.js';
import type { EngineRequest } from '../engine.js';
import { gate } from '../extract/gate.js';
import { mountApp } from './app.jsx';
import { cell, click, dialog, dismiss, fill } from './message-actions.js';

function open(fixtures = {}, query = '') {
    localStorage.setItem('webadmin-prefs:e2e-server-1:1', JSON.stringify({ textSearchWarning: false }));
    return mountApp('/messages/' + CID + query, { fixtures: { ...feedbackFixtures, ...fixtures } });
}

const feedback = () => screen.queryAllByRole('status').map(s => s.textContent).filter(text => text?.startsWith('Search'));
const status = (text: string) => waitFor(() => expect(feedback()).toEqual([text]));
const results = () => screen.getByRole('region', { name: 'Message results' });
const counts = () => document.querySelector('.counts')?.textContent;

async function remove() {
    await click('Remove Message');
    await click('Remove', await dialog('Remove message'));
}

test('connectorNames discovery failure does not mislabel a successful message search', async () => {
    await open({ [`GET /channels/${CID}/connectorNames`]: { __status: 503, body: { error: 'Names unavailable' } } });
    await dismiss();
    await status('Search complete.');
    await cell('1000');
});

test('a completed message removal refresh supersedes a pending response from before the write', async () => {
    const hold = gate();
    let searches = 0, removed = false;
    await open({
        [`GET ${PATH}`]: async () => {
            const snapshot = removed ? [] : [message(42)];
            if (++searches === 2) await hold.hold();
            return { list: { message: snapshot } };
        },
        [`GET ${PATH}/42`]: message(42),
        [`DELETE ${PATH}/42`]: () => { removed = true; return ''; },
    });
    try {
        await status('Search complete.');
        fireEvent.click(await cell('42'));
        await click('Refresh');
        await hold.started;
        expect(searches).toBe(2);
        await remove();
        expect(searches).toBe(3);
        await status('Search complete. No messages found.');
        await act(async () => hold.release());
        expect(feedback()).toEqual(['Search complete. No messages found.']);
        expect(screen.queryByRole('cell', { name: '42' })).toBeNull();
        expect(counts()).toBe('No results');
    } finally { hold.release(); }
});

test('an empty page after pruning reports only that page as empty', async () => {
    await open({
        [`GET ${PATH}`]: (request: EngineRequest) => ({ list: { message: new URL(request.url()).searchParams.get('offset') === '0' ? rows : [] } }),
    });
    await status('Search complete.');
    await click('Next ›');
    await status('Search complete. No messages on this page.');
    expect(results().textContent).toContain('No messages on this page');
    expect(screen.queryByText('No messages found')).toBeNull();
});

test('invalid navigation targets do not claim an empty search and a manual search recovers', async () => {
    await open({}, '?messageId=invalid');
    await status('Search not run. Check the message ID.');
    expect(results().textContent).toContain('Search did not complete.');
    expect(screen.queryByText('No messages found')).toBeNull();
    await click('Search');
    await status('Search complete.');
});

for (const leave of ['channel', 'session']) {
    test(`late search feedback is discarded after a ${leave} change`, async () => {
        const pending = gate();
        let searches = 0;
        const app = await open({
            [`GET ${PATH}`]: async () => {
                if (++searches > 1) { await pending.hold(); return { __status: 503, body: { error: 'Old search failed' } }; }
                return { list: { message: rows } };
            },
            'GET /channels/c-stopped/messages': { list: { message: [message(77, 'c-stopped')] } },
        });
        try {
            await status('Search complete.');
            await click('Search');
            await pending.started;
            expect(searches).toBe(2);
            if (leave === 'channel') {
                fireEvent.change(screen.getByRole('combobox', { name: 'Channel' }), { target: { value: 'c-stopped' } });
                await cell('77');
            } else await app.expire();
            await act(async () => pending.release());
            expect(screen.queryByRole('dialog', { name: 'Error' })).toBeNull();
            expect(feedback()).toEqual(leave === 'channel' ? ['Search complete.'] : []);
        } finally { pending.release(); }
    });
}

for (const action of ['Next ›', 'Remove Message']) {
    test(`${action} failure does not suggest Search as a retry of the displayed result`, async () => {
        let fail = false;
        const requests: URLSearchParams[] = [];
        await open({
            [`GET ${PATH}`]: (request: EngineRequest) => {
                const params = new URL(request.url()).searchParams;
                requests.push(params);
                if (fail) return { __status: 503, body: { error: 'Messages unavailable' } };
                return { list: { message: Array.from({ length: 21 }, (_, i) => message(1000 - Number(params.get('offset')) - i)) } };
            },
            [`GET ${PATH}/count`]: { long: 100 },
            [`GET ${PATH}/980`]: message(980),
            [`DELETE ${PATH}/980`]: () => { fail = true; return ''; },
        });
        await status('Search complete.');
        await click('Count');
        expect(counts()).toBe('1–20 of 100');
        await click('Next ›');
        expect(counts()).toBe('21–40 of 100');
        const summary = screen.getByText(/^Current Search:/).textContent;
        fill(screen.getByPlaceholderText('Search message content…'), 'staged criteria');
        if (action === 'Remove Message') {
            fireEvent.click(await cell('980'));
            await remove();
        } else {
            fail = true;
            await click(action);
        }
        await dismiss();
        await status('Search failed.');
        expect(counts()).toBe('21–40 of 100');
        expect(screen.getByText(/^Current Search:/).textContent).toBe(summary);
        expect(requests.at(-1)!.get('textSearch')).toBeNull();
        expect(requests.at(-1)!.get('offset')).toBe(action === 'Next ›' ? '40' : '20');
        await click('Search');
        await dismiss();
        await status('Search failed. Try Search again.');
        expect(requests.at(-1)!.get('textSearch')).toBe('staged criteria');
        expect(requests.at(-1)!.get('offset')).toBe('0');
    });
}
