// @vitest-environment jsdom
import { expect, test } from 'vitest';
import { waitFor, within } from '@testing-library/react';
import { headerFixture, key } from '../../e2e/http-request-header-size-fixtures.js';
import { mountApp } from './app.jsx';
import { click, dialog, fill } from './channel-import.js';
import { plugins, press, tab, visibleField } from './editor-controls.js';

const selector = `input[data-fkey="${key}"]`;

async function setup(version: string, value?: string) {
    const { id, state, fixtures } = headerFixture(version, value);
    const { store, platform } = await mountApp(`/channels/${id}/edit`, {
        fixtures, plugins: plugins('connector-vm', 'connector-http', 'httpauth'),
    });
    await tab('Source');
    const path = await visibleField('[data-fkey="contextPath"]');
    const defaults = platform.connectorPanel('HTTP Listener', 'SOURCE')!.defaults(version);
    return { store, defaults, path, state, writes: state.writes };
}

test('4.6 keeps the new setting out of the form, defaults and unrelated saves', async () => {
    const { store, defaults, path, writes } = await setup('4.6.0');
    expect(document.querySelector(selector)).toBeNull();
    expect(defaults).not.toHaveProperty(key);
    expect(store.getState('editingChannel').sourceConnector.properties).not.toHaveProperty(key);
    fill(path, '/edited');
    await click('Save Changes');
    await waitFor(() => expect(writes).toHaveLength(1));
    expect(writes[0].sourceConnector.properties).not.toHaveProperty(key);
});

for (const version of ['4.7.0', '4.7.0-SNAPSHOT', '4.10.0', '5.0.0']) {
    test(`${version} shows the legacy default without mutating the loaded channel`, async () => {
        const { store, defaults, path, writes } = await setup(version);
        const input = await visibleField(selector);
        expect(input.getAttribute('type')).toBe('text');
        expect(input.placeholder).toBe('8192');
        expect(store.getState('editingChannelDirty')).toBe(false);
        expect(store.getState('editingChannel').sourceConnector.properties).not.toHaveProperty(key);
        expect(defaults).toHaveProperty(key, '8192');
        fill(path, '/legacy');
        await click('Save Changes');
        await waitFor(() => expect(writes).toHaveLength(1));
        expect(writes[0].sourceConnector.properties).not.toHaveProperty(key);
    });
}

test('invalid explicit sizes cannot be saved and highlight the editable setting', async () => {
    const { writes } = await setup('4.7.0', '8192');
    for (const value of ['', '0', '-1', '1.5', '1e4', 'abc', '2147483648', ' 8192 ']) {
        fill(await visibleField(selector), value);
        await click('Save Changes');
        const warning = await dialog('Cannot Save Channel');
        expect(warning.textContent).toContain('Request Header Size');
        expect(document.querySelector(selector)!.classList.contains('cform-invalid')).toBe(true);
        await press(within(warning).getAllByRole('button', { name: 'Close' }).at(-1)!);
        expect(writes).toHaveLength(0);
    }
    fill(await visibleField(selector), '${ResolvedAtStart}');
    await click('Save Changes');
    await waitFor(() => expect(writes).toHaveLength(1));
});

test('a failed save retains the value and retry submits the latest edit', async () => {
    const { state, store, writes } = await setup('4.7.0', '8192');
    state.fail = true;
    fill(await visibleField(selector), '16384');
    await click('Save Changes');
    const error = await dialog('Error');
    expect(error.textContent).toContain('Temporary save failure');
    await press(within(error).getAllByRole('button', { name: 'Close' }).at(-1)!);
    expect((await visibleField(selector)).value).toBe('16384');
    expect(store.getState('editingChannelDirty')).toBe(true);
    state.fail = false;
    fill(await visibleField(selector), '${LatestLimit}');
    await click('Save Changes');
    await waitFor(() => expect(writes).toHaveLength(2));
    expect(writes[1].sourceConnector.properties[key]).toBe('${LatestLimit}');
});
