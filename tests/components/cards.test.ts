// @vitest-environment jsdom
import { describe, expect, test, vi } from 'vitest';
import { fireEvent, isInaccessible, screen, waitFor, within } from '@testing-library/react';
import { mountApp } from './app.jsx';
import { click, fill, visible } from './message-actions.js';

const filter = 'Filter channels & tags…';

async function openCards(fixtures = {}) {
    const app = await mountApp('/dashboard', { fixtures });
    await click('Card view');
    expect(isInaccessible(await screen.findByPlaceholderText(filter))).toBe(false);
    return app;
}

describe('card view', () => {
    test('shows the summary and channel cards', async () => {
        await openCards();
        await visible('Demo Started');
        await visible('Demo Stopped');
        expect(isInaccessible(screen.getAllByText('Received')[0])).toBe(false);
    });

    test('filters channels by name', async () => {
        await openCards();
        await visible('Demo Stopped');
        fill(screen.getByPlaceholderText(filter), 'Started');
        await visible('Demo Started');
        expect(screen.queryByText('Demo Stopped')).toBeNull();
    });

    test('groups by state into collapsible sections', async () => {
        await openCards();
        const group = document.querySelector('select')!;
        fireEvent.change(group, { target: { value: 'state' } });
        expect(group.value).toBe('state');
        await visible('Demo Started');
        await visible('Demo Stopped');
    });

    test('clicking a selected card again deselects it', async () => {
        await openCards();
        const rail = () => document.querySelector<HTMLElement>('.taskbar')!;
        vi.useFakeTimers({ toFake: ['Date'] });
        fireEvent.click(await visible('Demo Started'));
        await visible('Stop', rail());
        vi.setSystemTime(Date.now() + 500);
        fireEvent.click(await visible('Demo Started'));
        await waitFor(() => expect(within(rail()).queryByText('Stop')).toBeNull());
        expect(location.pathname).toBe('/dashboard');
        await visible('Demo Started');
    });

    test('is an alternate of the classic table under one Dashboard nav item', async () => {
        await mountApp('/dashboard');
        const toggle = () => screen.findByRole('button', { name: 'Card view' });
        expect(isInaccessible(await toggle())).toBe(false);
        expect(screen.queryByPlaceholderText(filter)).toBeNull();
        await click('Card view');
        expect(isInaccessible(await screen.findByPlaceholderText(filter))).toBe(false);
        await click('Table view');
        await visible('Demo Started');
        expect(screen.queryByPlaceholderText(filter)).toBeNull();
        expect(isInaccessible(await toggle())).toBe(false);
        expect(screen.queryByRole('link', { name: 'Monitor' })).toBeNull();
    });

    test('starting a PAUSED channel resumes it (POSTs _resume, not _start)', async () => {
        const { requests } = await openCards({
            'GET /channels/statuses': { list: { dashboardStatus: [
                { channelId: 'c-paused', name: 'Demo Paused', state: 'PAUSED', statistics: {} },
            ] } },
        });
        fireEvent.click(await visible('Demo Paused'));
        await click('Start', document.querySelector<HTMLElement>('.taskbar')!);
        expect(requests).toContainEqual({ method: 'POST', path: '/api/channels/_resume', body: 'channelId=c-paused' });
        expect(requests).not.toContainEqual(expect.objectContaining({ method: 'POST', path: '/api/channels/_start' }));
    });
});
