import type { Page, Request } from '@playwright/test';
import { test, expect } from './base.js';
import { fixtureXml, login, mockEngine } from './mock.js';
import { SAMPLE_CHANNELS, SAMPLE_STATUSES } from './fixtures.js';
import { CASES, makeChannel } from './connector-fixtures.js';

// These exercise a client lifecycle bug: an engine request can take arbitrarily
// long, while route changes destroy and recreate the Channels component. Gates
// hold ordinary engine-shaped responses without wall-clock sleeps. Cache-lifetime
// cases advance the browser clock explicitly to exercise real Query GC timers.
const channelList = (channels = SAMPLE_CHANNELS) => ({ list: { channel: channels } });
const GROUPS = { list: { channelGroup: [{
    '@version': '4.6.0', id: 'g-cache', name: 'Cached group', revision: 1,
    channels: { channel: [{ id: 'c-started' }] },
}] } };
const TAGS = { set: { channelTag: [{
    id: 'tag-cache', name: 'Cached tag', channelIds: { string: ['c-started'] },
    backgroundColor: { red: 100, green: 150, blue: 200, alpha: 255 },
}] } };
const STATUSES = { list: { dashboardStatus: SAMPLE_STATUSES.map(status => ({
    ...status, deployedRevisionDelta: status.channelId === 'c-started' ? 2 : 0,
})) } };
const fixtures = {
    'GET /channels': channelList(),
    'GET /channelgroups': GROUPS,
    'GET /server/channelTags': TAGS,
    'GET /channels/statuses': STATUSES,
};

function gate() {
    let release!: () => void;
    const promise = new Promise<void>(resolve => { release = resolve; });
    return { promise, release };
}

const name = (page: Page, text: string) => page.locator('.view-body').getByText(text, { exact: true });
const refresh = (page: Page) => page.getByRole('button', { name: 'Refresh', exact: true });
const loading = (page: Page) => page.locator('.view-body [role="status"]').filter({ hasText: /Loading channels/ });
const settle = (page: Page) => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
// Dashboard also reads full channels for connector types. Hold/count the
// Channels view's requests only; a dashboard read must not consume a gate.
const fromChannels = (request: Request) => new URL(request.headers().referer || 'http://fixture/').pathname === '/channels';

async function loaded(page: Page) {
    await expect(name(page, 'Demo Started')).toBeVisible();
    await expect(name(page, 'Demo Stopped')).toBeVisible();
    await expect(loading(page)).toHaveCount(0);
    // Cached rows are already visible. Their drag affordance is restored only
    // once this mount's required reads have completed, without a loading banner.
    await expect(page.getByRole('row').filter({ has: page.getByText('Demo Started', { exact: true }) })).toHaveAttribute('draggable', 'true');
}

async function dashboard(page: Page) {
    await page.getByRole('button', { name: 'Dashboard', exact: true }).click();
    await expect(page).toHaveURL(/\/dashboard$/);
    await expect(page.getByRole('row').filter({ hasText: 'Demo Started' }).first()).toBeVisible();
    await settle(page);
}

async function channels(page: Page) {
    await page.getByRole('button', { name: 'Channels', exact: true }).click();
    await expect(page).toHaveURL(/\/channels$/);
}

