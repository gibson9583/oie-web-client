import { test, expect } from './base.js';
import { mockEngine } from './mock.js';
import type { Page } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import * as zipjs from '../web-administrator/client/vendor/zipjs.min.js';
import { CID, MESSAGE, attachment, attachmentFixtures, detailPath } from './export-fixtures.js';

/*
 * End-to-end check of the Export Results dialog's "My Computer" path — the one
 * that builds the ZIP client-side via core/zip.js (now @zip.js/zip.js). Proves
 * the dialog opens, fetches the results, and produces a real, readable archive.
 */
zipjs.configure({ useWebWorkers: false });

test('Export Results builds a downloadable ZIP (My Computer)', async ({ page }) => {
    const auditPaths: string[] = [];
    let successAuditBody = '';
    page.on('request', request => {
        const path = new URL(request.url()).pathname;
        if (path.includes('_auditExportMessages')) {
            auditPaths.push(path);
            if (path.endsWith('Success')) successAuditBody = request.postData() || '';
        }
    });
    await mockEngine(page, {
        // Paginated search: the message on the first batch, empty after (loop terminates).
        [`GET /channels/${CID}/messages`]: (req: any) => {
            const offset = Number(new URL(req.url()).searchParams.get('offset') || 0);
            return { list: { message: offset > 0 ? [] : [MESSAGE] } };
        },
        [`GET /channels/${CID}/messages/count`]: { long: 1 },
        // The per-message XML fetch the export performs for "XML serialized message".
        [`GET /channels/${CID}/messages/987654321`]: '<message><messageId>987654321</messageId></message>',
        [`GET /channels/${CID}/messages/987654321/attachments`]: {
            list: { attachment: [{ id: 'att-1', content: 'aGVsbG8=', type: 'text/plain', encrypt: false }] }
        },
    });
    // Force the download fallback (no File System Access pickers this run) so the
    // result is a captured download rather than a native Save-As / folder pick.
    await page.addInitScript(() => {
        delete (window as any).showSaveFilePicker;
        delete (window as any).showDirectoryPicker;
    });

    await page.goto(`/messages/${CID}`);
    // Auto-search populated the results grid.
    await expect(page.getByText('987654321')).toBeVisible();

    // Open the dialog and export with defaults (XML serialized · My Computer).
    await page.getByRole('button', { name: 'Export Results' }).click();
    await expect(page.getByText('File Pattern:')).toBeVisible();
    await page.getByRole('checkbox', { name: 'Include Attachments' }).check();

    const downloadPromise = page.waitForEvent('download');
    await page.getByRole('button', { name: 'Export', exact: true }).click();
    const download = await downloadPromise;
    expect(download.suggestedFilename()).toMatch(/\.zip$/);

    // It's a real ZIP containing the exported message file.
    const buf = await readFile(await download.path());
    const reader = new zipjs.ZipReader(new zipjs.BlobReader(new Blob([buf])));
    const entries = await reader.getEntries();
    const xmlEntry: any = entries.find((e: any) => e.filename.endsWith('.xml'));
    const exportedXml = await xmlEntry.getData(new zipjs.TextWriter());
    await reader.close();
    expect(entries.length).toBeGreaterThan(0);
    expect(exportedXml).toContain('<attachments><attachment>');
    expect(exportedXml).toContain('<id>att-1</id>');
    expect(exportedXml).toContain('<content>aGVsbG8=</content>');
    await expect.poll(() => auditPaths).toEqual([
        '/api/channels/_auditExportMessages',
        '/api/channels/_auditExportMessagesSuccess'
    ]);
    expect(successAuditBody).toContain('<string>rootPath</string><string>My Computer</string>');
    expect(successAuditBody).toContain('<string>exportCount</string><string>1</string>');
    expect(successAuditBody).toContain('<string>includeAttachments</string><string>true</string>');
    expect(successAuditBody).toContain('<string>compressionFormat</string><string>zip</string>');
    expect(successAuditBody).toContain('<string>passwordProtected</string><string>false</string>');
});

