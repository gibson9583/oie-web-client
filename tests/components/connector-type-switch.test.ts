// @vitest-environment jsdom
import { expect, test, vi } from 'vitest';
import { act, fireEvent, isInaccessible, screen, within } from '@testing-library/react';
import { CASES, fixtureDestinations, makeChannel } from '../../e2e/connector-fixtures.js';
import { mountApp } from './app.jsx';

type Mode = 'SOURCE' | 'DESTINATION';
const plugins = ['connector-vm', 'connector-http', 'connector-tcp', 'httpauth', 'mllpmode'].map(id => ({
    id, version: '1.0.0', entry: `/plugins/${id}/web/plugin.js`,
}));
const httpName = (mode: Mode) => mode === 'SOURCE' ? 'HTTP Listener' : 'HTTP Sender';
const vmName = (mode: Mode) => mode === 'SOURCE' ? 'Channel Reader' : 'Channel Writer';
const dialog = () => screen.queryByRole('dialog', { name: 'Change Connector Type' });
const field = (label: string) => screen.getByText(label).closest('.field')!.querySelector('select')!;
const connectorOf = (mode: Mode, channel: any) => mode === 'SOURCE' ? channel.sourceConnector : fixtureDestinations(channel)[0];

async function click(button: HTMLElement) {
    expect(button.matches(':disabled')).toBe(false);
    await act(async () => { fireEvent.click(button); });
}

async function choose(value: string) {
    await click(within(dialog()!).getByRole('button', { name: value }));
}

async function change(input: HTMLSelectElement | HTMLInputElement, value: string) {
    expect(isInaccessible(input)).toBe(false);
    expect(input.matches(':disabled, [readonly]')).toBe(false);
    if (input instanceof HTMLSelectElement) expect(Array.from(input.options, option => option.value)).toContain(value);
    await act(async () => { fireEvent.change(input, { target: { value } }); });
}

async function openPanel(mode: Mode, channel?: any, overrides = {}, wizard = false) {
    const path = wizard ? `/channels/${channel?.id ?? 'new'}/guided` : channel ? `/channels/${channel.id}/edit` : '/channels';
    const { store, platform } = await mountApp(path, {
        plugins, fixtures: { ...(channel ? { [`GET /channels/${channel.id}`]: { channel } } : {}), ...overrides },
    });
    const type = () => mode === 'SOURCE' ? field('Source Connector') : document.querySelector<HTMLSelectElement>('.dest-type-row > select')!;
    if (wizard) {
        await screen.findByRole('button', { name: 'Next' });
        if (!channel) await change(document.querySelector<HTMLInputElement>('.view-body input')!, 'Wizard connector switches');
        for (let i = 0; i < (mode === 'SOURCE' ? 3 : 4); i++) await click(screen.getByRole('button', { name: 'Next' }));
    } else {
        if (!channel) {
            await click((await screen.findAllByRole('button', { name: 'New Channel' }))[0]);
            await click(screen.getByText('Classic editor'));
        }
        const tab = await screen.findByRole('tab', { name: mode === 'SOURCE' ? 'Source' : 'Destinations' });
        fireEvent.mouseDown(tab, { button: 0 });
        await click(tab);
        expect(isInaccessible(type())).toBe(false);
    }
    const state = () => structuredClone({
        connector: connectorOf(mode, store.getState('editingChannel')),
        dirty: store.getState('editingChannelDirty'),
    });
    const pick = (name: string) => wizard ? click(screen.getByRole('button', { name })) : change(type(), name);
    return { store, platform, state, type, pick };
}