async function signOut(page: Page) {
    await page.locator('button.user-chip').click();
    await page.getByRole('menuitem', { name: 'Sign out', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Sign in', exact: true })).toBeVisible();
}

async function finishChannels(page: Page, held: ReturnType<typeof gate>) {
    const response = page.waitForResponse(response => new URL(response.url()).pathname === '/api/channels'
        && response.request().method() === 'GET' && fromChannels(response.request()));
    held.release();
    await (await response).finished();
    await settle(page);
}

async function dismissError(page: Page) {
    const dialog = page.getByRole('dialog', { name: 'Error', exact: true });
    if (await dialog.isVisible()) await dialog.getByRole('button', { name: 'Close', exact: true }).last().click();
}

async function selectRow(page: Page, text: string) {
    // Space now toggles. Exercise deselection too if revalidation kept this
    // channel selected, then select without invoking pointer activation.
    const row = page.getByRole('row').filter({ has: page.getByText(text, { exact: true }) });
    await row.focus();
    if (await row.getAttribute('aria-selected') === 'true') {
        await row.press('Space');
        await expect(row).toHaveAttribute('aria-selected', 'false');
    }
    await row.press('Space');
}

test('first visit shows loading until the channel request completes', async ({ page }) => {
    const held = gate();
    await mockEngine(page, { ...fixtures, 'GET /channels': async () => {
        await held.promise;
        return channelList();
    } });
    try {
        await page.goto('/channels');
        await expect(loading(page)).toContainText('Loading channels');
        await expect(name(page, 'No channels')).toHaveCount(0);
        await expect(refresh(page)).toBeEnabled();
        await finishChannels(page, held);
        await loaded(page);
    } finally { held.release(); }
});

test('returning from Dashboard displays the snapshot but gates actions that need channel models', async ({ page }) => {
    const heldChannels = gate(), heldTags = gate();
    let hold = false, channelReads = 0, tagWaiting = false;
    await mockEngine(page, {
        ...fixtures,
        'GET /channels': async (request: Request) => {
            if (fromChannels(request)) { channelReads++; if (hold) await heldChannels.promise; }
            return channelList();
        },
        'GET /server/channelTags': async (request: Request) => {
            if (hold && fromChannels(request)) { tagWaiting = true; await heldTags.promise; }
            return TAGS;
        },
    });
    try {
        await page.goto('/channels');
        await loaded(page);
        await page.evaluate(async () => {
            const pkg = '@oie/web-shell';
            const { platform } = await import(pkg);
            platform.registerChannelAction({ id: 'cache-regression-action', label: 'Snapshot action', icon: 'puzzle', onInvoke: () => {} });
        });
        await name(page, 'Demo Started').click();
        await expect(page.getByRole('button', { name: 'Clone Channel', exact: true })).toBeVisible();
        await expect(page.getByRole('button', { name: 'Snapshot action', exact: true })).toBeVisible();
        await dashboard(page);
        hold = true;
        await channels(page);
        await expect.poll(() => channelReads).toBe(2);
        await expect.poll(() => tagWaiting).toBe(true);
        await expect(page.locator('.view-body')).not.toContainText('Refreshing channels');
        await expect(name(page, 'Demo Started')).toBeVisible();
        await expect(name(page, 'Demo Stopped')).toBeVisible();
        await expect(page.getByRole('gridcell', { name: '[Cached group]', exact: true })).toBeVisible();
        const row = page.getByRole('row').filter({ has: page.getByText('Demo Started', { exact: true }) });
        await expect(row.locator('.tag', { hasText: 'Cached tag' })).toBeVisible();
        await expect(row.locator('.cell-flag')).toHaveText('2');
        await selectRow(page, 'Demo Started');
        await expect(page.getByRole('button', { name: 'Clone Channel', exact: true })).toHaveCount(0);
        await expect(page.getByRole('button', { name: 'Snapshot action', exact: true })).toHaveCount(0);
        await expect(page.locator('.view-body [aria-selected="true"]')).toHaveCount(0);
        await expect(row).not.toHaveAttribute('draggable', 'true');
        await name(page, 'Demo Started').click({ button: 'right' });
        await expect(page.getByRole('menuitem', { name: 'Clone Channel', exact: true })).toHaveCount(0);
        await page.keyboard.press('Escape');
        await expect(refresh(page)).toBeEnabled();

        // A fast channels endpoint cannot make cached rows actionable while
        // one of their prerequisite lists is still being revalidated.
        await finishChannels(page, heldChannels);
        await expect(page.locator('.view-body')).not.toContainText('Refreshing channels');
        await selectRow(page, 'Demo Started');
        await expect(page.getByRole('button', { name: 'Clone Channel', exact: true })).toHaveCount(0);
        heldTags.release();
        await loaded(page);
        await selectRow(page, 'Demo Started');
        await expect(page).toHaveURL(/\/channels$/);
        await expect(page.getByRole('button', { name: 'Clone Channel', exact: true })).toBeVisible();
    } finally { heldChannels.release(); heldTags.release(); }
});

for (const activation of ['double-click', 'Enter']) {
    test(`a cached channel opens its current engine model by ID with ${activation}`, async ({ page }) => {
        const held = gate();
        const current = { ...makeChannel('c-started'), name: 'Current engine channel', description: 'Current engine description' };
        let hold = false, waiting = false, sourceReads = 0, writes = 0;
        await mockEngine(page, {
            ...fixtures,
            'GET /channels': async (request: Request) => {
                if (hold && fromChannels(request)) { waiting = true; await held.promise; }
                return channelList();
            },
            'GET /channels/c-started': () => { sourceReads++; return { channel: current }; },
            'POST /channels': () => { writes++; return true; },
            'PUT /channels/*': () => { writes++; return true; },
        });
        try {
            await page.goto('/channels');
            await loaded(page);
            await dashboard(page);
            hold = true;
            await channels(page);
            await expect.poll(() => waiting).toBe(true);
            const cached = page.getByRole('row').filter({ has: page.getByText('Demo Started', { exact: true }) });
            await expect(cached).not.toHaveAttribute('draggable', 'true');
            if (activation === 'double-click') await cached.dblclick();
            else { await cached.focus(); await cached.press('Enter'); }
            await expect(page).toHaveURL(/\/channels\/c-started\/edit$/);
            await expect.poll(() => sourceReads).toBe(1);
            // The editor must fetch by ID, never seed itself from the stripped
            // display row (whose name still says Demo Started).
            await expect(page.locator('.panel input[type=text]').first()).toHaveValue(current.name);
            await finishChannels(page, held);
            await expect(page.locator('.panel input[type=text]').first()).toHaveValue(current.name);
            expect(writes).toBe(0);
        } finally { held.release(); }
    });
}

for (const responseStatus of [200, 503, 403]) {
    test(`a live selection accepts another row during refresh, then ${responseStatus === 403 ? 'clears on denial' : `survives ${responseStatus === 503 ? 'a transient failure' : 'success'}`}`, async ({ page }) => {
        const held = gate();
        let refreshing = false, waiting = false;
        await mockEngine(page, { ...fixtures, 'GET /channels': async () => {
            if (refreshing) {
                waiting = true;
                await held.promise;
                if (responseStatus !== 200) return { __status: responseStatus, body: { error: 'Channel refresh unavailable' } };
            }
            return channelList();
        } });
        try {
            await page.goto('/channels');
            await loaded(page);
            const first = page.getByRole('row').filter({ has: page.getByText('Demo Started', { exact: true }) });
            const second = page.getByRole('row').filter({ has: page.getByText('Demo Stopped', { exact: true }) });
            const clone = page.getByRole('button', { name: 'Clone Channel', exact: true });
            await first.click();
            refreshing = true;
            await refresh(page).click();
            await expect.poll(() => waiting).toBe(true);
            await expect(first).toHaveAttribute('aria-selected', 'true');
            await expect(clone).toBeVisible();
            await second.click();
            await expect(first).toHaveAttribute('aria-selected', 'false');
            await expect(second).toHaveAttribute('aria-selected', 'true');
            await finishChannels(page, held);
            if (responseStatus !== 200) {
                await expect(page.locator('.view-body [role="alert"]')).toContainText('Channel refresh unavailable');
                await dismissError(page);
            }
            if (responseStatus === 403) {
                await expect(page.locator('.view-body [role="alert"]')).not.toContainText(/stale/i);
                await expect(first).toHaveCount(0);
                await expect(second).toHaveCount(0);
                await expect(clone).toHaveCount(0);
            } else {
                if (responseStatus === 503) await expect(page.locator('.view-body [role="alert"]')).toContainText(/stale/i);
                await expect(first).toHaveAttribute('aria-selected', 'false');
                await expect(second).toHaveAttribute('aria-selected', 'true');
                await expect(clone).toBeVisible();
            }
        } finally { held.release(); }
    });
}

test('keyboard Clone opens one prompt and preserves selection on cancel', async ({ page }) => {
    const held = gate();
    let reads = 0;
    await mockEngine(page, {
        ...fixtures,
        'GET /channels/c-started': async () => {
            reads++;
            await held.promise;
            return { channel: { ...makeChannel('c-started'), name: 'Demo Started' } };
        },
    });
    try {
        await page.goto('/channels');
        await loaded(page);
        await name(page, 'Demo Started').click();
        const clone = page.getByRole('button', { name: 'Clone Channel', exact: true });
        await clone.focus();
        await clone.press('Enter');
        await expect.poll(() => reads).toBe(1);
        await expect(clone).toBeFocused();
        await clone.press('Enter');
        held.release();
        const prompt = page.getByRole('dialog', { name: 'Clone Channel' });
        await expect(prompt.getByRole('textbox')).toBeFocused();
        await page.keyboard.press('Escape');
        await expect(prompt).toHaveCount(0);
        await expect(page.getByRole('row').filter({ has: page.getByText('Demo Started', { exact: true }) }))
            .toHaveAttribute('aria-selected', 'true');
        expect(reads).toBe(1);
    } finally { held.release(); }
});

test('a filter with no matches stays distinct from loading during a live refresh', async ({ page }) => {
    const held = gate();
    let refreshing = false, waiting = false;
    await mockEngine(page, { ...fixtures, 'GET /channels': async () => {
        if (refreshing) { waiting = true; await held.promise; }
        return channelList();
    } });
    try {
        await page.goto('/channels');
        await loaded(page);
        await page.getByRole('radiogroup', { name: 'Row grouping' }).getByRole('radio', { name: 'Channel view' }).click();
        const filter = page.getByPlaceholder('Enter channel tag or name');
        await filter.fill('No such channel');
        await expect(name(page, 'No matching channels')).toBeVisible();
        await expect(name(page, 'No channels')).toHaveCount(0);
        refreshing = true;
        await refresh(page).click();
        await expect.poll(() => waiting).toBe(true);
        await expect(name(page, 'No matching channels')).toBeVisible();
        await expect(loading(page)).toHaveCount(0);
        await finishChannels(page, held);
        await expect(name(page, 'No matching channels')).toBeVisible();
        await filter.clear();
        await expect(name(page, 'Demo Started')).toBeVisible();
        await expect(name(page, 'Demo Stopped')).toBeVisible();
    } finally { held.release(); }
});

test('a hidden tag still reports stale filtering after its refresh fails', async ({ page }) => {
    let failing = false;
    await mockEngine(page, { ...fixtures,
        'GET /server/channelTags': () => failing
            ? { __status: 503, body: { error: 'Tag refresh unavailable' } } : TAGS,
    });
    await page.goto('/channels');
    await loaded(page);
    await page.getByRole('radiogroup', { name: 'Tag display' }).getByRole('radio', { name: 'Off', exact: true }).click();
    const filter = page.getByPlaceholder('Enter channel tag or name');
    await filter.fill('Cached tag');
    await expect(name(page, 'Demo Started')).toBeVisible();
    await expect(name(page, 'Demo Stopped')).toHaveCount(0);
    await expect(page.locator('.view-body .tag')).toHaveCount(0);
    failing = true;
    await refresh(page).click();
    const alert = page.locator('.view-body [role="alert"]');
    await expect(alert).toContainText('Tag refresh unavailable');
    await expect(alert).toContainText(/stale/i);
    await dismissError(page);
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => setTimeout(resolve, 0))));
    // Clearing the tag filter removes the only displayed effect of the old
    // tags; the error remains, but the freshly loaded rows are not stale.
    await filter.clear();
    await expect(name(page, 'Demo Stopped')).toBeVisible();
    await expect(alert).not.toContainText(/stale/i);
});

