import { test, expect } from './base.js';
import type { Page } from '@playwright/test';
import { mockEngine } from './mock.js';
import { SAMPLE_CHANNELS } from './fixtures.js';
import { command } from './keyboard-helpers.js';
import { STATUSES_WITH_CONNECTORS } from './dashboard-react-fixtures.js';

/*
 * Focused coverage for the React dashboard port (react/views/dashboard.jsx):
 * the channel status tree-table, the selection-gated "Dashboard Tasks" pane,
 * the per-connector child rows (twisty expand + double-click → message browser),
 * and a selection re-emitting 'dashboard:selection'.
 *
 * The default fixtures' SAMPLE_STATUSES have no connector children, so the
 * connector test overrides GET /channels/statuses with a started channel that
 * carries one source + one destination childStatus (the DashboardStatus
 * childStatuses.dashboardStatus XStream shape the view's childrenOf() reads).
 * That same shape is reported as a needed fixture.
 */

async function toggleColumn(page: Page, name: string) {
    await page.locator('[role="treegrid"] th').first().click({ button: 'right' });
    await page.getByRole('menuitem', { name }).click();
}

for (const column of ['Type', 'Port'] as const) {
    test(`loads the Dashboard ${column} data only while the column is visible or sorts the rows`, async ({ page }) => {
        await page.clock.install();
        const reads = { Type: 0, Port: 0 };
        await mockEngine(page, {
            'GET /channels': () => {
                reads.Type++;
                return { list: { channel: SAMPLE_CHANNELS.map((channel, i) => ({
                    ...channel, sourceConnector: { transportName: i ? 'File Reader' : 'TCP Listener' }
                })) } };
            },
            'GET /channels/portsInUse': () => {
                reads.Port++;
                return { list: { ports: [
                    { id: 'c-started', name: 'Demo Started', port: '8200' },
                    { id: 'c-stopped', name: 'Demo Stopped', port: '8100' }
                ] } };
            }
        });
        const other = column === 'Type' ? 'Port' : 'Type';
        const header = (name: string) => page.getByRole('columnheader', { name: new RegExp('^' + name + '\\b') });
        const waitForStatuses = () => page.waitForResponse(response =>
            new URL(response.url()).pathname === '/api/channels/statuses' && response.ok());
        const refresh = () => Promise.all([waitForStatuses(), page.getByRole('button', { name: 'Refresh', exact: true }).click()]);
        const nextPoll = () => Promise.all([waitForStatuses(), page.clock.fastForward(61_000)]);
        const value = page.getByRole('gridcell', { name: column === 'Type' ? 'TCP Listener' : '8200', exact: true });

        await page.goto('/dashboard');
        await expect(page.getByText('Demo Started', { exact: true })).toBeVisible();
        await expect(header(column)).toHaveCount(0);
        await refresh();
        expect(reads).toEqual({ Type: 0, Port: 0 });

        await toggleColumn(page, column);
        await expect(value).toBeVisible();
        expect(reads[column]).toBe(1);
        await page.reload();
        await expect(value).toBeVisible(); // The saved layout also enables its query on mount.
        expect(reads[column]).toBe(2);
        await refresh();
        await expect.poll(() => reads[column]).toBe(3);

        await header(column).click();
        await expect(header(column)).toHaveAttribute('aria-sort', 'ascending');
        await toggleColumn(page, column);
        await expect(header(column)).toHaveCount(0);
        await nextPoll();
        await expect.poll(() => reads[column]).toBe(4);
        const channelRows = page.getByRole('row').filter({ hasText: /Demo (?:Started|Stopped)/ });
        await expect(channelRows.first()).toContainText('Demo Stopped');
        await refresh();
        await expect.poll(() => reads[column]).toBe(5);

        await header('Name').click();
        await expect(header('Name')).toHaveAttribute('aria-sort', 'ascending');
        await nextPoll();
        await refresh();
        expect(reads[column]).toBe(5);
        expect(reads[other]).toBe(0);
    });
}