test('attachment failure aborts XML export and never emits a success audit', async ({ page }) => {
    const auditPaths: string[] = [];
    let downloaded = false;
    page.on('request', request => {
        const path = new URL(request.url()).pathname;
        if (path.includes('_auditExportMessages')) auditPaths.push(path);
    });
    page.on('download', () => { downloaded = true; });
    await mockEngine(page, {
        [`GET /channels/${CID}/messages`]: { list: { message: [MESSAGE] } },
        [`GET /channels/${CID}/messages/count`]: { long: 1 },
        [`GET /channels/${CID}/messages/987654321`]: '<message><messageId>987654321</messageId></message>',
        [`GET /channels/${CID}/messages/987654321/attachments`]: {
            __status: 500, body: { error: 'attachment export unavailable' }
        }
    });
    await page.addInitScript(() => { delete (window as any).showSaveFilePicker; });
    await page.goto(`/messages/${CID}`);
    await expect(page.getByText('987654321', { exact: true })).toBeVisible();
    await page.getByRole('button', { name: 'Export Results' }).click();
    await page.getByRole('checkbox', { name: 'Include Attachments' }).check();
    await page.getByRole('button', { name: 'Export', exact: true }).click();

    await expect(page.getByRole('dialog', { name: 'Error' })).toContainText('attachment export unavailable');
    expect(downloaded).toBe(false);
    expect(auditPaths).toEqual(['/api/channels/_auditExportMessages']);
});

async function installExportPicker(page: Page, mode: 'cancel' | 'pending' | 'save' | 'pending-stream' | 'pending-write' = 'cancel') {
    await page.addInitScript(({ mode }: any) => {
        const probe: any = (window as any).exportProbe = { pickers: 0, writes: 0, closes: 0, aborts: 0, ...JSON.parse(sessionStorage.getItem('exportProbe') || '{}') };
        const record = (key: string) => { probe[key]++; sessionStorage.setItem('exportProbe', JSON.stringify(probe)); };
        const pause = () => new Promise<void>(resolve => { probe.release = resolve; });
        (window as any).showSaveFilePicker = async () => {
            record('pickers');
            if (mode === 'cancel') throw new DOMException('Picker cancelled', 'AbortError');
            if (mode === 'pending') await pause();
            return { createWritable: async () => {
                if (mode === 'pending-stream') await pause();
                return {
                    write: async (blob: Blob) => {
                        probe.bytes = blob.size; record('writes');
                        if (mode === 'pending-write') await pause();
                    },
                    close: async () => { record('closes'); },
                    abort: async () => { record('aborts'); },
                };
            } };
        };
    }, { mode });
}

async function openExport(page: Page, server = false) {
    await page.goto(`/messages/${CID}`);
    await expect(page.getByText(MESSAGE.messageId, { exact: true })).toBeVisible();
    await page.getByRole('button', { name: 'Export Results', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'Export Results', exact: true });
    if (server) {
        await dialog.getByRole('radio', { name: 'Server', exact: true }).check();
        await dialog.getByPlaceholder('/path/accessible/by/server').fill('/tmp/message-export-fixture');
    }
    return dialog;
}

for (const scenario of [
    { server: false, end: 'Escape', status: 503 },
    { server: true, end: 'cookie-change', status: 200 },
]) {
    test(`Export Results ${scenario.server ? 'server' : 'computer'} ${scenario.end} during audit prevents late work (${scenario.status})`, async ({ page }) => {
        await installExportPicker(page);
        let audits = 0, searches = 0, exports = 0, successAudits = 0;
        let release!: () => void;
        const gate = new Promise<void>(resolve => { release = resolve; });
        await mockEngine(page, {
            [`GET /channels/${CID}/messages`]: (request: any) => { if (new URL(request.url()).searchParams.get('limit') === '100') searches++; return { list: { message: [MESSAGE] } }; },
            'GET /users/current': (request: any) => request.headers()['x-oie-context']?.includes('replacement-session') ? { __status: 401 } : { user: { id: 1, username: 'admin' } },
            'POST /channels/_auditExportMessages': async () => { audits++; await gate; return { __status: scenario.status }; },
            [`POST /channels/${CID}/messages/_export`]: () => { exports++; return { long: 1 }; },
            'POST /channels/_auditExportMessagesSuccess': () => { successAudits++; return ''; },
        });
        const dialog = await openExport(page, scenario.server);
        const searchesBefore = searches;
        await dialog.getByRole('button', { name: 'Export', exact: true }).evaluate(button => {
            (button as HTMLButtonElement).click(); (button as HTMLButtonElement).click();
        });
        await expect.poll(() => audits).toBe(1);
        await expect(dialog.getByRole('button', { name: 'Export', exact: true })).toBeDisabled();
        if (scenario.end === 'cookie-change') {
            await page.evaluate(() => { document.cookie = 'oie-login=replacement-session; path=/'; });
        } else await page.keyboard.press('Escape');
        const response = page.waitForResponse('**/api/channels/_auditExportMessages');
        release();
        await response;
        // Both success and failure continuations must leave the dismissed form closed.
        await page.waitForTimeout(150);
        if (scenario.end === 'cookie-change') await expect(page.getByRole('button', { name: 'Sign in', exact: true })).toBeVisible();
        await expect(page.getByRole('dialog')).toHaveCount(0);
        expect(await page.evaluate(() => (window as any).exportProbe.pickers)).toBe(0);
        expect(audits).toBe(1);
        expect(searches).toBe(searchesBefore);
        expect(exports).toBe(0);
        expect(successAudits).toBe(0);
    });
}

