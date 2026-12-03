import { test, expect } from './base.js';
import type { Request } from '@playwright/test';
import { mockEngine } from './mock.js';

for (const kind of ['channel', 'alert'] as const) {
    for (const multiple of [false, true]) {
        test(`${kind} deletion names exactly the confirmed targets (${multiple ? 'multiple' : 'single'})`, async ({ page }) => {
            const names = kind === 'channel' ? ['Demo Started', 'Demo Stopped'] : ['Error Alert', 'Deploy Alert'];
            const ids = kind === 'channel' ? ['c-started', 'c-stopped'] : ['al-1', 'al-2'];
            const removed: string[] = [];
            await mockEngine(page, {
                [`DELETE /${kind}s/*`]: (request: any) => {
                    removed.push(new URL(request.url()).pathname.split('/').pop()!);
                    return '';
                }
            });
            await page.goto(`/${kind}s`);
            await page.getByText(names[0], { exact: true }).click();
            if (multiple) await page.getByText(names[1], { exact: true }).click({ modifiers: ['ControlOrMeta'] });
            const open = () => page.getByRole('button', { name: `Delete ${kind === 'channel' ? 'Channel' : 'Alert'}`, exact: true }).click();
            await open();
            const dialog = page.getByRole('dialog', { name: `Delete ${kind}s`, exact: true });
            await expect(dialog).toContainText(`"${names[0]}"`);
            if (multiple) await expect(dialog).toContainText(`"${names[1]}"`);
            else await expect(dialog).not.toContainText(names[1]);
            await expect(dialog).toContainText('This cannot be undone.');
            expect(removed).toEqual([]);
            await dialog.getByRole('button', { name: 'Cancel', exact: true }).click();
            await expect(dialog).toHaveCount(0);
            expect(removed).toEqual([]);
            await open();
            await dialog.getByRole('button', { name: 'Delete', exact: true }).click();
            await expect.poll(() => removed).toEqual(multiple ? ids : [ids[0]]);
        });
    }
}

test('channel context-menu deletion lists its captured selection', async ({ page }) => {
    await mockEngine(page);
    await page.goto('/channels');
    await page.getByText('Demo Started', { exact: true }).click();
    await page.getByText('Demo Stopped', { exact: true }).click({ modifiers: ['ControlOrMeta'] });
    await page.getByText('Demo Stopped', { exact: true }).click({ button: 'right' });
    await page.getByRole('menuitem', { name: 'Delete Channel', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'Delete channels', exact: true });
    await expect(dialog).toContainText('"Demo Started"');
    await expect(dialog).toContainText('"Demo Stopped"');
    await dialog.getByRole('button', { name: 'Cancel', exact: true }).click();
});

function channelStatus(channelId: string, name: string, destinationId: number, errors = 1) {
    return {
        channelId, name, statusType: 'CHANNEL', state: 'STARTED',
        childStatuses: { dashboardStatus: [
            { channelId, metaDataId: 0, name: 'Source', statusType: 'SOURCE_CONNECTOR', state: 'STARTED' },
            { channelId, metaDataId: destinationId, name: `${name} destination`, statusType: 'DESTINATION_CONNECTOR', state: 'STARTED',
                statistics: { entry: [
                    { 'com.mirth.connect.donkey.model.message.Status': 'ERROR', long: errors },
                    { 'com.mirth.connect.donkey.model.message.Status': 'SENT', long: 17 }
                ] } },
            { channelId, metaDataId: 12, name: 'Archive', statusType: 'DESTINATION_CONNECTOR', state: 'STARTED' }
        ] }
    };
}

