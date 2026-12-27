// @vitest-environment jsdom
import { expect, test } from 'vitest';
import { fireEvent, isInaccessible, screen } from '@testing-library/react';
import { mountApp } from './app.jsx';
import { click, dialog, visible } from './message-actions.js';

test('boots straight to the dashboard with channel rows', async () => {
    await mountApp('/');
    await visible('Demo Started');
    await visible('Demo Stopped');
    expect(isInaccessible(document.querySelector<HTMLElement>('.shell')!)).toBe(false);
    await visible(/E2E Engine.*v4\.6\.0/);
});

test('starting a stopped channel POSTs _start', async () => {
    const { requests } = await mountApp('/');
    fireEvent.click(await visible('Demo Stopped'));
    await click('Start');
    expect(requests).toContainEqual({ method: 'POST', path: '/api/channels/_start', body: 'channelId=c-stopped' });
});

test('starting a PAUSED channel POSTs _resume, not _start (matches Swing doStart)', async () => {
    const { requests } = await mountApp('/', { fixtures: {
        'GET /channels/statuses': { list: { dashboardStatus: [
            { channelId: 'c-paused', name: 'Demo Paused', state: 'PAUSED', statistics: {} },
        ] } },
    } });
    fireEvent.click(await visible('Demo Paused'));
    await click('Start');
    expect(requests).toContainEqual({ method: 'POST', path: '/api/channels/_resume', body: 'channelId=c-paused' });
    expect(requests).not.toContainEqual(expect.objectContaining({ method: 'POST', path: '/api/channels/_start' }));
});

async function sendFromMenu() {
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Send Message' }));
}

for (const action of ['sidebar', 'channel context menu', 'group context menu']) {
    test(`Send Message rejects multiple channels from the ${action}`, async () => {
        const { requests } = await mountApp('/dashboard');
        if (action === 'group context menu') {
            fireEvent.contextMenu(await visible('[Default Group]'));
        } else {
            fireEvent.click(await visible('Demo Started'));
            fireEvent.click(await visible('Demo Stopped'), { ctrlKey: true });
            if (action === 'channel context menu') fireEvent.contextMenu(await visible('Demo Stopped'));
        }
        if (action === 'sidebar') await click('Send Message');
        else await sendFromMenu();
        expect((await dialog('Warning')).textContent).toContain('This operation can only be performed on a single channel.');
        expect(screen.queryByRole('dialog', { name: 'Message' })).toBeNull();
        expect(requests.filter(r => /\/channels\/[^/]+\/(status|connectorNames)$/.test(r.path))).toHaveLength(0);
        expect(requests.filter(r => r.method === 'POST' && r.path.endsWith('/messagesWithObj'))).toHaveLength(0);
    });
}

for (const action of ['channel context menu', 'single-channel group']) {
    test(`Send Message uses the explicit channel from a ${action}`, async () => {
        const group = action === 'single-channel group';
        const fixtures = group ? { 'GET /channelgroups': { list: { channelGroup: {
            id: 'single', name: 'Single channel group', channels: { channel: { id: 'c-stopped' } }
        } } } } : {};
        const { requests } = await mountApp('/dashboard', { fixtures });
        fireEvent.click(await visible('Demo Started'));
        fireEvent.contextMenu(await visible(group ? '[Single channel group]' : 'Demo Stopped'));
        await sendFromMenu();
        expect(isInaccessible(await dialog('Message'))).toBe(false);
        expect(requests.map(r => r.path).filter(path => /\/channels\/[^/]+\/status$/.test(path)))
            .toEqual(['/api/channels/c-stopped/status']);
    });
}
