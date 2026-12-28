// @vitest-environment jsdom
import { expect, test } from 'vitest';
import { screen, within } from '@testing-library/react';
import { mountApp } from './app.jsx';
import { press } from './editor-controls.js';
import { action, button, bundled, path, show } from './admin-actions.js';
import { FIXTURES } from '../../e2e/extensions-view-fixtures.js';

async function cell(panel: string, name: string) {
    const host = (await screen.findByText(panel)).closest<HTMLElement>('.panel')!;
    return within(host).findByRole('cell', { name });
}
const missing = (name: string) => expect(screen.queryByRole('button', { name })).toBeNull();

test('Extensions lists connectors and plugins and gates the task pane on selection', async () => {
    await mountApp('/', { fixtures: FIXTURES, plugins: bundled });
    await show('Demo Started');
    await action('Extensions');
    const file = await cell('Connectors', 'File Reader');
    await cell('Plugins', 'Data Pruner');
    expect(path()).toBe('/extensions');
    await button('Refresh');
    await button('Install Extension');
    for (const name of ['Properties', 'Uninstall', 'Enable']) missing(name);
    await press(file);
    for (const name of ['Enable', 'Properties', 'Uninstall']) await button(name);
    missing('Disable');
});

test('Extensions shows Disable for an enabled extension and the two grids share one selection', async () => {
    await mountApp('/extensions', { fixtures: FIXTURES, plugins: bundled });
    await press(await cell('Plugins', 'Data Pruner'));
    await button('Disable');
    missing('Enable');
    await press(await cell('Connectors', 'File Reader'));
    await button('Enable');
    missing('Disable');
});

test('Extensions Properties opens a modal for the selected extension', async () => {
    await mountApp('/extensions', { fixtures: FIXTURES, plugins: bundled });
    await press(await cell('Connectors', 'File Reader'));
    await action('Properties');
    await show('File Reader — Properties');
    await show('pollInterval');
    expect(within(document.querySelector<HTMLElement>('.modal-foot')!).getByRole('button', { name: 'Close' })).toBeTruthy();
});
