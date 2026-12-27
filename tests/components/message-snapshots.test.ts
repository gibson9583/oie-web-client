// @vitest-environment jsdom
import { beforeEach, expect, test } from 'vitest';
import { act, fireEvent, screen, within } from '@testing-library/react';
import type { EngineRequest } from '../engine.js';
import { gate } from '../extract/gate.js';
import { mountApp } from './app.jsx';
import { cell, click, dialog, dismiss, fill, visible } from './message-actions.js';
import { rows } from '../../e2e/message-bulk-fixtures.js';
import { selectAnyConnector, toggleConnectors } from './message-connector-links.js';

beforeEach(() => {
    localStorage.setItem('webadmin-prefs:e2e-server-1:1', JSON.stringify({ textSearchWarning: false }));
});

const text = () => screen.getByPlaceholderText('Search message content…');
const button = (name: string) => screen.getByRole<HTMLButtonElement>('button', { name });
const quick = () => screen.getByRole<HTMLSelectElement>('combobox', { name: 'Connector' });

async function search(value: string) {
    fill(text(), value);
    await click('Search');
}

test('Remove Results still requires confirmation with the typed challenge disabled', async () => {
    const deleted: URLSearchParams[] = [];
    await mountApp('/messages/c-started', { fixtures: {
        'GET /channels/idsAndNames': { map: { entry: { string: ['c-started', 'Demo Started'] } } },
        'GET /channels/c-started/messages/maxMessageId': { long: 120 },
        'GET /channels/c-started/messages': rows(Array.from({ length: 21 }, (_, i) => 100 + i)),
        'GET /channels/c-started/messages/count': { long: 21 },
        'DELETE /channels/c-started/messages': (req: EngineRequest) => { deleted.push(new URL(req.url()).searchParams); return ''; },
    } });
    await cell('100');
    const { setPrefs } = await import('../../web-administrator/client/core/prefs.js');
    act(() => setPrefs({ confirmReprocessRemove: false }));
    await click('Remove Results');
    const prompt = await dialog('Remove Results');
    expect(prompt.textContent).toContain('all 21 message(s)');
    expect(prompt.textContent).toContain('Demo Started');
    expect(prompt.textContent).toContain('queued messages and results on other pages');
    expect(prompt.textContent).toContain('Removing a Source message also removes all its destinations');
    expect(prompt.textContent).toContain('channel must be stopped to remove unfinished messages');
    await click('Cancel', prompt);
    expect(screen.queryByRole('dialog', { name: 'Remove Results' })).toBeNull();
    expect(deleted).toHaveLength(0);

    await click('Remove Results');
    const retry = await dialog('Remove Results');
    expect(deleted).toHaveLength(0);
    await click('Remove', retry);
    expect(deleted).toHaveLength(1);
    expect(deleted[0].get('maxMessageId')).toBe('120');
    expect(screen.queryByRole('dialog', { name: 'Remove Results' })).toBeNull();
});

test('F05: failed search retains the displayed filter and its original message boundary for removal', async () => {
    let maximum = 12345, removed: URLSearchParams | undefined;
    const queries: URLSearchParams[] = [];
    await mountApp('/messages/c-started', { fixtures: {
        'GET /channels/c-started/metaDataColumns': { list: { metaDataColumn: [
            { name: 'FACILITY', type: 'STRING' }, { name: 'VISITS', type: 'NUMBER' }, { name: 'ACCESSION', type: 'STRING' },
        ] } },
        'GET /channels/c-started/messages/maxMessageId': () => ({ long: maximum }),
        'GET /channels/c-started/messages': (req: EngineRequest) => {
            const params = new URL(req.url()).searchParams;
            queries.push(params);
            const columns = params.getAll('textSearchMetaDataColumn');
            if (!params.has('textSearch')) return rows(columns.length ? [] : [12345]);
            if (params.get('textSearch') === 'failed-filter') return { __status: 503, body: 'search failed' };
            // Only ACCESSION contains the search term.
            return rows(columns.includes('ACCESSION') ? [12344] : []);
        },
        'DELETE /channels/c-started/messages': (req: EngineRequest) => { removed = new URL(req.url()).searchParams; return ''; },
    } });
    await cell('12345');
    await search('  displayed-filter  ');
    const submitted = queries.find(query => query.get('textSearch') === 'displayed-filter');
    expect(submitted?.getAll('textSearchMetaDataColumn')).toEqual(['FACILITY', 'ACCESSION']);
    await visible(/Current Search:.*displayed-filter/);
    maximum = 99999;
    await search('failed-filter');
    await dismiss();
    await visible(/Current Search:.*displayed-filter/);
    await cell('12344');
    await click('Remove Results');
    const prompt = await dialog('Remove Results');
    expect(prompt.textContent).toContain('displayed-filter');
    expect(prompt.textContent).toContain('Includes custom metadata (FACILITY, ACCESSION)');
    await click('Remove', prompt);
    const confirm = await dialog('Remove Results');
    expect(removed).toBeUndefined();
    fill(confirm.querySelector('input')!, 'REMOVEALL');
    await click('OK', confirm);
    expect(removed?.get('textSearch')).toBe('displayed-filter');
    expect(removed?.getAll('textSearchMetaDataColumn')).toEqual(['FACILITY', 'ACCESSION']);
    expect(removed?.get('maxMessageId')).toBe('12345');
});