for (const endpoint of ['GET /channels', 'GET /channels/statuses']) {
    test(`a first-visit ${endpoint} failure does not claim that fresh data is stale`, async ({ page }) => {
        await mockEngine(page, { ...fixtures, [endpoint]: { __status: 503, body: { error: 'Initial read unavailable' } } });
        await page.goto('/channels');
        const alert = page.locator('.view-body [role="alert"]');
        await expect(alert).toContainText('Initial read unavailable');
        await expect(alert).not.toContainText(/stale/i);
        if (endpoint === 'GET /channels/statuses') await expect(name(page, 'Demo Started')).toBeVisible();
        else await expect(name(page, 'Demo Started')).toHaveCount(0);
    });
}

test('an active Channels snapshot survives five minutes and a recent refresh', async ({ page }) => {
    const returning = gate();
    let reads = 0;
    await page.clock.install();
    await mockEngine(page, { ...fixtures, 'GET /channels': async (request: Request) => {
        if (fromChannels(request)) {
            const read = ++reads;
            if (read >= 3) await returning.promise;
        }
        return channelList();
    } });
    try {
        await page.goto('/channels');
        await loaded(page);
        expect(reads).toBe(1);
        await page.clock.fastForward(290_000);
        // Retaining the snapshot must not turn the explicit refresh into a
        // polling query or introduce an extra automatic request.
        expect(reads).toBe(1);
        const refreshed = page.waitForResponse(response => new URL(response.url()).pathname === '/api/channels'
            && fromChannels(response.request()));
        await refresh(page).click();
        await (await refreshed).finished();
        await settle(page);
        await expect.poll(() => reads).toBe(2);
        await loaded(page);
        await page.clock.fastForward(11_000);
        expect(reads).toBe(2);
        await dashboard(page);
        await channels(page);
        await expect.poll(() => reads).toBe(3);
        // This returning read is held. The continuously active snapshot was
        // refreshed eleven seconds ago and must not have expired at 300s.
        await expect(name(page, 'Demo Started')).toBeVisible();
        await expect(name(page, 'Demo Stopped')).toBeVisible();
        await expect(loading(page)).toHaveCount(0);
        await finishChannels(page, returning);
        await loaded(page);
        expect(reads).toBe(3);
    } finally { returning.release(); }
});

test('a departed Channels snapshot expires after five inactive minutes', async ({ page }) => {
    const returning = gate();
    let reads = 0;
    await page.clock.install();
    await mockEngine(page, { ...fixtures, 'GET /channels': async (request: Request) => {
        if (fromChannels(request)) {
            const read = ++reads;
            if (read >= 2) await returning.promise;
        }
        return channelList();
    } });
    try {
        await page.goto('/channels');
        await loaded(page);
        await dashboard(page);
        await page.clock.fastForward(301_000);
        expect(reads).toBe(1);
        await channels(page);
        await expect.poll(() => reads).toBe(2);
        await expect(loading(page)).toContainText('Loading channels');
        await expect(name(page, 'Demo Started')).toHaveCount(0);
        await expect(name(page, 'Demo Stopped')).toHaveCount(0);
        await finishChannels(page, returning);
        await loaded(page);
        expect(reads).toBe(2);
    } finally { returning.release(); }
});

test('revisiting Channels starts a new inactive cache lifetime on the next departure', async ({ page }) => {
    const firstReturn = gate(), secondReturn = gate();
    let reads = 0;
    await page.clock.install();
    await mockEngine(page, { ...fixtures, 'GET /channels': async (request: Request) => {
        if (fromChannels(request)) {
            const read = ++reads;
            if (read === 2) await firstReturn.promise;
            if (read >= 3) await secondReturn.promise;
        }
        return channelList();
    } });
    try {
        await page.goto('/channels');
        await loaded(page);
        await dashboard(page);
        await page.clock.fastForward(240_000);
        await channels(page);
        await expect.poll(() => reads).toBe(2);
        await expect(name(page, 'Demo Started')).toBeVisible();
        await expect(loading(page)).toHaveCount(0);
        await finishChannels(page, firstReturn);
        await loaded(page);
        await dashboard(page);
        // Six total minutes have elapsed, but only two since the latest
        // departure. The first departure's GC deadline must be canceled.
        await page.clock.fastForward(120_000);
        expect(reads).toBe(2);
        await channels(page);
        await expect.poll(() => reads).toBe(3);
        await expect(name(page, 'Demo Started')).toBeVisible();
        await expect(name(page, 'Demo Stopped')).toBeVisible();
        await expect(loading(page)).toHaveCount(0);
        await finishChannels(page, secondReturn);
        await loaded(page);
        expect(reads).toBe(3);
    } finally { firstReturn.release(); secondReturn.release(); }
});

for (const empty of [false, true]) {
    test(`manual refresh replaces rows with an authoritative ${empty ? 'empty list' : 'permission-filtered subset'} and prunes selection`, async ({ page }) => {
        const held = gate();
        let refreshing = false;
        await mockEngine(page, { ...fixtures, 'GET /channels': async () => {
            if (!refreshing) return channelList();
            await held.promise;
            return channelList(empty ? [] : [SAMPLE_CHANNELS[0]]);
        } });
        try {
            await page.goto('/channels');
            await loaded(page);
            await name(page, 'Demo Stopped').click();
            await expect(page.getByRole('button', { name: 'Clone Channel', exact: true })).toBeVisible();
            refreshing = true;
            await refresh(page).click();
            await expect(page.locator('.view-body')).not.toContainText('Refreshing channels');
            await expect(name(page, 'Demo Stopped')).toBeVisible();
            await finishChannels(page, held);
            await expect(name(page, 'Demo Stopped')).toHaveCount(0);
            await expect(page.getByRole('button', { name: 'Clone Channel', exact: true })).toHaveCount(0);
            await expect(page.locator('.view-body [aria-selected="true"]')).toHaveCount(0);
            if (empty) await expect(name(page, 'No channels')).toBeVisible();
            else await expect(name(page, 'Demo Started')).toBeVisible();
        } finally { held.release(); }
    });
}

