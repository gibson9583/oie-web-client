import type { Page, Request } from '@playwright/test';
import { test, expect } from './base.js';
import { mockEngine, login } from './mock.js';
import { entry, gate, logEngine } from './server-log-fixtures.js';

const rows = (page: Page) => page.locator('table.server-log tbody tr');
const logRange = (first: number, last: number, restarted = false) => Array.from({ length: last - first + 1 }, (_, i) => {
    const id = first + i;
    return entry(id, restarted ? `Restarted entry ${id}` : `Server log entry ${id}`);
});
async function expectMessages(page: Page, expected: ReturnType<typeof entry>[]) {
    await expect(rows(page).locator('td:last-child')).toHaveText([...expected]
        .sort((a, b) => b.date.time - a.date.time || Number(b.id) - Number(a.id))
        .map(row => `(test:1): ${row.message}`));
}

const clear = (page: Page) => page.getByTitle('Clear the displayed log', { exact: true }).click();
const pause = (page: Page) => page.getByTitle('Pause or resume the live log', { exact: true });
async function tick(page: Page) { await page.clock.fastForward(5001); }
async function remount(page: Page, surface: 'route' | 'dock' | 'cards') {
    if (surface === 'route') {
        await page.getByRole('button', { name: 'Channels', exact: true }).click();
        await expect(page).toHaveURL(/\/channels$/);
        await page.getByRole('button', { name: 'Dashboard', exact: true }).click();
        await expect(page).toHaveURL(/\/dashboard$/);
    } else if (surface === 'dock') {
        await page.getByRole('tab', { name: 'Connection Log', exact: true }).click();
        await expect(page.locator('table.server-log')).toHaveCount(0);
        await page.getByRole('tab', { name: 'Server Log', exact: true }).click();
    } else {
        await page.getByRole('button', { name: 'Card view', exact: true }).click();
        await expect(page.locator('table.server-log')).toHaveCount(0);
        await page.getByRole('button', { name: 'Table view', exact: true }).click();
    }
    await expect(page.locator('table.server-log')).toBeVisible();
}

test.beforeEach(async ({ page }) => { await page.clock.install(); });

test('a route remount preserves Clear and recovers an engine restart with reused IDs', async ({ page }) => {
    const engine = logEngine();
    await mockEngine(page, { 'GET /extensions/serverlog': (request: Request) => engine.read(request) });
    await page.goto('/dashboard');
    await expect(rows(page)).toHaveCount(2);
    await clear(page);
    await expect(rows(page)).toHaveText(['No server log entries yet.']);
    await remount(page, 'route');
    await tick(page);
    await expect(rows(page)).toHaveText(['No server log entries yet.']);
    // Repeated clear must not rewind the cursor or resurrect old rows.
    await clear(page);
    engine.entries.push(entry(12));
    await tick(page);
    await expect(rows(page)).toHaveCount(1);
    await expect(rows(page)).toContainText('Server log entry 12');
    await remount(page, 'route');
    await expect(rows(page)).toHaveCount(1);
    await expect(rows(page)).toContainText('Server log entry 12');

    // Authentication can survive restart; its new IDs have passed our cursor.
    engine.entries = [11, 12, 13].map(id => ({
        ...entry(id, `Restarted entry ${id}`),
        date: { time: 1700000010000 + id, timezone: 'UTC' }
    }));
    await remount(page, 'route');
    await expect(rows(page).locator('td:last-child')).toHaveText([
        '(test:1): Restarted entry 13', '(test:1): Restarted entry 12', '(test:1): Restarted entry 11'
    ]);
    engine.entries.push(entry(14, 'Live after restart'));
    await tick(page);
    await expect(rows(page)).toHaveCount(4);
    await expect(rows(page).filter({ hasText: 'Live after restart' })).toHaveCount(1);
});

