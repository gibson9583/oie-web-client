import type { Page } from '@playwright/test';
import { test, expect } from './base.js';
import { mockEngine } from './mock.js';

const channelId = 'c-started';
const messageId = '12345';
const messagesPath = `/channels/${channelId}/messages`;
const reprocessPath = `${messagesPath}/${messageId}/_reprocess`;
const overwriteLabel = 'Overwrite existing messages and update statistics';
const entries = [
    { int: 0, string: 'Source' },
    { int: 2, string: 'Succeeded Sender' },
    { int: 7, string: 'Failed Sender' },
];
const message = {
    messageId, channelId, processed: true,
    connectorMessages: { entry: entries.map(({ int, string }, index) => ({
        int, connectorMessage: { metaDataId: int, connectorName: string, status: ['RECEIVED', 'SENT', 'ERROR'][index] }
    })) },
};

function status(connectors = entries) {
    return { dashboardStatus: { channelId, statusType: 'CHANNEL', childStatuses: {
        dashboardStatus: connectors.map(({ int, string }) => ({
            channelId, metaDataId: int, name: string, statusType: int === 0 ? 'SOURCE_CONNECTOR' : 'DESTINATION_CONNECTOR'
        }))
    } } };
}

async function browse(page: Page, saved = entries, deployment: unknown = status(), summary: unknown = { __status: 403 }) {
    let writes = 0;
    await mockEngine(page, {
        [`GET ${messagesPath}`]: { list: { message } },
        [`GET ${messagesPath}/${messageId}`]: message,
        [`GET /channels/${channelId}/connectorNames`]: { map: { entry: saved } },
        [`GET /channels/${channelId}/status`]: deployment,
        'POST /channels/_getSummary': summary,
        [`POST ${reprocessPath}`]: () => { writes++; return ''; },
    });
    await page.goto(`/messages/${channelId}`);
    return () => writes;
}

async function reprocess(page: Page, action = 'destination task') {
    const cell = page.getByRole('cell', { name: action === 'source task' ? messageId : 'Failed Sender', exact: true });
    if (action === 'destination row menu') {
        await cell.click({ button: 'right' });
        await page.getByRole('menuitem', { name: 'Reprocess Message', exact: true }).click();
    } else {
        await cell.click();
        await page.getByRole('button', { name: 'Reprocess Message', exact: true }).click();
    }
    return page.getByRole('dialog', { name: 'Reprocessing Options' });
}

async function expectReplay(page: Page, ids: string[] | 'all', replace = false) {
    const request = page.waitForRequest(req =>
        req.method() === 'POST' && new URL(req.url()).pathname === `/api${reprocessPath}`);
    await page.getByRole('dialog', { name: 'Reprocessing Options' }).getByRole('button', { name: 'OK', exact: true }).click();
    const params = new URL((await request).url()).searchParams;
    expect(params.get('replace')).toBe(String(replace));
    expect(params.get('filterDestinations')).toBe(String(ids !== 'all'));
    expect(params.getAll('metaDataId')).toEqual(ids === 'all' ? [] : ids);
}

for (const action of ['destination task', 'destination row menu', 'source task', 'destination task with Select All']) {
    test(`reprocessing uses deployed destinations through the ${action} after a saved deletion`, async ({ page }) => {
        // The previous deployment is still running with both senders.
        await browse(page, entries.filter(row => row.int !== 2));
        const dialog = await reprocess(page, action);
        const source = action === 'source task';
        await expect(dialog.getByRole('row', { name: 'Failed Sender' }).getByRole('checkbox')).toBeChecked();
        await expect(dialog.getByRole('row', { name: 'Succeeded Sender' }).getByRole('checkbox')).toBeChecked({ checked: source });
        const selectAll = action === 'destination task with Select All';
        if (selectAll) await dialog.getByText('Select All', { exact: true }).click();
        const all = source || selectAll;
        if (all) await dialog.getByRole('checkbox', { name: overwriteLabel }).check();
        await expectReplay(page, all ? 'all' : ['7'], all);
    });
}

test('a destination removed from the saved channel remains selectable until redeployment', async ({ page }) => {
    await browse(page, entries.filter(row => row.int !== 7));
    const dialog = await reprocess(page);
    await expect(dialog.getByRole('row', { name: 'Failed Sender' }).getByRole('checkbox')).toBeChecked();
    await expectReplay(page, ['7']);
});

test('the sole deployed destination is still submitted explicitly', async ({ page }) => {
    const single = entries.filter(row => row.int !== 2);
    await browse(page, single, status(single));
    const dialog = await reprocess(page);
    await expect(dialog.getByRole('row', { name: 'Failed Sender' }).getByRole('checkbox')).toBeChecked();
    await expectReplay(page, ['7']);
});

test('without dashboard access a matching channel revision supplies the destinations', async ({ page }) => {
    const summary = `<list><channelSummary><channelId>${channelId}</channelId><channelStatus>
        <deployedDate><time>1</time></deployedDate><deployedRevisionDelta>0</deployedRevisionDelta>
        <channel><id>${channelId}</id><destinationConnectors>
            <connector><metaDataId>2</metaDataId><name>Succeeded Sender</name><enabled>true</enabled></connector>
            <connector><metaDataId>7</metaDataId><name>Failed Sender</name><enabled>true</enabled></connector>
        </destinationConnectors></channel></channelStatus></channelSummary></list>`;
    let summaryReads = 0;
    await browse(page, entries, { __status: 403 }, () => { summaryReads++; return summary; });
    const dialog = await reprocess(page);
    await expect(dialog.getByRole('row', { name: 'Succeeded Sender' }).getByRole('checkbox')).not.toBeChecked();
    await dialog.getByRole('checkbox', { name: overwriteLabel }).check();
    await expectReplay(page, ['7'], true);
    expect(summaryReads).toBe(2);
});

