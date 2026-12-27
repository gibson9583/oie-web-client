// @vitest-environment jsdom
import { expect, test } from 'vitest';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { fixtureDestinations } from '../../e2e/connector-fixtures.js';
import { databaseFixture, databases } from '../../e2e/database-driver-fixtures.js';
import { mountApp } from './app.jsx';
import { click, dialog, fill } from './channel-import.js';
import { plugins, press, tab, visibleField } from './editor-controls.js';

async function openDatabase(database: typeof databases[number], driver: string) {
    const { id, writes, fixtures } = databaseFixture(database, driver);
    const { platform } = await mountApp(`/channels/${id}/edit`, { fixtures, plugins: plugins('connector-vm', 'connector-database') });
    fill(await visibleField('.panel input[type=text]'), 'Driver validation edited');
    await tab(database.mode === 'SOURCE' ? 'Source' : 'Destinations');
    if (database.mode === 'DESTINATION') await press((await screen.findAllByRole('cell', { name: database.name }))[0]);
    await visibleField('[data-fkey="url"]');
    return { writes, platform };
}

async function blocked(writes: unknown[], action: string) {
    await click(action);
    const warning = await dialog(action === 'Validate Connector' ? 'Validation Errors' : 'Cannot Save Channel');
    const items = warning.querySelectorAll('li');
    expect(items).toHaveLength(1);
    expect(items[0].textContent).toContain('Driver is required');
    expect(document.querySelector('[data-fkey="driver"]')!.classList.contains('cform-invalid')).toBe(true);
    expect(document.querySelector('[data-fkey="url"]')!.classList.contains('cform-invalid')).toBe(false);
    expect(writes).toHaveLength(0);
    await click('OK', warning);
    await waitFor(() => expect(warning.isConnected).toBe(false));
}

for (const database of databases) {
    test(`${database.name}: SQL placeholder blocks Validate and Save before any PUT`, async () => {
        const { writes } = await openDatabase(database, 'Please Select One');
        for (const action of ['Validate Connector', 'Save Changes']) await blocked(writes, action);
    });

    test(`${database.name}: an unlisted real driver class round-trips unchanged`, async () => {
        const driver = 'org.example.CustomDriver';
        const { writes } = await openDatabase(database, driver);
        const select = await visibleField<HTMLSelectElement>('[data-fkey="driver"] select');
        expect(select.value).toBe(driver);
        await click('Save Changes');
        await waitFor(() => expect(writes).toHaveLength(1));
        const saved = database.mode === 'SOURCE' ? writes[0].sourceConnector : fixtureDestinations(writes[0])[0];
        expect(saved.properties.driver).toBe(driver);
    });

    test(`${database.name}: switching SQL to JavaScript keeps Driver required while removing the URL requirement`, async () => {
        const { writes } = await openDatabase(database, 'Please Select One');
        await blocked(writes, 'Validate Connector');
        const yes = within(await visibleField('[data-fkey="useScript"]')).getByRole('radio', { name: 'Yes' });
        await press(yes);
        expect((yes as HTMLInputElement).checked).toBe(true);
        const url = await visibleField('[data-fkey="url"]');
        fill(url, '');
        fireEvent.blur(url);
        for (const action of ['Validate Connector', 'Save Changes']) await blocked(writes, action);
    });
}

test('SQL and script modes validate drivers consistently for both boolean wire shapes', async () => {
    const { platform } = await openDatabase(databases[0], 'org.example.Driver');
    let checked = 0;
    for (const { name, mode, sql } of databases) {
        const def = platform.connectorPanel(name, mode)!;
        for (const useScript of [false, 'false', true, 'true']) {
            for (const driver of [undefined, null, '', '  ', 'Please Select One', 'org.postgresql.Driver', 'org.example.CustomDriver']) {
                const script = useScript === true || useScript === 'true';
                const properties = { ...def.defaults('4.6.0'), driver, useScript, url: script ? '' : 'jdbc:test', [sql]: 'SELECT 1' };
                const errors = def.validate!(properties).map((error: { key: string }) => error.key);
                expect(errors, JSON.stringify({ name, useScript, driver })).toEqual(driver?.startsWith('org.') ? [] : ['driver']);
                checked++;
            }
        }
    }
    expect(checked).toBe(56);
});