for (const endpoint of ['GET /channels', 'GET /channelgroups', 'GET /server/channelTags', 'GET /channels/statuses'] as const) {
    test(`cached rows report ${endpoint} failure and recover on retry`, async ({ page }) => {
        const held = gate();
        let mode: 'ready' | 'failed' | 'retry' = 'ready';
        let waiting = false;
        await mockEngine(page, { ...fixtures, [endpoint]: async (request: Request) => {
            if (!fromChannels(request)) return fixtures[endpoint];
            if (mode === 'failed') return { __status: 503, body: { error: 'Cache revalidation unavailable' } };
            if (mode === 'retry') { waiting = true; await held.promise; }
            return fixtures[endpoint];
        } });
        try {
            await page.goto('/channels');
            await loaded(page);
            await dashboard(page);
            mode = 'failed';
            await channels(page);
            await expect(page.locator('.view-body [role="alert"]')).toContainText('Cache revalidation unavailable');
            await expect(page.locator('.view-body')).toContainText(/stale/i);
            await dismissError(page);
            await expect(name(page, 'Demo Started')).toBeVisible();
            await name(page, 'Demo Started').click();
            const clone = page.getByRole('button', { name: 'Clone Channel', exact: true });
            if (endpoint === 'GET /channels') await expect(clone).toHaveCount(0);
            else await expect(clone).toBeVisible();
            if (endpoint === 'GET /channelgroups') {
                await expect(page.getByRole('button', { name: 'Assign To Group', exact: true })).toHaveCount(0);
                await expect(page.getByRole('row').filter({ has: page.getByText('Demo Started', { exact: true }) })).not.toHaveAttribute('draggable', 'true');
            }
            mode = 'retry';
            await refresh(page).click();
            await expect.poll(() => waiting).toBe(true);
            await expect(page.locator('.view-body')).not.toContainText('Refreshing channels');
            await expect(name(page, 'Demo Started')).toBeVisible();
            await selectRow(page, 'Demo Started');
            // Only this mount's successfully loaded full models can keep their
            // actions usable while retrying an independent prerequisite.
            if (endpoint === 'GET /channels') await expect(clone).toHaveCount(0);
            else await expect(clone).toBeVisible();
            held.release();
            await loaded(page);
            await expect(page.locator('.view-body [role="alert"]')).toHaveCount(0);
            await selectRow(page, 'Demo Started');
            await expect(page).toHaveURL(/\/channels$/);
            await expect(page.getByRole('button', { name: 'Clone Channel', exact: true })).toBeVisible();
        } finally { held.release(); }
    });
}

for (const endpoint of ['GET /channels', 'GET /channelgroups', 'GET /server/channelTags', 'GET /channels/statuses'] as const) {
    test(`a forbidden ${endpoint} response removes that cached data`, async ({ page }) => {
        let denied = false;
        await mockEngine(page, { ...fixtures, [endpoint]: (request: Request) => denied && fromChannels(request)
            ? { __status: 403, body: { error: 'Access no longer permitted' } } : fixtures[endpoint] });
        await page.goto('/channels');
        await loaded(page);
        await dashboard(page);
        denied = true;
        await channels(page);
        const alert = page.locator('.view-body [role="alert"]');
        await expect(alert).toContainText('Access no longer permitted');
        await expect(alert).not.toContainText(/stale/i);
        await dismissError(page);
        if (endpoint === 'GET /channels') {
            await expect(name(page, 'Demo Started')).toHaveCount(0);
            await expect(name(page, 'Demo Stopped')).toHaveCount(0);
            await expect(name(page, 'No channels')).toHaveCount(0);
        } else {
            await expect(name(page, 'Demo Started')).toBeVisible();
            if (endpoint === 'GET /channelgroups') await expect(name(page, '[Cached group]')).toHaveCount(0);
            if (endpoint === 'GET /server/channelTags') await expect(name(page, 'Cached tag')).toHaveCount(0);
            if (endpoint === 'GET /channels/statuses') await expect(page.locator('.view-body .cell-flag')).toHaveCount(0);
        }
    });
}

test('a forbidden group list preserves individual channel actions in flat mode', async ({ page }) => {
    let writes = 0;
    await mockEngine(page, {
        ...fixtures,
        'GET /channelgroups': { __status: 403, body: { error: 'Group view not permitted' } },
        'GET /channels/c-started': { channel: { ...makeChannel('c-started'), name: 'Demo Started' } },
        'POST /channels': () => { writes++; return true; },
    });
    await page.goto('/channels');
    await expect(page.locator('.view-body [role="alert"]')).toContainText('Group view not permitted');
    await dismissError(page);
    await name(page, 'Demo Started').click();
    await expect(page.getByRole('button', { name: 'Clone Channel', exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Assign To Group', exact: true })).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Export All Groups', exact: true })).toBeDisabled();
    await expect(page.getByRole('row').filter({ has: page.getByText('Demo Started', { exact: true }) })).not.toHaveAttribute('draggable', 'true');
    await page.getByRole('radiogroup', { name: 'Row grouping' }).getByRole('radio', { name: 'Channel view' }).click();
    // The mode switch preserves selection. Clicking the same row again here
    // can be the table's second click-to-open rather than a new selection.
    await expect(page.getByRole('row').filter({ has: page.getByText('Demo Started', { exact: true }) })).toHaveAttribute('aria-selected', 'true');
    await expect(page.getByRole('button', { name: 'Edit Channel', exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Assign To Group', exact: true })).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Export All Groups', exact: true })).toHaveCount(0);
    await page.getByRole('button', { name: 'Clone Channel', exact: true }).click();
    await page.getByRole('dialog', { name: 'Clone Channel' }).getByRole('textbox').fill('Flat clone');
    await page.getByRole('dialog', { name: 'Clone Channel' }).getByRole('button', { name: 'OK' }).click();
    await expect(page.getByRole('button', { name: 'Save Changes', exact: true })).toBeEnabled();
    expect(writes).toBe(0);
});

