import type { Page, Request } from '@playwright/test';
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

test('Back and Forward between editors keep a JMS cell on an otherwise clean channel', async ({ page }) => {
    const listener = CASES.find(connector => connector.name === 'JMS Listener')!;
    const channel = makeChannel('handoff', { source: { transportName: listener.name, properties: {
        ...listener.properties(),
        connectionProperties: { '@class': 'linked-hash-map', entry: { string: ['brokerURL', 'saved'] } }
    } } });
    let reads = 0;
    await mockEngine(page, {
        'GET /channels/handoff': () => { reads++; return { channel }; },
        'GET /connectors/jms/templates': { 'linked-hash-map': {} }
    });
    await page.goto('/channels/handoff/edit');
    await page.getByRole('button', { name: 'Open in Wizard', exact: true }).click();
    const guidedSource = page.locator('.wiz-steps').getByRole('button', { name: 'Source', exact: true });
    const value = page.getByPlaceholder('Value', { exact: true });
    await guidedSource.click();
    await value.fill('pending');
    await page.goBack();
    await page.getByRole('tab', { name: 'Source', exact: true }).click();
    await expect(value).toHaveValue('pending');
    await page.goForward();
    await guidedSource.click();
    await expect(value).toHaveValue('pending');
    expect(reads).toBe(1);
});

async function newChannelCommand(page: Page) {
    await page.keyboard.press('Control+k');
    await page.locator('.cmdk-field input').fill('>New Channel');
    await page.locator('.cmdk-opt').filter({ hasText: /New Channel \(Wizard\)/ }).click();
}

test('history resumes the same new channel while a new wizard command starts a separate draft', async ({ page }) => {
    await mockEngine(page);
    await page.goto('/channels/new/guided?fresh=1');
    const name = page.locator('.view-body input').first();
    await name.fill('Draft A');
    await page.getByRole('button', { name: 'Back to Channels', exact: true }).click();
    await page.getByRole('dialog', { name: 'Unsaved channel', exact: true })
        .getByRole('button', { name: 'Cancel', exact: true }).click();
    await page.getByRole('button', { name: 'Classic editor', exact: true }).click();
    await expect(name).toHaveValue('Draft A');
    await name.fill('Updated draft A');
    await page.goBack();
    await expect(page.getByRole('button', { name: 'Classic editor', exact: true })).toBeVisible();
    await expect(name).toHaveValue('Updated draft A');
    await page.goForward();
    await expect(page.getByRole('button', { name: 'Open in Wizard', exact: true })).toBeVisible();
    await expect(name).toHaveValue('Updated draft A');
    await newChannelCommand(page);
    await page.getByRole('dialog', { name: 'Unsaved Changes', exact: true })
        .getByRole('button', { name: "Don't Save", exact: true }).click();
    await expect(page.getByRole('button', { name: 'Classic editor', exact: true })).toBeVisible();
    await expect(name).toHaveValue('');
    await name.fill('Draft B');
    await page.getByRole('button', { name: 'Classic editor', exact: true }).click();
    await expect(name).toHaveValue('Draft B');
    // The first wizard history entry belongs to A. Opening it may not consume B.
    await page.evaluate(() => history.go(-3));
    const leave = page.getByRole('dialog', { name: 'Unsaved Changes', exact: true });
    await leave.getByRole('button', { name: 'Cancel', exact: true }).click();
    await expect(name).toHaveValue('Draft B');
});

for (const kind of ['filter', 'transformer']) {
    test(`browser history returns from the wizard to the same channel's ${kind} with its JMS draft`, async ({ page }) => {
        const listener = CASES.find(connector => connector.name === 'JMS Listener')!;
        const channel = makeChannel('handoff', { source: { transportName: listener.name, properties: {
            ...listener.properties(),
            connectionProperties: { '@class': 'linked-hash-map', entry: { string: ['brokerURL', 'saved'] } }
        } } });
        let reads = 0;
        await mockEngine(page, {
            'GET /channels/handoff': () => { reads++; return { channel }; },
            'GET /connectors/jms/templates': { 'linked-hash-map': {} }
        });
        await page.goto(`/channels/handoff/${kind}/0`);
        const back = page.getByRole('button', { name: 'Back to Channel', exact: true });
        await back.click();
        await page.getByRole('button', { name: 'Open in Wizard', exact: true }).click();
        await page.locator('.wiz-steps').getByRole('button', { name: 'Source', exact: true }).click();
        const value = page.getByPlaceholder('Value', { exact: true });
        await value.fill('pending');
        await page.evaluate(() => history.go(-2));
        await back.click();
        await expect(page.getByRole('tab', { name: 'Source', exact: true })).toHaveAttribute('aria-selected', 'true');
        await expect(value).toHaveValue('pending');
        expect(reads).toBe(1);
    });
}


