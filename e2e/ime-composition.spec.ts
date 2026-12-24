import { test, expect } from './base.js';
import { mockEngine } from './mock.js';
import { command, tabTo } from './keyboard-helpers.js';

// Chromium's browser protocol can start a real pre-edit session. Playwright's
// keyboard.type on its own only sends already committed characters.
test('an IME pre-edit keeps the palette chord inside the active field', async ({ page }) => {
    await mockEngine(page);
    await page.goto('/');
    await expect(page.getByText('Demo Started', { exact: true }).first()).toBeVisible();
    await command(page, '/Channels');
    const input = page.locator('#channels-filter');
    await tabTo(page, input);
    const cdp = await page.context().newCDPSession(page);
    try {
        await cdp.send('Input.imeSetComposition', { text: 'あ', selectionStart: 1, selectionEnd: 1 });
        await expect(input).toHaveValue('あ');
        await page.keyboard.press('Control+k');
        await expect(input).toBeFocused();
        await expect(page.locator('.cmdk')).toHaveCount(0);
        await cdp.send('Input.insertText', { text: 'あ' });
        await expect(input).toHaveValue('あ');
        await page.keyboard.press('Control+k');
        await expect(page.locator('.cmdk-field input')).toBeFocused();
    } finally {
        await cdp.detach();
    }
});