for (const responseStatus of [503, 403]) {
    test(`a live group selection ${responseStatus === 503 ? 'survives a transient failure' : 'is cleared by permission denial'}`, async ({ page }) => {
        let failing = false;
        await mockEngine(page, {
            ...fixtures,
            'GET /channelgroups': () => failing ? { __status: responseStatus, body: { error: 'Group refresh unavailable' } } : GROUPS,
            'GET /channels/idsAndNames': { map: { entry: [{ string: ['c-started', 'Demo Started'] }] } },
        });
        await page.goto('/channels');
        await loaded(page);
        const group = page.getByRole('row').filter({ has: page.getByText('[Cached group]', { exact: true }) });
        await group.click();
        await expect(page.getByRole('button', { name: 'Deploy Channel', exact: true })).toBeVisible();
        await page.keyboard.press('Control+k');
        await expect(page.locator('.cmdk')).toBeVisible();
        const suggested = page.locator('.cmdk-opt[data-group="Suggested"]').filter({ hasText: 'Demo Started' });
        await expect(suggested.first()).toBeVisible();
        await page.keyboard.press('Escape');
        failing = true;
        await refresh(page).click();
        const alert = page.locator('.view-body [role="alert"]');
        await expect(alert).toContainText('Group refresh unavailable');
        await dismissError(page);
        if (responseStatus === 503) {
            await expect(alert).toContainText(/stale/i);
            await expect(group).toHaveAttribute('aria-selected', 'true');
            await expect(page.getByRole('button', { name: 'Deploy Channel', exact: true })).toBeVisible();
            await expect(page.getByRole('button', { name: 'Disable Channel', exact: true })).toBeVisible();
            await expect(page.getByRole('button', { name: 'Export Group', exact: true })).toBeVisible();
        } else {
            await expect(alert).not.toContainText(/stale/i);
            await expect(group).toHaveCount(0);
            await expect(page.getByRole('button', { name: 'Deploy Channel', exact: true })).toHaveCount(0);
            await expect(page.getByRole('button', { name: 'Disable Channel', exact: true })).toHaveCount(0);
            await expect(page.getByRole('button', { name: 'Export Group', exact: true })).toHaveCount(0);
        }
        await page.keyboard.press('Control+k');
        await expect(page.locator('.cmdk')).toBeVisible();
        if (responseStatus === 503) await expect(suggested.first()).toBeVisible();
        else await expect(suggested).toHaveCount(0);
        await page.keyboard.press('Escape');
    });
}

test('a group remains selected during refresh and actions use its refreshed membership', async ({ page }) => {
    const held = gate();
    let refreshing = false, waiting = false;
    const writes: string[] = [];
    await mockEngine(page, {
        ...fixtures,
        'GET /channelgroups': async () => {
            if (!refreshing) return GROUPS;
            waiting = true;
            await held.promise;
            return { list: { channelGroup: [{ ...GROUPS.list.channelGroup[0], revision: 2,
                channels: { channel: [{ id: 'c-stopped' }] } }] } };
        },
        'GET /channels/idsAndNames': { map: { entry: [
            { string: ['c-started', 'Demo Started'] }, { string: ['c-stopped', 'Demo Stopped'] },
        ] } },
        'POST /channels/*/enabled/false': (request: Request) => { writes.push(new URL(request.url()).pathname); return ''; },
    });
    try {
        await page.goto('/channels');
        await loaded(page);
        const group = page.getByRole('row').filter({ has: page.getByText('[Cached group]', { exact: true }) });
        await group.click();
        refreshing = true;
        await refresh(page).click();
        await expect.poll(() => waiting).toBe(true);
        await expect(group).toHaveAttribute('aria-selected', 'true');
        await expect(page.getByRole('button', { name: 'Disable Channel', exact: true })).toBeVisible();
        await page.keyboard.press('Control+k');
        const suggestions = page.locator('.cmdk-opt[data-group="Suggested"]');
        await expect(suggestions.filter({ hasText: 'Demo Started' }).first()).toBeVisible();
        await page.keyboard.press('Escape');
        const response = page.waitForResponse(response => new URL(response.url()).pathname === '/api/channelgroups');
        held.release();
        await (await response).finished();
        await settle(page);
        await expect(group).toHaveAttribute('aria-selected', 'true');
        await page.keyboard.press('Control+k');
        await expect(suggestions.filter({ hasText: 'Demo Stopped' }).first()).toBeVisible();
        await expect(suggestions.filter({ hasText: 'Demo Started' })).toHaveCount(0);
        await page.keyboard.press('Escape');
        await page.getByRole('button', { name: 'Disable Channel', exact: true }).click();
        await expect.poll(() => writes.length).toBe(1);
        expect(writes).toEqual(['/api/channels/c-stopped/enabled/false']);
    } finally { held.release(); }
});

test('a superseded refresh cannot overwrite newer rows or the next navigation snapshot', async ({ page }) => {
    const older = gate(), returning = gate();
    let reads = 0;
    const latest = [{ ...SAMPLE_CHANNELS[0], name: 'Newest channel', revision: 3 }];
    await mockEngine(page, { ...fixtures, 'GET /channels': async (request: Request) => {
        if (!fromChannels(request)) return channelList();
        const read = ++reads;
        if (read === 2) { await older.promise; return channelList([{ ...SAMPLE_CHANNELS[0], name: 'Obsolete channel', revision: 2 }]); }
        if (read >= 4) await returning.promise;
        return read === 1 ? channelList() : channelList(latest);
    } });
    try {
        await page.goto('/channels');
        await loaded(page);
        await refresh(page).click();
        await expect.poll(() => reads).toBe(2);
        await refresh(page).click();
        await expect(name(page, 'Newest channel')).toBeVisible();
        await finishChannels(page, older);
        await expect(name(page, 'Newest channel')).toBeVisible();
        await expect(name(page, 'Obsolete channel')).toHaveCount(0);
        await dashboard(page);
        await channels(page);
        await expect.poll(() => reads).toBe(4);
        await expect(page.locator('.view-body')).not.toContainText('Refreshing channels');
        await expect(name(page, 'Newest channel')).toBeVisible();
        await expect(name(page, 'Obsolete channel')).toHaveCount(0);
        await finishChannels(page, returning);
    } finally { older.release(); returning.release(); }
});

test('a response from an unmounted Channels view cannot replace its last completed snapshot', async ({ page }) => {
    const abandoned = gate(), returning = gate();
    let reads = 0;
    await mockEngine(page, { ...fixtures, 'GET /channels': async (request: Request) => {
        if (!fromChannels(request)) return channelList();
        const read = ++reads;
        if (read === 2) { await abandoned.promise; return channelList([{ ...SAMPLE_CHANNELS[0], name: 'Abandoned response' }]); }
        if (read === 3) await returning.promise;
        return channelList();
    } });
    try {
        await page.goto('/channels');
        await loaded(page);
        await refresh(page).click();
        await expect.poll(() => reads).toBe(2);
        await dashboard(page);
        await finishChannels(page, abandoned);
        await channels(page);
        await expect.poll(() => reads).toBe(3);
        await expect(page.locator('.view-body')).not.toContainText('Refreshing channels');
        await expect(name(page, 'Demo Started')).toBeVisible();
        await expect(name(page, 'Demo Stopped')).toBeVisible();
        await expect(name(page, 'Abandoned response')).toHaveCount(0);
        await finishChannels(page, returning);
        await loaded(page);
    } finally { abandoned.release(); returning.release(); }
});

