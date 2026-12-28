import type { Page, Request } from '@playwright/test';
import { test, expect } from './base.js';
import { mockEngine } from './mock.js';
import { SAMPLE_CHANNELS } from './fixtures.js';
import { command, tabTo } from './keyboard-helpers.js';

function row(page: Page, id: string) {
    return page.locator('[data-row-key="' + id + '"]');
}

async function choose(page: Page, name: string) {
    const menu = page.getByRole('menu');
    const items = menu.getByRole('menuitem').and(page.locator(':not([aria-disabled="true"])'));
    const labels = (await items.allTextContents()).map(text => text.trim());
    const index = labels.indexOf(name);
    expect(index, labels.join(', ')).toBeGreaterThanOrEqual(0);
    await page.keyboard.press('Home');
    for (let n = 0; n <= index; n++) {
        if (n > 0) await page.keyboard.press('ArrowDown');
        await expect(items.nth(n)).toBeFocused();
    }
    await page.keyboard.press('Enter');
    await expect(menu).toHaveCount(0);
}

function observeMutations(page: Page) {
    const writes: Request[] = [];
    page.on('request', req => {
        if (new URL(req.url()).pathname.startsWith('/api/') && ['PUT', 'POST', 'DELETE'].includes(req.method())) writes.push(req);
    });
    return writes;
}

const channels = Array.from({ length: 1000 }, (_, i) => {
    const id = String(i).padStart(4, '0');
    return { '@version': '4.6.0', id, name: 'Receiver ' + id, revision: 1 };
});

test('a thousand channels have one tab stop, a stable range anchor and independent focus', async ({ page }) => {
    // CI traces snapshot 1,001 rows at each step, including two full repaints.
    // Allow for that cumulative cost without relaxing individual assertions.
    test.setTimeout(60_000);
    await page.setViewportSize({ width: 760, height: 720 });
    await mockEngine(page, { 'GET /channels': { list: { channel: channels } } });
    const writes = observeMutations(page);
    await page.goto('/');
    await expect(page.getByText('Demo Started', { exact: true })).toBeVisible();
    await command(page, '/Channels');
    const rows = page.locator('[data-region="results"] tbody tr');
    await expect(rows).toHaveCount(1001);
    await command(page, 'Focus results');
    await expect(rows.first()).toBeFocused();
    await page.keyboard.press('ArrowLeft');
    await expect(rows.first()).toHaveAttribute('aria-expanded', 'false');
    await expect(rows).toHaveCount(1);
    await page.keyboard.press('ArrowRight');
    await page.keyboard.press('ArrowRight');
    await expect(row(page, 'ch:0000')).toBeFocused();
    await page.keyboard.press('Space');
    await page.keyboard.press('Shift+ArrowDown');
    await page.keyboard.press('Shift+ArrowDown');
    await page.keyboard.press('Shift+ArrowUp');
    await expect(row(page, 'ch:0001')).toBeFocused();
    const selected = rows.and(page.locator('[aria-selected=true]'));
    await expect(selected).toHaveCount(2);
    await expect(selected.first()).toHaveAttribute('data-row-key', 'ch:0000');
    await expect(selected.last()).toHaveAttribute('data-row-key', 'ch:0001');
    await page.keyboard.press('PageDown');
    await expect.poll(() => page.locator('tbody tr:focus').evaluate((el: HTMLTableRowElement) => el.sectionRowIndex)).toBeGreaterThan(3);
    await page.keyboard.press('End');
    const last = row(page, 'ch:0999');
    await expect(last).toBeFocused();
    await expect(last).toBeInViewport();
    await expect(last).toHaveAttribute('aria-selected', 'false');
    await expect(last).toHaveCSS('outline-style', 'solid');
    await expect(rows.and(page.locator('[tabindex="0"]'))).toHaveCount(1);
    await page.keyboard.press('F2');
    await expect(last.getByRole('button', { name: 'Row actions' })).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(last).toBeFocused();
    await page.keyboard.press('Shift+F10');
    await expect(page.getByRole('menuitem', { name: 'Refresh', exact: true })).toBeFocused();
    await expect(selected).toHaveCount(1);
    await expect(last).toHaveAttribute('aria-selected', 'true');
    await page.keyboard.press('Escape');
    await expect(last).toBeFocused();
    const filter = page.locator('#channels-filter');
    await tabTo(page, filter);
    await page.keyboard.type('zzz');
    await expect(page.getByText('No matching channels')).toBeVisible();
    await expect(filter).toBeFocused();
    await page.keyboard.press('ControlOrMeta+a');
    await page.keyboard.press('Backspace');
    await expect(rows).toHaveCount(1001);
    await expect(selected).toHaveCount(0);
    await expect(filter).toBeFocused();
    await tabTo(page, last, true);
    await page.keyboard.press('Home');
    await expect(rows.first()).toBeFocused();
    const top = await rows.first().boundingBox();
    const header = await page.locator('[data-region="results"] th').first().boundingBox();
    expect(top!.y).toBeGreaterThanOrEqual(header!.y + header!.height - 1);
    expect(writes).toEqual([]);
});

