import type { Page, Request } from '@playwright/test';
import { test, expect } from './base.js';
import { fixtureXml, mockEngine } from './mock.js';
import { SAMPLE_EVENTS } from './fixtures.js';
import { command, tabTo } from './keyboard-helpers.js';
import { statusXml } from './deployment-status.js';

const path = '/channels/c-started/messages';
const connectors = [{ int: 0, string: 'Source' }, { int: 7, string: 'Archive' }, { int: 2, string: 'Notify' }];

function message(id: number, detail = false, sourceOnly = false) {
    return {
        messageId: String(id), channelId: 'c-started', processed: true,
        connectorMessages: { entry: connectors.slice(0, sourceOnly ? 1 : 3).map(({ int, string }) => ({
            int, connectorMessage: { metaDataId: int, connectorName: string, status: int === 7 ? 'ERROR' : 'RECEIVED',
                ...(detail && { raw: { content: `Payload ${id}/${int}`, dataType: 'RAW' },
                    sourceMapContent: { content: { map: { entry: [
                        { string: ['ticket', '123'] }, { string: ['department', 'Billing'] },
                    ] } } } }) },
        })) },
    };
}

const row = (page: Page, id: number, connector = 0) => page.locator(`.msg-table tr[data-row-key="${id}:${connector}"]`);

async function selected(page: Page, id: number, connector = 0) {
    const current = row(page, id, connector);
    await expect(current).toBeFocused();
    await expect(current).toHaveAttribute('aria-selected', 'true');
    await expect(page.locator('.msg-table tr[aria-selected="true"]')).toHaveCount(1);
    await expect(page.locator('.msg-table tbody tr[tabindex="0"]')).toHaveCount(1);
    await expect(current).toBeInViewport();
}

async function browse(page: Page, detail?: (id: number) => unknown) {
    const queries: URLSearchParams[] = [];
    const reads: number[] = [];
    const writes: string[] = [];
    page.on('request', request => {
        const url = new URL(request.url());
        if (url.pathname.startsWith('/api/channels/') && request.method() !== 'GET') writes.push(url.pathname);
    });
    await page.setViewportSize({ width: 1500, height: 900 });
    await mockEngine(page, {
        'GET /channels/idsAndNames': { map: { entry: [{ string: ['c-started', 'Demo Started'] }] } },
        'GET /channels/c-started/connectorNames': { map: { entry: connectors } },
        [`GET ${path}`]: (request: Request) => {
            const params = new URL(request.url()).searchParams;
            queries.push(params);
            const sourceOnly = params.get('includedMetaDataId') === '0';
            return { list: { message: [40, 39, 38, 37].map(id => message(id, false, sourceOnly)) } };
        },
        [`GET ${path}/*`]: (request: Request) => {
            const id = Number(new URL(request.url()).pathname.split('/').at(-1));
            reads.push(id);
            return detail ? detail(id) : message(id, true);
        },
        [`GET ${path}/*/attachments`]: { list: [] },
    });
    await page.goto('/');
    await expect(page.getByText('Demo Started', { exact: true }).first()).toBeVisible({ timeout: 15_000 });
    await command(page, '/Messages');
    const channel = page.getByRole('combobox', { name: 'Channel', exact: true });
    await expect(channel.locator('option')).toHaveCount(2);
    await tabTo(page, channel);
    await page.keyboard.press('d');
    await expect(row(page, 40)).toBeVisible();
    return { queries, reads, writes };
}

function hold() {
    let release!: () => void;
    const wait = new Promise<void>(resolve => { release = resolve; });
    return { wait, release };
}

test('Messages without a channel cannot submit an unscoped search', async ({ page }) => {
    const requests: string[] = [];
    page.on('request', request => {
        const path = new URL(request.url()).pathname;
        if (/^\/api\/channels\/[^/]*\/messages/.test(path)) requests.push(path);
    });
    await page.setViewportSize({ width: 1500, height: 900 });
    await mockEngine(page);
    await page.goto('/');
    await expect(page.getByText('Demo Started', { exact: true }).first()).toBeVisible({ timeout: 15_000 });
    await command(page, '/Messages');
    await expect(page.getByText('Choose a channel to search its messages.')).toBeVisible();
    const filters = page.locator('[data-region="filter"]');
    await expect(filters.getByRole('button', { name: 'Search', exact: true })).toBeDisabled();
    await expect(filters.getByRole('button', { name: 'Advanced…' })).toBeDisabled();
    await command(page, 'Focus filters');
    const size = filters.getByRole('spinbutton', { name: 'Page Size' });
    await tabTo(page, size);
    await page.keyboard.press('Enter');
    await page.keyboard.press('Control+Enter');
    await expect(size).toBeFocused();
    await expect(page.getByRole('dialog')).toHaveCount(0);
    expect(requests).toEqual([]);
});

