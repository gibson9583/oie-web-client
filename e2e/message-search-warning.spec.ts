import type { Page, Request } from '@playwright/test';
import { test, expect } from './base.js';
import { mockEngine } from './mock.js';

const path = '/channels/c-started/messages';
const warning = (page: Page) => page.getByRole('dialog', { name: 'Select an Option' });
const text = (page: Page) => page.getByPlaceholder('Search message content…');
const search = (page: Page) => page.getByRole('button', { name: 'Search', exact: true });
const regex = (page: Page) => page.getByRole('checkbox', { name: 'Regex' });
const optOut = (page: Page) => warning(page).getByRole('checkbox', { name: "Don't show this message again in the future" });

async function open(page: Page, database = 'postgres') {
    const queries: URLSearchParams[] = [];
    let boundaries = 0;
    await page.setViewportSize({ width: 1440, height: 900 });
    await mockEngine(page, {
        'GET /server/about': !database ? { __status: 503, body: 'Unavailable' } : { map: { entry: { string: ['database', database] } } },
        [`GET ${path}/maxMessageId`]: () => { boundaries++; return { long: 1000 }; },
        [`GET ${path}`]: (req: Request) => {
            const params = new URL(req.url()).searchParams;
            queries.push(params);
            const offset = Number(params.get('offset'));
            return { list: { message: Array.from({ length: 21 - offset }, (_, i) => ({
                messageId: String(1000 - offset - i), channelId: 'c-started',
                connectorMessages: { entry: { int: 0, connectorMessage: { metaDataId: 0, connectorName: 'Source', status: 'RECEIVED' } } }
            })) } };
        },
    });
    await page.goto('/messages/c-started');
    await expect(page.getByRole('cell', { name: '1000', exact: true })).toBeVisible();
    return { queries, boundaries: () => boundaries };
}

test('Search and Enter warn before a new query, preserve the page on cancellation and skip paging', async ({ page }) => {
    const { queries, boundaries } = await open(page);
    await text(page).fill('  ADT  ');
    await search(page).click();
    await expect(warning(page)).toContainText('Text searching may take a long time, depending on the amount of messages being searched.');
    await expect(warning(page)).toContainText('Are you sure you want to proceed?');
    await expect(optOut(page)).not.toBeChecked();
    await warning(page).getByRole('button', { name: 'No' }).click();
    expect(boundaries()).toBe(1);
    expect(queries).toHaveLength(1);
    await text(page).press('Enter');
    await warning(page).getByRole('button', { name: 'Yes' }).click();
    await expect(page.getByText(/^Current Search:/)).toContainText('ADT');
    expect(queries[1].get('textSearch')).toBe('ADT');
    await page.getByRole('button', { name: 'Next ›', exact: true }).click();
    await expect(page.getByRole('cell', { name: '980', exact: true })).toBeVisible();
    expect(queries[2].get('offset')).toBe('20');
    await regex(page).check();
    await text(page).fill('ADT.*A0[1-3]');
    await text(page).press('Enter');
    await expect(warning(page)).toContainText('Regular expression pattern matching may take a long time and be a costly operation, depending on the amount of messages being searched.');
    await page.keyboard.press('Escape');
    await expect(page.getByRole('cell', { name: '980', exact: true })).toBeVisible();
    expect(boundaries()).toBe(2);
    await search(page).click();
    await optOut(page).check();
    await warning(page).getByRole('button', { name: 'Yes' }).click();
    await expect.poll(() => queries.length).toBe(4);
    expect(queries[3].get('textSearchRegex')).toBe('true');
    await search(page).click();
    await expect.poll(() => queries.length).toBe(5);
});

test('No remembers a shared opt-out and Administrator can restore the warning', async ({ page }) => {
    const { queries } = await open(page);
    await text(page).fill('ADT');
    await search(page).click();
    await optOut(page).check();
    await warning(page).getByRole('button', { name: 'No' }).click();
    expect(queries).toHaveLength(1);
    await page.reload();
    await regex(page).check();
    await text(page).fill('ADT.*');
    await text(page).press('Enter');
    await expect(page.getByText(/^Current Search:/)).toContainText('ADT.*');
    await page.goto('/settings?tab=administrator');
    const row = page.getByText('Message browser text search confirmation:', { exact: true }).locator('..');
    await expect(row.getByRole('radio', { name: 'No' })).toBeChecked();
    await row.getByRole('radio', { name: 'Yes' }).check();
    await expect(row.getByRole('radio', { name: 'Yes' })).toBeChecked();
    await page.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(page.getByText('Preferences saved', { exact: true })).toBeVisible();
    await page.goto('/messages/c-started');
    await text(page).fill('ADT');
    await search(page).click();
    await expect(warning(page)).toBeVisible();
});

test('unsupported databases disable regex and blank text skips confirmation', async ({ page }) => {
    const { queries } = await open(page, 'derby');
    await expect(regex(page)).toBeDisabled();
    await text(page).fill('   ');
    await text(page).press('Enter');
    await expect.poll(() => queries.length).toBe(2);
    expect(queries[1].has('textSearch')).toBe(false);
});

test('unavailable database information still allows confirmed plain text searches', async ({ page }) => {
    const { queries } = await open(page, '');
    await expect(regex(page)).toBeDisabled();
    await text(page).fill('ADT');
    await search(page).click();
    await warning(page).getByRole('button', { name: 'Yes' }).click();
    await expect.poll(() => queries.length).toBe(2);
    expect(queries[1].get('textSearch')).toBe('ADT');
    expect(queries[1].has('textSearchRegex')).toBe(false);
});
