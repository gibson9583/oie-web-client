import { test, expect } from './base.js';
import { mockEngine } from './mock.js';
import { rows } from './message-bulk-fixtures.js';

// Exercise overlapping submissions without stopping for confirmation.
test.beforeEach(async ({ page }) => {
    await page.addInitScript(() => localStorage.setItem('webadmin-prefs:e2e-server-1:1', JSON.stringify({ textSearchWarning: false })));
});

test('deleted-only and source-only connector filters retain their query scope and Reset clears it', async ({ page }) => {
    const queries: URLSearchParams[] = [];
    await mockEngine(page, {
        'GET /channels/c-started/connectorNames': { map: { entry: [{ int: 0, string: 'Source' }, { int: 7, string: 'Archive' }] } },
        'GET /channels/c-started/messages': (req: any) => {
            queries.push(new URL(req.url()).searchParams);
            return rows([120]);
        },
    });
    await page.goto('/messages/c-started');
    await expect(page.getByRole('cell', { name: '120', exact: true })).toBeVisible();
    const button = (name: string) => page.getByRole('button', { name, exact: true });
    const advanced = page.getByRole('dialog', { name: 'Advanced Search Filter' });

    const quick = page.getByRole('combobox', { name: 'Connector', exact: true });
    for (const connector of ['Deleted Connectors', 'Source']) {
        await button('Advanced…').click();
        await advanced.getByText('Deselect All', { exact: true }).click();
        await advanced.getByRole('row').filter({ hasText: connector }).getByRole('checkbox').check();
        await advanced.getByRole('button', { name: 'OK', exact: true }).click();
        await expect(quick.locator('option:checked')).toHaveText(connector === 'Source' ? 'Source (0)' : 'Advanced');
        await button('Search').click();
        await expect.poll(() => queries.length).toBe(connector === 'Deleted Connectors' ? 2 : 3);
        expect(queries.at(-1)?.getAll('includedMetaDataId')).toEqual(connector === 'Source' ? ['0'] : []);
        expect(queries.at(-1)?.getAll('excludedMetaDataId')).toEqual(connector === 'Deleted Connectors' ? ['0', '7'] : []);
        await expect(button('Search')).toHaveAttribute('aria-busy', 'false');
    }

    await button('Reset').click();
    await expect(quick).toHaveValue('');
    await button('Search').click();
    await expect.poll(() => queries.length).toBe(4);
    expect(queries.at(-1)?.has('includedMetaDataId')).toBe(false);
    expect(queries.at(-1)?.has('excludedMetaDataId')).toBe(false);
});