for (const mode of ['SOURCE', 'DESTINATION'] as const) {
    test(`${mode}: new channel switches repeatedly while at defaults without prompting`, async () => {
        const { pick, type, state } = await openPanel(mode);
        expect(type().value).toBe(vmName(mode));
        for (const name of [httpName(mode), mode === 'SOURCE' ? 'TCP Listener' : 'TCP Sender', vmName(mode)]) {
            await pick(name);
            expect(type().value).toBe(name);
            expect(dialog()).toBeNull();
            expect(state().connector.transportName).toBe(name);
        }
        expect(state().dirty).toBe(true);
    });

    test(`${mode}: reopened defaults switch without prompting despite filter/transformer changes`, async () => {
        const channel = makeChannel('saved-defaults');
        const connector = connectorOf(mode, channel);
        connector.name = 'Saved connector';
        connector.filter.elements = { 'com.mirth.connect.plugins.javascriptrule.JavaScriptRule': { script: 'return true;', enabled: true } };
        connector.transformer.outboundTemplate = '<keep/>';
        connector.properties['@version'] = '4.5.2';
        connector.properties.pluginProperties = { '@class': 'set' };
        const { pick, type, state } = await openPanel(mode, channel);
        const { properties: _oldProperties, transportName: _oldName, ...preserved } = state().connector;
        await pick(httpName(mode));
        expect(type().value).toBe(httpName(mode));
        expect(dialog()).toBeNull();
        expect(state().connector).toMatchObject(preserved);
    });

    for (const existing of [false, true]) {
        test(`wizard ${mode}: ${existing ? 'saved' : 'new'} channel uses the same defaults rule`, async () => {
            const { pick, state } = await openPanel(mode, existing ? makeChannel('wizard-switch') : undefined, {}, true);
            await pick(httpName(mode));
            expect(dialog()).toBeNull();
            const input = () => document.querySelector<HTMLInputElement>(`[data-fkey="${mode === 'SOURCE' ? 'contextPath' : 'host'}"]`)!;
            const original = input().value;
            const custom = mode === 'SOURCE' ? '/wizard' : 'https://wizard.example';
            await change(input(), custom);
            await pick(vmName(mode));
            await choose('Cancel');
            expect(input().value).toBe(custom);
            await change(input(), original);
            await pick(vmName(mode));
            expect(dialog()).toBeNull();
            expect(state().connector.transportName).toBe(vmName(mode));
        });
    }

    for (const wizard of [false, true]) {
        test(`${wizard ? 'wizard' : 'classic'} ${mode}: server queue size and resources follow Swing`, async () => {
            const channel = makeChannel('inherited-queue');
            const connector = connectorOf(mode, channel);
            const key = mode === 'SOURCE' ? 'sourceConnectorProperties' : 'destinationConnectorProperties';
            const resources = { '@class': 'linked-hash-map', entry: { string: ['custom-id', 'Custom Resource'] } };
            connector.properties[key].queueBufferSize = 0;
            connector.properties[key].resourceIds = resources;
            const overrides = { 'GET /server/publicSettings': { publicServerSettings: { serverName: 'E2E Engine', queueBufferSize: '2048' } } };
            const { pick, state } = await openPanel(mode, channel, overrides, wizard);
            const { properties: _properties, transportName: _name, ...preserved } = state().connector;
            await pick(httpName(mode));
            const after = state();
            expect(after.connector.transportName).toBe(httpName(mode));
            expect(dialog()).toBeNull();
            expect(after.connector.properties[key].queueBufferSize).toBe(2048);
            expect(after.connector.properties[key].resourceIds).toEqual(resources);
            expect(after.dirty).toBe(true);
            expect(after.connector).toMatchObject(preserved);
        });
    }
}

test('SOURCE: saved non-default shared settings prompt on first switch; cancel and retry are safe', async () => {
    const channel = makeChannel('saved-custom');
    channel.sourceConnector.properties.sourceConnectorProperties.queueBufferSize = 2345;
    const { state, pick, type } = await openPanel('SOURCE', channel);
    const before = state();
    expect(before.dirty).toBe(false);
    await pick('Channel Reader');
    expect(dialog()).toBeNull();
    await pick('HTTP Listener');
    expect(dialog()?.textContent).toContain('Switch the source connector from Channel Reader to HTTP Listener?');
    expect(type().disabled).toBe(true);
    expect(state()).toEqual(before);
    await choose('Cancel');
    expect(type().value).toBe('Channel Reader');
    expect(type().disabled).toBe(false);
    expect(state()).toEqual(before);
    await pick('HTTP Listener');
    await choose('Switch Type');
    expect(type().value).toBe('HTTP Listener');
    const after = state();
    expect(after.dirty).toBe(true);
    expect(after.connector.properties.sourceConnectorProperties.queueBufferSize).toBe(1000);
    const { properties: _oldProperties, transportName: _oldName, ...preserved } = before.connector;
    expect(after.connector).toMatchObject(preserved);
});

