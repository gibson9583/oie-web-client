import type { Page } from '@playwright/test';
import { test, expect } from './base.js';
import { mockEngine } from './mock.js';
import { CID, KEY, KEYS, COLUMNS, FIXTURES } from './metadata-search-fixtures.js';

async function openAdvanced(page: Page) {
    await page.getByRole('button', { name: 'Advanced…', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'Advanced Search Filter' });
    return { dialog, table: dialog.locator('table', { hasText: 'Metadata' }) };
}

async function savedKeys(page: Page) {
    return page.evaluate(key => JSON.parse(localStorage.getItem(key) || 'null'), KEY);
}

async function search(page: Page) {
    const response = page.waitForResponse(r => new URL(r.url()).pathname === `/api/channels/${CID}/messages`);
    await page.getByRole('button', { name: 'Search', exact: true }).click();
    return new URL((await response).url()).searchParams;
}

test('shares metadata discovery and permits retry (first: bootstrap, failure: true)', async ({ page }) => {
    let releaseMetadata!: () => void;
    const metadata = new Promise<void>(resolve => { releaseMetadata = resolve; });
    let calls = 0;
    let searches = 0;
    await page.addInitScript(({ key, keys }) => localStorage.setItem(key, JSON.stringify(keys)), { key: KEY, keys: KEYS });
    await mockEngine(page, {
        ...FIXTURES,
        [`GET /channels/${CID}/connectorNames`]: { map: { entry: [{ int: 0, string: 'Source' }] } },
        [`GET /channels/${CID}/metaDataColumns`]: async () => {
            const call = ++calls;
            if (call === 1) {
                await metadata;
                return { __status: 500, body: { error: 'metadata failure' } };
            }
            return COLUMNS;
        },
        [`GET /channels/${CID}/messages`]: () => {
            searches++;
            return { list: { message: [] } };
        },
    });
    try {
        await page.goto(`/messages/${CID}`);
        const button = page.getByRole('button', { name: 'Advanced…', exact: true });
        await expect.poll(() => calls).toBe(1);
        await page.getByRole('button', { name: 'Search', exact: true }).click();
        await expect.poll(() => calls).toBe(1);
        // A second explicit search supersedes the first, but still shares
        // metadata discovery with it and with the bootstrap effect.
        await page.getByRole('button', { name: 'Search', exact: true }).click();
        await expect(button).toBeDisabled();
        const bootstrapped = page.waitForResponse(r => new URL(r.url()).pathname === '/api/channels/idsAndNames');
        releaseMetadata();
        await (await bootstrapped).finished();
        const error = page.getByRole('dialog', { name: 'Error', exact: true });
        await expect(error).toHaveCount(1);
        await expect(error).toContainText('metadata failure');
        await error.getByRole('button', { name: 'Close', exact: true }).last().click();
        await expect(button).toBeDisabled();
        expect(calls).toBe(1);
        expect(searches).toBe(0);
        expect(await savedKeys(page)).toEqual(KEYS);
        await search(page);
        await expect.poll(() => searches).toBe(1);
        expect(calls).toBe(2);
        await expect(button).toBeEnabled();
        await expect(page.getByRole('dialog', { name: 'Error', exact: true })).toHaveCount(0);
        const { table } = await openAdvanced(page);
        await expect(table.locator('tbody tr')).toHaveCount(2);
        await expect(table.locator('select').first()).toHaveValue('ACCESSION_NUMBER');
        expect(await savedKeys(page)).toEqual(KEYS);
    } finally { releaseMetadata(); }
});