async function focusMessageAction(page: Page, name: string) {
    await page.keyboard.press('Shift+F10');
    const menu = page.getByRole('menu');
    await expect(menu.getByRole('menuitem', { name: 'Refresh', exact: true })).toBeFocused();
    const target = menu.getByRole('menuitem', { name, exact: true });
    const items = menu.locator('[role="menuitem"]:not([aria-disabled="true"])');
    // Radix applies each focus change asynchronously.
    for (let i = 1, count = await items.count(); i < count; i++) {
        await page.keyboard.press('ArrowDown');
        await expect(items.nth(i)).toBeFocused();
        if (await target.evaluate(node => node === document.activeElement)) break;
    }
    await expect(target).toBeFocused();
}

test('Edit and Send deletes the selected middle source map variable by keyboard', async ({ page }) => {
    const detail = message(40, true, true);
    const first = { string: 'first', int: 17 };
    const last = { string: 'last', boolean: false };
    Object.assign(detail.connectorMessages.entry[0].connectorMessage, {
        sourceMapContent: { content: { '@class': 'map', entry: [
            first, { string: ['middle', 'remove'] }, last, { string: 'destinationSet', set: { int: [3] } }
        ] } }
    });
    const sent: Request[] = [];
    await mockEngine(page, {
        [`GET ${path}`]: { list: { message: [message(40, false, true)] } },
        [`GET ${path}/40`]: detail,
        'GET /channels/c-started/status': statusXml(),
        [`POST ${path}WithObj`]: (request: Request) => { sent.push(request); return { long: 1 }; },
    });
    await page.goto('/messages/c-started');
    await expect(row(page, 40)).toBeVisible();
    await command(page, 'Focus results');
    await expect(row(page, 40)).toBeFocused();
    await focusMessageAction(page, 'Edit and Send Message…');
    await page.keyboard.press('Enter');
    const dialog = page.getByRole('dialog', { name: 'Message', exact: true });
    const fields = dialog.getByLabel('Source map variable', { exact: true });
    const remove = dialog.getByRole('button', { name: 'Delete', exact: true });
    await expect(fields).toHaveCount(3);
    await expect(remove).toBeDisabled();
    await expect(dialog.locator('.monaco-editor [role=textbox][tabindex="0"]').first()).toBeFocused();
    const mac = await page.evaluate(() => navigator.userAgent.includes('Macintosh'));
    await page.keyboard.press(mac ? 'Control+Shift+m' : 'Control+m');
    await tabTo(page, fields.nth(1));
    await tabTo(page, remove);
    await expect(dialog.locator('tr.selected').getByLabel('Source map variable')).toHaveValue('middle');
    await page.keyboard.press('Enter');
    await expect(fields).toHaveCount(2);
    await expect(fields.nth(1)).toBeFocused();
    await expect(fields.nth(1)).toHaveValue('last');
    await tabTo(page, dialog.getByRole('button', { name: 'Process Message' }));
    await page.keyboard.press('Enter');
    await expect(dialog).toHaveCount(0);
    expect(sent).toHaveLength(1);
    const raw = sent[0].postDataJSON()['com.mirth.connect.donkey.model.message.RawMessage'];
    expect(raw.rawData).toBe('Payload 40/0');
    expect(raw.sourceMap.entry).toEqual([first, last]);
    expect(raw).not.toHaveProperty('destinationMetaDataIds');
});

