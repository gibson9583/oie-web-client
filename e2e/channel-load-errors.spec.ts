import type { Page } from '@playwright/test';
import { test, expect } from './base.js';
import { mockEngine } from './mock.js';
import { DEFAULT_FIXTURES } from './fixtures.js';
import { makeChannel } from './connector-fixtures.js';
import { jettyError } from './channel-load-error-fixtures.js';

const errorDialog = (page: Page) => page.getByRole('dialog', { name: 'Error', exact: true });
const alert = (page: Page) => page.locator('.view-body [role="alert"]');
const row = (page: Page) => page.getByRole('row').filter({ has: page.getByText('Demo Started', { exact: true }) });
const closeError = (page: Page) => errorDialog(page).getByRole('button', { name: 'Close', exact: true }).last().click();

test('initial channel-list failure names its HTTP status and log guidance, then Refresh recovers', async ({ page }) => {
    let fail = true;
    const accepts: string[] = [];
    await mockEngine(page, { 'GET /channels': (request: any) => {
        accepts.push(request.headers().accept);
        return fail ? { __status: 500, body: jettyError } : DEFAULT_FIXTURES['GET /channels'];
    } });
    await page.goto('/channels');
    await expect(errorDialog(page)).toContainText('Failed to load channels: HTTP 500.');
    await expect(errorDialog(page)).toContainText('Check the engine server log for details.');
    await expect(errorDialog(page)).not.toContainText('Request failed');
    await expect(errorDialog(page)).not.toContainText('serializ');
    await closeError(page);
    await expect(alert(page)).toContainText('channels: HTTP 500.');
    await expect(alert(page)).not.toContainText('stale');
    await expect(page.getByRole('button', { name: 'Clone Channel', exact: true })).toHaveCount(0);
    fail = false;
    await page.getByRole('button', { name: 'Refresh', exact: true }).click();
    await expect(row(page)).toBeVisible();
    await expect(alert(page)).toHaveCount(0);
    expect(accepts).toEqual(['application/xml', 'application/xml']);
});

const channelId = 'load-error-channel';
const path = `/channels/${channelId}/edit`;
test('classic channel load reports a generic 500 and can be reopened after recovery', async ({ page }) => {
    let fail = true;
    const channel = makeChannel(channelId);
    await mockEngine(page, { [`GET /channels/${channelId}`]: () => fail
        ? { __status: 500, body: jettyError } : { channel } });
    await page.goto(path);
    await expect(errorDialog(page)).toContainText('Load failed: HTTP 500.');
    await expect(errorDialog(page)).toContainText('The channel could not be loaded.');
    await expect(errorDialog(page)).toContainText('Check the engine server log for details.');
    await expect(errorDialog(page)).not.toContainText('Request failed');
    await expect(errorDialog(page)).not.toContainText('serializ');
    await expect(page).toHaveURL(/\/channels$/);
    await closeError(page);
    fail = false;
    await page.goto(path);
    await expect(page.locator('.panel input[type=text]').first()).toHaveValue(channel.name);
    await expect(errorDialog(page)).toHaveCount(0);
});