for (const action of ['Remove Results', 'Reprocess Results', 'Export Results']) {
    test(`F05: ${action} rejects a count superseded by another search`, async () => {
        let writes = 0;
        const count = gate();
        await mountApp('/messages/c-started', { fixtures: {
            'GET /channels/c-started/messages': (req: EngineRequest) => new URL(req.url()).searchParams.has('textSearch') ? rows([999])
                : rows(Array.from({ length: 21 }, (_, i) => 100 + i)),
            'DELETE /channels/c-started/messages': () => { writes++; return ''; },
            'POST /channels/c-started/messages/_reprocess': () => { writes++; return ''; },
            'POST /channels/c-started/messages/_export': () => { writes++; return ''; },
            'GET /channels/c-started/messages/count': async () => { await count.hold(); return { long: 21 }; },
        } });
        try {
            await cell('100');
            await click(action);
            await count.started;
            await search('newer');
            await cell('999');
            await act(async () => count.release());
            expect((await dialog('Error')).textContent).toContain('Search changed');
            expect(writes).toBe(0);
            await dismiss();
            expect(screen.queryByRole('dialog')).toBeNull();
        } finally { count.release(); }
    });
}

test('F05: an in-flight replacement blocks operations and a superseded response cannot replace an empty result', async () => {
    const pending = gate();
    await mountApp('/messages/c-started', { fixtures: {
        'GET /channels/c-started/messages': async (req: EngineRequest) => {
            const term = new URL(req.url()).searchParams.get('textSearch');
            if (term === 'slow') await pending.hold();
            return rows(term === 'empty' ? [] : [12345]);
        },
    } });
    try {
        await cell('12345');
        await search('slow');
        await pending.started;
        await click('Remove Results');
        expect((await dialog('Error')).textContent).toContain('still loading');
        await dismiss();
        await search('empty');
        await visible(/Current Search:.*empty/);
        await act(async () => pending.release());
        expect(screen.queryByText('12345')).toBeNull();
        await visible(/Current Search:.*empty/);
    } finally { pending.release(); }
});

for (const typed of [false, true]) {
    test(`F05: changing the search during the ${typed ? 'typed challenge' : 'initial confirmation'} cancels removal`, async () => {
        let writes = 0;
        await mountApp('/messages/c-started', { fixtures: {
            'GET /channels/c-started/messages': (req: EngineRequest) => rows([new URL(req.url()).searchParams.has('textSearch') ? 999 : 12345]),
            'DELETE /channels/c-started/messages': () => { writes++; return ''; },
        } });
        await cell('12345');
        fill(text(), 'replacement');
        const submit = button('Search');
        await click('Remove Results');
        await dialog('Remove Results');
        if (typed) {
            await click('Remove', await dialog('Remove Results'));
            fill((await dialog('Remove Results')).querySelector('input')!, 'REMOVEALL');
        }
        fireEvent.click(submit);
        await screen.findByRole('cell', { name: '999', hidden: true });
        await click(typed ? 'OK' : 'Remove', await dialog('Remove Results'));
        expect((await dialog('Error')).textContent).toContain('Search changed');
        expect(writes).toBe(0);
    });
}