test('a late stage lookup cannot replace a newer comparison on another connector', async ({ page }) => {
    const oldStage = hold();
    let calls = 0;
    const { reads, writes } = await browse(page, async id => {
        if (++calls === 2) await oldStage.wait;
        return message(id, true);
    });
    const chooseRaw = async () => {
        await focusMessageAction(page, 'Select for Compare');
        await page.keyboard.press('ArrowRight');
        const raw = page.getByRole('menuitem', { name: 'Raw', exact: true });
        await expect(raw).toBeVisible();
        await page.keyboard.press('Home');
        await expect(raw).toBeFocused();
        await page.keyboard.press('Enter');
        await expect(page.getByRole('menu')).toHaveCount(0);
    };
    try {
        await command(page, 'Focus results');
        await expect(row(page, 40)).toBeFocused();
        await page.keyboard.press('Enter');
        const details = page.getByRole('region', { name: 'Message details' });
        await expect(details).toContainText('Payload 40/0');
        await chooseRaw();
        await expect.poll(() => reads.length).toBe(2);
        await expect(row(page, 40)).toBeFocused();
        await page.keyboard.press('ArrowDown');
        await selected(page, 40, 7);
        await expect(details).toContainText('Payload 40/7');
        await chooseRaw();
        const chip = page.locator('.compare-chip');
        await expect(chip).toContainText('Msg 40 · Archive · Raw');
        const late = page.waitForResponse(`**/api${path}/40`);
        oldStage.release();
        await (await late).finished();
        await command(page, 'Focus results');
        await selected(page, 40, 7);
        await expect(row(page, 40, 7)).toHaveClass(/compare-anchor/);
        await expect(chip).toContainText('Msg 40 · Archive · Raw');
        expect(reads).toEqual([40, 40, 40, 40]);
        expect(writes).toEqual([]);
    } finally { oldStage.release(); }
});

test('pending destination removal is disabled in both the menu and tasks until the response', async ({ page }) => {
    const { queries, writes } = await browse(page);
    const pending = hold();
    const targets: string[] = [];
    await page.route(`**/api${path}/40?*`, async route => {
        const request = route.request();
        if (request.method() !== 'DELETE') return route.fallback();
        targets.push(new URL(request.url()).search);
        await pending.wait;
        await route.fulfill({ status: 204 });
    });
    try {
        await command(page, 'Focus results');
        await expect(row(page, 40)).toBeFocused();
        await page.keyboard.press('ArrowDown');
        await selected(page, 40, 7);
        await focusMessageAction(page, 'Remove Message');
        await page.keyboard.press('Enter');
        const confirmation = page.getByRole('dialog', { name: 'Remove message', exact: true });
        await expect(confirmation).toContainText('Archive');
        await tabTo(page, confirmation.getByRole('button', { name: 'Remove', exact: true }));
        await page.keyboard.press('Enter');
        await expect.poll(() => targets).toEqual(['?metaDataId=7']);
        await expect(row(page, 40, 7)).toBeFocused();
        const task = page.getByRole('button', { name: 'Remove Message', exact: true });
        await expect(task).toBeDisabled();
        await page.keyboard.press('Shift+F10');
        const menu = page.getByRole('menu');
        await expect(menu.getByRole('menuitem', { name: 'Refresh', exact: true })).toBeFocused();
        await expect(menu.getByRole('menuitem', { name: 'Remove Message', exact: true })).toBeDisabled();
        await page.keyboard.press('Escape');
        await expect(row(page, 40, 7)).toBeFocused();
        pending.release();
        await expect.poll(() => queries.length).toBe(2);
        await expect(task).toHaveCount(0);
        await expect(row(page, 40, 7)).toBeFocused();
        await page.keyboard.press('Enter');
        await expect(task).toBeEnabled();
        expect(writes).toEqual([`/api${path}/40`]);
    } finally { pending.release(); }
});