test('a proven restart survives a failed history read and never mixes processes', async ({ page }) => {
    const engine = logEngine();
    let failHistory = false;
    await mockEngine(page, { 'GET /extensions/serverlog': (request: Request) => {
        const response = engine.read(request);
        if (failHistory && !new URL(request.url()).searchParams.has('lastLogId')) {
            failHistory = false;
            return { __status: 503, body: { message: 'Synthetic history failure' } };
        }
        return response;
    } });
    await page.goto('/dashboard');
    await expect(rows(page)).toHaveCount(2);
    // Room for old-process rows, so any mixing stays visible.
    const size = page.locator('.dash-dock input[type=number]');
    await size.fill('200');
    await size.press('Enter');
    const restarted = { ...entry(11, 'Restarted entry 11'), date: { time: 1700000010011, timezone: 'UTC' } };
    engine.entries = [restarted];
    failHistory = true;
    const calls = engine.calls.length;
    await tick(page);
    await expect.poll(() => engine.calls.length).toBe(calls + 2);
    await expect(rows(page)).toHaveCount(2);
    // The new process logs until the old cursor entry ages out.
    engine.entries = Array.from({ length: 150 }, (_, i) => entry(i + 1, `Restarted entry ${i + 1}`));
    await tick(page);
    await expectMessages(page, [restarted, ...logRange(51, 150, true)]);
    await expect(rows(page).filter({ hasText: 'Server log entry' })).toHaveCount(0);
});

test('displayed rows, pause and log size survive every remount in the same session', async ({ page }) => {
    const engine = logEngine();
    await mockEngine(page, { 'GET /extensions/serverlog': (request: Request) => engine.read(request) });
    await page.goto('/dashboard');
    await expect(rows(page)).toHaveCount(2);
    const size = page.locator('.dash-dock input[type=number]');
    await size.fill('1');
    await size.press('Enter');
    await expect(rows(page)).toHaveCount(1);
    await pause(page).click();
    await expect(pause(page)).toHaveText('⏵');
    engine.entries.push(entry(12));
    const requestsBefore = engine.calls.length;
    for (const surface of ['route', 'dock', 'cards'] as const) {
        await remount(page, surface);
        await expect(size).toHaveValue('1');
        await expect(pause(page)).toHaveText('⏵');
        await expect(rows(page)).toHaveCount(1);
        await expect(rows(page)).toContainText('Server log entry 11');
        await tick(page);
    }
    expect(engine.calls).toHaveLength(requestsBefore);
    await pause(page).click();
    await expect(rows(page)).toHaveCount(1);
    await expect(rows(page)).toContainText('Server log entry 12');
});

for (const exit of ['logout', 'expiry'] as const) {
    test(`${exit} discards the previous session's buffer, cursor and display settings`, async ({ page }) => {
        const engine = logEngine();
        let authenticated = true, userId = 1;
        await mockEngine(page, {
            'GET /extensions/serverlog': (request: Request) => engine.read(request),
            'GET /users/current': () => authenticated
                ? { user: { id: userId, username: userId === 1 ? 'admin' : 'second-admin' } }
                : { __status: 401 },
            'POST /users/_login': () => { authenticated = true; return { status: 'SUCCESS' }; },
            'POST /users/_logout': () => { authenticated = false; return ''; },
        });
        await page.goto('/dashboard');
        await expect(rows(page)).toHaveCount(2);
        const size = page.locator('.dash-dock input[type=number]');
        await size.fill('1');
        await size.press('Enter');
        await pause(page).click();
        if (exit === 'logout') {
            await page.locator('button.user-chip').click();
            await page.getByRole('menuitem', { name: 'Sign out', exact: true }).click();
        } else {
            authenticated = false;
            await page.evaluate(async () => {
                const api = await import(String('/core/api.js'));
                await api.get('/users/current').catch(() => {});
            });
        }
        await expect(page.getByRole('button', { name: 'Sign in', exact: true })).toBeVisible();
        engine.entries = [entry(1, 'New session only')];
        userId = exit === 'expiry' ? 2 : 1;
        await login(page, userId === 1 ? 'admin' : 'second-admin');
        await expect(page.locator('.shell')).toBeVisible();
        await expect(rows(page)).toHaveCount(1);
        await expect(rows(page)).toContainText('New session only');
        await expect(size).toHaveValue('100');
        await expect(pause(page)).toHaveText('⏸');
        expect(await page.evaluate(() => JSON.stringify({ local: localStorage, session: sessionStorage })))
            .not.toContain('Server log entry');
    });
}

