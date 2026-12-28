import { test, expect } from './base.js';
import { mockEngine } from './mock.js';

test.beforeEach(async ({ page }) => {
    await mockEngine(page);
});

test('Events table columns are resizable + reorderable (like the dashboard)', async ({ page }) => {
    await page.goto('/events');
    const table = page.locator('.dt-wrap table.dt').first();
    // decorateColumns wired: fixed-layout table with a colgroup + resize grabbers,
    // draggable headers for reordering.
    await expect(table).toHaveClass(/dt-resizable/);
    await expect(table.locator('colgroup')).toHaveCount(1);
    await expect(table.locator('thead .col-resize').first()).toBeAttached();
    await expect(table.locator('thead th[draggable="true"]').first()).toBeAttached();
});
