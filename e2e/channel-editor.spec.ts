import { test, expect } from './base.js';
import type { Page } from '@playwright/test';
import { mockEngine } from './mock.js';
import { CASES as CONNECTOR_CASES, makeChannel } from './connector-fixtures.js';

/*
 * UI coverage for the channel editor (React port of views/channel-editor.js) and
 * its filter/transformer sub-editor (filter-transformer.jsx). These exercise the
 * shape the editor depends on rather than a save round-trip — the round-trip
 * (GET → mutate → PUT) is verified separately. The assertions (Summary / Source /
 * Destinations / Scripts tabs, the destination row, the source transformer step
 * list) are byte-identical between the legacy DOM view and the React port, so the
 * spec stays green across the strangler swap.
 *
 * Both the channel editor and the transformer route load the channel from
 * GET /channels/{id} when it isn't already seeded in the store (the deep-link
 * entry path), so a single 'GET /channels/test-channel' override defines a
 * realistic full channel the editor fetches.
 *
 * Fixtures the editor fetches (so the orchestrator can verify the save
 * round-trip): GET /channels/test-channel (the channel itself), GET
 * /server/channelTags, GET /server/channelDependencies, GET /extensions/connectors
 * (Source tab connector-type list), and — only when Set Dependencies opens —
 * GET /channels/idsAndNames, GET /codeTemplateLibraries, GET /server/resources.
 * The save path PUTs to PUT /channels/test-channel (existing) or POST /channels
 * (new).
 */

const CHANNEL_ID = 'test-channel';

/* A realistic full channel: '@version'/'@class' present, id/name/revision, a
   source connector with a filter + a transformer carrying one Mapper step, one
   destination connector with its own filter/transformer/response, and channel
   properties (message storage, attachment handler, initial state). */
const FULL_CHANNEL: any = {
    '@version': '4.6.0',
    id: CHANNEL_ID,
    nextMetaDataId: 2,
    name: 'Round Trip Channel',
    description: 'A full channel used to exercise the editor.',
    revision: 3,
    sourceConnector: {
        '@version': '4.6.0',
        metaDataId: 0,
        name: 'sourceConnector',
        properties: {
            '@class': 'com.mirth.connect.connectors.vm.VmReceiverProperties',
            '@version': '4.6.0',
            pluginProperties: null,
            sourceConnectorProperties: {
                '@version': '4.6.0',
                responseVariable: 'None',
                respondAfterProcessing: true,
                processBatch: false,
                firstResponse: false,
                processingThreads: 1,
                queueBufferSize: 1000,
                resourceIds: { '@class': 'linked-hash-map', entry: { string: ['Default Resource', '[Default Resource]'] } }
            }
        },
        transformer: {
            '@version': '4.6.0',
            elements: {
                'com.mirth.connect.plugins.mapper.MapperStep': {
                    '@version': '4.6.0',
                    name: 'Map Patient Id',
                    sequenceNumber: '0',
                    enabled: true,
                    variable: 'patientId',
                    mapping: "msg['PID']['PID.3']['PID.3.1'].toString()",
                    defaultValue: '',
                    replacements: null,
                    scope: 'CHANNEL'
                }
            },
            inboundTemplate: '',
            outboundTemplate: '',
            inboundDataType: 'HL7V2',
            outboundDataType: 'HL7V2',
            inboundProperties: null,
            outboundProperties: null
        },
        filter: {
            '@version': '4.6.0',
            elements: ''
        },
        transportName: 'Channel Reader',
        mode: 'SOURCE',
        enabled: true,
        waitForPrevious: true
    },
    destinationConnectors: {
        connector: [
            {
                '@version': '4.6.0',
                metaDataId: 1,
                name: 'Send To Downstream',
                properties: {
                    '@class': 'com.mirth.connect.connectors.vm.VmDispatcherProperties',
                    '@version': '4.6.0',
                    pluginProperties: null,
                    destinationConnectorProperties: {
                        '@version': '4.6.0',
                        queueEnabled: false,
                        sendFirst: false,
                        retryIntervalMillis: 10000,
                        regenerateTemplate: false,
                        retryCount: 0,
                        rotate: false,
                        includeFilterTransformer: false,
                        threadCount: 1,
                        threadAssignmentVariable: null,
                        validateResponse: false,
                        reattachAttachments: true,
                        resourceIds: { '@class': 'linked-hash-map', entry: { string: ['Default Resource', '[Default Resource]'] } },
                        queueBufferSize: 1000
                    },
                    channelId: 'none',
                    channelTemplate: '${message.encodedData}'
                },
                transformer: {
                    '@version': '4.6.0', elements: '',
                    inboundDataType: 'HL7V2', outboundDataType: 'HL7V2',
                    inboundProperties: null, outboundProperties: null
                },
                responseTransformer: {
                    '@version': '4.6.0', elements: '',
                    inboundDataType: 'HL7V2', outboundDataType: 'HL7V2',
                    inboundProperties: null, outboundProperties: null
                },
                filter: { '@version': '4.6.0', elements: '' },
                transportName: 'Channel Writer',
                mode: 'DESTINATION',
                enabled: true,
                waitForPrevious: true
            }
        ]
    },
    preprocessingScript: '// preprocessor\nreturn message;',
    postprocessingScript: '// postprocessor\nreturn;',
    deployScript: '// deploy\nreturn;',
    undeployScript: '// undeploy\nreturn;',
    properties: {
        '@version': '4.6.0',
        clearGlobalChannelMap: true,
        messageStorageMode: 'DEVELOPMENT',
        encryptData: false,
        removeContentOnCompletion: false,
        removeOnlyFilteredOnCompletion: false,
        removeAttachmentsOnCompletion: false,
        storeAttachments: false,
        metaDataColumns: { metaDataColumn: [{ name: 'SOURCE', type: 'STRING', mappingName: 'mirth_source' }] },
        attachmentProperties: { '@version': '4.6.0', type: 'None', properties: null },
        resourceIds: { '@class': 'linked-hash-map', entry: { string: ['Default Resource', '[Default Resource]'] } },
        initialState: 'STARTED'
    },
    exportData: {
        metadata: { enabled: true, lastModified: { time: 1700000000000, timezone: 'UTC' }, pruningSettings: { archiveEnabled: true } }
    }
};

