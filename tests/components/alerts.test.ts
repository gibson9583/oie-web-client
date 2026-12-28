// @vitest-environment jsdom
import { expect, test } from 'vitest';
import { screen, within } from '@testing-library/react';
import type { EngineRequest } from '../engine.js';
import { mountApp } from './app.jsx';
import { press } from './editor-controls.js';
import { action, button, choose, dialog, fill, path, show } from './admin-actions.js';
import { chooseFile } from './import-file.js';

test('Alerts lists alerts and gates task actions on selection/status', async () => {
    await mountApp('/');
    await show('Demo Started');
    await action('Alerts');
    await show('Error Alert');
    const disabled = await show('Deploy Alert');
    expect(path()).toBe('/alerts');
    await button('New Alert');
    expect(screen.queryByRole('button', { name: 'Edit Alert' })).toBeNull();
    await press(disabled);
    for (const name of ['Edit Alert', 'Delete Alert', 'Enable Alert']) await button(name);
    expect(screen.queryByRole('button', { name: 'Disable Alert' })).toBeNull();
});

test('an empty alert list lands on the create/import empty state', async () => {
    await mountApp('/alerts', { fixtures: { 'GET /alerts': { list: '' } } });
    await show('No Alerts Configured');
    expect(screen.getAllByRole('button', { name: 'Import Alert' }).length).toBeGreaterThan(0);
    await action('Create Alert');
    await show('Classic editor');
});

async function importAlert(version: string, id: string, name: string, file: string) {
    const writes: string[] = [];
    await mountApp('/alerts', { fixtures: { 'POST /alerts': (request: EngineRequest) => {
        writes.push(String(request.postData()));
        return '';
    } } });
    await show('Error Alert');
    await chooseFile('Import Alert', `<alertModel version="${version}"><id>${id}</id><name>${name}</name><enabled>true</enabled></alertModel>`, file);
    return writes;
}

test('importing an alert with a duplicate name can create a renamed alert with a new id', async () => {
    const writes = await importAlert('4.6.0', 'foreign-id', 'Error Alert', 'duplicate-alert.xml');
    await choose('Import Alert', 'Create New');
    fill(within(await dialog('Import Alert')).getByRole('textbox'), 'Imported Error Alert');
    await choose('Import Alert', 'OK');
    expect(writes).toHaveLength(1);
    expect(writes[0]).toContain('<name>Imported Error Alert</name>');
    expect(writes[0]).not.toContain('foreign-id');
    expect(writes[0]).not.toContain('<id>al-1</id>');
});

test('alert import blocks an export from a newer server version', async () => {
    const writes = await importAlert('4.7.0', 'future-id', 'Future Alert', 'future-alert.xml');
    expect((await dialog('Information')).textContent).toContain('cannot be imported, because it originated from a newer version');
    expect(writes).toHaveLength(0);
    await choose('Information', 'OK');
    expect(writes).toHaveLength(0);
});

test('alert import can confirm and migrate an older export', async () => {
    const writes = await importAlert('4.4.0', 'older-id', 'Older Alert', 'older-alert.xml');
    expect((await dialog('Select an Option')).textContent).toContain('automatically convert the alert');
    await choose('Select an Option', 'Yes');
    expect(writes[0]).toContain('<id>older-id</id>');
});
