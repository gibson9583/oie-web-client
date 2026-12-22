import type { Page } from '@playwright/test';
import { test, expect } from './base.js';
import { mockEngine } from './mock.js';

/*
 * Focused e2e for the React message browser (web-administrator/client/react/
 * views/messages.jsx). Covers: the paginated results table renders the message
 * id + per-connector source/destination rows, the Message Tasks pane shows the
 * Swing-parity buttons in order, selection gates Remove/Reprocess Message, the
 * status filter dropdown opens, and Send Message opens the editor dialog.
 *
 * The Export Results ZIP flow is covered by export.spec.js (which must keep
 * passing); this spec deliberately does not re-test it.
 */

const CID = 'c-started';

// A message with a source (metaDataId 0) and one destination (metaDataId 1),
// in the XStream Map<Integer,ConnectorMessage> wire shape the client decodes.
const MESSAGE = {
    messageId: '12345',
    channelId: CID,
    serverId: 's1',
    receivedDate: { time: 1700000000000 },
    processed: true,
    connectorMessages: {
        entry: [
            {
                int: 0,
                connectorMessage: {
                    metaDataId: 0,
                    connectorName: 'Source',
                    status: 'RECEIVED',
                    receivedDate: { time: 1700000000000 },
                    raw: { content: 'MSH|^~\\&|SENDER|FAC|RECV|FAC|20231101||ADT^A01|MSG00001|P|2.3' },
                    // An error block, so the Errors tab (and its popout) renders.
                    processingErrorContent: { content: 'DataTypeException: Invalid HL7 message\n\tat com.mirth.connect.plugins.datatypes.hl7v2.HL7v2Serializer' },
                    // Source map (intentionally unsorted) to exercise the Mappings tab's sort.
                    sourceMapContent: { content: { map: { entry: [
                        { string: ['zebra', 'val-z'] },
                        { string: ['alpha', 'val-a'] },
                        { string: ['mango', 'val-m'] }
                    ] } } }
                }
            },
            {
                int: 1,
                connectorMessage: {
                    metaDataId: 1,
                    connectorName: 'HTTP Sender',
                    status: 'SENT',
                    receivedDate: { time: 1700000001000 },
                    sendDate: { time: 1700000002000 },
                    sendAttempts: 1,
                    encoded: { content: '<encoded>payload</encoded>', dataType: 'XML' }
                }
            }
        ]
    }
};

const MESSAGE_FIXTURES = {
    // Paginated search: the one message on the first batch, empty after.
    [`GET /channels/${CID}/messages`]: (req: any) => {
        const offset = Number(new URL(req.url()).searchParams.get('offset') || 0);
        return { list: { message: offset > 0 ? [] : [MESSAGE] } };
    },
    [`GET /channels/${CID}/messages/count`]: { long: 1 },
    // Connector names map (metaDataId -> name) for the Connector dropdown + dialogs.
    [`GET /channels/${CID}/connectorNames`]: { map: { entry: [
        { int: 0, string: 'Source' },
        { int: 1, string: 'HTTP Sender' }
    ] } },
    [`GET /channels/${CID}/metaDataColumns`]: '',
    // Channel name lookup for the 'Channel Messages - <name>' banner title.
    'GET /channels/idsAndNames': { map: { entry: [{ string: [CID, 'Demo Started'] }] } },
    // Deployed status drives Send Message and stop/remove/restart behavior.
    [`GET /channels/${CID}/status`]: { dashboardStatus: {
        channelId: CID, name: 'Demo Started', state: 'STARTED', statistics: {}, statusType: 'CHANNEL',
        childStatuses: { dashboardStatus: [
            { channelId: CID, metaDataId: 0, name: 'Source', statusType: 'SOURCE_CONNECTOR' },
            { channelId: CID, metaDataId: 1, name: 'HTTP Sender', statusType: 'DESTINATION_CONNECTOR' },
        ] },
    } },
    // Full message + attachments fetched when a row is selected (detail pane).
    [`GET /channels/${CID}/messages/12345`]: MESSAGE,
    [`GET /channels/${CID}/messages/12345/attachments`]: ''
};

test.beforeEach(async ({ page }) => {
    await mockEngine(page, MESSAGE_FIXTURES);
});

test('renders results and the Message Tasks pane', async ({ page }) => {
    await page.goto(`/messages/${CID}`);

    // Auto-search populated the grid with the source row's message id.
    await expect(page.getByText('12345', { exact: true })).toBeVisible();
    // Destinations expand by default — the destination connector row is visible.
    await expect(page.getByText('HTTP Sender', { exact: true })).toBeVisible();

    // Message Tasks pane — Swing-parity buttons, always-visible ones.
    await expect(page.getByRole('button', { name: 'Refresh', exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Send Message', exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Import Messages', exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Export Results', exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Remove All Messages', exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Remove Results', exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Reprocess Results', exact: true })).toBeVisible();
});

test('Remove All can temporarily stop and restart a running channel', async ({ page }) => {
    await page.goto(`/messages/${CID}`);
    await expect(page.getByText('12345', { exact: true })).toBeVisible();

    await page.getByRole('button', { name: 'Remove All Messages', exact: true }).click();
    const options = page.getByRole('dialog', { name: 'Remove All Messages' });
    const includeRunning = options.getByRole('checkbox', { name: /Include selected channels that are not stopped/ });
    await expect(includeRunning).toBeEnabled();
    await expect(includeRunning).not.toBeChecked();
    await expect(options.getByRole('checkbox', { name: 'Clear statistics for affected channels' })).toBeChecked();
    await includeRunning.check();
    await options.getByRole('button', { name: 'Remove All', exact: true }).click();

    const confirmation = page.getByRole('dialog', { name: 'Remove All Messages' }).last();
    await confirmation.getByRole('textbox').fill('REMOVEALL');
    const requestPromise = page.waitForRequest((request) =>
        request.method() === 'DELETE' &&
        new URL(request.url()).pathname === `/api/channels/${CID}/messages/_removeAll`);
    await confirmation.getByRole('button', { name: 'OK', exact: true }).click();

    const request = await requestPromise;
    const params = new URL(request.url()).searchParams;
    expect(params.get('restartRunningChannels')).toBe('true');
    expect(params.get('clearStatistics')).toBe('true');
    await expect(page.getByText('All messages removed', { exact: true })).toBeVisible();
});

