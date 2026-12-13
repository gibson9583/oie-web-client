import type { Page, Request } from '@playwright/test';
import { test, expect } from './base.js';
import { mockEngine } from './mock.js';
import { makeChannel } from './connector-fixtures.js';

async function setup(page: Page, surface: 'edit' | 'guided' | 'transformer/0', metadataDays = 30) {
    let channel: any = makeChannel('retention');
    channel.exportData = { metadata: { enabled: true, pruningSettings: { pruneMetaDataDays: metadataDays, pruneContentDays: 10 } } };
    const writes: Record<string, unknown>[] = [];
    await mockEngine(page, {
        'GET /channels/retention': () => ({ channel }),
        'PUT /channels/retention': (request: Request) => {
            channel = request.postDataJSON().channel;
            writes.push(channel.exportData.metadata.pruningSettings);
            return true;
        }
    });
    await page.goto(`/channels/retention/${surface}`);
    return writes;
}

const metadataAge = (page: Page) => page.getByRole('spinbutton', { name: 'Metadata pruning age (days)' });
const contentAge = (page: Page) => page.getByRole('spinbutton', { name: 'Content pruning age (days)' });
const save = (page: Page) => page.getByRole('button', { name: 'Save Changes', exact: true });
const options = (page: Page) => page.locator('.wiz-step', { hasText: 'Channel Options' });
const invalid = (page: Page) => page.getByRole('dialog', { name: 'Cannot Save Channel', exact: true });

test('classic retention edits keep a blank draft and reject ages that would remove content early', async ({ page }) => {
    const writes = await setup(page, 'edit');
    await metadataAge(page).fill('');
    await save(page).click();
    await expect(invalid(page)).toContainText('Metadata pruning age cannot be blank');
    expect(writes).toEqual([]);
    await invalid(page).getByRole('button', { name: 'OK', exact: true }).click();
    await expect(metadataAge(page)).toHaveValue('');

    await metadataAge(page).fill('2');
    await save(page).click();
    await expect(invalid(page)).toContainText('Content pruning age cannot be greater than metadata pruning age');
    expect(writes).toEqual([]);
    await invalid(page).getByRole('button', { name: 'OK', exact: true }).click();

    await page.getByRole('radio', { name: 'Prune when message metadata is removed' }).check();
    await expect(contentAge(page)).toBeDisabled();
    await expect(contentAge(page)).toHaveValue('10');
    await save(page).click();
    await expect.poll(() => writes.length).toBe(1);
    expect(writes[0].pruneMetaDataDays).toBe(2);
    expect(writes[0]).not.toHaveProperty('pruneContentDays');
});

test('a blank content age survives the classic-to-wizard handoff and is validated on guided Save', async ({ page }) => {
    const writes = await setup(page, 'edit');
    await contentAge(page).fill('');
    await page.getByRole('button', { name: 'Open in Wizard', exact: true }).click();
    await save(page).click();
    const warning = page.getByRole('dialog', { name: 'Warning', exact: true });
    await expect(warning).toContainText('Content pruning age cannot be blank');
    await warning.getByRole('button', { name: 'Close' }).last().click();
    await expect(contentAge(page)).toBeEnabled();
    await expect(contentAge(page)).toHaveValue('');
    expect(writes).toEqual([]);

    await contentAge(page).fill('31');
    await save(page).click();
    await expect(warning).toContainText('Content pruning age cannot be greater than metadata pruning age');
    await warning.getByRole('button', { name: 'Close' }).last().click();
    expect(writes).toEqual([]);
    await contentAge(page).fill('30');
    await options(page).click();
    await save(page).click();
    await expect.poll(() => writes.length).toBe(1);
    expect(writes[0]).toMatchObject({ pruneMetaDataDays: 30, pruneContentDays: 30 });
});

test('the transformer save path also checks channel pruning ages', async ({ page }) => {
    const writes = await setup(page, 'transformer/0', 2);
    await page.getByRole('button', { name: 'Add New Step', exact: true }).first().click();
    await page.getByRole('button', { name: 'Save Channel', exact: true }).click();
    await expect(invalid(page)).toContainText('Content pruning age cannot be greater than metadata pruning age');
    expect(writes).toEqual([]);
});
