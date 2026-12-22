import { test, expect } from './base.js';
import { mockEngine } from './mock.js';

// Exercise overlapping submissions without stopping for confirmation.
test.beforeEach(async ({ page }) => {
    await page.addInitScript(() => localStorage.setItem('webadmin-prefs:e2e-server-1:1', JSON.stringify({ textSearchWarning: false })));
});

const message = (id: number) => ({ messageId: String(id), channelId: 'c-started',
    connectorMessages: { entry: { int: 0, connectorMessage: { metaDataId: 0, connectorName: 'Source', status: 'RECEIVED' } } } });
const rows = (ids: number[]) => ({ list: { message: ids.map(message) } });
async function search(page: any, text: string) {
    await page.getByPlaceholder('Search message content…').fill(text);
    await page.getByRole('button', { name: 'Search', exact: true }).click();
}
async function closeError(page: any) {
    const error = page.getByRole('dialog', { name: 'Error', exact: true });
    await expect(error).toBeVisible();
    await error.getByRole('button', { name: 'Close', exact: true }).last().click();
}

test('F05: failed search retains the displayed filter and its original message boundary for removal', async ({ page }) => {
    let maximum = 12345, removed: URLSearchParams | undefined;
    await mockEngine(page, {
        'GET /channels/c-started/metaDataColumns': { list: { metaDataColumn: [
            { name: 'FACILITY', type: 'STRING' }, { name: 'VISITS', type: 'NUMBER' }, { name: 'ACCESSION', type: 'STRING' },
        ] } },
        'GET /channels/c-started/messages/maxMessageId': () => ({ long: maximum }),
        'GET /channels/c-started/messages': (req: any) => {
            const params = new URL(req.url()).searchParams;
            const columns = params.getAll('textSearchMetaDataColumn');
            if (!params.has('textSearch')) return rows(columns.length ? [] : [12345]);
            if (params.get('textSearch') === 'failed-filter') return { __status: 503, body: 'search failed' };
            // Only ACCESSION contains the search term.
            return rows(columns.includes('ACCESSION') ? [12344] : []);
        },
        'DELETE /channels/c-started/messages': (req: any) => { removed = new URL(req.url()).searchParams; return ''; },
    });
    await page.goto('/messages/c-started');
    await expect(page.getByText('12345', { exact: true })).toBeVisible();
    const submitted = page.waitForRequest(req => new URL(req.url()).searchParams.get('textSearch') === 'displayed-filter');
    await search(page, '  displayed-filter  ');
    expect(new URL((await submitted).url()).searchParams.getAll('textSearchMetaDataColumn')).toEqual(['FACILITY', 'ACCESSION']);
    await expect(page.getByText(/Current Search:.*displayed-filter/)).toBeVisible();
    maximum = 99999; // New messages must not enter the older confirmed result set.
    await search(page, 'failed-filter');
    await closeError(page);
    await expect(page.getByText(/Current Search:.*displayed-filter/)).toBeVisible();
    await expect(page.getByText('12344', { exact: true })).toBeVisible();
    await page.getByRole('button', { name: 'Remove Results', exact: true }).click();
    const confirm = page.getByRole('dialog', { name: 'Remove Results', exact: true });
    await expect(confirm).toContainText('displayed-filter');
    await expect(confirm).toContainText('Includes custom metadata (FACILITY, ACCESSION)');
    await confirm.getByRole('button', { name: 'Remove', exact: true }).click();
    await expect(confirm.locator('input')).toBeVisible();
    expect(removed).toBeUndefined();
    await confirm.locator('input').fill('REMOVEALL');
    await confirm.getByRole('button', { name: 'OK', exact: true }).click();
    await expect.poll(() => removed?.get('textSearch')).toBe('displayed-filter');
    expect(removed?.getAll('textSearchMetaDataColumn')).toEqual(['FACILITY', 'ACCESSION']);
    expect(removed?.get('maxMessageId')).toBe('12345');
});

