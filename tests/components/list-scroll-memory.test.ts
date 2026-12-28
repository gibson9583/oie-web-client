// @vitest-environment jsdom
import { expect, test } from 'vitest';
import { fireEvent, screen, within } from '@testing-library/react';
import { mountApp } from './app.jsx';
import { click, fill, visible } from './message-actions.js';
import { ids, CHANNELS, STATUSES } from '../../e2e/list-scroll-memory-fixtures.js';

async function returnToDashboard() {
    await click('Channels');
    await screen.findByRole('button', { name: 'Import Channel' });
    await click('Dashboard');
}

test('Dashboard restores tag and channel chips together with text, and remembers chip removal', async () => {
    await mountApp('/dashboard', { fixtures: {
        'GET /channels/statuses': { list: { dashboardStatus: STATUSES } },
        'GET /channels': { list: { channel: CHANNELS } },
        'GET /server/channelTags': { set: { channelTag: [{
            id: 'production', name: 'Production', channelIds: { string: ids.slice(0, 2) },
        }] } },
    } });
    const filter = () => screen.findByPlaceholderText<HTMLInputElement>('Enter channel tag or name');
    const chips = () => Array.from(document.querySelectorAll<HTMLElement>('.filter-chip-host .tag'));
    const matching = (label: string) => chips().filter(chip => chip.textContent!.includes(label));
    const table = () => document.querySelector<HTMLElement>('.dash-content .dt-wrap')!;
    fill(await filter(), 'Prod');
    fireEvent.click(await screen.findByRole('option', { name: /Production/ }));
    fill(await filter(), 'Channel c-02');
    fireEvent.click(await screen.findByRole('option', { name: /Channel c-02/ }));
    fill(await filter(), 'c-09');
    await returnToDashboard();
    expect((await filter()).value).toBe('c-09');
    expect(chips()).toHaveLength(2);
    expect(matching('Production')).toHaveLength(1);
    expect(matching('Channel c-02')).toHaveLength(1);
    for (const id of ['c-00', 'c-01', 'c-02']) await visible(`Channel ${id}`, table());
    expect(within(table()).queryByText('Channel c-03')).toBeNull();
    for (const label of ['Production', 'Channel c-02']) {
        fireEvent.click(within(matching(label)[0]).getByTitle('Remove'));
    }
    await returnToDashboard();
    expect((await filter()).value).toBe('c-09');
    expect(chips()).toHaveLength(0);
    await visible('Channel c-09', table());
});

test('Dashboard card view remembers text and state filters', async () => {
    await mountApp('/dashboard');
    await click('Card view');
    const filter = () => screen.findByPlaceholderText<HTMLInputElement>('Filter channels & tags…');
    fill(await filter(), 'Demo');
    fireEvent.click((await screen.findAllByText('Stopped'))[0]);
    await visible('Demo Stopped');
    expect(screen.queryByText('Demo Started')).toBeNull();
    await returnToDashboard();
    expect((await filter()).value).toBe('Demo');
    await visible('Demo Stopped');
    expect(screen.queryByText('Demo Started')).toBeNull();
    await click('Stopped');
    fill(await filter(), '');
    await returnToDashboard();
    expect((await filter()).value).toBe('');
    await visible('Demo Started');
    await visible('Demo Stopped');
});
