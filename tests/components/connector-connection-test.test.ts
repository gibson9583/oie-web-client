// @vitest-environment jsdom
import { expect, test } from 'vitest';
import { act, fireEvent, isInaccessible, screen, within } from '@testing-library/react';
import { CASES } from '../../e2e/connector-fixtures.js';
import { dialog, fill, visible } from './channel-import.js';
import { choose, field, openPanel } from './connector-panel.js';
import { press, tab } from './editor-controls.js';
import type { EngineRequest } from '../engine.js';

const OVERRIDE_PATH = '/extensions/test-connection-fixture/_testConnection';
const stockSuccess = { connectionTestResponse: { type: 'SUCCESS', message: 'Stock test succeeded' } };

function registerOverrides({ platform, api }: Awaited<ReturnType<typeof openPanel>>) {
    const transports = ['HTTP Sender', 'TCP Sender', 'Web Service Sender'];
    const unexpected = () => { throw new Error('Unexpected connection test override'); };
    platform.registerConnectionTest({ id: 'wrong-transport', transports: ['File Writer'], isEnabled: unexpected, run: unexpected });
    platform.registerConnectionTest({ id: 'disabled', transports, isEnabled: () => false, run: unexpected });
    platform.registerConnectionTest({
        id: 'fixture',
        transports,
        isEnabled: (properties, connector) => {
            if (connector.transportName === 'TCP Sender') return true;
            if (connector.transportName === 'HTTP Sender') return String(properties.host).startsWith('https:');
            return String(properties.wsdlUrl).startsWith('https:') && Boolean(properties.locationURI);
        },
        run: ({ path, properties, channel, connector, target }) => api.default.post(OVERRIDE_PATH, {
            path, properties, channelId: channel.id, channelName: channel.name,
            transport: connector.transportName, metadataId: connector.metaDataId, target
        })
    });
    platform.registerConnectionTest({
        id: 'lower-priority', transports,
        isEnabled: properties => String(properties.host).startsWith('https:'), run: unexpected
    });
}

function input(control: HTMLInputElement, value: string) {
    expect(isInaccessible(control) || control.matches(':disabled, [readonly]')).toBe(false);
    fireEvent.input(control, { target: { value } });
    expect(control.value).toBe(value);
}

const buttons = () => screen.getAllByRole<HTMLButtonElement>('button', { name: 'Test Connection' });

test('Web Service tests the selected URL with a fresh payload and preserves both editor values', async () => {
    const stock: EngineRequest[] = [];
    const overridden: EngineRequest[] = [];
    let finishWsdl!: () => void;
    const pendingWsdl = new Promise<void>(resolve => { finishWsdl = resolve; });
    const path = '/connectors/ws/_testConnection';
    const propertiesClass = CASES.find(c => c.name === 'Web Service Sender')!.class;
    const app = await openPanel('Web Service Sender', {}, {
        [`POST ${path}`]: (request: EngineRequest) => { stock.push(request); return stockSuccess; },
        [`POST ${OVERRIDE_PATH}`]: async (request: EngineRequest) => {
            overridden.push(request);
            if (request.postDataJSON().target === 'wsdl') await pendingWsdl;
            return { connectionTestResponse: { type: 'SUCCESS' } };
        }
    });
    registerOverrides(app);
    expect(buttons()).toHaveLength(2);
    const wsdl = () => field('wsdlUrl');
    const location = () => screen.getByPlaceholderText<HTMLInputElement>('Optional override of the endpoint address');

    await press(buttons()[1]);
    const warning = await dialog('Warning');
    expect(warning.textContent).toContain('Location URI is blank.');
    expect(stock).toHaveLength(0);
    expect(overridden).toHaveLength(0);
    await press(within(warning).getAllByRole('button', { name: 'Close' }).at(-1)!);

    const locationUrl = 'https://service.example/location';
    input(location(), locationUrl);
    await press(buttons()[0]);
    await visible('Stock test succeeded');
    expect(stock[0].postDataJSON()[propertiesClass]).toMatchObject({
        wsdlUrl: 'http://example.com/service?wsdl', locationURI: ''
    });
    await press(buttons()[1]);
    await expect.poll(() => stock.length).toBe(2);
    expect(stock[1].postDataJSON()[propertiesClass]).toMatchObject({ wsdlUrl: '', locationURI: locationUrl });
    expect(wsdl().value).toBe('http://example.com/service?wsdl');
    expect(location().value).toBe(locationUrl);

    const wsdlUrl = 'https://service.example/latest?wsdl';
    const latestLocationUrl = 'https://service.example/latest';
    input(wsdl(), wsdlUrl);
    try {
        await press(buttons()[0]);
        await expect.poll(() => overridden.length).toBe(1);
        expect(buttons()[0].disabled).toBe(true);
        await tab('Summary');
        await tab('Destinations');
        input(location(), latestLocationUrl);
        expect(buttons()[0].disabled).toBe(true);
        await press(buttons()[1]);
        await expect.poll(() => overridden.length).toBe(2);
        expect(buttons()[1].disabled).toBe(false);
        expect(buttons()[0].disabled).toBe(true);
    } finally {
        await act(async () => { finishWsdl(); });
    }
    expect(buttons()[0].disabled).toBe(false);
    expect(overridden.map(request => request.postDataJSON())).toMatchObject([
        { path, transport: 'Web Service Sender', target: 'wsdl', properties: { wsdlUrl, locationURI: '' } },
        { path, transport: 'Web Service Sender', target: 'location', properties: { wsdlUrl: '', locationURI: latestLocationUrl } }
    ]);
    expect(wsdl().value).toBe(wsdlUrl);
    expect(location().value).toBe(latestLocationUrl);
    input(wsdl(), ' ');
    await press(buttons()[0]);
    expect((await dialog('Warning')).textContent).toContain('WSDL URL is blank.');
    expect(stock).toHaveLength(2);
    expect(overridden).toHaveLength(2);
});

test('TCP overrides keep the server-mode gate and display the engine timeout response', async () => {
    const overridden: EngineRequest[] = [];
    let finishTest!: () => void;
    const pendingTest = new Promise<void>(resolve => { finishTest = resolve; });
    const app = await openPanel('TCP Sender', {}, {
        [`POST ${OVERRIDE_PATH}`]: async (request: EngineRequest) => {
            overridden.push(request);
            await pendingTest;
            return { connectionTestResponse: { type: 'TIME_OUT', message: 'TCP test timed out' } };
        }
    });
    registerOverrides(app);
    await choose('serverMode', 'Server');
    expect(buttons()[0].disabled).toBe(true);
    buttons()[0].click();
    expect(overridden).toHaveLength(0);

    await choose('serverMode', 'Client');
    fill(field('remotePort'), '${LatestPort}');
    try {
        await press(buttons()[0]);
        await expect.poll(() => overridden.length).toBe(1);
        await choose('serverMode', 'Server');
        expect(buttons()[0].disabled).toBe(true);
    } finally {
        await act(async () => { finishTest(); });
    }
    const error = await dialog('Error');
    expect(error.textContent).toContain('TCP test timed out');
    await press(within(error).getAllByRole('button', { name: 'Close' }).at(-1)!);
    expect(buttons()[0].disabled).toBe(true);
    await choose('serverMode', 'Client');
    expect(buttons()[0].disabled).toBe(false);
    expect(overridden).toHaveLength(1);
    expect(overridden[0].postDataJSON()).toMatchObject({
        path: '/connectors/tcp/_testConnection', transport: 'TCP Sender', properties: { remotePort: '${LatestPort}' }
    });
});
