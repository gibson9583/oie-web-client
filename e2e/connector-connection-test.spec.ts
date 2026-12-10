import type { Page, Request } from '@playwright/test';
import { test, expect } from './base.js';
import { CASES, makeChannel } from './connector-fixtures.js';
import { mockEngine } from './mock.js';

const CHANNEL_ID = 'connector-test-overrides';
const OVERRIDE_PATH = '/extensions/test-connection-fixture/_testConnection';
const stockSuccess = { connectionTestResponse: { type: 'SUCCESS', message: 'Stock test succeeded' } };

async function openSender(page: Page, transport: string, routes: Record<string, (request: Request) => unknown>) {
    const definition = CASES.find(item => item.name === transport)!;
    const channel = makeChannel(CHANNEL_ID, { destination: { transportName: transport, properties: definition.properties() } });
    await mockEngine(page, { [`GET /channels/${CHANNEL_ID}`]: { channel }, ...routes });
    await page.goto(`/channels/${CHANNEL_ID}/edit`);
    await page.getByRole('tab', { name: 'Destinations', exact: true }).click();
    const buttons = page.getByRole('button', { name: 'Test Connection', exact: true });
    await expect(buttons.first()).toBeVisible();
    return { buttons, propertiesClass: definition.class };
}

async function registerOverrides(page: Page) {
    await page.evaluate(async overridePath => {
        const { platform } = await import(String('@oie/web-shell')) as typeof import('@oie/web-shell');
        const { default: api } = await import(String('@oie/web-api')) as typeof import('@oie/web-api');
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
            run: ({ path, properties, channel, connector, target }) => api.post(overridePath, {
                path, properties, channelId: channel.id, channelName: channel.name,
                transport: connector.transportName, metadataId: connector.metaDataId, target
            })
        });
        platform.registerConnectionTest({
            id: 'lower-priority', transports,
            isEnabled: properties => String(properties.host).startsWith('https:'), run: unexpected
        });
    }, OVERRIDE_PATH);
}

test('HTTP selects the first enabled override from current editor values and retries a denied test without falling back', async ({ page }) => {
    const stock: Request[] = [];
    const overridden: Request[] = [];
    let releaseDenial!: () => void;
    const denial = new Promise<void>(resolve => { releaseDenial = resolve; });
    const path = '/connectors/http/_testConnection';
    const { buttons: button, propertiesClass } = await openSender(page, 'HTTP Sender', {
        [`POST ${path}`]: request => { stock.push(request); return stockSuccess; },
        [`POST ${OVERRIDE_PATH}`]: async request => {
            overridden.push(request);
            if (overridden.length === 1) {
                await denial;
                return { __status: 403, body: { exception: { message: 'TLS test permission denied' } } };
            }
            return { connectionTestResponse: { type: 'SUCCESS', message: 'Override succeeded' } };
        }
    });
    await registerOverrides(page);
    // Register after the panel mounts, then edit without remounting it.
    await button.click();
    await expect(page.getByText('Stock test succeeded', { exact: true })).toBeVisible();
    expect(stock).toHaveLength(1);
    expect(stock[0].postDataJSON()[propertiesClass].host).toBe('http://example.com');
    expect(new URL(stock[0].url()).searchParams.get('channelId')).toBe(CHANNEL_ID);

    const host = page.locator('[data-fkey="host"]');
    await host.fill('https://edited.example');
    try {
        await button.click();
        await expect.poll(() => overridden.length).toBe(1);
        await expect(button).toBeDisabled();
        // Repainting the form while a test is pending must keep the replacement
        // button disabled, even when the new settings would select the stock test.
        await host.fill('http://while-pending.example');
        await expect(button).toBeDisabled();
        await button.evaluate((element: HTMLButtonElement) => element.click());
    } finally {
        releaseDenial();
    }
    const error = page.getByRole('dialog', { name: 'Error', exact: true });
    await expect(error).toContainText('TLS test permission denied');
    expect(stock).toHaveLength(1);
    expect(overridden).toHaveLength(1);
    expect(overridden[0].postDataJSON()).toMatchObject({
        path, channelId: CHANNEL_ID, channelName: `RT ${CHANNEL_ID}`,
        transport: 'HTTP Sender', metadataId: 1, properties: { host: 'https://edited.example' }
    });
    expect(overridden[0].postDataJSON()).not.toHaveProperty('target');

    await error.getByRole('button', { name: 'Close', exact: true }).last().click();
    await expect(button).toBeEnabled();
    await host.fill('https://retry.example');
    await button.click();
    await expect(page.getByText('Override succeeded', { exact: true })).toBeVisible();
    expect(overridden).toHaveLength(2);
    expect(overridden[1].postDataJSON().properties.host).toBe('https://retry.example');
    await host.fill('http://fallback.example');
    await button.click();
    await expect.poll(() => stock.length).toBe(2);
    expect(stock[1].postDataJSON()[propertiesClass].host).toBe('http://fallback.example');
    expect(overridden).toHaveLength(2);
});