test('a channel can be moved by its own menu without touching another selected channel', async ({ page }) => {
    // WebKit omits Blob contents from intercepted multipart requests.
    // Capture the submitted part before fetch without changing the payload.
    await page.addInitScript(() => {
        const send = window.fetch;
        window.fetch = (...args: Parameters<typeof fetch>) => {
            if (String(args[0]).includes('/channelgroups/_bulkUpdate') && args[1]?.body instanceof FormData) {
                const part = args[1].body.get('channelGroups');
                if (part instanceof Blob) (window as any).submittedGroups = part.text();
            }
            return send(...args);
        };
    });
    await mockEngine(page, {
        'GET /channelgroups': { list: { channelGroup: [
            { '@version': '4.6.0', id: 'g-beta', name: 'Beta', revision: 1, channels: '' }
        ] } },
        'GET /channels': { list: { channel: SAMPLE_CHANNELS.map((ch, i) =>
            ({ ...ch, exportData: { metadata: { enabled: i === 0 } } })) } },
        'POST /channelgroups/_bulkUpdate': true
    });
    const writes = observeMutations(page);
    await page.goto('/');
    await expect(page.getByText('Demo Started', { exact: true })).toBeVisible();
    await command(page, '/Channels');
    await expect(row(page, 'ch:c-started')).toBeVisible();
    await command(page, 'Focus results');
    await expect(row(page, 'grp:g-beta')).toBeFocused();
    await page.keyboard.press('ArrowDown');
    await expect(row(page, 'grp:__default__')).toBeFocused();
    await page.keyboard.press('ArrowRight');
    await page.keyboard.press('Space');
    await expect(row(page, 'ch:c-started')).toHaveAttribute('aria-selected', 'true');
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('F2');
    await expect(row(page, 'ch:c-stopped').getByRole('button', { name: 'Row actions' })).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(page.getByRole('menuitem', { name: 'Move to Group…' })).toBeVisible();
    await expect(page.getByRole('menuitem', { name: 'Deploy Channel', exact: true })).toHaveCount(0);
    await choose(page, 'Move to Group…');
    const dialog = page.getByRole('dialog', { name: 'Move to Group' });
    await expect(dialog).toContainText('Demo Stopped');
    await expect(dialog).not.toContainText('Demo Started');
    const picker = dialog.getByRole('combobox', { name: 'Destination group' });
    await tabTo(page, picker);
    await page.keyboard.press('b');
    await expect(picker).toHaveValue('g-beta');
    await tabTo(page, dialog.getByRole('button', { name: 'Move', exact: true }));
    await page.keyboard.press('Enter');
    await expect(dialog).toHaveCount(0);
    expect(writes.map(request => new URL(request.url()).pathname)).toEqual(['/api/channelgroups/_bulkUpdate']);
    const payload = await page.evaluate(() => (window as any).submittedGroups);
    expect(payload).toContain('g-beta');
    expect(payload).toContain('c-stopped');
    expect(payload).not.toContain('c-started');
});

test('a dashboard poll preserves identity, recovers a removed row and leaves filters alone', async ({ page }) => {
    await page.clock.install();
    await page.addInitScript(() => localStorage.setItem('oie-dash-view', 'channel'));
    const status = (channelId: string, name: string) => ({ channelId, name, state: 'STARTED', statistics: {} });
    let data = [status('a', 'Atlas'), status('b', 'Bravo'), status('c', 'Cedar')];
    await mockEngine(page, { 'GET /channels/statuses': () => ({ list: { dashboardStatus: data } }) });
    const writes = observeMutations(page);
    await page.goto('/');
    await expect(row(page, 'chan:a')).toBeVisible();
    await command(page, 'Focus results');
    await expect(row(page, 'chan:a')).toBeFocused();
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('Space');
    await expect(row(page, 'chan:b')).toHaveAttribute('aria-selected', 'true');
    data = [data[0], status('b', 'Zulu'), data[2]];
    await page.clock.fastForward(21_000);
    await expect(page.locator('.dash-content tbody tr').last()).toContainText('Zulu');
    await expect(row(page, 'chan:b')).toBeFocused();
    data = [data[0], data[2]];
    await page.clock.fastForward(21_000);
    await expect(row(page, 'chan:b')).toHaveCount(0);
    await expect(row(page, 'chan:c')).toBeFocused();
    await expect(page.locator('.dash-content tr[aria-selected=true]')).toHaveCount(0);
    await command(page, 'Focus filters');
    await expect(page.locator('#dashboard-filter')).toBeFocused();
    data = [status('a', 'Alpha')];
    await page.clock.fastForward(21_000);
    await expect(row(page, 'chan:a')).toContainText('Alpha');
    await expect(page.locator('#dashboard-filter')).toBeFocused();
    expect(writes).toEqual([]);
});