for (const cards of [false, true]) {
    test(`clear statistics resets only the chosen counters across selected channels and connectors in ${cards ? 'card' : 'table'} view`, async ({ page }) => {
        const writes: Request[] = [];
        await mockEngine(page, {
            'GET /channels/statuses': () => ({ list: { dashboardStatus: [
                channelStatus('first', 'First channel', 7, writes.length ? 0 : 1),
                channelStatus('second', 'Second channel', 3, writes.length ? 0 : 1),
                channelStatus('third', 'Third channel', 5)
            ] } }),
            'POST /channels/_clearStatistics': (request: Request) => { writes.push(request); return ''; }
        });
        await page.goto('/dashboard');
        if (cards) await page.getByRole('button', { name: 'Card view', exact: true }).click();
        const destination = page.getByRole('row').filter({ has: page.getByText('First channel destination', { exact: true }) });
        if (!cards) {
            await page.getByRole('row').filter({ has: page.getByText('First channel', { exact: true }) }).locator('.twisty').click();
            await expect(destination.locator('.cell-flag-err')).toHaveText('1');
        }
        await page.getByText('First channel', { exact: true }).click();
        await page.getByText('Second channel', { exact: true }).click({ modifiers: ['ControlOrMeta'] });
        const open = page.getByRole('button', { name: 'Clear Statistics', exact: true });
        await open.click();
        const dialog = page.getByRole('dialog', { name: 'Clear Statistics', exact: true });
        await expect(dialog).toContainText('"First channel"');
        await expect(dialog).toContainText('"Second channel"');
        await expect(dialog).not.toContainText('Third channel');
        const clear = dialog.getByRole('button', { name: 'Clear', exact: true });
        const errors = dialog.getByRole('checkbox', { name: 'Errored', exact: true });
        await expect(dialog.getByRole('checkbox')).toHaveCount(4);
        await expect(dialog.getByRole('checkbox', { checked: true })).toHaveCount(0);
        await clear.click();
        const warning = page.getByRole('dialog', { name: 'Warning', exact: true });
        await expect(warning).toContainText('Select at least one statistic to clear');
        await warning.getByRole('button', { name: 'Close', exact: true }).last().click();
        await expect(dialog).toBeVisible();
        expect(writes).toHaveLength(0);

        await errors.check();
        await dialog.getByRole('button', { name: 'Invert Selection' }).click();
        await expect(errors).not.toBeChecked();
        await expect(dialog.getByRole('checkbox', { checked: true })).toHaveCount(3);
        await dialog.getByRole('button', { name: 'Cancel', exact: true }).click();
        await expect(dialog).toHaveCount(0);
        expect(writes).toHaveLength(0);

        await open.click();
        await expect(dialog.getByRole('checkbox', { checked: true })).toHaveCount(0);
        await errors.check();
        await clear.click();
        await expect(dialog).toHaveCount(0);
        expect(writes).toHaveLength(1);
        expect(writes[0].headers()['content-type']).toContain('application/xml');
        expect(Object.fromEntries(new URL(writes[0].url()).searchParams)).toEqual({
            received: 'false', filtered: 'false', sent: 'false', error: 'true'
        });
        expect(writes[0].postData()).toBe('<map>'
            + '<entry><string>first</string><list><null/><int>0</int><int>7</int><int>12</int></list></entry>'
            + '<entry><string>second</string><list><null/><int>0</int><int>3</int><int>12</int></list></entry></map>');
        if (cards) {
            await page.getByRole('radio', { name: 'Lifetime' }).click();
            await expect(open).toHaveCount(0);
            await page.getByText('First channel', { exact: true }).click({ button: 'right' });
            await expect(page.getByRole('menuitem', { name: 'View Messages' })).toBeVisible();
            await expect(page.getByRole('menuitem', { name: 'Clear Statistics' })).toHaveCount(0);
        } else {
            await expect(destination.locator('.cell-flag-err')).toHaveCount(0);
            await expect(destination.getByRole('gridcell', { name: '17', exact: true })).toBeVisible();
        }
    });
}