test('Web Service tests the selected URL with a fresh payload and preserves both editor values', async ({ page }) => {
    const stock: Request[] = [];
    const overridden: Request[] = [];
    let finishWsdl!: () => void;
    const pendingWsdl = new Promise<void>(resolve => { finishWsdl = resolve; });
    const path = '/connectors/ws/_testConnection';
    const { buttons, propertiesClass } = await openSender(page, 'Web Service Sender', {
        [`POST ${path}`]: request => { stock.push(request); return stockSuccess; },
        [`POST ${OVERRIDE_PATH}`]: async request => {
            overridden.push(request);
            if (request.postDataJSON().target === 'wsdl') await pendingWsdl;
            return { connectionTestResponse: { type: 'SUCCESS' } };
        }
    });
    await registerOverrides(page);
    await expect(buttons).toHaveCount(2);
    const wsdlButton = buttons.nth(0);
    const locationButton = buttons.nth(1);
    const wsdl = page.locator('[data-fkey="wsdlUrl"]');
    const location = page.getByPlaceholder('Optional override of the endpoint address');

    await locationButton.click();
    const warning = page.getByRole('dialog', { name: 'Warning', exact: true });
    await expect(warning).toContainText('Location URI is blank.');
    expect(stock).toHaveLength(0);
    expect(overridden).toHaveLength(0);
    await warning.getByRole('button', { name: 'Close', exact: true }).last().click();

    const locationUrl = 'https://service.example/location';
    await location.fill(locationUrl);
    await wsdlButton.click();
    await expect(page.getByText('Stock test succeeded', { exact: true })).toBeVisible();
    expect(stock[0].postDataJSON()[propertiesClass]).toMatchObject({
        wsdlUrl: 'http://example.com/service?wsdl', locationURI: ''
    });
    await locationButton.click();
    await expect.poll(() => stock.length).toBe(2);
    expect(stock[1].postDataJSON()[propertiesClass]).toMatchObject({ wsdlUrl: '', locationURI: locationUrl });
    await expect(wsdl).toHaveValue('http://example.com/service?wsdl');
    await expect(location).toHaveValue(locationUrl);

    const wsdlUrl = 'https://service.example/latest?wsdl';
    const latestLocationUrl = 'https://service.example/latest';
    await wsdl.fill(wsdlUrl);
    try {
        await wsdlButton.click();
        await expect.poll(() => overridden.length).toBe(1);
        await expect(wsdlButton).toBeDisabled();
        await page.getByRole('tab', { name: 'Summary', exact: true }).click();
        await page.getByRole('tab', { name: 'Destinations', exact: true }).click();
        await location.fill(latestLocationUrl);
        await expect(wsdlButton).toBeDisabled();
        await locationButton.click();
        await expect.poll(() => overridden.length).toBe(2);
        await expect(locationButton).toBeEnabled();
        await expect(wsdlButton).toBeDisabled();
    } finally {
        finishWsdl();
    }
    await expect(wsdlButton).toBeEnabled();
    expect(overridden.map(request => request.postDataJSON())).toMatchObject([
        { path, transport: 'Web Service Sender', target: 'wsdl', properties: { wsdlUrl, locationURI: '' } },
        { path, transport: 'Web Service Sender', target: 'location', properties: { wsdlUrl: '', locationURI: latestLocationUrl } }
    ]);
    await expect(wsdl).toHaveValue(wsdlUrl);
    await expect(location).toHaveValue(latestLocationUrl);
    await wsdl.fill(' ');
    await wsdlButton.click();
    await expect(warning).toContainText('WSDL URL is blank.');
    expect(stock).toHaveLength(2);
    expect(overridden).toHaveLength(2);
});

test('TCP overrides keep the server-mode gate and display the engine timeout response', async ({ page }) => {
    const overridden: Request[] = [];
    let finishTest!: () => void;
    const pendingTest = new Promise<void>(resolve => { finishTest = resolve; });
    const { buttons: button } = await openSender(page, 'TCP Sender', {
        [`POST ${OVERRIDE_PATH}`]: async request => {
            overridden.push(request);
            await pendingTest;
            return { connectionTestResponse: { type: 'TIME_OUT', message: 'TCP test timed out' } };
        }
    });
    await registerOverrides(page);
    const mode = page.locator('[data-fkey="serverMode"]');
    await mode.getByRole('radio', { name: 'Server', exact: true }).check();
    await expect(button).toBeDisabled();
    await button.evaluate((element: HTMLButtonElement) => element.click());
    expect(overridden).toHaveLength(0);

    await mode.getByRole('radio', { name: 'Client', exact: true }).check();
    await page.locator('[data-fkey="remotePort"]').fill('${LatestPort}');
    try {
        await button.click();
        await expect.poll(() => overridden.length).toBe(1);
        await mode.getByRole('radio', { name: 'Server', exact: true }).check();
        await expect(button).toBeDisabled();
    } finally {
        finishTest();
    }
    const error = page.getByRole('dialog', { name: 'Error', exact: true });
    await expect(error).toContainText('TCP test timed out');
    await error.getByRole('button', { name: 'Close', exact: true }).last().click();
    await expect(button).toBeDisabled();
    await mode.getByRole('radio', { name: 'Client', exact: true }).check();
    await expect(button).toBeEnabled();
    expect(overridden).toHaveLength(1);
    expect(overridden[0].postDataJSON()).toMatchObject({
        path: '/connectors/tcp/_testConnection', transport: 'TCP Sender', properties: { remotePort: '${LatestPort}' }
    });
});