test('saved HTTP authentication defaults are equivalent to an absent entry; configured authentication prompts', async () => {
    const properties: any = CASES.find(c => c.name === 'HTTP Listener')!.properties();
    properties.pluginProperties = { 'com.mirth.connect.plugins.httpauth.NoneHttpAuthProperties': { '@version': '4.6.0', authType: 'NONE' } };
    const { pick, type } = await openPanel('SOURCE', makeChannel('http-auth', { source: { transportName: 'HTTP Listener', properties } }));
    await pick('Channel Reader');
    expect(type().value).toBe('Channel Reader');
    expect(dialog()).toBeNull();
    await pick('HTTP Listener');
    const auth = () => field('Authentication Type');
    await change(auth(), 'BASIC');
    await pick('Channel Reader');
    await choose('Cancel');
    expect(auth().value).toBe('BASIC');
    await change(auth(), 'NONE');
    await pick('Channel Reader');
    expect(type().value).toBe('Channel Reader');
    expect(dialog()).toBeNull();
});

test('engine connector-list failure still permits default switches', async () => {
    const { pick, type } = await openPanel('SOURCE', undefined, { 'GET /extensions/connectors': { __status: 500 } });
    await pick('HTTP Listener');
    expect(type().value).toBe('HTTP Listener');
    expect(dialog()).toBeNull();
});

test('unknown existing connector settings require confirmation; unknown target is blocked', async () => {
    const channel = makeChannel('unknown', { source: { transportName: 'Custom Listener', properties: { '@class': 'custom.Properties', secret: 'keep' } } });
    const { pick, type, state } = await openPanel('SOURCE', channel, {
        'GET /extensions/connectors': { map: { entry: { string: 'other', connectorMetaData: { name: 'Other Listener', type: 'SOURCE' } } } },
    });
    const before = state();
    expect(type().querySelectorAll('option[value="Other Listener"]')).toHaveLength(1);
    await pick('Other Listener');
    expect(type().value).toBe('Custom Listener');
    expect(dialog()).toBeNull();
    expect(state()).toEqual(before);
    const warning = screen.getByRole('dialog', { name: 'Warning' });
    expect(warning.textContent).toContain('"Other Listener" cannot be configured');
    await click(within(warning).getAllByRole('button', { name: 'Close' }).at(-1)!);
    await pick('HTTP Listener');
    await choose('Cancel');
    expect(state()).toEqual(before);
});

for (const interruption of ['session', 'properties'] as const) {
    test(`confirmation cannot apply to a replaced ${interruption}`, async () => {
        const channel = makeChannel('stale');
        channel.sourceConnector.properties.sourceConnectorProperties.processingThreads = 2;
        const { pick, type, state, store } = await openPanel('SOURCE', channel);
        await pick('HTTP Listener');
        expect(dialog()).toBeTruthy();
        if (interruption === 'session') (await import('../../web-administrator/client/core/engine-fetch.js')).discardEngineResponses();
        else {
            const connector = store.getState('editingChannel').sourceConnector;
            connector.properties = { ...connector.properties, importedValue: 'keep' };
        }
        const before = state();
        await choose('Switch Type');
        expect(dialog()).toBeNull();
        expect(type().value).toBe('Channel Reader');
        expect(state()).toEqual(before);
    });
}

test('target default factory failure preserves the old connector and allows retry', async () => {
    const { platform, state, type, pick } = await openPanel('SOURCE', makeChannel('factory-failure'));
    const before = state();
    const panel = platform.connectorPanel('HTTP Listener', 'SOURCE')!;
    vi.spyOn(panel, 'defaults').mockImplementationOnce(version => { throw new Error(`Defaults unavailable for ${version}`); });
    await pick('HTTP Listener');
    const error = await screen.findByRole('dialog', { name: 'Change Connector Type Failed' });
    expect(error.textContent).toContain('Defaults unavailable');
    expect(state()).toEqual(before);
    await click(within(error).getAllByRole('button', { name: 'Close' }).at(-1)!);
    await pick('HTTP Listener');
    expect(type().value).toBe('HTTP Listener');
    expect(dialog()).toBeNull();
});
