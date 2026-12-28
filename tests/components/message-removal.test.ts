// @vitest-environment jsdom
import { expect, test } from 'vitest';
import { act, fireEvent, screen, within } from '@testing-library/react';
import { CID, MESSAGE_ID, NAMES, removalFixtures } from '../../e2e/message-removal-fixtures.js';
import type { EngineRequest } from '../engine.js';
import { gate } from '../extract/gate.js';
import { mountApp } from './app.jsx';
import { cell, click, dialog } from './message-actions.js';

async function setup(options = {}) {
    const state = removalFixtures<EngineRequest>(options);
    await mountApp('/messages/' + CID, { fixtures: state.fixtures });
    await cell(MESSAGE_ID);
    return state;
}

async function openRemoval(surface = 'rail', metaDataId = 7) {
    const target = await cell(metaDataId === 0 ? MESSAGE_ID : NAMES[metaDataId]);
    if (surface === 'menu') {
        fireEvent.contextMenu(target);
        const menu = await screen.findByRole('menu');
        fireEvent.click(within(menu).getByRole('menuitem', { name: 'Remove Message' }));
    } else {
        fireEvent.click(target);
        await click('Remove Message');
    }
    return dialog('Remove message');
}

function expectTarget(requests: EngineRequest[], metaDataId = 7) {
    expect(requests).toHaveLength(1);
    const url = new URL(requests[0].url());
    expect(url.pathname).toBe(`/api/channels/${CID}/messages/${MESSAGE_ID}`);
    expect([...url.searchParams]).toEqual([['metaDataId', String(metaDataId)]]);
}

for (const surface of ['rail', 'menu']) {
    for (const metaDataId of [7, 0]) {
        test(`${surface} removal keeps ${metaDataId ? 'the destination' : 'the whole-message source'} scope`, async () => {
            const state = await setup();
            const confirmation = await openRemoval(surface, metaDataId);
            const prompt = confirmation.textContent;
            expect(prompt).toContain(MESSAGE_ID);
            if (metaDataId) {
                expect(prompt).toContain(NAMES[metaDataId]);
                expect(prompt).toMatch(/destination/i);
            } else expect(prompt).toContain('all its destinations');
            expect(prompt).toContain('WARNING: Removing a Source message will remove all of its destinations.');
            expect(prompt).toContain('The channel must be stopped for an unfinished message to be removed.');
            await click('Remove', confirmation);
            expectTarget(state.deletes, metaDataId);
            expect(state.searches()).toBe(2);
            expect(document.querySelector('.toast-msg')).toBeNull();
        });
    }
}

test('rail keeps a destination-only parent inactive while its child remains removable', async () => {
    const state = await setup({ includeSource: false });
    fireEvent.click(await cell(MESSAGE_ID));
    expect(screen.queryByRole('button', { name: 'Remove Message' })).toBeNull();
    expect(screen.queryByRole('dialog', { name: 'Remove message' })).toBeNull();
    expect(state.deletes).toHaveLength(0);
    expect(state.searches()).toBe(1);
    const confirmation = await openRemoval();
    expect(confirmation.textContent).toContain('Archive');
    await click('Remove', confirmation);
    expectTarget(state.deletes);
    expect(state.searches()).toBe(2);
});

test('cancel leaves the message untouched and the reprocess preference cannot bypass removal confirmation', async () => {
    const state = await setup();
    await click('Cancel', await openRemoval());
    expect(screen.queryByRole('dialog', { name: 'Remove message' })).toBeNull();
    expect(state.deletes).toHaveLength(0);
    expect(state.searches()).toBe(1);
    const { setPrefs } = await import('../../web-administrator/client/core/prefs.js');
    act(() => setPrefs({ confirmReprocessRemove: false }));
    const confirmation = await openRemoval();
    expect(state.deletes).toHaveLength(0);
    await click('Remove', confirmation);
    expectTarget(state.deletes);
    expect(screen.queryByRole('dialog', { name: 'Remove message' })).toBeNull();
    expect(state.searches()).toBe(2);
});

test('confirmation stays bound to its destination when the selected row changes', async () => {
    const state = await setup();
    const source = await cell(MESSAGE_ID);
    const confirmation = await openRemoval();
    expect(confirmation.textContent).toContain('Archive');
    fireEvent.click(source);
    expect(document.querySelector('.msg-table tr.selected')).toBe(source.closest('tr'));
    expect(source.closest('tr')!.className).not.toMatch(/child/);
    await click('Remove', confirmation);
    expectTarget(state.deletes);
});

test('a confirmation cannot delete after its session expires', async () => {
    const state = await setup();
    const confirmation = await openRemoval();
    const { discardEngineResponses } = await import('../../web-administrator/client/core/engine-fetch.js');
    discardEngineResponses();
    await click('Remove', confirmation);
    expect(screen.queryByRole('dialog', { name: 'Remove message' })).toBeNull();
    expect(state.deletes).toHaveLength(0);
    expect(state.searches()).toBe(1);
});

test('a pending removal response cannot refresh results after session expiry', async () => {
    const pending = gate();
    const state = await setup({ remove: async () => { await pending.hold(); return ''; } });
    await click('Remove', await openRemoval());
    await pending.started;
    expectTarget(state.deletes);
    const removing = () => screen.queryAllByRole('status').filter(s => s.textContent?.includes('Removing message...'));
    expect(removing()).toHaveLength(1);
    const { discardEngineResponses } = await import('../../web-administrator/client/core/engine-fetch.js');
    discardEngineResponses();
    await act(async () => pending.release());
    expect(state.searches()).toBe(1);
    expect(removing()).toHaveLength(0);
    expect(document.querySelector('.toast-msg')).toBeNull();
    expect(screen.queryAllByRole('dialog')).toHaveLength(0);
});