test('Export Results cookie-change while the native picker is pending prevents data reads and writes', async ({ page }) => {
    await installExportPicker(page, 'pending');
    let searches = 0, successAudits = 0;
    await mockEngine(page, {
        [`GET /channels/${CID}/messages`]: (request: any) => { if (new URL(request.url()).searchParams.get('limit') === '100') searches++; return { list: { message: [MESSAGE] } }; },
        'GET /users/current': (request: any) => request.headers()['x-oie-context']?.includes('replacement-session') ? { __status: 401 } : { user: { id: 1, username: 'admin' } },
        'POST /channels/_auditExportMessagesSuccess': () => { successAudits++; return ''; },
    });
    const dialog = await openExport(page);
    const searchesBefore = searches;
    await dialog.getByRole('button', { name: 'Export', exact: true }).click();
    await expect.poll(() => page.evaluate(() => (window as any).exportProbe.pickers)).toBe(1);
    await page.evaluate(() => { document.cookie = 'oie-login=replacement-session; path=/'; });
    await page.evaluate(() => (window as any).exportProbe.release());
    await page.waitForTimeout(150);
    await expect(page.getByRole('button', { name: 'Sign in', exact: true })).toBeVisible();
    await expect(page.getByRole('dialog')).toHaveCount(0);
    expect(searches).toBe(searchesBefore);
    expect(successAudits).toBe(0);
    expect(await page.evaluate(() => (window as any).exportProbe.writes)).toBe(0);
});

test('Export Results failed audit can retry and a cancelled native picker permits a new attempt', async ({ page }) => {
    await installExportPicker(page);
    let audits = 0, successAudits = 0, searches = 0;
    await mockEngine(page, {
        [`GET /channels/${CID}/messages`]: (request: any) => { if (new URL(request.url()).searchParams.get('limit') === '100') searches++; return { list: { message: [MESSAGE] } }; },
        'POST /channels/_auditExportMessages': () => ++audits === 1 ? { __status: 503, body: 'audit unavailable' } : '',
        'POST /channels/_auditExportMessagesSuccess': () => { successAudits++; return ''; },
    });
    const dialog = await openExport(page);
    const searchesBefore = searches;
    await dialog.getByRole('button', { name: 'Export', exact: true }).click();
    const error = page.getByRole('dialog', { name: 'Error', exact: true });
    await expect(error).toContainText('audit unavailable');
    await error.getByRole('button', { name: 'Close', exact: true }).last().click();
    expect(await page.evaluate(() => (window as any).exportProbe.pickers)).toBe(0);
    for (let attempt = 1; attempt <= 2; attempt++) {
        await dialog.getByRole('button', { name: 'Export', exact: true }).click();
        await expect.poll(() => page.evaluate(() => (window as any).exportProbe.pickers)).toBe(attempt);
        await expect(dialog.getByRole('button', { name: 'Export', exact: true })).toBeEnabled();
    }
    expect(audits).toBe(3);
    expect(searches).toBe(searchesBefore);
    expect(successAudits).toBe(0);
});

