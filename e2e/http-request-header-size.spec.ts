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