test('an undeployed destination starts with no destinations selected', async ({ page }) => {
    await browse(page, entries, status(entries.filter(row => row.int !== 7)));
    const dialog = await reprocess(page);
    await expect(dialog).toContainText('no longer deployed');
    await expect(dialog.getByRole('row', { name: 'Succeeded Sender' }).getByRole('checkbox')).not.toBeChecked();
    await dialog.getByRole('checkbox', { name: overwriteLabel }).check();
    await expectReplay(page, [], true);
});

test('without deployment access only a non-overwriting replay may use the original ID', async ({ page }) => {
    // RBAC denies dashboard status and the channel summary endpoint returns an empty list.
    const replayCount = await browse(page, entries.filter(row => row.int !== 7), { __status: 403 }, '<list/>');
    const dialog = await reprocess(page);
    await expect(dialog).toContainText('Deployment status is unavailable');
    await expect(dialog.getByText('Select All', { exact: true })).toHaveCount(0);
    const overwrite = dialog.getByRole('checkbox', { name: overwriteLabel });
    await overwrite.check();
    await dialog.getByRole('button', { name: 'OK', exact: true }).click();
    const error = page.getByRole('dialog', { name: 'Error', exact: true });
    await expect(error).toContainText('The selected destinations could not be verified');
    expect(replayCount()).toBe(0);
    await error.getByRole('button', { name: 'Close', exact: true }).last().click();
    await overwrite.uncheck();
    await expectReplay(page, ['7']);
});

for (const statusUnavailable of [false, true]) {
    test(`overwrite stops when ${statusUnavailable ? 'the status lookup fails' : 'the destination is removed'} after the dialog opens`, async ({ page }) => {
        const remaining = status(entries.filter(row => row.int !== 7));
        let deployment: unknown = status();
        const replayCount = await browse(page, entries, () => deployment);
        const dialog = await reprocess(page);
        const removed = dialog.getByRole('row', { name: 'Failed Sender' }).getByRole('checkbox');
        await expect(removed).toBeChecked();
        await dialog.getByRole('checkbox', { name: overwriteLabel }).check();
        deployment = statusUnavailable ? { __status: 503 } : remaining;
        await dialog.getByRole('button', { name: 'OK', exact: true }).click();
        const error = page.getByRole('dialog', { name: 'Error', exact: true });
        await expect(error).toContainText('Reprocess failed');
        expect(replayCount()).toBe(0);
        await error.getByRole('button', { name: 'Close', exact: true }).last().click();

        deployment = remaining;
        await removed.uncheck();
        await dialog.getByRole('row', { name: 'Succeeded Sender' }).getByRole('checkbox').check();
        await expectReplay(page, ['2'], true);
    });
}

test('selection changes during overwrite validation prevent submission', async ({ page }) => {
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    let reads = 0;
    const replayCount = await browse(page, entries, async () => {
        if (++reads === 2) await gate;
        return status();
    });
    try {
        const dialog = await reprocess(page);
        await dialog.getByRole('checkbox', { name: overwriteLabel }).check();
        await dialog.getByRole('button', { name: 'OK', exact: true }).click();
        await expect.poll(() => reads).toBe(2);
        await page.getByRole('cell', { name: messageId, exact: true, includeHidden: true }).evaluate(cell => (cell as HTMLElement).click());
        release();
        await expect(page.getByRole('dialog', { name: 'Error', exact: true })).toContainText('Message selection changed');
        expect(replayCount()).toBe(0);
    } finally {
        release();
    }
});

test('failed deployment lookup stops replay and a retry loads fresh destinations', async ({ page }) => {
    let reads = 0;
    await browse(page, entries, () => ++reads === 1 ? { __status: 503 } : status());
    const dialog = await reprocess(page);
    const error = page.getByRole('dialog', { name: 'Error', exact: true });
    await expect(error).toContainText('Cannot reprocess');
    await expect(dialog).toHaveCount(0);
    await error.getByRole('button', { name: 'Close', exact: true }).last().click();
    await reprocess(page);
    await expectReplay(page, ['7']);
});

test('changing the selection after Select All restores explicit destination IDs', async ({ page }) => {
    await browse(page);
    const dialog = await reprocess(page);
    await dialog.getByText('Select All', { exact: true }).click();
    await dialog.getByRole('row', { name: 'Failed Sender' }).getByRole('checkbox').uncheck();
    await expectReplay(page, ['2']);
});

test('a late deployment lookup cannot open a dialog for a previously selected row', async ({ page }) => {
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    let reads = 0;
    await browse(page, entries, async () => {
        if (++reads === 1) await gate;
        return status();
    });
    await reprocess(page);
    await expect.poll(() => reads).toBe(1);
    const dialog = await reprocess(page, 'source task');
    await expect(dialog).toBeVisible();
    const response = page.waitForResponse('**/api/channels/c-started/status');
    release();
    await (await response).finished();
    await expectReplay(page, 'all');
    await expect(dialog).toHaveCount(0);
});
