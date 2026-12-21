import { test, expect } from './base.js';
import { mockEngine } from './mock.js';

test.use({ timezoneId: 'America/New_York', viewport: { width: 1600, height: 900 } });

for (const view of ['messages', 'events']) {
    const messages = view === 'messages';
    const path = messages ? '/api/channels/c-started/messages' : '/api/events';
    test(`${view} aligns search labels and controls on a wide screen`, async ({ page }) => {
        await mockEngine(page);
        await page.goto(messages ? '/messages/c-started' : '/events');
        const row = page.locator('.filter-popover .form-row').first();
        await expect(row.getByRole('checkbox', { name: 'All Day' })).toBeVisible();
        await page.evaluate(() => document.fonts.ready);
        for (const selector of ['.field > label', '.field > :not(label), :scope > .btn']) {
            const tops = await row.locator(selector).evaluateAll(elements =>
                elements.map(element => element.getBoundingClientRect().top));
            expect(Math.max(...tops) - Math.min(...tops)).toBeLessThan(1);
        }
    });

    for (const [date, from, to] of [
        ['2026-03-08', '-0500', '-0400'],
        ['2026-11-01', '-0400', '-0500'],
        ['2026-12-20', '-0500', '-0500'],
    ]) {
        test(`${view} searches the entire local day on ${date} and rejects reversed ranges`, async ({ page }) => {
            await page.clock.setFixedTime(new Date(date + 'T16:00:00Z'));
            await mockEngine(page);
            const searches: URLSearchParams[] = [];
            page.on('request', request => {
                const url = new URL(request.url());
                if (url.pathname === path) searches.push(url.searchParams);
            });
            await page.goto(messages ? '/messages/c-started' : '/events');
            await expect(messages ? page.getByText('Search complete. No messages found.') : page.getByText('Server startup')).toBeVisible();
            const allDay = page.getByRole('checkbox', { name: 'All Day' });
            const field = (side: string) => page.getByRole('button', { name: side + (messages ? ' date' : ' time'), exact: true });
            const submit = () => page.locator('.filter-popover').getByRole('button', { name: 'Search', exact: true }).click();
            const day = Number(date.slice(-2));
            async function pick(side: string, n: number) {
                await field(side).click();
                await page.locator('.rdp-day:not(.rdp-outside) .rdp-day_button').filter({ hasText: new RegExp('^' + n + '$') }).first().click();
                await page.keyboard.press('Escape');
                await expect(page.locator('.dtf-pop')).toHaveCount(0);
            }
            await expect(allDay).toBeDisabled();
            await pick('End', day);
            await allDay.check();
            await submit();
            await expect.poll(() => searches.at(-1)?.get('endDate')).toBe(date + 'T23:59:59.999' + to);
            expect(searches.at(-1)?.has('startDate')).toBe(false);

            await field('Start').click();
            await expect(page.getByRole('button', { name: 'Today', exact: true })).toBeVisible();
            await expect(page.getByLabel('Hour', { exact: true })).toHaveCount(0);
            await page.getByRole('button', { name: 'Today', exact: true }).click();
            await submit();
            await expect.poll(() => searches.at(-1)?.get('startDate')).toBe(date + 'T00:00:00.000' + from);
            expect(searches.at(-1)?.get('endDate')).toBe(date + 'T23:59:59.999' + to);
            if (messages) await expect(page.getByText(`Date Range: ${date} 00:00 to ${date} 23:59`)).toBeVisible();

            async function expectRejected() {
                const count = searches.length;
                if (await allDay.isChecked()) await submit();
                else await page.getByPlaceholder(messages ? 'Search message content…' : 'Event name contains…').press('Enter');
                const error = page.getByRole('dialog', { name: 'Error', exact: true });
                await expect(error).toContainText('Start date cannot be after the end date.');
                await error.getByRole('button', { name: 'Close', exact: true }).last().click();
                expect(searches).toHaveLength(count);
            }
            await pick('Start', day + 1);
            await expectRejected();

            await pick('Start', day);
            await allDay.uncheck();
            await submit();
            await expect.poll(() => searches.at(-1)?.get('endDate')).toBe(date + 'T00:00:00.000' + from);

            await field('Start').click();
            await page.getByLabel('Hour', { exact: true }).fill('12');
            await page.keyboard.press('Tab');
            await page.keyboard.press('Escape');
            await expect(field('Start')).toBeFocused();
            await expectRejected();
            await allDay.check();
            await submit();
            await expect.poll(() => searches.at(-1)?.get('endDate')).toBe(date + 'T23:59:59.999' + to);
            await allDay.uncheck();
            await expect(field('Start')).toContainText('12:00');
        });
    }
}
