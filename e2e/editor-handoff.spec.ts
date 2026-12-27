import { test, expect } from './base.js';
import { mockEngine } from './mock.js';
import { handoff } from './editor-handoff-fixture.js';

for (const kind of ['channels', 'alerts']) {
    test(`F10: ${kind} retains dirty protection after classic to wizard to classic`, async ({ page }) => {
        await mockEngine(page, handoff);
        await page.goto(`/${kind}/handoff/edit`);
        const name = page.locator('.view-body input[type="text"]').first();
        await name.fill('Unsaved handoff');
        await name.blur();
        await page.getByRole('button', { name: 'Open in Wizard', exact: true }).click();
        await expect(page).toHaveURL(new RegExp(`/${kind}/handoff/guided`));
        await expect(page.locator('.view-body input').first()).toHaveValue('Unsaved handoff');
        await page.getByRole('button', { name: 'Classic editor', exact: true }).click();
        await expect(page).toHaveURL(new RegExp(`/${kind}/handoff/edit`));
        await expect(page.getByRole('button', { name: 'Open in Wizard', exact: true })).toBeVisible();
        expect(await page.evaluate(() => {
            const event = new Event('beforeunload', { cancelable: true });
            window.dispatchEvent(event);
            return event.defaultPrevented;
        })).toBe(true);
        await page.getByRole('button', { name: 'Dashboard', exact: true }).click();
        await expect(page.getByRole('dialog').last()).toContainText(/unsaved|save|Save/);
        await page.getByRole('dialog').last().getByRole('button', { name: 'Cancel', exact: true }).click();
        await expect(page).not.toHaveURL(/\/dashboard$/);
    });
}