test('Reset restores retained history with the current size, sort and pause setting', async ({ page }) => {
    const engine = logEngine([entry(10), entry(11), entry(12)]);
    await mockEngine(page, { 'GET /extensions/serverlog': (request: Request) => engine.read(request) });
    await page.goto('/dashboard');
    await expect(rows(page)).toHaveCount(3);
    const size = page.locator('.dash-dock input[type=number]');
    await size.fill('3');
    await size.press('Enter');
    await page.locator('table.server-log th', { hasText: 'Message' }).click();
    await pause(page).click();
    // Older cached entries have aged out of the server buffer. Reset must
    // replace them with the retained snapshot, not append to them.
    engine.entries = [entry(20, 'Zebra retained'), entry(21, 'Alpha retained'), entry(22, 'Mike retained'), entry(23, 'Bravo retained')];
    await page.getByRole('button', { name: 'Reset', exact: true }).click();
    await expect(rows(page)).toHaveCount(3);
    await expect(rows(page).locator('td:last-child')).toHaveText([
        '(test:1): Alpha retained', '(test:1): Bravo retained', '(test:1): Mike retained'
    ]);
    await expect(size).toHaveValue('3');
    await expect(pause(page)).toHaveText('⏵');
    const requestsBefore = engine.calls.length;
    await tick(page);
    expect(engine.calls).toHaveLength(requestsBefore);
    await clear(page);
    await expect(rows(page)).toHaveText(['No server log entries yet.']);
    await page.getByRole('button', { name: 'Reset', exact: true }).click();
    await expect(rows(page)).toHaveCount(3);
    await expect(rows(page).locator('td:last-child')).toHaveText([
        '(test:1): Alpha retained', '(test:1): Bravo retained', '(test:1): Mike retained'
    ]);
    await remount(page, 'route');
    await expect(rows(page)).toHaveCount(3);
    await expect(pause(page)).toHaveText('⏵');
    await expect(size).toHaveValue('3');
});

for (const emptyReset of [false, true]) test(`Clear after Reset keeps future entries live, empty response: ${emptyReset}`, async ({ page }) => {
    const engine = logEngine();
    const held = gate();
    let holdNext = false, waiting = false;
    await mockEngine(page, { 'GET /extensions/serverlog': async (request: Request) => {
        const response = engine.read(request);
        if (holdNext) {
            holdNext = false; waiting = true; await held.promise;
            if (emptyReset) return { serverLogItem: [] };
        }
        return response;
    } });
    try {
        await page.goto('/dashboard');
        await expect(rows(page)).toHaveCount(2);
        holdNext = true;
        await page.getByRole('button', { name: 'Reset', exact: true }).click();
        await expect.poll(() => waiting).toBe(true);
        await expect(page.getByRole('button', { name: 'Reset', exact: true })).toBeDisabled();
        await expect(page.locator('table.server-log')).toHaveAttribute('aria-busy', 'true');
        await expect(page.getByTitle('Clear the displayed log', { exact: true })).toBeEnabled();
        await clear(page);
        const resetResponse = page.waitForResponse(response => new URL(response.url()).pathname === '/api/extensions/serverlog');
        held.release();
        await (await resetResponse).finished();
        await expect(rows(page)).toHaveText(['No server log entries yet.']);
        await tick(page);
        await expect(rows(page)).toHaveText(['No server log entries yet.']);
        engine.entries.push(entry(12, 'Live after cleared reset'));
        await tick(page);
        await expect(rows(page)).toHaveCount(1);
        await expect(rows(page)).toContainText('Live after cleared reset');
    } finally { held.release(); }
});

test('a failed Reset exposes an error and a second Reset retries without resuming a paused log', async ({ page }) => {
    const engine = logEngine();
    let failing = false;
    await mockEngine(page, { 'GET /extensions/serverlog': (request: Request) => {
        const response = engine.read(request);
        return failing ? { __status: 503, body: { message: 'Synthetic reset failure' } } : response;
    } });
    await page.goto('/dashboard');
    await expect(rows(page)).toHaveCount(2);
    await pause(page).click();
    failing = true;
    await page.getByRole('button', { name: 'Reset', exact: true }).click();
    await expect(page.getByText(/Synthetic reset failure/)).toBeVisible();
    await expect(rows(page).filter({ hasText: 'Server log entry' })).toHaveCount(2);
    await expect(page.getByRole('button', { name: 'Reset', exact: true })).toBeEnabled();
    await expect(page.locator('table.server-log')).toHaveAttribute('aria-busy', 'false');
    await expect(pause(page)).toHaveText('⏵');
    failing = false;
    await page.getByRole('button', { name: 'Reset', exact: true }).click();
    await expect(rows(page)).toHaveCount(2);
    await expect(page.getByText(/Synthetic reset failure/)).toHaveCount(0);
    await expect(pause(page)).toHaveText('⏵');
    const requestsBefore = engine.calls.length;
    await tick(page);
    expect(engine.calls).toHaveLength(requestsBefore);
});