test('selection gates Remove/Reprocess Message', async ({ page }) => {
    await page.goto(`/messages/${CID}`);
    await expect(page.getByText('12345', { exact: true })).toBeVisible();

    // Hidden until a message is selected.
    await expect(page.getByRole('button', { name: 'Remove Message', exact: true })).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Reprocess Message', exact: true })).toHaveCount(0);

    // Click the source row → selection-gated tasks appear.
    await page.getByText('12345', { exact: true }).click();
    await expect(page.getByRole('button', { name: 'Remove Message', exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Reprocess Message', exact: true })).toBeVisible();

    // Detail pane loaded the message content tabs (Raw is the first content tab).
    await expect(page.getByRole('tab', { name: 'Raw', exact: true })).toBeVisible();
    await expect(page.getByRole('tab', { name: 'Mappings', exact: true })).toBeVisible();
});

test('a slower detail request cannot replace a newer connector selection from the same message', async ({ page }) => {
    let detailRequests = 0;
    await mockEngine(page, { ...MESSAGE_FIXTURES, [`GET /channels/${CID}/messages/12345`]: async () => {
        detailRequests++;
        await new Promise(resolve => setTimeout(resolve, detailRequests === 1 ? 150 : 10));
        return MESSAGE;
    } });
    await page.goto(`/messages/${CID}`);
    await expect(page.getByText('12345', { exact: true })).toBeVisible();

    await page.getByText('12345', { exact: true }).click();
    await page.getByText('HTTP Sender', { exact: true }).click();

    await expect(page.getByRole('tab', { name: 'Encoded', exact: true })).toBeVisible();
    await expect(page.getByRole('tab', { name: 'Raw', exact: true })).toHaveCount(0);
});

test('audits explicit PHI searches and accessed connector messages, but not the initial search', async ({ page }) => {
    const phiMessage = JSON.parse(JSON.stringify(MESSAGE));
    phiMessage.connectorMessages.entry[0].connectorMessage.metaDataMap = {
        entry: [{ string: ['PATIENT_ID', 'patient-42'] }]
    };
    let queried = 0;
    page.on('request', request => {
        if (new URL(request.url()).pathname === '/api/channels/_auditQueriedPHIMessage') queried++;
    });
    await mockEngine(page, {
        ...MESSAGE_FIXTURES,
        [`GET /channels/${CID}/metaDataColumns`]: { list: { metaDataColumn: [{ name: 'PATIENT_ID', type: 'STRING' }] } },
        [`GET /channels/${CID}/messages/12345`]: phiMessage,
        'POST /channels/_auditAccessedPHIMessage': '',
    });
    await page.goto(`/messages/${CID}`);
    await expect(page.getByText('12345', { exact: true })).toBeVisible();
    expect(queried).toBe(0);

    await page.getByRole('button', { name: 'Advanced…', exact: true }).click();
    const advanced = page.getByRole('dialog', { name: 'Advanced Search Filter' });
    await advanced.getByRole('button', { name: 'New', exact: true }).nth(1).click();
    const metadataTable = advanced.locator('table', { hasText: 'Metadata' });
    await metadataTable.locator('select').nth(1).selectOption('=');
    await metadataTable.locator('input[type="text"]').fill('patient-query');
    await metadataTable.locator('input[type="checkbox"]').check();
    await advanced.getByRole('button', { name: 'OK', exact: true }).click();

    const queriedRequest = page.waitForRequest(request =>
        request.method() === 'POST' && new URL(request.url()).pathname === '/api/channels/_auditQueriedPHIMessage');
    await page.getByRole('button', { name: 'Search', exact: true }).click();
    const queryBody = (await queriedRequest).postData() || '';
    expect(queryBody).toContain('Channel[id=c-started,name=Demo Started]');
    expect(queryBody).toContain('<string>patientId</string><string>patient-query</string>');
    expect(queried).toBe(1);

    const accessedRequest = page.waitForRequest(request =>
        request.method() === 'POST' && new URL(request.url()).pathname === '/api/channels/_auditAccessedPHIMessage');
    await page.getByText('12345', { exact: true }).click();
    const accessedBody = (await accessedRequest).postData() || '';
    expect(accessedBody).toContain('<string>patientId</string><string>patient-42</string>');
    expect(accessedBody).toContain('<string>messageId</string><string>12345</string>');
});

test('remembers Custom Metadata search keys per channel, never values', async ({ page }) => {
    const searches: URLSearchParams[] = [];
    page.on('request', request => {
        const url = new URL(request.url());
        if (request.method() === 'GET' && url.pathname === `/api/channels/${CID}/messages`) searches.push(url.searchParams);
    });
    await mockEngine(page, {
        ...MESSAGE_FIXTURES,
        [`GET /channels/${CID}/metaDataColumns`]: { list: { metaDataColumn: [
            { name: 'PATIENT_ID', type: 'STRING' }, { name: 'ACCESSION_NUMBER', type: 'STRING' }
        ] } },
    });
    await page.goto(`/messages/${CID}`);
    await expect(page.getByText('12345', { exact: true })).toBeVisible();

    await page.getByRole('button', { name: 'Advanced…', exact: true }).click();
    let advanced = page.getByRole('dialog', { name: 'Advanced Search Filter' });
    let metadataTable = advanced.locator('table', { hasText: 'Metadata' });
    await expect(metadataTable.locator('tbody tr')).toHaveCount(0);
    await advanced.getByRole('button', { name: 'New', exact: true }).nth(1).click();
    await metadataTable.locator('select').nth(0).selectOption('ACCESSION_NUMBER');
    await metadataTable.locator('select').nth(1).selectOption('=');
    await metadataTable.locator('input[type="text"]').fill('ACC-SECRET-1');
    await advanced.getByRole('button', { name: 'OK', exact: true }).click();

    const stored = await page.evaluate(() => Object.keys(localStorage)
        .filter(k => k.startsWith('oie-meta-search-keys:'))
        .map(k => localStorage.getItem(k)).join(''));
    expect(stored).toContain('ACCESSION_NUMBER');
    expect(stored).not.toContain('ACC-SECRET-1');

    // Reopening the channel runs the default search — no metadata criteria.
    searches.length = 0;
    await page.reload();
    await expect(page.getByText('12345', { exact: true })).toBeVisible();
    expect(searches.length).toBeGreaterThan(0);
    expect(searches.every(p => !p.has('metaDataSearch') && !p.has('metaDataCaseInsensitiveSearch'))).toBe(true);

    // Advanced pre-populates the remembered key + operator with an empty value.
    await page.getByRole('button', { name: 'Advanced…', exact: true }).click();
    advanced = page.getByRole('dialog', { name: 'Advanced Search Filter' });
    metadataTable = advanced.locator('table', { hasText: 'Metadata' });
    await expect(metadataTable.locator('tbody tr')).toHaveCount(1);
    await expect(metadataTable.locator('select').nth(0)).toHaveValue('ACCESSION_NUMBER');
    await expect(metadataTable.locator('select').nth(1)).toHaveValue('=');
    await expect(metadataTable.locator('input[type="text"]')).toHaveValue('');

    // Left empty, the remembered row is not searched.
    await advanced.getByRole('button', { name: 'OK', exact: true }).click();
    searches.length = 0;
    await page.getByRole('button', { name: 'Search', exact: true }).click();
    await expect.poll(() => searches.length).toBeGreaterThan(0);
    expect(searches.every(p => !p.has('metaDataSearch'))).toBe(true);
});

test('skips remembered metadata when the last column was removed', async ({ page }) => {
    await page.addInitScript(() => localStorage.setItem('oie-meta-search-keys:c-started:e2e-server-1:1',
        JSON.stringify([{ column: 'ACCESSION_NUMBER', operator: '=', ignoreCase: true }])));
    await page.goto(`/messages/${CID}`);
    await expect(page.getByText('12345', { exact: true })).toBeVisible();

    await page.getByRole('button', { name: 'Advanced…', exact: true }).click();
    const advanced = page.getByRole('dialog', { name: 'Advanced Search Filter' });
    await expect(advanced.locator('table', { hasText: 'Metadata' }).locator('tbody tr')).toHaveCount(0);
    await advanced.getByRole('button', { name: 'OK', exact: true }).click();
    expect(await page.evaluate(() => localStorage.getItem('oie-meta-search-keys:c-started:e2e-server-1:1'))).toBeNull();
});

for (const columnStillExists of [true, false]) {
    test(`waits for metadata before restoring remembered rows (column exists: ${columnStillExists})`, async ({ page }) => {
        let release!: () => void;
        const pending = new Promise<void>(resolve => { release = resolve; });
        await mockEngine(page, {
            ...MESSAGE_FIXTURES,
            [`GET /channels/${CID}/metaDataColumns`]: async () => {
                await pending;
                return { list: { metaDataColumn: [{ name: columnStillExists ? 'ACCESSION_NUMBER' : 'PATIENT_ID', type: 'STRING' }] } };
            },
        });
        await page.addInitScript(() => localStorage.setItem('oie-meta-search-keys:c-started:e2e-server-1:1',
            JSON.stringify([{ column: 'ACCESSION_NUMBER', operator: '=', ignoreCase: true }])));
        try {
            await page.goto(`/messages/${CID}`);
            const button = page.getByRole('button', { name: 'Advanced…', exact: true });
            await expect(button).toBeDisabled();
            await expect(page.getByRole('dialog', { name: 'Advanced Search Filter' })).toHaveCount(0);
            release();
            await expect(button).toBeEnabled();
            await button.click();
            const advanced = page.getByRole('dialog', { name: 'Advanced Search Filter' });
            const table = advanced.locator('table', { hasText: 'Metadata' });
            await expect(table.locator('tbody tr')).toHaveCount(columnStillExists ? 1 : 0);
            if (columnStillExists) {
                await expect(table.locator('select').first()).toHaveValue('ACCESSION_NUMBER');
                await expect(table.locator('select').nth(1)).toHaveValue('=');
                await expect(table.locator('input[type="text"]')).toHaveValue('');
                await expect(table.locator('input[type="checkbox"]')).toBeChecked();
            }
        } finally { release(); }
    });
}

test('preserves remembered metadata through a failed load and retry', async ({ page }) => {
    let loads = 0;
    await mockEngine(page, {
        ...MESSAGE_FIXTURES,
        [`GET /channels/${CID}/metaDataColumns`]: () => ++loads === 1
            ? { __status: 500, body: { error: 'metadata temporarily unavailable' } }
            : { list: { metaDataColumn: [{ name: 'ACCESSION_NUMBER', type: 'STRING' }] } },
    });
    await page.addInitScript(() => localStorage.setItem('oie-meta-search-keys:c-started:e2e-server-1:1',
        JSON.stringify([{ column: 'ACCESSION_NUMBER', operator: '=', ignoreCase: true }])));
    await page.goto(`/messages/${CID}`);
    const errorDialog = page.getByRole('dialog', { name: 'Error' });
    await expect(errorDialog).toContainText('metadata temporarily unavailable');
    await errorDialog.getByRole('button', { name: 'Close' }).last().click();
    const button = page.getByRole('button', { name: 'Advanced…', exact: true });
    await expect(button).toBeDisabled();
    expect(await page.evaluate(() => JSON.parse(localStorage.getItem('oie-meta-search-keys:c-started:e2e-server-1:1')!)))
        .toEqual([{ column: 'ACCESSION_NUMBER', operator: '=', ignoreCase: true }]);

    await page.getByRole('button', { name: 'Search', exact: true }).click();
    await expect(page.getByText('12345', { exact: true })).toBeVisible();
    await expect(button).toBeEnabled();
    await button.click();
    const table = page.getByRole('dialog', { name: 'Advanced Search Filter' }).locator('table', { hasText: 'Metadata' });
    await expect(table.locator('select').first()).toHaveValue('ACCESSION_NUMBER');
    await expect(table.locator('input[type="text"]')).toHaveValue('');
});

test('audits the first explicit PHI search after metadata loading recovers', async ({ page }) => {
    let metadataLoads = 0;
    let messageSearches = 0;
    let queried = 0;
    page.on('request', request => {
        if (new URL(request.url()).pathname === '/api/channels/_auditQueriedPHIMessage') queried++;
    });
    await mockEngine(page, {
        ...MESSAGE_FIXTURES,
        [`GET /channels/${CID}/metaDataColumns`]: () => ++metadataLoads === 1
            ? { __status: 500, body: { error: 'metadata temporarily unavailable' } }
            : { list: { metaDataColumn: [{ name: 'PATIENT_ID', type: 'STRING' }] } },
        [`GET /channels/${CID}/messages`]: () => {
            messageSearches++;
            return { list: { message: [MESSAGE] } };
        }
    });
    await page.goto(`/messages/${CID}`);

    const errorDialog = page.getByRole('dialog', { name: 'Error' });
    await expect(errorDialog).toContainText('metadata temporarily unavailable');
    await errorDialog.getByRole('button', { name: 'Close' }).last().click();
    expect(messageSearches).toBe(0);
    expect(queried).toBe(0);

    await page.getByPlaceholder('Search message content…').fill('lookup');
    const queriedRequest = page.waitForRequest(request =>
        request.method() === 'POST' && new URL(request.url()).pathname === '/api/channels/_auditQueriedPHIMessage');
    await page.getByRole('button', { name: 'Search', exact: true }).click();
    await page.getByRole('dialog', { name: 'Select an Option' }).getByRole('button', { name: 'Yes' }).click();
    expect((await queriedRequest).postData()).toContain('PATIENT_ID');

    await expect(page.getByText('12345', { exact: true })).toBeVisible();
    expect(metadataLoads).toBe(2);
    expect(messageSearches).toBe(1);
    expect(queried).toBe(1);
});

test('audits a submitted PHI query even when the message search fails', async ({ page }) => {
    let searches = 0;
    await mockEngine(page, {
        ...MESSAGE_FIXTURES,
        [`GET /channels/${CID}/metaDataColumns`]: { list: { metaDataColumn: [{ name: 'PATIENT_ID', type: 'STRING' }] } },
        [`GET /channels/${CID}/messages`]: () => ++searches === 1
            ? { list: { message: [MESSAGE] } }
            : { __status: 500, body: { error: 'message query unavailable' } }
    });
    await page.goto(`/messages/${CID}`);
    await expect(page.getByText('12345', { exact: true })).toBeVisible();

    const queriedRequest = page.waitForRequest(request =>
        request.method() === 'POST' && new URL(request.url()).pathname === '/api/channels/_auditQueriedPHIMessage');
    await page.getByRole('button', { name: 'Search', exact: true }).click();

    await queriedRequest;
    await expect(page.getByRole('dialog', { name: 'Error' })).toContainText('message query unavailable');
});

test('surfaces attachment-list failures in the selected message detail', async ({ page }) => {
    await mockEngine(page, {
        ...MESSAGE_FIXTURES,
        [`GET /channels/${CID}/messages/12345/attachments`]: { __status: 500, body: { error: 'attachment store unavailable' } }
    });
    await page.goto(`/messages/${CID}`);
    await page.getByText('12345', { exact: true }).click();

    const errorDialog = page.getByRole('dialog', { name: 'Error' });
    await expect(errorDialog).toContainText('attachment store unavailable');
    await errorDialog.getByRole('button', { name: 'Close' }).last().click();
    await page.getByRole('tab', { name: 'Attachments', exact: true }).click();
    await expect(page.getByText(/Failed to load attachments:.*attachment store unavailable/).last()).toBeVisible();
});

test('Mappings tab is a sortable table with a sticky header banner', async ({ page }) => {
    await page.goto(`/messages/${CID}`);
    await expect(page.getByText('12345', { exact: true })).toBeVisible();
    await page.getByText('12345', { exact: true }).click();
    await page.getByRole('tab', { name: 'Mappings', exact: true }).click();

    // Scope to the mappings table (its Scope/Variable/Value header is unique).
    const mappings = page.locator('table.dt').filter({
        has: page.getByRole('columnheader', { name: 'Scope', exact: true })
    });
    const variables = mappings.locator('tbody tr td:nth-child(2)');

    // Rows render in source-map (unsorted) order to start.
    await expect(variables).toHaveText(['zebra', 'alpha', 'mango']);

    // The header is a sticky, sortable banner; clicking Variable sorts ascending.
    const variableHeader = mappings.getByRole('columnheader', { name: /Variable/ });
    await expect(variableHeader).toHaveClass(/sortable/);
    await expect(variableHeader).toHaveCSS('position', 'sticky');
    await variableHeader.click();
    await expect(variables).toHaveText(['alpha', 'mango', 'zebra']);
    await expect(variableHeader.locator('.sort-arrow')).toHaveText('▲');

    // Clicking again reverses the sort.
    await variableHeader.click();
    await expect(variables).toHaveText(['zebra', 'mango', 'alpha']);
    await expect(variableHeader.locator('.sort-arrow')).toHaveText('▼');
});

test('a content stage pops out full screen; a mapping opens on double-click', async ({ page }) => {
    await page.goto(`/messages/${CID}`);
    await expect(page.getByText('12345', { exact: true })).toBeVisible();
    await page.getByText('12345', { exact: true }).click();

    // The active content tab's toolbar offers Full Screen — a content-sized
    // modal with JUST that stage (title names message, connector, stage).
    await page.getByRole('button', { name: 'Full Screen' }).click();
    const stageDialog = page.getByRole('dialog', { name: 'Message 12345 — Source — Raw' });
    await expect(stageDialog).toBeVisible();
    await expect(stageDialog).toHaveClass(/fit/);
    await expect(stageDialog).toContainText('MSG00001');
    await stageDialog.getByRole('button', { name: 'Close' }).last().click();
    await expect(stageDialog).toBeHidden();

    // Each error block pops out on its own, same modal, title names the kind.
    await page.getByRole('tab', { name: 'Errors', exact: true }).click();
    await page.getByRole('button', { name: 'Full Screen' }).click();
    const errorDialog = page.getByRole('dialog', { name: 'Message 12345 — Source — Processing Error' });
    await expect(errorDialog).toBeVisible();
    await expect(errorDialog).toContainText('DataTypeException');
    await expect(errorDialog.getByRole('button', { name: 'Copy' })).toBeVisible();
    await errorDialog.getByRole('button', { name: 'Close' }).last().click();
    await expect(errorDialog).toBeHidden();

    // Mappings has no popout button; double-clicking a row opens that value —
    // the Swing ViewContentDialog ("Mapping Value").
    await page.getByRole('tab', { name: 'Mappings', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Full Screen' })).toBeHidden();
    await page.getByRole('cell', { name: 'zebra', exact: true }).dblclick();
    const mappingDialog = page.getByRole('dialog', { name: 'Mapping Value' });
    await expect(mappingDialog).toBeVisible();
    await expect(mappingDialog).toHaveClass(/fit/);
    await expect(mappingDialog).toContainText('val-z');
    await expect(mappingDialog.getByRole('button', { name: 'Copy' })).toBeVisible();
    await mappingDialog.getByRole('button', { name: 'Close' }).last().click();
    await expect(mappingDialog).toBeHidden();
});

test('status filter dropdown opens with the Swing statuses', async ({ page }) => {
    await page.goto(`/messages/${CID}`);
    await expect(page.getByText('12345', { exact: true })).toBeVisible();

    // The compact status trigger reads "Any" (plus a ▾ caret) until a status is
    // chosen — open its checklist of the Swing statuses. Scope assertions to the
    // dropdown menu so they don't collide with the status tags in the table.
    await page.getByRole('button', { name: /^Any/ }).click();
    const menu = page.getByRole('menu');
    await expect(menu).toBeVisible();
    await expect(menu.getByText('RECEIVED', { exact: true })).toBeVisible();
    await expect(menu.getByText('QUEUED', { exact: true })).toBeVisible();
    await expect(menu.getByText('PENDING', { exact: true })).toBeVisible();
    await expect(menu.getByRole('menuitem', { name: 'Clear (Any)' })).toBeVisible();
    // The statuses are a checklist, and say so — they used to be bare checkboxes
    // inside a div that carried no menu semantics at all.
    await expect(menu.getByRole('menuitemcheckbox', { name: 'QUEUED' })).toHaveAttribute('aria-checked', 'false');
});

test('the date criteria use the app\'s own picker, and keep the value shape', async ({ page }) => {
    await page.setViewportSize({ width: 1500, height: 800 });
    await page.goto(`/messages/${CID}`);

    // No native datetime-local left: the browser's panel can't take the app's
    // theme, and can't say which zone the value is read in.
    await expect(page.locator('input[type="datetime-local"]')).toHaveCount(0);

    const start = page.getByRole('button', { name: 'Start date' });
    await start.click();
    const pop = page.locator('.dtf-pop');
    await expect(pop).toBeVisible();
    await expect(pop.getByText(/^Entered in /)).toBeVisible();

    // Pick a day, then type the time into the two spinners.
    await pop.locator('.rdp-day_button', { hasText: /^15$/ }).first().click();
    await pop.getByRole('textbox', { name: 'Hour' }).fill('9');
    await pop.getByRole('textbox', { name: 'Hour' }).press('Enter');
    await pop.getByRole('textbox', { name: 'Minute' }).fill('30');
    await pop.getByRole('textbox', { name: 'Minute' }).press('Enter');
    await expect(start).toContainText(/-15 09:30$/);

    // Up/Down step the field and wrap, so a time can be dialled without typing.
    await pop.getByRole('textbox', { name: 'Minute' }).press('ArrowUp');
    await expect(start).toContainText(/-15 09:31$/);
    await pop.getByRole('textbox', { name: 'Hour' }).fill('0');
    await pop.getByRole('textbox', { name: 'Hour' }).press('Enter');
    await pop.getByRole('textbox', { name: 'Hour' }).press('ArrowDown');
    await expect(start).toContainText(/-15 23:31$/);

    await page.keyboard.press('Escape');
    await expect(pop).toHaveCount(0);
    await expect(start).toBeFocused();

    /* The point of the exercise: the field still produces the same
       YYYY-MM-DDTHH:mm string the native input did, so everything downstream of
       it — buildParams, toCalendarParam, the summary — is untouched. */
    await page.locator('.panel.filter-collapse').getByRole('button', { name: 'Search', exact: true }).click();
    await expect(page.getByText(/Date Range: \d{4}-\d{2}-15 23:31 to/)).toBeVisible();
});

test('the browser opens without a channel and the picker is the way in', async ({ page }) => {
    await page.setViewportSize({ width: 1500, height: 800 });
    await page.goto('/messages');

    /* The criteria bar is there, led by the channel picker, but there is nothing
       to search yet — and every task acts on a channel, so the pane stays empty
       rather than offering actions that cannot run. */
    const picker = page.locator('.filter-collapse select').first();
    await expect(picker).toBeVisible();
    await expect(picker).toHaveValue('');
    await expect(page.locator('.dt-empty')).toContainText('Choose a channel');
    await expect(page.locator('.view-tasks .taskbar')).toHaveCount(0);

    // Choosing one moves the URL, so a search stays identified by its address.
    await picker.selectOption(CID);
    await expect(page).toHaveURL(new RegExp(`/messages/${CID}$`));
    await expect(page.locator('.view-tasks .taskbar')).toHaveCount(1);
    await expect(page.locator('.dt-empty')).toHaveCount(0);
});

test('a channel deep link preselects it in the picker', async ({ page }) => {
    await page.setViewportSize({ width: 1500, height: 800 });
    await page.goto(`/messages/${CID}`);
    await expect(page.getByText('12345', { exact: true })).toBeVisible();
    await expect(page.locator('.filter-collapse select').first()).toHaveValue(CID);
});

test('Send Message opens the editor dialog', async ({ page }) => {
    await page.goto(`/messages/${CID}`);
    await expect(page.getByText('12345', { exact: true })).toBeVisible();

    await page.getByRole('button', { name: 'Send Message', exact: true }).click();
    // The dialog offers the destination table and the Process Message action.
    await expect(page.getByRole('button', { name: 'Process Message', exact: true })).toBeVisible();
    await expect(page.getByText('Send to the following destination(s):')).toBeVisible();
});

test('sets the channel-name banner title', async ({ page }) => {
    await page.goto(`/messages/${CID}`);
    await expect(page.getByText('12345', { exact: true })).toBeVisible();
    // webadmin:set-title fires 'Channel Messages - Demo Started' once the name loads.
    await expect(page.getByText('Channel Messages - Demo Started')).toBeVisible();
});

test('the Search Criteria heading is a keyboard-operable disclosure when wide', async ({ page }) => {
    await page.setViewportSize({ width: 1500, height: 800 });
    await page.goto(`/messages/${CID}`);

    const heading = page.getByRole('button', { name: /Search Criteria/ });
    await expect(heading).toHaveAttribute('aria-expanded', 'true');
    await expect(page.locator('.filter-popover')).toBeVisible();

    // It used to be a click-only <span>: no role, no state, no way in from the keyboard.
    await heading.focus();
    await page.keyboard.press('Enter');
    await expect(heading).toHaveAttribute('aria-expanded', 'false');
    await expect(page.locator('.filter-popover')).toBeHidden();
    await page.keyboard.press('Enter');
    await expect(heading).toHaveAttribute('aria-expanded', 'true');
    await expect(page.locator('.filter-popover')).toBeVisible();
});

test('filter criteria collapse into a Filters popover when narrow', async ({ page }) => {
    await page.setViewportSize({ width: 700, height: 800 });
    await page.goto(`/messages/${CID}`);
    const filtersBtn = page.getByRole('button', { name: 'Filters', exact: true });
    await expect(filtersBtn).toBeVisible();
    await expect(page.locator('.filter-popover')).toBeHidden();
    await filtersBtn.click();
    await expect(page.locator('.filter-popover')).toBeVisible();
    await expect(page.locator('.filter-popover').getByText('Start Date')).toBeVisible();
    // The criteria panel is a .panel (overflow:hidden by default) and the popover drops
    // below it — .filter-collapse must reset overflow or the popover is clipped off-screen.
    await expect(page.locator('.panel.filter-collapse')).toHaveCSS('overflow-x', 'visible');

    // Opening the Advanced modal from the popover closes the popover (no overlap).
    await page.locator('.filter-popover').getByRole('button', { name: 'Advanced…' }).click();
    await expect(page.getByText('Advanced Search Filter')).toBeVisible();
    await expect(page.locator('.filter-popover')).toBeHidden();
});

test('message table columns are resizable + reorderable (like the dashboard)', async ({ page }) => {
    await mockEngine(page, MESSAGE_FIXTURES);
    await page.goto(`/messages/${CID}`);
    const table = page.locator('table.msg-table');
    // decorateColumns wired onto the custom tree table: fixed layout + colgroup +
    // resize grabbers + draggable data headers (the twisty stays pinned first).
    await expect(table).toHaveClass(/dt-resizable/);
    await expect(table.locator('colgroup')).toHaveCount(1);
    await expect(table.locator('thead .col-resize').first()).toBeAttached();
    await expect(table.locator('thead th[draggable="true"]').first()).toBeAttached();
});

const attachmentPath = `/channels/${CID}/messages/${MESSAGE.messageId}/attachments`;

async function openAttachments(page: Page) {
    await page.goto(`/messages/${CID}`);
    await page.getByRole('cell', { name: MESSAGE.messageId, exact: true }).click();
    await page.getByRole('tab', { name: 'Attachments', exact: true }).click();
}

test('Open with overrides a wrong MIME match independently and restores automatic viewing', async ({ page }) => {
    const wrong = { id: 'wrong', type: 'image/png' };
    const generic = { id: 'generic', type: 'application/octet-stream' };
    await mockEngine(page, {
        ...MESSAGE_FIXTURES,
        [`GET ${attachmentPath}`]: { list: { attachment: [wrong, generic] } },
        [`GET ${attachmentPath}/wrong`]: { ...wrong, content: Buffer.from('Résumé').toString('base64') },
        [`GET ${attachmentPath}/generic`]: { ...generic, content: Buffer.from('second file').toString('base64') }
    });
    await openAttachments(page);
    const choices = page.getByRole('combobox', { name: /Open with/i });
    await expect(choices).toHaveCount(2);
    const image = page.getByAltText('Message attachment');
    await expect(image).toHaveCount(1);
    await choices.first().selectOption('textviewer');
    await expect(page.getByText('Résumé', { exact: true })).toBeVisible();
    await expect(image).toHaveCount(0);
    await choices.last().selectOption('textviewer');
    await expect(page.getByText('second file', { exact: true })).toBeVisible();
    await expect(page.getByText('Résumé', { exact: true })).toBeVisible();
    await choices.last().selectOption('');
    await expect(page.getByRole('button', { name: 'Fetch Content' })).toBeVisible();
    await expect(page.getByText('second file', { exact: true })).toHaveCount(0);
    await choices.first().selectOption('');
    await expect(image).toHaveCount(1);
    await expect(page.getByText('Résumé', { exact: true })).toHaveCount(0);
});

for (const mode of ['manual', 'automatic']) for (const surface of ['tab', 'dialog']) test(`${mode} Text Viewer reverses stored Base64 in the ${surface}`, async ({ page }) => {
    const file = { id: 'note', type: mode === 'manual' ? 'application/octet-stream' : 'text/plain' };
    const text = 'Registration note: the appointment is confirmed. Résumé.';
    // Identity encodes binary input before XStream encodes the attachment bytes.
    const stored = Buffer.from(text).toString('base64') + '\r\n';
    let reads = 0;
    await mockEngine(page, {
        ...MESSAGE_FIXTURES,
        [`GET ${attachmentPath}`]: { list: { attachment: file } },
        [`GET ${attachmentPath}/note`]: () => {
            const value = ++reads === 1 ? stored : text;
            return { attachment: { ...file, content: Buffer.from(value).toString('base64') } };
        }
    });
    if (surface === 'tab') await openAttachments(page);
    else {
        await page.goto(`/messages/${CID}`);
        await page.getByRole('cell', { name: MESSAGE.messageId, exact: true }).click({ button: 'right' });
        await page.getByRole('menuitem', { name: 'View Attachment', exact: true }).click();
    }
    const scope = surface === 'tab' ? page.getByRole('tabpanel') : page.getByRole('dialog', { name: /Attachments/ });
    const choice = scope.getByRole('combobox', { name: /Open with/ });
    const decode = scope.getByRole('checkbox', { name: 'Decode Base64 Data' });
    const preview = scope.locator('pre');
    if (mode === 'manual') await choice.selectOption('textviewer');
    await expect(decode).toBeChecked();
    await expect(preview).toHaveText(text);
    await decode.uncheck();
    await expect(preview).toHaveJSProperty('textContent', stored);
    await decode.check();
    await expect(preview).toHaveText(text);
    expect(reads).toBe(1);

    if (mode === 'manual') await choice.selectOption('');
    await choice.selectOption('textviewer');
    await expect.poll(() => reads).toBe(2);
    await expect(preview).toHaveText(text);
    await expect(decode).toHaveCount(0);
    expect(reads).toBe(2);
});

test('Text Viewer preserves ordinary words in automatic and manual modes', async ({ page }) => {
    const file = { id: 'note', type: 'text/plain' };
    // "test" is canonical Base64, but the decoded bytes are not readable UTF-8.
    const word = 'test';
    await mockEngine(page, {
        ...MESSAGE_FIXTURES,
        [`GET ${attachmentPath}`]: { list: { attachment: file } },
        [`GET ${attachmentPath}/note`]: { attachment: { ...file, content: Buffer.from(word).toString('base64') } }
    });
    await openAttachments(page);
    const choice = page.getByRole('combobox', { name: /Open with/ });
    const decode = page.getByRole('checkbox', { name: 'Decode Base64 Data' });
    const preview = page.getByRole('tabpanel').locator('pre');
    await expect(preview).toHaveText(word);
    await expect(decode).not.toBeChecked();
    await choice.selectOption('textviewer');
    await expect(decode).toBeVisible();
    await expect(decode).not.toBeChecked();
    await expect(preview).toHaveText(word);
    await decode.check();
    await expect(preview).toHaveText(Buffer.from(word, 'base64').toString('utf8'));
    await choice.selectOption('');
    await expect(preview).toHaveText(word);
    await expect(decode).not.toBeChecked();
});

test('View Attachment opens a generic file as an image and forgets the override on close', async ({ page }) => {
    const file = { id: 'pixel', type: 'application/octet-stream' };
    const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
    await mockEngine(page, {
        ...MESSAGE_FIXTURES,
        [`GET ${attachmentPath}`]: { list: { attachment: [file] } },
        [`GET ${attachmentPath}/pixel`]: { ...file, content: png }
    });
    await page.goto(`/messages/${CID}`);
    const open = async () => {
        await page.getByRole('cell', { name: MESSAGE.messageId, exact: true }).click({ button: 'right' });
        await page.getByRole('menuitem', { name: 'View Attachment', exact: true }).click();
    };
    await open();
    const dialog = page.getByRole('dialog', { name: /Attachments — Message/ });
    const choice = dialog.getByRole('combobox', { name: /Open with/i });
    await expect(choice.locator('option[value="pdfviewer"]')).toHaveCount(1);
    await expect(choice.locator('option[value="dicomviewer"]')).toHaveCount(0);
    await choice.selectOption('imageviewer');
    await expect(dialog.getByAltText('Message attachment')).toHaveJSProperty('naturalWidth', 1);
    await dialog.getByRole('button', { name: 'Close', exact: true }).last().click();
    await open();
    await expect(choice).toHaveValue('');
    await expect(dialog.getByRole('button', { name: 'Fetch Content' })).toBeVisible();
});

for (const storage of ['direct', 'Base64']) test(`manual Image Viewer decodes ${storage} SVG after an invalid image retry`, async ({ page }) => {
    const file = { id: 'graphic', type: 'application/octet-stream' };
    const svg = storage === 'direct'
        ? '<ns0:svg xmlns:ns0="http://www.w3.org/2000/svg" width="7" height="3"><ns0:rect width="7" height="3"/></ns0:svg>'
        : `<!--${'x'.repeat(4096)}--><svg xmlns="http://www.w3.org/2000/svg" width="7" height="3"><rect width="7" height="3"/></svg>`;
    const stored = storage === 'direct' ? svg : Buffer.from(svg).toString('base64');
    let reads = 0;
    await mockEngine(page, {
        ...MESSAGE_FIXTURES,
        [`GET ${attachmentPath}`]: { list: { attachment: file } },
        [`GET ${attachmentPath}/graphic`]: () => ({
            attachment: { ...file, content: Buffer.from(++reads === 1 ? 'invalid image' : stored).toString('base64') }
        })
    });
    await openAttachments(page);
    await page.getByRole('combobox', { name: /Open with/i }).selectOption('imageviewer');
    await expect(page.getByText(/Could not load image/)).toBeVisible();
    expect(reads).toBe(1);
    await page.getByRole('button', { name: 'Retry', exact: true }).click();
    const image = page.getByAltText('Message attachment');
    await expect(image).toHaveJSProperty('naturalWidth', 7);
    await expect(image).toHaveJSProperty('naturalHeight', 3);
    expect(reads).toBe(2);
});

test('without installed viewers, attachment details and export remain available', async ({ page }) => {
    await page.route('**/webadmin/plugins.json', route => route.fulfill({ json: [] }));
    await mockEngine(page, {
        ...MESSAGE_FIXTURES,
        [`GET ${attachmentPath}`]: { list: { attachment: [{ id: 'note', type: 'text/plain' }] } }
    });
    await openAttachments(page);
    await expect(page.getByRole('button', { name: 'Fetch Content' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Export', exact: true })).toBeVisible();
    await expect(page.getByRole('combobox', { name: /Open with/i })).toHaveCount(0);
});

test('Open with recovers from invalid content and a failed read without changing the attachment', async ({ page }) => {
    const file = { id: 'note', type: 'application/octet-stream' };
    let reads = 0;
    await mockEngine(page, {
        ...MESSAGE_FIXTURES,
        [`GET ${attachmentPath}`]: { list: { attachment: [file] } },
        [`GET ${attachmentPath}/note`]: () => ++reads === 2
            ? { __status: 500, body: 'temporary failure' }
            : { ...file, content: Buffer.from('plain note').toString('base64') }
    });
    await openAttachments(page);
    const choice = page.getByRole('combobox', { name: /Open with/i });
    await choice.selectOption('pdfviewer');
    await expect(page.getByText(/Could not load PDF/i)).toBeVisible();
    await choice.selectOption('textviewer');
    await expect(page.getByText(/Could not load text/i)).toBeVisible();
    await page.getByRole('button', { name: 'Retry', exact: true }).click();
    await expect(page.getByText('plain note', { exact: true })).toBeVisible();
    expect(reads).toBe(3);
});

test('a late text read cannot replace a PDF stored as Base64 by the attachment handler', async ({ page }) => {
    const file = { id: 'document', type: 'application/octet-stream' };
    const pdf = Buffer.from('%PDF-1.4\n1 0 obj\n<< /Type /Catalog >>\nendobj\n%%EOF\n').toString('base64');
    const content = Buffer.from(pdf).toString('base64');
    let release!: () => void;
    const pending = new Promise<void>(resolve => { release = resolve; });
    let reads = 0;
    await mockEngine(page, {
        ...MESSAGE_FIXTURES,
        [`GET ${attachmentPath}`]: { list: { attachment: [file] } },
        [`GET ${attachmentPath}/document`]: async () => {
            if (++reads === 1) await pending;
            return { ...file, content };
        }
    });
    await openAttachments(page);
    const choice = page.getByRole('combobox', { name: /Open with/i });
    await choice.selectOption('textviewer');
    await expect.poll(() => reads).toBe(1);
    await choice.selectOption('pdfviewer');
    const frame = page.locator('iframe[src^="data:application/pdf"]');
    await expect(frame).toHaveAttribute('src', `data:application/pdf;base64,${pdf}`);
    const response = page.waitForResponse(r => new URL(r.url()).pathname.endsWith('/attachments/document'));
    release();
    await (await response).finished();
    await expect(choice).toHaveValue('pdfviewer');
    await expect(frame).toHaveCount(1);
    await expect(page.getByText(pdf, { exact: true })).toHaveCount(0);
});

test('Open with lists only opted-in file viewers and recovers from a plugin render failure', async ({ page }) => {
    await mockEngine(page, {
        ...MESSAGE_FIXTURES,
        [`GET ${attachmentPath}`]: { list: { attachment: [{ id: 'custom', type: 'application/x-note' }] } }
    });
    await page.goto(`/messages/${CID}`);
    const row = page.getByRole('cell', { name: MESSAGE.messageId, exact: true });
    await expect(row).toBeVisible();
    await page.evaluate(async () => {
        const { platform } = await import(String('@oie/web-shell'));
        platform.registerAttachmentViewer({ id: 'legacy', canHandle: () => true, component: () => platform.React.createElement('p', null, 'Automatic note') });
        platform.registerAttachmentViewer({
            id: 'broken', manualLabel: 'Custom viewer', canHandle: () => false,
            component: () => { throw new Error('Cannot display note'); }
        });
    });
    await row.click();
    await page.getByRole('tab', { name: 'Attachments', exact: true }).click();
    const choice = page.getByRole('combobox', { name: /Open with/i });
    await expect(page.getByText('Automatic note', { exact: true })).toBeVisible();
    await expect(choice.locator('option[value="legacy"]')).toHaveCount(0);
    await choice.selectOption({ label: 'Custom viewer' });
    await expect(page.getByText('Cannot display note', { exact: true })).toBeVisible();
    await choice.selectOption('');
    await expect(page.getByText('Automatic note', { exact: true })).toBeVisible();
});

const alwaysChoose = 'Always choose viewer automatically from MIME type';

test('matched attachments remember automatic viewing across surfaces and keep manual overrides available', async ({ page }) => {
    const matched = { id: 'report', type: 'text/plain' };
    const unknown = { id: 'untyped', type: 'application/octet-stream' };
    let reads = 0;
    await mockEngine(page, {
        ...MESSAGE_FIXTURES,
        [`GET ${attachmentPath}`]: { list: { attachment: [matched, unknown] } },
        [`GET ${attachmentPath}/report`]: () => {
            reads++;
            return { ...matched, content: Buffer.from('delivery report').toString('base64') };
        },
        [`GET ${attachmentPath}/untyped`]: { ...unknown, content: Buffer.from('other report').toString('base64') }
    });
    await openAttachments(page);
    const checkbox = page.getByRole('checkbox', { name: alwaysChoose });
    const choices = page.getByRole('combobox', { name: /Open with/ });
    await expect(choices).toHaveCount(2);
    await expect(checkbox).not.toBeChecked();
    await choices.first().selectOption('textviewer');
    await expect(page.getByText('delivery report', { exact: true })).toBeVisible();
    const initialReads = reads;
    await checkbox.check();
    await expect(choices.first()).toHaveValue('textviewer');
    expect(reads).toBe(initialReads);

    await page.goto(`/messages/${CID}`);
    await page.getByRole('cell', { name: MESSAGE.messageId, exact: true }).click({ button: 'right' });
    await page.getByRole('menuitem', { name: 'View Attachment', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: /Attachments — Message/ });
    await expect(dialog.getByText('delivery report', { exact: true })).toBeVisible();
    await expect(dialog.getByRole('checkbox', { name: alwaysChoose })).toHaveCount(0);
    const inDialog = dialog.getByRole('combobox', { name: /Open with/ });
    await expect(inDialog).toHaveCount(1);
    await inDialog.selectOption('textviewer');
    await expect(dialog.getByText('other report', { exact: true })).toBeVisible();
    await dialog.getByRole('button', { name: /Open with/ }).click();
    const automatic = dialog.getByRole('checkbox', { name: alwaysChoose });
    await expect(automatic).toBeChecked();
    await inDialog.first().selectOption('textviewer');
    await automatic.uncheck();
    await expect(inDialog.last()).toHaveValue('textviewer');
    await openAttachments(page);
    await expect(choices).toHaveCount(2);
    await expect(checkbox).not.toBeChecked();
});

test('automatic viewer preference is shared by matching files but isolated by engine and user', async ({ page }) => {
    const files = [{ id: 'first', type: 'text/plain' }, { id: 'second', type: 'text/plain' }];
    let engine = 'e2e-server-1';
    let user = 1;
    await mockEngine(page, {
        ...MESSAGE_FIXTURES,
        'GET /server/id': () => engine,
        'GET /users/current': () => ({ user: { id: user, username: user === 1 ? 'admin' : 'operator' } }),
        [`GET ${attachmentPath}`]: { list: { attachment: files } },
        [`GET ${attachmentPath}/*`]: { content: Buffer.from('attachment preview').toString('base64') }
    });
    const boxes = page.getByRole('checkbox', { name: alwaysChoose });
    await openAttachments(page);
    await boxes.first().check();
    await expect(boxes.last()).toBeChecked();
    user = 2;
    await openAttachments(page);
    await expect(boxes.first()).not.toBeChecked();
    user = 1;
    engine = 'another-engine';
    await openAttachments(page);
    await expect(boxes.first()).not.toBeChecked();
    engine = 'e2e-server-1';
    await openAttachments(page);
    await expect(page.getByRole('button', { name: /Open with/ })).toHaveCount(2);
    await expect(boxes).toHaveCount(0);
});

const viewerFixtures = {
    ...MESSAGE_FIXTURES,
    [`GET ${attachmentPath}`]: { list: { attachment: [{ id: 'report', type: 'text/plain' }] } },
    [`GET ${attachmentPath}/report`]: { content: Buffer.from('delivery report').toString('base64') }
};

async function openAdministrator(page: Page) {
    await page.goto('/settings?tab=administrator');
    await expect(page.locator('select', { hasText: 'Server Default' })).toBeEnabled();
}

async function saveAdministrator(page: Page) {
    await page.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(page.locator('.toast-msg', { hasText: 'Preferences saved' })).toBeVisible();
}

test('Administrator can save and reset the attachment chooser preference', async ({ page }) => {
    await mockEngine(page, viewerFixtures);
    await openAttachments(page);
    await page.getByRole('checkbox', { name: alwaysChoose }).check();
    const row = page.getByText('Message browser attachment type dialog', { exact: true }).locator('..');
    const show = row.getByRole('radio', { name: 'Yes' });
    const hide = row.getByRole('radio', { name: 'No' });
    await openAdministrator(page);
    await expect(hide).toBeChecked();
    await show.check();
    await saveAdministrator(page);
    await openAttachments(page);
    await expect(page.getByRole('checkbox', { name: alwaysChoose })).not.toBeChecked();
    await openAdministrator(page);
    await hide.check();
    await saveAdministrator(page);
    await openAdministrator(page);
    await expect(hide).toBeChecked();
    await page.getByRole('button', { name: 'Restore Defaults', exact: true }).click();
    await expect(show).toBeChecked();
    await openAttachments(page);
    await expect(page.getByRole('checkbox', { name: alwaysChoose })).not.toBeChecked();
});

test('an older attachment tab preserves newer confirmation and page size preferences', async ({ page, context }) => {
    const settings = await context.newPage();
    await mockEngine(page, viewerFixtures);
    await mockEngine(settings);
    const confirmation = settings.getByText('Reprocess/remove messages confirmation', { exact: true }).locator('..');
    await openAdministrator(settings);
    await confirmation.getByRole('radio', { name: 'No' }).check();
    await saveAdministrator(settings);
    await openAttachments(page);
    const automatic = page.getByRole('checkbox', { name: alwaysChoose });
    await expect(automatic).not.toBeChecked();

    await openAdministrator(settings);
    await confirmation.getByRole('radio', { name: 'Yes' }).check();
    const size = settings.getByRole('spinbutton', { name: 'Message browser page size' });
    await size.fill('197');
    await saveAdministrator(settings);
    await automatic.check();
    await openAdministrator(settings);
    await expect(confirmation.getByRole('radio', { name: 'Yes' })).toBeChecked();
    await expect(size).toHaveValue('197');
});

test('saving only the viewer setting preserves newer confirmations in an open message browser', async ({ page, context }) => {
    const other = await context.newPage();
    await mockEngine(page);
    await mockEngine(other, viewerFixtures);
    const confirmation = other.getByText('Reprocess/remove messages confirmation', { exact: true }).locator('..');
    await openAdministrator(other);
    await confirmation.getByRole('radio', { name: 'No' }).check();
    await saveAdministrator(other);
    await openAdministrator(page);

    await openAdministrator(other);
    await confirmation.getByRole('radio', { name: 'Yes' }).check();
    await other.getByRole('spinbutton', { name: 'Message browser page size' }).fill('197');
    await saveAdministrator(other);
    await openAttachments(other);
    const automatic = other.getByRole('checkbox', { name: alwaysChoose });
    await expect(automatic).not.toBeChecked();

    const viewer = page.getByText('Message browser attachment type dialog', { exact: true }).locator('..');
    await viewer.getByRole('radio', { name: 'No' }).check();
    await saveAdministrator(page);
    await expect(automatic).toBeChecked();
    await other.getByRole('button', { name: 'Remove Results', exact: true }).click();
    await expect(other.getByRole('dialog', { name: 'Remove Results', exact: true })).toBeVisible();
    await openAdministrator(page);
    await expect(page.getByRole('spinbutton', { name: 'Message browser page size' })).toHaveValue('197');
});

for (const tab of ['Dashboard', 'Administrator']) test(`an older ${tab} tab preserves a newer automatic viewer choice`, async ({ page, context }) => {
    const other = await context.newPage();
    await mockEngine(page, viewerFixtures);
    await mockEngine(other);
    const cards = other.getByRole('button', { name: 'Card view', exact: true });
    if (tab === 'Administrator') {
        await openAdministrator(other);
        await other.getByRole('spinbutton', { name: 'Message browser page size' }).fill('197');
    } else {
        await other.goto('/dashboard');
        await expect(cards).toBeVisible();
    }
    await openAttachments(page);
    await page.getByRole('checkbox', { name: alwaysChoose }).check();
    if (tab === 'Administrator') await saveAdministrator(other);
    else await cards.click();

    await openAttachments(page);
    await expect(page.getByRole('button', { name: 'Open with…' })).toBeVisible();
    if (tab === 'Administrator') await expect(page.getByRole('spinbutton', { name: 'Page Size', exact: true })).toHaveValue('197');
});

test('Administrator saves an explicit return to the original page size and preserves untouched fields', async ({ page, context }) => {
    const other = await context.newPage();
    await mockEngine(page);
    await mockEngine(other);
    await openAdministrator(page);
    const size = page.getByRole('spinbutton', { name: 'Message browser page size' });
    await expect(size).toHaveValue('20');
    await openAdministrator(other);
    await other.getByRole('spinbutton', { name: 'Message browser page size' }).fill('50');
    await other.getByRole('spinbutton', { name: 'Event browser page size' }).fill('75');
    await saveAdministrator(other);

    await size.fill('50');
    await size.fill('20');
    await saveAdministrator(page);
    await openAdministrator(page);
    await expect(size).toHaveValue('20');
    await expect(page.getByRole('spinbutton', { name: 'Event browser page size' })).toHaveValue('75');
});

test('an explicit viewer choice survives a later change in a different tab until Save', async ({ page, context }) => {
    const other = await context.newPage();
    await mockEngine(page);
    await mockEngine(other, viewerFixtures);
    await openAdministrator(page);
    const viewer = page.getByText('Message browser attachment type dialog', { exact: true }).locator('..');
    const show = viewer.getByRole('radio', { name: 'Yes' });
    await expect(show).toBeChecked();
    await viewer.getByRole('radio', { name: 'No' }).check();
    await show.check();

    await openAttachments(other);
    const automatic = other.getByRole('checkbox', { name: alwaysChoose });
    await automatic.check();
    await expect(show).toBeChecked();
    await saveAdministrator(page);
    await expect(automatic).not.toBeChecked();

    // After Save the row follows external changes again.
    await automatic.check();
    await expect(viewer.getByRole('radio', { name: 'No' })).toBeChecked();
});