test('shows a persistent pip marker on each dashboard column resize handle', async ({ page }) => {
    await mockEngine(page);
    await page.goto('/dashboard');
    await expect(page.getByText('Demo Started', { exact: true })).toBeVisible();

    const handle = page.locator('table[role="treegrid"] thead .col-resize').first();
    await expect(handle).toBeAttached();
    const marker = await handle.evaluate((element) => {
        const style = getComputedStyle(element, '::after');
        return {
            content: style.content,
            height: style.height,
            opacity: style.opacity,
            backgroundImage: style.backgroundImage,
        };
    });
    expect(marker.content).not.toBe('none');
    expect(marker.height).toBe('12px');
    expect(Number(marker.opacity)).toBeGreaterThan(0);
    expect(marker.backgroundImage).toContain('radial-gradient');
});

test('Remove All can include running channels from a dashboard selection', async ({ page }) => {
    await mockEngine(page);
    await page.goto('/dashboard');
    await expect(page.getByText('Demo Started', { exact: true })).toBeVisible();

    await page.locator('tr', { hasText: 'Demo Started' }).first().click();
    await page.locator('tr', { hasText: 'Demo Stopped' }).first().click({ modifiers: ['ControlOrMeta'] });
    await page.getByRole('button', { name: 'Remove All Messages', exact: true }).click();

    const options = page.getByRole('dialog', { name: 'Remove All Messages' });
    await expect(options).toContainText('2 channels "Demo Started", "Demo Stopped"');
    const includeRunning = options.getByRole('checkbox', { name: /Include selected channels that are not stopped/ });
    await expect(includeRunning).toBeEnabled();
    await expect(includeRunning).not.toBeChecked();
    await expect(options.getByRole('checkbox', { name: 'Clear statistics for affected channels' })).toBeChecked();
    await includeRunning.check();
    await options.getByRole('button', { name: 'Remove All', exact: true }).click();

    const confirmation = page.getByRole('dialog', { name: 'Remove All Messages' }).last();
    await confirmation.getByRole('textbox').fill('REMOVEALL');
    const startedRequest = page.waitForRequest((request) =>
        request.method() === 'DELETE' &&
        new URL(request.url()).pathname === '/api/channels/c-started/messages/_removeAll');
    const stoppedRequest = page.waitForRequest((request) =>
        request.method() === 'DELETE' &&
        new URL(request.url()).pathname === '/api/channels/c-stopped/messages/_removeAll');
    await confirmation.getByRole('button', { name: 'OK', exact: true }).click();

    for (const request of await Promise.all([startedRequest, stoppedRequest])) {
        const params = new URL(request.url()).searchParams;
        expect(params.get('restartRunningChannels')).toBe('true');
        expect(params.get('clearStatistics')).toBe('true');
    }
    await expect(page.getByText('Messages removed from 2 channels', { exact: true })).toBeVisible();
});

test('expands connector child rows and double-click opens the filtered message browser', async ({ page }) => {
    await mockEngine(page, { 'GET /channels/statuses': STATUSES_WITH_CONNECTORS });
    await page.goto('/dashboard');
    await expect(page.getByText('Conn Channel', { exact: true })).toBeVisible();

    // Connector rows are hidden until the channel's twisty is expanded.
    await expect(page.getByText('Destination 1', { exact: true })).toHaveCount(0);

    // Click the twisty in the channel row to expand its connectors.
    await page.locator('tr', { hasText: 'Conn Channel' }).first().locator('.twisty').click();
    await expect(page.getByText('Source', { exact: true })).toBeVisible();
    await expect(page.getByText('Destination 1', { exact: true })).toBeVisible();

    // Selecting the connector re-renders the table (rebuilding the row), so
    // resolve the row again before double-clicking. Double-click → the message
    // browser scoped to that connector (channelId + metaDataId).
    await page.locator('tr', { hasText: 'Destination 1' }).first().click();
    await page.locator('tr', { hasText: 'Destination 1' }).first().dblclick();
    await expect(page).toHaveURL(/\/messages\/c-conn\?metaDataId=1$/);
});

test('double-clicking the channel name text opens the message browser', async ({ page }) => {
    await mockEngine(page, { 'GET /channels/statuses': STATUSES_WITH_CONNECTORS });
    await page.goto('/dashboard');

    // Double-click the channel NAME directly on a not-yet-selected row. The first
    // click selects + re-renders the row, which used to break the native dblclick;
    // the whole row (minus the twisty) must still activate on the first attempt.
    await page.getByText('Conn Channel', { exact: true }).dblclick();
    await expect(page).toHaveURL(/\/messages\/c-conn$/);
});

