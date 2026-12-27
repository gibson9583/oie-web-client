import type { Page, Request } from '@playwright/test';
import { test, expect } from './base.js';
import { mockEngine } from './mock.js';
import { CID, MESSAGE_ID, NAMES, removalFixtures } from './message-removal-fixtures.js';

async function setup(page: Page, options: { remove?: () => unknown; includeSource?: boolean } = {}) {
    const state = removalFixtures<Request>(options);
    await mockEngine(page, state.fixtures);
    await page.goto(`/messages/${CID}`);
    await expect(page.getByRole('cell', { name: MESSAGE_ID, exact: true })).toBeVisible();
    return state;
}

const confirmation = (page: Page) => page.getByRole('dialog', { name: 'Remove message', exact: true });

async function openRemoval(page: Page) {
    await page.getByRole('cell', { name: NAMES[7], exact: true }).click({ button: 'right' });
    await page.getByRole('menu').getByRole('menuitem', { name: 'Remove Message', exact: true }).click();
}

function expectTarget(request: Request, metaDataId: number) {
    const url = new URL(request.url());
    expect(url.pathname).toBe(`/api/channels/${CID}/messages/${MESSAGE_ID}`);
    expect(url.searchParams.getAll('metaDataId')).toEqual([String(metaDataId)]);
    expect([...url.searchParams.keys()]).toEqual(['metaDataId']);
}

test('menu keeps a destination-only parent inactive while its child remains removable', async ({ page }) => {
    const state = await setup(page, { includeSource: false });
    const parent = page.getByRole('cell', { name: MESSAGE_ID, exact: true });
    await parent.click({ button: 'right' });
    const menu = page.getByRole('menu');
    await expect(menu).toBeVisible();
    await expect(menu.getByRole('menuitem', { name: 'Remove Message', exact: true })).toHaveCount(0);
    await page.keyboard.press('Escape');
    await expect(confirmation(page)).toHaveCount(0);
    expect(state.deletes).toHaveLength(0);
    expect(state.searches()).toBe(1);

    await openRemoval(page);
    await expect(confirmation(page)).toContainText('Archive');
    await confirmation(page).getByRole('button', { name: 'Remove', exact: true }).click();
    await expect.poll(() => state.deletes.length).toBe(1);
    expectTarget(state.deletes[0], 7);
    await expect.poll(state.searches).toBe(2);
});

test('a failed destination removal retains its scope when retried', async ({ page }) => {
    let attempts = 0;
    const state = await setup(page, { remove: () => ++attempts === 1
        ? { __status: 403, body: { error: 'Permission revoked' } } : '' });
    await openRemoval(page);
    await confirmation(page).getByRole('button', { name: 'Remove', exact: true }).click();
    const error = page.getByRole('dialog', { name: 'Error', exact: true });
    await expect(error).toContainText('Remove failed:');
    await expect.poll(state.searches).toBe(2);
    expectTarget(state.deletes[0], 7);
    await error.getByRole('button', { name: 'Close', exact: true }).last().click();

    await openRemoval(page);
    await confirmation(page).getByRole('button', { name: 'Remove', exact: true }).click();
    await expect.poll(() => state.deletes.length).toBe(2);
    expectTarget(state.deletes[1], 7);
    await expect.poll(state.searches).toBe(3);
});
