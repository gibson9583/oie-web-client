import { test, expect } from './base.js';
import { mockEngine } from './mock.js';
import type { Page } from '@playwright/test';
import { IMPORT_XML } from './message-import-fixtures.js';

async function chooseMessages(page: Page) {
    const choosing = page.waitForEvent('filechooser');
    await page.getByRole('button', { name: 'Import Messages', exact: true }).click();
    await page.getByRole('dialog', { name: 'Import Messages', exact: true }).getByRole('button', { name: 'Import', exact: true }).click();
    await (await choosing).setFiles({ name: 'messages.xml', mimeType: 'application/xml', buffer: Buffer.from(IMPORT_XML) });
}

test('message import stops after cookie-change ends its initiating session', async ({ page }) => {
    let imports = 0;
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    await mockEngine(page, {
        'GET /session-expiry-probe': { __status: 401 }, 'GET /users/current': (request: any) => request.headers()['x-oie-context']?.includes('replacement-session') ? { __status: 401 } : { user: { id: 1, username: 'admin' } },
        'POST /channels/c-started/messages/_import': async () => {
            imports++;
            if (imports === 1) await gate;
            return '';
        },
    });
    await page.goto('/messages/c-started');
    await chooseMessages(page);
    await expect.poll(() => imports).toBe(1);
    await page.evaluate(() => { document.cookie = 'oie-login=replacement-session; path=/'; });
    const response = page.waitForResponse('**/api/channels/c-started/messages/_import');
    release();
    await response;
    await expect(page.getByRole('button', { name: 'Sign in', exact: true })).toBeVisible();
    await page.waitForTimeout(150);
    expect(imports).toBe(1);
    await expect(page.getByRole('dialog')).toHaveCount(0);
});

test('message import preserves successful XML requests', async ({ page }) => {
    const bodies: string[] = [];
    await mockEngine(page, { 'POST /channels/c-started/messages/_import': (request: any) => {
        expect(request.headers()['content-type']).toContain('application/xml');
        bodies.push(request.postData());
        return '';
    } });
    await page.goto('/messages/c-started');
    await chooseMessages(page);
    await expect(page.getByText('Imported 2 message(s)', { exact: true })).toBeVisible();
    expect(bodies).toEqual(['<message><messageId>11</messageId></message>', '<message><messageId>22</messageId></message>']);
});

test('local TAR/BZip2 import works in the browser', async ({ page }) => {
    let imports = 0;
    await mockEngine(page, { 'POST /channels/c-started/messages/_import': () => { imports++; return ''; } });
    await page.goto('/messages/c-started');
    await page.getByRole('button', { name: 'Import Messages', exact: true }).click();
    const chooser = page.waitForEvent('filechooser');
    await page.getByRole('dialog', { name: 'Import Messages', exact: true }).getByRole('button', { name: 'Import', exact: true }).click();
    await (await chooser).setFiles({ name: 'messages.tar.bz2', mimeType: 'application/octet-stream', buffer: Buffer.from('QlpoOTFBWSZTWQwJQ5wAADnfgsIiQAHnBQAgBABmhh5AAgABCCAASGhTTJ6mm1MgNA0GSgDQANNNqP1RRutqmBN4AJr0IAzLqgk4FqzXLTFtEmj5OhCySkGNg1IfsTIchyGnEMlXhAhiFQlmT+LuSKcKEgGBKHOA', 'base64') });
    await expect(page.getByText('Imported 1 message(s)', { exact: true })).toBeVisible();
    expect(imports).toBe(1);
});

for (const recursive of [false, true]) {
    test(`local folder import ${recursive ? 'includes' : 'excludes'} nested messages`, async ({ page }) => {
        const { mkdtemp, mkdir, writeFile, rm } = await import('node:fs/promises');
        const { tmpdir } = await import('node:os');
        const { join } = await import('node:path');
        const folder = await mkdtemp(join(tmpdir(), 'oie-message-import-'));
        try {
            await mkdir(join(folder, 'nested'));
            await writeFile(join(folder, 'root.xml'), '<message><messageId>11</messageId></message>');
            await writeFile(join(folder, 'nested', 'child.xml'), '<message><messageId>22</messageId></message>');
            const bodies: string[] = [];
            await mockEngine(page, { 'POST /channels/c-started/messages/_import': (request: any) => { bodies.push(request.postData()); return ''; } });
            await page.goto('/messages/c-started');
            await page.getByRole('button', { name: 'Import Messages', exact: true }).click();
            const dialog = page.getByRole('dialog', { name: 'Import Messages', exact: true });
            await dialog.getByLabel('Import From', { exact: true }).selectOption('folder');
            if (!recursive) await dialog.getByLabel('Include Sub-folders').uncheck();
            const chooser = page.waitForEvent('filechooser');
            await dialog.getByRole('button', { name: 'Import', exact: true }).click();
            await (await chooser).setFiles(folder);
            await expect(page.getByText(`Imported ${recursive ? 2 : 1} message(s)`, { exact: true })).toBeVisible();
            expect(bodies).toHaveLength(recursive ? 2 : 1);
            expect(bodies).toContain('<message><messageId>11</messageId></message>');
        } finally { await rm(folder, { recursive: true, force: true }); }
    });
}