for (const surface of ['channel', 'group', 'card']) {
    test(`clear statistics uses the current ${surface} menu targets when opening the picker`, async ({ page }) => {
        await page.clock.install();
        const primary = channelStatus('primary', 'Original name', 7);
        const departed = channelStatus('departed', 'Departed', 3);
        const incoming = channelStatus('incoming', 'Incoming', 5);
        let statuses = [primary, departed, incoming];
        let groupMembers = [primary, departed];
        const writes: Request[] = [];
        await mockEngine(page, {
            'GET /channels/statuses': () => ({ list: { dashboardStatus: statuses } }),
            'GET /channelgroups': () => ({ list: { channelGroup: {
                id: 'group', name: 'Processing', channels: { channel: groupMembers.map(ch => ({ id: ch.channelId })) }
            } } }),
            'POST /channels/_clearStatistics': (request: Request) => { writes.push(request); return ''; }
        });
        await page.goto('/dashboard');
        if (surface === 'card') await page.getByRole('button', { name: 'Card view', exact: true }).click();
        const byName = (name: string) => page.getByText(name, { exact: true });
        if (surface === 'group') {
            await page.evaluate(async () => {
                const store = await import(String('/core/store.js'));
                store.on('dashboard:selection', (rows: { channelId: string; name: string }[]) => {
                    (window as any).__lastSelection = rows.map(row => [row.channelId, row.name]).sort();
                });
            });
            await page.locator('tr', { hasText: '[Processing]' }).click({ button: 'right' });
        } else {
            await byName(primary.name).click();
            await byName(departed.name).click({ modifiers: ['ControlOrMeta'] });
            await byName(primary.name).click({ button: 'right' });
        }
        const menu = page.getByRole('menuitem', { name: 'Clear Statistics', exact: true });
        await expect(menu).toBeVisible();

        const updated = channelStatus('primary', 'Current name', 17);
        // A moved member still exists on the dashboard. A removed channel drops out of an explicit selection.
        statuses = surface === 'group' ? [updated, departed, incoming] : [updated, incoming];
        groupMembers = [updated, incoming];
        await page.clock.fastForward(21_000);
        await expect(byName(updated.name)).toBeVisible();
        if (surface === 'group') {
            const members = page.locator('tr:has-text("[Processing]") ~ tr');
            await expect(members.filter({ has: byName(incoming.name) })).toBeVisible();
        }
        await menu.click();
        const dialog = page.getByRole('dialog', { name: 'Clear Statistics', exact: true });
        await expect(dialog).toContainText(updated.name);
        await expect(dialog).not.toContainText(departed.name);
        if (surface === 'group') {
            await expect(dialog).toContainText(incoming.name);
            await dialog.getByRole('button', { name: 'Cancel', exact: true }).click();
            const selected = page.getByRole('row', { selected: true });
            await expect(selected).toHaveCount(2);
            await expect(selected.filter({ has: byName(updated.name) })).toBeVisible();
            await expect(selected.filter({ has: byName(incoming.name) })).toBeVisible();
            expect(await page.evaluate(() => (window as any).__lastSelection)).toEqual([
                [incoming.channelId, incoming.name], [updated.channelId, updated.name]
            ]);
            await page.getByRole('button', { name: 'Clear Statistics', exact: true }).click();
            await expect(dialog).toContainText(incoming.name);
            await expect(dialog).toContainText(updated.name);
            await expect(dialog).not.toContainText(departed.name);
            await dialog.getByRole('button', { name: 'Cancel', exact: true }).click();
            await page.locator('tr', { hasText: '[Processing]' }).click({ button: 'right' });
            await menu.click();
            await expect(dialog).toBeVisible();
        } else {
            await expect(dialog).not.toContainText(incoming.name);
        }

        // Subsequent polls may change the rows, but the picker has already named its targets.
        statuses = [channelStatus('primary', 'Changed after opening', 27)];
        groupMembers = statuses;
        await page.clock.fastForward(21_000);
        await expect(byName('Changed after opening')).toBeVisible();
        await dialog.getByRole('checkbox', { name: 'Errored' }).check();
        await dialog.getByRole('button', { name: 'Clear', exact: true }).click();
        await expect(dialog).toHaveCount(0);
        expect(writes).toHaveLength(1);
        const entries = writes[0].postData()!.match(/<entry>.*?<\/entry>/g);
        const primaryEntry = '<entry><string>primary</string><list><null/><int>0</int><int>17</int><int>12</int></list></entry>';
        const incomingEntry = '<entry><string>incoming</string><list><null/><int>0</int><int>5</int><int>12</int></list></entry>';
        expect(entries?.sort()).toEqual(surface === 'group' ? [incomingEntry, primaryEntry] : [primaryEntry]);
    });
}

