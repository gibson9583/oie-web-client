import type { Page, Request } from '@playwright/test';
import { test, expect } from './base.js';
import { mockEngine } from './mock.js';
import { makeChannel } from './connector-fixtures.js';

const lossWarning = (page: Page) => page.getByRole('dialog', { name: 'Custom Metadata Data Loss', exact: true });
const save = (page: Page) => page.getByRole('button', { name: 'Save Changes', exact: true });

async function revert(page: Page) {
    await page.getByRole('button', { name: 'Revert', exact: true }).click();
    await page.getByRole('dialog', { name: 'Revert Custom Metadata', exact: true })
        .getByRole('button', { name: 'Revert', exact: true }).click();
}

test('custom metadata warnings survive a classic-to-guided handoff, cancellation and a failed save', async ({ page }) => {
    let channel = makeChannel('metadata');
    let writes = 0;
    await mockEngine(page, {
        'GET /channels/metadata': () => ({ channel }),
        'PUT /channels/metadata': (request: Request) => {
            if (++writes === 1) return { __status: 503, body: { error: 'Save unavailable' } };
            channel = request.postDataJSON().channel;
            return true;
        },
    });
    await page.goto('/channels/metadata/edit');
    await page.locator('input[value=SOURCE]').fill('ROUTE');
    await page.getByRole('button', { name: 'Open in Wizard', exact: true }).click();

    await save(page).click();
    const warning = lossWarning(page);
    await expect(warning).toContainText('SOURCE (STRING, removed)');
    await warning.getByRole('button', { name: 'Cancel', exact: true }).click();
    expect(writes).toBe(0);

    await save(page).click();
    await warning.getByRole('button', { name: 'Save Anyway', exact: true }).click();
    const error = page.getByRole('dialog', { name: 'Error', exact: true });
    await expect(error).toContainText('Save unavailable');
    await error.getByRole('button', { name: 'Close', exact: true }).last().click();

    await page.getByRole('button', { name: 'Classic editor', exact: true }).click();
    await save(page).click();
    await expect(warning).toContainText('SOURCE (STRING, removed)');
    await warning.getByRole('button', { name: 'Save Anyway', exact: true }).click();
    await expect.poll(() => writes).toBe(2);
    await expect(save(page)).toBeHidden();

    await page.locator('input[value=ROUTE]').fill('UNSAVED');
    await page.getByRole('tab', { name: 'Source', exact: true }).click();
    await page.getByRole('tab', { name: 'Summary', exact: true }).click();
    await revert(page);
    await expect(page.locator('input[value=ROUTE]')).toBeVisible();
    await page.locator('input[value=mirth_source]').fill('new_mapping');
    await save(page).click();
    await expect.poll(() => writes).toBe(3);
    await expect(warning).toHaveCount(0);
});

test('custom metadata warns for removed and retyped columns but Revert restores the saved schema', async ({ page }) => {
    const channel = makeChannel('metadata');
    channel.properties.metaDataColumns.metaDataColumn.push({ name: 'ARCHIVE', type: 'STRING', mappingName: 'mirth_archive' });
    let writes = 0;
    await mockEngine(page, {
        'GET /channels/metadata': { channel },
        'PUT /channels/metadata': () => { writes++; return true; },
    });
    await page.goto('/channels/metadata/guided');
    await page.locator('.wiz-step', { hasText: 'Channel Options' }).click();
    const fields = page.locator('.panel').filter({ has: page.getByRole('button', { name: 'Add column', exact: true }) });
    await fields.getByRole('combobox').first().selectOption('NUMBER');
    await fields.locator('button.btn-danger').nth(1).click();
    await save(page).click();
    const warning = lossWarning(page);
    await expect(warning).toContainText('SOURCE (STRING → NUMBER)');
    await expect(warning).toContainText('ARCHIVE (STRING, removed)');
    await warning.getByRole('button', { name: 'Cancel', exact: true }).click();
    expect(writes).toBe(0);

    await page.getByRole('button', { name: 'Classic editor', exact: true }).click();
    await revert(page);
    await expect(page.locator('input[value=ARCHIVE]')).toBeVisible();
    await expect(page.locator('.panel').filter({ has: page.getByRole('button', { name: 'Revert', exact: true }) })
        .getByRole('combobox').first()).toHaveValue('STRING');
});

test('empty metadata stays empty across guided handoff, failed readback and Revert', async ({ page }) => {
    const channel = makeChannel('empty');
    channel.properties.metaDataColumns = null;
    let writes = 0;
    await mockEngine(page, {
        'GET /channels/empty': () => writes ? { __status: 503 } : { channel },
        'PUT /channels/empty': () => { writes++; return true; },
    });
    await page.goto('/channels/empty/guided');
    await page.locator('.wiz-step', { hasText: 'Channel Options' }).click();
    await expect(page.getByText(/No custom columns/)).toBeVisible();
    await page.getByRole('button', { name: 'Classic editor', exact: true }).click();
    const empty = page.getByText('No custom metadata columns', { exact: true });
    await expect(empty).toBeVisible();
    await page.locator('.view-body input').first().fill('Updated name');
    await save(page).click();
    await expect.poll(() => writes).toBe(1);
    await expect(save(page)).toBeHidden();
    const panel = page.locator('.panel').filter({ has: page.getByRole('button', { name: 'Revert', exact: true }) });
    await panel.getByRole('button', { name: 'Add', exact: true }).click();
    await expect(page.getByTitle('Remove column', { exact: true })).toBeVisible();
    await revert(page);
    await expect(empty).toBeVisible();
});

test('Revert restores the initial metadata columns and mappings on a new channel', async ({ page }) => {
    await mockEngine(page);
    await page.goto('/channels');
    await page.getByRole('button', { name: 'New Channel', exact: true }).first().click();
    await page.getByText('Classic editor', { exact: true }).click();
    await page.locator('input[value=SOURCE]').fill('UNSAVED');
    await page.locator('input[value=mirth_type]').fill('new_mapping');
    await page.getByRole('tab', { name: 'Source', exact: true }).click();
    await page.getByRole('tab', { name: 'Summary', exact: true }).click();

    await revert(page);
    await expect(page.locator('input[value=SOURCE]')).toBeVisible();
    await expect(page.locator('input[value=TYPE]')).toBeVisible();
    await expect(page.locator('input[value=mirth_type]')).toBeVisible();
});