test('signing out during Reset prevents its late history from reaching the next session', async ({ page }) => {
    const engine = logEngine();
    const held = gate();
    let holdNext = false, waiting = false, authenticated = true;
    await mockEngine(page, {
        'GET /extensions/serverlog': async (request: Request) => {
            const response = engine.read(request);
            if (holdNext) { holdNext = false; waiting = true; await held.promise; }
            return response;
        },
        'GET /users/current': () => authenticated ? { user: { id: 1, username: 'admin' } } : { __status: 401 },
        'POST /users/_login': () => { authenticated = true; return { status: 'SUCCESS' }; },
        'POST /users/_logout': () => { authenticated = false; return ''; },
    });
    try {
        await page.goto('/dashboard');
        await expect(rows(page)).toHaveCount(2);
        holdNext = true;
        await page.getByRole('button', { name: 'Reset', exact: true }).click();
        await expect.poll(() => waiting).toBe(true);
        await page.locator('button.user-chip').click();
        await page.getByRole('menuitem', { name: 'Sign out', exact: true }).click();
        await expect(page.getByRole('button', { name: 'Sign in', exact: true })).toBeVisible();
        engine.entries = [entry(1, 'Fresh session history')];
        await login(page);
        await expect(rows(page)).toHaveCount(1);
        await expect(rows(page)).toContainText('Fresh session history');
        const oldResetResponse = page.waitForResponse(response => new URL(response.url()).pathname === '/api/extensions/serverlog');
        held.release();
        await (await oldResetResponse).finished();
        await tick(page);
        await expect(rows(page)).toHaveCount(1);
        await expect(rows(page)).toContainText('Fresh session history');
    } finally { held.release(); }
});

test('Reset stays compact and accessible at desktop and narrow widths while loading', async ({ page }, testInfo) => {
    const engine = logEngine();
    let pending: ReturnType<typeof gate> | null = null;
    await mockEngine(page, { 'GET /extensions/serverlog': async (request: Request) => {
        const response = engine.read(request);
        const held = pending;
        if (held) { pending = null; await held.promise; }
        return response;
    } });
    for (const viewport of [
        { name: 'desktop', width: 1440, height: 900 },
        { name: 'narrow', width: 375, height: 812 }
    ]) {
        await page.setViewportSize({ width: viewport.width, height: viewport.height });
        await page.goto('/dashboard');
        await expect(rows(page)).toHaveCount(2);
        await page.evaluate(() => document.fonts.ready);
        const toolbar = page.locator('.dash-dock .taskbar');
        const reset = toolbar.getByRole('button', { name: 'Reset', exact: true });
        const held = gate();
        let ready: { width: number; height: number } | undefined;
        try {
            for (const loading of [false, true]) {
                if (loading) { pending = held; await reset.click(); }
                await expect(reset).toBeEnabled({ enabled: !loading });
                await expect(reset).toHaveAccessibleName('Reset');
                await expect(reset).toHaveText('');
                await expect(reset.locator('svg')).toBeVisible();
                await expect(page.locator('table.server-log')).toHaveAttribute('aria-busy', String(loading));
                await page.mouse.move(0, 0);
                const sizes = await toolbar.locator('button').evaluateAll(buttons => buttons.slice(0, 3).map(button => {
                    const { width, height } = button.getBoundingClientRect();
                    return { width, height };
                }));
                expect(sizes).toHaveLength(3);
                ready ??= sizes[2];
                for (const size of sizes) {
                    expect(Math.abs(size.width - ready.width)).toBeLessThanOrEqual(0.5);
                    expect(Math.abs(size.height - ready.height)).toBeLessThanOrEqual(0.5);
                }
                const name = `server-log-toolbar-${viewport.name}${loading ? '-loading' : ''}`;
                const path = testInfo.outputPath(`${name}.png`);
                await toolbar.screenshot({ path, animations: 'disabled' });
                await testInfo.attach(name, { path, contentType: 'image/png' });
            }
            held.release();
            await expect(reset).toBeEnabled();
        } finally { held.release(); pending = null; }
    }
});
