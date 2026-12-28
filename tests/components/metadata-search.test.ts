// @vitest-environment jsdom
import { beforeEach, expect, test, vi } from 'vitest';
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { CID, KEY, KEYS, COLUMNS, FIXTURES } from '../../e2e/metadata-search-fixtures.js';
import type { EngineRequest } from '../engine.js';
import { gate } from '../extract/gate.js';
import { mountApp } from './app.jsx';
import { click, dialog, dismiss, fill } from './message-actions.js';

beforeEach(() => localStorage.setItem(KEY, JSON.stringify(KEYS)));
const savedKeys = () => JSON.parse(localStorage.getItem(KEY) || 'null');
const route = '/messages/' + CID;

async function setup() {
    const searches: URLSearchParams[] = [];
    await mountApp(route, { fixtures: {
        ...FIXTURES,
        [`GET /channels/${CID}/messages`]: (request: EngineRequest) => {
            searches.push(new URL(request.url()).searchParams);
            return { list: { message: [] } };
        },
    } });
    await screen.findByText('Search complete. No messages found.');
    return async () => {
        const before = searches.length;
        await click('Search');
        expect(searches).toHaveLength(before + 1);
        return searches[before];
    };
}

async function advanced() {
    await click('Advanced…');
    const root = await dialog('Advanced Search Filter');
    const table = within(root).getByRole('columnheader', { name: 'Metadata' }).closest('table')!;
    return {
        root, table,
        rows: table.querySelectorAll('tbody tr'),
        fields: table.querySelectorAll<HTMLInputElement>('input[type=text]'),
        finish: (name = 'OK') => click(name, root),
        edit(name: 'New' | 'Delete') {
            const action = within(root).getAllByRole('button', { name })[1];
            expect(action.matches(':disabled')).toBe(false);
            fireEvent.click(action);
        }
    };
}

test('keeps unused remembered rows across unrelated edits and honors explicit deletion', async () => {
    const search = await setup();
    let form = await advanced();
    fill(form.fields[0], 'SECRET');
    await form.finish();
    form = await advanced();
    expect(form.rows).toHaveLength(2);
    expect(Array.from(form.fields, f => f.value)).toEqual(['SECRET', '']);
    fireEvent.click(within(form.root).getByRole('checkbox', { name: 'Has Error' }));
    await form.finish();
    expect(savedKeys()).toEqual(KEYS);
    let params = await search();
    expect(params.getAll('metaDataCaseInsensitiveSearch')).toEqual(['ACCESSION_NUMBER = SECRET']);
    expect(params.has('metaDataSearch')).toBe(false);
    expect(params.get('error')).toBe('true');
    form = await advanced();
    fireEvent.mouseDown(form.rows[1]);
    form.edit('Delete');
    await form.finish();
    expect(savedKeys()).toEqual(KEYS.slice(0, 1));
    form = await advanced();
    expect(form.rows).toHaveLength(1);
    expect(form.fields[0].value).toBe('SECRET');
    form.edit('Delete');
    await form.finish();
    expect(savedKeys()).toBeNull();
    form = await advanced();
    expect(form.rows).toHaveLength(0);
    await form.finish();
    params = await search();
    expect(params.has('metaDataSearch')).toBe(false);
    expect(params.has('metaDataCaseInsensitiveSearch')).toBe(false);
});

test('keeps blank remembered rows inactive after editing and preserves Cancel and Reset', async () => {
    const search = await setup();
    let form = await advanced();
    fill(form.fields[0], 'SECRET');
    await form.finish();
    form = await advanced();
    fill(form.fields[0], '');
    await form.finish('Cancel');
    form = await advanced();
    expect(form.fields[0].value).toBe('SECRET');
    fill(form.fields[0], '');
    await form.finish();
    const params = await search();
    expect(params.has('metaDataSearch')).toBe(false);
    expect(params.has('metaDataCaseInsensitiveSearch')).toBe(false);
    expect(savedKeys()).toEqual(KEYS);
    form = await advanced();
    expect(form.rows).toHaveLength(2);
    fill(form.fields[0], 'UNAPPLIED');
    await form.finish('Reset');
    form = await advanced();
    expect(form.rows).toHaveLength(2);
    expect(form.fields[0].value).toBe('');
    expect(savedKeys()).toEqual(KEYS);
});

test('retains an explicit empty-string filter and an empty draft when storage fails', async () => {
    const search = await setup();
    localStorage.removeItem(KEY);
    const remove = Storage.prototype.removeItem;
    vi.spyOn(Storage.prototype, 'removeItem').mockImplementation(function (this: Storage, name) {
        if (name === KEY) throw new DOMException('Unavailable storage', 'SecurityError');
        remove.call(this, name);
    });
    let form = await advanced();
    form.edit('New');
    fireEvent.change(form.table.querySelectorAll('select')[1], { target: { value: '=' } });
    await form.finish();
    form = await advanced();
    expect(form.rows).toHaveLength(1);
    await form.finish();
    expect((await search()).getAll('metaDataSearch')).toEqual(['ACCESSION_NUMBER = ']);
    form = await advanced();
    form.edit('Delete');
    await form.finish();
    expect(savedKeys()).not.toBeNull();
    expect((await advanced()).rows).toHaveLength(0);
});

for (const [firstLoader, fails] of [['bootstrap', false], ['search', false], ['search', true]] as const) {
    test(`shares metadata discovery and permits retry (first: ${firstLoader}, failure: ${fails})`, async () => {
        const connectors = gate(), metadata = gate();
        let calls = 0, searches = 0;
        const app = await mountApp(route, { fixtures: {
            [`GET /channels/${CID}/connectorNames`]: async () => {
                if (firstLoader === 'search') await connectors.hold();
                return { map: { entry: [{ int: 0, string: 'Source' }] } };
            },
            [`GET /channels/${CID}/metaDataColumns`]: async () => {
                if (++calls === 1) {
                    await metadata.hold();
                    if (fails) return { __status: 500, body: { error: 'metadata failure' } };
                }
                return COLUMNS;
            },
            [`GET /channels/${CID}/messages`]: () => { searches++; return { list: { message: [] } }; },
        } });
        try {
            const button = await screen.findByRole('button', { name: 'Advanced…' });
            if (firstLoader === 'bootstrap') await metadata.started;
            else await connectors.started;
            expect(calls).toBe(firstLoader === 'bootstrap' ? 1 : 0);
            await click('Search');
            await metadata.started;
            expect(calls).toBe(1);
            await click('Search');
            await act(async () => connectors.release());
            expect(button.matches(':disabled')).toBe(true);
            await act(async () => metadata.release());
            await waitFor(() => expect(app.requests.some(r => r.path === '/api/channels/idsAndNames')).toBe(true));
            if (fails) {
                expect((await dialog('Error')).textContent).toContain('metadata failure');
                await dismiss();
                expect(button.matches(':disabled')).toBe(true);
                expect(calls).toBe(1);
                expect(searches).toBe(0);
                expect(savedKeys()).toEqual(KEYS);
                await click('Search');
            }
            await waitFor(() => expect(searches).toBe(1));
            expect(calls).toBe(fails ? 2 : 1);
            expect(button.matches(':disabled')).toBe(false);
            expect(screen.queryByRole('dialog', { name: 'Error' })).toBeNull();
            const form = await advanced();
            expect(form.rows).toHaveLength(2);
            expect(form.table.querySelector('select')?.value).toBe('ACCESSION_NUMBER');
            expect(savedKeys()).toEqual(KEYS);
        } finally { connectors.release(); metadata.release(); }
    });
}
