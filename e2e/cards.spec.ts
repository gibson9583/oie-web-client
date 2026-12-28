import { test, expect } from './base.js';
import { mockEngine } from './mock.js';

/*
 * Card view — the modern card view of the Dashboard. It's one of the Dashboard's
 * two interchangeable looks (the other is the classic table); there's a single
 * "Dashboard" nav item and a remembered `dashboardView` preference. Tests reach
 * the cards via the "Card view" toggle in the Dashboard Tasks rail. Uses the same
 * channel-status data as the classic table (GET /channels/statuses).
 */

// Land on the Dashboard and switch to the card view.
async function openCards(page: any) {
    await page.goto('/dashboard');
    await page.getByRole('button', { name: 'Card view' }).click();
    await expect(page.getByPlaceholder('Filter channels & tags…')).toBeVisible();
}

test.describe('card view', () => {
    test('double-clicking a card opens the message browser', async ({ page }) => {
        await mockEngine(page);
        await openCards(page);
        await page.getByText('Demo Started').dblclick();
        await expect(page).toHaveURL(/\/messages\/c-started/);
    });

    test('remembers the group-by choice across reloads', async ({ page }) => {
        await mockEngine(page);
        await openCards(page);
        await page.locator('select').first().selectOption('state');
        await page.reload();
        // The view preference persists too, so we land back on the cards.
        await expect(page.locator('select').first()).toHaveValue('state');
    });

    test('multi-selects cards and shows gated tasks in the Dashboard Tasks rail', async ({ page }) => {
        await mockEngine(page);
        await openCards(page);
        // Selecting a started + a stopped channel surfaces both Start and Stop tasks.
        await page.getByText('Demo Started').click();
        await page.getByText('Demo Stopped').click({ modifiers: ['ControlOrMeta'] });
        const rail = page.locator('.taskbar');
        await expect(rail.getByText('Stop', { exact: true })).toBeVisible();
        await expect(rail.getByText('Start', { exact: true })).toBeVisible();
    });

    test('right-clicking a card opens an actions menu', async ({ page }) => {
        await mockEngine(page);
        await openCards(page);
        await page.getByText('Demo Stopped').click({ button: 'right' });
        await expect(page.getByRole('menu')).toBeVisible();
        await expect(page.getByRole('menu').getByText('Start')).toBeVisible();
    });

});
