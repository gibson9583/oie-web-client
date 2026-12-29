import type { Page } from '@playwright/test';
import { test, expect } from './base.js';
import { mockEngine } from './mock.js';
import { catalog, explicit, fixtures, library } from './command-palette-suggestions-fixtures.js';

const suggested = (page: Page) => page.locator('.cmdk-opt[data-group="Suggested"]');
const recent = (page: Page) => page.locator('.cmdk-opt[data-group="Recent"]');
const option = (page: Page, label: string, hint?: string) => page.locator('.cmdk-opt')
    .filter({ has: page.locator('.cmdk-label', { hasText: new RegExp('^' + label + '$') }) })
    .filter(hint ? { has: page.locator('.cmdk-hint', { hasText: new RegExp('^' + hint + '$') }) } : {});

async function open(page: Page) {
    await expect(page.locator('.shell')).toBeVisible();
    await page.keyboard.press('Control+k');
    await expect(page.locator('.cmdk')).toBeVisible();
    return page.locator('.cmdk-field input');
}

async function close(page: Page) {
    await page.keyboard.press('Escape');
    await expect(page.locator('.cmdk')).toHaveCount(0);
}

async function settle(page: Page, response: Awaited<ReturnType<Page['waitForResponse']>>) {
    await response.finished();
    await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => resolve())));
}

test('recent destinations remain separate even when they are also suggested', async ({ page }) => {
    await mockEngine(page, fixtures);
    await page.goto('/messages/c-started');
    await open(page);
    await suggested(page).first().click();
    await expect(page).toHaveURL(/\/channels\/c-started\/edit$/);
    await expect(page.locator('.view-body input[type="text"]').first()).toHaveValue('Demo Started');
    await page.goBack();
    await expect(page).toHaveURL(/\/messages\/c-started$/);
    await open(page);
    await expect(suggested(page).first().locator('.cmdk-hint')).toHaveText('edit');
    await expect(recent(page).locator('.cmdk-label')).toHaveText(['Demo Started']);
    await expect(recent(page).locator('.cmdk-hint')).toHaveText(['edit']);
    await expect(option(page, 'Demo Started', 'edit')).toHaveCount(2);
    await expect(page.locator('.cmdk-opt[aria-selected="true"]')).toHaveCount(1);
    expect((await page.locator('.cmdk-group').allTextContents()).slice(0, 2)).toEqual(['Suggested', 'Recent']);
});

for (const surface of ['dashboard', 'cards', 'channels'] as const) {
    test(`${surface} suggestions follow selection, clear on deselection and do not leak into another view`, async ({ page }) => {
        await mockEngine(page, { ...fixtures, 'GET /codeTemplateLibraries': catalog() });
        await page.goto(surface === 'channels' ? '/channels' : '/dashboard');
        if (surface === 'cards') await page.getByRole('button', { name: 'Card view', exact: true }).click();
        await page.getByText('Demo Started', { exact: true }).click();
        await open(page);
        await expect(suggested(page).locator('.cmdk-label')).toHaveText(['Demo Started', 'Demo Started']);
        await close(page);
        await page.getByText('Demo Stopped', { exact: true }).click();
        await open(page);
        await expect(suggested(page).locator('.cmdk-label')).toHaveText(['Demo Stopped', 'Demo Stopped']);
        await close(page);
        const blank = page.locator(surface === 'cards' ? '[role=grid][aria-label="Deployed channels"]'
            : surface === 'dashboard' ? '.dash-content .dt-wrap' : '.oie-tablecard .dt-wrap');
        const box = await blank.boundingBox();
        // Stay above the native horizontal scrollbar, which consumes clicks in WebKit.
        await blank.click({ position: { x: 8, y: box!.height - 30 } });
        await expect(page.getByRole('button', { name: 'View Messages', exact: true })).toHaveCount(0);
        await open(page);
        await expect(suggested(page)).toHaveCount(0);
        await close(page);
        await page.getByText('Demo Started', { exact: true }).click();
        await page.getByRole('button', { name: 'Events', exact: true }).click();
        await expect(page).toHaveURL(/\/events$/);
        await open(page);
        await expect(suggested(page)).toHaveCount(0);
    });
}

test('a failed library read keeps the direct channel action and retries on reopening', async ({ page }) => {
    let calls = 0;
    await mockEngine(page, { ...fixtures, 'GET /codeTemplateLibraries': () => ++calls === 1
        ? { __status: 503 } : catalog(explicit) });
    await page.goto('/messages/c-started');
    const response = page.waitForResponse(res => new URL(res.url()).pathname === '/api/codeTemplateLibraries');
    const query = await open(page);
    await settle(page, await response);
    await expect(suggested(page).locator('.cmdk-hint')).toHaveText(['edit']);
    await query.fill('/events');
    await expect(page.locator('.cmdk-opt .cmdk-label')).toHaveText(['Events']);
    await close(page);
    await open(page);
    await expect(suggested(page).locator('.cmdk-label')).toHaveText(['Demo Started', 'Explicit Library', 'Explicit Library Helper']);
    expect(calls).toBe(2);
});