test('clear statistics resolves a connector menu by its current channel and metadata ID', async ({ page }) => {
    await page.clock.install();
    let channel = channelStatus('primary', 'Original', 7);
    const writes: Request[] = [];
    await mockEngine(page, {
        'GET /channels/statuses': () => ({ list: { dashboardStatus: channel } }),
        'POST /channels/_clearStatistics': (request: Request) => { writes.push(request); return ''; }
    });
    await page.goto('/dashboard');
    await page.getByRole('row').filter({ has: page.getByText('Original', { exact: true }) }).locator('.twisty').click();
    const menu = page.getByRole('menuitem', { name: 'Clear Statistics', exact: true });
    const dialog = page.getByRole('dialog', { name: 'Clear Statistics', exact: true });
    await page.getByText('Original destination', { exact: true }).click({ button: 'right' });
    channel = channelStatus('primary', 'Renamed', 7);
    await page.clock.fastForward(21_000);
    const connector = page.getByText('Renamed destination', { exact: true });
    await expect(connector).toBeVisible();
    await menu.click();
    await expect(dialog).toContainText('Renamed destination');
    await dialog.getByRole('button', { name: 'Cancel', exact: true }).click();

    await connector.click({ button: 'right' });
    channel = channelStatus('primary', 'Replacement', 17);
    channel.childStatuses.dashboardStatus[1].name = 'Renamed destination';
    await page.clock.fastForward(21_000);
    await expect(page.getByText('Replacement', { exact: true })).toBeVisible();
    await menu.click();
    await expect(menu).toHaveCount(0);
    await expect(dialog).toHaveCount(0);
    expect(writes).toHaveLength(0);
});

test('clear statistics scopes the connector task and context menu to a single connector', async ({ page }) => {
    const writes: Request[] = [];
    await mockEngine(page, {
        'GET /channels/statuses': { list: { dashboardStatus: [
            channelStatus('first', 'First channel', 7), channelStatus('second', 'Second channel', 3)
        ] } },
        'POST /channels/_clearStatistics': (request: Request) => { writes.push(request); return ''; }
    });
    await page.setViewportSize({ width: 1800, height: 900 }); // Keep the statistics range toggle inline.
    await page.goto('/dashboard');
    await page.getByRole('row').filter({ has: page.getByText('First channel', { exact: true }) }).locator('.twisty').click();
    const source = page.getByText('Source', { exact: true });
    const archive = page.getByText('Archive', { exact: true });
    const task = page.getByRole('button', { name: 'Clear Statistics', exact: true });
    const item = page.getByRole('menuitem', { name: 'Clear Statistics', exact: true });
    const clearErrors = async (connector: string) => {
        const dialog = page.getByRole('dialog', { name: 'Clear Statistics', exact: true });
        await expect(dialog).toContainText(connector);
        await expect(dialog).toContainText('First channel');
        await expect(dialog).not.toContainText('Second channel');
        await dialog.getByRole('checkbox', { name: 'Errored', exact: true }).check();
        await dialog.getByRole('button', { name: 'Clear', exact: true }).click();
        await expect(dialog).toHaveCount(0);
    };
    await source.click();
    await task.click();
    await clearErrors('Source');

    await page.getByText('Second channel', { exact: true }).click();
    await archive.click({ button: 'right' });
    await item.click();
    await clearErrors('Archive');
    await expect(page.getByRole('row', { selected: true })).toContainText('Archive');
    expect(writes.map(r => r.postData())).toEqual([
        '<map><entry><string>first</string><list><int>0</int></list></entry></map>',
        '<map><entry><string>first</string><list><int>12</int></list></entry></map>'
    ]);
    for (const write of writes) {
        expect(Object.fromEntries(new URL(write.url()).searchParams)).toEqual({
            received: 'false', filtered: 'false', sent: 'false', error: 'true'
        });
    }

    await source.click();
    await page.getByRole('radio', { name: 'Lifetime' }).click();
    await expect(task).toHaveCount(0);
    await archive.click({ button: 'right' });
    await expect(page.getByRole('menuitem', { name: 'Refresh', exact: true })).toBeVisible();
    await expect(item).toHaveCount(0);
    await page.keyboard.press('Escape');
    await page.getByRole('radio', { name: 'Current' }).click();
    await expect(task).toBeVisible();
    await page.evaluate(async () => {
        const { platform } = await import(String('@oie/web-shell'));
        platform.setAuthorizationController({ checkTask: (group: string, action: string) =>
            group !== 'dashboard' || action !== 'doClearStats' });
    });
    await page.getByText('First channel destination', { exact: true }).click();
    await expect(task).toHaveCount(0);
    await archive.click({ button: 'right' });
    await expect(page.getByRole('menuitem', { name: 'Refresh', exact: true })).toBeVisible();
    await expect(item).toHaveCount(0);
});

