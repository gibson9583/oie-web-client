import { test, expect } from './base.js';
import { SAMPLE_USER } from './fixtures.js';
import { mockEngine } from './mock.js';
import { CASES, makeChannel } from './connector-fixtures.js';
import type { Page, Request } from '@playwright/test';

async function openReader(page: Page, encoding: string, charsets: () => unknown, overrides = {}) {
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
        ...overrides,
    });
    await page.goto('/channels/encodings/edit');
    await page.getByRole('tab', { name: 'Source', exact: true }).click();
    return page.locator('select[data-fkey="charsetEncoding"]:visible');
}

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

test('refreshing the account profile keeps the charset list for this login', async ({ page }) => {
    let reads = 0;
    let edited = false;
    const encoding = await openReader(page, 'IBM437', () => {
        reads++;
        return { list: ['IBM437', 'windows-1252'] };
    }, {
        'PUT /users/1': () => { edited = true; return ''; },
        'GET /users/current': () => ({ user: { ...SAMPLE_USER, firstName: edited ? 'Changed' : 'Original' } }),
    });
    await expect(encoding.locator('option')).toHaveText(['Default', 'IBM437', 'windows-1252']);
    await page.getByRole('tab', { name: 'Summary', exact: true }).click();
    await page.locator('button.user-chip').click();
    await page.getByRole('menuitem', { name: 'Edit Account', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: /Edit User/ });
    await dialog.locator('input[type=text]').nth(1).fill('Changed');
    await dialog.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(dialog).toBeHidden();
    await page.locator('button.user-chip').click();
    await expect(page.getByRole('menu')).toContainText('Changed');
    await page.keyboard.press('Escape');
    await page.getByRole('tab', { name: 'Source', exact: true }).click();
    await expect(encoding.locator('option')).toHaveText(['Default', 'IBM437', 'windows-1252']);
    expect(reads).toBe(1);
});

test('only HTTP Sender offers None after Default and round-trips NONE', async ({ page }) => {
    const connector = (transportName: string) => ({
        transportName, properties: CASES.find(c => c.name === transportName)!.properties(),
    });
    const channel = makeChannel('http-charset', {
        source: connector('HTTP Listener'),
        destination: connector('HTTP Sender'),
    });
    let savedCharset: string | undefined;
    await mockEngine(page, {
        'GET /channels/http-charset': () => ({ channel }),
        'GET /server/charsets': { list: ['IBM437', 'UTF-8'] },
        'PUT /channels/http-charset': (request: Request) => {
            const connectors = request.postDataJSON().channel.destinationConnectors.connector;
            savedCharset = (Array.isArray(connectors) ? connectors[0] : connectors).properties.charset;
            channel.destinationConnectors.connector[0].properties.charset = savedCharset;
            return 'true';
        },
    });
    const encoding = page.locator('select[data-fkey="charset"]:visible');
    const openSender = async () => {
        await page.getByRole('tab', { name: 'Destinations', exact: true }).click();
        await page.getByRole('cell', { name: 'HTTP Sender', exact: true }).first().click();
        await expect(encoding.locator('option')).toHaveText(['Default', 'None', 'IBM437', 'UTF-8']);
    };
    await page.goto('/channels/http-charset/edit');
    await page.getByRole('tab', { name: 'Source', exact: true }).click();
    await expect(encoding.locator('option')).toHaveText(['Default', 'IBM437', 'UTF-8']);
    await openSender();
    await encoding.selectOption({ label: 'None' });
    await page.getByRole('button', { name: 'Save Changes', exact: true }).click();
    await expect.poll(() => savedCharset).toBe('NONE');

    await page.reload();
    await openSender();
    await expect(encoding).toHaveValue('NONE');
    await page.locator('[data-fkey="dataTypeBinary"]').getByRole('radio', { name: 'Binary' }).check();
    await expect(encoding).toBeDisabled();
    await expect(encoding).toHaveValue('DEFAULT_ENCODING');
});
