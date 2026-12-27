import { test, expect } from './base.js';
import { mockEngine } from './mock.js';

/*
 * Top-right account menu (issue #8: the old chip was a logout-only control that
 * read as "go to profile", with "Sign out" visible only on hover). The chip now
 * opens an account menu whose items are always visible text — no hover needed.
 *
 * Located by role, not by class: this is a Radix DropdownMenu, which portals its
 * own surface — as every menu in the app now does.
 */

test.beforeEach(async ({ page }) => {
    await mockEngine(page);
});

test('account chip opens a menu with the signed-in header and all items visible', async ({ page }) => {
    await page.goto('/');

    // The chip shows who is signed in; the caret signals it opens a menu.
    const chip = page.locator('button.user-chip');
    await expect(chip).toContainText('admin');

    await chip.click();
    const menu = page.getByRole('menu');
    await expect(menu).toBeVisible();

    // Non-interactive "signed in as" header.
    await expect(menu.locator('.ctx-head-name')).toHaveText('admin');
    await expect(menu.locator('.ctx-head-sub')).toHaveText('Admin User');

    // Every action is real, always-visible text — not a hover-only tooltip. The
    // items are menuitems, not buttons: the menu carries role="menu", so an
    // explicit menuitem role on each child is what a screen reader is owed.
    for (const label of ['Edit Account', 'Change Password', 'Settings', 'Sign out']) {
        await expect(menu.getByRole('menuitem', { name: label })).toBeVisible();
    }
});
