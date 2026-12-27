import type { Page } from '@playwright/test';
import { test, expect } from './base.js';
import { mockEngine } from './mock.js';
import { headerFixture, key } from './http-request-header-size-fixtures.js';

const input = (page: Page) => page.locator(`input[data-fkey="${key}"]`);

async function setup(page: Page, version: string, value?: string) {
    const { id, state, fixtures } = headerFixture(version, value);
    await mockEngine(page, fixtures);
    await page.goto(`/channels/${id}/edit`);
    await page.getByRole('tab', { name: 'Source', exact: true }).click();
    await expect(page.locator('[data-fkey="contextPath"]')).toBeVisible();
    return state;
}

async function model(page: Page) {
    return page.evaluate(async () => {
        const store = await import(String('/core/store.js'));
        return { properties: store.getState('editingChannel').sourceConnector.properties, dirty: store.getState('editingChannelDirty') };
    });
}

test('4.7 preserves template expressions and numeric limits through save and reopen', async ({ page }) => {
    const state = await setup(page, '4.7.0', '${SavedLimit}');
    await expect(input(page)).toHaveValue('${SavedLimit}');
    for (const value of ['16384', '${HeaderLimit}', '+0008192', '2147483647']) {
        const before = state.writes.length;
        await input(page).fill(value);
        await expect(input(page)).toBeFocused();
        await page.getByRole('button', { name: 'Save Changes', exact: true }).click();
        await expect.poll(() => state.writes.length).toBe(before + 1);
        expect(state.writes.at(-1).sourceConnector.properties[key]).toBe(value);
        await page.reload();
        await page.getByRole('tab', { name: 'Source', exact: true }).click();
        await expect(input(page)).toHaveValue(value);
    }
});

test('a failed save retains the value and retry submits the latest edit', async ({ page }) => {
    const state = await setup(page, '4.7.0', '8192');
    state.fail = true;
    await input(page).fill('16384');
    await page.getByRole('button', { name: 'Save Changes', exact: true }).click();
    const dialog = page.getByRole('dialog').filter({ hasText: 'Temporary save failure' });
    await expect(dialog).toBeVisible();
    await dialog.getByRole('button', { name: 'Close', exact: true }).last().click();
    await expect(input(page)).toHaveValue('16384');
    expect((await model(page)).dirty).toBe(true);
    state.fail = false;
    await input(page).fill('${LatestLimit}');
    await page.getByRole('button', { name: 'Save Changes', exact: true }).click();
    await expect.poll(() => state.writes.length).toBe(2);
    expect(state.writes[1].sourceConnector.properties[key]).toBe('${LatestLimit}');
});