test('virtualized cards reach the last channel and restore it on return', async ({ page }) => {
    await page.addInitScript(() => localStorage.setItem('webadmin-prefs:e2e-server-1:1', JSON.stringify({ dashboardView: 'cards' })));
    await mockEngine(page, { 'GET /channels/statuses': { list: { dashboardStatus: channels.map(channel => ({
        channelId: channel.id, name: channel.name, state: 'STARTED', statistics: {}
    })) } } });
    await page.goto('/');
    await expect(row(page, '0000')).toBeVisible();
    await expect(row(page, '0999')).toHaveCount(0);
    await command(page, 'Focus results');
    await expect(row(page, '0000')).toBeFocused();
    await page.keyboard.press('End');
    await expect(row(page, '0999')).toBeFocused();
    await expect(row(page, '0999')).toBeInViewport();
    await page.keyboard.press('Space');
    await page.keyboard.press('Shift+ArrowUp');
    await expect(row(page, '0998')).toBeFocused();
    await expect(row(page, '0998')).toHaveAttribute('aria-selected', 'true');
    await expect(row(page, '0999')).toHaveAttribute('aria-selected', 'true');
    await page.keyboard.press('F2');
    await expect(row(page, '0998').getByRole('button', { name: 'Card actions' })).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(row(page, '0998')).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(page).toHaveURL(/\/messages\/0998/);
    await expect(page.locator('[data-region=filter]')).toBeVisible();
    await command(page, '/Dashboard');
    await expect(row(page, '0998')).toBeFocused();
    await expect(row(page, '0998')).toBeInViewport();
});

for (const { selected, edge, move, blocked } of [
    { selected: 'a', edge: 'c', move: 'End', blocked: 'Shift+ArrowDown' },
    { selected: 'c', edge: 'a', move: 'Home', blocked: 'Shift+ArrowUp' }
]) {
    test(`dashboard cards keep the Stop target when ${blocked} cannot move focus`, async ({ page }) => {
        await page.addInitScript(() => localStorage.setItem('webadmin-prefs:e2e-server-1:1', JSON.stringify({ dashboardView: 'cards' })));
        const dashboardStatus = ['a', 'b', 'c'].map(channelId => ({ channelId, name: channelId.toUpperCase(), state: 'STARTED', statistics: {} }));
        await mockEngine(page, {
            'GET /channels/statuses': { list: { dashboardStatus } },
            'GET /server/channelDependencies': { set: '' },
            'POST /channels/_stop?returnErrors=true': ''
        });
        const writes = observeMutations(page);
        await page.goto('/');
        await expect(row(page, 'a')).toBeVisible();
        await command(page, 'Focus results');
        await expect(row(page, 'a')).toBeFocused();
        if (selected === 'c') await page.keyboard.press('End');
        await expect(row(page, selected)).toBeFocused();
        await page.keyboard.press('Space');
        await page.keyboard.press(move);
        await expect(row(page, edge)).toBeFocused();
        const selection = page.locator('[data-row-key][aria-selected=true]');
        await expect(selection).toHaveAttribute('data-row-key', selected);
        await page.keyboard.press(blocked);
        await expect(row(page, edge)).toBeFocused();
        await expect(selection).toHaveCount(1);
        await expect(selection).toHaveAttribute('data-row-key', selected);
        await command(page, 'Focus tasks');
        await tabTo(page, page.getByRole('button', { name: 'Stop', exact: true }));
        expect(writes).toEqual([]);
        await page.keyboard.press('Enter');
        await expect.poll(() => writes.map(request => new URL(request.url()).pathname)).toEqual(['/api/channels/_stop']);
        expect(writes[0].postData()).toBe('channelId=' + selected);
    });
}