// Stats: On/Off SLIDES the KPI strip (a 0fr↔1fr grid track) rather than mounting
// and unmounting it. Two things regress easily here: the closed strip has to take
// up zero height — its own padding is why it can't be the collapsing grid item,
// which cost a ~20px ghost gap above the table — and the transition has to still
// be declared on the wrapper rather than lost to a refactor.
test('the Stats toggle slides the KPI strip shut, leaving no gap above the table', async ({ page }) => {
    // Wider than the default viewport: at 1280 the filter bar sits right at the
    // 880px container wall, which folds the Stats toggle into the View popover.
    await page.setViewportSize({ width: 1600, height: 900 });
    await mockEngine(page);
    await page.goto('/dashboard');
    await expect(page.getByText('Demo Started', { exact: true })).toBeVisible();

    const wrap = page.locator('.dash-kpis-wrap');
    const height = async () => (await wrap.boundingBox())!.height;
    // Scoped to the strip: "Received" is also a status-table column header.
    const receivedCard = page.locator('.dash-kpi .k-lbl', { hasText: 'Received' });

    // Stats default to On: the strip is open, and it animates rather than jumping.
    await expect(receivedCard).toBeVisible();
    expect(await height()).toBeGreaterThan(40);
    // (Open also declares the deferred `overflow` step, hence the trailing "0s".)
    expect(await wrap.evaluate((el) => getComputedStyle(el).transitionDuration)).toMatch(/^0\.22s/);

    // Off → collapses to exactly zero (not to its padding) and is hidden from AT.
    await page.getByTitle('Hide stat cards').click();
    await expect.poll(height, { timeout: 3000 }).toBe(0);
    await expect(wrap).toHaveAttribute('aria-hidden', 'true');
    await expect(receivedCard).toBeHidden();

    // On → back to full height, and the strip stops being clipped so the cards'
    // shadows aren't cut off at rest.
    // (`overflow` flips only once the slide has finished, hence the poll.)
    await page.getByTitle('Show stat cards').click();
    await expect.poll(height, { timeout: 3000 }).toBeGreaterThan(40);
    await expect.poll(() => wrap.evaluate((el) => getComputedStyle(el).overflow), { timeout: 3000 })
        .toBe('visible');
});

// Swing highlights Queued and Errored above 0 on group, channel and connector rows,
// and an out-of-sync Rev Δ on channel rows.
const stats = (error: number) => ({ entry: [{ 'com.mirth.connect.donkey.model.message.Status': 'ERROR', long: error }] });
const STATUSES_WITH_ERRORS = {
    list: {
        dashboardStatus: [
            {
                channelId: 'c-busy', name: 'Busy Channel', state: 'STARTED', statistics: stats(3), queued: 2, deployedRevisionDelta: 1,
                childStatuses: {
                    dashboardStatus: [
                        { channelId: 'c-busy', metaDataId: 0, name: 'Source', state: 'STARTED', statistics: stats(0), queued: 0 },
                        { channelId: 'c-busy', metaDataId: 1, name: 'Destination 1', state: 'STARTED', statistics: stats(3), queued: 2 },
                    ],
                },
            },
            { channelId: 'c-quiet', name: 'Quiet Channel', state: 'STARTED', statistics: stats(0), queued: 0 },
        ],
    },
};