for (const exit of ['close', 'navigate'] as const) {
    test(`a held library response cannot restore stale results after ${exit}`, async ({ page }) => {
        let calls = 0;
        let release!: () => void;
        const gate = new Promise<void>(resolve => { release = resolve; });
        const stale = library('stale', 'Stale Library');
        await mockEngine(page, { ...fixtures, 'GET /codeTemplateLibraries': async () => {
            if (++calls === 1) { await gate; return catalog(stale); }
            return catalog(explicit);
        } });
        try {
            await page.goto('/messages/c-started');
            const query = await open(page);
            await expect.poll(() => calls).toBe(1);
            if (exit === 'close') await close(page);
            else {
                await query.fill('/events');
                await page.keyboard.press('Enter');
                await expect(page).toHaveURL(/\/events$/);
                await expect(page.locator('.cmdk')).toHaveCount(0);
            }
            const response = page.waitForResponse(res => new URL(res.url()).pathname === '/api/codeTemplateLibraries');
            release();
            await settle(page, await response);
            await expect(page.locator('.cmdk')).toHaveCount(0);
            if (exit === 'navigate') {
                await open(page);
                await expect(suggested(page)).toHaveCount(0);
                await close(page);
                await page.goBack();
                await expect(page).toHaveURL(/\/messages\/c-started$/);
            }
            await open(page);
            await expect(suggested(page).locator('.cmdk-label')).toHaveText(['Demo Started', 'Explicit Library', 'Explicit Library Helper']);
            await expect(page.locator('.cmdk-opt', { hasText: 'Stale Library' })).toHaveCount(0);
            expect(calls).toBe(2);
        } finally { release(); }
    });
}

test('stationary pointer preserves keyboard selection and real movement restores hover', async ({ page }) => {
    await mockEngine(page, fixtures);
    await page.goto('/events');
    await (await open(page)).fill('/');
    const channels = option(page, 'Channels');
    await expect(channels).toBeVisible();
    const box = (await channels.boundingBox())!;
    const point = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
    const firstLabel = await page.locator('.cmdk-opt .cmdk-label').first().textContent();
    const selected = page.locator('.cmdk-opt[aria-selected="true"] .cmdk-label');

    // Seed the document-level position outside the list, then genuinely hover.
    // WebKit reports zero movementX/Y even when client coordinates change.
    await page.mouse.move(0, 0);
    await page.mouse.move(point.x, point.y);
    await expect(selected).toHaveText('Channels');
    await page.keyboard.press('Home');
    await expect(selected).toHaveText(firstLabel!);

    // Layout/scroll can emit mousemove at the stationary pointer. Such an event
    // must not undo the keyboard selection or activate a replacement result.
    await channels.dispatchEvent('mousemove', { clientX: point.x, clientY: point.y, movementX: 0, movementY: 0 });
    await expect(selected).toHaveText(firstLabel!);
    await page.mouse.move(point.x + 1, point.y);
    await expect(selected).toHaveText('Channels');

    await page.keyboard.press('Home');
    await expect(selected).toHaveText(firstLabel!);
    await page.mouse.move(0, 0);
    await expect(selected).toHaveText(firstLabel!);
    // Returning to the exact last row position still moves from outside it.
    await page.mouse.move(point.x + 1, point.y);
    await expect(selected).toHaveText('Channels');
});

test('keyboard selection retains the recent destination when templates arrive above it', async ({ page }) => {
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    await mockEngine(page, { ...fixtures, 'GET /codeTemplateLibraries': async () => { await gate; return catalog(explicit); } });
    try {
        await page.goto('/messages/c-started');
        await (await open(page)).fill('/events');
        await page.keyboard.press('Enter');
        await expect(page).toHaveURL(/\/events$/);
        await page.goBack();
        await expect(page).toHaveURL(/\/messages\/c-started$/);
        await open(page);
        await expect(recent(page).locator('.cmdk-label')).toHaveText(['Events']);
        await page.keyboard.press('ArrowDown');
        const selected = page.locator('.cmdk-opt[aria-selected="true"]');
        await expect(selected.locator('.cmdk-label')).toHaveText('Events');
        release();
        await expect(suggested(page).locator('.cmdk-label')).toHaveText(['Demo Started', 'Explicit Library', 'Explicit Library Helper']);
        await expect(selected).toHaveCount(1);
        await expect(selected.locator('.cmdk-label')).toHaveText('Events');
        await expect(page.locator('.cmdk-field input')).toHaveAttribute('aria-activedescendant', await selected.getAttribute('id') as string);
        await page.keyboard.press('Enter');
        await expect(page).toHaveURL(/\/events$/);
    } finally { release(); }
});

