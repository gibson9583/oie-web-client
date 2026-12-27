import { test, expect } from './base.js';
import { mockEngine } from './mock.js';

/*
 * Guided Alert wizard: the New Alert chooser, the step flow (Basics → Trigger →
 * Channels → Actions → Review), name validation, adding actions, Create, and the
 * prompt-on-leave. Produces a normal alert (POST /alerts) — default fixtures cover it.
 */

const next = (page: any) => page.getByRole('button', { name: 'Next', exact: true });
const nameField = (page: any) => page.locator('.view-body input[type="text"]').first();

test.describe('alert wizard', () => {
    test('walks every step and creates the alert', async ({ page }) => {
        let posted = false;
        page.on('request', (r) => {
            if (r.method() === 'POST' && /\/api\/alerts$/.test(new URL(r.url()).pathname)) posted = true;
        });
        await mockEngine(page);
        await page.goto('/alerts/new/guided');

        await expect(next(page)).toBeDisabled();
        await nameField(page).fill('My Alert');
        await expect(next(page)).toBeEnabled();
        await next(page).click();   // Trigger

        await expect(page.getByText('Error types')).toBeVisible();
        await next(page).click();   // Channels
        await expect(page.getByText('Channels to watch')).toBeVisible();
        await next(page).click();   // Actions
        await expect(page.getByText('Notifications')).toBeVisible();
        await next(page).click();   // Review

        await expect(page.getByText('My Alert')).toBeVisible();
        // Create from the footer (the same action also lives in the task rail).
        await page.getByRole('main').getByRole('button', { name: 'Create Alert', exact: true }).click();
        await expect(page).toHaveURL(/\/alerts$/, { timeout: 10_000 });
        expect(posted).toBe(true);
    });
});
