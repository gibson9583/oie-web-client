import { test, expect } from './base.js';
import { mockEngine } from './mock.js';

test.beforeEach(async ({ page }) => {
    await mockEngine(page);
});

// Adding actions: via the Add button AND via the right-click menu (Swing parity).
test('alert editor adds an action via the Add button and via right-click', async ({ page }) => {
    await page.goto('/');
    await page.getByRole('button', { name: 'Alerts', exact: true }).click();
    await page.getByRole('button', { name: 'New Alert' }).click();
    await page.getByText('Classic editor').click();
    await expect(page).toHaveURL(/\/alerts\/.*\/edit/);

    // Starts with no actions.
    await expect(page.getByText('No actions defined')).toBeVisible();

    // Scope to the Actions panel's table (the Channels tree is also a table.dt).
    const actionRows = page.locator('.panel')
        .filter({ has: page.locator('.panel-header', { hasText: 'Actions' }) })
        .locator('table.dt tbody tr');

    // Add via the Add button — the placeholder is replaced by an actions table.
    await page.getByRole('button', { name: 'Add', exact: true }).click();
    await expect(page.getByText('No actions defined')).toHaveCount(0);
    await expect(actionRows).toHaveCount(1);

    // Add a second action via the right-click menu.
    await actionRows.first().click({ button: 'right' });
    await page.getByRole('menu').getByText('Add Action').click();
    await expect(actionRows).toHaveCount(2);
});

// Saving redirects to the alerts list, which is a TanStack Query with a 30s
// staleTime whose cache OUTLIVES this view — so unless the save invalidates
// ['alerts'], the list repaints its pre-edit rows and only corrects itself
// whenever its 5s background poll next ticks. The assertion window below is
// deliberately shorter than that poll, so only invalidation can satisfy it.
test('saving an alert leaves the list showing the new name, not the pre-edit one', async ({ page }) => {
    const AL = 'al-1';
    // One mutable server-side copy: the PUT updates it, and both the list and the
    // single-alert GET are served from it (the latter also feeds the conflict
    // baseline, which must match or the save prompts instead of writing).
    let stored = {
        '@version': '4.6.0', id: AL, name: 'Error Alert', enabled: true,
        trigger: {
            '@class': 'defaultTrigger',
            alertChannels: {
                newChannelSource: false, newChannelDestination: false,
                enabledChannels: null, disabledChannels: null, partialChannels: null,
            },
            errorEventTypes: { errorEventType: ['ANY'] },
            regex: '',
        },
        actionGroups: { alertActionGroup: [{ actions: null, subject: 's', template: 't' }] },
        properties: null,
    };
    await mockEngine(page, {
        'GET /alerts': () => ({ list: { alertModel: [
            { id: AL, name: stored.name, enabled: true },
            { id: 'al-2', name: 'Deploy Alert', enabled: false },
        ] } }),
        [`GET /alerts/${AL}`]: () => ({ alertModel: stored }),
        [`PUT /alerts/${AL}`]: (req: any) => {
            const body = JSON.parse(req.postData() || '{}');
            if (body.alertModel) stored = body.alertModel;
            return {};
        },
    });

    // Reach the editor from the list, so the list's query is mounted and cached
    // first — that cache is what goes stale.
    await page.goto('/alerts');
    await page.locator('tr', { hasText: 'Error Alert' }).first().click();
    await page.getByRole('button', { name: 'Edit Alert', exact: true }).click();

    const nameInput = page.locator('.view-body input[type=text]').first();
    await expect(nameInput).toHaveValue('Error Alert', { timeout: 15_000 });
    await nameInput.fill('Error Alert RENAMED');
    await page.getByRole('button', { name: 'Save Alert', exact: true }).click();

    await expect(page).toHaveURL(/\/alerts$/);
    // The cell, not the save toast (which quotes the same name).
    await expect(page.getByRole('cell', { name: 'Error Alert RENAMED' })).toBeVisible({ timeout: 2000 });
});