for (const recoveryKey of ['ArrowDown', 'ArrowUp']) {
    test(`Enter waits for ${recoveryKey} to reselect after a delayed template recent removes the chosen view`, async ({ page }) => {
        let hold = false;
        let release!: () => void;
        const gate = new Promise<void>(resolve => { release = resolve; });
        await mockEngine(page, { ...fixtures, 'GET /codeTemplateLibraries': async () => {
            if (hold) await gate;
            return catalog(explicit);
        } });
        try {
            await page.goto('/messages/c-started');
            await open(page);
            await option(page, 'Explicit Library Helper').click();
            await expect(page.getByRole('button', { name: 'Export Code Template', exact: true })).toBeVisible();
            hold = true;
            await page.goBack();
            await expect(page).toHaveURL(/\/messages\/c-started$/);
            const query = await open(page);
            const selected = page.locator('.cmdk-opt[aria-selected="true"]');
            for (let i = 0; i < 20 && await selected.locator('.cmdk-label').textContent() !== 'Events'; i++) {
                await page.keyboard.press('ArrowDown');
            }
            await expect(selected.locator('.cmdk-label')).toHaveText('Events');
            release();
            await expect(recent(page).locator('.cmdk-label')).toHaveText(['Explicit Library Helper']);
            await expect(selected).toHaveCount(0);
            await expect(query).not.toHaveAttribute('aria-activedescendant');
            await page.keyboard.press('Enter');
            await expect(page.locator('.cmdk')).toBeVisible();
            await expect(page).toHaveURL(/\/messages\/c-started$/);
            // Both deliberate arrow selection and a new search recover normally.
            await page.keyboard.press(recoveryKey);
            await expect(selected).toHaveCount(1);
            await expect(selected.locator('.cmdk-hint')).toHaveText('edit');
            await query.fill('/events');
            await expect(selected.locator('.cmdk-label')).toHaveText('Events');
            await page.keyboard.press('Enter');
            await expect(page).toHaveURL(/\/events$/);
        } finally { release(); }
    });
}

test('Cards refresh updates suggested status and preserves the selected destination', async ({ page }) => {
    let refreshing = false;
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    await mockEngine(page, {
        ...fixtures,
        'GET /codeTemplateLibraries': catalog(),
        'GET /channels/statuses': async () => {
            const refreshed = refreshing;
            if (refreshed) await gate;
            return { list: { dashboardStatus: [
                { channelId: 'c-started', name: 'Demo Started', state: refreshed ? 'STOPPED' : 'STARTED', statistics: {} },
            ] } };
        },
    });
    try {
        // Seed the independent classic Dashboard cache with the older status.
        await page.goto('/dashboard');
        await expect(page.getByText('Demo Started', { exact: true })).toBeVisible();
        await page.getByRole('button', { name: 'Card view', exact: true }).click();
        await page.getByText('Demo Started', { exact: true }).click();
        await expect(page.getByRole('button', { name: 'Stop', exact: true })).toBeVisible();
        refreshing = true;
        const refresh = page.waitForRequest(request => new URL(request.url()).pathname === '/api/channels/statuses');
        await page.getByRole('button', { name: 'Refresh', exact: true }).click();
        await refresh;
        const query = await open(page);
        await expect(suggested(page).locator('.cmdk-pip')).toHaveClass(['cmdk-pip ok', 'cmdk-pip ok']);
        await page.keyboard.press('ArrowDown');
        const selected = page.locator('.cmdk-opt[aria-selected="true"]');
        await expect(selected.locator('.cmdk-hint')).toHaveText('messages');
        release();
        await expect(suggested(page).locator('.cmdk-pip')).toHaveClass(['cmdk-pip err', 'cmdk-pip err']);
        await expect(selected.locator('.cmdk-label')).toHaveText('Demo Started');
        await expect(selected.locator('.cmdk-hint')).toHaveText('messages');
        await query.fill('#Demo Started');
        await expect(option(page, 'Demo Started').locator('.cmdk-pip')).toHaveClass(['cmdk-pip err', 'cmdk-pip err']);
        await close(page);
        await expect(page.getByRole('button', { name: 'Start', exact: true })).toBeVisible();
        await expect(page.getByRole('button', { name: 'Stop', exact: true })).toHaveCount(0);
    } finally { release(); }
});