for (const server of [false, true]) {
    test(`Export Results ${server ? 'server' : 'native file'} success keeps audit and completion ordering`, async ({ page }) => {
        await installExportPicker(page, 'save');
        const events: string[] = [];
        await mockEngine(page, {
            [`GET /channels/${CID}/messages`]: { list: { message: [MESSAGE] } },
            [`GET /channels/${CID}/messages/${MESSAGE.messageId}`]: () => {
                events.push('data'); return `<message><messageId>${MESSAGE.messageId}</messageId></message>`;
            },
            'POST /channels/_auditExportMessages': () => { events.push('audit'); return ''; },
            [`POST /channels/${CID}/messages/_export`]: () => { events.push('server'); return { long: 1 }; },
            'POST /channels/_auditExportMessagesSuccess': async () => {
                if (!server) expect(await page.evaluate(() => (window as any).exportProbe.closes)).toBe(1);
                events.push('success'); return '';
            },
        });
        const dialog = await openExport(page, server);
        await dialog.getByRole('button', { name: 'Export', exact: true }).click();
        await expect(dialog).toHaveCount(0);
        expect(events).toEqual(['audit', server ? 'server' : 'data', 'success']);
        if (!server) {
            expect(await page.evaluate(() => (window as any).exportProbe.writes)).toBe(1);
            expect(await page.evaluate(() => (window as any).exportProbe.bytes)).toBeGreaterThan(0);
        }
    });
}

for (const mode of ['pending-stream', 'pending-write'] as const) {
    test(`Export Results cookie-change during ${mode} aborts the owned file without committing or auditing success`, async ({ page }) => {
        await installExportPicker(page, mode);
        let successAudits = 0;
        await mockEngine(page, {
            [`GET /channels/${CID}/messages`]: { list: { message: [MESSAGE] } },
            [`GET /channels/${CID}/messages/${MESSAGE.messageId}`]: `<message><messageId>${MESSAGE.messageId}</messageId></message>`,
            'GET /users/current': (request: any) => request.headers()['x-oie-context']?.includes('replacement-session') ? { __status: 401 } : { user: { id: 1, username: 'admin' } },
            'POST /channels/_auditExportMessagesSuccess': () => { successAudits++; return ''; },
        });
        const dialog = await openExport(page);
        await dialog.getByRole('button', { name: 'Export', exact: true }).click();
        await expect.poll(() => page.evaluate(() => typeof (window as any).exportProbe.release)).toBe('function');
        await page.evaluate(() => { document.cookie = 'oie-login=replacement-session; path=/'; });
        await page.evaluate(() => (window as any).exportProbe.release());
        await expect.poll(() => page.evaluate(() => (window as any).exportProbe.aborts).catch(() => undefined)).toBe(1);
        await expect(page.getByRole('button', { name: 'Sign in', exact: true })).toBeVisible();
        await expect(page.getByRole('dialog')).toHaveCount(0);
        expect(await page.evaluate(() => (window as any).exportProbe.writes)).toBe(mode === 'pending-write' ? 1 : 0);
        expect(await page.evaluate(() => (window as any).exportProbe.closes)).toBe(0);
        expect(successAudits).toBe(0);
    });
}

for (const outcome of ['save', 'read-failure']) {
    test(`attachment export ${outcome} keeps the initiating session and reports only completed saves`, async ({ page }) => {
        await installExportPicker(page, 'save');
        const errors: string[] = [];
        page.on('pageerror', error => errors.push(error.message));
        await mockEngine(page, {
            ...attachmentFixtures,
            [`GET ${detailPath}/attachments/file-1`]: outcome === 'read-failure' ? { __status: 503 } : attachment,
        });
        await page.goto(`/messages/${CID}`);
        await page.getByRole('cell', { name: MESSAGE.messageId, exact: true }).click();
        await page.getByRole('tab', { name: 'Attachments', exact: true }).click();
        await page.getByRole('button', { name: 'Export', exact: true }).click();
        if (outcome === 'read-failure') {
            await expect(page.getByRole('dialog', { name: 'Error', exact: true })).toContainText('Failed to export attachment');
        } else {
            await expect(page.getByText('Attachment exported', { exact: true })).toBeVisible();
        }
        expect(await page.evaluate(() => (window as any).exportProbe.closes)).toBe(outcome === 'save' ? 1 : 0);
        if (outcome !== 'save') await expect(page.getByText('Attachment exported', { exact: true })).toHaveCount(0);
        expect(errors).toEqual([]);
    });
}
