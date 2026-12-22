import { test, expect } from './base.js';
import { mockEngine } from './mock.js';

test.beforeEach(async ({ page }) => {
    await mockEngine(page);
});

test('navigates to Channels and lists channels', async ({ page }) => {
    await page.goto('/');
    await page.getByRole('button', { name: 'Channels' }).click();

    await expect(page).toHaveURL(/\/channels/);
    await expect(page.getByText('Demo Started')).toBeVisible();
    await expect(page.getByText('Demo Stopped')).toBeVisible();
    // The Channels task pane offers New Channel.
    await expect(page.getByRole('button', { name: 'New Channel' })).toBeVisible();
});

test('column menu hides, persists, and restores a column', async ({ page }) => {
    await page.goto('/');
    await page.getByRole('button', { name: 'Channels' }).click();
    await expect(page).toHaveURL(/\/channels/);

    const description = () => page.getByRole('columnheader', { name: 'Description', exact: true });
    // Right-click any column header opens the show/hide-columns menu.
    const openColumnMenu = () => page.getByRole('columnheader', { name: 'Status', exact: true }).click({ button: 'right' });

    await expect(description()).toBeVisible();

    // Hide Description via the header menu → it disappears from the grid.
    await openColumnMenu();
    await page.getByRole('menu').getByRole('menuitem', { name: 'Description' }).click();
    await expect(description()).toHaveCount(0);

    // The choice persists to localStorage across a reload.
    await page.reload();
    await expect(page.getByRole('columnheader', { name: 'Status', exact: true })).toBeVisible();
    await expect(description()).toHaveCount(0);

    // Restore Default brings Description back.
    await openColumnMenu();
    await page.getByRole('menu').getByRole('menuitem', { name: 'Restore Default' }).click();
    await expect(description()).toBeVisible();

    // Name is pinned — it must never appear as a hideable toggle.
    await openColumnMenu();
    await expect(page.getByRole('menu').getByRole('menuitem', { name: 'Name', exact: true })).toHaveCount(0);
});

test('right-clicking the empty channel list opens a context menu with New Channel', async ({ page }) => {
    // Empty list: the background right-click menu must still reach New Channel
    // (previously the empty area had no context menu).
    await mockEngine(page, { 'GET /channels': { list: { channel: [] } } });
    await page.goto('/channels');

    await expect(page.getByText('No channels')).toBeVisible();
    await page.locator('.dt-empty').click({ button: 'right' });
    await expect(page.getByRole('menu').getByRole('menuitem', { name: 'New Channel', exact: true })).toBeVisible();
});