for (const action of ['Remove Results', 'Reprocess Results', 'Export Results']) {
    test(`F05: ${action} rejects a count superseded by another search`, async ({ page }) => {
        let countStarted = false, writes = 0;
        let release!: () => void;
        const gate = new Promise<void>(resolve => { release = resolve; });
        await mockEngine(page, {
            'GET /channels/c-started/messages': (req: any) => new URL(req.url()).searchParams.has('textSearch') ? rows([999])
                : rows(Array.from({ length: 21 }, (_, i) => 100 + i)),
            'DELETE /channels/c-started/messages': () => { writes++; return ''; },
            'POST /channels/c-started/messages/_reprocess': () => { writes++; return ''; },
            'POST /channels/c-started/messages/_export': () => { writes++; return ''; },
        });
        await page.route('**/api/channels/c-started/messages/count*', async route => {
            countStarted = true;
            await gate;
            await route.fulfill({ json: { long: 21 } });
        });
        await page.goto('/messages/c-started');
        await expect(page.getByRole('cell', { name: '100', exact: true })).toBeVisible();
        await page.getByRole('button', { name: action, exact: true }).click();
        await expect.poll(() => countStarted).toBe(true);
        await search(page, 'newer');
        await expect(page.getByText('999', { exact: true })).toBeVisible();
        release();
        await expect(page.getByRole('dialog', { name: 'Error', exact: true })).toContainText('Search changed');
        expect(writes).toBe(0);
        await closeError(page);
        await expect(page.getByRole('dialog')).toHaveCount(0);
    });
}

test('F05: an in-flight replacement blocks operations and a superseded response cannot replace an empty result', async ({ page }) => {
    let release!: () => void, delayed = false;
    const gate = new Promise<void>(resolve => { release = resolve; });
    await mockEngine(page);
    await page.route('**/api/channels/c-started/messages?*', async route => {
        const term = new URL(route.request().url()).searchParams.get('textSearch');
        if (term === 'slow') { delayed = true; await gate; }
        await route.fulfill({ json: rows(term === 'empty' ? [] : [12345]) });
    });
    await page.goto('/messages/c-started');
    await expect(page.getByText('12345', { exact: true })).toBeVisible();
    await search(page, 'slow');
    await expect.poll(() => delayed).toBe(true);
    await page.getByRole('button', { name: 'Remove Results', exact: true }).click();
    await expect(page.getByRole('dialog', { name: 'Error', exact: true })).toContainText('still loading');
    await closeError(page);
    await search(page, 'empty');
    await expect(page.getByText(/Current Search:.*empty/)).toBeVisible();
    release();
    await expect(page.getByText('12345', { exact: true })).toHaveCount(0);
    await expect(page.getByText(/Current Search:.*empty/)).toBeVisible();
});

for (const typed of [false, true]) {
    test(`F05: changing the search during the ${typed ? 'typed challenge' : 'initial confirmation'} cancels removal`, async ({ page }) => {
        let writes = 0;
        await mockEngine(page, {
            'GET /channels/c-started/messages': (req: any) => rows([new URL(req.url()).searchParams.has('textSearch') ? 999 : 12345]),
            'DELETE /channels/c-started/messages': () => { writes++; return ''; },
        });
        await page.goto('/messages/c-started');
        await expect(page.getByText('12345', { exact: true })).toBeVisible();
        await page.getByPlaceholder('Search message content…').fill('replacement');
        await page.getByRole('button', { name: 'Remove Results', exact: true }).click();
        const confirm = page.getByRole('dialog', { name: 'Remove Results', exact: true });
        await expect(confirm).toBeVisible();
        if (typed) {
            await confirm.getByRole('button', { name: 'Remove', exact: true }).click();
            await confirm.locator('input').fill('REMOVEALL');
        }
        // A refresh can also be triggered programmatically while a modal is open.
        await page.getByRole('button', { name: 'Search', exact: true, includeHidden: true }).evaluate(button => (button as HTMLButtonElement).click());
        await expect(page.getByRole('cell', { name: '999', exact: true, includeHidden: true })).toHaveCount(1);
        await confirm.getByRole('button', { name: typed ? 'OK' : 'Remove', exact: true }).click();
        await expect(page.getByRole('dialog', { name: 'Error', exact: true })).toContainText('Search changed');
        expect(writes).toBe(0);
    });
}

test('Remove Results still requires confirmation with the typed challenge disabled', async ({ page }) => {
    const deleted: URLSearchParams[] = [];
    await mockEngine(page, {
        'GET /channels/idsAndNames': { map: { entry: { string: ['c-started', 'Demo Started'] } } },
        'GET /channels/c-started/messages/maxMessageId': { long: 120 },
        'GET /channels/c-started/messages': rows(Array.from({ length: 21 }, (_, i) => 100 + i)),
        'GET /channels/c-started/messages/count': { long: 21 },
        'DELETE /channels/c-started/messages': (req: any) => { deleted.push(new URL(req.url()).searchParams); return ''; },
    });
    await page.goto('/messages/c-started');
    await expect(page.getByRole('cell', { name: '100', exact: true })).toBeVisible();
    await page.evaluate(async () => {
        const prefs = await import(String('/core/prefs.js'));
        prefs.setPrefs({ confirmReprocessRemove: false });
    });
    const action = page.getByRole('button', { name: 'Remove Results', exact: true });
    const confirm = page.getByRole('dialog', { name: 'Remove Results', exact: true });

    await action.click();
    await expect(confirm).toContainText('all 21 message(s)');
    await expect(confirm).toContainText('Demo Started');
    await expect(confirm).toContainText('queued messages and results on other pages');
    await expect(confirm).toContainText('Removing a Source message also removes all its destinations');
    await expect(confirm).toContainText('channel must be stopped to remove unfinished messages');
    await confirm.getByRole('button', { name: 'Cancel', exact: true }).click();
    await expect(confirm).toHaveCount(0);
    expect(deleted).toHaveLength(0);

    await action.click();
    await expect(confirm).toBeVisible();
    expect(deleted).toHaveLength(0);
    await confirm.getByRole('button', { name: 'Remove', exact: true }).click();
    await expect.poll(() => deleted.length).toBe(1);
    expect(deleted[0].get('maxMessageId')).toBe('120');
    await expect(confirm).toHaveCount(0);
});

