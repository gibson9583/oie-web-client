// @vitest-environment jsdom
import { expect, test } from 'vitest';
import { screen } from '@testing-library/react';
import type { EngineRequest } from '../engine.js';
import { mountApp } from './app.jsx';
import { readParts } from './import-file.js';
import { change, click, dismiss, modal } from './channel-controls.js';

async function create() {
    await click('New Group');
    const dialog = await modal('New Group');
    change(dialog.querySelector('input')!, 'New group');
    await click('OK', dialog);
}

test('F01: failed group reads cannot submit an empty replacement', async () => {
    const { requests } = await mountApp('/channels', { fixtures: {
        'GET /channelgroups': { __status: 503, body: { message: 'groups unavailable' } },
        'POST /channelgroups/_bulkUpdate': true,
    } });
    await dismiss('Error');
    await create();
    expect((await modal('Error')).textContent).toContain('groups unavailable');
    expect(requests.filter(r => r.method === 'POST')).toEqual([]);
});

test('F01: concurrent additions are preserved and rejected writes never report success', async () => {
    let reads = 0;
    const writes: EngineRequest[] = [];
    await mountApp('/channels', { fixtures: {
        'GET /channelgroups': () => ({ list: { channelGroup: ++reads > 1 ?
            [{ id: 'other', name: 'Added elsewhere', revision: 1 }] : [] } }),
        'POST /channelgroups/_bulkUpdate': (request: EngineRequest) => { writes.push(request); return false; },
    } });
    await screen.findByText('Demo Started');
    await create();
    await click('Cancel', await modal('Channel Groups Modified'));
    expect(writes).toHaveLength(1);
    expect(new URL(writes[0].url()).searchParams.get('override')).toBe('false');
    const groups = (await readParts(writes[0])).channelGroups.set.channelGroup;
    expect(groups.map((group: { name: string }) => group.name).sort()).toEqual(['Added elsewhere', 'New group']);
    expect(screen.queryByText('Created group New group')).toBeNull();
});