test('storage columns respect legacy layouts, visibility, sorting and filtering', async ({ page }) => {
    const channel = (name: string, messageStorageMode: string, ages: object, properties: object = {}) => ({
        id: name, name, properties: { messageStorageMode, ...properties },
        exportData: { metadata: { enabled: true, pruningSettings: { archiveEnabled: false, ...ages } } }
    });
    await mockEngine(page, {
        'GET /channelgroups': { list: { channelGroup: [] } },
        'GET /channels': { list: { channel: [
            channel('Alpha', 'DEVELOPMENT', {}),
            channel('Bravo', 'PRODUCTION', { pruneContentDays: 1, pruneMetaDataDays: 30, archiveEnabled: true, pruneErroredMessages: true },
                { encryptData: true, removeContentOnCompletion: true }),
            channel('Zulu', 'RAW', { pruneMetaDataDays: 7 }, { removeContentOnCompletion: true, removeOnlyFilteredOnCompletion: true }),
            channel('Delta', 'METADATA', { pruneContentDays: 2, pruneMetaDataDays: 0 }, { encryptData: true, removeContentOnCompletion: true }),
            channel('Echo', 'DISABLED', { pruneContentDays: 2, pruneMetaDataDays: 3, archiveEnabled: true }, { encryptData: true }),
            { id: 'missing', name: 'Missing', properties: { messageStorageMode: 'DEVELOPMENT' } }
        ] } }
    });
    await page.goto('/channels');
    const header = (name: string) => page.getByRole('columnheader', { name, exact: true });
    const toggle = async (name: string) => {
        await header('Status').click({ button: 'right' });
        await page.getByRole('menuitem', { name }).click();
    };
    const settings = ['Message Storage', 'Content Pruning', 'Metadata Pruning', 'Archive', 'Prune Errored',
        'Remove Content on Completion', 'Encrypt Content'];
    await expect(header('Status')).toBeVisible();
    for (const name of settings) await expect(header(name)).toHaveCount(0);
    await toggle('Description');
    await page.evaluate(() => {
        const key = Object.keys(localStorage).find(k => k.startsWith('webadmin-cols-channels'))!;
        localStorage.setItem(key, JSON.stringify({ hidden: ['description'] }));
    });
    await page.reload();
    await expect(header('Status')).toBeVisible();
    await expect(header('Description')).toHaveCount(0);
    await page.getByPlaceholder('Enter channel tag or name').fill('never');
    await expect(page.getByText('Alpha', { exact: true })).toHaveCount(0);
    await page.getByPlaceholder('Enter channel tag or name').clear();
    for (const name of settings) {
        await expect(header(name)).toHaveCount(0);
        await toggle(name);
    }
    await page.reload();
    for (const name of settings) await expect(header(name)).toBeVisible();
    const rows = page.locator('tbody tr[aria-level]:not(.group-row)');
    const row = (name: string) => rows.filter({ hasText: name });
    await expect(rows).toHaveCount(6);
    for (const [name, ...values] of [
        ['Alpha', 'Development', 'Never', 'Never', 'No', 'No', 'No', 'No'],
        ['Bravo', 'Production', '1 day', '30 days', 'Yes', 'Yes', 'Yes', 'Yes'],
        ['Zulu', 'Raw', '7 days', '7 days', 'No', 'No', 'Filtered only', 'No'],
        ['Delta', 'Metadata', 'N/A', '0 days', 'No', 'No', 'N/A', 'N/A'],
        ['Echo', 'Disabled', 'N/A', 'N/A', 'N/A', 'N/A', 'N/A', 'N/A'],
        ['Missing', 'Development', 'Never', 'Never', 'Yes', 'No', 'No', 'No']
    ]) {
        expect((await row(name).locator('td').allTextContents()).slice(-7)).toEqual(values);
    }
    await header('Metadata Pruning').click();
    await expect(rows.locator('td:nth-child(3)')).toHaveText(['Delta', 'Zulu', 'Bravo', 'Alpha', 'Missing', 'Echo']);
    await row('Delta').click();
    await row('Alpha').click({ modifiers: ['Shift'] });
    await expect(page.locator('tbody tr[aria-selected="true"]')).toHaveCount(4);
    await header('Metadata Pruning').click();
    await expect(rows.first()).toContainText('Alpha');
    const filter = page.getByPlaceholder('Filter by tag, name or visible settings');
    for (const [term, ...names] of [['never', 'Alpha', 'Missing'], ['PRODUCTION', 'Bravo'], ['7 days', 'Zulu'], ['filtered only', 'Zulu']]) {
        await filter.fill(term);
        await expect(rows).toHaveCount(names.length);
        for (const name of names) await expect(row(name)).toHaveCount(1);
    }
    await filter.fill('N/A');
    await expect(rows).toHaveCount(2);
    for (const name of ['Content Pruning', 'Remove Content on Completion', 'Encrypt Content']) await toggle(name);
    await expect(rows).toHaveCount(1);
    await expect(rows.first()).toContainText('Echo');
    await filter.clear();
    await toggle('Restore Default');
    for (const name of settings) await expect(header(name)).toHaveCount(0);
    await expect(header('Description')).toBeVisible();
});