test('Source-only Down inspection ignores reversed responses and retries only the focused message', async ({ page }) => {
    const stalled = hold(), failing = hold();
    let attempts = 0;
    const { queries, reads, writes } = await browse(page, async id => {
        if (id === 39) { await stalled.wait; return message(id, true); }
        if (id === 38) { await failing.wait; return { __status: 500 }; }
        if (id === 37 && !attempts++) return { __status: 503 };
        return message(id, true);
    });
    try {
        await command(page, 'Focus filters');
        const quick = page.getByRole('combobox', { name: 'Connector', exact: true });
        await tabTo(page, quick);
        await page.keyboard.press('s');
        await expect(quick).toHaveValue('0');
        await page.keyboard.press('Control+Enter');
        await expect(page.locator('.msg-table tbody tr')).toHaveCount(4);
        expect(queries.map(params => params.getAll('includedMetaDataId'))).toEqual([[], ['0']]);
        await command(page, 'Focus results');
        await expect(row(page, 40)).toBeFocused();
        await page.keyboard.press('ArrowDown');
        await selected(page, 39);
        await expect.poll(() => reads).toEqual([39]);
        await page.keyboard.press('ArrowDown');
        await selected(page, 38);
        await expect.poll(() => reads).toEqual([39, 38]);
        await page.keyboard.press('ArrowDown');
        await selected(page, 37);
        const details = page.getByRole('region', { name: 'Message details' });
        await expect(details.getByRole('alert')).toContainText('Failed to load message content');
        await expect(row(page, 37)).toBeFocused();
        await page.keyboard.press('Enter');
        await expect(details).toContainText('Payload 37/0');
        for (const [id, gate] of [[38, failing], [39, stalled]] as const) {
            const response = page.waitForResponse(`**/api${path}/${id}`);
            gate.release();
            await (await response).finished();
        }
        await selected(page, 37);
        await expect(details).toContainText('Payload 37/0');
        await expect(details).not.toContainText('Payload 39/0');
        await expect(page.getByRole('dialog')).toHaveCount(0);
        expect(reads).toEqual([39, 38, 37, 37]);
        await page.keyboard.press('ArrowUp');
        await page.keyboard.press('ArrowUp');
        await page.keyboard.press('ArrowDown');
        await page.keyboard.press('Home');
        await selected(page, 40);
        await expect(details).toContainText('Payload 40/0');
        await command(page, 'Focus details');
        await expect(details.locator(':focus')).toHaveCount(1);
        await page.keyboard.press('Escape');
        await expect(row(page, 40)).toBeFocused();
        expect(queries).toHaveLength(2);
        expect(writes).toEqual([]);
    } finally { stalled.release(); failing.release(); }
});

test('message results follow displayed connector order, collapse, menu and column commands', async ({ page }) => {
    const { queries, writes } = await browse(page);
    await command(page, 'Focus results');
    const source = row(page, 40);
    await expect(source).toBeFocused();
    await expect(source).toHaveAttribute('aria-expanded', 'true');
    await page.keyboard.press('ArrowRight');
    await selected(page, 40, 7);
    const details = page.getByRole('region', { name: 'Message details' });
    await expect(details).toContainText('Payload 40/7');
    await page.keyboard.press('ArrowDown');
    await selected(page, 40, 2);
    await expect(details).toContainText('Payload 40/2');
    await page.keyboard.press('ArrowLeft');
    await selected(page, 40);
    await page.keyboard.press('ArrowLeft');
    await expect(source).toHaveAttribute('aria-expanded', 'false');
    await page.keyboard.press('ArrowDown');
    await selected(page, 39);
    await page.keyboard.press('F2');
    await expect(row(page, 39).getByRole('button', { name: /Actions for message/ })).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(row(page, 39)).toBeFocused();
    await page.keyboard.press('Shift+F10');
    const menu = page.getByRole('menu');
    await expect(menu.getByRole('menuitem', { name: 'Refresh', exact: true })).toBeFocused();
    await page.keyboard.press('End');
    await expect(menu.getByRole('menuitem', { name: 'Remove All Messages', exact: true })).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(row(page, 39)).toBeFocused();
    await page.keyboard.press('PageDown');
    // Page length depends on the browser's rendered fonts and scrollbars.
    const inspected = page.locator('.msg-table tr[aria-selected="true"]:focus');
    await expect(inspected).toHaveCount(1);
    await expect(inspected).not.toHaveAttribute('data-row-key', '39:0');
    await page.keyboard.press('End');
    await selected(page, 37, 2);
    await page.keyboard.press('PageDown');
    await selected(page, 37, 2);
    await page.keyboard.press('PageUp');
    await expect(inspected).not.toHaveAttribute('data-row-key', '37:2');
    await page.keyboard.press('Home');
    await selected(page, 40);
    const id = page.getByRole('columnheader', { name: 'Id', exact: true });
    await tabTo(page, id, true);
    await page.keyboard.press('Enter');
    await expect(id).toHaveAttribute('aria-sort', 'ascending');
    await page.keyboard.press('Shift+F10');
    await expect(menu.getByRole('menuitem', { name: 'Widen column' })).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(id).toBeFocused();
    await tabTo(page, source);
    await selected(page, 40);
    expect(queries).toHaveLength(1);
    expect(writes).toEqual([]);
});

