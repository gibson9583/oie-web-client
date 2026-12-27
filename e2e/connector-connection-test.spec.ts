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
