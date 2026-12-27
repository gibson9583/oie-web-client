import { test, expect } from './base.js';
import { mockEngine } from './mock.js';

/*
 * Channel wizard: the New Channel chooser, the step flow (Basics → Dependencies →
 * Channel Options → Source → Destinations → Scripts → Review), name validation, the
 * embedded filter/transformer editor, and Create / Create & Deploy. The wizard
 * produces a normal channel (POST /channels), so the mock's default fixtures cover it.
 */

const next = (page: any) => page.getByRole('button', { name: 'Next', exact: true });

test.describe('channel wizard', () => {
    test('walks every step and creates the channel', async ({ page }) => {
        let posted = false;
        page.on('request', (r) => {
            if (r.method() === 'POST' && /\/api\/channels$/.test(new URL(r.url()).pathname)) posted = true;
        });
        await mockEngine(page);
        await page.goto('/channels/new/guided');

        // Basics — Next disabled until a name is entered.
        await expect(next(page)).toBeDisabled();
        await page.locator('.view-body input').first().fill('Wizard Channel');
        await expect(next(page)).toBeEnabled();
        await next(page).click();

        // Dependencies — code-template libraries + resources tabs.
        await expect(page.getByRole('tab', { name: 'Code Template Libraries', exact: true })).toBeVisible();
        await next(page).click();

        // Channel Options — the message-storage slider.
        await expect(page.getByText('Message Storage')).toBeVisible();
        await expect(page.getByText('Production', { exact: true })).toBeVisible();
        await next(page).click();

        // Source — transport picker + Transformer tab.
        await expect(page.getByText('Connector type')).toBeVisible();
        await expect(page.getByRole('tab', { name: 'Transformer', exact: true })).toBeVisible();
        await next(page).click();

        // Destinations — default Destination 1, with a Response tab.
        await expect(page.getByText('Destination 1')).toBeVisible();
        await expect(page.getByRole('tab', { name: 'Response', exact: true })).toBeVisible();
        /* Each row leads with its metadata id, as the classic editor's destination
           table does — it is what queue/response references and the Destination
           Mappings are written against, and the names truncate at this width. */
        await expect(page.locator('.step-list .step-id')).toHaveText(['1']);
        await page.getByRole('button', { name: 'Add', exact: true }).click();
        await expect(page.locator('.step-list .step-id')).toHaveText(['1', '2']);
        await next(page).click();

        // Scripts.
        await expect(page.getByText('Runs once when the channel is deployed.')).toBeVisible();
        await next(page).click();

        // Review — proper casing (Started, not started) then Create.
        await expect(page.getByText('Wizard Channel')).toBeVisible();
        await expect(page.getByText('Started', { exact: true })).toBeVisible();
        // Create from the footer (the same action also lives in the task rail).
        await page.getByRole('main').getByRole('button', { name: 'Create Channel', exact: true }).click();

        await expect(page).toHaveURL(/\/channels$/, { timeout: 10_000 });
        expect(posted).toBe(true);
    });

    test('editing an existing channel transformer marks it dirty (regression: embedded edit → Save)', async ({ page }) => {
        const CH = 'ch-tx-dirty';
        const dt = (io: any) => ({ '@version': '4.6.0', elements: null, inboundDataType: io, outboundDataType: io, inboundProperties: {}, outboundProperties: {} });
        const existing = {
            '@version': '4.6.0', id: CH, name: 'Tx Dirty Channel', nextMetaDataId: 2,
            sourceConnector: {
                metaDataId: 0, name: 'sourceConnector', transportName: 'Channel Reader', mode: 'SOURCE', enabled: true,
                properties: { '@class': 'com.mirth.connect.connectors.vm.VmReceiverProperties', '@version': '4.6.0', pluginProperties: null, sourceConnectorProperties: {} },
                transformer: dt('HL7V2'), filter: { '@version': '4.6.0', elements: null }
            },
            destinationConnectors: { connector: [{
                metaDataId: 1, name: 'Destination 1', transportName: 'Channel Writer', mode: 'DESTINATION', enabled: true, waitForPrevious: true,
                properties: { '@class': 'com.mirth.connect.connectors.vm.VmDispatcherProperties', '@version': '4.6.0', pluginProperties: null, destinationConnectorProperties: {} },
                transformer: dt('HL7V2'), responseTransformer: dt('RAW'), filter: { '@version': '4.6.0', elements: null }
            }] },
            properties: { '@version': '4.6.0', initialState: 'STARTED', messageStorageMode: 'DEVELOPMENT', metaDataColumns: {} },
            exportData: { metadata: { enabled: true, pruningSettings: {} } }
        };
        await mockEngine(page, { [`GET /channels/${CH}`]: { channel: existing } });
        await page.goto(`/channels/${CH}/guided`);

        // Edit the embedded transformer (open it + add a step). Previously the embedded
        // editor's onChange never reached the WIZARD, so an existing channel's transformer
        // edits were silently discarded (no Save shown). Now it marks the wizard dirty →
        // the "Save Changes" task appears in the rail.
        await page.locator('.wiz-step', { hasText: 'Source' }).click();
        await page.getByRole('tab', { name: 'Transformer', exact: true }).click();
        await page.getByRole('button', { name: /Add Step/ }).click();
        await expect(page.locator('.taskbar').getByText('Save Changes')).toBeVisible();
    });

    test('editing Channel Options and Scripts on an existing channel marks it dirty (regression: silent discard)', async ({ page }) => {
        const CH = 'ch-opts-dirty';
        const dt = (io: any) => ({ '@version': '4.6.0', elements: null, inboundDataType: io, outboundDataType: io, inboundProperties: {}, outboundProperties: {} });
        const existing = {
            '@version': '4.6.0', id: CH, name: 'Opts Dirty Channel', nextMetaDataId: 2,
            sourceConnector: {
                metaDataId: 0, name: 'sourceConnector', transportName: 'Channel Reader', mode: 'SOURCE', enabled: true,
                properties: { '@class': 'com.mirth.connect.connectors.vm.VmReceiverProperties', '@version': '4.6.0', pluginProperties: null, sourceConnectorProperties: {} },
                transformer: dt('HL7V2'), filter: { '@version': '4.6.0', elements: null }
            },
            destinationConnectors: { connector: [{
                metaDataId: 1, name: 'Destination 1', transportName: 'Channel Writer', mode: 'DESTINATION', enabled: true, waitForPrevious: true,
                properties: { '@class': 'com.mirth.connect.connectors.vm.VmDispatcherProperties', '@version': '4.6.0', pluginProperties: null, destinationConnectorProperties: {} },
                transformer: dt('HL7V2'), responseTransformer: dt('RAW'), filter: { '@version': '4.6.0', elements: null }
            }] },
            properties: { '@version': '4.6.0', initialState: 'STARTED', messageStorageMode: 'DEVELOPMENT', metaDataColumns: {} },
            exportData: { metadata: { enabled: true, pruningSettings: {} } }
        };
        await mockEngine(page, { [`GET /channels/${CH}`]: { channel: existing } });

        // Channel Options: changing the initial state must surface Save (it used to
        // be silently discarded — ChannelSettings was mounted with no onChange).
        await page.goto(`/channels/${CH}/guided`);
        await page.locator('.wiz-step', { hasText: 'Channel Options' }).click();
        await page.locator('.view-body select').first().selectOption('PAUSED');
        await expect(page.locator('.taskbar').getByText('Save Changes')).toBeVisible();

        // Scripts: typing in the script editor must surface Save too (same bug,
        // second unwired step). Fresh load so the wizard starts clean.
        await page.goto(`/channels/${CH}/guided`);
        await page.locator('.wiz-step', { hasText: 'Scripts' }).click();
        // monaco 0.56 uses the EditContext API (no editable textarea to .fill()) —
        // focus the editor and type via the keyboard to dirty the model.
        await expect(page.locator('.view-body .ce').first()).toBeVisible();
        await page.locator('.view-body .ce .monaco-editor, .view-body .ce').first().click();
        await page.keyboard.type('// edited');
        await expect(page.locator('.taskbar').getByText('Save Changes')).toBeVisible();
    });

    test('connector code fields open a full-screen code view with variables and a Back button', async ({ page }) => {
        await mockEngine(page);
        await page.goto('/channels/new/guided');
        await page.locator('.view-body input').first().fill('Popout Editor');
        await next(page).click();   // Dependencies
        await next(page).click();   // Channel Options
        await next(page).click();   // Source
        await next(page).click();   // Destinations

        // Channel Writer's Template field carries the zoom controls.
        const editor = page.locator('.ce').first();
        await expect(editor).toBeVisible();
        await editor.locator('.ce-pop-btn').click({ force: true });   // revealed on hover; force past opacity

        const overlay = page.locator('.ce-popout-overlay');
        await expect(overlay).toHaveCount(1);
        // Full-viewport writing surface (appended to document.body).
        const box = await overlay.boundingBox();
        const viewport = page.viewportSize();
        expect(box!.width).toBeGreaterThan(viewport!.width - 4);
        expect(box!.height).toBeGreaterThan(viewport!.height - 4);
        // Header: obvious Back button + the field's title; right rail: velocity variables.
        await expect(overlay.getByRole('button', { name: 'Back' })).toBeVisible();
        await expect(overlay.locator('.ce-popout-title')).toHaveText('Template');
        await expect(overlay.locator('.ce-popout-var', { hasText: 'Encoded Data' })).toBeVisible();

        // Esc closes; the editor returns to the form.
        await page.keyboard.press('Escape');
        await expect(page.locator('.ce-popout-overlay')).toHaveCount(0);
        await expect(page.locator('.panel .ce').first()).toBeVisible();

        // Back button closes too.
        await editor.locator('.ce-pop-btn').click({ force: true });
        await expect(page.locator('.ce-popout-overlay')).toHaveCount(1);
        await page.locator('.ce-popout-overlay').getByRole('button', { name: 'Back' }).click();
        await expect(page.locator('.ce-popout-overlay')).toHaveCount(0);
    });

});