test('highlights Queued, Errored and Rev Δ cells with Swing\'s solid fills on every row kind', async ({ page }) => {
    await mockEngine(page, {
        'GET /channels/statuses': STATUSES_WITH_ERRORS,
        'GET /channelgroups': { list: { channelGroup: { id: 'g-err', name: 'Error group', channels: { channel: { id: 'c-busy' } } } } },
    });
    await page.goto('/dashboard');
    const row = (text: string) => page.getByRole('row').filter({ has: page.getByRole('gridcell', { name: text, exact: true }) });
    const QUEUED = '.cell-flag:not(.cell-flag-err, .cell-flag-rev)';
    await expect(row('Busy Channel')).toBeVisible();

    for (const text of ['[Error group]', 'Busy Channel']) {
        await expect(row(text).locator('.cell-flag-err')).toHaveText('3');
        await expect(row(text).locator(QUEUED)).toHaveText('2');
    }
    await expect(row('Busy Channel').locator('.cell-flag-rev')).toHaveText('1');
    await expect(row('Quiet Channel').locator('.cell-flag')).toHaveCount(0);

    await row('Busy Channel').locator('.twisty').click();
    await expect(row('Destination 1').locator('.cell-flag-err')).toHaveText('3');
    await expect(row('Destination 1').locator(QUEUED)).toHaveText('2');
    await expect(row('Source').locator('.cell-flag')).toHaveCount(0);

    // The whole cell takes the fill, over the group-row and hover tints: Swing's solid
    // colors in light, a tint of the same hue (number in that hue) in dark.
    const cell = (text: string, flag: string) => row(text).locator(`td:has(> ${flag})`)
        .evaluate((el) => { const cs = getComputedStyle(el); return [cs.backgroundColor, cs.color]; });
    const INK = 'rgb(31, 44, 56)';
    const THEMES = {
        dark: {
            err: ['rgba(255, 95, 95, 0.2)', 'rgb(255, 175, 175)'],
            queued: ['rgba(240, 230, 140, 0.16)', 'rgb(240, 230, 140)'],
            rev: ['rgba(255, 204, 0, 0.2)', 'rgb(255, 204, 0)'],
        },
        light: { err: ['rgb(255, 175, 175)', INK], queued: ['rgb(240, 230, 140)', INK], rev: ['rgb(255, 204, 0)', INK] },
    };
    for (const [theme, want] of Object.entries(THEMES)) {
        await page.evaluate((t) => { document.documentElement.dataset.theme = t; }, theme);
        for (const text of ['[Error group]', 'Busy Channel', 'Destination 1']) {
            await row(text).hover();
            expect(await cell(text, '.cell-flag-err')).toEqual(want.err);
            expect(await cell(text, QUEUED)).toEqual(want.queued);
        }
        expect(await cell('Busy Channel', '.cell-flag-rev')).toEqual(want.rev);
    }
});

for (const board of ['table', 'cards']) {
    test(`${board} keeps pointer modifiers and starts the next keyboard range on the menu target`, async ({ page }) => {
        const cards = board === 'cards';
        const statuses = ['Alpha', 'Bravo', 'Cedar', 'Delta'].map(name =>
            ({ channelId: name.toLowerCase(), name, state: 'STARTED', statistics: {} }));
        await mockEngine(page, { 'GET /channels/statuses': { list: { dashboardStatus: statuses } } });
        await page.goto('/');
        if (cards) await page.getByRole('button', { name: 'Card view', exact: true }).click();
        const results = page.locator('[data-region=results]');
        const selected = results.locator('[data-row-key][aria-selected=true]');
        const id = (name: string) => (cards ? '' : 'chan:') + name;
        const ids = () => selected.evaluateAll(rows => rows.map(row => row.getAttribute('data-row-key')));
        await results.getByText('Alpha', { exact: true }).click();
        await results.getByText('Cedar', { exact: true }).click({ modifiers: ['Shift'] });
        await expect.poll(ids).toEqual((cards ? ['cedar'] : ['alpha', 'bravo', 'cedar']).map(id));
        await results.getByText('Bravo', { exact: true }).click({ modifiers: ['ControlOrMeta'] });
        await expect.poll(ids).toEqual((cards ? ['bravo', 'cedar'] : ['alpha', 'cedar']).map(id));

        await command(page, 'Focus results');
        await expect(results.locator('[data-row-key][tabindex="0"]')).toBeFocused();
        await page.keyboard.press('End');
        const delta = results.locator(`[data-row-key="${id('delta')}"]`);
        await expect(delta).toBeFocused();
        await page.keyboard.press('Shift+F10');
        await expect(page.getByRole('menuitem', { name: 'Stop', exact: true })).toBeVisible();
        await expect.poll(ids).toEqual([id('delta')]);
        await page.keyboard.press('Escape');
        await expect(delta).toBeFocused();
        await page.keyboard.press('Shift+ArrowUp');
        await expect.poll(ids).toEqual(['cedar', 'delta'].map(id));
        const request = page.waitForRequest(req =>
            req.method() === 'POST' && new URL(req.url()).pathname === '/api/channels/_stop');
        await page.getByRole('button', { name: 'Stop', exact: true }).click();
        const body = new URLSearchParams((await request).postData() ?? '');
        expect(body.getAll('channelId').sort()).toEqual(['cedar', 'delta']);
    });
}