test('clear statistics keeps the choices and original targets for retry after an engine failure', async ({ page }) => {
    const writes: Request[] = [];
    const sourceOnly = {
        channelId: 'source-only', name: 'Source only', state: 'STARTED',
        childStatuses: { dashboardStatus: {
            channelId: 'source-only', metaDataId: 0, name: 'Source', statusType: 'SOURCE_CONNECTOR', state: 'STARTED'
        } }
    };
    await mockEngine(page, {
        'GET /channels/statuses': () => ({ list: {
            dashboardStatus: writes.length ? channelStatus('source-only', 'Redeployed with destination', 19) : sourceOnly
        } }),
        'POST /channels/_clearStatistics': (request: Request) => {
            writes.push(request);
            return writes.length === 1 ? { __status: 500, body: 'Unable to clear statistics' } : '';
        }
    });
    await page.goto('/dashboard');
    await page.getByText('Source only', { exact: true }).click({ button: 'right' });
    await page.getByRole('menuitem', { name: 'Clear Statistics', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'Clear Statistics', exact: true });
    const received = dialog.getByRole('checkbox', { name: 'Received', exact: true });
    const clear = dialog.getByRole('button', { name: 'Clear', exact: true });
    await received.check();
    await clear.click();
    const error = page.getByRole('dialog', { name: 'Error', exact: true });
    await expect(error).toContainText('Clear statistics failed');
    await error.getByRole('button', { name: 'Close', exact: true }).last().click();
    await expect(page.getByText('Redeployed with destination', { exact: true })).toBeVisible();
    await expect(received).toBeChecked();
    await clear.click();
    await expect(dialog).toHaveCount(0);
    expect(writes).toHaveLength(2);
    expect(writes[0].postData()).toBe('<map><entry><string>source-only</string><list><null/><int>0</int></list></entry></map>');
    expect(writes[1].url()).toBe(writes[0].url());
    expect(writes[1].postData()).toBe(writes[0].postData());
});

test('remove-all confirmation names only the channels included by the running-channel option', async ({ page }) => {
    const removed: string[] = [];
    await mockEngine(page, {
        'DELETE /channels/*/messages/_removeAll?clearStatistics=true&restartRunningChannels=false': (request: any) => {
            removed.push(new URL(request.url()).pathname.split('/')[3]);
            return '';
        }
    });
    await page.goto('/dashboard');
    await page.getByText('Demo Started', { exact: true }).click();
    await page.getByText('Demo Stopped', { exact: true }).click({ modifiers: ['ControlOrMeta'] });
    await page.getByRole('button', { name: 'Remove All Messages', exact: true }).click();
    const options = page.getByRole('dialog', { name: 'Remove All Messages', exact: true }).first();
    await expect(options).toContainText('"Demo Started"');
    await expect(options).toContainText('"Demo Stopped"');
    await options.getByRole('button', { name: 'Remove All', exact: true }).click();
    const confirmation = page.getByRole('dialog', { name: 'Remove All Messages', exact: true }).last();
    await expect(confirmation).toContainText('channel "Demo Stopped"');
    await expect(confirmation).not.toContainText('Demo Started');
    await confirmation.getByRole('textbox').fill('REMOVEALL');
    await confirmation.getByRole('button', { name: 'OK', exact: true }).click();
    await expect.poll(() => removed).toEqual(['c-stopped']);
});

