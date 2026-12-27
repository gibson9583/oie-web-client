import type { Page } from '@playwright/test';
import { test, expect } from './base.js';
import { mockEngine } from './mock.js';
import { channelId, messageId, messagesPath, reprocessPath, entries, message, withRaw, status } from './message-reprocessing-fixtures.js';

async function browse(page: Page, saved = entries, deployment: unknown = status(), summary: unknown = { __status: 403 }, detail: unknown = withRaw()) {
    let writes = 0;
    await mockEngine(page, {
        [`GET ${messagesPath}`]: { list: { message } },
        [`GET ${messagesPath}/${messageId}`]: detail,
        [`GET /channels/${channelId}/connectorNames`]: { map: { entry: saved } },
        [`GET /channels/${channelId}/status`]: deployment,
        'POST /channels/_getSummary': summary,
        [`POST ${reprocessPath}`]: () => { writes++; return ''; },
    });
    await page.goto(`/messages/${channelId}`);
    return () => writes;
}

async function reprocess(page: Page, action = 'destination task') {
    const cell = page.getByRole('cell', { name: action === 'source task' ? messageId : 'Failed Sender', exact: true });
    if (action === 'destination row menu') {
        await cell.click({ button: 'right' });
        await page.getByRole('menuitem', { name: 'Reprocess Message', exact: true }).click();
    } else {
        await cell.click();
        await page.getByRole('button', { name: 'Reprocess Message', exact: true }).click();
    }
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

test('reprocessing uses deployed destinations through the destination row menu after a saved deletion', async ({ page }) => {
    await browse(page, entries.filter(row => row.int !== 2));
    const dialog = await reprocess(page, 'destination row menu');
    await expect(dialog.getByRole('row', { name: 'Failed Sender' }).getByRole('checkbox')).toBeChecked();
    await expect(dialog.getByRole('row', { name: 'Succeeded Sender' }).getByRole('checkbox')).not.toBeChecked();
    await expectReplay(page, ['7']);
});

test('failed deployment lookup stops replay and a retry loads fresh destinations', async ({ page }) => {
    let reads = 0;
    await browse(page, entries, () => ++reads === 1 ? { __status: 503 } : status());
    const dialog = await reprocess(page);
    const error = page.getByRole('dialog', { name: 'Error', exact: true });
    await expect(error).toContainText('Cannot reprocess');
    await expect(dialog).toHaveCount(0);
    await error.getByRole('button', { name: 'Close', exact: true }).last().click();
    await reprocess(page);
    await expectReplay(page, ['7']);
});

test('a failed detail load can be retried from the task pane without reselecting', async ({ page }) => {
    let reads = 0;
    const writes = await browse(page, entries, status(), undefined, () => ++reads === 1 ? { __status: 503 } : withRaw());
    await page.getByRole('cell', { name: 'Failed Sender', exact: true }).click();
    const error = page.getByRole('dialog', { name: 'Error', exact: true });
    await expect(error).toContainText('Failed to load message content');
    await error.getByRole('button', { name: 'Close', exact: true }).last().click();
    await page.getByRole('button', { name: 'Reprocess Message', exact: true }).click();
    await expectReplay(page, ['7']);
    await expect.poll(writes).toBe(1);
    expect(reads).toBe(3);
});
