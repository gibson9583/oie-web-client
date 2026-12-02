import { test, expect } from './base.js';
import { mockEngine } from './mock.js';
import { CASES, makeChannel } from './connector-fixtures.js';

const alert = {
    '@version': '4.6.0', id: 'handoff', name: 'Original', enabled: true,
    trigger: { '@class': 'defaultTrigger', regex: '', errorEventTypes: { errorEventType: ['ANY'] },
        alertChannels: { newChannelSource: false, newChannelDestination: false, enabledChannels: null, disabledChannels: null, partialChannels: null } },
    actionGroups: { alertActionGroup: [{ actions: null, subject: '', template: '' }] }, properties: null
};

for (const kind of ['channels', 'alerts']) {
    for (const roundTrip of [false, true]) {
        test(`F10: ${kind} retains dirty protection after classic to wizard${roundTrip ? ' to classic' : ''}`, async ({ page }) => {
            await mockEngine(page, { 'GET /channels/handoff': { channel: makeChannel('handoff') },
                'GET /alerts/handoff': { alertModel: alert } });
            await page.goto(`/${kind}/handoff/edit`);
            const name = page.locator('.view-body input[type="text"]').first();
            await name.fill('Unsaved handoff');
            await name.blur();
            await page.getByRole('button', { name: 'Open in Wizard', exact: true }).click();
            await expect(page).toHaveURL(new RegExp(`/${kind}/handoff/guided`));
            await expect(page.locator('.view-body input').first()).toHaveValue('Unsaved handoff');
            if (roundTrip) {
                await page.getByRole('button', { name: 'Classic editor', exact: true }).click();
                await expect(page).toHaveURL(new RegExp(`/${kind}/handoff/edit`));
            }
            expect(await page.evaluate(() => {
                const event = new Event('beforeunload', { cancelable: true });
                window.dispatchEvent(event);
                return event.defaultPrevented;
            })).toBe(true);
            await page.getByRole('button', { name: 'Dashboard', exact: true }).click();
            await expect(page.getByRole('dialog').last()).toContainText(/unsaved|save|Save/);
            await page.getByRole('dialog').last().getByRole('button', { name: 'Cancel', exact: true }).click();
            await expect(page).not.toHaveURL(/\/dashboard$/);
        });
    }
}

for (const timing of ['failed', 'delayed']) {
    test(`leaving a ${timing} filter handoff discards an unfinished JMS cell`, async ({ page }) => {
        const listener = CASES.find(connector => connector.name === 'JMS Listener')!;
        const channel = makeChannel('handoff', { source: { transportName: listener.name, properties: {
            ...listener.properties(),
            connectionProperties: { '@class': 'linked-hash-map', entry: { string: ['brokerURL', 'saved'] } }
        } } });
        await mockEngine(page, {
            'GET /channels/handoff': { channel },
            'GET /connectors/jms/templates': { 'linked-hash-map': {} }
        });
        const preventsUnload = () => page.evaluate(() =>
            !window.dispatchEvent(new Event('beforeunload', { cancelable: true })));
        let release!: () => void;
        const gate = new Promise<void>(resolve => { release = resolve; });
        const chunk = '**/assets/filter-transformer-*.js';
        await page.route(chunk, async route => {
            if (timing === 'failed') await route.abort('connectionreset');
            else { await gate; await route.continue(); }
        });
        try {
            await page.goto('/channels/handoff/edit');
            const source = page.getByRole('tab', { name: 'Source', exact: true });
            const value = page.getByPlaceholder('Value', { exact: true });
            await source.click();
            await value.fill('unfinished');
            await expect(page.getByRole('button', { name: 'Save Changes', exact: true })).toHaveCount(0);
            const requested = page.waitForRequest(chunk);
            await page.getByRole('button', { name: 'Edit Filter', exact: true }).click();
            await requested;
            if (timing === 'failed') await expect(page.getByText('This view failed to load.')).toBeVisible();
            expect(await preventsUnload()).toBe(true);

            await page.getByRole('button', { name: 'Dashboard', exact: true }).click();
            await expect(page.getByText('Demo Started', { exact: true })).toBeVisible();
            if (timing === 'delayed') {
                const loaded = page.waitForResponse(chunk);
                release();
                expect((await loaded).ok()).toBe(true);
            }
            expect(await preventsUnload()).toBe(false);
            // Reopen in the same shell so a retained model can be detected.
            await page.evaluate(async () => {
                const module = '/core/router.js';
                (await import(module)).navigate('/channels/handoff/edit');
            });
            await source.click();
            await expect(value).toHaveValue('saved');
        } finally { release(); }
    });
}