test.describe('Message menus on touch screens', () => {
    test.use({ hasTouch: true });

    test('the sticky column menu stays above row actions after scrolling', async ({ page }) => {
        await browse(page);
        await page.setViewportSize({ width: 1010, height: 585 });
        const table = page.getByRole('table', { name: 'Messages and connectors' });
        await table.evaluate(el => {
            el.parentElement!.scrollTop = el.querySelector('tbody tr')!.getBoundingClientRect().height;
        });
        const columns = table.getByRole('button', { name: 'Message columns' });
        await columns.tap();
        await expect(page.getByRole('menuitem', { name: 'Restore Default' })).toBeVisible();
    });
});

test('advanced Source filter stays staged until submission and mapping values open and close by keyboard', async ({ page }) => {
    const { queries, writes } = await browse(page);
    await command(page, 'Focus filters');
    const advanced = page.getByRole('button', { name: 'Advanced…', exact: true });
    await tabTo(page, advanced);
    await page.keyboard.press('Enter');
    const dialog = page.getByRole('dialog', { name: 'Advanced Search Filter' });
    await tabTo(page, dialog.getByRole('button', { name: 'Deselect All' }), true);
    await page.keyboard.press('Enter');
    const source = dialog.getByRole('checkbox', { name: 'Include Source' });
    await expect(source).not.toBeChecked();
    await tabTo(page, source);
    await page.keyboard.press('Space');
    await expect(source).toBeChecked();
    await tabTo(page, dialog.getByRole('button', { name: 'OK', exact: true }));
    await page.keyboard.press('Enter');
    await expect(advanced).toBeFocused();
    await expect(page.getByRole('combobox', { name: 'Connector' })).toHaveValue('0');
    expect(queries).toHaveLength(1);
    await page.keyboard.press('Control+Enter');
    await expect(page.locator('.msg-table tbody tr')).toHaveCount(4);
    expect(queries[1].getAll('includedMetaDataId')).toEqual(['0']);
    await command(page, 'Focus results');
    await expect(row(page, 40)).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(page.getByRole('tab', { name: 'Raw' })).toBeVisible();
    await command(page, 'Focus details');
    await expect(page.getByRole('tab', { name: 'Raw' })).toBeFocused();
    await page.keyboard.press('ArrowRight');
    await expect(page.getByRole('tab', { name: 'Mappings' })).toHaveAttribute('aria-selected', 'true');
    const detail = page.getByRole('region', { name: 'Message details' });
    await tabTo(page, detail.getByRole('row').filter({ hasText: 'ticket' }));
    await page.keyboard.press('ArrowDown');
    const department = detail.getByRole('row').filter({ hasText: 'department' });
    await expect(department).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(page.getByRole('dialog', { name: 'Mapping Value' })).toContainText('Billing');
    await page.keyboard.press('Escape');
    await expect(department).toBeFocused();
    await page.keyboard.press('Escape');
    await selected(page, 40);
    expect(writes).toEqual([]);
});

test('refresh closes a removed connector’s menu and keeps focus in a different region during later changes', async ({ page }) => {
    const { writes } = await browse(page);
    const replacement = hold(), empty = hold();
    let refreshes = 0;
    await page.route('**/api/channels/c-started/messages?*', async route => {
        if (refreshes >= 2) return route.fallback();
        const first = ++refreshes === 1;
        await (first ? replacement : empty).wait;
        return route.fulfill({ contentType: 'application/xml',
            body: fixtureXml('list', { message: first ? [message(41), message(40, false, true)] : [] }) });
    });
    try {
        await command(page, 'Focus results');
        await expect(row(page, 40)).toBeFocused();
        await page.keyboard.press('ArrowDown');
        await selected(page, 40, 7);
        const menu = page.getByRole('menu');
        const refresh = menu.getByRole('menuitem', { name: 'Refresh', exact: true });
        await page.keyboard.press('Shift+F10');
        await expect(refresh).toBeFocused();
        await page.keyboard.press('Enter');
        await expect.poll(() => refreshes).toBe(1);
        await expect(row(page, 40, 7)).toBeFocused();
        await page.keyboard.press('Shift+F10');
        await expect(refresh).toBeFocused();
        await page.keyboard.press('End');
        await expect(menu.getByRole('menuitem', { name: 'Remove All Messages', exact: true })).toBeFocused();
        await page.keyboard.press('ArrowUp');
        await expect(menu.getByRole('menuitem', { name: 'Remove Results', exact: true })).toBeFocused();
        await page.keyboard.press('ArrowUp');
        await expect(menu.getByRole('menuitem', { name: 'Remove Message', exact: true })).toBeFocused();
        replacement.release();
        await expect(row(page, 40, 7)).toHaveCount(0);
        await expect(menu).toHaveCount(0);
        await expect(row(page, 40)).toBeFocused();
        await expect(page.locator('.msg-table tr[aria-selected="true"]')).toHaveCount(0);
        await expect(page.getByRole('region', { name: 'Message details' })).not.toContainText('Payload');
        await page.keyboard.press('Shift+F10');
        await expect(refresh).toBeFocused();
        await page.keyboard.press('Enter');
        await expect.poll(() => refreshes).toBe(2);
        await command(page, 'Focus filters');
        const quick = page.getByRole('combobox', { name: 'Connector', exact: true });
        await tabTo(page, quick);
        empty.release();
        await expect(page.getByText('No messages found', { exact: true })).toBeVisible();
        await expect(quick).toBeFocused();
        await page.keyboard.press('Control+Enter');
        await expect(row(page, 40)).toBeVisible();
        await expect(quick).toBeFocused();
        await command(page, 'Focus results');
        await expect(row(page, 40)).toBeFocused();
        expect(writes).toEqual([]);
    } finally { replacement.release(); empty.release(); }
});