test('an empty connector search commits zero, audits the filter and prevents bulk operations', async ({ page }) => {
    let boundaryReads = 0, searches = 0;
    const bulkRequests: string[] = [];
    page.on('request', request => {
        const path = new URL(request.url()).pathname;
        if (path === '/api/channels/c-started/messages/count'
            || (path === '/api/channels/c-started/messages' && request.method() === 'DELETE')
            || ['/api/channels/c-started/messages/_reprocess', '/api/channels/c-started/messages/_export'].includes(path)) {
            bulkRequests.push(path);
        }
    });
    await mockEngine(page, {
        'GET /channels/c-started/messages/maxMessageId': () => ++boundaryReads === 1 ? { long: 120 } : { __status: 503 },
        'GET /channels/c-started/messages': () => { searches++; return rows([120]); },
        'GET /channels/c-started/metaDataColumns': { list: { metaDataColumn: { name: 'PATIENT_ID', type: 'STRING' } } },
    });
    await page.goto('/messages/c-started');
    const row = page.getByRole('cell', { name: '120', exact: true });
    const button = (name: string) => page.getByRole('button', { name, exact: true });
    await expect(row).toBeVisible();

    await button('Advanced…').click();
    const advanced = page.getByRole('dialog', { name: 'Advanced Search Filter' });
    await advanced.getByText('Deselect All', { exact: true }).click();
    await advanced.getByRole('button', { name: 'OK', exact: true }).click();
    await expect(page.getByLabel('Connector', { exact: true }).locator('option:checked')).toHaveText('None');
    await expect(row).toBeVisible();
    await expect(button('Remove Results')).toBeEnabled();

    const audit = page.waitForRequest(request => new URL(request.url()).pathname === '/api/channels/_auditQueriedPHIMessage');
    await button('Search').click();
    expect((await audit).postData()).toContain('"includedMetaDataId":[]');
    await expect(page.getByText(/Current Search:.*Connectors: \(none\)/)).toBeVisible();
    await expect(page.getByRole('region', { name: 'Message results' })).toContainText('No messages found');
    await expect(row).toHaveCount(0);
    for (const action of ['Count', 'Remove Results', 'Reprocess Results', 'Export Results']) {
        await expect(button(action)).toBeDisabled();
    }
    expect(boundaryReads).toBe(1);

    // A reset only changes the draft. A failed refresh cannot replace the
    // empty result with the earlier nonempty snapshot or reenable its actions.
    await button('Reset').click();
    await button('Refresh').click();
    await closeError(page);
    await expect(page.getByText(/Current Search:.*Connectors: \(none\)/)).toBeVisible();
    await expect(button('Remove Results')).toBeDisabled();
    await expect(row).toHaveCount(0);
    expect(boundaryReads).toBe(2);
    expect(searches).toBe(1);
    expect(bulkRequests).toEqual([]);
});

