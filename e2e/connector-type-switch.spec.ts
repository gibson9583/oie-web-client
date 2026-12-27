import type { Page } from '@playwright/test';
import { test, expect } from './base.js';
import { mockEngine } from './mock.js';
import { makeChannel } from './connector-fixtures.js';

/* Swing ChannelSetup behavior matrix (source AND destination):
 * - New/saved defaults, repeated switches, reverted edits: no confirmation.
 * - Saved or unsaved connector settings: confirm; cancel preserves everything.
 * - Filter/transformer/identity edits: preserved, do not cause confirmation.
 * - Current unknown type/default factory failure: protect existing settings.
 * - Unavailable target/default factory failure: no partial model mutation.
 * - Stale session/connector while awaiting confirmation: no mutation.
 * - Cancel/retry and same-type selection: idempotent, no writes until Save.
 */
type Mode = 'SOURCE' | 'DESTINATION';
const dialog = (page: Page) => page.getByRole('dialog', { name: 'Change Connector Type', exact: true });
const selector = (page: Page, mode: Mode) => mode === 'SOURCE'
    ? page.locator('.field').filter({ has: page.getByText('Source Connector', { exact: true }) }).locator('select')
    : page.locator('.dest-type-row > select');
const httpName = (mode: Mode) => mode === 'SOURCE' ? 'HTTP Listener' : 'HTTP Sender';
const vmName = (mode: Mode) => mode === 'SOURCE' ? 'Channel Reader' : 'Channel Writer';

async function state(page: Page, mode: Mode) {
    return page.evaluate(async mode => {
        const store = await import(String('/core/store.js'));
        const { destinationsOf } = await import(String('/core/oie.js'));
        const channel = store.getState('editingChannel');
        return {
            connector: mode === 'SOURCE' ? channel.sourceConnector : destinationsOf(channel)[0],
            dirty: store.getState('editingChannelDirty')
        };
    }, mode);
}

async function openPanel(page: Page, mode: Mode, channel?: any) {
    await mockEngine(page, channel ? { [`GET /channels/${channel.id}`]: { channel } } : {});
    if (channel) await page.goto(`/channels/${channel.id}/edit`);
    else {
        await page.goto('/channels');
        await page.getByRole('button', { name: 'New Channel', exact: true }).first().click();
        await page.getByText('Classic editor', { exact: true }).click();
    }
    await page.getByRole('tab', { name: mode === 'SOURCE' ? 'Source' : 'Destinations', exact: true }).click();
    await expect(selector(page, mode)).toBeVisible();
}

test('DESTINATION: saved non-default shared settings prompt on first switch; cancel and retry are safe', async ({ page }) => {
    const mode = 'DESTINATION';
    const channel = makeChannel('saved-custom');
    const connector = channel.destinationConnectors.connector[0];
    const common = connector.properties.destinationConnectorProperties;
    common.queueBufferSize = 2345;
    await openPanel(page, mode, channel);
    const before = await state(page, mode);
    expect(before.dirty).toBe(false);
    const type = selector(page, mode);
    await type.selectOption(vmName(mode));
    await expect(dialog(page)).toHaveCount(0);
    await type.selectOption(httpName(mode));
    await expect(dialog(page)).toContainText(`Switch destination "Destination 1" from ${vmName(mode)} to ${httpName(mode)}?`);
    await expect(type).toBeDisabled();
    expect(await state(page, mode)).toEqual(before);
    await dialog(page).getByRole('button', { name: 'Cancel', exact: true }).click();
    await expect(type).toHaveValue(vmName(mode));
    await expect(type).toBeEnabled();
    expect(await state(page, mode)).toEqual(before);
    await type.selectOption(httpName(mode));
    await dialog(page).getByRole('button', { name: 'Switch Type', exact: true }).click();
    await expect(type).toHaveValue(httpName(mode));
    const after = await state(page, mode);
    expect(after.dirty).toBe(true);
    expect(after.connector.properties.destinationConnectorProperties.queueBufferSize).toBe(1000);
    const { properties: _oldProperties, transportName: _oldName, ...preserved } = before.connector;
    expect(after.connector).toMatchObject(preserved);
});

for (const mode of ['SOURCE', 'DESTINATION'] as const) {
    test(`${mode}: prompt follows action-time edits and stops after reverting to defaults`, async ({ page }) => {
        await openPanel(page, mode);
        const type = selector(page, mode);
        await type.selectOption(httpName(mode));
        const key = mode === 'SOURCE' ? 'contextPath' : 'host';
        const field = page.locator(`[data-fkey="${key}"]`).first();
        const original = await field.inputValue();
        await field.fill(mode === 'SOURCE' ? '/custom' : 'https://custom.example');
        const before = await state(page, mode);
        await type.selectOption(vmName(mode));
        await expect(dialog(page)).toBeVisible();
        await page.keyboard.press('Escape');
        await expect(dialog(page)).toHaveCount(0);
        expect(await state(page, mode)).toEqual(before);
        await expect(field).toHaveValue(mode === 'SOURCE' ? '/custom' : 'https://custom.example');
        await field.fill(original);
        await type.selectOption(vmName(mode));
        await expect(type).toHaveValue(vmName(mode));
        await expect(dialog(page)).toHaveCount(0);
    });
}

test('target default factory failure preserves the old connector and allows retry', async ({ page }) => {
    await openPanel(page, 'SOURCE', makeChannel('factory-failure'));
    const before = await state(page, 'SOURCE');
    await page.evaluate(async () => {
        const { platform } = await import(String('/core/platform.js'));
        const def = platform.connectorPanel('HTTP Listener', 'SOURCE');
        const defaults = def.defaults;
        def.defaults = (version: string) => { def.defaults = defaults; throw new Error(`Defaults unavailable for ${version}`); };
    });
    await selector(page, 'SOURCE').selectOption('HTTP Listener');
    const error = page.getByRole('dialog', { name: 'Change Connector Type Failed', exact: true });
    await expect(error).toContainText('Defaults unavailable');
    expect(await state(page, 'SOURCE')).toEqual(before);
    await error.getByRole('button', { name: 'Close', exact: true }).last().click();
    await selector(page, 'SOURCE').selectOption('HTTP Listener');
    await expect(selector(page, 'SOURCE')).toHaveValue('HTTP Listener');
    await expect(dialog(page)).toHaveCount(0);
});
