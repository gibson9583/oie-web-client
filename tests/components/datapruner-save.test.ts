// @vitest-environment jsdom
import { onTestFinished, expect, test } from 'vitest';
import { fireEvent, screen, waitFor } from '@testing-library/react';
import type { EngineRequest } from '../engine.js';
import { mountApp } from './app.jsx';
import { tab } from './editor-controls.js';
import { action, button, bundled, choose, fill, gate, path, show, visible } from './admin-actions.js';

const properties = {
    enabled: 'true', pruningBlockSize: '1000', pruneEvents: 'false', maxEventAge: '30',
    archiveEnabled: 'true', archiverBlockSize: '1000', includeAttachments: '<boolean>false</boolean>',
    pollingProperties: '<pollConnectorProperties><pollingType>INTERVAL</pollingType><pollingFrequency>3600000</pollingFrequency><unknownSchedule>preserved</unknownSchedule></pollConnectorProperties>',
    archiverOptions: '<messageWriterOptions><rootFolder>/original</rootFolder><filePattern>message.xml</filePattern><unknownArchiver>preserved</unknownArchiver></messageWriterOptions>',
    unknownProperty: 'preserved verbatim',
};
const dirty = () => !window.dispatchEvent(new Event('beforeunload', { cancelable: true }));
const field = (name: string) => screen.getByText(name).closest('.field')!.querySelector('input')!;

async function pendingSave(navigate = false, fail = false) {
    const pending = gate();
    onTestFinished(pending.release);
    const writes: EngineRequest[] = [];
    let expired = false;
    const { platform, expire } = await mountApp('/', { plugins: bundled, fixtures: {
        'GET /extensions/Data%20Pruner/properties': {
            properties: { property: Object.entries(properties).map(([name, value]) => ({ '@name': name, $: value })) },
        },
        'GET /extensions/datapruner/status': {},
        'GET /server/settings': () => expired ? { __status: 401 } : { serverSettings: { serverName: 'Original server' } },
        'PUT /extensions/Data%20Pruner/properties': async (request: EngineRequest) => {
            writes.push(request);
            await pending.promise;
            return fail ? { __status: 503, body: 'Synthetic Data Pruner failure' } : '';
        },
    } });
    await show('Demo Started');
    expect(platform.settingsPanels().filter(panel => panel.label === 'Data Pruner')).toHaveLength(1);
    await action('Settings');
    await tab('Data Pruner');
    const size = () => field('Block Size');
    await waitFor(() => expect(size().value).toBe('1000'));
    fill(size(), '2000');
    if (navigate) {
        await action('Dashboard');
        await choose('Unsaved Changes', 'Save Changes');
    } else await action('Save');
    await waitFor(() => expect(writes).toHaveLength(1));
    const body = writes[0].postDataJSON();
    expect((body.properties || body).property).toContainEqual({ '@name': 'pruningBlockSize', $: '2000' });
    return { size, finish: pending.finish, expire: () => { expired = true; return expire('/server/settings'); } };
}

test('Data Pruner becomes clean when pending edits return to the submitted values', async () => {
    const { size, finish } = await pendingSave();
    fill(size(), '3000');
    fill(size(), '2000');
    await finish();
    expect((await button('Save')).disabled).toBe(false);
    await waitFor(() => expect(dirty()).toBe(false));
    fill(size(), '1000');
    await waitFor(() => expect(dirty()).toBe(true));
});

test('Data Pruner Save Changes refuses navigation when newer edits still need saving', async () => {
    const { size, finish } = await pendingSave(true);
    fill(size(), '3000');
    await finish();
    expect((await button('Save')).disabled).toBe(false);
    expect(path()).toBe('/settings');
    expect(size().value).toBe('3000');
    expect(dirty()).toBe(true);
});

test('Data Pruner completion after discarding its panel cannot clear another settings draft', async () => {
    const { finish } = await pendingSave();
    fireEvent.mouseDown(visible(await screen.findByRole('tab', { name: 'Server' })), { button: 0 });
    await choose('Unsaved Changes', "Don't Save");
    await waitFor(() => expect(field('Server name').value).toBe('Original server'));
    fill(field('Server name'), 'New server draft');
    await finish();
    expect(dirty()).toBe(true);
    expect(field('Server name').value).toBe('New server draft');
    expect(screen.queryByText(/Data Pruner settings saved/, { selector: '.toast-msg' })).toBeNull();
});

for (const fail of [false, true]) {
    test(`Data Pruner pending ${fail ? 'failed' : 'successful'} completion stays silent after session expiry ends the view`, async () => {
        const { finish, expire } = await pendingSave(false, fail);
        await expire();
        await finish();
        expect(screen.queryByRole('dialog', { name: 'Error' })).toBeNull();
        visible(await button('Sign in'));
        expect(path()).toBe('/');
    });
}