test('a large deletion selection keeps every full name readable and the actions visible', async ({ page }, testInfo) => {
    const channels = Array.from({ length: 200 }, (_, index) => ({
        '@version': '4.6.0', id: `channel-${index}`, name: `Channel${String(index).padStart(3, '0')}${'x'.repeat(30)}`, revision: 1
    }));
    await mockEngine(page, { 'GET /channels': { list: { channel: channels } } });
    await page.goto('/channels');
    await page.getByText(channels[0].name, { exact: true }).click();
    await page.getByText(channels[199].name, { exact: true }).click({ modifiers: ['Shift'] });
    await page.getByRole('button', { name: 'Delete Channel', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'Delete channels', exact: true });
    for (const channel of channels) await expect(dialog).toContainText(channel.name);
    for (const width of [1280, 420]) {
        await page.setViewportSize({ width, height: 800 });
        await expect(dialog.getByRole('button', { name: 'Cancel', exact: true })).toBeInViewport();
        await expect(dialog.getByRole('button', { name: 'Delete', exact: true })).toBeInViewport();
        const bounds = await dialog.boundingBox();
        expect(bounds!.x).toBeGreaterThanOrEqual(0);
        expect(bounds!.x + bounds!.width).toBeLessThanOrEqual(width);
        expect(await dialog.locator('.modal-body').evaluate(body => body.scrollWidth <= body.clientWidth)).toBe(true);
        expect(await dialog.locator('.modal-body').evaluate(body => body.scrollHeight > body.clientHeight)).toBe(true);
        expect(await dialog.locator('.modal-body').evaluate(body => { body.scrollTop = body.scrollHeight; return body.scrollTop > 0; })).toBe(true);
        expect(await dialog.evaluate(element => {
            const rect = element.getBoundingClientRect();
            return element.contains(document.elementFromPoint(rect.left + 24, rect.top + 80));
        })).toBe(true);
        if (testInfo.project.name === 'ui') await page.screenshot({ path: testInfo.outputPath(`delete-channels-${width}.png`) });
    }
    await dialog.getByRole('button', { name: 'Cancel', exact: true }).click();
});

for (const fallback of [false, true]) {
    test(`F06: ${fallback ? 'DOM fallback' : 'Radix'} dialog serializes async actions and defers dismissal`, async ({ page }) => {
        await mockEngine(page);
        await page.goto('/users');
        await expect(page.getByRole('button', { name: 'New User', exact: true })).toBeVisible();
        await page.evaluate(async fallback => {
            const ui = await import(String('/core/ui.js'));
            if (fallback) ui.setDialogRenderer(null);
            const state: any = (window as any).__dialogTest = { calls: 0, release: null };
            ui.modal({ title: 'Pending operation', body: ui.h('input', { value: 'Submitted' }), buttons: [
                { label: 'Cancel' }, { label: 'Execute', primary: true, onClick: async () => {
                    state.calls++;
                    await new Promise(resolve => { state.release = resolve; });
                    return false;
                } },
            ] });
        }, fallback);
        const dialog = page.getByRole('dialog', { name: 'Pending operation', exact: true });
        const execute = dialog.getByRole('button', { name: 'Execute', exact: true });
        await execute.evaluate(button => { (button as HTMLButtonElement).click(); (button as HTMLButtonElement).click(); });
        await expect(dialog.getByRole('status')).toContainText('Working');
        await execute.press('Enter');
        await page.keyboard.press('Escape');
        await dialog.getByRole('button', { name: 'Cancel', exact: true }).evaluate(button => (button as HTMLButtonElement).click());
        await dialog.getByRole('button', { name: 'Close', exact: true }).evaluate(button => (button as HTMLButtonElement).click());
        await expect(dialog).toBeVisible();
        expect(await page.evaluate(() => (window as any).__dialogTest.calls)).toBe(1);
        expect(await dialog.locator('input').evaluate(input => !!input.closest('[inert]'))).toBe(true);
        await page.evaluate(() => (window as any).__dialogTest.release());
        await expect(dialog).not.toHaveAttribute('aria-busy');
        await expect(dialog.locator('input')).toHaveValue('Submitted');
        await page.keyboard.press('Escape');
        await expect(dialog).toHaveCount(0);
    });
}
