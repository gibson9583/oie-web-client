import { test, expect } from './base.js';
import { mockEngine } from './mock.js';
import { fixtureDestinations } from './connector-fixtures.js';
import { databaseFixture, databases } from './database-driver-fixtures.js';

async function openDatabase(page: any, database: typeof databases[number], driver: string, overrides: Record<string, unknown> = {}) {
    const { id, writes, fixtures } = databaseFixture(database, driver, overrides);
    await mockEngine(page, fixtures);
    await page.goto(`/channels/${id}/edit`);
    // Make Save actionable before returning to the active connector panel.
    await page.locator('.panel input[type=text]').first().fill('Driver validation edited');
    await page.getByRole('tab', { name: database.mode === 'SOURCE' ? 'Source' : 'Destinations', exact: true }).click();
    if (database.mode === 'DESTINATION') await page.getByRole('cell', { name: database.name, exact: true }).first().click();
    await expect(page.locator('[data-fkey="url"]')).toBeVisible();
    return { writes, id };
}

async function expectDriverBlocked(page: any, writes: any[], action: string) {
    await page.getByRole('button', { name: action, exact: true }).click();
    const dialog = page.getByRole('dialog', {
        name: action === 'Validate Connector' ? 'Validation Errors' : 'Cannot Save Channel', exact: true,
    });
    await expect(dialog).toBeVisible();
    await expect(dialog.locator('li')).toHaveCount(1);
    await expect(dialog.locator('li')).toContainText('Driver is required');
    await expect(page.locator('[data-fkey="driver"]')).toHaveClass(/cform-invalid/);
    await expect(page.locator('[data-fkey="url"]')).not.toHaveClass(/cform-invalid/);
    expect(writes).toHaveLength(0);
    await dialog.getByRole('button', { name: 'OK', exact: true }).click();
    await expect(dialog).toHaveCount(0);
}

for (const database of databases) {
    for (const missingDriver of ['Please Select One', '']) {
        test(`${database.name}: JavaScript mode with ${missingDriver || 'empty'} Driver requires a selection, permits blank URL, and clears the corrected marker`, async ({ page }) => {
            const script = database.mode === 'SOURCE' ? 'return [];' : 'return true;';
            const { writes } = await openDatabase(page, database, missingDriver, {
                useScript: true, url: '', [database.sql]: script,
            });
            await expect(page.locator('[data-fkey="useScript"]').getByRole('radio', { name: 'Yes', exact: true })).toBeChecked();
            await expect(page.locator('[data-fkey="url"]')).toHaveValue('');
            for (const action of ['Validate Connector', 'Save Changes']) {
                await expectDriverBlocked(page, writes, action);
            }

            const field = page.locator('[data-fkey="driver"]');
            const select = field.locator('select');
            await select.focus();
            await expect(field).toHaveClass(/cform-invalid/);
            await expect(select.locator('option[value="org.postgresql.Driver"]')).toHaveCount(1);
            await select.selectOption({ label: 'PostgreSQL' });
            await page.getByRole('button', { name: 'Validate Connector', exact: true }).click();
            await expect(page.getByText('Connector configuration is valid', { exact: true })).toBeVisible();
            await expect(field).not.toHaveClass(/cform-invalid/);
            await expect(page.locator('.cform-invalid[data-fkey]')).toHaveCount(0);
            await expect(page.locator('[data-fkey="url"]')).toHaveValue('');
            expect(writes).toHaveLength(0);

            await page.getByRole('button', { name: 'Save Changes', exact: true }).click();
            await expect.poll(() => writes.length).toBe(1);
            const saved = database.mode === 'SOURCE' ? writes[0].sourceConnector : fixtureDestinations(writes[0])[0];
            expect(saved.properties.driver).toBe('org.postgresql.Driver');
            expect(saved.properties.url).toBe('');
            expect(saved.properties.useScript).toBe(true);
            expect(saved.properties[database.sql]).toBe(script);
        });
    }
}