const CHANNEL_FIXTURES = {
    [`GET /channels/${CHANNEL_ID}`]: { channel: FULL_CHANNEL },
    // Save round-trip targets — accept + no-op (the spec asserts UI, not the save).
    [`PUT /channels/${CHANNEL_ID}`]: true,
    'POST /channels': true,
};

const CUSTOM_RESPONSE_RULE = 'com.example.responses.CustomRule';
const CUSTOM_RESPONSE_STEP = 'com.example.responses.CustomStep';
const responseSelect = (page: Page) => page.locator('.field:has(> label:text-is("Response")) select');
const customResponseFixtures = (handler: any) => ({
    'POST /extensions/websupport/elements/_responseVariables': handler,
    'POST /elements/_responseVariables': handler,
});
function customResponseChannel() {
    const channel = structuredClone(FULL_CHANNEL);
    channel.sourceConnector.filter.elements = {
        [CUSTOM_RESPONSE_RULE]: {
            '@version': '4.6.0', name: 'Custom response', sequenceNumber: '0', enabled: true,
            responseKey: 'customAck',
        },
    };
    return channel;
}
async function settleResponseRendering(page: Page) {
    await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
}

test.describe('Channel editor', () => {
    test.beforeEach(async ({ page }) => {
        await mockEngine(page, CHANNEL_FIXTURES);
    });

    test('renders the channel editor with all four setup tabs', async ({ page }) => {
        await page.goto(`/channels/${CHANNEL_ID}/edit`);

        // The four classic setup tabs are present.
        await expect(page.getByRole('tab', { name: 'Summary', exact: true })).toBeVisible();
        await expect(page.getByRole('tab', { name: 'Source', exact: true })).toBeVisible();
        await expect(page.getByRole('tab', { name: 'Destinations', exact: true })).toBeVisible();
        await expect(page.getByRole('tab', { name: 'Scripts', exact: true })).toBeVisible();

        // The Summary tab (default) shows the channel name in its Name field
        // (value lives on the DOM property, so match with toHaveValue). The Name
        // field is the first text input inside the Channel Properties panel.
        const nameField = page.locator('.panel input[type=text]').first();
        await expect(nameField).toHaveValue('Round Trip Channel');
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

    /* A stale bookmark or a deleted channel. The engine does not 404 an unknown
       id — it answers 200 with an empty body — so this used to resolve, build an
       editor around nothing and throw on the first field read, taking out the
       whole view. */
    test('a deep link to a channel that no longer exists reports it, and does not crash', async ({ page }) => {
        const errors: any[] = [];
        page.on('pageerror', (e) => errors.push(e.message));

        for (const route of ['edit', 'filter/0', 'transformer/0', 'response/1']) {
            await page.goto(`/channels/no-such-channel/${route}`);
            await expect(page).toHaveURL(/\/channels$/);
            const dialog = page.getByRole('dialog');
            await expect(dialog.getByText('Channel no-such-channel was not found.')).toBeVisible();
            await expect(page.getByText('This view failed to load.')).toHaveCount(0);
            await dialog.locator('.btn-primary', { hasText: 'Close' }).click();
            await expect(page.locator('.rail-nav [data-nav-item="channels"]')).toBeVisible();
        }
        expect(errors).toEqual([]);
    });

    test('switching to Destinations shows the destination row', async ({ page }) => {
        await page.goto(`/channels/${CHANNEL_ID}/edit`);

        await page.getByRole('tab', { name: 'Destinations', exact: true }).click();

        // The destinations grid lists the one destination connector (inline-edit
        // name cell carries the value on its DOM property).
        await expect(page.locator('input.grid-name')).toHaveValue('Send To Downstream');
        // Its connector type shows in the Type column (the grid cell, not the
        // detail-editor connector-type <option>).
        await expect(page.getByRole('cell', { name: 'Channel Writer', exact: true })).toBeVisible();
    });

    test('connector settings panel shows a single (non-duplicated) settings heading', async ({ page }) => {
        await page.goto(`/channels/${CHANNEL_ID}/edit`);
        await page.getByRole('tab', { name: 'Destinations', exact: true }).click();

        // The Channel Writer dispatcher panel renders its own "Channel Writer
        // Settings" section title; the host wrapper must not add a second
        // identical header (Swing shows one titled group, not two in a row).
        await expect(page.getByText('Channel Writer Settings', { exact: true })).toHaveCount(1);
        await expect(page.locator('.panel-header', { hasText: 'Channel Writer Settings' })).toHaveCount(0);
    });

    test('Validate Connector task shows on connector tabs and validates the channel', async ({ page }) => {
        await page.goto(`/channels/${CHANNEL_ID}/edit`);
        await expect(page.getByRole('tab', { name: 'Summary', exact: true })).toBeVisible();

        const validate = page.getByRole('button', { name: 'Validate Connector', exact: true });

        // Not a Summary-tab task — Swing shows it only when a connector is visible.
        await expect(validate).toHaveCount(0);

        // Appears on the Source and Destinations tabs, regardless of unsaved changes.
        await page.getByRole('tab', { name: 'Source', exact: true }).click();
        await expect(validate).toBeVisible();
        await page.getByRole('tab', { name: 'Destinations', exact: true }).click();
        await expect(validate).toBeVisible();

        // Clicking runs the same structural check save() uses; the demo channel is
        // well-formed, so it reports success.
        await validate.click();
        // The toast element, not getByText: Radix announces every toast through a
        // short-lived live region reading "Notification <message>", which a text
        // match also hits — a strict-mode violation that fails without retrying
        // whenever the poll lands inside that window (see a11y-semantics.spec.ts).
        await expect(page.locator('.toast-msg', { hasText: 'Connector configuration is valid' })).toBeVisible();
    });

    test('saving a channel with a duplicate name is blocked with a warning', async ({ page }) => {
        // Another channel already owns "Taken Name" (Swing Frame.checkChannelName).
        await mockEngine(page, {
            ...CHANNEL_FIXTURES,
            'GET /channels/idsAndNames': { map: { entry: [
                { string: [CHANNEL_ID, 'Round Trip Channel'] },
                { string: ['other-1', 'Taken Name'] },
            ] } },
        });
        let putCalled = false;
        page.on('request', (r) => {
            if (r.method() === 'PUT' && new URL(r.url()).pathname === `/api/channels/${CHANNEL_ID}`) putCalled = true;
        });
        await page.goto(`/channels/${CHANNEL_ID}/edit`);

        const nameField = page.locator('.panel input[type=text]').first();
        await expect(nameField).toHaveValue('Round Trip Channel');
        await nameField.fill('Taken Name');

        // Editing makes it dirty → Save appears; saving warns and is blocked.
        await page.getByRole('button', { name: 'Save Changes', exact: true }).click();
        await expect(page.getByText('Channel "Taken Name" already exists.')).toBeVisible();
        // The PUT must NOT have fired (save aborted).
        expect(putCalled).toBe(false);
    });

    test('saving is blocked when a connector required field is empty (issue #13)', async ({ page }) => {
        // Swap the destination to an HTTP Sender with an empty URL (host).
        const channel = structuredClone(FULL_CHANNEL);
        const dest = channel.destinationConnectors.connector[0];
        dest.name = 'HTTP Out';
        dest.transportName = 'HTTP Sender';
        dest.properties = {
            '@class': 'com.mirth.connect.connectors.http.HttpDispatcherProperties',
            host: '',            // the required field, left blank (the reported bug)
            socketTimeout: '30000',
            useProxyServer: false,
            destinationConnectorProperties: dest.properties.destinationConnectorProperties,
        };
        let putCalled = false;
        await mockEngine(page, { ...CHANNEL_FIXTURES, [`GET /channels/${CHANNEL_ID}`]: { channel } });
        page.on('request', (r) => {
            if (r.method() === 'PUT' && new URL(r.url()).pathname === `/api/channels/${CHANNEL_ID}`) putCalled = true;
        });

        await page.goto(`/channels/${CHANNEL_ID}/edit`);
        // Dirty the channel (edit the name) so Save appears.
        await page.locator('.panel input[type=text]').first().fill('Round Trip Channel Edited');
        await page.getByRole('button', { name: 'Save Changes', exact: true }).click();

        // Blocked with the required-field message (name + connector type); not saved.
        await expect(page.getByText(/HTTP Out \(HTTP Sender\): URL is required/i)).toBeVisible();
        expect(putCalled).toBe(false);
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

    test('saving is blocked when no destination is enabled (issue #57)', async ({ page }) => {
        // A channel that already has every destination disabled (imported, or
        // saved before the guard existed) must not be persisted as-is.
        const channel = structuredClone(FULL_CHANNEL);
        channel.destinationConnectors.connector[0].enabled = false;
        let putCalled = false;
        await mockEngine(page, { ...CHANNEL_FIXTURES, [`GET /channels/${CHANNEL_ID}`]: { channel } });
        page.on('request', (r) => {
            if (r.method() === 'PUT' && new URL(r.url()).pathname === `/api/channels/${CHANNEL_ID}`) putCalled = true;
        });

        await page.goto(`/channels/${CHANNEL_ID}/edit`);
        await page.locator('.panel input[type=text]').first().fill('Round Trip Channel Edited');
        await page.getByRole('button', { name: 'Save Changes', exact: true }).click();

        await expect(page.getByText('At least one destination must be enabled')).toBeVisible();
        expect(putCalled).toBe(false);
    });

    test('validation red-highlights the empty field on the current connector screen', async ({ page }) => {
        const channel = structuredClone(FULL_CHANNEL);
        const dest = channel.destinationConnectors.connector[0];
        dest.name = 'HTTP Out';
        dest.transportName = 'HTTP Sender';
        dest.properties = {
            '@class': 'com.mirth.connect.connectors.http.HttpDispatcherProperties',
            host: '', socketTimeout: '30000', useProxyServer: false,
            destinationConnectorProperties: dest.properties.destinationConnectorProperties,
        };
        await mockEngine(page, { ...CHANNEL_FIXTURES, [`GET /channels/${CHANNEL_ID}`]: { channel } });
        await page.goto(`/channels/${CHANNEL_ID}/edit`);
        await page.getByRole('tab', { name: 'Destinations', exact: true }).click();

        // The HTTP Sender panel renders for the (auto-selected) destination; the URL
        // field carries data-fkey="host" and starts un-highlighted.
        const url = page.locator('[data-fkey="host"]');
        await expect(url).toBeVisible();
        await expect(url).not.toHaveClass(/cform-invalid/);

        // Validate Connector on this screen red-highlights the empty URL (Swing INVALID_COLOR).
        await page.getByRole('button', { name: 'Validate Connector', exact: true }).click();
        await expect(url).toHaveClass(/cform-invalid/);
    });

    test('opening the Source transformer route shows the step list', async ({ page }) => {
        // Deep-link straight to the source (metaDataId 0) transformer sub-editor;
        // it loads the channel from GET /channels/{id} (no store seed) and lists
        // the connector's transformer steps.
        await page.goto(`/channels/${CHANNEL_ID}/transformer/0`);

        // The transformer step grid renders the one Mapper step by name (inline
        // editable Name cell; value lives on the DOM property).
        await expect(page.locator('input.grid-name')).toHaveValue('Map Patient Id');

        // The step/rule grid header is present (Name + Type columns), confirming
        // the step list — not the empty state — rendered.
        await expect(page.getByRole('columnheader', { name: 'Name', exact: true })).toBeVisible();
        await expect(page.getByRole('columnheader', { name: 'Type', exact: true })).toBeVisible();
    });

    // Swing BaseEditorPane.accept() runs validateAll() before returning to the
    // channel and aborts navigation when it reports an error — the web editor
    // mirrors that: "Back to Channel" validates every script-bearing step first.
    test('Back to Channel validates the transformer and blocks navigation on a script error', async ({ page }) => {
        const channel = structuredClone(FULL_CHANNEL);
        channel.sourceConnector.transformer.elements = {
            'com.mirth.connect.plugins.javascriptstep.JavaScriptStep': {
                '@version': '4.6.0', name: 'Broken Step', sequenceNumber: '0', enabled: true,
                script: 'var x = ;',
            },
        };
        await mockEngine(page, {
            ...CHANNEL_FIXTURES,
            [`GET /channels/${CHANNEL_ID}`]: { channel },
            'POST /javascript/_validate': { error: 'Error on line 1: syntax error.' },
        });
        await page.goto(`/channels/${CHANNEL_ID}/transformer/0`);
        await expect(page.locator('input.grid-name')).toHaveValue('Broken Step');

        await page.getByRole('button', { name: 'Back to Channel', exact: true }).click();

        // Blocking error modal (Swing's "Error(s)" dialog); navigation aborted.
        await expect(page.getByText('Error validating transformer steps', { exact: true })).toBeVisible();
        await expect(page.getByText(/Error in connector "sourceConnector" at transformer step 0 \("Broken Step"\)/)).toBeVisible();
        await expect(page).toHaveURL(new RegExp(`/channels/${CHANNEL_ID}/transformer/0`));
    });

    test('Back to Channel returns to the channel when validation passes', async ({ page }) => {
        const channel = structuredClone(FULL_CHANNEL);
        channel.sourceConnector.transformer.elements = {
            'com.mirth.connect.plugins.javascriptstep.JavaScriptStep': {
                '@version': '4.6.0', name: 'Good Step', sequenceNumber: '0', enabled: true,
                script: "logger.info('ok');",
            },
        };
        await mockEngine(page, {
            ...CHANNEL_FIXTURES,
            [`GET /channels/${CHANNEL_ID}`]: { channel },
            'POST /javascript/_validate': { error: '' },
        });
        await page.goto(`/channels/${CHANNEL_ID}/transformer/0`);
        await expect(page.locator('input.grid-name')).toHaveValue('Good Step');

        await page.getByRole('button', { name: 'Back to Channel', exact: true }).click();
        await expect(page).toHaveURL(new RegExp(`/channels/${CHANNEL_ID}/edit$`));
        await expect(page.getByRole('tab', { name: 'Source', selected: true })).toBeVisible();
        await expect(page.getByRole('button', { name: 'Save Changes', exact: true })).toHaveCount(0);
    });

    for (const routeId of ['7', '07']) {
        test(`Back to Channel selects destination 7 after opening a direct transformer link ending in ${routeId}`, async ({ page }) => {
            const channel = structuredClone(FULL_CHANNEL);
            const destinations = channel.destinationConnectors.connector;
            destinations.push({ ...destinations[0], metaDataId: 7, name: 'Second destination' });
            channel.nextMetaDataId = 8;
            await mockEngine(page, { [`GET /channels/${CHANNEL_ID}`]: { channel } });

            await page.goto(`/channels/${CHANNEL_ID}/transformer/${routeId}`);
            await expect(page.locator('.view-title')).toContainText('Second destination Transformer');
            await page.getByRole('button', { name: 'Back to Channel', exact: true }).click();
            await expect(page.getByRole('tab', { name: 'Destinations', selected: true })).toBeVisible();
            await expect(page.locator('.dest-grid tr.selected td.num')).toHaveText('7');
        });
    }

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

    test('Back to Channel discards validation that finishes after leaving the editor', async ({ page }) => {
        const channel = structuredClone(FULL_CHANNEL);
        channel.sourceConnector.transformer.elements = {
            'com.mirth.connect.plugins.javascriptstep.JavaScriptStep': {
                '@version': '4.6.0', name: 'Validate Me', sequenceNumber: '0', enabled: true,
                script: "logger.info('ok');",
            },
        };
        let release!: () => void;
        const gate = new Promise<void>(resolve => { release = resolve; });
        await mockEngine(page, {
            ...CHANNEL_FIXTURES,
            [`GET /channels/${CHANNEL_ID}`]: { channel },
            'POST /javascript/_validate': async () => { await gate; return { error: '' }; },
        });
        await page.goto(`/channels/${CHANNEL_ID}/transformer/0`);
        const validation = page.waitForRequest('**/api/javascript/_validate');
        await page.getByRole('button', { name: 'Back to Channel', exact: true }).click();
        await validation;
        try {
            await page.getByRole('button', { name: 'Dashboard', exact: true }).click();
            await expect(page).toHaveURL(/dashboard$/);
            const response = page.waitForResponse('**/api/javascript/_validate');
            release();
            await (await response).finished();
            await page.evaluate(async () => {
                await new Promise(requestAnimationFrame);
                await new Promise(requestAnimationFrame);
            });
            await expect(page).toHaveURL(/dashboard$/);
        } finally { release(); }
    });

    test('converting a configured Mapper to another ordinary type requires confirmation', async ({ page }) => {
        const channel = structuredClone(FULL_CHANNEL);
        const mapper = 'com.mirth.connect.plugins.mapper.MapperStep';
        const script = 'com.mirth.connect.plugins.javascriptstep.JavaScriptStep';
        channel.sourceConnector.transformer.elements = {
            [mapper]: {
                '@version': '4.6.0', name: 'Read patient ID', sequenceNumber: '0', enabled: true,
                variable: 'patientId', mapping: "msg['PID']['PID.3'].toString()", scope: 'CHANNEL',
            },
        };
        await mockEngine(page, { ...CHANNEL_FIXTURES, [`GET /channels/${CHANNEL_ID}`]: { channel } });
        await page.goto(`/channels/${CHANNEL_ID}/transformer/0`);
        const type = page.locator('tr[data-path="0"] select').last();
        const dialog = page.getByRole('dialog', { name: 'Change Step Type' });
        await type.selectOption(script);
        await dialog.getByRole('button', { name: 'No', exact: true }).click();
        await expect(type).toHaveValue(mapper);
        await expect(page.getByRole('button', { name: 'Save Channel', exact: true })).toBeHidden();
        await type.selectOption(script);
        await dialog.getByRole('button', { name: 'Yes', exact: true }).click();
        await expect(type).toHaveValue(script);
        await expect(page.locator('input.grid-name')).toHaveValue('');
        await expect(page.getByRole('button', { name: 'Save Channel', exact: true })).toBeVisible();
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

    // Per-element field check (Swing checkProperties) — an Iterator with a blank
    // target must block "Back to Channel" the same way the script compile does.
    test('Back to Channel blocks on a per-element field error (blank Iterator target)', async ({ page }) => {
        const channel = structuredClone(FULL_CHANNEL);
        channel.sourceConnector.transformer.elements = {
            'com.mirth.connect.model.IteratorStep': {
                '@version': '4.6.0', name: 'For each ...', sequenceNumber: '0', enabled: true,
                properties: { target: '', indexVariable: 'i', prefixSubstitutions: '', children: '' },
            },
        };
        await mockEngine(page, { ...CHANNEL_FIXTURES, [`GET /channels/${CHANNEL_ID}`]: { channel } });
        await page.goto(`/channels/${CHANNEL_ID}/transformer/0`);
        await expect(page.locator('input.grid-name')).toHaveValue('For each ...');

        await page.getByRole('button', { name: 'Back to Channel', exact: true }).click();

        await expect(page.getByText('Error validating transformer steps', { exact: true })).toBeVisible();
        await expect(page.getByText(/The iteration target expression cannot be blank/)).toBeVisible();
        await expect(page).toHaveURL(new RegExp(`/channels/${CHANNEL_ID}/transformer/0`));
    });

    // Cold deep link to the FILTER sub-editor of a DESTINATION connector. Only
    // the transformer variant of the filter/transformer/response trio was
    // deep-linked before; all three share one component, so the filter route
    // needs its own cold boot (and its own connector resolution: metaDataId 1,
    // not the source).
    test('opening a destination Filter route cold shows the rule grid', async ({ page }) => {
        // FULL_CHANNEL's destination filter is empty (elements: ''), which would
        // render the "No Rules Configured" landing state — seed one Rule Builder
        // rule so the grid itself is what we assert on.
        const channel = structuredClone(FULL_CHANNEL);
        channel.destinationConnectors.connector[0].filter.elements = {
            'com.mirth.connect.plugins.rulebuilder.RuleBuilderRule': {
                '@version': '4.6.0', name: 'Accept ADT Only', sequenceNumber: '0', enabled: true,
                operator: 'NONE', field: "msg['MSH']['MSH.9']['MSH.9.1'].toString()",
                condition: 'EXISTS', values: '',
            },
        };
        await mockEngine(page, { ...CHANNEL_FIXTURES, [`GET /channels/${CHANNEL_ID}`]: { channel } });

        await page.goto(`/channels/${CHANNEL_ID}/filter/1`);

        // The rule held by the DESTINATION's filter — proves the channel was
        // fetched cold AND metaDataId 1 resolved to the right connector/target.
        await expect(page.locator('input.grid-name')).toHaveValue('Accept ADT Only', { timeout: 15_000 });

        // "Operator" is emitted only when kindName === 'filter'; the transformer
        // and response routes share this component and never render that column.
        await expect(page.getByRole('columnheader', { name: 'Operator', exact: true })).toBeVisible();

        // Filter wording throughout the view's own task pane ("Rule", not "Step").
        await expect(page.locator('.rail-pane', { hasText: 'Filter Tasks' })).toBeVisible();
        await expect(page.getByRole('button', { name: 'Add New Rule', exact: true })).toBeVisible();
        await expect(page.getByRole('button', { name: 'Validate Filter', exact: true })).toBeVisible();

        // Filter routes expose Reference and the connector's inbound template.
        await expect(page.getByRole('tab', { name: 'Reference', exact: true })).toBeVisible();
        await expect(page.getByRole('tab', { name: 'Message Trees', exact: true })).toBeVisible();
        await expect(page.getByRole('tab', { name: 'Message Templates', exact: true })).toBeVisible();

        // The rule's plugin editor mounted from the RULE registry (platform.ruleType).
        await expect(page.locator('.step-editor-fill .field:has(label:text-is("Field")) input'))
            .toHaveValue("msg['MSH']['MSH.9']['MSH.9.1'].toString()");

        // Swing-parity banner, built from the fetched channel + resolved connector.
        await expect(page.locator('.view-title'))
            .toHaveText('Edit Channel - Round Trip Channel - Send To Downstream Filter');

        await expect(page).toHaveURL(new RegExp(`/channels/${CHANNEL_ID}/filter/1$`));
        expect(page.url()).not.toContain('#');
    });

    // Cold deep link to the RESPONSE transformer of a destination connector. It
    // shares a component with the filter/transformer routes but reads a third
    // target (responseTransformer) and a third connectorType ('RESPONSE'), so a
    // decoy step is planted on the plain transformer: reading the wrong target
    // surfaces the decoy and fails the grid assertion.
    test('opening a destination Response Transformer route cold shows its own step list', async ({ page }) => {
        const channel = structuredClone(FULL_CHANNEL);
        const dest = channel.destinationConnectors.connector[0];
        dest.transformer.elements = {
            'com.mirth.connect.plugins.javascriptstep.JavaScriptStep': {
                '@version': '4.6.0', name: 'Outbound Step (decoy)', sequenceNumber: '0', enabled: true,
                script: 'return;',
            },
        };
        dest.responseTransformer.elements = {
            'com.mirth.connect.plugins.mapper.MapperStep': {
                '@version': '4.6.0', name: 'Map ACK Code', sequenceNumber: '0', enabled: true,
                variable: 'ackCode', mapping: "msg['MSA']['MSA.1'].toString()",
                defaultValue: '', replacements: '', scope: 'CHANNEL',
            },
        };
        await mockEngine(page, { ...CHANNEL_FIXTURES, [`GET /channels/${CHANNEL_ID}`]: { channel } });

        await page.goto(`/channels/${CHANNEL_ID}/response/1`);

        // The RESPONSE transformer's step — never the destination transformer's decoy.
        await expect(page.locator('input.grid-name')).toHaveValue('Map ACK Code', { timeout: 15_000 });

        // Response wording in the view's own task pane — unique to kindName 'response'.
        await expect(page.locator('.rail-pane', { hasText: 'Response Transformer Tasks' })).toBeVisible();
        await expect(page.getByRole('button', { name: 'Add New Step', exact: true })).toBeVisible();
        await expect(page.getByRole('button', { name: 'Import Response Transformer', exact: true })).toBeVisible();
        await expect(page.getByRole('button', { name: 'Validate Response Transformer', exact: true })).toBeVisible();

        // Transformer-family side panel (filter routes render Reference only) …
        await expect(page.getByRole('tab', { name: 'Message Trees', exact: true })).toBeVisible();
        await expect(page.getByRole('tab', { name: 'Message Templates', exact: true })).toBeVisible();
        // … and no filter-only Operator column.
        await expect(page.getByRole('columnheader', { name: 'Operator', exact: true })).toHaveCount(0);

        // The Mapper's plugin editor mounted against the RESPONSE step.
        await expect(page.locator('.step-editor-fill .field:has(label:text-is("Variable")) input'))
            .toHaveValue('ackCode');

        // Swing-parity banner, built from the fetched channel + resolved connector.
        await expect(page.locator('.view-title'))
            .toHaveText('Edit Channel - Round Trip Channel - Send To Downstream Response Transformer');

        await expect(page).toHaveURL(new RegExp(`/channels/${CHANNEL_ID}/response/1$`));
        expect(page.url()).not.toContain('#');
    });

    test('Source Response lists the response variables the channel puts (issue #99)', async ({ page }) => {
        const channel = structuredClone(FULL_CHANNEL);
        channel.sourceConnector.transformer.elements = {
            'com.mirth.connect.plugins.mapper.MapperStep': {
                '@version': '4.6.0', name: 'Map Response', sequenceNumber: '0', enabled: true,
                variable: 'sourceMapped', mapping: "'x'", defaultValue: '', replacements: '', scope: 'RESPONSE',
            },
            'com.mirth.connect.plugins.javascriptstep.JavaScriptStep': {
                '@version': '4.6.0', name: 'Disabled Step', sequenceNumber: '1', enabled: false,
                script: "responseMap.put('disabledSource', 'x');",
            },
        };
        const dest = channel.destinationConnectors.connector[0];
        dest.responseTransformer.elements = {
            'com.mirth.connect.plugins.javascriptstep.JavaScriptStep': {
                '@version': '4.6.0', name: 'Put ACK', sequenceNumber: '0', enabled: true,
                script: "responseMap.put('destAck', response);\n$r('getOnly');",
            },
        };
        channel.postprocessingScript = "$r('postVar', 'x');\nreturn;";
        await mockEngine(page, { ...CHANNEL_FIXTURES, [`GET /channels/${CHANNEL_ID}`]: { channel } });

        await page.goto(`/channels/${CHANNEL_ID}/edit`);
        await page.getByRole('tab', { name: 'Source', exact: true }).click();

        const response = page.locator('.field:has(> label:text-is("Response")) select');
        await expect(response.locator('option')).toHaveText([
            'None', 'Auto-generate (Before processing)', 'Auto-generate (After source transformer)',
            'Auto-generate (Destinations completed)', 'Postprocessor', 'Send To Downstream',
            'sourceMapped', 'destAck', 'postVar',
        ]);
        await response.selectOption('destAck');
        await expect(response).toHaveValue('destAck');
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

    // The stock JSON bridge coerces these Java String values. Each save and
    // reload gets its own deadline so a slow CI worker can exercise all six.
    const exactResponseKeys = ['1.0', 'null', '', '-0', '1e3', '9007199254740993'];
    for (const key of exactResponseKeys) {
        test(`Source Response preserves exact engine keys before unrelated saves: ${JSON.stringify(key)}`, async ({ page }) => {
            let channel = structuredClone(FULL_CHANNEL);
            channel.postprocessingScript = exactResponseKeys.map(name => `$r(${JSON.stringify(name)}, 'ACK');`).join('\n');
            const saved: string[] = [];
            let xmlReads = 0;
            await mockEngine(page, {
                ...CHANNEL_FIXTURES,
                [`GET /channels/${CHANNEL_ID}`]: (request: any) => {
                    expect(request.headers().accept).toBe('application/xml');
                    xmlReads++;
                    return { channel };
                },
                [`PUT /channels/${CHANNEL_ID}`]: (request: any) => {
                    channel = request.postDataJSON().channel;
                    saved.push(channel.sourceConnector.properties.sourceConnectorProperties.responseVariable);
                    return true;
                },
            });
            await page.goto(`/channels/${CHANNEL_ID}/edit`);
            await page.getByRole('tab', { name: 'Source', exact: true }).click();
            await responseSelect(page).selectOption(key);
            await page.getByRole('button', { name: 'Save Changes', exact: true }).click();
            await expect.poll(() => saved.length).toBe(1);
            await expect(page.locator('.toast-msg', { hasText: 'Saved Round Trip Channel' }).last()).toBeVisible();
            await page.reload();
            await page.getByRole('tab', { name: 'Source', exact: true }).click();
            await expect(responseSelect(page)).toHaveValue(key);
            await page.locator('.field:has(> label:text-is("Max Processing Threads")) input').fill('2');
            await page.getByRole('button', { name: 'Save Changes', exact: true }).click();
            await expect.poll(() => saved.length).toBe(2);
            expect(saved).toEqual([key, key]);
            await expect(page.locator('.toast-msg', { hasText: 'Saved Round Trip Channel' }).last()).toBeVisible();
            expect(xmlReads).toBeGreaterThanOrEqual(1);
        });
    }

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

    test('Source Queue ON excludes delayed custom responses and clamps a selected key', async ({ page }) => {
        const channel = customResponseChannel();
        channel.sourceConnector.properties.sourceConnectorProperties.responseVariable = 'customAck';
        let release = () => {};
        const pending = new Promise<void>(resolve => { release = resolve; });
        let requested = false;
        await mockEngine(page, {
            ...CHANNEL_FIXTURES,
            [`GET /channels/${CHANNEL_ID}`]: { channel },
            ...customResponseFixtures(async () => {
                requested = true;
                await pending;
                return { responseVariables: ['delayedAck'] };
            }),
        });
        try {
            await page.goto(`/channels/${CHANNEL_ID}/edit`);
            await page.getByRole('tab', { name: 'Source', exact: true }).click();
            await expect.poll(() => requested).toBe(true);
            await expect(responseSelect(page)).toHaveValue('customAck');
            await page.locator('.field:has(> label:text-is("Source Queue")) select').selectOption('on');
            const completed = page.waitForResponse(response => response.url().endsWith('/elements/_responseVariables'));
            release();
            await (await completed).finished();
            await settleResponseRendering(page);
            await expect(responseSelect(page).locator('option')).toHaveText(['None', 'Auto-generate (Before processing)']);
            await expect(responseSelect(page)).toHaveValue('None');
        } finally { release(); }
    });

    for (const interruption of ['tab remount', 'source import', 'session'] as const) {
        test(`Source Response ignores an old lookup after ${interruption}`, async ({ page }) => {
            const channel = customResponseChannel();
            let release = () => {};
            const pending = new Promise<void>(resolve => { release = resolve; });
            let requests = 0;
            await mockEngine(page, {
                ...CHANNEL_FIXTURES,
                [`GET /channels/${CHANNEL_ID}`]: { channel },
                ...customResponseFixtures(async () => {
                    if (++requests === 1) { await pending; return { responseVariables: ['oldAck'] }; }
                    return { responseVariables: ['newAck'] };
                }),
            });
            try {
                await page.goto(`/channels/${CHANNEL_ID}/edit`);
                await page.getByRole('tab', { name: 'Source', exact: true }).click();
                await expect.poll(() => requests).toBe(1);
                if (interruption === 'tab remount') {
                    await page.getByRole('tab', { name: 'Summary', exact: true }).click();
                    await page.getByRole('tab', { name: 'Source', exact: true }).click();
                } else if (interruption === 'source import') {
                    const connector = structuredClone(channel.sourceConnector);
                    connector.filter.elements[CUSTOM_RESPONSE_RULE].responseKey = 'newAck';
                    const chooser = page.waitForEvent('filechooser');
                    await page.getByRole('button', { name: 'Import Connector', exact: true }).click();
                    await (await chooser).setFiles({ name: 'source.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify({ connector })) });
                } else {
                    await page.evaluate(async () => (await import(String('/core/engine-fetch.js'))).discardEngineResponses());
                }
                if (interruption !== 'session') {
                    await expect(responseSelect(page).locator('option[value="newAck"]')).toHaveCount(1);
                    await responseSelect(page).selectOption('newAck');
                }
                const completed = page.waitForResponse(response => response.url().endsWith('/elements/_responseVariables'));
                release();
                await (await completed).finished();
                await settleResponseRendering(page);
                await expect(responseSelect(page).locator('option[value="oldAck"]')).toHaveCount(0);
                if (interruption !== 'session') await expect(responseSelect(page)).toHaveValue('newAck');
                await expect(page.getByRole('status').filter({ hasText: 'Custom response variables could not be loaded.' })).toHaveCount(0);
            } finally { release(); }
        });
    }

});