test('the quick connector replaces the Dashboard filter and preserves other advanced criteria', async ({ page }) => {
    const queries: URLSearchParams[] = [];
    await mockEngine(page, {
        'GET /channels/c-started/connectorNames': { map: { entry: [{ int: 0, string: 'Source' }, { int: 7, string: 'Archive' }] } },
        'GET /channels/c-started/messages': (req: any) => {
            queries.push(new URL(req.url()).searchParams);
            return rows([120]);
        },
    });
    await page.goto('/messages/c-started?metaDataId=7');
    const quick = page.getByRole('combobox', { name: 'Connector', exact: true });
    const button = (name: string) => page.getByRole('button', { name, exact: true });
    const advanced = page.getByRole('dialog', { name: 'Advanced Search Filter' });
    await expect(page.getByText(/Current Search:.*Connectors: Archive/)).toBeVisible();
    await expect(quick).toHaveValue('7');
    expect(queries[0].getAll('includedMetaDataId')).toEqual(['7']);
    await button('Advanced…').click();
    await advanced.getByRole('checkbox', { name: 'Has Error' }).check();
    await advanced.getByRole('button', { name: 'OK' }).click();
    await quick.selectOption('0');
    await button('Search').click();
    await expect.poll(() => queries.length).toBe(2);
    expect(queries[1].getAll('includedMetaDataId')).toEqual(['0']);
    expect(queries[1].get('error')).toBe('true');
    await expect(page.getByText(/Current Search:.*Connectors: Source/)).toBeVisible();

    await button('Advanced…').click();
    const checked = (name: string) => advanced.getByRole('row').filter({ hasText: name }).getByRole('checkbox');
    await expect(checked('Source')).toBeChecked();
    await expect(checked('Archive')).not.toBeChecked();
    await expect(checked('Deleted Connectors')).not.toBeChecked();
    await checked('Archive').check();
    await advanced.getByRole('button', { name: 'OK' }).click();
    await expect(quick.locator('option:checked')).toHaveText('Multiple');
    await quick.selectOption('');
    await button('Search').click();
    await expect.poll(() => queries.length).toBe(3);
    expect(queries[2].has('includedMetaDataId')).toBe(false);
    expect(queries[2].has('excludedMetaDataId')).toBe(false);
    expect(queries[2].get('error')).toBe('true');
});

test('deleted-only and source-only connector filters retain their query scope and Reset clears it', async ({ page }) => {
    const queries: URLSearchParams[] = [];
    await mockEngine(page, {
        'GET /channels/c-started/connectorNames': { map: { entry: [{ int: 0, string: 'Source' }, { int: 7, string: 'Archive' }] } },
        'GET /channels/c-started/messages': (req: any) => {
            queries.push(new URL(req.url()).searchParams);
            return rows([120]);
        },
    });
    await page.goto('/messages/c-started');
    await expect(page.getByRole('cell', { name: '120', exact: true })).toBeVisible();
    const button = (name: string) => page.getByRole('button', { name, exact: true });
    const advanced = page.getByRole('dialog', { name: 'Advanced Search Filter' });

    const quick = page.getByRole('combobox', { name: 'Connector', exact: true });
    for (const connector of ['Deleted Connectors', 'Source']) {
        await button('Advanced…').click();
        await advanced.getByText('Deselect All', { exact: true }).click();
        await advanced.getByRole('row').filter({ hasText: connector }).getByRole('checkbox').check();
        await advanced.getByRole('button', { name: 'OK', exact: true }).click();
        await expect(quick.locator('option:checked')).toHaveText(connector === 'Source' ? 'Source (0)' : 'Advanced');
        await button('Search').click();
        await expect.poll(() => queries.length).toBe(connector === 'Deleted Connectors' ? 2 : 3);
        expect(queries.at(-1)?.getAll('includedMetaDataId')).toEqual(connector === 'Source' ? ['0'] : []);
        expect(queries.at(-1)?.getAll('excludedMetaDataId')).toEqual(connector === 'Deleted Connectors' ? ['0', '7'] : []);
        await expect(button('Search')).toHaveAttribute('aria-busy', 'false');
    }

    await button('Reset').click();
    await expect(quick).toHaveValue('');
    await button('Search').click();
    await expect.poll(() => queries.length).toBe(4);
    expect(queries.at(-1)?.has('includedMetaDataId')).toBe(false);
    expect(queries.at(-1)?.has('excludedMetaDataId')).toBe(false);
});

test('F05: failed paging retains its cursor and a failed boundary lookup does not issue an unbounded search', async ({ page }) => {
    let boundaryFailed = false, searches = 0;
    await mockEngine(page, {
        'GET /channels/c-started/messages/maxMessageId': () => boundaryFailed ? { __status: 503 } : { long: 120 },
        'GET /channels/c-started/messages': (req: any) => {
            searches++;
            return Number(new URL(req.url()).searchParams.get('offset')) > 0
                ? { __status: 503 } : rows(Array.from({ length: 21 }, (_, i) => 100 + i));
        },
    });
    await page.goto('/messages/c-started');
    await expect(page.getByRole('cell', { name: '100', exact: true })).toBeVisible();
    await page.getByRole('button', { name: 'Next ›', exact: true }).click();
    await closeError(page);
    await expect(page.getByRole('button', { name: '‹ Prev', exact: true })).toBeDisabled();
    await expect(page.getByRole('cell', { name: '100', exact: true })).toBeVisible();
    boundaryFailed = true;
    await search(page, 'must-not-run');
    await closeError(page);
    expect(searches).toBe(2);
    await expect(page.getByText(/Current Search:.*must-not-run/)).toHaveCount(0);
});