test('a status change invalidates an open menu and overlapping invocations write once', async ({ page }) => {
    await page.clock.install();
    await page.addInitScript(() => localStorage.setItem('oie-dash-view', 'channel'));
    let state = 'STOPPED';
    let release!: () => void;
    const paused = new Promise<void>(resolve => { release = resolve; });
    await mockEngine(page, {
        'GET /channels/statuses': () => ({ list: { dashboardStatus: [
            { channelId: 'one', name: 'Alpha', state, statistics: {} }
        ] } }),
        'POST /channels/_stop?returnErrors=true': async () => { await paused; state = 'STOPPED'; return ''; }
    });
    const writes = observeMutations(page);
    await page.goto('/');
    const alpha = row(page, 'chan:one');
    await expect(alpha).toContainText('Stopped');
    await command(page, 'Focus results');
    await expect(alpha).toBeFocused();
    await page.keyboard.press('Shift+F10');
    await expect(page.getByRole('menuitem', { name: 'Start', exact: true })).toBeVisible();
    state = 'STARTED';
    await page.clock.fastForward(21_000);
    await expect(alpha).toContainText('Started');
    await choose(page, 'Start');
    const warning = page.getByRole('dialog', { name: 'Warning' });
    await expect(warning).toContainText('selection or status changed');
    await page.keyboard.press('Escape');
    await expect(warning).toHaveCount(0);
    await expect(alpha).toBeFocused();
    expect(writes).toEqual([]);
    try {
        for (let n = 0; n < 2; n++) {
            await page.keyboard.press('Shift+F10');
            await expect(page.getByRole('menuitem', { name: 'Stop', exact: true })).toBeVisible();
            await choose(page, 'Stop');
            await expect(alpha).toBeFocused();
            await expect.poll(() => writes.length).toBe(1);
        }
    } finally { release(); }
    await expect(alpha).toContainText('Stopped');
    expect(writes.map(request => new URL(request.url()).pathname)).toEqual(['/api/channels/_stop']);
    expect(writes[0].postData()).toBe('channelId=one');
});

test('column commands preserve the active channel after resizing, reordering and sorting', async ({ page }) => {
    await mockEngine(page);
    await page.goto('/');
    await expect(page.getByText('Demo Started', { exact: true })).toBeVisible();
    await command(page, '/Channels');
    const target = row(page, 'ch:c-stopped');
    await expect(target).toBeVisible();
    await command(page, 'Focus results');
    await expect(row(page, 'grp:__default__')).toBeFocused();
    await page.keyboard.press('End');
    await expect(target).toBeFocused();
    const description = page.getByRole('columnheader', { name: 'Description', exact: true });
    await tabTo(page, description, true);
    const before = (await description.boundingBox())!.width;
    await page.keyboard.press('F2');
    await expect(page.getByRole('menuitem', { name: 'Widen column' })).toBeVisible();
    await choose(page, 'Widen column');
    await expect(description).toBeFocused();
    expect((await description.boundingBox())!.width).toBeGreaterThan(before);
    await page.keyboard.press('Shift+F10');
    await expect(page.getByRole('menuitem', { name: 'Move column left' })).toBeVisible();
    await choose(page, 'Move column left');
    await expect(description).toBeFocused();
    await expect(page.locator('[role=treegrid] th').nth(3)).toHaveAccessibleName('Description');
    const name = page.getByRole('columnheader', { name: 'Name', exact: true });
    await tabTo(page, name, true);
    await page.keyboard.press('Enter');
    await expect(name).toHaveAttribute('aria-sort', 'ascending');
    await page.keyboard.press('Enter');
    await expect(name).toHaveAttribute('aria-sort', 'descending');
    await expect(page.locator('tbody tr').nth(1)).toHaveAttribute('data-row-key', 'ch:c-stopped');
    await tabTo(page, target);
    await expect(target).toHaveAttribute('aria-selected', 'false');
});

test('grouped cards offer native collapse and keyboard entry to each group', async ({ page }) => {
    await page.addInitScript(() => localStorage.setItem('webadmin-prefs:e2e-server-1:1',
        JSON.stringify({ dashboardView: 'cards', cardsGroupBy: 'state' })));
    await mockEngine(page);
    await page.goto('/');
    const started = row(page, 'c-started');
    await expect(started).toBeVisible();
    await command(page, 'Focus results');
    await expect(started).toBeFocused();
    const firstGroup = page.locator('[data-region=results] button[aria-expanded]').first();
    await tabTo(page, firstGroup, true);
    await page.keyboard.press('Space');
    await expect(firstGroup).toHaveAttribute('aria-expanded', 'false');
    await expect(started).toHaveCount(0);
    await expect(firstGroup).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(firstGroup).toHaveAttribute('aria-expanded', 'true');
    await tabTo(page, started);
    await page.keyboard.press('Space');
    await expect(started).toHaveAttribute('aria-selected', 'true');
    await tabTo(page, row(page, 'c-stopped'));
    await expect(row(page, 'c-stopped')).toHaveAttribute('aria-selected', 'false');
});
