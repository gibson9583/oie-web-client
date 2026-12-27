import { test, expect } from './base.js';
import { mockEngine } from './mock.js';
import { CHANNEL_ID, FULL_CHANNEL } from './channel-roundtrip-fixture.js';

/*
 * Serialization safety net for the React channel editor: load a full channel,
 * make one edit, Save, and assert the PUT body round-trips the whole channel
 * (source connector + @class, the transformer's Mapper step, the destination,
 * channel properties, @version) with revision bumped and the edit applied.
 * The save path reuses the legacy serialization verbatim, so this proves the
 * JSX port did not drop/corrupt any of it (which would break channel deploys).
 */

test('channel save round-trips the full channel (serialization preserved)', async ({ page }) => {
    await mockEngine(page, { [`GET /channels/${CHANNEL_ID}`]: { channel: FULL_CHANNEL } });

    // Capture the PUT body; fall through to the mock for everything else.
    let putBody: any = null;
    await page.route((url) => url.pathname === `/api/channels/${CHANNEL_ID}`, async (route) => {
        const req = route.request();
        if (req.method() === 'PUT') { putBody = req.postData(); return route.fulfill({ status: 200, contentType: 'text/plain', body: 'true' }); }
        return route.fallback();
    });

    await page.goto(`/channels/${CHANNEL_ID}/edit`);
    await expect(page.getByRole('tab', { name: 'Summary', exact: true })).toBeVisible();

    // One edit (Name) to dirty the channel so Save Changes appears.
    const nameField = page.locator('.panel input[type=text]').first();
    await expect(nameField).toHaveValue('RT Channel');
    await nameField.fill('RT Channel EDITED');

    await page.getByRole('button', { name: 'Save Changes', exact: true }).click();
    await expect.poll(() => putBody, { timeout: 8000 }).not.toBeNull();

    const sent = JSON.parse(putBody).channel;
    // The edit applied + revision bumped.
    expect(sent.name).toBe('RT Channel EDITED');
    expect(Number(sent.revision)).toBe(4);
    // @version preserved.
    expect(sent['@version']).toBe('4.6.0');
    // Source connector + its @class preserved.
    expect(sent.sourceConnector).toBeTruthy();
    expect(sent.sourceConnector.properties['@class']).toBe('com.mirth.connect.connectors.vm.VmReceiverProperties');
    // Transformer Mapper step preserved (not dropped/corrupted).
    const tx = JSON.stringify(sent.sourceConnector.transformer.elements);
    expect(tx).toContain('MapperStep');
    expect(tx).toContain('Map Patient Id');
    // Destination preserved.
    const dests = sent.destinationConnectors.connector;
    const destArr = Array.isArray(dests) ? dests : [dests];
    expect(destArr).toHaveLength(1);
    expect(destArr[0].name).toBe('Send To Downstream');
    expect(destArr[0].properties['@class']).toBe('com.mirth.connect.connectors.vm.VmDispatcherProperties');
    // Channel properties preserved.
    expect(sent.properties.messageStorageMode).toBe('DEVELOPMENT');
});

test('a conflicting save prompts "Channel Modified" and Overwrite retries with override=true', async ({ page }) => {
    await mockEngine(page, { [`GET /channels/${CHANNEL_ID}`]: { channel: FULL_CHANNEL } });

    // First save attempt goes out with override=false + a startEdit timestamp (the
    // engine's modified-since-opened check). Answer "false" = conflict; the retry
    // after Overwrite must carry override=true.
    const puts: any[] = [];
    await page.route((url) => url.pathname === `/api/channels/${CHANNEL_ID}`, async (route) => {
        const req = route.request();
        if (req.method() === 'PUT') {
            const params = new URL(req.url()).searchParams;
            puts.push({ override: params.get('override'), startEdit: params.get('startEdit') });
            const conflict = params.get('override') !== 'true';
            return route.fulfill({ status: 200, contentType: 'application/json', body: conflict ? 'false' : 'true' });
        }
        return route.fallback();
    });

    await page.goto(`/channels/${CHANNEL_ID}/edit`);
    const nameField = page.locator('.panel input[type=text]').first();
    await expect(nameField).toHaveValue('RT Channel');
    await nameField.fill('RT Channel EDITED');
    await page.getByRole('button', { name: 'Save Changes', exact: true }).click();

    // Swing-parity prompt appears; the conflicting attempt sent override=false + startEdit.
    await expect(page.getByRole('dialog', { name: 'Channel Modified', exact: true }))
        .toContainText('has changed, or its edit timestamp could not be verified. Overwrite it with your changes?');
    expect(puts).toHaveLength(1);
    expect(puts[0].override).toBe('false');
    // The engine parses startEdit with SimpleDateFormat("yyyy-MM-dd'T'HH:mm:ssZ"):
    // NO milliseconds (they make the parse throw and the check silently degrade),
    // RFC-822 zone. The client sends UTC (+0000).
    expect(puts[0].startEdit).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\+0000$/);

    await page.getByRole('button', { name: 'Overwrite', exact: true }).click();
    await expect.poll(() => puts.length, { timeout: 8000 }).toBe(2);
    expect(puts[1].override).toBe('true');
    await expect(page.locator('.toast-msg', { hasText: 'Saved RT Channel EDITED' })).toBeVisible();
});
