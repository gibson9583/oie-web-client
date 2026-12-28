import type { Page } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { test, expect } from './base.js';
import { mockEngine } from './mock.js';
import { makeChannel } from './connector-fixtures.js';

// The engine returns an XStream map, and api.handle unwraps its root once.
// Plain { id: name } fixtures would miss the original non-dashboard crash.
const singleton = (id = 'clinical-alpha', name = 'Clinical Admissions') => ({
    map: { entry: { string: [id, name] } },
});
const channelPath = '/api/channels/idsAndNames';
const isChannelNames = (url: string) => new URL(url).pathname === channelPath;

async function open(page: Page) {
    await expect(page.locator('.shell')).toBeVisible();
    await page.keyboard.press('Control+k');
    await expect(page.locator('.cmdk')).toBeVisible();
    return page.getByRole('combobox', { name: 'Search views, channels, templates and commands' });
}

function recordErrors(page: Page) {
    const errors: string[] = [];
    page.on('pageerror', error => errors.push(error.message));
    return errors;
}

async function settleResponse(page: Page, response: Awaited<ReturnType<Page['waitForResponse']>>) {
    await response.finished();
    // Allow the response callback and React render to finish without a fixed sleep.
    await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => resolve())));
}

test('direct Events landing decodes multiple entries for ordinary and scoped searches, then opens messages', async ({ page }) => {
    const errors = recordErrors(page);
    // Follow palette navigation through the XML detail reader, using the actual
    // engine serializer fixture from the control-character regression.
    const xml = (await readFile(new URL('./fixtures/message-control-characters.xml', import.meta.url), 'utf8'))
        .replaceAll('c-started', 'clinical-beta');
    const detailAccept: string[] = [];
    await mockEngine(page, {
        'GET /channels/idsAndNames': { map: { entry: [
            { string: ['clinical-alpha', 'Clinical Admissions'] },
            { string: ['clinical-beta', 'Clinical Results'] },
        ] } },
        'GET /channels/clinical-beta': { channel: makeChannel('clinical-beta') },
        'GET /channels/clinical-beta/messages': { list: { message: [{
            messageId: 12345, channelId: 'clinical-beta', processed: true,
            connectorMessages: { entry: { int: 0, connectorMessage: { metaDataId: 0, connectorName: 'Source', status: 'RECEIVED' } } },
        }] } },
        'GET /channels/clinical-beta/messages/12345': (request: any) => {
            detailAccept.push(request.headers().accept);
            return xml;
        },
        'GET /channels/clinical-beta/messages/12345/attachments': { list: [] },
    });
    // Monaco probes clipboard.write in WebKit; support that API as well as the
    // toolbar's writeText, keeping all clipboard activity inside the test page.
    await page.addInitScript(() => Object.defineProperty(navigator, 'clipboard', { configurable: true, value: {
        // Consume ClipboardItem promises as the browser would. Monaco cancels
        // obsolete pending items; a no-op mock leaves those rejections unhandled.
        write: async (items: ClipboardItem[]) => {
            await Promise.all(items.flatMap(item => item.types.map(type => item.getType(type))));
        },
        writeText: async (value: string) => { (window as any).paletteCopiedMessage = value; },
    } }));
    await page.goto('/events');
    const query = await open(page);
    // Typing `c` used to invoke Highlight with an object-valued channel name.
    await query.fill('c');
    await expect(page.locator('.cmdk-opt .cmdk-label', { hasText: 'Clinical Admissions' })).toHaveCount(2);
    await expect(page.locator('.cmdk-opt .cmdk-label', { hasText: 'Clinical Results' })).toHaveCount(2);
    await query.fill('#results');
    await expect(page.locator('.cmdk-scope')).toHaveText('Channels');
    await expect(page.locator('.cmdk-opt .cmdk-label')).toHaveText(['Clinical Results', 'Clinical Results']);
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('Enter');
    await expect(page).toHaveURL(/\/messages\/clinical-beta$/);
    await expect(page.locator('.cmdk')).toHaveCount(0);
    await page.getByText('12345', { exact: true }).click();
    await page.getByRole('button', { name: 'Copy', exact: true }).click();
    expect(await page.evaluate(() => (window as any).paletteCopiedMessage))
        .toBe('  SYNTHETIC-NCPDP\x1cFIELD\x1dGROUP\x1eSEGMENT\tLINE\nCR\r<>&"\' café 😀 \uE0000; &#x1c;  ');
    expect(detailAccept).toEqual(['application/xml']);
    expect(errors).toEqual([]);
});

for (const [name, response] of [
    ['malformed map', { map: { entry: { string: { unexpected: 'object' } } } }],
    ['empty map', { map: {} }],
    ['rejected request', { __status: 500, body: { error: 'Fixture unavailable' } }],
] as const) {
    test(`${name} leaves views and commands usable and retries on a later opening`, async ({ page }) => {
        const errors = recordErrors(page);
        let calls = 0;
        await mockEngine(page, {
            'GET /channels/idsAndNames': () => ++calls === 1 ? response : singleton(),
        });
        await page.goto('/channels');
        const received = page.waitForResponse(res => isChannelNames(res.url()));
        const query = await open(page);
        await settleResponse(page, await received);
        await query.fill('#');
        await expect(page.locator('.cmdk-opt')).toHaveCount(0);
        await expect(page.locator('.cmdk-empty')).toBeVisible();
        await query.fill('>prune');
        await expect(page.locator('.cmdk-opt')).toHaveCount(1);
        await expect(page.locator('.cmdk-opt')).toContainText('Data Pruner');
        await query.fill('/events');
        await page.keyboard.press('Enter');
        await expect(page).toHaveURL(/\/events$/);
        await expect(page.locator('.cmdk')).toHaveCount(0);
        await (await open(page)).fill('#clinical');
        await expect(page.locator('.cmdk-opt .cmdk-label')).toHaveText(['Clinical Admissions', 'Clinical Admissions']);
        expect(calls).toBe(2);
        expect(errors).toEqual([]);
    });
}

test('a fallback 401 follows session expiry and removes the palette', async ({ page }) => {
    await mockEngine(page, { 'GET /channels/idsAndNames': { __status: 401 } });
    await page.goto('/events');
    await expect(page.locator('.shell')).toBeVisible();
    // Do not wait for the transient dialog: expiry may unmount it immediately.
    await page.keyboard.press('Control+k');
    await expect(page.locator('input[type=password]')).toBeVisible();
    await expect(page.locator('.login-notice')).toContainText(/session expired/i);
    await expect(page.locator('.cmdk')).toHaveCount(0);
});
