import { test, expect } from './base.js';
import { mockEngine } from './mock.js';
import { FIXTURES } from './settings-view-fixtures.js';

test.beforeEach(async ({ page }) => {
    await mockEngine(page, FIXTURES);
});

test('custom background color saves via the single-key preference endpoint (issue #10)', async ({ page }) => {
    const puts: any[] = [];
    page.on('request', (r) => {
        if (r.method() === 'PUT') puts.push({ path: new URL(r.url()).pathname, body: r.postData() });
    });

    // Deep-link straight to the Administrator (user prefs) tab.
    await page.goto('/settings?tab=administrator');
    await expect(page.getByRole('tab', { name: 'Administrator', exact: true })).toHaveClass(/active/);

    // Switch the Background color override to Custom and pick a color.
    await page.locator('select', { hasText: 'Server Default' }).selectOption('custom');
    const picker = page.locator('input[type=color]');
    await expect(picker).toBeEnabled();
    await picker.fill('#ff8800');

    await page.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(page.locator('.toast-msg', { hasText: 'Preferences saved' })).toBeVisible();

    // Swing writes this one key: PUT /users/{id}/preferences/backgroundColor with a
    // text/plain <awt-color> body. The whole-map PUT /users/{id}/preferences
    // deserializes to a Java Properties server-side and 500s on that value.
    const single = puts.find((p) => /\/users\/1\/preferences\/backgroundColor$/.test(p.path));
    expect(single).toBeTruthy();
    expect(single.body).toContain('<awt-color>');
    expect(puts.some((p) => /\/users\/1\/preferences$/.test(p.path))).toBe(false);
});

// Regression: unsaved edits must prompt BOTH on switching settings tabs and on
// leaving the view — including plugin panels (Data Pruner), which participate
// through the same ctx.setSave/markDirty framework contract.
test('unsaved settings edits prompt on tab switch and on leaving the view', async ({ page }) => {
    await page.goto('/settings');
    const env = page.locator('.field', { hasText: 'Environment name' }).locator('input');
    await env.fill('Prod-Edited');

    // Switching tabs prompts; Cancel stays put with the edit intact.
    await page.getByRole('tab', { name: 'Tags', exact: true }).click();
    await expect(page.locator('.modal', { hasText: 'Unsaved Changes' })).toBeVisible();
    await page.getByRole('button', { name: 'Cancel', exact: true }).click();
    await expect(env).toHaveValue('Prod-Edited');

    // Leaving the settings view prompts too; Don't Save proceeds.
    await page.getByRole('button', { name: 'Channels', exact: true }).click();
    await expect(page.locator('.modal', { hasText: 'Unsaved Changes' })).toBeVisible();
    await page.getByRole('button', { name: "Don't Save", exact: true }).click();
    await expect(page).toHaveURL(/\/channels/);
});

test('the task-pane column collapse reaches the Settings pane (TasksPane forwards it)', async ({ page }) => {
    // Settings is the one view whose pane is wrapped (TasksPane hosts the legacy
    // taskbar DOM); the wrapper must forward ViewTasks' cloned collapse props to
    // its RailPane or this view alone loses the hide control.
    await mockEngine(page, FIXTURES);
    await page.goto('/settings');
    await page.waitForSelector('.view-tasks .taskbar');
    await page.locator('.view-tasks .tasks-collapse-btn').click();
    await expect(page.locator('.view-tasks .side-strip')).toBeVisible();
    await expect(page.locator('.view-tasks .taskbar')).toHaveCount(0);
    await page.locator('.view-tasks .side-strip').click();
    await expect(page.locator('.view-tasks .taskbar')).toBeVisible();
});