test('an empty connector search commits zero, audits the filter and prevents bulk operations', async () => {
    let boundaryReads = 0, searches = 0;
    const { requests } = await mountApp('/messages/c-started', { fixtures: {
        'GET /channels/c-started/messages/maxMessageId': () => ++boundaryReads === 1 ? { long: 120 } : { __status: 503 },
        'GET /channels/c-started/messages': () => { searches++; return rows([120]); },
        'GET /channels/c-started/metaDataColumns': { list: { metaDataColumn: { name: 'PATIENT_ID', type: 'STRING' } } },
    } });
    await cell('120');
    await click('Advanced…');
    const advanced = await dialog('Advanced Search Filter');
    await toggleConnectors(advanced, 'Deselect All');
    await click('OK', advanced);
    expect(quick().selectedOptions[0].textContent).toBe('None');
    await cell('120');
    expect(button('Remove Results').disabled).toBe(false);

    const start = requests.length;
    await click('Search');
    const audit = requests.slice(start).find(r => r.path === '/api/channels/_auditQueriedPHIMessage');
    expect(audit?.body).toContain('"includedMetaDataId":[]');
    await visible(/Current Search:.*Connectors: \(none\)/);
    expect(screen.getByRole('region', { name: 'Message results' }).textContent).toContain('No messages found');
    expect(screen.queryByRole('cell', { name: '120' })).toBeNull();
    for (const action of ['Count', 'Remove Results', 'Reprocess Results', 'Export Results']) {
        expect(button(action).disabled).toBe(true);
    }
    expect(boundaryReads).toBe(1);

    await click('Reset');
    await click('Refresh');
    await dismiss();
    await visible(/Current Search:.*Connectors: \(none\)/);
    expect(button('Remove Results').disabled).toBe(true);
    expect(screen.queryByRole('cell', { name: '120' })).toBeNull();
    expect(boundaryReads).toBe(2);
    expect(searches).toBe(1);
    expect(requests.filter(({ path, method }) => path === '/api/channels/c-started/messages/count'
        || (path === '/api/channels/c-started/messages' && method === 'DELETE')
        || ['/api/channels/c-started/messages/_reprocess', '/api/channels/c-started/messages/_export'].includes(path))).toEqual([]);
});

test('the quick connector replaces the Dashboard filter and preserves other advanced criteria', async () => {
    const queries: URLSearchParams[] = [];
    const metadata = gate();
    await mountApp('/messages/c-started?metaDataId=7', { fixtures: {
        'GET /channels/c-started/metaDataColumns': async () => { await metadata.hold(); return ''; },
        'GET /channels/c-started/connectorNames': { map: { entry: [{ int: 0, string: 'Source' }, { int: 7, string: 'Archive' }] } },
        'GET /channels/c-started/messages': (req: EngineRequest) => {
            queries.push(new URL(req.url()).searchParams);
            return rows([120]);
        },
    } });
    try {
        await screen.findByRole('option', { name: 'Archive (7)' });
    } finally { await act(async () => metadata.release()); }
    await visible(/Current Search:.*Connectors: Archive/);
    expect(quick().value).toBe('7');
    expect(queries[0].getAll('includedMetaDataId')).toEqual(['7']);
    await click('Advanced…');
    const advanced = await dialog('Advanced Search Filter');
    fireEvent.click(within(advanced).getByRole('checkbox', { name: 'Has Error' }));
    await click('OK', advanced);
    fireEvent.change(quick(), { target: { value: '0' } });
    await click('Search');
    expect(queries).toHaveLength(2);
    expect(queries[1].getAll('includedMetaDataId')).toEqual(['0']);
    expect(queries[1].get('error')).toBe('true');
    await visible(/Current Search:.*Connectors: Source/);

    await click('Advanced…');
    const prompt = await dialog('Advanced Search Filter');
    const check = (name: string) => within(within(prompt).getByText(name).closest('tr')!).getByRole<HTMLInputElement>('checkbox');
    expect(check('Source').checked).toBe(true);
    expect(check('Archive').checked).toBe(false);
    expect(check('Deleted Connectors').checked).toBe(false);
    fireEvent.click(check('Archive'));
    await click('OK', prompt);
    expect(quick().selectedOptions[0].textContent).toBe('Multiple');
    selectAnyConnector();
    await click('Search');
    expect(queries).toHaveLength(3);
    expect(queries[2].has('includedMetaDataId')).toBe(false);
    expect(queries[2].has('excludedMetaDataId')).toBe(false);
    expect(queries[2].get('error')).toBe('true');
});

test('F05: failed paging retains its cursor and a failed boundary lookup does not issue an unbounded search', async () => {
    let boundaryFailed = false, searches = 0;
    await mountApp('/messages/c-started', { fixtures: {
        'GET /channels/c-started/messages/maxMessageId': () => boundaryFailed ? { __status: 503 } : { long: 120 },
        'GET /channels/c-started/messages': (req: EngineRequest) => {
            searches++;
            return Number(new URL(req.url()).searchParams.get('offset')) > 0
                ? { __status: 503 } : rows(Array.from({ length: 21 }, (_, i) => 100 + i));
        },
    } });
    await cell('100');
    await click('Next ›');
    await dismiss();
    expect(button('‹ Prev').disabled).toBe(true);
    await cell('100');
    boundaryFailed = true;
    await search('must-not-run');
    await dismiss();
    expect(searches).toBe(2);
    expect(screen.queryByText(/Current Search:.*must-not-run/)).toBeNull();
});