test('logout clears cached channels and late reads cannot expose them to the next user', async ({ page }) => {
    const oldRead = gate(), nextRead = gate();
    let authenticated = true, userId = 1, reads = 0;
    await mockEngine(page, {
        ...fixtures,
        'GET /users/current': () => authenticated ? { user: { id: userId, username: userId === 1 ? 'admin' : 'operator' } } : { __status: 401 },
        'POST /users/_logout': () => { authenticated = false; return ''; },
        'POST /users/_login': () => { authenticated = true; userId = 2; return { status: 'SUCCESS' }; },
        'GET /channels': async (request: Request) => {
            if (!fromChannels(request)) return channelList();
            const read = ++reads;
            if (read === 2) { await oldRead.promise; return channelList(); }
            if (read >= 3) {
                await nextRead.promise;
                return channelList([{ ...SAMPLE_CHANNELS[0], id: 'operator-channel', name: 'Operator channel' }]);
            }
            return channelList();
        },
    });
    try {
        await page.goto('/channels');
        await loaded(page);
        await refresh(page).click();
        await expect.poll(() => reads).toBe(2);
        await signOut(page);
        // Login deliberately reloads the document. Complete the old response
        // while the signed-out document still exists to exercise the session
        // guard, rather than waiting for a response from an already canceled
        // request after that reload.
        await finishChannels(page, oldRead);
        await expect(page.getByRole('button', { name: 'Sign in', exact: true })).toBeVisible();
        await login(page, 'operator');
        await expect(page.locator('.shell')).toBeVisible();
        await channels(page);
        await expect.poll(() => reads).toBe(3);
        await expect(loading(page)).toContainText('Loading channels');
        await expect(name(page, 'Demo Started')).toHaveCount(0);
        await expect(name(page, 'Demo Stopped')).toHaveCount(0);
        await finishChannels(page, nextRead);
        await expect(name(page, 'Operator channel')).toBeVisible();
        await expect(name(page, 'Demo Started')).toHaveCount(0);
    } finally { oldRead.release(); nextRead.release(); }
});

test('a full page reload does not restore the in-memory channel snapshot', async ({ page }) => {
    const held = gate();
    let reloading = false;
    await mockEngine(page, { ...fixtures, 'GET /channels': async () => {
        if (reloading) await held.promise;
        return channelList();
    } });
    try {
        await page.goto('/channels');
        await loaded(page);
        reloading = true;
        await page.reload();
        await expect(loading(page)).toContainText('Loading channels');
        await expect(name(page, 'Demo Started')).toHaveCount(0);
        await finishChannels(page, held);
        await loaded(page);
    } finally { held.release(); }
});

test('filtered channel lists and current definitions use one XML read each and preserve exact text through save', async ({ page }) => {
    const ids = ['c024448d-2534-4d50-90c4-9b58ed9a815b', '8ba5cd50-2812-4337-a82e-2e7ad8c4a30e'];
    const reader = CASES.find(connector => connector.name === 'File Reader')!;
    const channels = ids.map((id, index) => {
        const source = { transportName: reader.name, properties: { ...reader.properties(), fileFilter: index ? '1.0' : '1.00' } };
        const channel = makeChannel(id, { source });
        channel.description = 'first\r\nsecond\x1fthird';
        return channel;
    });
    const requests: Array<[string, string]> = [];
    let savedXml: string | null = null;
    await mockEngine(page, {
        'GET /channels': () => ({ list: { channel: [channels[1], channels[0]] } }),
        [`GET /channels/${ids[0]}`]: () => ({ channel: { ...channels[0], name: 'null', revision: 4 } }),
        [`PUT /channels/${ids[0]}`]: (request: Request) => {
            expect(request.headers()['content-type']).toBe('application/xml');
            savedXml = request.postData();
            return true;
        }
    });
    await page.goto('/events');
    page.on('request', request => {
        const { pathname, search } = new URL(request.url());
        if (request.method() === 'GET' && (pathname === '/api/channels' || ids.some(id => pathname === `/api/channels/${id}`))) {
            requests.push([pathname + search, request.headers().accept]);
        }
    });
    const { list, current } = await page.evaluate(async ids => {
        const { channels } = await import(String('/core/api.js'));
        const list = await channels.list(ids, true);
        const current = await channels.get(ids[0]);
        await channels.update(ids[0], { ...current, name: 'Edited file reader' });
        return { list, current };
    }, ids);
    expect(requests).toEqual([
        [`/api/channels?channelId=${ids[0]}&channelId=${ids[1]}&pollingOnly=true`, 'application/xml'],
        [`/api/channels/${ids[0]}`, 'application/xml']
    ]);
    expect(list.map((channel: any) => [channel.id, channel.revision, channel.sourceConnector.properties.fileFilter]))
        .toEqual([[ids[1], 3, '1.0'], [ids[0], 3, '1.00']]);
    expect(current).toMatchObject({
        id: ids[0], name: 'null', revision: 4, description: channels[0].description,
        sourceConnector: { enabled: true, properties: { fileFilter: '1.00', anonymous: true } }
    });
    expect(list[1].description).toBe(channels[0].description);
    expect(savedXml).toContain('<name>Edited file reader</name>');
    expect(savedXml).toContain('<description>first&#13;&#10;second&#31;third</description>');
});

test('large channel lists decode off the UI thread and match the native XML reader', async ({ page }) => {
    const fixture = Array.from({ length: 80 }, (_, i) => `<channel version="4.6.0">
        <name>Channel ${i}</name><revision>${i}</revision>
        <description>first&#13;&#10;second&#31;third<![CDATA[&#31;]]>\uE0000;</description>
        <sourceConnector><enabled>false</enabled><properties class="com.mirth.connect.connectors.file.FileReceiverProperties">
            <anonymous>true</anonymous><fileFilter>1.00</fileFilter><sourceConnectorProperties>
                <responseVariable>false</responseVariable></sourceConnectorProperties>
        </properties></sourceConnector><destinationConnectors/>
        <properties><resourceIds><entry><string>001</string><string></string></entry></resourceIds></properties>
        <preprocessingScript>${'// example\n'.repeat(40)}</preprocessingScript>
    </channel>`).join('');
    const xml = '<list>' + fixture + '</list>';
    await mockEngine(page);
    await page.goto('/events');
    let requests = 0;
    await page.route('**/api/channels?*', route => {
        expect(route.request().headers().accept).toBe('application/xml');
        requests++;
        return route.fulfill({ contentType: 'application/xml', body: xml });
    });
    const worker = page.waitForEvent('worker', worker => worker.url().includes('channel-list.worker.js'));
    const result = await page.evaluate(async xml => {
        const { channels } = await import(String('/core/api.js'));
        const { parseChannelListXml } = await import(String('/core/channel-xml.js'));
        const expected = parseChannelListXml(xml);
        const actual = await channels.list(undefined, true);
        return {
            sameValuesAndOrder: JSON.stringify(actual) === JSON.stringify(expected),
            nullPrototype: Object.getPrototypeOf(actual[0].sourceConnector.properties) === null,
            count: actual.length
        };
    }, xml);
    await worker;
    expect(result).toEqual({ sameValuesAndOrder: true, nullPrototype: true, count: 80 });
    expect(requests).toBe(1);
});

