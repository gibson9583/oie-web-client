import type { Locator, Page } from '@playwright/test';
import { expect } from './base.js';

// Every interaction after opening the app is sent to the active element.
// In particular, never locate a row and focus it to start a journey.
export async function command(page: Page, name: string) {
    await page.keyboard.press('Control+k');
    await expect(page.locator('.cmdk-field input')).toBeFocused();
    await page.keyboard.type(name);
    await expect(page.locator('.cmdk-opt[aria-selected="true"] .cmdk-label')).toHaveText(name.replace(/^\//, ''));
    await page.keyboard.press('Enter');
    await expect(page.locator('.cmdk')).toHaveCount(0);
}

export async function tabTo(page: Page, target: Locator, reverse = false) {
    await expect(target).toBeVisible();
    const option = page.context().browser()?.browserType().name() === 'webkit' && process.platform === 'darwin';
    const key = (reverse ? 'Shift+' : '') + (option ? 'Alt+Tab' : 'Tab');
    for (let i = 0; i < 60; i++) {
        if (await target.evaluate(el => el === document.activeElement)) break;
        await page.keyboard.press(key);
    }
    await expect(target).toBeFocused();
}
