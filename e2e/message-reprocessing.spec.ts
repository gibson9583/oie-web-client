import type { Page } from '@playwright/test';
import { test, expect } from './base.js';
import { mockEngine } from './mock.js';
import { channelId, messageId, messagesPath, reprocessPath, entries, message, withRaw, status } from './message-reprocessing-fixtures.js';

async function browse(page: Page, deployment: unknown) {
    await mockEngine(page, {
        [`GET ${messagesPath}`]: { list: { message } },
        [`GET ${messagesPath}/${messageId}`]: withRaw(),
        [`GET /channels/${channelId}/connectorNames`]: { map: { entry: entries } },
        [`GET /channels/${channelId}/status`]: deployment,
        'POST /channels/_getSummary': { __status: 403 },
        [`POST ${reprocessPath}`]: '',
    });
    await page.goto(`/messages/${channelId}`);
}

async function reprocess(page: Page) {
    await page.getByRole('cell', { name: 'Failed Sender', exact: true }).click();
    await page.getByRole('button', { name: 'Reprocess Message', exact: true }).click();
    return page.getByRole('dialog', { name: 'Reprocessing Options' });
}

async function expectReplay(page: Page, ids: string[] | 'all', replace = false) {
    const request = page.waitForRequest(req =>
        req.method() === 'POST' && new URL(req.url()).pathname === `/api${reprocessPath}`);
    await page.getByRole('dialog', { name: 'Reprocessing Options' }).getByRole('button', { name: 'OK', exact: true }).click();
    const params = new URL((await request).url()).searchParams;
    expect(params.get('replace')).toBe(String(replace));
    expect(params.get('filterDestinations')).toBe(String(ids !== 'all'));
    expect(params.getAll('metaDataId')).toEqual(ids === 'all' ? [] : ids);
}

test('failed deployment lookup stops replay and a retry loads fresh destinations', async ({ page }) => {
    let reads = 0;
    await browse(page, () => ++reads === 1 ? { __status: 503 } : status());
    const dialog = await reprocess(page);
    const error = page.getByRole('dialog', { name: 'Error', exact: true });
    await expect(error).toContainText('Cannot reprocess');
    await expect(dialog).toHaveCount(0);
    await error.getByRole('button', { name: 'Close', exact: true }).last().click();
    await reprocess(page);
    await expectReplay(page, ['7']);
});