for (const failure of ['constructor', 'script', 'stall']) {
    test(`large channel lists fall back after a worker ${failure} failure`, async ({ page }) => {
        const names = Array.from({ length: 40 }, (_, i) => `Channel ${i}`);
        const xml = `<list>${names.map(name =>
            `<channel><name>${name}</name><description>${'x'.repeat(1024)}</description></channel>`).join('')}</list>`;
        await mockEngine(page);
        await page.goto('/events');
        let requests = 0;
        await page.route('**/api/channels?*', route => {
            expect(route.request().headers().accept).toBe('application/xml');
            requests++;
            return route.fulfill({ contentType: 'application/xml', body: xml });
        });
        const stalledScript = failure === 'stall' ? gate() : null;
        const scriptRequested = gate();
        if (stalledScript) {
            await page.clock.install();
            await page.route('**/vendor/channel-list.worker.js', async route => {
                scriptRequested.release();
                await stalledScript.promise;
                await route.abort().catch(() => {});
            }, { times: 1 });
        } else if (failure === 'script') {
            await page.route('**/vendor/channel-list.worker.js', route => route.abort(), { times: 1 });
        }
        const read = (blockConstructor = false) => page.evaluate(async block => {
            const { channels } = await import(String('/core/api.js'));
            const NativeWorker = window.Worker;
            if (block) window.Worker = new Proxy(NativeWorker, {
                construct() { throw new DOMException('Worker blocked', 'SecurityError'); }
            });
            try { return (await channels.list(undefined, true)).map((channel: { name: string }) => channel.name); }
            finally { window.Worker = NativeWorker; }
        }, blockConstructor);

        const firstRead = read(failure === 'constructor');
        try {
            if (stalledScript) {
                await scriptRequested.promise;
                await page.clock.fastForward(10_100);
            }
            await expect(firstRead).resolves.toEqual(names);
        } finally {
            stalledScript?.release();
        }
        expect(requests).toBe(1);

        const worker = page.waitForEvent('worker', worker => worker.url().includes('channel-list.worker.js'));
        await expect(read()).resolves.toEqual(names);
        await worker;
        expect(requests).toBe(2);
    });
}

test('a failed or signed-out channel list worker never publishes a partial inventory', async ({ page }) => {
    const channels = '<channel><name>Example</name><description>' + 'a'.repeat(1024) + '</description></channel>';
    const prefix = '<list>' + channels.repeat(64);
    let xml = prefix + '<channel></list>';
    await mockEngine(page);
    await page.goto('/events');
    await page.route('**/api/channels?*', route => route.fulfill({ contentType: 'application/xml', body: xml }));
    const read = () => page.evaluate(async () => (await import(String('/core/api.js'))).channels.list(undefined, true));
    await expect(read()).rejects.toThrow('invalid channel XML');

    xml = prefix + '</list>';
    const staleRead = page.evaluate(async () => {
        const { channels } = await import(String('/core/api.js'));
        const { discardEngineResponses } = await import(String('/core/engine-fetch.js'));
        const post = Worker.prototype.postMessage;
        Worker.prototype.postMessage = function (payload) {
            post.call(this, payload);
            discardEngineResponses();
        };
        try { return await channels.list(undefined, true); }
        finally { Worker.prototype.postMessage = post; }
    });
    await expect(staleRead).rejects.toThrow('previous session');
    await expect(read()).resolves.toHaveLength(64);
});

test('Clone reads the current source and opens an independent draft until Save', async ({ page }) => {
    const held = gate();
    const source = makeChannel('c-started');
    Object.assign(source, { name: 'Renamed by another administrator', description: 'Current engine description', revision: 9 });
    const writes: any[] = [];
    let reads = 0;
    await mockEngine(page, {
        ...fixtures,
        'GET /channels/c-started': async () => { reads++; await held.promise; return { channel: source }; },
        'POST /channels': (request: Request) => { writes.push(request.postDataJSON().channel); return true; },
    });
    try {
        await page.goto('/channels');
        await loaded(page);
        await name(page, 'Demo Started').click();
        await page.getByRole('button', { name: 'Clone Channel', exact: true }).click();
        await expect.poll(() => reads).toBe(1);
        expect(writes).toHaveLength(0);
        held.release();
        const prompt = page.getByRole('dialog', { name: 'Clone Channel' });
        await expect(prompt.getByRole('textbox')).toHaveValue(source.name);
        await prompt.getByRole('textbox').fill('Reviewed channel');
        await prompt.getByRole('button', { name: 'OK' }).click();
        await expect(page).toHaveURL(/\/channels\/[\da-f-]{36}\/edit\?new=1$/);
        const id = new URL(page.url()).pathname.split('/')[2];
        const save = page.getByRole('button', { name: 'Save Changes', exact: true });
        await expect(save).toBeEnabled();
        await expect(page.locator('.view-body input').first()).toHaveValue('Reviewed channel');
        expect(writes).toHaveLength(0);
        await save.click();
        await expect(page.getByText('Saved Reviewed channel', { exact: true })).toBeVisible();
        expect(writes).toHaveLength(1);
        expect(writes[0]).toMatchObject({
            id, name: 'Reviewed channel', description: 'Current engine description', revision: 0,
            preprocessingScript: source.preprocessingScript,
        });
        await expect(page).toHaveURL(`/channels/${id}/edit?new=1`);
    } finally { held.release(); }
});

async function rejectCloneNames(page: Page, cases: [string, string][]) {
    const writes: string[] = [];
    await mockEngine(page, {
        ...fixtures,
        'GET /channels/c-started': { channel: { ...makeChannel('c-started'), name: 'Demo Started' } },
        'POST /channels': () => { writes.push('create'); return true; },
        'PUT /channels/*': () => { writes.push('update'); return true; },
    });
    await page.goto('/channels');
    await loaded(page);
    await name(page, 'Demo Started').click({ button: 'right' });
    await page.getByRole('menuitem', { name: 'Clone Channel', exact: true }).click();
    const prompt = page.getByRole('dialog', { name: 'Clone Channel' });
    for (const [input, message] of cases) {
        await prompt.getByRole('textbox').fill(input);
        await prompt.getByRole('button', { name: 'OK' }).click();
        const warning = page.getByRole('dialog', { name: 'Warning' });
        await expect(warning).toContainText(message);
        await warning.getByRole('button', { name: 'OK' }).click();
    }
    await prompt.getByRole('button', { name: 'Cancel' }).click();
    await expect(page).toHaveURL(/\/channels$/);
    await expect(prompt).toHaveCount(0);
    expect(writes).toEqual([]);
    return { prompt, writes };
}

test('Clone rejects invalid names and allows cancel without writing', async ({ page }) => {
    await rejectCloneNames(page, [
        ['   ', 'empty'], ['a'.repeat(41), '40 characters'], ['a/b', 'special characters'],
    ]);
});

