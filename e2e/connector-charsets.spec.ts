import { test, expect } from './base.js';
import { mockEngine } from './mock.js';
import { CASES, makeChannel } from './connector-fixtures.js';
import type { Page } from '@playwright/test';

async function openReader(page: Page, encoding: string, charsets: () => unknown) {
    const connector = (transportName: string, charsetEncoding: string) => ({
        transportName,
        properties: { ...CASES.find(c => c.name === transportName)!.properties(), charsetEncoding },
    });
    const channel = makeChannel('encodings', {
        source: connector('File Reader', encoding),
        destination: connector('TCP Sender', 'DEFAULT_ENCODING'),
    });
    await mockEngine(page, {
        'GET /channels/encodings': { channel },
        'GET /server/charsets': charsets,
        'PUT /channels/encodings': 'true',
    });
    await page.goto('/channels/encodings/edit');
    await page.getByRole('tab', { name: 'Source', exact: true }).click();
    return page.locator('select[data-fkey="charsetEncoding"]:visible');
}

test('server encodings are shared across panels while saved aliases stay local', async ({ page }) => {
    let reads = 0;
    const encoding = await openReader(page, 'Cp437', () => {
        reads++;
        return { list: { string: ['IBM437', 'UTF-8', 'windows-1252'] } };
    });
    await expect(encoding.locator('option')).toHaveText(['Default', 'IBM437', 'UTF-8', 'windows-1252', 'Cp437']);
    await expect(encoding).toHaveValue('Cp437');
    await encoding.selectOption('IBM437');
    await page.getByRole('tab', { name: 'Destinations', exact: true }).click();
    await page.getByRole('cell', { name: 'TCP Sender', exact: true }).first().click();
    await expect(encoding.locator('option')).toHaveText(['Default', 'IBM437', 'UTF-8', 'windows-1252']);
    await expect(encoding).toHaveValue('DEFAULT_ENCODING');
    expect(reads).toBe(1);
    const saved = page.waitForRequest(r => r.method() === 'PUT' && new URL(r.url()).pathname === '/api/channels/encodings');
    await page.getByRole('button', { name: 'Save Changes', exact: true }).click();
    expect((await saved).postDataJSON().channel.sourceConnector.properties.charsetEncoding).toBe('IBM437');
});

test('a late charset response preserves edits made during loading', async ({ page }) => {
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    const encoding = await openReader(page, 'IBM437', async () => {
        await gate;
        return { list: ['IBM437', 'UTF-8', 'windows-1252'] };
    });
    await expect(encoding).toHaveValue('IBM437');
    await encoding.selectOption('UTF-8');
    release();
    await expect(encoding.locator('option')).toHaveText(['Default', 'IBM437', 'UTF-8', 'windows-1252']);
    await expect(encoding).toHaveValue('UTF-8');
});

test('a failed request keeps the stored encoding and allows retry on remount', async ({ page }) => {
    let reads = 0;
    const failed = page.waitForResponse(r => r.url().includes('/server/charsets') && r.status() === 500);
    const encoding = await openReader(page, 'IBM437', () =>
        ++reads === 1 ? { __status: 500 } : { list: ['IBM437', 'windows-1252'] });
    await failed;
    await expect(encoding).toHaveValue('IBM437');
    await expect(encoding.locator('option')).toHaveText(['Default', 'UTF-8', 'ISO-8859-1', 'US-ASCII', 'UTF-16', 'IBM437']);
    await page.getByRole('tab', { name: 'Summary', exact: true }).click();
    await page.getByRole('tab', { name: 'Source', exact: true }).click();
    await expect(encoding.locator('option')).toHaveText(['Default', 'IBM437', 'windows-1252']);
    await expect(encoding).toHaveValue('IBM437');
});
