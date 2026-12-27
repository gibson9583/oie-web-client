import { test, expect } from './base.js';
import type { Page } from '@playwright/test';
import { mockEngine } from './mock.js';
import { CASES as CONNECTOR_CASES, makeChannel } from './connector-fixtures.js';
import {
    CHANNEL_FIXTURES, CHANNEL_ID, CUSTOM_RESPONSE_RULE, FULL_CHANNEL, customResponseChannel, customResponseFixtures,
} from './channel-editor-fixture.js';

const CUSTOM_RESPONSE_STEP = 'com.example.responses.CustomStep';
const responseSelect = (page: Page) => page.locator('.field:has(> label:text-is("Response")) select');

test.describe('Channel editor', () => {
    test.beforeEach(async ({ page }) => {
        await mockEngine(page, CHANNEL_FIXTURES);
    });

    /* The Set Dependencies dialog had no coverage at all, which is how a broken
       reference to the modal's DOM node survived in it. Its three panels are
       still built with h(); only the strip is Radix, and it renders a panel on
       activation and drops it on leave. */
    test('Set Dependencies opens a three-tab dialog that swaps panels on switch', async ({ page }) => {
        await page.goto(`/channels/${CHANNEL_ID}/edit`);
        await page.getByRole('button', { name: 'Set Dependencies', exact: true }).click();

        const dialog = page.getByRole('dialog');
        await expect(dialog.getByText('Channel Dependencies')).toBeVisible();

        const list = dialog.getByRole('tablist', { name: 'Channel dependency sections' });
        const libraries = list.getByRole('tab', { name: 'Code Template Libraries', exact: true });
        await expect(libraries).toHaveAttribute('aria-selected', 'true');

        // Only the active panel is in the document — that is tabs()' behaviour,
        // which these panels depend on to redraw from the working model.
        await expect(dialog.getByRole('tabpanel')).toHaveCount(1);

        const deps = list.getByRole('tab', { name: 'Deploy/Start Dependencies', exact: true });
        await deps.click();
        await expect(deps).toHaveAttribute('aria-selected', 'true');
        await expect(libraries).toHaveAttribute('aria-selected', 'false');
        await expect(dialog.getByText('This channel depends upon:')).toBeVisible();
        await expect(dialog.getByRole('tabpanel')).toHaveCount(1);

        // Arrow keys work the strip, which the hand-written one also did — this
        // is the guarantee that survives swapping the implementation.
        await deps.focus();
        await page.keyboard.press('Home');
        await expect(libraries).toHaveAttribute('aria-selected', 'true');
    });

    test('disabling the only enabled destination is refused (issue #57)', async ({ page }) => {
        // Swing parity (ChannelSetup.disableDestination): the last enabled
        // destination cannot be disabled, so the channel never reaches a state
        // with nothing to dispatch to.
        await page.goto(`/channels/${CHANNEL_ID}/edit`);
        await page.getByRole('tab', { name: 'Destinations', exact: true }).click();
        const status = page.locator('.status-cell', { hasText: 'Enabled' });
        await expect(status).toBeVisible();

        await page.getByRole('cell', { name: 'Channel Writer', exact: true }).click({ button: 'right' });
        await page.getByRole('menu').getByRole('menuitem', { name: 'Disable Destination' }).click();

        // Warn-level toasts open the detail dialog (core/ui toast()), not a corner toast.
        const warning = page.locator('.modal', { hasText: 'At least one destination must be enabled' });
        await expect(warning).toBeVisible();
        await warning.locator('.btn-primary', { hasText: 'Close' }).click();
        await expect(warning).toBeHidden();
        // Still enabled, and the channel was not dirtied.
        await expect(status).toBeVisible();
        await expect(page.getByRole('button', { name: 'Save Changes', exact: true })).toHaveCount(0);
    });

    test('Back to Channel remembers the tab that reopened a filter from history', async ({ page }) => {
        await page.goto(`/channels/${CHANNEL_ID}/edit`);
        await page.getByRole('tab', { name: 'Source', exact: true }).click();
        await page.getByRole('button', { name: /^Edit Filter/ }).click();
        const back = page.getByRole('button', { name: 'Back to Channel', exact: true });
        await expect(back).toBeVisible();
        await page.goBack();
        await page.getByRole('tab', { name: 'Scripts', exact: true }).click();
        await page.goForward();
        await back.click();
        await expect(page.getByRole('tab', { name: 'Scripts', selected: true })).toBeVisible();
    });

    // The Tags field commits on the native change event only (Enter / blur /
    // datalist pick). A regression to React's per-keystroke onChange mints a
    // junk tag for every character typed and clears the input mid-word.
    test('Tags field commits a tag on Enter, not per keystroke', async ({ page }) => {
        let putBody: any = null;
        await page.route((url) => url.pathname === `/api/channels/${CHANNEL_ID}`, async (route) => {
            const req = route.request();
            if (req.method() === 'PUT') { putBody = req.postData(); return route.fulfill({ status: 200, contentType: 'text/plain', body: 'true' }); }
            return route.fallback();
        });
        await page.goto(`/channels/${CHANNEL_ID}/edit`);

        // Type character by character (real per-keystroke input events): no chip
        // may appear and the typed text must survive until the commit.
        const tagInput = page.getByPlaceholder('Add tag…');
        await tagInput.pressSequentially('prod');
        await expect(page.getByTitle('Remove tag')).toHaveCount(0);
        await expect(tagInput).toHaveValue('prod');

        // Enter commits: exactly one chip, input cleared, channel dirty.
        await tagInput.press('Enter');
        await expect(page.getByTitle('Remove tag')).toHaveCount(1);
        await expect(tagInput).toHaveValue('');

        // The one committed tag round-trips into the saved channel.
        await page.getByRole('button', { name: 'Save Changes', exact: true }).click();
        await expect.poll(() => putBody, { timeout: 8000 }).not.toBeNull();
        const tags = JSON.parse(putBody).channel.exportData.channelTags.channelTag;
        expect(tags).toHaveLength(1);
        expect(tags[0].name).toBe('prod');
        expect(tags[0].channelIds.string).toContain(CHANNEL_ID);
    });

    // Importing a connector of the SAME transport must rebind the settings panel.
    // The transport doesn't change, so nothing remounts unless the panel host also
    // keys off the properties object — regressed, the panel keeps showing the
    // pre-import values and edits write to a detached object (lost on save).
    test('same-transport Import Connector adds a destination and rebinds the settings panel', async ({ page }) => {
        const ID = 'tcp-rebind';
        const tcp = CONNECTOR_CASES.find((c) => c.name === 'TCP Sender');
        const channel = makeChannel(ID, { destination: { transportName: 'TCP Sender', properties: tcp!.properties() } });
        await mockEngine(page, { [`GET /channels/${ID}`]: { channel } });
        let putBody: any = null;
        await page.route((url) => url.pathname === `/api/channels/${ID}`, async (route) => {
            const req = route.request();
            if (req.method() === 'PUT') { putBody = req.postData(); return route.fulfill({ status: 200, contentType: 'text/plain', body: 'true' }); }
            return route.fallback();
        });

        await page.goto(`/channels/${ID}/edit`);
        await page.getByRole('tab', { name: 'Destinations', exact: true }).click();
        await expect(page.locator('[data-fkey="remoteAddress"]')).toHaveValue('127.0.0.1');

        // Import a TCP Sender export (same transport, different values).
        const imported = { connector: { transportName: 'TCP Sender', mode: 'DESTINATION',
            properties: { ...tcp!.properties(), remoteAddress: '10.9.9.9', remotePort: '9999' } } };
        const chooser = page.waitForEvent('filechooser');
        await page.getByRole('button', { name: 'Import Connector', exact: true }).click();
        await (await chooser).setFiles({ name: 'conn.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(imported)) });

        // The panel rebinds to the newly appended destination despite the unchanged transport.
        await expect(page.locator('[data-fkey="remoteAddress"]')).toHaveValue('10.9.9.9');

        // Edits after the import reach the live object — both survive the save.
        await page.locator('[data-fkey="remotePort"]').fill('7777');
        await page.getByRole('button', { name: 'Save Changes', exact: true }).click();
        await expect.poll(() => putBody, { timeout: 8000 }).not.toBeNull();
        const destinations = JSON.parse(putBody).channel.destinationConnectors.connector;
        expect(destinations).toHaveLength(2);
        expect(destinations[0].properties).toEqual(tcp!.properties());
        expect(destinations[1].metaDataId).toBe(2);
        const sent = destinations[1].properties;
        expect(sent.remoteAddress).toBe('10.9.9.9');
        expect(sent.remotePort).toBe('7777');
    });

    test('Source Response preserves escaped JavaScript keys through selection, save and reload', async ({ page }) => {
        let channel = structuredClone(FULL_CHANNEL);
        channel.postprocessingScript = [
            String.raw`responseMap.put('r\u0065ply' /* ACK key */, 'x');`,
            String.raw`responseMap.put('line\nbreak', 'x');`,
            String.raw`$r('trail\\', 'x');`,
        ].join('\n');
        const savedKeys: string[] = [];
        await mockEngine(page, {
            ...CHANNEL_FIXTURES,
            [`GET /channels/${CHANNEL_ID}`]: () => ({ channel }),
            [`PUT /channels/${CHANNEL_ID}`]: (request: any) => {
                channel = request.postDataJSON().channel;
                savedKeys.push(channel.sourceConnector.properties.sourceConnectorProperties.responseVariable);
                return true;
            },
        });
        await page.goto(`/channels/${CHANNEL_ID}/edit`);
        await page.getByRole('tab', { name: 'Source', exact: true }).click();
        for (const key of ['reply', 'line\nbreak', 'trail\\']) {
            await responseSelect(page).selectOption(key);
            await expect(responseSelect(page)).toHaveValue(key);
            await page.getByRole('button', { name: 'Save Changes', exact: true }).click();
            await expect.poll(() => savedKeys.at(-1)).toBe(key);
            await expect(page.locator('.toast-msg', { hasText: 'Saved Round Trip Channel' })).toBeVisible();
            await page.reload();
            await page.getByRole('tab', { name: 'Source', exact: true }).click();
            await expect(responseSelect(page)).toHaveValue(key);
        }
        expect(savedKeys).toEqual(['reply', 'line\nbreak', 'trail\\']);
    });

    test('Source Response exact-name reads preserve list clones and reject invalid, failed or expired XML', async ({ page }) => {
        const channel = structuredClone(FULL_CHANNEL);
        channel.sourceConnector.properties.sourceConnectorProperties.responseVariable = '1.0';
        const mapper = 'com.mirth.connect.plugins.mapper.MapperStep';
        channel.sourceConnector.transformer.elements = { [mapper]: [
            { scope: 'RESPONSE', variable: '1e3', sequenceNumber: 0 },
            { scope: 'RESPONSE', variable: 'null', sequenceNumber: 1 },
        ] };
        let mode = 'success', xmlReads = 0;
        let release = () => {};
        let pending: Promise<void> | undefined;
        const writes: any[] = [];
        await mockEngine(page, {
            ...CHANNEL_FIXTURES, 'GET /channels': { list: { channel } },
            [`GET /channels/${CHANNEL_ID}`]: async (request: any) => {
                expect(request.headers().accept).toBe('application/xml');
                xmlReads++;
                if (pending) await pending;
                if (mode === 'failure') return { __status: 503, body: 'XML unavailable' };
                if (mode === 'invalid') return '<channel><';
                return { channel };
            },
            'POST /channels': (request: any) => { writes.push(request.postDataJSON().channel); return true; },
        });
        await page.goto(`/channels/${CHANNEL_ID}/edit`);
        await expect(page.getByRole('tab', { name: 'Source', exact: true })).toBeVisible();
        const cloned = await page.evaluate(async () => {
            const api = await import(String('/core/api.js'));
            const [channel] = await api.channels.list();
            await api.channels.create({ ...channel, id: 'cloned' });
            return channel;
        });
        expect(cloned.sourceConnector.properties.sourceConnectorProperties.responseVariable).toBe('1.0');
        expect(writes[0].sourceConnector.transformer.elements[mapper].map((step: any) => step.variable)).toEqual(['1e3', 'null']);
        for (mode of ['invalid', 'failure']) {
            const error = await page.evaluate(async id => {
                try { await (await import(String('/core/api.js'))).channels.get(id); return ''; }
                catch (error: any) { return error.message; }
            }, CHANNEL_ID);
            expect(error).toMatch(mode === 'failure' ? /XML unavailable/ : /XML/i);
        }
        mode = 'success';
        pending = new Promise<void>(resolve => { release = resolve; });
        const before = xmlReads;
        const read = page.evaluate(async id => {
            try { await (await import(String('/core/api.js'))).channels.get(id); return ''; }
            catch (error: any) { return error.message; }
        }, CHANNEL_ID);
        try {
            await expect.poll(() => xmlReads).toBeGreaterThan(before);
            await page.evaluate(async () => (await import(String('/core/engine-fetch.js'))).discardEngineResponses());
        } finally { release(); }
        expect(await read).toMatch(/previous session/);
    });

    test('Source Response discovers custom server elements from unsaved edits and deduplicates keys', async ({ page }) => {
        let channel = customResponseChannel();
        const sourceRule = channel.sourceConnector.filter.elements[CUSTOM_RESPONSE_RULE];
        channel.sourceConnector.filter.elements[CUSTOM_RESPONSE_RULE] = [
            sourceRule,
            { ...sourceRule, name: 'Disabled boolean', sequenceNumber: '1', enabled: false, responseKey: 'disabledBoolean' },
            { ...sourceRule, name: 'Disabled string', sequenceNumber: '2', enabled: 'false', responseKey: 'disabledString' },
        ];
        const destination = channel.destinationConnectors.connector[0];
        destination.enabled = false;
        // Keep the channel saveable while verifying discovery from a disabled destination.
        channel.destinationConnectors.connector.push({
            ...structuredClone(FULL_CHANNEL.destinationConnectors.connector[0]), metaDataId: 2, name: 'Enabled sink',
        });
        channel.nextMetaDataId = 3;
        destination.transformer.elements = {
            [CUSTOM_RESPONSE_STEP]: { ...sourceRule, enabled: false, responseKey: 'destAck' },
        };
        destination.responseTransformer.elements = {
            [CUSTOM_RESPONSE_STEP]: { ...sourceRule, enabled: 'false', responseKey: 'responseAck' },
        };
        channel.postprocessingScript = "responseMap.put('localAck', 'x');";
        const requests: any[] = [];
        const writes: any[] = [];
        await mockEngine(page, {
            ...CHANNEL_FIXTURES,
            [`GET /channels/${CHANNEL_ID}`]: () => ({ channel }),
            [`PUT /channels/${CHANNEL_ID}`]: (request: any) => {
                channel = request.postDataJSON().channel;
                writes.push(channel);
                return true;
            },
            ...customResponseFixtures((request: any) => {
                const body = request.postDataJSON();
                requests.push(body);
                const elements: any[] = Object.values(body.list).flat();
                return { responseVariables: [...elements.map(element => element.responseKey), 'localAck', 'd1', 'None', 'destAck'] };
            }),
        });
        // A custom plugin without a web editor can still be edited through the raw fallback.
        await page.goto(`/channels/${CHANNEL_ID}/filter/0`);
        const raw = page.locator('.field:has(> label:text-is("Raw element (JSON)")) textarea');
        await expect(raw).toBeVisible();
        await raw.fill(JSON.stringify({ ...sourceRule, responseKey: 'unsavedRuleAck' }));
        await raw.blur();
        await page.getByRole('button', { name: 'Back to Channel', exact: true }).click();
        await page.getByRole('tab', { name: 'Source', exact: true }).click();
        await expect.poll(async () => responseSelect(page).locator('option').evaluateAll(options => options.map(option => (option as HTMLOptionElement).value)))
            .toEqual(expect.arrayContaining(['unsavedRuleAck', 'destAck', 'responseAck', 'localAck']));
        expect(requests).toHaveLength(1);
        expect(Object.keys(requests[0].list).sort()).toEqual([CUSTOM_RESPONSE_RULE, CUSTOM_RESPONSE_STEP].sort());
        const sent: any[] = Object.values(requests[0].list).flat();
        expect(sent.map(element => element.responseKey).sort()).toEqual(['unsavedRuleAck', 'destAck', 'responseAck'].sort());
        expect(sent.every(element => !('__type' in element) && element['@version'] === '4.6.0')).toBe(true);
        const options = await responseSelect(page).locator('option').evaluateAll(items => items.map(item => (item as HTMLOptionElement).value));
        expect(new Set(options).size).toBe(options.length);
        expect(options).not.toContain('disabledBoolean');
        expect(options).not.toContain('disabledString');
        await responseSelect(page).selectOption('unsavedRuleAck');
        await expect(responseSelect(page)).toHaveValue('unsavedRuleAck');
        await page.getByRole('button', { name: 'Save Changes', exact: true }).click();
        await expect.poll(() => writes.length).toBe(1);
        expect(writes[0].sourceConnector.properties.sourceConnectorProperties.responseVariable).toBe('unsavedRuleAck');
        await expect(page.locator('.toast-msg', { hasText: 'Saved Round Trip Channel' })).toBeVisible();
        await page.reload();
        await page.getByRole('tab', { name: 'Source', exact: true }).click();
        await expect.poll(() => requests.length).toBe(2);
        await expect(responseSelect(page).locator('option[value="responseAck"]')).toHaveCount(1);
        await expect(responseSelect(page)).toHaveValue('unsavedRuleAck');
        expect(Object.values(requests[1].list).flat().map((element: any) => element.responseKey))
            .toContain('unsavedRuleAck');
    });

    test('Source Response keeps local choices available after a custom lookup failure and retries', async ({ page }) => {
        const channel = customResponseChannel();
        channel.postprocessingScript = "responseMap.put('localAck', 'x');";
        let attempts = 0;
        await mockEngine(page, {
            ...CHANNEL_FIXTURES,
            [`GET /channels/${CHANNEL_ID}`]: { channel },
            ...customResponseFixtures(() => ++attempts === 1
                ? { __status: 503, body: { error: 'Response discovery unavailable' } }
                : { responseVariables: ['customAck'] }),
        });
        await page.goto(`/channels/${CHANNEL_ID}/edit`);
        await page.getByRole('tab', { name: 'Source', exact: true }).click();
        const error = page.getByRole('status').filter({ hasText: 'Custom response variables could not be loaded.' });
        await expect(error).toBeVisible();
        await responseSelect(page).selectOption('localAck');
        await expect(responseSelect(page)).toHaveValue('localAck');
        await page.getByRole('button', { name: 'Retry', exact: true }).click();
        await expect(responseSelect(page).locator('option[value="customAck"]')).toHaveCount(1);
        await expect(error).toHaveCount(0);
        await expect(responseSelect(page)).toHaveValue('localAck');
        expect(attempts).toBe(2);
    });

});