test('compact event filters preserve native time editing, count failure and explicit pager navigation', async ({ page }) => {
    const requests: URLSearchParams[] = [];
    await page.setViewportSize({ width: 700, height: 820 });
    await mockEngine(page, {
        'GET /events': (request: Request) => {
            const params = new URL(request.url()).searchParams;
            requests.push(params);
            const offset = Number(params.get('offset')), limit = Number(params.get('limit'));
            return { list: { serverEvent: SAMPLE_EVENTS.slice(offset, offset + limit) } };
        },
        'GET /events/count': { __status: 500 },
    });
    await page.goto('/');
    await expect(page.getByText('Demo Started', { exact: true }).first()).toBeVisible({ timeout: 15_000 });
    await command(page, '/Events');
    await expect(page.locator('.counts')).toHaveText('1–2 of unknown');
    await command(page, 'Focus results');
    const results = page.getByRole('region', { name: 'Event results' });
    const rows = results.locator('tbody tr');
    await expect(rows.first()).toBeFocused();
    await page.keyboard.press('ArrowDown');
    await expect(rows.last()).toBeFocused();
    await expect(rows.last()).toHaveAttribute('aria-selected', 'true');
    await expect(page.getByRole('region', { name: 'Event details' })).toContainText('102');
    await command(page, 'Focus filters');
    const filters = page.getByRole('button', { name: 'Filters', exact: true });
    await expect(filters).toBeFocused();
    await page.keyboard.press('Enter');
    const form = page.getByRole('dialog', { name: 'Event filters' });
    const start = form.getByRole('button', { name: 'Start time' });
    await tabTo(page, start);
    await page.keyboard.press('Enter');
    const picker = page.getByRole('dialog', { name: 'Start time' });
    const hour = picker.getByRole('textbox', { name: 'Hour' });
    await tabTo(page, hour);
    await page.keyboard.press('ArrowUp');
    await expect(hour).toHaveValue('01');
    await page.keyboard.press('Escape');
    await expect(picker).toHaveCount(0);
    await expect(start).toBeFocused();
    await tabTo(page, form.getByRole('spinbutton', { name: 'Page Size' }));
    await page.keyboard.press('ControlOrMeta+a');
    await page.keyboard.type('1');
    await page.keyboard.press('Control+Enter');
    await expect(form).toHaveCount(0);
    await expect(page.locator('.counts')).toHaveText('1–1 of unknown');
    expect(requests[1].get('startDate')).toContain('T01:00:00');
    await tabTo(page, page.getByRole('button', { name: 'Next', exact: true }));
    await page.keyboard.press('Enter');
    await expect(page.locator('.counts')).toHaveText('2–2 of unknown');
    await command(page, 'Focus results');
    await expect(rows.first()).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(rows.first()).toHaveAttribute('aria-selected', 'true');
    await expect(rows.first()).toContainText('Channel deploy failed');
    expect(requests.map(p => p.get('offset'))).toEqual(['0', '0', '1']);
    expect(requests[1].get('maxEventId')).toBe(requests[2].get('maxEventId'));
});