test('canceling a wizard exit keeps that history entry bound to its original draft', async ({ page }) => {
    await mockEngine(page);
    await page.goto('/channels/new/guided?fresh=1');
    const name = page.locator('.view-body input').first();
    await name.fill('Draft A');
    await page.getByRole('button', { name: 'Classic editor', exact: true }).click();
    await page.getByRole('button', { name: 'Open in Wizard', exact: true }).click();
    await expect(name).toHaveValue('Draft A');
    await page.getByRole('button', { name: 'Back to Channels', exact: true }).click();
    const leave = page.getByRole('dialog', { name: 'Unsaved channel', exact: true });
    await leave.getByRole('button', { name: 'Cancel', exact: true }).click();
    await expect(page).toHaveURL(/\/channels\/new\/guided$/);
    await newChannelCommand(page);
    await leave.getByRole('button', { name: 'Discard', exact: true }).click();
    await expect(name).toHaveValue('');
    await name.fill('Draft B');
    await page.goBack();
    await leave.getByRole('button', { name: 'Cancel', exact: true }).click();
    await expect(name).toHaveValue('Draft B');
});

for (const surface of ['classic', 'wizard', 'filter', 'transformer']) {
    test(`same-channel history closes a superseded ${surface} leave dialog`, async ({ page }) => {
        await mockEngine(page, { 'GET /channels/handoff': { channel: makeChannel('handoff') } });
        const fromWizard = surface === 'classic';
        await page.goto('/channels/handoff/' + (fromWizard ? 'guided' : 'edit'));
        const name = page.locator('.view-body input').first();
        await name.fill('Unsaved handoff');
        if (surface === 'filter' || surface === 'transformer') {
            await page.getByRole('tab', { name: 'Source', exact: true }).click();
            await page.getByRole('button', { name: surface === 'filter' ? 'Edit Filter' : 'Edit Transformer', exact: true }).click();
            await expect(page.getByRole('button', { name: 'Back to Channel', exact: true })).toBeVisible();
        } else {
            await page.getByRole('button', { name: fromWizard ? 'Classic editor' : 'Open in Wizard', exact: true }).click();
            await expect(name).toHaveValue('Unsaved handoff');
        }
        const channels = page.getByRole('button', { name: 'Channels', exact: true });
        await channels.click();
        const dialog = page.getByRole('dialog');
        await expect(dialog).toBeVisible();
        await page.evaluate(() => history.go(-2));
        await expect(page.getByRole('button', { name: fromWizard ? 'Classic editor' : 'Open in Wizard', exact: true })).toBeVisible();
        await expect(dialog).toHaveCount(0);
        if (!fromWizard) await page.getByRole('tab', { name: 'Summary', exact: true }).click();
        await expect(name).toHaveValue('Unsaved handoff');
        await channels.click();
        await expect(dialog).toContainText(/save/i);
    });
}

for (const view of ['guided', 'edit']) {
    test(`Back during a pending leave-save preserves the guard for later edits in ${view}`, async ({ page }) => {
        const id = 'leave-save-back';
        let channel = makeChannel(id);
        const writes: string[] = [];
        let release!: () => void;
        const response = new Promise<void>(done => { release = done; });
        await mockEngine(page, {
            [`GET /channels/${id}`]: () => ({ channel }),
            [`PUT /channels/${id}`]: async (request: Request) => {
                channel = request.postDataJSON().channel;
                writes.push(channel.name);
                await response;
                return true;
            }
        });
        try {
            await page.goto(`/channels/${id}/${view}`);
            const name = page.locator('.view-body').getByRole('textbox').first();
            const leave = page.getByRole('button', { name: 'Back to Channels', exact: true });
            const save = page.getByRole('dialog').getByRole('button', { name: view === 'edit' ? 'Save Changes' : 'Save', exact: true });
            await name.fill('Written edit');
            await leave.click();
            await save.click();
            await expect.poll(() => writes).toEqual(['Written edit']);
            await page.goBack();
            await expect(page).toHaveURL(new RegExp(`/${id}/${view}$`));
            release();
            await expect(page.getByRole('status').filter({ hasText: /saving/i })).toHaveCount(0);
            await name.fill('Next unsaved edit');
            await leave.click();
            await save.click();
            await expect(leave).toHaveCount(0);
            await expect(page).toHaveURL(/\/channels$/);
            expect(writes).toEqual(['Written edit', 'Next unsaved edit']);
        } finally { release(); }
    });
}