test('Clone rejects duplicate names and allows reopening and discarding without writing', async ({ page }) => {
    const { prompt, writes } = await rejectCloneNames(page, [
        ['Demo Started', 'already exists'], ['DEMO stopped', 'already exists'],
    ]);
    await page.getByRole('button', { name: 'Clone Channel', exact: true }).click();
    await prompt.getByRole('textbox').fill('Temporary copy');
    await prompt.getByRole('textbox').press('Enter');
    await page.getByRole('button', { name: 'Back to Channels', exact: true }).click();
    await page.getByRole('dialog', { name: 'Unsaved Changes' }).getByRole('button', { name: "Don't Save" }).click();
    await loaded(page);
    expect(writes).toEqual([]);
});

test('Clone rechecks a concurrent name collision on Save and keeps the same draft for correction', async ({ page }) => {
    const writes: any[] = [];
    let taken = false;
    await mockEngine(page, {
        ...fixtures,
        'GET /channels/c-started': { channel: { ...makeChannel('c-started'), exportData: { metadata: { enabled: false } } } },
        'GET /channels/idsAndNames': () => taken ? { map: { entry: { string: ['other', 'taken'] } } } : {},
        'POST /channels': (req: Request) => { writes.push(req.postDataJSON().channel); return true; },
    });
    await page.goto('/channels');
    await loaded(page);
    await name(page, 'Demo Started').click();
    await page.getByRole('button', { name: 'Clone Channel', exact: true }).click();
    const prompt = page.getByRole('dialog', { name: 'Clone Channel' });
    await prompt.getByRole('textbox').fill('Taken');
    await prompt.getByRole('button', { name: 'OK' }).click();
    const save = page.getByRole('button', { name: 'Save Changes', exact: true });
    await expect(save).toBeEnabled();
    const id = new URL(page.url()).pathname.split('/')[2];
    taken = true;
    await save.click();
    const warning = page.getByRole('dialog', { name: 'Cannot Save Channel' });
    await expect(warning).toContainText('already exists');
    expect(writes).toHaveLength(0);
    await warning.getByRole('button', { name: 'OK' }).click();
    await page.locator('.view-body input').first().fill('Available');
    await save.click();
    await expect(page.getByText('Saved Available', { exact: true })).toBeVisible();
    expect(writes).toMatchObject([{ id, name: 'Available', exportData: { metadata: { enabled: false } } }]);
});

test('Clone keeps shared XML references in the draft through Save', async ({ page }) => {
    const source = makeChannel('c-started');
    source.destinationConnectors.connector[0].filter = { '@reference': '../../../sourceConnector/filter' };
    const writes: string[] = [];
    await mockEngine(page, {
        ...fixtures,
        'GET /channels/c-started': fixtureXml('channel', source),
        'POST /channels': (req: Request) => { writes.push(req.postData()!); return true; },
    });
    await page.goto('/channels');
    await loaded(page);
    await name(page, 'Demo Started').click();
    await page.getByRole('button', { name: 'Clone Channel', exact: true }).click();
    const prompt = page.getByRole('dialog', { name: 'Clone Channel' });
    await prompt.getByRole('textbox').fill('Shared filter');
    await prompt.getByRole('button', { name: 'OK' }).click();
    await page.getByRole('button', { name: 'Save Changes', exact: true }).click();
    await expect(page.getByText('Saved Shared filter', { exact: true })).toBeVisible();
    expect(writes).toHaveLength(1);
    expect(writes[0]).toContain('<name>Shared filter</name>');
    expect(writes[0]).toContain('reference="../../../sourceConnector/filter"');
});

test('Clone refuses the engine placeholder for an invalid channel', async ({ page }) => {
    await mockEngine(page, {
        ...fixtures,
        'GET /channels/c-started': '<channel version="4.6.0"><id>c-started</id><name>Demo Started</name>'
            + '<revision>1</revision><nextMetaDataId>1</nextMetaDataId>'
            + '<description>This channel is invalid. Verify all required extensions are loaded correctly.</description>'
            + '<sourceConnector><filter/><transformer/></sourceConnector><destinationConnectors/></channel>',
    });
    await page.goto('/channels');
    await loaded(page);
    await name(page, 'Demo Started').click();
    await page.getByRole('button', { name: 'Clone Channel', exact: true }).click();
    await expect(page.getByRole('dialog', { name: 'Error', exact: true })).toContainText('invalid and cannot be cloned');
    await expect(page.getByRole('dialog', { name: 'Clone Channel' })).toHaveCount(0);
});

test('Clone performs no write when its source has been removed since the list loaded', async ({ page }) => {
    const writes: string[] = [];
    await mockEngine(page, {
        ...fixtures,
        'GET /channels/c-started': { __status: 404, body: { error: 'Channel no longer exists' } },
        'POST /channels': (request: Request) => { writes.push(request.postData() || ''); return true; },
    });
    await page.goto('/channels');
    await loaded(page);
    await name(page, 'Demo Started').click();
    await page.getByRole('button', { name: 'Clone Channel', exact: true }).click();
    await expect(page.getByRole('dialog', { name: 'Error', exact: true })).toContainText('Channel no longer exists');
    expect(writes).toHaveLength(0);
});

test('Clone performs no write when the engine returns no source channel', async ({ page }) => {
    let writes = 0;
    await mockEngine(page, { ...fixtures, 'POST /channels': () => { writes++; return true; } });
    // ChannelServlet can return null for a missing or unauthorized channel;
    // JAX-RS sends that successful null result as an empty 204 response.
    await page.route('**/api/channels/c-started', route => route.fulfill({ status: 204, body: '' }));
    await page.goto('/channels');
    await loaded(page);
    await name(page, 'Demo Started').click();
    await page.getByRole('button', { name: 'Clone Channel', exact: true }).click();
    await expect(page.getByRole('dialog', { name: 'Error', exact: true })).toContainText('Channel is no longer available');
    expect(writes).toBe(0);
});

test('Clone cannot write after logout while its fresh source request is pending', async ({ page }) => {
    const held = gate();
    let reads = 0, authenticated = true;
    const writes: string[] = [];
    await mockEngine(page, {
        ...fixtures,
        'GET /users/current': () => authenticated ? { user: { id: 1, username: 'admin' } } : { __status: 401 },
        'POST /users/_logout': () => { authenticated = false; return ''; },
        'GET /channels/c-started': async () => { reads++; await held.promise; return { channel: makeChannel('c-started') }; },
        'POST /channels': (request: Request) => { writes.push(request.postData() || ''); return true; },
    });
    try {
        await page.goto('/channels');
        await loaded(page);
        await name(page, 'Demo Started').click();
        await page.getByRole('button', { name: 'Clone Channel', exact: true }).click();
        await expect.poll(() => reads).toBe(1);
        await signOut(page);
        const response = page.waitForResponse(response => new URL(response.url()).pathname === '/api/channels/c-started');
        held.release();
        await (await response).finished();
        await settle(page);
        expect(writes).toHaveLength(0);
        await expect(page.getByRole('dialog')).toHaveCount(0);
        await expect(page.getByRole('button', { name: 'Sign in', exact: true })).toBeVisible();
    } finally { held.release(); }
});
